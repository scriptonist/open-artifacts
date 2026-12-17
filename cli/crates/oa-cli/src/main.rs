mod cli;
mod output;

use crate::cli::{Cli, Commands};
use crate::output::{print_error, print_json};
use clap::{CommandFactory, Parser};
use clap_complete::generate;
use oa_core::bundle::{
    collect_bundle_from_path, default_entry_filename, infer_format, is_text_extension,
};
use oa_core::zip_extract::extract_zip_safely;
use oa_core::{
    ArtifactFormat, CollectedFile, CreateArtifactParams, CreateArtifactShareOptions,
    CreateShareParams, CredentialStore, FileCredentialStore, HttpRegistryClient,
    ListArtifactsQuery, OaError, OaExitCode, PublishVersionParams, RegistryApi, Result,
    StoredCredentials, normalize_safe_relative_path, parse_relative_duration_to_iso,
    resolve_credentials,
};
use owo_colors::{OwoColorize, Stream};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

#[tokio::main]
async fn main() -> ExitCode {
    let parsed = Cli::parse();
    let wants_json = command_wants_json(&parsed.command);

    match run(parsed).await {
        Ok(()) => ExitCode::from(OaExitCode::Success),
        Err(err) => {
            let code = err.exit_code();
            print_error(&err, wants_json);
            ExitCode::from(code)
        }
    }
}

fn command_wants_json(cmd: &Commands) -> bool {
    match cmd {
        Commands::Login(a) => a.json,
        Commands::Whoami(a) | Commands::Doctor(a) => a.json,
        Commands::Push(a) => a.json,
        Commands::List(a) => a.json,
        Commands::Get(a) => a.json,
        Commands::Versions(a) => a.json,
        Commands::Pull(a) => a.json,
        Commands::Share(a) => a.json,
        Commands::Shares(a) => a.json,
        Commands::Revoke(a) => a.json,
        Commands::Delete(a) => a.json,
        Commands::Open(_) | Commands::Completions(_) => false,
    }
}

fn make_client(
    flag_url: Option<&str>,
    flag_key: Option<&str>,
    store: &dyn CredentialStore,
) -> Result<HttpRegistryClient> {
    let creds = resolve_credentials(flag_url, flag_key, store)?;
    HttpRegistryClient::new(creds.url, Some(creds.api_key))
}

async fn run(cli: Cli) -> Result<()> {
    let store = FileCredentialStore::from_env_or_default();
    let flag_url = cli.url.as_deref();
    let flag_key = cli.key.as_deref();

    match cli.command {
        Commands::Login(args) => {
            let api_key = if args.key_stdin {
                let mut buf = String::new();
                io::stdin().read_to_string(&mut buf)?;
                let trimmed = buf.trim().to_string();
                if trimmed.is_empty() {
                    return Err(OaError::Validation {
                        message: "no API key provided on stdin".to_string(),
                    });
                }
                trimmed
            } else if let Some(k) = args.key {
                k.trim().to_string()
            } else {
                return Err(OaError::Validation {
                    message: "provide --key <oa_live_...> or --key-stdin".to_string(),
                });
            };

            let url = args.url.trim().trim_end_matches('/').to_string();
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return Err(OaError::Validation {
                    message: format!("invalid URL '{url}' (must start with http:// or https://)"),
                });
            }

            if !args.no_verify {
                let client = HttpRegistryClient::new(&url, Some(api_key.clone()))?;
                let me = client.auth_me().await?;
                if !me.authenticated {
                    return Err(OaError::Auth {
                        status: 401,
                        message: "API key was rejected by /api/v1/auth/me".to_string(),
                    });
                }
            }

            store.save(&StoredCredentials {
                url: url.clone(),
                api_key,
            })?;

            if args.json {
                print_json(&serde_json::json!({
                    "saved": true,
                    "url": url,
                    "configPath": store.config_path(),
                }));
            } else {
                println!(
                    "Saved Open Artifacts credentials for {} to {}",
                    url.if_supports_color(Stream::Stdout, |t| t.cyan()),
                    store.config_path().display()
                );
            }
            Ok(())
        }

        Commands::Whoami(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let me = client.auth_me().await?;
            if !me.authenticated {
                return Err(OaError::Auth {
                    status: 401,
                    message: "Not authenticated (check API key or run `oa login`)".to_string(),
                });
            }
            if args.json {
                print_json(&serde_json::json!({
                    "url": client.base_url(),
                    "authenticated": me.authenticated,
                    "principal": me.principal,
                }));
            } else if let Some(p) = me.principal {
                println!("Registry: {}", client.base_url());
                println!("Email:    {}", p.email);
                println!("Role:     {}", p.role);
                println!("Kind:     {}", p.kind);
                println!("Scopes:   {}", p.scopes.join(", "));
            }
            Ok(())
        }

        Commands::Doctor(args) => {
            let creds = resolve_credentials(flag_url, flag_key, &store)?;
            let client = HttpRegistryClient::new(creds.url.clone(), Some(creds.api_key))?;

            let t0 = Instant::now();
            let health = client.healthz().await?;
            let ready = client.readyz().await?;
            let cfg = client.public_config().await?;
            let me = client.auth_me().await?;
            let elapsed_ms = t0.elapsed().as_millis() as u64;

            if args.json {
                print_json(&serde_json::json!({
                    "ok": health.status == "ok" && ready.status == "ok" && me.authenticated,
                    "url": creds.url,
                    "latencyMs": elapsed_ms,
                    "health": health.status,
                    "ready": ready.status,
                    "authMode": cfg.auth_mode,
                    "oidcEnabled": cfg.oidc_enabled,
                    "previewOrigin": cfg.preview_origin,
                    "authenticated": me.authenticated,
                    "principal": me.principal,
                }));
            } else {
                println!("Registry:      {}", creds.url);
                println!("Health:        {}", health.status);
                println!("Readiness:     {}", ready.status);
                println!(
                    "Auth mode:     {} (OIDC: {})",
                    cfg.auth_mode, cfg.oidc_enabled
                );
                println!(
                    "Preview mode:  {}",
                    cfg.preview_origin
                        .as_deref()
                        .unwrap_or("same-origin-sandbox")
                );
                println!("Authenticated: {}", me.authenticated);
                println!("Latency:       {}ms", elapsed_ms);
            }

            if !me.authenticated {
                return Err(OaError::Auth {
                    status: 401,
                    message: "Server reachable, but API key failed authentication".to_string(),
                });
            }
            Ok(())
        }

        Commands::Push(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let now = chrono::Utc::now();

            let (files, default_title) = if args.path == "-" {
                let mut bytes = Vec::new();
                io::stdin().read_to_end(&mut bytes)?;
                if bytes.is_empty() {
                    return Err(OaError::Validation {
                        message: "stdin was empty; pipe artifact content into `oa push -`"
                            .to_string(),
                    });
                }
                let fmt = args.format.unwrap_or(ArtifactFormat::Html);
                let filename = match args.entry.as_deref() {
                    Some(e) => {
                        normalize_safe_relative_path(e).ok_or_else(|| OaError::Validation {
                            message: format!("unsafe entry filename '{e}'"),
                        })?
                    }
                    None => default_entry_filename(fmt).to_string(),
                };
                let is_text = is_text_extension(&filename);
                (
                    vec![CollectedFile {
                        path: filename.clone(),
                        bytes,
                        is_text,
                        content_type: None,
                    }],
                    filename,
                )
            } else {
                let target = Path::new(&args.path);
                let collected = collect_bundle_from_path(target, !args.no_gitignore)?;
                let fallback_title = target
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("Untitled Artifact")
                    .to_string();
                (collected, fallback_title)
            };

            let tags = args.tags.map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            });

            let res = if let Some(existing_id) = args.artifact {
                client
                    .publish_version(
                        &existing_id,
                        PublishVersionParams {
                            title: args.title,
                            description: args.description,
                            visibility: Some(args.visibility),
                            tags,
                            entry_file: args.entry,
                            files,
                        },
                    )
                    .await?
            } else {
                let format = args.format.unwrap_or_else(|| infer_format(&files));
                let title = args.title.unwrap_or(default_title);
                let expires_at = match args.expires.as_deref() {
                    Some(exp) => Some(parse_relative_duration_to_iso(exp, now)?),
                    None => None,
                };
                let share = if expires_at.is_some() || args.passcode.is_some() {
                    Some(CreateArtifactShareOptions {
                        label: None,
                        passcode: args.passcode,
                        expires_at,
                        pin_version: None,
                    })
                } else {
                    None
                };

                client
                    .create_artifact(CreateArtifactParams {
                        title,
                        slug: None,
                        description: args.description,
                        format,
                        visibility: args.visibility,
                        tags,
                        entry_file: args.entry,
                        files,
                        share,
                    })
                    .await?
            };

            if args.json {
                print_json(&res);
            } else {
                println!(
                    "Published {} ({}) {}",
                    res.artifact
                        .title
                        .if_supports_color(Stream::Stdout, |t| t.bold()),
                    res.artifact.id,
                    format!("v{}", res.version.version_number)
                        .if_supports_color(Stream::Stdout, |t| t.green())
                );
                println!("View URL:  {}", res.view_url);
                if let Some(share_url) = res.share_url {
                    println!("Share URL: {share_url}");
                }
            }
            Ok(())
        }

        Commands::List(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let res = client
                .list_artifacts(ListArtifactsQuery {
                    query: args.query,
                    format: args.format,
                    visibility: args.visibility,
                    tag: args.tag,
                    limit: args.limit,
                })
                .await?;

            if args.json {
                print_json(&res);
            } else if res.artifacts.is_empty() {
                println!("No artifacts found.");
            } else {
                for a in res.artifacts {
                    println!(
                        "{}  v{}  [{}/{}]  {}  ({})",
                        a.id, a.latest_version, a.format, a.visibility, a.title, a.slug
                    );
                }
            }
            Ok(())
        }

        Commands::Get(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let detail = client.get_artifact(&args.id_or_slug, args.version).await?;
            if args.json {
                print_json(&detail);
            } else {
                println!("Title:    {}", detail.artifact.title);
                println!("ID:       {}", detail.artifact.id);
                println!("Slug:     {}", detail.artifact.slug);
                println!("Format:   {}", detail.artifact.format);
                println!("Visible:  {}", detail.artifact.visibility);
                println!("Version:  v{}", detail.active_version.version_number);
                println!("View URL: {}", detail.view_url);
            }
            Ok(())
        }

        Commands::Versions(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let detail = client.get_artifact(&args.id_or_slug, None).await?;
            if args.json {
                print_json(&detail.versions);
            } else {
                for v in detail.versions {
                    let hash_short = &v.content_hash[..v.content_hash.len().min(12)];
                    println!(
                        "v{}  {}  {}B  {}",
                        v.version_number, v.created_at, v.total_bytes, hash_short
                    );
                }
            }
            Ok(())
        }

        Commands::Pull(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let detail = client.get_artifact(&args.id_or_slug, args.version).await?;
            let target_version = detail.active_version.version_number;
            let out_dir = PathBuf::from(
                args.out
                    .unwrap_or_else(|| format!("{}-v{}", detail.artifact.slug, target_version)),
            );

            if out_dir.exists() && !args.force {
                let is_non_empty = std::fs::read_dir(&out_dir)?.next().is_some();
                if is_non_empty {
                    return Err(OaError::Validation {
                        message: format!(
                            "output directory '{}' is not empty (pass --force to overwrite)",
                            out_dir.display()
                        ),
                    });
                }
            }

            let zip_bytes = client
                .download_version_zip(&detail.artifact.id, target_version)
                .await?;
            let files = extract_zip_safely(&zip_bytes, &out_dir)?;

            if args.json {
                print_json(&serde_json::json!({
                    "artifactId": detail.artifact.id,
                    "slug": detail.artifact.slug,
                    "version": target_version,
                    "outDir": out_dir,
                    "files": files,
                }));
            } else {
                println!(
                    "Pulled {} v{} ({} files) into {}",
                    detail.artifact.slug,
                    target_version,
                    files.len(),
                    out_dir.display()
                );
            }
            Ok(())
        }

        Commands::Share(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let now = chrono::Utc::now();
            let expires_at = match args.expires.as_deref() {
                Some(exp) => Some(parse_relative_duration_to_iso(exp, now)?),
                None => None,
            };
            let res = client
                .create_share(
                    &args.id_or_slug,
                    CreateShareParams {
                        label: args.label,
                        pinned_version: args.pin,
                        passcode: args.passcode,
                        expires_at,
                    },
                )
                .await?;

            if args.json {
                print_json(&res);
            } else {
                println!("Share ID:  {}", res.share.id);
                println!("Share URL: {}", res.share_url);
            }
            Ok(())
        }

        Commands::Shares(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let res = client.list_shares(&args.id_or_slug).await?;
            if args.json {
                print_json(&res);
            } else if res.shares.is_empty() {
                println!("No share links found.");
            } else {
                for s in res.shares {
                    let status = if s.revoked_at.is_some() {
                        "revoked"
                    } else {
                        "active"
                    };
                    let pin = s
                        .pinned_version
                        .map(|v| format!("v{v}"))
                        .unwrap_or_else(|| "latest".to_string());
                    println!(
                        "{}  [{}]  pin={}  views={}  {}",
                        s.id, status, pin, s.view_count, s.label
                    );
                }
            }
            Ok(())
        }

        Commands::Revoke(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            client
                .revoke_share(&args.id_or_slug, &args.share_id)
                .await?;
            if args.json {
                print_json(&serde_json::json!({
                    "revoked": true,
                    "shareId": args.share_id,
                }));
            } else {
                println!("Revoked share {}", args.share_id);
            }
            Ok(())
        }

        Commands::Delete(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            client.delete_artifact(&args.id_or_slug).await?;
            if args.json {
                print_json(&serde_json::json!({
                    "deleted": true,
                    "artifact": args.id_or_slug,
                }));
            } else {
                println!("Deleted artifact {}", args.id_or_slug);
            }
            Ok(())
        }

        Commands::Open(args) => {
            let client = make_client(flag_url, flag_key, &store)?;
            let detail = client.get_artifact(&args.id_or_slug, args.version).await?;
            let url = match args.version {
                Some(v) => format!("{}?v={v}", detail.view_url),
                None => detail.view_url,
            };
            open::that(&url).map_err(|e| OaError::Io(io::Error::other(e.to_string())))?;
            println!("Opened {url}");
            Ok(())
        }

        Commands::Completions(args) => {
            let mut cmd = Cli::command();
            generate(args.shell, &mut cmd, "oa", &mut io::stdout());
            Ok(())
        }
    }
}
