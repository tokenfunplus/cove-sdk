use super::*;
use serde_json::json;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{atomic::AtomicU64, mpsc};
use std::thread;
use std::time::{Duration, Instant};
use tauri::async_runtime::block_on;

const WAIT: Duration = Duration::from_secs(3);
const PROMPT: &str = "Quoted \"line\"\n\u{2728}";
const MODELS: &str = r#"{"models":[{"id":"one","name":"Small"},{"id":"two","name":"Large"}]}"#;
const DRAFT: &str = "{\"type\":\"delta\",\"text\":\"X\"}\n{\"type\":\"delta\",\"text\":\"OK\",\"reset\":true}\n{\"type\":\"done\"}\n";

struct Host(TcpListener);

impl Host {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        Self(listener)
    }

    fn code(&self) -> String {
        format!(
            "cove1.{}.{}",
            self.0.local_addr().unwrap().port(),
            "y".repeat(43)
        )
    }

    // Tests decide when each response arrives. No sleeps are used to sequence
    // cancellation against the SDK's network requests.
    fn expect(&self, route: &str) -> TcpStream {
        let start = Instant::now();
        let socket = loop {
            match self.0.accept() {
                Ok((socket, _)) => break socket,
                Err(error) if error.kind() == ErrorKind::WouldBlock && start.elapsed() < WAIT => {
                    thread::sleep(Duration::from_millis(1))
                }
                _ => panic!("No request to {route}"),
            }
        };
        socket.set_nonblocking(false).unwrap();
        socket.set_read_timeout(Some(WAIT)).unwrap();
        let mut reader = BufReader::new(&socket);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut headers).unwrap() > 0);
        }
        let method = match route {
            "models" => "GET",
            "connection" => "DELETE",
            _ => "POST",
        };
        assert!(
            headers.starts_with(&format!("{method} /api/desktop/v1/{route} ")),
            "Unexpected request, expected {route}"
        );
        let size = headers
            .to_lowercase()
            .lines()
            .find_map(|line| line.strip_prefix("content-length: ")?.parse().ok())
            .unwrap_or(0);
        let mut body = vec![0; size];
        reader.read_exact(&mut body).unwrap();
        if route == "generate" {
            let payload: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(payload, json!({"model_id":"two","prompt":PROMPT}));
        }
        socket
    }

    fn pair(&self) {
        grant(self.expect("pair"));
        respond(self.expect("confirm"), 204, "");
    }

    fn connect(&self, session: &Arc<Session>) {
        let result = start(session, Request::Connect(self.code()));
        self.pair();
        respond(self.expect("models"), 200, MODELS);
        assert_eq!(
            result.join().unwrap().unwrap(),
            serde_json::from_str::<Value>(MODELS).unwrap()
        );
    }

    fn revoke(&self, session: &Arc<Session>, status: u16) -> Result<bool, Value> {
        let session = session.clone();
        let worker = thread::spawn(move || block_on(session.revoke()));
        respond(self.expect("connection"), status, "");
        worker.join().unwrap()
    }
}

fn grant(socket: TcpStream) {
    let body = json!({"token": "x".repeat(43), "confirm": true});
    respond(socket, 201, &body.to_string());
}

fn respond(mut socket: TcpStream, status: u16, body: &str) {
    let kind = if body == DRAFT { "x-ndjson" } else { "json" };
    write!(socket, "HTTP/1.1 {status} Test\r\nContent-Type: application/{kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
}

fn next_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn start(session: &Arc<Session>, request: Request) -> thread::JoinHandle<Reply> {
    start_as(session, next_id(), request)
}

fn start_as(session: &Arc<Session>, id: u64, request: Request) -> thread::JoinHandle<Reply> {
    let session = session.clone();
    thread::spawn(move || block_on(session.submit(id, request)))
}

fn generate_request() -> Request {
    Request::Generate {
        prompt: PROMPT.into(),
        model_id: "two".into(),
        on_update: Channel::new(|_| Ok(())),
    }
}

#[test]
fn navigation_rejects_external_pages_and_reload() {
    let first = AtomicBool::new(true);
    let local = "tauri://localhost/".parse().unwrap();
    assert!(!allow_navigation(
        &first,
        &"https://example.invalid".parse().unwrap()
    ));
    assert!(allow_navigation(&first, &local));
    assert!(!allow_navigation(&first, &local));
}

#[test]
fn local_ipc_selects_a_model_streams_snapshots_and_reuses_the_grant() {
    let host = Host::new();
    let code = host.code();
    let server = thread::spawn(move || {
        host.pair();
        respond(host.expect("models"), 200, MODELS);
        respond(host.expect("models"), 200, MODELS);
        respond(host.expect("generate"), 200, DRAFT);
        respond(host.expect("generate"), 200, DRAFT);
        respond(host.expect("connection"), 204, "");
    });
    let (send, snapshots) = mpsc::channel();
    let app = configure(tauri::test::mock_builder())
        .channel_interceptor(move |_, _, _, reply| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = reply {
                send.send(serde_json::from_str::<String>(text).unwrap())
                    .unwrap();
            }
            true
        })
        .build(tauri::generate_context!())
        .unwrap();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    assert!(app.asset_resolver().get("index.html".into()).is_some());
    let invoke = |url: &str, cmd: &str, payload: Value| {
        let request = tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: url.parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(payload),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_owned(),
        };
        tauri::test::get_ipc_response(&webview, request)
            .map(|reply| reply.deserialize::<Value>().unwrap())
    };
    let local = |cmd, mut payload: Value| {
        payload["operationId"] = next_id().into();
        invoke("tauri://localhost/", cmd, payload)
    };
    let listen = json!({"event":"close-failed","target":{"kind":"Any"},"handler":50});
    let event_id = local("plugin:event|listen", listen).unwrap();
    assert!(local(
        "plugin:event|emit",
        json!({"event":"close-failed","payload":{}})
    )
    .is_err());
    assert!(local(
        "plugin:event|unlisten",
        json!({"event":"close-failed","eventId":event_id})
    )
    .is_ok());
    // The cancel can be delivered first when its asynchronous partner is queued.
    let id = next_id();
    assert_eq!(
        invoke("tauri://localhost/", "cancel", json!({"operationId":id})),
        Ok(Value::Null)
    );
    let request = json!({"operationId":id, "code":code});
    let error = invoke("tauri://localhost/", "connect", request).unwrap_err();
    assert_eq!(error["code"], "cancelled");
    assert_eq!(error["codeConsumed"], false);
    assert!(local("force_quit", json!({})).is_err());
    assert!(invoke(
        "https://example.invalid",
        "connect",
        json!({"code":code,"operationId":next_id()})
    )
    .is_err());
    let invalid = local("connect", json!({"code":"private-invalid-code"})).unwrap_err();
    assert_eq!(invalid["code"], "invalidCode");
    assert!(!invalid.to_string().contains("private-invalid-code"));
    let models: Value = serde_json::from_str(MODELS).unwrap();
    assert_eq!(local("connect", json!({"code":code})), Ok(models.clone()));
    assert_eq!(local("refresh_models", json!({})), Ok(models));
    for _ in 0..2 {
        let args = json!({"prompt":PROMPT, "modelId":"two", "onUpdate":"__CHANNEL__:40"});
        assert_eq!(local("generate", args), Ok(json!({"text":"OK"})));
        assert_eq!(snapshots.recv_timeout(WAIT).unwrap(), "X");
        assert_eq!(snapshots.recv_timeout(WAIT).unwrap(), "OK");
    }
    assert_eq!(local("cancel", json!({})), Ok(Value::Null));
    assert_eq!(local("disconnect", json!({})), Ok(Value::Null));
    assert_eq!(
        local("refresh_models", json!({})).unwrap_err()["code"],
        "disconnected"
    );
    server.join().unwrap();
}

#[test]
fn quit_waits_for_pair_cleanup_without_confirming_a_cancelled_grant() {
    for route in ["pair", "confirm", "models"] {
        let host = Host::new();
        let session = Arc::new(Session::default());
        let worker = start(&session, Request::Connect(host.code()));
        if route != "pair" {
            grant(host.expect("pair"));
        }
        if route == "models" {
            respond(host.expect("confirm"), 204, "");
        }
        let pending = host.expect(route);
        let (exit, exited) = mpsc::channel();
        let mut prevented = 0;
        session.defer_quit(|| prevented += 1, move |result| exit.send(result).unwrap());
        session.defer_quit(|| prevented += 1, |_| panic!("Repeated quit"));
        assert_eq!(prevented, 2);
        match route {
            "pair" => grant(pending),
            "confirm" => respond(pending, 204, ""),
            _ => drop(pending),
        }
        let revoke = host.expect("connection");
        assert_eq!(exited.try_recv(), Err(mpsc::TryRecvError::Empty));
        respond(revoke, 204, "");
        exited.recv_timeout(WAIT).unwrap().unwrap();
        let error = worker.join().unwrap().unwrap_err();
        assert_eq!(error["code"], "cancelled");
        assert_eq!(error["codeConsumed"], true);
        assert!(block_on(session.submit(next_id(), Request::Connect(host.code()))).is_err());
        session.defer_quit(
            || panic!("Cannot exit after cleanup"),
            |_| panic!("Repeated quit"),
        );
    }
}

#[test]
fn lost_confirmation_and_failed_cleanup_warn_about_manual_revocation() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    let worker = start(&session, Request::Connect(host.code()));
    grant(host.expect("pair"));
    drop(host.expect("confirm"));
    respond(host.expect("connection"), 503, "");
    let error = worker.join().unwrap().unwrap_err();
    assert_eq!(error["code"], "revocationUnconfirmed");
    assert_eq!(error["codeConsumed"], true);
    assert!(error["message"].as_str().unwrap().contains("Revoke access"));
    assert_eq!(error["connected"], false);
    assert_eq!(error["retryDisconnect"], false);
    host.connect(&session);
    host.revoke(&session, 204).unwrap();
}

#[test]
fn empty_inventory_on_pair_or_refresh_disconnects_and_explains_setup() {
    for refresh in [false, true] {
        let host = Host::new();
        let session = Arc::new(Session::default());
        let worker = if refresh {
            host.connect(&session);
            start(&session, Request::Refresh)
        } else {
            let worker = start(&session, Request::Connect(host.code()));
            host.pair();
            worker
        };
        respond(host.expect("models"), 200, r#"{"models":[]}"#);
        respond(host.expect("connection"), 204, "");
        let error = worker.join().unwrap().unwrap_err();
        assert_eq!(error["code"], "modelUnavailable");
        assert_eq!(error["codeConsumed"], !refresh);
        assert_eq!(error["connected"], false);
        assert!(error["message"].as_str().unwrap().contains("On this Mac"));
        assert_eq!(
            block_on(session.submit(next_id(), generate_request())).unwrap_err()["code"],
            "disconnected"
        );
    }
}

#[test]
fn generation_cancel_retains_connection_and_rejects_concurrent_work() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    host.connect(&session);
    for (request, route) in [
        (generate_request(), "generate"),
        (Request::Refresh, "models"),
    ] {
        let id = next_id();
        let worker = start_as(&session, id, request);
        let mut blocked = host.expect(route);
        for other in [
            Request::Connect(host.code()),
            generate_request(),
            Request::Refresh,
        ] {
            assert_eq!(
                block_on(session.submit(next_id(), other)).unwrap_err()["code"],
                "busy"
            );
        }
        session.cancel(id);
        assert_eq!(blocked.read(&mut [0; 1]).unwrap(), 0);
        let error = worker.join().unwrap().unwrap_err();
        assert_eq!(error["code"], "cancelled");
        assert_eq!(error["connected"], true);
    }
    let worker = start(&session, generate_request());
    respond(host.expect("generate"), 200, DRAFT);
    assert_eq!(worker.join().unwrap(), Ok(json!({"text":"OK"})));
    host.revoke(&session, 204).unwrap();
}

#[test]
fn failed_disconnect_only_allows_retry_then_pairing_again() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    host.connect(&session);
    let error = host.revoke(&session, 503).unwrap_err();
    assert_eq!(error["code"], "revocationUnconfirmed");
    assert_eq!(error["connected"], false);
    assert_eq!(error["retryDisconnect"], true);
    for other in [
        Request::Connect(host.code()),
        generate_request(),
        Request::Refresh,
    ] {
        assert_eq!(
            block_on(session.submit(next_id(), other)).unwrap_err()["retryDisconnect"],
            true
        );
    }
    host.revoke(&session, 204).unwrap();
    host.connect(&session);
    host.revoke(&session, 204).unwrap();
}

#[test]
fn terminate_revokes_idle_and_generating_sessions() {
    for active in [false, true] {
        let host = Host::new();
        let session = Arc::new(Session::default());
        host.connect(&session);
        let worker = active.then(|| (start(&session, generate_request()), host.expect("generate")));
        let quitting = thread::spawn(move || session.terminate());
        let delete = host.expect("connection");
        respond(delete, 204, "");
        if let Some((worker, mut blocked)) = worker {
            assert_eq!(blocked.read(&mut [0; 1]).unwrap(), 0);
            assert!(worker.join().unwrap().is_err());
        }
        quitting.join().unwrap();
    }
}

#[test]
fn manual_disconnect_stops_generation_and_blocks_pairing_until_delete_finishes() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    host.connect(&session);
    let worker = start(&session, generate_request());
    let mut pending = host.expect("generate");
    let other = session.clone();
    let revoking = thread::spawn(move || block_on(other.revoke()));
    let delete = host.expect("connection");
    assert_eq!(pending.read(&mut [0; 1]).unwrap(), 0);
    assert_eq!(
        block_on(session.submit(next_id(), Request::Connect(host.code()))).unwrap_err()["code"],
        "busy"
    );
    respond(delete, 204, "");
    revoking.join().unwrap().unwrap();
    let error = worker.join().unwrap().unwrap_err();
    assert_eq!(error["connected"], false);
    host.connect(&session);
    host.revoke(&session, 204).unwrap();
}

#[test]
fn transient_generation_failure_keeps_access_but_revocation_requires_new_pairing() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    host.connect(&session);
    let worker = start(&session, generate_request());
    respond(host.expect("generate"), 422, "");
    let error = worker.join().unwrap().unwrap_err();
    assert_eq!(error["code"], "modelUnavailable");
    assert_eq!(error["connected"], true);
    let worker = start(&session, generate_request());
    respond(host.expect("generate"), 401, "");
    let error = worker.join().unwrap().unwrap_err();
    assert_eq!(error["code"], "disconnected");
    assert_eq!(error["connected"], false);
    host.connect(&session);
    host.revoke(&session, 204).unwrap();
}

#[test]
fn failed_initial_model_load_releases_access_and_exposes_retry_if_needed() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    let worker = start(&session, Request::Connect(host.code()));
    host.pair();
    respond(host.expect("models"), 503, "");
    respond(host.expect("connection"), 503, "");
    let error = worker.join().unwrap().unwrap_err();
    assert_eq!(error["code"], "revocationUnconfirmed");
    assert_eq!(error["retryDisconnect"], true);
    assert_eq!(error["connected"], false);
    host.revoke(&session, 204).unwrap();
}

#[test]
fn queued_start_and_late_cancel_are_scoped_to_their_own_operation() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    let id = next_id();
    let queued = session.submit(id, Request::Connect(host.code()));
    session.cancel(id);
    let error = block_on(queued).unwrap_err();
    assert_eq!(error["code"], "cancelled");
    assert_eq!(error["codeConsumed"], false);
    assert_eq!(host.0.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    host.connect(&session);
    let worker = start(&session, generate_request());
    let pending = host.expect("generate");
    session.cancel(id);
    respond(pending, 200, DRAFT);
    assert_eq!(worker.join().unwrap(), Ok(json!({"text":"OK"})));
    host.revoke(&session, 204).unwrap();
}

fn close(session: &Arc<Session>) -> mpsc::Receiver<Result<(), Value>> {
    let (sender, result) = mpsc::channel();
    let mut prevented = false;
    session.defer_quit(
        || prevented = true,
        move |outcome| sender.send(outcome).unwrap(),
    );
    assert!(prevented);
    result
}

#[test]
fn failed_close_defers_exit_until_successful_retry_or_explicit_force() {
    for retry in [false, true] {
        let session = Arc::new(Session::default());
        let host = Host::new();
        host.connect(&session);
        assert!(session.force_quit().is_err());
        let closing = close(&session);
        respond(host.expect("connection"), 503, "");
        let error = closing.recv_timeout(WAIT).unwrap().unwrap_err();
        assert_eq!(error["code"], "revocationUnconfirmed");
        assert_eq!(error["retryDisconnect"], true);
        assert!(block_on(session.submit(next_id(), generate_request())).is_err());
        if retry {
            assert!(host.revoke(&session, 204).unwrap());
        } else {
            session.force_quit().unwrap();
        }
        session.defer_quit(|| panic!("exit was vetoed"), |_| panic!("duplicate close"));
        session.terminate();
        assert_eq!(host.0.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }
}

#[test]
fn window_close_joins_a_manual_disconnect_and_can_retry_a_failed_delete() {
    let session = Arc::new(Session::default());
    let host = Host::new();
    host.connect(&session);
    let other = session.clone();
    let manual = thread::spawn(move || block_on(other.revoke()));
    let first = host.expect("connection");
    let closing = close(&session);
    respond(first, 503, "");
    assert!(manual.join().unwrap().is_err());
    assert!(closing.recv_timeout(WAIT).unwrap().is_err());
    let retry = close(&session);
    respond(host.expect("connection"), 204, "");
    retry.recv_timeout(WAIT).unwrap().unwrap();
    session.terminate();
    assert_eq!(host.0.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
}

#[test]
fn confirmation_failure_with_successful_cleanup_reports_consumed_code() {
    let session = Arc::new(Session::default());
    let host = Host::new();
    let worker = start(&session, Request::Connect(host.code()));
    grant(host.expect("pair"));
    respond(host.expect("confirm"), 503, "");
    respond(host.expect("connection"), 204, "");
    let error = worker.join().unwrap().unwrap_err();
    assert_eq!(error["code"], "unavailable");
    assert_eq!(error["codeConsumed"], true);
    assert_eq!(error["retryDisconnect"], false);
}

#[test]
fn close_with_lost_cleanup_handle_requires_manual_revocation_or_force() {
    let session = Arc::new(Session::default());
    let host = Host::new();
    let worker = start(&session, Request::Connect(host.code()));
    let pending = host.expect("pair");
    let closing = close(&session);
    grant(pending);
    respond(host.expect("connection"), 503, "");
    let error = closing.recv_timeout(WAIT).unwrap().unwrap_err();
    assert_eq!(error["codeConsumed"], true);
    assert_eq!(error["retryDisconnect"], false);
    assert_eq!(
        worker.join().unwrap().unwrap_err()["code"],
        "revocationUnconfirmed"
    );
    assert!(block_on(session.revoke()).is_err());
    session.force_quit().unwrap();
}

#[test]
fn ipc_cancel_arrives_before_queued_connect_is_polled() {
    // Tauri's runtime is process-global. Use a separate copy of this test with
    // a paused executor so the interleaving doesn't depend on thread timing.
    const CHILD: &str = "COVE_TEST_QUEUED_CONNECT";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "tests::ipc_cancel_arrives_before_queued_connect_is_polled",
            ])
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    tauri::async_runtime::set(runtime.handle().clone());
    let app = configure(tauri::test::mock_builder())
        .build(tauri::generate_context!())
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let view: &tauri::Webview<tauri::test::MockRuntime> = window.as_ref();
    let host = Host::new();
    let request = |cmd: &str, data| tauri::webview::InvokeRequest {
        cmd: cmd.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "tauri://localhost/".parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(data),
        headers: Default::default(),
        invoke_key: tauri::test::INVOKE_KEY.to_owned(),
    };
    let (send, result) = tokio::sync::oneshot::channel();
    let connect = request("connect", json!({"code":host.code(),"operationId":1}));
    view.clone().on_message(
        connect,
        Box::new(move |_, _, response, _, _| {
            let _ = send.send(response);
        }),
    );
    let cancel = request("cancel", json!({"operationId":1}));
    tauri::test::assert_ipc_response(&window, cancel, Ok(Value::Null));
    let response =
        runtime.block_on(async { tokio::time::timeout(WAIT, result).await.unwrap().unwrap() });
    let tauri::ipc::InvokeResponse::Err(error) = response else {
        panic!("Pairing ignored cancellation")
    };
    assert_eq!(error.0["code"], "cancelled");
    assert_eq!(error.0["codeConsumed"], false);
    assert_eq!(host.0.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
}

#[test]
fn stream_flushes_while_the_model_is_idle_and_preserves_final_text() {
    let host = Host::new();
    let session = Arc::new(Session::default());
    host.connect(&session);
    let (tx, rx) = mpsc::channel();
    let worker = start(
        &session,
        Request::Generate {
            prompt: PROMPT.into(),
            model_id: "two".into(),
            on_update: Channel::new(move |reply| {
                tx.send(reply.deserialize::<String>().unwrap()).unwrap();
                Ok(())
            }),
        },
    );
    let mut socket = host.expect("generate");
    write!(
        socket,
        "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let delta = |text, reset| json!({"type":"delta","text":text,"reset":reset});
    writeln!(socket, "{}\n{}", delta("a", false), delta("b", false)).unwrap();
    assert_eq!(rx.recv_timeout(WAIT).unwrap(), "a");
    assert_eq!(rx.recv_timeout(WAIT).unwrap(), "ab");
    writeln!(
        socket,
        "{}\n{}\n{}",
        delta("abc", true),
        delta("d", false),
        json!({"type":"done"})
    )
    .unwrap();
    drop(socket);
    assert_eq!(worker.join().unwrap(), Ok(json!({"text":"abcd"})));
    assert_eq!(rx.recv_timeout(WAIT).unwrap(), "abc");
    assert_eq!(rx.recv_timeout(WAIT).unwrap(), "abcd");
    host.revoke(&session, 204).unwrap();
}

#[test]
fn close_failed_event_carries_pairing_progress_and_retry_state() {
    use tauri::Listener;

    let app = configure(tauri::test::mock_builder())
        .build(tauri::generate_context!())
        .unwrap();
    let _window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let session = app.state::<Arc<Session>>().inner().clone();
    let host = Host::new();
    let worker = start(&session, Request::Connect(host.code()));
    host.pair();
    let mut pending = host.expect("models");

    let (tx, rx) = mpsc::channel();
    app.listen_any("close-failed", move |event| {
        tx.send(serde_json::from_str::<Value>(event.payload()).unwrap())
            .unwrap();
    });
    let mut prevented = false;
    request_quit(app.handle(), 0, || prevented = true);
    assert!(prevented);
    let delete = host.expect("connection");
    assert_eq!(pending.read(&mut [0; 1]).unwrap(), 0);
    respond(delete, 503, "");
    let payload = rx.recv_timeout(WAIT).unwrap();
    assert_eq!(payload["codeConsumed"], true);
    assert_eq!(payload["retryDisconnect"], true);
    assert_eq!(payload["connected"], false);
    assert_eq!(worker.join().unwrap().unwrap_err()["codeConsumed"], true);
    assert!(host.revoke(&session, 204).unwrap());
}
