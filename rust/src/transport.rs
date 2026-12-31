//! One HTTP/1.1 exchange per direct loopback socket. No proxies, redirects or retries.
use super::{CancellationToken, CoveError, Result};
use futures_util::stream;
use http_body_util::{BodyExt, Either, Empty, StreamBody};
use hyper::{
    body::{Bytes, Frame},
    client::conn::http1,
    header, Request,
};
use hyper_util::rt::TokioIo;
use once_cell::sync::OnceCell;
use std::{
    convert::Infallible,
    io,
    net::Ipv4Addr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    task::{ready, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncReadExt},
    net::TcpStream,
    runtime::{Builder, Runtime},
    sync::mpsc,
    time::timeout,
};
use tokio_util::{io::StreamReader, task::AbortOnDropHandle};

#[derive(Clone)]
pub(crate) struct Call {
    pub model: bool,
    stop: CancellationToken,
    operation: CancellationToken,
    dispatched: Option<Arc<AtomicBool>>,
}

impl Call {
    pub fn new(model: bool) -> Self {
        Self {
            model,
            stop: CancellationToken::new(),
            operation: CancellationToken::new(),
            dispatched: None,
        }
    }

    pub fn pairing(
        stop: CancellationToken,
        operation: CancellationToken,
        dispatched: Arc<AtomicBool>,
    ) -> Self {
        Self {
            model: false,
            stop,
            operation,
            dispatched: Some(dispatched),
        }
    }

    pub fn linked(
        model: bool,
        session: &CancellationToken,
        operation: Option<&CancellationToken>,
    ) -> Self {
        Self {
            model,
            stop: session.child_token(),
            operation: operation.cloned().unwrap_or_default(),
            dispatched: None,
        }
    }

    pub fn cancel(&self) {
        self.stop.cancel();
    }
    pub fn guard(&self) -> tokio_util::sync::DropGuard {
        self.stop.clone().drop_guard()
    }

    pub fn check(&self) -> Result<()> {
        if self.stop.is_cancelled() || self.operation.is_cancelled() {
            return Err(CoveError::Cancelled);
        }
        Ok(())
    }
}

// All network I/O runs on one shared thread. A bounded channel keeps callbacks
// on the caller's thread without blocking cancellation or buffering the stream.
enum Message {
    Ready,
    Data(Bytes),
    End,
}

pub(crate) struct Reply {
    pub body: Box<dyn AsyncBufRead + Send + Unpin>,
}

fn limits(route: &str) -> (u64, CoveError) {
    match route {
        "pair" => (1024, CoveError::InvalidCode),
        "models" | "tools" => (4 << 20, CoveError::Unavailable),
        "generate" => (8 << 20, CoveError::Incomplete),
        _ => (4 << 20, CoveError::ProcessingFailed),
    }
}

impl Reply {
    pub async fn json<T: serde::de::DeserializeOwned>(self, route: &str) -> Result<T> {
        let (limit, error) = limits(route);
        let mut data = Vec::new();
        let count = self
            .body
            .take(limit + 1)
            .read_to_end(&mut data)
            .await
            .map_err(|_| error)? as u64;
        // Serde structs also accept positional arrays. Desktop replies are objects.
        if count > limit || data.iter().find(|c| !c.is_ascii_whitespace()) != Some(&b'{') {
            return Err(error);
        }
        serde_json::from_slice(&data).map_err(|_| error)
    }
}

pub(crate) fn runtime() -> Result<&'static Runtime> {
    static IO: OnceCell<Runtime> = OnceCell::new();
    IO.get_or_try_init(|| {
        Builder::new_multi_thread()
            .worker_threads(1)
            .enable_io()
            .enable_time()
            .build()
    })
    .map_err(|_| CoveError::Unavailable)
}

pub(crate) async fn request(
    port: u16,
    token: Option<&str>,
    route: &'static str,
    body: Option<String>,
    call: &Call,
) -> Result<Reply> {
    call.check()?;
    let runtime = runtime()?;
    let seconds = match route {
        "pair" | "confirm" | "connection" => 2,
        "models" | "tools" => 60,
        _ => 600,
    };
    let (tx, mut rx) = mpsc::channel(2);
    let call = call.clone();
    let token = token.map(str::to_owned);
    runtime.spawn(async move {
        let exchange = send(port, token, route, body, &tx, &call);
        let result = tokio::select! {
            biased;
            _ = call.stop.cancelled(), if !matches!(route,"pair" | "confirm") => Err(CoveError::Cancelled),
            // After dispatch we must observe pairing replies to know which grant to revoke.
            _ = call.operation.cancelled(), if !matches!(route, "pair" | "confirm") => Err(CoveError::Cancelled),
            _ = tx.closed() => return,
            result = timeout(Duration::from_secs(seconds), exchange) =>
                result.unwrap_or(Err(CoveError::Unavailable)),
        };
        let _ = tx.send(result.map(|_| Message::End)).await;
    });
    if !matches!(
        rx.recv().await.ok_or(CoveError::Unavailable)??,
        Message::Ready
    ) {
        return Err(CoveError::Unavailable);
    }
    let mut done = false;
    let frames = stream::poll_fn(move |cx| {
        if done {
            return Poll::Ready(None);
        }
        let item = match ready!(rx.poll_recv(cx)) {
            Some(Ok(Message::Data(data))) => Some(Ok(data)),
            Some(Ok(Message::End)) => {
                done = true;
                None
            }
            _ => Some(Err(io::Error::from(io::ErrorKind::UnexpectedEof))),
        };
        Poll::Ready(item)
    });
    Ok(Reply {
        body: Box::new(StreamReader::new(frames)),
    })
}

async fn send(
    port: u16,
    token: Option<String>,
    route: &str,
    body: Option<String>,
    tx: &mpsc::Sender<Result<Message>>,
    call: &Call,
) -> Result<()> {
    let stream = timeout(
        Duration::from_secs(2),
        TcpStream::connect((Ipv4Addr::LOCALHOST, port)),
    )
    .await
    .map_err(|_| CoveError::Unavailable)??;
    let method = match route {
        "connection" => "DELETE",
        "models" | "tools" => "GET",
        _ => "POST",
    };
    let mut builder = Request::builder()
        .method(method)
        .uri(format!("/api/desktop/v1/{route}"))
        .header(header::HOST, format!("127.0.0.1:{port}"))
        .header(header::CONNECTION, "close")
        .header("X-Cove-Desktop", "1");
    builder = if let Some(token) = token {
        builder.header(header::AUTHORIZATION, format!("Bearer {token}"))
    } else {
        builder.header("X-Cove-Pair-Confirmation", "1")
    };
    if method == "POST" {
        builder = builder.header(header::CONTENT_LENGTH, body.as_ref().map_or(0, String::len));
    }
    let expect = body.as_ref().is_some_and(|s| s.len() > 128 << 10);
    let ready = CancellationToken::new();
    let payload = if let Some(body) = body {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
        let gate = ready.clone();
        Either::Right(StreamBody::new(stream::once(async move {
            // Legacy servers may ignore Expect. Hyper keeps reading a final
            // response while the upload is pending or blocked by backpressure.
            if expect {
                let _ = timeout(Duration::from_millis(500), gate.cancelled()).await;
            }
            Ok::<_, Infallible>(Frame::data(Bytes::from(body)))
        })))
    } else {
        Either::Left(Empty::<Bytes>::new())
    };
    let mut req = builder.body(payload).map_err(|_| CoveError::Unavailable)?;
    if expect {
        req.headers_mut().insert(
            header::EXPECT,
            header::HeaderValue::from_static("100-continue"),
        );
        hyper::ext::on_informational(&mut req, move |response| {
            if response.status() == 100 {
                ready.cancel();
            }
        });
    }
    let (mut sender, socket) = http1::Builder::new()
        .title_case_headers(true)
        .max_buf_size(16 << 10)
        .handshake(TokioIo::new(stream))
        .await
        .map_err(|_| CoveError::Unavailable)?;
    let _socket = AbortOnDropHandle::new(tokio::spawn(socket));
    call.check()?;
    if route == "pair" {
        if let Some(sent) = &call.dispatched {
            sent.store(true, Ordering::Release);
        }
    }
    let response = sender
        .send_request(req)
        .await
        .map_err(|_| CoveError::Unavailable)?;
    let status = response.status().as_u16();
    let fallback = route == "tools" && status == 404;
    let expected = match route {
        "pair" => 201,
        "connection" | "confirm" => 204,
        _ => 200,
    };
    if !fallback && status != expected {
        return Err(CoveError::status(route, status));
    }
    let headers = response.headers();
    let transfer = headers.get(header::TRANSFER_ENCODING);
    if transfer.is_some_and(|h| !h.as_bytes().eq_ignore_ascii_case(b"chunked"))
        || (transfer.is_some() && headers.contains_key(header::CONTENT_LENGTH))
        || headers.get_all(header::TRANSFER_ENCODING).iter().count() > 1
        || headers.get_all(header::CONTENT_LENGTH).iter().count() > 1
    {
        return Err(CoveError::Unavailable);
    }
    if !fallback && status != 204 {
        let (limit, error) = limits(route);
        if let Some(value) = headers.get(header::CONTENT_LENGTH) {
            let length = value
                .to_str()
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .ok_or(error)?;
            if length > limit {
                return Err(error);
            }
        }
        let mime = headers
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.split(';').next())
            .unwrap_or_default()
            .trim();
        if route == "generate" {
            if !mime.eq_ignore_ascii_case("application/x-ndjson") {
                return Err(CoveError::Incomplete);
            }
        } else if !mime.eq_ignore_ascii_case("application/json") {
            return Err(CoveError::Unavailable);
        }
    }

    let deliver =
        |message| async move { tx.send(Ok(message)).await.map_err(|_| CoveError::Cancelled) };
    deliver(Message::Ready).await?;
    if status == 204 {
        return Ok(());
    }
    if fallback {
        return deliver(Message::Data(Bytes::from_static(
            br#"{"capabilities":[],"models":[]}"#,
        )))
        .await;
    }
    let mut incoming = response.into_body();
    while let Some(result) = incoming.frame().await {
        if let Ok(data) = result.map_err(|_| CoveError::Unavailable)?.into_data() {
            deliver(Message::Data(data)).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn json_is_bounded_even_without_a_declared_length() {
        for (route, limit) in [("pair", 1024), ("tools", 4 << 20)] {
            let reply = |bytes: usize| Reply {
                body: Box::new(io::Cursor::new(" ".repeat(bytes - 2) + "{}")),
            };
            assert!(reply(limit).json::<serde_json::Value>(route).await.is_ok());
            assert!(reply(limit + 1)
                .json::<serde_json::Value>(route)
                .await
                .is_err());
        }
    }
}
