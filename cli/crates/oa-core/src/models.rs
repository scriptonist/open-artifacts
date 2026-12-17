use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArtifactFormat {
    Html,
    React,
    Markdown,
    Svg,
    Mermaid,
}

impl fmt::Display for ArtifactFormat {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ArtifactFormat::Html => write!(f, "html"),
            ArtifactFormat::React => write!(f, "react"),
            ArtifactFormat::Markdown => write!(f, "markdown"),
            ArtifactFormat::Svg => write!(f, "svg"),
            ArtifactFormat::Mermaid => write!(f, "mermaid"),
        }
    }
}

impl FromStr for ArtifactFormat {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "html" => Ok(Self::Html),
            "react" | "tsx" | "jsx" => Ok(Self::React),
            "markdown" | "md" => Ok(Self::Markdown),
            "svg" => Ok(Self::Svg),
            "mermaid" | "mmd" => Ok(Self::Mermaid),
            other => Err(format!(
                "invalid format '{other}' (expected html, react, markdown, svg, or mermaid)"
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArtifactVisibility {
    Private,
    Unlisted,
    Public,
}

impl fmt::Display for ArtifactVisibility {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ArtifactVisibility::Private => write!(f, "private"),
            ArtifactVisibility::Unlisted => write!(f, "unlisted"),
            ArtifactVisibility::Public => write!(f, "public"),
        }
    }
}

impl FromStr for ArtifactVisibility {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "private" => Ok(Self::Private),
            "unlisted" => Ok(Self::Unlisted),
            "public" => Ok(Self::Public),
            other => Err(format!(
                "invalid visibility '{other}' (expected private, unlisted, or public)"
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleFileInput {
    pub path: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CollectedFile {
    pub path: String,
    pub bytes: Vec<u8>,
    pub is_text: bool,
    pub content_type: Option<String>,
}

impl CollectedFile {
    pub fn to_inline_input(&self) -> BundleFileInput {
        use base64::Engine;
        if self.is_text {
            match String::from_utf8(self.bytes.clone()) {
                Ok(text) => BundleFileInput {
                    path: self.path.clone(),
                    content: text,
                    encoding: Some("utf8".to_string()),
                    content_type: self.content_type.clone(),
                },
                Err(_) => BundleFileInput {
                    path: self.path.clone(),
                    content: base64::engine::general_purpose::STANDARD.encode(&self.bytes),
                    encoding: Some("base64".to_string()),
                    content_type: self.content_type.clone(),
                },
            }
        } else {
            BundleFileInput {
                path: self.path.clone(),
                content: base64::engine::general_purpose::STANDARD.encode(&self.bytes),
                encoding: Some("base64".to_string()),
                content_type: self.content_type.clone(),
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFileEntry {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String,
    pub slug: String,
    pub owner_id: String,
    pub title: String,
    pub description: String,
    pub format: ArtifactFormat,
    pub visibility: ArtifactVisibility,
    pub tags: Vec<String>,
    pub latest_version: u32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactVersion {
    pub id: String,
    pub artifact_id: String,
    pub version_number: u32,
    pub entry_file: String,
    #[serde(default)]
    pub manifest: Vec<ManifestFileEntry>,
    #[serde(default)]
    pub dist_manifest: Vec<ManifestFileEntry>,
    pub content_hash: String,
    pub total_bytes: u64,
    pub storage_prefix: String,
    pub compile_status: String,
    pub compile_log: Option<String>,
    pub created_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareLink {
    pub id: String,
    pub artifact_id: String,
    pub pinned_version: Option<u32>,
    pub token: String,
    pub label: String,
    pub has_passcode: bool,
    pub expires_at: Option<String>,
    pub view_count: u64,
    pub revoked_at: Option<String>,
    pub created_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateArtifactShareOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passcode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin_version: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct CreateArtifactParams {
    pub title: String,
    pub slug: Option<String>,
    pub description: Option<String>,
    pub format: ArtifactFormat,
    pub visibility: ArtifactVisibility,
    pub tags: Option<Vec<String>>,
    pub entry_file: Option<String>,
    pub files: Vec<CollectedFile>,
    pub share: Option<CreateArtifactShareOptions>,
}

#[derive(Debug, Clone)]
pub struct PublishVersionParams {
    pub title: Option<String>,
    pub description: Option<String>,
    pub visibility: Option<ArtifactVisibility>,
    pub tags: Option<Vec<String>>,
    pub entry_file: Option<String>,
    pub files: Vec<CollectedFile>,
}

#[derive(Debug, Clone, Default)]
pub struct ListArtifactsQuery {
    pub query: Option<String>,
    pub format: Option<ArtifactFormat>,
    pub visibility: Option<ArtifactVisibility>,
    pub tag: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pinned_version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passcode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

// ==================== API RESPONSE DTOS ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateArtifactResponse {
    pub artifact: Artifact,
    pub version: ArtifactVersion,
    pub share_link: Option<ShareLink>,
    pub view_url: String,
    pub share_url: Option<String>,
    pub preview_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactDetailResponse {
    pub artifact: Artifact,
    pub versions: Vec<ArtifactVersion>,
    pub active_version: ArtifactVersion,
    pub preview_token: String,
    pub preview_url: String,
    pub view_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListArtifactsResponse {
    pub artifacts: Vec<Artifact>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareResponse {
    pub share: ShareLink,
    pub share_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSharesResponse {
    pub shares: Vec<ShareLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthPrincipalInfo {
    pub user_id: String,
    pub email: String,
    pub role: String,
    pub kind: String,
    pub scopes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthMeResponse {
    pub authenticated: bool,
    pub principal: Option<AuthPrincipalInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicConfigResponse {
    pub auth_mode: String,
    pub oidc_enabled: bool,
    pub preview_origin: Option<String>,
    pub public_base_url: String,
    #[serde(default)]
    pub formats: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiErrorBody {
    pub error: Option<String>,
    pub message: Option<String>,
    #[serde(default)]
    pub diagnostics: Vec<String>,
}
