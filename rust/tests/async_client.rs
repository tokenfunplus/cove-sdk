mod common;

use common::*;
use cove_desktop::{AsyncCove, CancellationToken, ConnectFailure, CoveError::*};
use serde_json::json;
use std::{
    future::Future,
    io::{Read, Write},
    sync::{mpsc, Arc},
    task::{Context, Wake, Waker},
    thread,
    time::Duration,
};
use tokio::sync::oneshot;

fn grant() -> String {
    json!({"token":"t".repeat(43),"confirm":true}).to_string()
}

#[tokio::test]
async fn cancellation_takes_precedence_without_losing_pairing_progress() {
    let stop = CancellationToken::new();
    stop.cancel();
    assert_eq!(
        AsyncCove::connect_detailed("", &stop).await.err(),
        Some(ConnectFailure {
            error: Cancelled,
            dispatched: false,
            code_consumed: false
        })
    );
    for stage in ["rejected", "closed", "partial", "confirm", "rollback"] {
        let (listener, code) = host();
        let stop = CancellationToken::new();
        let cancellation = stop.clone();
        let server = thread::spawn(move || {
            let (mut peer, _) = accept(&listener, "pair");
            if matches!(stage, "confirm" | "rollback") {
                respond(peer, 201, &grant());
                let (peer, _) = accept(&listener, "confirm");
                if stage == "rollback" {
                    cancellation.cancel();
                }
                drop(peer);
                respond(
                    accept(&listener, "connection").0,
                    if stage == "confirm" { 204 } else { 503 },
                    "",
                );
            } else {
                cancellation.cancel();
                match stage {
                    "rejected" => respond(peer,401,""),
                    "closed" => drop(peer),
                    _ => peer.write_all(b"HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{").unwrap(),
                }
            }
        });
        let error = match stage {
            "rollback" => RevocationUnconfirmed,
            "confirm" => Unavailable,
            _ => Cancelled,
        };
        assert_eq!(
            AsyncCove::connect_detailed(&code, &stop).await.err(),
            Some(ConnectFailure {
                error,
                dispatched: true,
                code_consumed: matches!(stage, "confirm" | "rollback")
            })
        );
        server.join().unwrap();
    }
}

struct Completed(mpsc::Sender<()>);
impl Wake for Completed {
    fn wake(self: Arc<Self>) {
        let _ = self.0.send(());
    }
}

#[test]
fn abandoned_pairing_revokes_even_when_the_finished_result_was_never_polled() {
    for stage in ["pair", "confirm", "ready"] {
        let (listener, code) = host();
        let (started, entered) = mpsc::channel();
        let (resume, proceed) = mpsc::channel();
        let (revoked, finished) = mpsc::channel();
        let server = thread::spawn(move || {
            let (peer, _) = accept(&listener, "pair");
            if stage == "pair" {
                started.send(()).unwrap();
                proceed.recv_timeout(Duration::from_secs(2)).unwrap();
            }
            respond(peer, 201, &grant());
            if stage != "pair" {
                let (peer, _) = accept(&listener, "confirm");
                if stage == "confirm" {
                    started.send(()).unwrap();
                    proceed.recv_timeout(Duration::from_secs(2)).unwrap();
                }
                respond(peer, 204, "");
            }
            respond(accept(&listener, "connection").0, 204, "");
            revoked.send(()).unwrap();
        });
        let (wake, woken) = mpsc::channel();
        let waker = Waker::from(Arc::new(Completed(wake)));
        let mut pending = Box::pin(AsyncCove::connect(&code));
        assert!(pending
            .as_mut()
            .poll(&mut Context::from_waker(&waker))
            .is_pending());
        if stage == "ready" {
            // The only wake comes from the completed handshake's JoinHandle.
            woken.recv_timeout(Duration::from_secs(4)).unwrap();
        } else {
            entered.recv_timeout(Duration::from_secs(4)).unwrap();
        }
        drop(pending);
        if stage != "ready" {
            resume.send(()).unwrap();
        }
        finished.recv_timeout(Duration::from_secs(4)).unwrap();
        server.join().unwrap();
    }
}

#[tokio::test]
async fn dropping_generation_closes_the_socket_and_releases_the_operation() {
    let (listener, code) = host();
    let (closed, observed) = oneshot::channel();
    let server = thread::spawn(move || {
        pair(&listener, true);
        let (mut peer, _) = accept(&listener, "generate");
        peer.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\n\r\n{\"type\":\"delta\",\"text\":\"a\"}\n").unwrap();
        assert_eq!(peer.read(&mut [0]).unwrap(), 0);
        closed.send(()).unwrap();
        let (mut peer, _) = accept(&listener, "generate");
        peer.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\n\r\n{\"type\":\"delta\",\"text\":\"a\"}\n{\"type\":\"delta\",\"text\":\"aa\",\"reset\":true}\n{\"type\":\"done\"}\n").unwrap();
        drop(peer);
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = AsyncCove::connect(&code).await.unwrap();
    let (first, entered) = oneshot::channel();
    let worker = client.clone();
    let task = tokio::spawn(async move {
        let mut first = Some(first);
        worker
            .generate_stream("x", "m", move |_| {
                if let Some(tx) = first.take() {
                    tx.send(()).unwrap();
                }
            })
            .await
    });
    entered.await.unwrap();
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    tokio::time::timeout(Duration::from_secs(2), observed)
        .await
        .unwrap()
        .unwrap();
    let mut changes = Vec::new();
    let answer = client
        .generate_stream_events_with_cancel("x", "m", &CancellationToken::new(), |answer, reset| {
            changes.push((answer.len(), reset))
        })
        .await
        .unwrap();
    assert_eq!(changes, [(1, false), (2, true)]);
    assert_eq!(answer.len(), 2);
    client.disconnect().await.unwrap();
    server.join().unwrap();
}

#[tokio::test]
async fn every_operation_checks_pre_cancelled_tokens_before_encoding_or_dispatch() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, true);
        respond(accept(&listener, "models").0, 200, r#"{"models":[]}"#);
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = AsyncCove::connect(&code).await.unwrap();
    let stop = CancellationToken::new();
    stop.cancel();
    assert_eq!(client.models_with_cancel(&stop).await, Err(Cancelled));
    assert!(matches!(
        client.tools_with_cancel(&stop).await,
        Err(Cancelled)
    ));
    assert_eq!(
        client.generate_local_with_cancel("x", "m", &stop).await,
        Err(Cancelled)
    );
    assert_eq!(
        client
            .generate_stream_with_cancel("x", "m", &stop, |_| panic!())
            .await,
        Err(Cancelled)
    );
    assert_eq!(
        client.generate_image_with_cancel("x", "m", &stop).await,
        Err(Cancelled)
    );
    assert_eq!(
        client
            .search_document_with_cancel(&[0], "x.md", "q", "m", &stop)
            .await,
        Err(Cancelled)
    );
    assert_eq!(
        client
            .recognize_text_with_cancel(&[0], "x.png", "m", &stop)
            .await,
        Err(Cancelled)
    );
    assert_eq!(
        client
            .transcribe_with_cancel(&[0], "x.wav", "m", "", &stop)
            .await,
        Err(Cancelled)
    );
    assert_eq!(client.disconnect_with_cancel(&stop).await, Err(Cancelled));

    let data = vec![1; 16 << 20];
    let mut upload = Box::pin(client.transcribe(&data, "x.wav", "m", ""));
    assert!(upload
        .as_mut()
        .poll(&mut Context::from_waker(Waker::noop()))
        .is_pending());
    client.cancel();
    assert_eq!(upload.await, Err(Cancelled));
    assert!(client.models().await.unwrap().is_empty());
    client.disconnect().await.unwrap();
    server.join().unwrap();
}

#[tokio::test]
async fn dispatched_revocation_survives_a_dropped_waiter() {
    let (listener, code) = host();
    let (started, entered) = oneshot::channel();
    let (resume, proceed) = mpsc::channel();
    let server = thread::spawn(move || {
        pair(&listener, true);
        let (peer, _) = accept(&listener, "connection");
        started.send(()).unwrap();
        proceed.recv_timeout(Duration::from_secs(3)).unwrap();
        respond(peer, 204, "");
    });
    let client = AsyncCove::connect(&code).await.unwrap();
    let worker = client.clone();
    let task = tokio::spawn(async move { worker.disconnect().await });
    entered.await.unwrap();
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    assert_eq!(client.models().await, Err(Disconnected));
    resume.send(()).unwrap();
    client.disconnect().await.unwrap();
    server.join().unwrap();
}
