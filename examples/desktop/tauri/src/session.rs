use crate::stream;
use cove_desktop::{AsyncCove, CancellationToken, CoveError, LocalModel};
use serde_json::{json, Value};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::sync::watch;

pub type Reply = Result<Value, Value>;
type Cleanup = Result<(), Value>;
type Completion = watch::Receiver<Option<Cleanup>>;

const NO_MODELS: &str =
    "Install a local text model in Cove under Settings → On this Mac, then pair again.";
const REVOKE_WARNING: CoveError = CoveError::RevocationUnconfirmed;

pub enum Request {
    Connect(String),
    Refresh,
    Generate {
        prompt: String,
        model_id: String,
        on_update: Channel<String>,
    },
}

#[derive(Default)]
pub struct Session {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    // The single WebView issues strictly increasing IDs. A synchronous cancel
    // may arrive before Tauri polls the matching asynchronous command.
    latest: u64,
    phase: Phase,
}

#[derive(Default)]
enum Phase {
    #[default]
    Detached,
    Ready(AsyncCove),
    Running {
        id: u64,
        token: CancellationToken,
        pairing: bool,
    },
    Revoking {
        quit: bool,
        done: watch::Sender<Option<Cleanup>>,
    },
    Failed {
        client: Option<AsyncCove>,
        quit: bool,
        consumed: bool,
    },
    Exiting,
}

impl Phase {
    fn error(&self, error: CoveError, consumed: bool) -> Value {
        json!({
            "code": error.code(),
            "message": error.to_string(),
            "codeConsumed": consumed,
            "connected": matches!(self, Self::Ready(_) | Self::Running { pairing: false, .. }),
            "retryDisconnect": matches!(self, Self::Failed { client: Some(_), .. }),
        })
    }

    fn revoking(quit: bool) -> Self {
        Self::Revoking {
            quit,
            done: watch::channel(None).0,
        }
    }
}

// A running operation owns its grant. On concurrent close it also owns the
// DELETE, so responses from pairing cannot arrive after cleanup has finished.
struct Work {
    token: CancellationToken,
    client: Option<AsyncCove>,
    consumed: bool,
}

enum Response {
    Models(Vec<LocalModel>),
    Text(String),
}

impl Work {
    async fn execute(&mut self, request: Request) -> Result<Response, CoveError> {
        if let Request::Connect(code) = &request {
            match AsyncCove::connect_detailed(code, &self.token).await {
                Ok(client) => {
                    self.consumed = true;
                    self.client = Some(client);
                }
                Err(failure) => {
                    self.consumed = failure.code_consumed;
                    return Err(failure.error);
                }
            }
        }
        let client = self.client.as_ref().ok_or(CoveError::Disconnected)?;
        match request {
            Request::Connect(_) | Request::Refresh => client
                .models_with_cancel(&self.token)
                .await
                .map(Response::Models),
            Request::Generate {
                prompt,
                model_id,
                on_update,
            } => stream::generate(client, &prompt, &model_id, &self.token, &on_update)
                .await
                .map(Response::Text),
        }
    }
}

impl Session {
    pub fn cancel(&self, id: u64) {
        let mut state = self.state.lock().unwrap();
        if let Phase::Running {
            id: active, token, ..
        } = &state.phase
        {
            if *active == id {
                token.cancel();
            }
        }
        state.latest = state.latest.max(id);
    }

    fn begin(&self, id: u64, request: &Request) -> Result<Work, Value> {
        let mut state = self.state.lock().unwrap();
        if id <= state.latest {
            return Err(state.phase.error(CoveError::Cancelled, false));
        }
        state.latest = id;
        let pairing = matches!(request, Request::Connect(_));
        let client = match &state.phase {
            Phase::Ready(client) if !pairing => Some(client.clone()),
            Phase::Detached
            | Phase::Failed {
                client: None,
                quit: false,
                ..
            } if pairing => None,
            Phase::Failed { .. } => return Err(state.phase.error(REVOKE_WARNING, false)),
            Phase::Detached => return Err(state.phase.error(CoveError::Disconnected, false)),
            _ => return Err(state.phase.error(CoveError::Busy, false)),
        };
        let token = CancellationToken::new();
        state.phase = Phase::Running {
            id,
            token: token.clone(),
            pairing,
        };
        Ok(Work {
            token,
            client,
            consumed: false,
        })
    }

    pub async fn submit(&self, id: u64, request: Request) -> Reply {
        let mut work = self.begin(id, &request)?;
        let pairing = matches!(request, Request::Connect(_));
        let mut result = work.execute(request).await;
        let empty = matches!(&result, Ok(Response::Models(models)) if models.is_empty());
        {
            let mut state = self.state.lock().unwrap();
            if work.token.is_cancelled()
                && !matches!(
                    result,
                    Err(CoveError::Disconnected | CoveError::RevocationUnconfirmed)
                )
            {
                result = Err(CoveError::Cancelled);
            }
            if matches!(result, Err(CoveError::Disconnected)) {
                work.client = None;
            }
            if !matches!(state.phase, Phase::Revoking { .. }) {
                if empty || (pairing && result.is_err()) {
                    state.phase = Phase::revoking(false);
                } else {
                    state.phase = work.client.map_or(Phase::Detached, Phase::Ready);
                    return match result {
                        Ok(Response::Models(models)) => {
                            let models: Vec<_> = models
                                .iter()
                                .map(|m| json!({"id":m.id,"name":m.name}))
                                .collect();
                            Ok(json!({"models":models}))
                        }
                        Ok(Response::Text(text)) => Ok(json!({"text":text})),
                        Err(error) => Err(state.phase.error(error, work.consumed)),
                    };
                }
            }
        }

        let cause = result.err().unwrap_or(CoveError::ModelUnavailable);
        let failed = self
            .release(work.client, cause == REVOKE_WARNING, work.consumed)
            .await;
        let mut error = failed
            .err()
            .unwrap_or_else(|| Phase::Detached.error(cause, work.consumed));
        error["codeConsumed"] = work.consumed.into();
        let message = if empty {
            NO_MODELS.to_string()
        } else {
            cause.to_string()
        };
        error["message"] = if error["code"] == REVOKE_WARNING.code() && cause != REVOKE_WARNING {
            format!("{message} {REVOKE_WARNING}")
        } else {
            message
        }
        .into();
        Err(error)
    }

    async fn release(
        &self,
        client: Option<AsyncCove>,
        unconfirmed: bool,
        consumed: bool,
    ) -> Cleanup {
        let failed = match &client {
            Some(client) => client.disconnect().await.is_err(),
            None => unconfirmed,
        };
        let mut state = self.state.lock().unwrap();
        let Phase::Revoking { quit, done } = std::mem::take(&mut state.phase) else {
            unreachable!("Only the cleanup owner can release a grant");
        };
        let result = if failed {
            state.phase = Phase::Failed {
                client,
                quit,
                consumed,
            };
            Err(state.phase.error(REVOKE_WARNING, consumed))
        } else {
            state.phase = if quit {
                Phase::Exiting
            } else {
                Phase::Detached
            };
            Ok(())
        };
        done.send_replace(Some(result.clone()));
        result
    }

    // A close and a manual disconnect can race. Both wait on the same result
    // and only the owner initiates network traffic.
    fn start_cleanup(self: &Arc<Self>, state: &mut State, quit: bool) -> Completion {
        let release = match &mut state.phase {
            Phase::Revoking {
                quit: closing,
                done,
            } => {
                *closing |= quit;
                return done.subscribe();
            }
            Phase::Running { token, .. } => {
                token.cancel();
                None
            }
            Phase::Ready(client) => Some((Some(client.clone()), false, false)),
            Phase::Failed {
                client, consumed, ..
            } => Some((client.clone(), true, *consumed)),
            Phase::Detached | Phase::Exiting => Some((None, false, false)),
        };
        let (done, receiver) = watch::channel(None);
        state.phase = Phase::Revoking { quit, done };
        if let Some((client, unconfirmed, consumed)) = release {
            let session = self.clone();
            tauri::async_runtime::spawn(async move {
                let _ = session.release(client, unconfirmed, consumed).await;
            });
        }
        receiver
    }

    async fn wait(mut completion: Completion) -> Cleanup {
        let result = completion.wait_for(Option::is_some).await;
        result
            .ok()
            .and_then(|r| r.clone())
            .unwrap_or_else(|| Err(Phase::Detached.error(REVOKE_WARNING, false)))
    }

    // On a successful manual retry of a failed close, finish the original quit.
    pub async fn revoke(self: &Arc<Self>) -> Result<bool, Value> {
        let (completion, retry_quit) = {
            let mut state = self.state.lock().unwrap();
            if matches!(state.phase, Phase::Detached | Phase::Exiting) {
                return Ok(false);
            }
            let retry = matches!(state.phase, Phase::Failed { quit: true, .. });
            (self.start_cleanup(&mut state, retry), retry)
        };
        Self::wait(completion).await.map(|()| retry_quit)
    }

    pub fn defer_quit(
        self: &Arc<Self>,
        prevent: impl FnOnce(),
        finished: impl FnOnce(Cleanup) + Send + 'static,
    ) {
        let mut state = self.state.lock().unwrap();
        match state.phase {
            Phase::Detached | Phase::Exiting => {
                state.phase = Phase::Exiting;
                return;
            }
            Phase::Revoking { quit: true, .. } => {
                prevent();
                return;
            }
            _ => prevent(),
        }
        let completion = self.start_cleanup(&mut state, true);
        tauri::async_runtime::spawn(async move { finished(Self::wait(completion).await) });
    }

    pub fn force_quit(&self) -> Result<(), Value> {
        let mut state = self.state.lock().unwrap();
        if !matches!(state.phase, Phase::Failed { quit: true, .. }) {
            return Err(state.phase.error(CoveError::Busy, false));
        }
        state.phase = Phase::Exiting;
        Ok(())
    }

    // A native applicationWillTerminate cannot be vetoed. Keep this final
    // wait bounded even if a runtime task fails to complete.
    pub fn terminate(self: &Arc<Self>) {
        let completion = {
            let mut state = self.state.lock().unwrap();
            if matches!(state.phase, Phase::Detached | Phase::Exiting) {
                state.phase = Phase::Exiting;
                return;
            }
            self.start_cleanup(&mut state, true)
        };
        let (tx, rx) = mpsc::channel();
        tauri::async_runtime::spawn(async move {
            let _ = tx.send(Self::wait(completion).await);
        });
        if !matches!(rx.recv_timeout(Duration::from_secs(7)), Ok(Ok(()))) {
            eprintln!("{REVOKE_WARNING}");
        }
    }
}
