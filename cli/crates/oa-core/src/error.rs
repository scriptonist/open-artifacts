use std::process::ExitCode;
use thiserror::Error;

/// Stable process exit codes documented for coding agents and shell scripts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum OaExitCode {
    Success = 0,
    UsageOrValidation = 2,
    AuthOrPermission = 3,
    NotFoundOrExpired = 4,
    CompileError = 5,
    TransportOrServer = 6,
}

impl From<OaExitCode> for ExitCode {
    fn from(code: OaExitCode) -> Self {
        ExitCode::from(code as u8)
    }
}

#[derive(Debug, Error)]
pub enum OaError {
    #[error("validation error: {message}")]
    Validation { message: String },

    #[error("missing credentials: {message}")]
    MissingCredentials { message: String },

    #[error("unauthorized ({status}): {message}")]
    Auth { status: u16, message: String },

    #[error("not found ({status}): {message}")]
    NotFound { status: u16, message: String },

    #[error("conflict (409): {message}")]
    Conflict { message: String },

    #[error("artifact compile error: {message}")]
    Compile {
        message: String,
        diagnostics: Vec<String>,
    },

    #[error("server error ({status}): {message}")]
    Server { status: u16, message: String },

    #[error("network error: {message}")]
    Network { message: String },

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
}

impl OaError {
    pub fn exit_code(&self) -> OaExitCode {
        match self {
            OaError::Validation { .. } | OaError::Conflict { .. } => OaExitCode::UsageOrValidation,
            OaError::MissingCredentials { .. } | OaError::Auth { .. } => {
                OaExitCode::AuthOrPermission
            }
            OaError::NotFound { .. } => OaExitCode::NotFoundOrExpired,
            OaError::Compile { .. } => OaExitCode::CompileError,
            OaError::Server { .. }
            | OaError::Network { .. }
            | OaError::Io(_)
            | OaError::Json(_) => OaExitCode::TransportOrServer,
        }
    }

    pub fn diagnostics(&self) -> &[String] {
        match self {
            OaError::Compile { diagnostics, .. } => diagnostics,
            _ => &[],
        }
    }

    pub fn from_http_status(status: u16, message: String, diagnostics: Vec<String>) -> Self {
        match status {
            400 | 413 => OaError::Validation { message },
            401 | 403 => OaError::Auth { status, message },
            404 | 410 => OaError::NotFound { status, message },
            409 => OaError::Conflict { message },
            422 => OaError::Compile {
                message,
                diagnostics,
            },
            _ => OaError::Server { status, message },
        }
    }
}

pub type Result<T> = std::result::Result<T, OaError>;
