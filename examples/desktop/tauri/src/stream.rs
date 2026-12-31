use cove_desktop::{AsyncCove, CancellationToken, CoveError};
use std::sync::Mutex;
use tauri::ipc::Channel;
use tokio::time::{interval_at, Duration, Instant, MissedTickBehavior};

const FRAME: Duration = Duration::from_millis(16);

// Keep just the newest replacement, including for small token bursts. The first
// frame and explicit revisions always bypass the timer.
#[derive(Default)]
struct Snapshots {
    started: bool,
    pending: Option<String>,
}

impl Snapshots {
    fn update(&mut self, text: &str, reset: bool) -> Option<String> {
        if !self.started || reset {
            self.started = true;
            self.pending = None;
            return Some(text.to_owned());
        }
        let pending = self.pending.get_or_insert_with(String::new);
        pending.clear();
        pending.push_str(text);
        None
    }

    fn flush(&mut self) -> Option<String> {
        self.pending.take()
    }
}

pub async fn generate(
    client: &AsyncCove,
    prompt: &str,
    model_id: &str,
    token: &CancellationToken,
    updates: &Channel<String>,
) -> Result<String, CoveError> {
    let frames = Mutex::new(Snapshots::default());
    let send = |frame: Option<String>| {
        if let Some(text) = frame {
            if !token.is_cancelled() && updates.send(text).is_err() {
                token.cancel();
            }
        }
    };
    let response =
        client.generate_stream_events_with_cancel(prompt, model_id, token, |text, reset| {
            send(frames.lock().unwrap().update(text, reset));
        });
    tokio::pin!(response);
    let mut timer = interval_at(Instant::now() + FRAME, FRAME);
    timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            result = &mut response => {
                let text = result?;
                send(frames.lock().unwrap().flush());
                return Ok(text);
            }
            _ = timer.tick() => send(frames.lock().unwrap().flush()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coalesces_small_snapshots_and_preserves_revisions_and_tail() {
        let mut frames = Snapshots::default();
        assert_eq!(frames.update("a", false).as_deref(), Some("a"));
        for text in ["ab", "abc", "abcd"] {
            assert!(frames.update(text, false).is_none());
        }
        assert_eq!(frames.flush().as_deref(), Some("abcd"));
        assert!(frames.update("abcde", false).is_none());
        assert_eq!(frames.update("abcdef", true).as_deref(), Some("abcdef"));
        assert!(frames.flush().is_none());
        assert!(frames.update("abcdefg", false).is_none());
        assert_eq!(frames.flush().as_deref(), Some("abcdefg"));
        assert!(frames.flush().is_none());
    }
}
