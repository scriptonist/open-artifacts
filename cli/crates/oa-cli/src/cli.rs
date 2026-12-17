use clap::{Args, Parser, Subcommand};
use clap_complete::Shell;
use oa_core::{ArtifactFormat, ArtifactVisibility};

#[derive(Debug, Parser)]
#[command(
    name = "oa",
    version,
    about = "Open Artifacts CLI — publish, version, and share artifacts for personal coding agents"
)]
pub struct Cli {
    /// Override registry base URL (also via OA_API_URL)
    #[arg(long, global = true)]
    pub url: Option<String>,

    /// Override API key (also via OA_API_KEY)
    #[arg(long, global = true)]
    pub key: Option<String>,

    #[command(subcommand)]
    pub command: Commands,
}

#[derive(Debug, Subcommand)]
pub enum Commands {
    /// Save registry URL and API key to local config (0600 permissions)
    Login(LoginArgs),

    /// Show authenticated user, role, and API key scopes
    Whoami(JsonFlag),

    /// Check registry health, readiness, config, and authentication
    Doctor(JsonFlag),

    /// Publish a file, directory, or stdin ('-') as a new artifact or next version
    Push(PushArgs),

    /// List or search published artifacts
    List(ListArgs),

    /// Fetch artifact metadata, version history, and URLs
    Get(GetArgs),

    /// List immutable versions of an artifact
    Versions(VersionsArgs),

    /// Download and safely extract an artifact version ZIP to a local directory
    Pull(PullArgs),

    /// Create a share link with optional version pinning, expiry, and passcode
    Share(ShareArgs),

    /// List active and revoked share links for an artifact
    Shares(SharesArgs),

    /// Immediately revoke an existing share link
    Revoke(RevokeArgs),

    /// Soft-delete an artifact from the registry
    Delete(DeleteArgs),

    /// Open an artifact in the default web browser
    Open(OpenArgs),

    /// Generate shell completion scripts (bash, zsh, fish, powershell)
    Completions(CompletionsArgs),
}

#[derive(Debug, Args)]
pub struct JsonFlag {
    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct LoginArgs {
    /// Registry base URL (e.g. https://artifacts.example.com)
    #[arg(long)]
    pub url: String,

    /// Scoped API key (oa_live_...)
    #[arg(long, conflicts_with = "key_stdin")]
    pub key: Option<String>,

    /// Read API key from stdin (avoids exposing secrets in shell history)
    #[arg(long, default_value_t = false)]
    pub key_stdin: bool,

    /// Skip live verification against /api/v1/auth/me before saving
    #[arg(long, default_value_t = false)]
    pub no_verify: bool,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PushArgs {
    /// File path, directory path, or '-' to read artifact source from stdin
    pub path: String,

    /// Artifact title
    #[arg(long)]
    pub title: Option<String>,

    /// Format: html | react | markdown | svg | mermaid (auto-detected if omitted)
    #[arg(long)]
    pub format: Option<ArtifactFormat>,

    /// Visibility: private | unlisted | public
    #[arg(long, default_value = "unlisted")]
    pub visibility: ArtifactVisibility,

    /// Existing artifact ID or slug to push the next immutable version to
    #[arg(long)]
    pub artifact: Option<String>,

    /// Explicit entry file inside multi-file bundle (or filename when reading from stdin)
    #[arg(long)]
    pub entry: Option<String>,

    /// Artifact description
    #[arg(long)]
    pub description: Option<String>,

    /// Comma-separated tags
    #[arg(long)]
    pub tags: Option<String>,

    /// Default share link expiry (e.g. 7d, 24h, 30m, or ISO-8601 timestamp)
    #[arg(long)]
    pub expires: Option<String>,

    /// Optional passcode to lock default share link
    #[arg(long)]
    pub passcode: Option<String>,

    /// Do not apply .gitignore rules when walking directories
    #[arg(long, default_value_t = false)]
    pub no_gitignore: bool,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct ListArgs {
    /// Search query across title, description, and slug
    #[arg(long)]
    pub query: Option<String>,

    /// Filter by artifact format
    #[arg(long)]
    pub format: Option<ArtifactFormat>,

    /// Filter by visibility
    #[arg(long)]
    pub visibility: Option<ArtifactVisibility>,

    /// Filter by tag
    #[arg(long)]
    pub tag: Option<String>,

    /// Maximum items to return
    #[arg(long)]
    pub limit: Option<u32>,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct GetArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Specific version number (defaults to latest)
    #[arg(long)]
    pub version: Option<u32>,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct VersionsArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PullArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Version number to pull (defaults to latest)
    #[arg(long)]
    pub version: Option<u32>,

    /// Output directory (defaults to ./<slug>-v<version>)
    #[arg(long, short)]
    pub out: Option<String>,

    /// Overwrite existing output directory contents if non-empty
    #[arg(long, default_value_t = false)]
    pub force: bool,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct ShareArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Pin share link to a specific version number
    #[arg(long)]
    pub pin: Option<u32>,

    /// Share expiry (e.g. 7d, 24h, or ISO-8601)
    #[arg(long)]
    pub expires: Option<String>,

    /// Optional passcode
    #[arg(long)]
    pub passcode: Option<String>,

    /// Optional share label
    #[arg(long)]
    pub label: Option<String>,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct SharesArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct RevokeArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Share link ID (shr_...)
    pub share_id: String,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct DeleteArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Skip confirmation check
    #[arg(long, short = 'y', default_value_t = false)]
    pub yes: bool,

    /// Emit machine-readable JSON output
    #[arg(long, default_value_t = false)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct OpenArgs {
    /// Artifact ID or slug
    pub id_or_slug: String,

    /// Specific version number
    #[arg(long)]
    pub version: Option<u32>,
}

#[derive(Debug, Args)]
pub struct CompletionsArgs {
    /// Target shell
    pub shell: Shell,
}
