use crate::error::{OaError, Result};
use directories::BaseDirs;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredCredentials {
    pub url: String,
    pub api_key: String,
}

pub trait CredentialStore: Send + Sync {
    fn config_path(&self) -> PathBuf;
    fn load(&self) -> Result<Option<StoredCredentials>>;
    fn save(&self, creds: &StoredCredentials) -> Result<()>;
}

#[derive(Debug, Clone)]
pub struct FileCredentialStore {
    path: PathBuf,
}

impl FileCredentialStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn from_env_or_default() -> Self {
        if let Ok(custom) = std::env::var("OA_CONFIG_PATH") {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                return Self::new(PathBuf::from(trimmed));
            }
        }
        let default_path = BaseDirs::new()
            .map(|d| d.config_dir().join("open-artifacts").join("config.json"))
            .unwrap_or_else(|| PathBuf::from(".open-artifacts-config.json"));
        Self::new(default_path)
    }
}

impl CredentialStore for FileCredentialStore {
    fn config_path(&self) -> PathBuf {
        self.path.clone()
    }

    fn load(&self) -> Result<Option<StoredCredentials>> {
        if !self.path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&self.path)?;
        let creds: StoredCredentials = serde_json::from_str(&raw)?;
        Ok(Some(creds))
    }

    fn save(&self, creds: &StoredCredentials) -> Result<()> {
        if let Some(parent) = self.path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let normalized = StoredCredentials {
            url: creds.url.trim().trim_end_matches('/').to_string(),
            api_key: creds.api_key.trim().to_string(),
        };
        let payload = serde_json::to_string_pretty(&normalized)?;
        let tmp_path = self.path.with_extension("json.tmp");
        fs::write(&tmp_path, payload)?;
        set_owner_only_perms(&tmp_path)?;
        fs::rename(&tmp_path, &self.path)?;
        set_owner_only_perms(&self.path)?;
        Ok(())
    }
}

#[cfg(unix)]
fn set_owner_only_perms(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_owner_only_perms(_path: &Path) -> Result<()> {
    Ok(())
}

/// Resolves credentials using strict precedence:
/// CLI flags > environment variables (`OA_API_URL`, `OA_API_KEY`) > config file.
pub fn resolve_credentials(
    flag_url: Option<&str>,
    flag_key: Option<&str>,
    store: &dyn CredentialStore,
) -> Result<StoredCredentials> {
    let env_url = std::env::var("OA_API_URL")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let env_key = std::env::var("OA_API_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let stored = store.load().ok().flatten();

    let url = flag_url
        .map(str::to_string)
        .or(env_url)
        .or_else(|| stored.as_ref().map(|c| c.url.clone()))
        .map(|u| u.trim().trim_end_matches('/').to_string())
        .filter(|u| !u.is_empty());

    let api_key = flag_key
        .map(str::to_string)
        .or(env_key)
        .or_else(|| stored.as_ref().map(|c| c.api_key.clone()))
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());

    match (url, api_key) {
        (Some(url), Some(api_key)) => Ok(StoredCredentials { url, api_key }),
        _ => Err(OaError::MissingCredentials {
            message: "Missing Open Artifacts credentials. Run `oa login --url <url> --key <oa_live_...>` or set OA_API_URL and OA_API_KEY.".to_string(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_loads_credentials_with_0600_perms() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("config.json");
        let store = FileCredentialStore::new(path.clone());

        assert!(store.load().unwrap().is_none());
        store
            .save(&StoredCredentials {
                url: "https://artifacts.example.com/".to_string(),
                api_key: "oa_live_secret123".to_string(),
            })
            .unwrap();

        let loaded = store.load().unwrap().unwrap();
        assert_eq!(loaded.url, "https://artifacts.example.com");
        assert_eq!(loaded.api_key, "oa_live_secret123");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }
}
