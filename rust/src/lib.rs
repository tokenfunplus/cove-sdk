//! Native asynchronous and blocking clients for the local Cove desktop API.
//!
//! Run model operations off the UI thread. Clones share a grant, cancellation
//! and revocation. Call [Cove::disconnect] when finished, including on quit.
//!
//! ```no_run
//! use cove_desktop::{Cove, CoveError};
//! # fn example(code: &str) -> Result<String, CoveError> {
//! let client = Cove::connect(code)?;
//! let result = client.models().and_then(|models| {
//!     let model = models.first().ok_or(CoveError::ModelUnavailable)?;
//!     client.generate_local("Name three colors.", &model.id)
//! });
//! client.disconnect()?;
//! result
//! # }
//! ```
#![forbid(unsafe_code)]

mod blocking;
mod error;
mod generation;
mod session;
mod transport;

use base64::{engine::general_purpose::STANDARD, Engine};
pub use blocking::Cove;
pub use error::{CoveError, Result};
use generation::read_answer;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use session::Operation;
pub use session::{AsyncCove, ConnectFailure};
use std::{collections::HashSet, path::Path};
pub use tokio_util::sync::CancellationToken;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(try_from = "Map<String, Value>")]
pub struct LocalModel {
    pub id: String,
    pub name: String,
}

impl TryFrom<Map<String, Value>> for LocalModel {
    type Error = CoveError;

    fn try_from(mut fields: Map<String, Value>) -> Result<Self> {
        let (Some(Value::String(id)), Some(Value::String(name))) =
            (fields.remove("id"), fields.remove("name"))
        else {
            return Err(CoveError::Unavailable);
        };
        validate(&id, 255, CoveError::Unavailable)?;
        Ok(Self { id, name })
    }
}

#[derive(Debug, Deserialize)]
struct ToolModel {
    capability: String,
    #[serde(flatten)]
    model: LocalModel,
}

#[derive(Debug, Deserialize)]
pub struct DesktopTools {
    pub capabilities: Vec<String>,
    models: Vec<ToolModel>,
}

impl DesktopTools {
    /// A granted capability may not have any installed models.
    pub fn models_for(&self, capability: &str) -> Vec<LocalModel> {
        self.models
            .iter()
            .filter(|item| item.capability == capability)
            .map(|item| item.model.clone())
            .collect()
    }
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(try_from = "Map<String, Value>")]
pub struct DocumentMatch {
    pub text: String,
    pub score: f64,
    pub page: Option<u32>,
}

impl TryFrom<Map<String, Value>> for DocumentMatch {
    type Error = CoveError;

    fn try_from(mut fields: Map<String, Value>) -> Result<Self> {
        let Some(Value::String(text)) = fields.remove("text") else {
            return Err(CoveError::ProcessingFailed);
        };
        let score = fields
            .get("score")
            .and_then(Value::as_f64)
            .ok_or(CoveError::ProcessingFailed)?;
        let page = match fields.remove("page") {
            None => None,
            Some(number) => Some(
                number
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .filter(|n| *n > 0)
                    .ok_or(CoveError::ProcessingFailed)?,
            ),
        };
        Ok(Self { text, score, page })
    }
}

fn secret(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn validate(text: &str, limit: usize, error: CoveError) -> Result<()> {
    if text.trim().is_empty() || text.contains('\0') || text.chars().count() > limit {
        return Err(error);
    }
    Ok(())
}

impl AsyncCove {
    pub async fn models(&self) -> Result<Vec<LocalModel>> {
        self.models_with_cancel(&CancellationToken::new()).await
    }

    pub async fn models_with_cancel(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<Vec<LocalModel>> {
        #[derive(Deserialize)]
        struct Models {
            models: Vec<LocalModel>,
        }
        self.exchange("models", cancellation, |op| async move {
            Ok(op.json::<Models>(None).await?.models)
        })
        .await
    }

    pub async fn tools(&self) -> Result<DesktopTools> {
        self.tools_with_cancel(&CancellationToken::new()).await
    }

    pub async fn tools_with_cancel(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<DesktopTools> {
        self.exchange("tools", cancellation, |op| async move {
            let mut tools: DesktopTools = op.json(None).await?;
            if tools.capabilities.iter().collect::<HashSet<_>>().len() != tools.capabilities.len() {
                return Err(CoveError::Unavailable);
            }
            tools
                .capabilities
                .retain(|name| matches!(name.as_str(), "ocr" | "transcribe" | "image" | "search"));
            tools
                .models
                .retain(|model| tools.capabilities.contains(&model.capability));
            Ok(tools)
        })
        .await
    }

    pub async fn generate_local(&self, prompt: &str, model_id: &str) -> Result<String> {
        self.generate_local_with_cancel(prompt, model_id, &CancellationToken::new())
            .await
    }

    pub async fn generate_local_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<String> {
        self.generate_stream_with_cancel(prompt, model_id, cancellation, |_| {})
            .await
    }

    /// Each update replaces the whole displayed answer, including model revisions.
    pub async fn generate_stream(
        &self,
        prompt: &str,
        model_id: &str,
        on_update: impl FnMut(&str),
    ) -> Result<String> {
        self.generate_stream_with_cancel(prompt, model_id, &CancellationToken::new(), on_update)
            .await
    }

    pub async fn generate_stream_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
        mut on_update: impl FnMut(&str),
    ) -> Result<String> {
        self.generate_stream_events_with_cancel(prompt, model_id, cancellation, |answer, _| {
            on_update(answer)
        })
        .await
    }

    /// The second callback argument is the host's reset flag, even if the
    /// replacement starts with the same text as the previous answer.
    pub async fn generate_stream_events_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
        mut on_update: impl FnMut(&str, bool),
    ) -> Result<String> {
        self.exchange("generate", cancellation, |op| async move {
            validate(prompt, 12000, CoveError::InvalidPrompt)?;
            validate(model_id, 255, CoveError::ModelUnavailable)?;
            let body = json!({"prompt":prompt,"model_id":model_id}).to_string();
            let reply = op.send(Some(body)).await?;
            read_answer(reply.body, &op.call, &mut on_update).await
        })
        .await
    }

    pub async fn recognize_text(&self, data: &[u8], name: &str, model_id: &str) -> Result<String> {
        self.recognize_text_with_cancel(data, name, model_id, &CancellationToken::new())
            .await
    }

    pub async fn recognize_text_with_cancel(
        &self,
        data: &[u8],
        name: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<String> {
        self.exchange("ocr", cancellation, |op| async move {
            let body = file_body(&op, data, name, model_id, None).await?;
            Ok(op.json::<Text>(Some(body)).await?.text)
        })
        .await
    }

    /// Use an empty language for automatic detection, or en, zh or ja.
    pub async fn transcribe(
        &self,
        data: &[u8],
        name: &str,
        model_id: &str,
        language: &str,
    ) -> Result<String> {
        self.transcribe_with_cancel(data, name, model_id, language, &CancellationToken::new())
            .await
    }

    pub async fn transcribe_with_cancel(
        &self,
        data: &[u8],
        name: &str,
        model_id: &str,
        language: &str,
        cancellation: &CancellationToken,
    ) -> Result<String> {
        self.exchange("transcribe", cancellation, |op| async move {
            if !matches!(language, "" | "en" | "zh" | "ja") {
                return Err(CoveError::InvalidFile);
            }
            let body = file_body(&op, data, name, model_id, Some(("language", language))).await?;
            Ok(op.json::<Text>(Some(body)).await?.text)
        })
        .await
    }

    pub async fn generate_image(&self, prompt: &str, model_id: &str) -> Result<Vec<u8>> {
        self.generate_image_with_cancel(prompt, model_id, &CancellationToken::new())
            .await
    }

    pub async fn generate_image_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Vec<u8>> {
        #[derive(Deserialize)]
        struct Image {
            png_base64: String,
        }
        self.exchange("image", cancellation, |op| async move {
            validate(prompt, 1000, CoveError::InvalidImagePrompt)?;
            validate(model_id, 255, CoveError::ModelUnavailable)?;
            let body = json!({"prompt":prompt,"model_id":model_id}).to_string();
            let image: Image = op.json(Some(body)).await?;
            let png = STANDARD
                .decode(image.png_base64)
                .map_err(|_| CoveError::ProcessingFailed)?;
            if png.len() > 2 << 20 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err(CoveError::ProcessingFailed);
            }
            Ok(png)
        })
        .await
    }

    pub async fn search_document(
        &self,
        data: &[u8],
        name: &str,
        query: &str,
        model_id: &str,
    ) -> Result<Vec<DocumentMatch>> {
        self.search_document_with_cancel(data, name, query, model_id, &CancellationToken::new())
            .await
    }

    pub async fn search_document_with_cancel(
        &self,
        data: &[u8],
        name: &str,
        query: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Vec<DocumentMatch>> {
        #[derive(Deserialize)]
        struct Matches {
            matches: Vec<DocumentMatch>,
        }
        self.exchange("search", cancellation, |op| async move {
            validate(query, 400, CoveError::InvalidQuery)?;
            let body = file_body(&op, data, name, model_id, Some(("query", query))).await?;
            let hits: Matches = op.json(Some(body)).await?;
            if hits.matches.len() > 5 {
                return Err(CoveError::ProcessingFailed);
            }
            Ok(hits.matches)
        })
        .await
    }
}

#[derive(Deserialize)]
struct Text {
    text: String,
}

async fn file_body(
    op: &Operation,
    data: &[u8],
    name: &str,
    model_id: &str,
    extra: Option<(&str, &str)>,
) -> Result<String> {
    let tool = op.route;
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let limit = if tool == "transcribe" {
        16 << 20
    } else {
        4 << 20
    };
    let allowed = matches!(
        (tool, ext.as_str()),
        ("ocr", "png" | "jpg" | "jpeg" | "pdf")
            | (
                "transcribe",
                "wav" | "m4a" | "mp3" | "aac" | "aiff" | "caf" | "flac"
            )
            | ("search", "txt" | "md" | "markdown" | "pdf")
    );
    if !allowed || data.is_empty() || data.len() > limit {
        return Err(CoveError::InvalidFile);
    }
    validate(model_id, 255, CoveError::ModelUnavailable)?;
    let mut body = json!({"name":format!("input.{ext}"),"model_id":model_id});
    if let Some((key, value)) = extra {
        body[key] = value.into();
    }
    let data = data.to_vec();
    let call = op.call.as_ref().clone();
    // Only CPU work runs on a blocking worker. It never owns the request or
    // dispatches an upload, so cancelling the operation cannot send the file.
    transport::runtime()?
        .spawn_blocking(move || {
            call.check()?;
            let mut encoded = String::with_capacity(data.len().div_ceil(3) * 4);
            // Only the final block may contain Base64 padding.
            for block in data.chunks(3 * 32 * 1024) {
                call.check()?;
                STANDARD.encode_string(block, &mut encoded);
            }
            call.check()?;
            body["data_base64"] = Value::String(encoded);
            Ok(body.to_string())
        })
        .await
        .map_err(|_| CoveError::Unavailable)?
}
