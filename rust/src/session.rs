use super::{secret, CancellationToken, CoveError, Result};
use crate::transport::{request, runtime, Call, Reply};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::{
    future::Future,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
};

/// Pairing outcome without credentials. Dispatch alone cannot tell whether
/// the host consumed the code. A returned bearer confirms consumption.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConnectFailure {
    pub error: CoveError,
    pub dispatched: bool,
    pub code_consumed: bool,
}

impl std::fmt::Display for ConnectFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Display::fmt(&self.error, f)
    }
}
impl std::error::Error for ConnectFailure {}

struct State {
    token: Option<String>,
    closing: bool,
    calls: Vec<Weak<Call>>,
}

impl State {
    fn cancel(&self) {
        for call in self.calls.iter().filter_map(Weak::upgrade) {
            call.cancel();
        }
    }
}

struct Connection {
    port: u16,
    cancellation: CancellationToken,
    state: Mutex<State>,
    revoking: tokio::sync::Mutex<()>,
}

/// A shared, in-memory desktop grant. Clones share cancellation and revocation.
/// Call [AsyncCove::disconnect] when done, including on application exit.
#[derive(Clone)]
pub struct AsyncCove(Arc<Connection>);

// A completed handshake may outlive the future waiting for it. Until the caller
// claims the client, the grant remains owned by the rollback guard.
struct PendingGrant(Option<AsyncCove>);

impl Drop for PendingGrant {
    fn drop(&mut self) {
        if let Some(client) = self.0.take() {
            if let Ok(io) = runtime() {
                io.spawn(async move {
                    let _ = client.revoke(&CancellationToken::new()).await;
                });
            }
        }
    }
}

fn parse_code(pairing_code: &str) -> Result<(u16, String)> {
    let (number, code) = pairing_code
        .trim()
        .strip_prefix("cove1.")
        .and_then(|s| s.split_once('.'))
        .ok_or(CoveError::InvalidCode)?;
    let port = number.parse::<u16>().map_err(|_| CoveError::InvalidCode)?;
    if port == 0 || number != port.to_string() || !secret(code) {
        return Err(CoveError::InvalidCode);
    }
    Ok((port, json!({"code":code}).to_string()))
}

impl AsyncCove {
    pub async fn connect(pairing_code: &str) -> Result<Self> {
        Self::connect_with_cancel(pairing_code, &CancellationToken::new()).await
    }

    /// The token applies to pairing and the resulting session. After cancellation
    /// only disconnect remains available. Pairing is rolled back if this future is dropped.
    pub async fn connect_with_cancel(
        pairing_code: &str,
        cancellation: &CancellationToken,
    ) -> Result<Self> {
        Self::connect_detailed(pairing_code, cancellation)
            .await
            .map_err(|failure| failure.error)
    }

    /// Return explicit pairing progress when the connection cannot be delivered.
    pub async fn connect_detailed(
        pairing_code: &str,
        cancellation: &CancellationToken,
    ) -> std::result::Result<Self, ConnectFailure> {
        let dispatched = Arc::new(AtomicBool::new(false));
        let consumed = Arc::new(AtomicBool::new(false));
        let failure = |error| ConnectFailure {
            error: if cancellation.is_cancelled() && error != CoveError::RevocationUnconfirmed {
                CoveError::Cancelled
            } else {
                error
            },
            dispatched: dispatched.load(Ordering::Acquire),
            code_consumed: consumed.load(Ordering::Acquire),
        };
        if cancellation.is_cancelled() {
            return Err(failure(CoveError::Cancelled));
        }
        let (port, body) = parse_code(pairing_code).map_err(failure)?;
        let abandoned = CancellationToken::new();
        let _cancel_on_drop = abandoned.clone().drop_guard();
        let pairing = Call::pairing(abandoned, cancellation.clone(), dispatched.clone());
        // Dropping a JoinHandle detaches the handshake. The I/O worker still
        // learns the bearer and revokes it if the caller has gone away.
        let mut pending = runtime()
            .map_err(failure)?
            .spawn(Self::pair(
                port,
                body,
                pairing,
                cancellation.clone(),
                consumed.clone(),
            ))
            .await
            .map_err(|_| failure(CoveError::Unavailable))?
            .map_err(failure)?;
        if cancellation.is_cancelled() {
            let client = pending.0.take().unwrap();
            client
                .disconnect()
                .await
                .map_err(|_| failure(CoveError::RevocationUnconfirmed))?;
            return Err(failure(CoveError::Cancelled));
        }
        Ok(pending.0.take().unwrap())
    }

    async fn pair(
        port: u16,
        body: String,
        call: Call,
        cancellation: CancellationToken,
        consumed: Arc<AtomicBool>,
    ) -> Result<PendingGrant> {
        let grant: Value = request(port, None, "pair", Some(body), &call)
            .await?
            .json("pair")
            .await?;
        let token = grant["token"]
            .as_str()
            .filter(|s| secret(s))
            .ok_or(CoveError::InvalidCode)?;
        consumed.store(true, Ordering::Release);
        let client = Self::new(port, token, cancellation);
        let confirmation = match grant.get("confirm") {
            None => Ok(()), // Legacy hosts return only a token.
            Some(Value::Bool(true)) => request(port, Some(token), "confirm", None, &call)
                .await
                .map(|_| ()),
            _ => Err(CoveError::InvalidCode),
        };
        if confirmation == Err(CoveError::Disconnected) {
            return Err(CoveError::Disconnected);
        }
        if let Err(error) = call.check().and(confirmation) {
            client
                .revoke(&CancellationToken::new())
                .await
                .map_err(|_| CoveError::RevocationUnconfirmed)?;
            return Err(error);
        }
        Ok(PendingGrant(Some(client)))
    }

    fn new(port: u16, token: &str, cancellation: CancellationToken) -> Self {
        Self(Arc::new(Connection {
            port,
            cancellation,
            state: Mutex::new(State {
                token: Some(token.to_owned()),
                closing: false,
                calls: Vec::new(),
            }),
            revoking: tokio::sync::Mutex::new(()),
        }))
    }

    /// Stop pending operations while keeping the connection reusable.
    pub fn cancel(&self) {
        self.0.state.lock().unwrap().cancel();
    }

    pub async fn disconnect(&self) -> Result<()> {
        self.disconnect_with_cancel(&CancellationToken::new()).await
    }

    /// Cancellation while queued leaves the grant unchanged. A started
    /// revocation runs to completion even when its caller drops the future.
    pub async fn disconnect_with_cancel(&self, cancellation: &CancellationToken) -> Result<()> {
        if cancellation.is_cancelled() {
            return Err(CoveError::Cancelled);
        }
        let client = self.clone();
        let cancellation = cancellation.clone();
        runtime()?
            .spawn(async move { client.revoke(&cancellation).await })
            .await
            .map_err(|_| CoveError::Unavailable)?
    }

    async fn revoke(&self, cancellation: &CancellationToken) -> Result<()> {
        let _guard = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(CoveError::Cancelled),
            lock = self.0.revoking.lock() => lock,
        };
        let token = {
            let mut state = self.0.state.lock().unwrap();
            let Some(token) = state.token.clone() else {
                return Ok(());
            };
            state.closing = true;
            state.cancel();
            token
        };
        match request(
            self.0.port,
            Some(&token),
            "connection",
            None,
            &Call::new(false),
        )
        .await
        {
            Ok(_) | Err(CoveError::Disconnected) => {
                self.0.state.lock().unwrap().token = None;
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    // Do not hold a state lock across network I/O, encoding or callbacks.
    pub(crate) async fn exchange<T, F: Future<Output = Result<T>>>(
        &self,
        route: &'static str,
        cancellation: &CancellationToken,
        run: impl FnOnce(Operation) -> F,
    ) -> Result<T> {
        let call = Arc::new(Call::linked(
            !matches!(route, "models" | "tools"),
            &self.0.cancellation,
            Some(cancellation),
        ));
        let token = {
            let mut state = self.0.state.lock().unwrap();
            if state.closing {
                return Err(CoveError::Disconnected);
            }
            let token = state.token.clone().ok_or(CoveError::Disconnected)?;
            call.check()?;
            state.calls.retain(|w| w.strong_count() > 0);
            if call.model
                && state
                    .calls
                    .iter()
                    .filter_map(Weak::upgrade)
                    .any(|c| c.model)
            {
                return Err(CoveError::Busy);
            }
            state.calls.push(Arc::downgrade(&call));
            token
        };
        let _cancel_on_drop = call.guard();
        let result = run(Operation {
            port: self.0.port,
            token,
            route,
            call: call.clone(),
        })
        .await;
        let mut state = self.0.state.lock().unwrap();
        if matches!(result, Err(CoveError::Disconnected)) {
            state.token = None;
            state.cancel();
        }
        if state.closing || state.token.is_none() {
            return Err(CoveError::Disconnected);
        }
        call.check()?;
        result
    }
}

pub(crate) struct Operation {
    port: u16,
    token: String,
    pub route: &'static str,
    pub call: Arc<Call>,
}

impl Operation {
    pub async fn send(&self, body: Option<String>) -> Result<Reply> {
        request(self.port, Some(&self.token), self.route, body, &self.call).await
    }

    pub async fn json<T: DeserializeOwned>(&self, body: Option<String>) -> Result<T> {
        self.send(body).await?.json(self.route).await
    }
}
