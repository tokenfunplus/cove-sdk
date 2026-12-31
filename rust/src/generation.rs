use crate::{transport::Call, CoveError, Result};
use serde::Deserialize;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt};
pub(crate) async fn read_answer(
    mut input: impl AsyncBufRead + Unpin,
    call: &Call,
    on_update: &mut impl FnMut(&str, bool),
) -> Result<String> {
    #[derive(Deserialize)]
    #[serde(tag = "type", rename_all = "lowercase")]
    enum Event {
        Delta {
            text: String,
            #[serde(default)]
            reset: bool,
        },
        Done,
        Error {
            code: String,
        },
    }
    let mut remaining: usize = 8 << 20;
    let mut answer = String::new();
    let mut line = Vec::new();
    loop {
        call.check()?;
        line.clear();
        let n = (&mut input)
            .take(remaining.min(1 << 20) as u64 + 1)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| CoveError::Incomplete)?;
        if n == 0 || n > remaining {
            return Err(CoveError::Incomplete);
        }
        remaining -= n;
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        if line.len() > 1 << 20 {
            return Err(CoveError::Incomplete);
        }
        call.check()?;
        match serde_json::from_slice(&line).map_err(|_| CoveError::Incomplete)? {
            Event::Delta { text, reset } => {
                if reset {
                    answer.clear();
                }
                if answer.len() + text.len() > 128 << 10 {
                    return Err(CoveError::Incomplete);
                }
                answer.push_str(&text);
                call.check()?;
                on_update(&answer, reset);
            }
            Event::Done if !answer.trim().is_empty() => {
                // A terminal event cannot certify the HTTP message framing.
                if !input
                    .fill_buf()
                    .await
                    .map_err(|_| CoveError::Incomplete)?
                    .is_empty()
                {
                    return Err(CoveError::Incomplete);
                }
                return Ok(answer);
            }
            Event::Error { code } if code == "disconnected" => return Err(CoveError::Disconnected),
            _ => return Err(CoveError::Incomplete),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blocking::wait;
    use serde_json::json;

    fn parse(data: &[u8]) -> Result<String> {
        wait(read_answer(data, &Call::new(true), &mut |_, _| {}))
    }

    #[test]
    fn eof_after_an_unterminated_delta_is_not_success() {
        let mut updates = Vec::new();
        let bytes = br#"{"type":"delta","text":"draft"}"#;
        let result = wait(read_answer(
            &bytes[..],
            &Call::new(true),
            &mut |value, _| updates.push(value.to_owned()),
        ));
        assert_eq!(result, Err(CoveError::Incomplete));
        assert_eq!(updates, ["draft"]);
    }

    #[test]
    fn answer_and_record_limits_count_bytes() {
        let done = r#"{"type":"done"}"#;
        let text = "\u{1f642}".repeat((128 << 10) / 4);
        for (value, ok) in [(text.clone(), true), (text + "!", false)] {
            let body = format!("{}\n{done}", json!({"type":"delta","text":value}));
            assert_eq!(parse(body.as_bytes()).is_ok(), ok);
        }
        let delta = r#"{"type":"delta","text":"ok"}"#;
        let exact = " ".repeat((1 << 20) - delta.len()) + delta + "\n" + done;
        assert_eq!(parse(exact.as_bytes()).unwrap(), "ok");
        assert_eq!(
            parse((" ".to_string() + &exact).as_bytes()),
            Err(CoveError::Incomplete)
        );
    }

    #[test]
    fn stream_limit_includes_resets_whitespace_and_line_feeds() {
        let delta = r#"{"type":"delta","text":"ok","reset":true}"#;
        let done = r#"{"type":"done"}"#;
        let block = " ".repeat((1 << 20) - delta.len() - 1) + delta + "\n";
        let exact = block.repeat(7) + &block[done.len()..] + done;
        assert_eq!(exact.len(), 8 << 20);
        assert_eq!(parse(exact.as_bytes()).unwrap(), "ok");
        let oversized = exact.clone() + "  ";
        let mut bytes = oversized.as_bytes();
        assert_eq!(
            wait(read_answer(&mut bytes, &Call::new(true), &mut |_, _| {})),
            Err(CoveError::Incomplete)
        );
        assert_eq!(bytes, b" ");
        assert_eq!(parse((exact + "\n").as_bytes()), Err(CoveError::Incomplete));
    }

    #[test]
    fn malformed_or_unknown_events_do_not_leak_diagnostics() {
        for content in [
            &b"\xff"[..],
            br#"{"type":"error","code":"private"}"#,
            br#"{"type":"delta","text":"oops","reset":null}"#,
            br#"{"type":"done"}"#,
        ] {
            assert_eq!(parse(content), Err(CoveError::Incomplete));
        }
    }
}
