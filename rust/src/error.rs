use std::fmt;

pub type Result<T> = std::result::Result<T, CoveError>;

/// Stable desktop API errors. No request credentials or server diagnostics are retained.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoveError {
    InvalidCode,
    Disconnected,
    RevocationUnconfirmed,
    InvalidPrompt,
    ModelUnavailable,
    PermissionDenied,
    InvalidFile,
    InvalidQuery,
    InvalidImagePrompt,
    ProcessingFailed,
    Busy,
    Cancelled,
    Unavailable,
    Incomplete,
}

impl CoveError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidCode => "invalidCode",
            Self::Disconnected => "disconnected",
            Self::RevocationUnconfirmed => "revocationUnconfirmed",
            Self::InvalidPrompt => "invalidPrompt",
            Self::ModelUnavailable => "modelUnavailable",
            Self::PermissionDenied => "permissionDenied",
            Self::InvalidFile => "invalidFile",
            Self::InvalidQuery => "invalidQuery",
            Self::InvalidImagePrompt => "invalidImagePrompt",
            Self::ProcessingFailed => "processingFailed",
            Self::Busy => "busy",
            Self::Cancelled => "cancelled",
            Self::Unavailable => "unavailable",
            Self::Incomplete => "incomplete",
        }
    }

    pub(crate) fn status(route: &str, status: u16) -> Self {
        match (route, status) {
            ("pair", 400 | 401 | 413) => Self::InvalidCode,
            (_, 401) => Self::Disconnected,
            ("confirm", _) => Self::Unavailable,
            ("generate", 400 | 413) => Self::InvalidPrompt,
            ("image", 400 | 413) => Self::InvalidImagePrompt,
            (_, 400 | 413) => Self::InvalidFile,
            (_, 403) => Self::PermissionDenied,
            (_, 409) => Self::Busy,
            (_, 422) => Self::ModelUnavailable,
            (_, 502) => Self::ProcessingFailed,
            _ => Self::Unavailable,
        }
    }
}

impl fmt::Display for CoveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidCode => "Create a new desktop code in Cove and paste the entire code.",
            Self::Disconnected => "Access expired or was revoked. Pair with Cove again.",
            Self::RevocationUnconfirmed => "Could not confirm disconnection. Revoke access in Cove under Settings > General > Desktop apps.",
            Self::InvalidPrompt => "Enter a prompt of up to 12,000 characters.",
            Self::ModelUnavailable => "Refresh models and choose an installed model for this tool.",
            Self::PermissionDenied => "Pair again with this tool enabled in Cove.",
            Self::InvalidFile => "Check the file type, size and contents.",
            Self::InvalidQuery => "Enter a search query of up to 400 characters.",
            Self::InvalidImagePrompt => "Enter an image description of up to 1,000 characters.",
            Self::ProcessingFailed => "The local model could not process this input.",
            Self::Busy => "Wait for the current request to stop before starting another.",
            Self::Cancelled => "The local request was cancelled.",
            Self::Unavailable => "Check that Cove is running and supports desktop apps.",
            Self::Incomplete => "Generation stopped before the answer was complete.",
        })
    }
}

impl std::error::Error for CoveError {}

impl From<std::io::Error> for CoveError {
    fn from(_: std::io::Error) -> Self {
        Self::Unavailable
    }
}
