use crate::error::{OaError, Result};
use crate::models::{
    ApiErrorBody, ArtifactDetailResponse, AuthMeResponse, CollectedFile, CreateArtifactParams,
    CreateArtifactResponse, CreateShareParams, CreateShareResponse, HealthResponse,
    ListArtifactsQuery, ListArtifactsResponse, ListSharesResponse, PublicConfigResponse,
    PublishVersionParams,
};
use async_trait::async_trait;
use reqwest::multipart::{Form, Part};
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::time::Duration;

const MULTIPART_THRESHOLD_BYTES: usize = 1024 * 1024; // 1 MiB

#[async_trait]
pub trait RegistryApi: Send + Sync {
    async fn healthz(&self) -> Result<HealthResponse>;
    async fn readyz(&self) -> Result<HealthResponse>;
    async fn public_config(&self) -> Result<PublicConfigResponse>;
    async fn auth_me(&self) -> Result<AuthMeResponse>;

    async fn create_artifact(&self, params: CreateArtifactParams)
    -> Result<CreateArtifactResponse>;
    async fn publish_version(
        &self,
        id_or_slug: &str,
        params: PublishVersionParams,
    ) -> Result<CreateArtifactResponse>;
    async fn list_artifacts(&self, query: ListArtifactsQuery) -> Result<ListArtifactsResponse>;
    async fn get_artifact(
        &self,
        id_or_slug: &str,
        version: Option<u32>,
    ) -> Result<ArtifactDetailResponse>;
    async fn delete_artifact(&self, id_or_slug: &str) -> Result<()>;
    async fn download_version_zip(&self, id_or_slug: &str, version: u32) -> Result<Vec<u8>>;

    async fn create_share(
        &self,
        id_or_slug: &str,
        params: CreateShareParams,
    ) -> Result<CreateShareResponse>;
    async fn list_shares(&self, id_or_slug: &str) -> Result<ListSharesResponse>;
    async fn revoke_share(&self, id_or_slug: &str, share_id: &str) -> Result<()>;
}

#[derive(Debug, Clone)]
pub struct HttpRegistryClient {
    base_url: String,
    api_key: Option<String>,
    http: reqwest::Client,
}

impl HttpRegistryClient {
    pub fn new(base_url: impl Into<String>, api_key: Option<String>) -> Result<Self> {
        let normalized_url = base_url.into().trim().trim_end_matches('/').to_string();
        let is_loopback = normalized_url.starts_with("http://127.0.0.1")
            || normalized_url.starts_with("http://localhost")
            || normalized_url.starts_with("http://[::1]")
            || normalized_url.starts_with("https://127.0.0.1")
            || normalized_url.starts_with("https://localhost");

        let mut builder = reqwest::Client::builder()
            .user_agent(concat!("open-artifacts-cli/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(60));
        if is_loopback {
            builder = builder.no_proxy();
        }
        let http = builder.build().map_err(|e| OaError::Network {
            message: format!("failed to initialize HTTP client: {e}"),
        })?;
        Ok(Self {
            base_url: normalized_url,
            api_key,
            http,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    fn with_auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        if let Some(ref key) = self.api_key {
            req.bearer_auth(key)
        } else {
            req
        }
    }

    async fn decode_json<T: DeserializeOwned>(&self, res: reqwest::Response) -> Result<T> {
        let status = res.status().as_u16();
        let text = res.text().await.map_err(|e| OaError::Network {
            message: format!("failed reading HTTP response body: {e}"),
        })?;

        if (200..300).contains(&status) {
            return serde_json::from_str::<T>(&text).map_err(OaError::Json);
        }

        let err_body = serde_json::from_str::<ApiErrorBody>(&text).ok();
        let message = err_body
            .as_ref()
            .and_then(|b| b.message.clone())
            .unwrap_or_else(|| {
                if text.is_empty() {
                    format!("HTTP {status}")
                } else {
                    text
                }
            });
        let diagnostics = err_body.map(|b| b.diagnostics).unwrap_or_default();
        Err(OaError::from_http_status(status, message, diagnostics))
    }

    async fn check_empty(&self, res: reqwest::Response) -> Result<()> {
        let status = res.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(());
        }
        let text = res.text().await.unwrap_or_default();
        let err_body = serde_json::from_str::<ApiErrorBody>(&text).ok();
        let message = err_body
            .as_ref()
            .and_then(|b| b.message.clone())
            .unwrap_or_else(|| format!("HTTP {status}"));
        let diagnostics = err_body.map(|b| b.diagnostics).unwrap_or_default();
        Err(OaError::from_http_status(status, message, diagnostics))
    }

    fn should_use_multipart(files: &[CollectedFile]) -> bool {
        let total_bytes: usize = files.iter().map(|f| f.bytes.len()).sum();
        total_bytes >= MULTIPART_THRESHOLD_BYTES || files.iter().any(|f| !f.is_text)
    }

    fn build_multipart<M: Serialize>(meta: &M, files: &[CollectedFile]) -> Result<Form> {
        let meta_json = serde_json::to_string(meta)?;
        let mut form = Form::new().text("metadata", meta_json);
        for f in files {
            let mut part = Part::bytes(f.bytes.clone()).file_name(f.path.clone());
            if let Some(ref ct) = f.content_type {
                if let Ok(p) = part.mime_str(ct) {
                    part = p;
                } else {
                    part = Part::bytes(f.bytes.clone()).file_name(f.path.clone());
                }
            }
            form = form.part(f.path.clone(), part);
        }
        Ok(form)
    }
}

fn encode_seg(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateArtifactJsonBody<'a> {
    title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    slug: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
    format: crate::models::ArtifactFormat,
    visibility: crate::models::ArtifactVisibility,
    #[serde(skip_serializing_if = "Option::is_none")]
    tags: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry_file: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    files: Option<Vec<crate::models::BundleFileInput>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    share: Option<&'a crate::models::CreateArtifactShareOptions>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublishVersionJsonBody<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visibility: Option<crate::models::ArtifactVisibility>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tags: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry_file: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    files: Option<Vec<crate::models::BundleFileInput>>,
}

#[async_trait]
impl RegistryApi for HttpRegistryClient {
    async fn healthz(&self) -> Result<HealthResponse> {
        let res = self
            .http
            .get(self.url("/healthz"))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.decode_json(res).await
    }

    async fn readyz(&self) -> Result<HealthResponse> {
        let res = self
            .http
            .get(self.url("/readyz"))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.decode_json(res).await
    }

    async fn public_config(&self) -> Result<PublicConfigResponse> {
        let res = self
            .http
            .get(self.url("/api/v1/config"))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.decode_json(res).await
    }

    async fn auth_me(&self) -> Result<AuthMeResponse> {
        let res = self
            .with_auth(self.http.get(self.url("/api/v1/auth/me")))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.decode_json(res).await
    }

    async fn create_artifact(
        &self,
        params: CreateArtifactParams,
    ) -> Result<CreateArtifactResponse> {
        let req = self.with_auth(self.http.post(self.url("/api/v1/artifacts")));
        let res = if Self::should_use_multipart(&params.files) {
            let meta = CreateArtifactJsonBody {
                title: &params.title,
                slug: params.slug.as_deref(),
                description: params.description.as_deref(),
                format: params.format,
                visibility: params.visibility,
                tags: params.tags.as_deref(),
                entry_file: params.entry_file.as_deref(),
                files: None,
                share: params.share.as_ref(),
            };
            let form = Self::build_multipart(&meta, &params.files)?;
            req.multipart(form).send().await
        } else {
            let body = CreateArtifactJsonBody {
                title: &params.title,
                slug: params.slug.as_deref(),
                description: params.description.as_deref(),
                format: params.format,
                visibility: params.visibility,
                tags: params.tags.as_deref(),
                entry_file: params.entry_file.as_deref(),
                files: Some(params.files.iter().map(|f| f.to_inline_input()).collect()),
                share: params.share.as_ref(),
            };
            req.json(&body).send().await
        }
        .map_err(|e| OaError::Network {
            message: e.to_string(),
        })?;

        self.decode_json(res).await
    }

    async fn publish_version(
        &self,
        id_or_slug: &str,
        params: PublishVersionParams,
    ) -> Result<CreateArtifactResponse> {
        let path = format!("/api/v1/artifacts/{}/versions", encode_seg(id_or_slug));
        let req = self.with_auth(self.http.post(self.url(&path)));
        let res = if Self::should_use_multipart(&params.files) {
            let meta = PublishVersionJsonBody {
                title: params.title.as_deref(),
                description: params.description.as_deref(),
                visibility: params.visibility,
                tags: params.tags.as_deref(),
                entry_file: params.entry_file.as_deref(),
                files: None,
            };
            let form = Self::build_multipart(&meta, &params.files)?;
            req.multipart(form).send().await
        } else {
            let body = PublishVersionJsonBody {
                title: params.title.as_deref(),
                description: params.description.as_deref(),
                visibility: params.visibility,
                tags: params.tags.as_deref(),
                entry_file: params.entry_file.as_deref(),
                files: Some(params.files.iter().map(|f| f.to_inline_input()).collect()),
            };
            req.json(&body).send().await
        }
        .map_err(|e| OaError::Network {
            message: e.to_string(),
        })?;

        self.decode_json(res).await
    }

    async fn list_artifacts(&self, query: ListArtifactsQuery) -> Result<ListArtifactsResponse> {
        let mut pairs: Vec<(&str, String)> = Vec::new();
        if let Some(q) = query.query {
            pairs.push(("q", q));
        }
        if let Some(f) = query.format {
            pairs.push(("format", f.to_string()));
        }
        if let Some(v) = query.visibility {
            pairs.push(("visibility", v.to_string()));
        }
        if let Some(t) = query.tag {
            pairs.push(("tag", t));
        }
        if let Some(l) = query.limit {
            pairs.push(("limit", l.to_string()));
        }
        let res = self
            .with_auth(self.http.get(self.url("/api/v1/artifacts")).query(&pairs))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.decode_json(res).await
    }

    async fn get_artifact(
        &self,
        id_or_slug: &str,
        version: Option<u32>,
    ) -> Result<ArtifactDetailResponse> {
        let path = format!("/api/v1/artifacts/{}", encode_seg(id_or_slug));
        let mut req = self.with_auth(self.http.get(self.url(&path)));
        if let Some(v) = version {
            req = req.query(&[("v", v.to_string())]);
        }
        let res = req.send().await.map_err(|e| OaError::Network {
            message: e.to_string(),
        })?;
        self.decode_json(res).await
    }

    async fn delete_artifact(&self, id_or_slug: &str) -> Result<()> {
        let path = format!("/api/v1/artifacts/{}", encode_seg(id_or_slug));
        let res = self
            .with_auth(self.http.delete(self.url(&path)))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.check_empty(res).await
    }

    async fn download_version_zip(&self, id_or_slug: &str, version: u32) -> Result<Vec<u8>> {
        let path = format!(
            "/api/v1/artifacts/{}/versions/{}/download",
            encode_seg(id_or_slug),
            version
        );
        let res = self
            .with_auth(self.http.get(self.url(&path)))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        let status = res.status().as_u16();
        if (200..300).contains(&status) {
            let bytes = res.bytes().await.map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
            return Ok(bytes.to_vec());
        }
        let text = res.text().await.unwrap_or_default();
        let err_body = serde_json::from_str::<ApiErrorBody>(&text).ok();
        let message = err_body
            .as_ref()
            .and_then(|b| b.message.clone())
            .unwrap_or_else(|| format!("HTTP {status}"));
        Err(OaError::from_http_status(status, message, vec![]))
    }

    async fn create_share(
        &self,
        id_or_slug: &str,
        params: CreateShareParams,
    ) -> Result<CreateShareResponse> {
        let path = format!("/api/v1/artifacts/{}/shares", encode_seg(id_or_slug));
        let res = self
            .with_auth(self.http.post(self.url(&path)).json(&params))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.decode_json(res).await
    }

    async fn list_shares(&self, id_or_slug: &str) -> Result<ListSharesResponse> {
        let path = format!("/api/v1/artifacts/{}/shares", encode_seg(id_or_slug));
        let res = self
            .with_auth(self.http.get(self.url(&path)))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.decode_json(res).await
    }

    async fn revoke_share(&self, id_or_slug: &str, share_id: &str) -> Result<()> {
        let path = format!(
            "/api/v1/artifacts/{}/shares/{}",
            encode_seg(id_or_slug),
            encode_seg(share_id)
        );
        let res = self
            .with_auth(self.http.delete(self.url(&path)))
            .send()
            .await
            .map_err(|e| OaError::Network {
                message: e.to_string(),
            })?;
        self.check_empty(res).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::OaExitCode;
    use crate::models::{ArtifactFormat, ArtifactVisibility};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn maps_http_status_codes_to_stable_exit_codes() {
        let server = MockServer::start().await;

        Mock::given(method("POST"))
            .and(path("/api/v1/artifacts"))
            .and(header("authorization", "Bearer oa_live_test"))
            .respond_with(ResponseTemplate::new(422).set_body_json(serde_json::json!({
                "error": "CompileError",
                "message": "Disallowed Node.js built-in import \"node:fs\"",
                "diagnostics": ["App.tsx:1: Disallowed Node.js built-in import \"node:fs\""]
            })))
            .mount(&server)
            .await;

        Mock::given(method("GET"))
            .and(path("/api/v1/artifacts/missing"))
            .respond_with(ResponseTemplate::new(404).set_body_json(serde_json::json!({
                "error": "NotFoundError",
                "message": "artifact not found"
            })))
            .mount(&server)
            .await;

        Mock::given(method("DELETE"))
            .and(path("/api/v1/artifacts/forbidden"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({
                "error": "ForbiddenError",
                "message": "API key missing required scope: artifacts:delete"
            })))
            .mount(&server)
            .await;

        let client =
            HttpRegistryClient::new(server.uri(), Some("oa_live_test".to_string())).unwrap();

        let compile_err = client
            .create_artifact(CreateArtifactParams {
                title: "Bad React".into(),
                slug: None,
                description: None,
                format: ArtifactFormat::React,
                visibility: ArtifactVisibility::Unlisted,
                tags: None,
                entry_file: None,
                files: vec![CollectedFile {
                    path: "App.tsx".into(),
                    bytes: b"import fs from 'node:fs';".to_vec(),
                    is_text: true,
                    content_type: None,
                }],
                share: None,
            })
            .await
            .unwrap_err();
        assert_eq!(compile_err.exit_code(), OaExitCode::CompileError);
        assert_eq!(compile_err.diagnostics().len(), 1);

        let nf_err = client.get_artifact("missing", None).await.unwrap_err();
        assert_eq!(nf_err.exit_code(), OaExitCode::NotFoundOrExpired);

        let auth_err = client.delete_artifact("forbidden").await.unwrap_err();
        assert_eq!(auth_err.exit_code(), OaExitCode::AuthOrPermission);
    }
}
