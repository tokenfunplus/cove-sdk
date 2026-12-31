mod common;
use common::*;
use cove_desktop::{CancellationToken, Cove, CoveError::*};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Read, Write},
    sync::mpsc,
    thread,
    time::Duration,
};

#[test]
fn strict_pairing_and_no_redirects() {
    for port in ["0", "080", "+80", "localhost", "80:80", "65536", "1/"] {
        assert!(matches!(
            Cove::connect(&format!("cove1.{port}.{}", "a".repeat(43))),
            Err(InvalidCode)
        ));
    }
    let (listener, code) = host();
    let server = thread::spawn(move || {
        let (mut stream, _) = accept(&listener, "pair");
        write!(
            stream,
            "HTTP/1.1 307 Redirect\r\nLocation: http://{}/other\r\nContent-Length: 0\r\n\r\n",
            listener.local_addr().unwrap()
        )
        .unwrap();
    });
    assert!(matches!(Cove::connect(&code), Err(Unavailable)));
    server.join().unwrap();
}

#[test]
fn confirmed_client_sends_only_file_format_and_filters_tools() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, true);
        respond(
            accept(&listener, "tools").0,
            200,
            r#"{"capabilities":["ocr","future"],"models":[{"id":"read","name":"Reader","capability":"ocr"},{"id":"other","name":"Other","capability":"search"}]}"#,
        );
        let (stream, body) = accept(&listener, "ocr");
        assert_eq!(body["name"], "input.png");
        assert_eq!(body["model_id"], "read");
        assert!(body["data_base64"].as_str().unwrap().len() > 128 << 10);
        respond(stream, 200, r#"{"text":"ok"}"#);
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    let tools = client.tools().unwrap();
    assert_eq!(tools.capabilities, ["ocr"]);
    assert_eq!(tools.models_for("ocr")[0].id, "read");
    assert!(tools.models_for("search").is_empty());
    assert_eq!(
        client.recognize_text(&[1], "test.gif", "read"),
        Err(InvalidFile)
    );
    assert_eq!(
        client.transcribe(&[1], "test.wav", "listen", "xx"),
        Err(InvalidFile)
    );
    assert_eq!(
        client.search_document(&[1], "test.md", "", "read"),
        Err(InvalidQuery)
    );
    assert_eq!(client.generate_image(" ", "paint"), Err(InvalidImagePrompt));
    assert_eq!(
        client.generate_local(&"x".repeat(12001), "chat"),
        Err(InvalidPrompt)
    );
    assert_eq!(
        client
            .recognize_text(&vec![1; 1 << 20], "/private/File.PNG", "read")
            .unwrap(),
        "ok"
    );
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn fragmented_chunked_stream_resets_text_and_disconnect_stops_buffered_events() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, false);
        respond(accept(&listener, "tools").0, 404, "");
        for _ in 0..2 {
            let (mut stream, _) = accept(&listener, "generate");
            let data="{\"type\":\"delta\",\"text\":\"\u{1f642}\"}\n{\"type\":\"delta\",\"reset\":true,\"text\":\"ok\"}\n{\"type\":\"done\"}";
            let mut response = b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson; charset=utf-8\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
            for b in data.bytes() {
                response.extend_from_slice(&[b'1', 13, 10, b, 13, 10]);
            }
            response.extend_from_slice(b"0\r\n\r\n");
            stream.write_all(&response).unwrap();
        }
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    assert!(client.tools().unwrap().capabilities.is_empty());
    let mut seen = Vec::new();
    assert_eq!(
        client
            .generate_stream("example", "chat", |v| seen.push(v.to_owned()))
            .unwrap(),
        "ok"
    );
    assert_eq!(seen, ["\u{1f642}", "ok"]);
    let mut count = 0;
    let result = client.generate_stream("example", "chat", |_| {
        count += 1;
        client.disconnect().unwrap();
    });
    assert_eq!(result, Err(Disconnected));
    assert_eq!(count, 1);
    assert_eq!(client.models(), Err(Disconnected));
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn cancellation_unblocks_socket_and_preserves_grant() {
    let (listener, code) = host();
    let (started, ready) = mpsc::channel();
    let server = thread::spawn(move || {
        pair(&listener, true);
        let (mut stream, _) = accept(&listener, "generate");
        started.send(()).unwrap();
        assert_eq!(stream.read(&mut [0]).unwrap(), 0);
        respond(accept(&listener, "models").0, 200, r#"{"models":[]}"#);
        respond(
            accept(&listener, "connection").0,
            503,
            "private diagnostics",
        );
        respond(accept(&listener, "connection").0, 401, "");
    });
    let client = Cove::connect(&code).unwrap();
    let worker = client.clone();
    let task = thread::spawn(move || worker.generate_local("hello", "model"));
    ready.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(client.generate_local("other", "model"), Err(Busy));
    client.cancel();
    assert_eq!(task.join().unwrap(), Err(Cancelled));
    assert!(client.models().unwrap().is_empty());
    assert_eq!(client.disconnect(), Err(Unavailable));
    assert_eq!(client.models(), Err(Disconnected));
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn revoked_stream_removes_grant_and_keeps_diagnostics_private() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, true);
        let (mut stream, _) = accept(&listener, "generate");
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\n\r\n{\"type\":\"error\",\"code\":\"disconnected\",\"message\":\"hidden\"}\n").unwrap();
    });
    let client = Cove::connect(&code).unwrap();
    let error = client.generate_local("test", "chat").unwrap_err();
    assert_eq!(error.code(), "disconnected");
    assert!(!error.to_string().contains("hidden"));
    assert_eq!(client.models(), Err(Disconnected));
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn only_final_revocation_releases_local_credentials() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, false);
        respond(accept(&listener, "connection").0, 202, "");
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    assert_eq!(client.disconnect(), Err(Unavailable));
    assert_eq!(client.models(), Err(Disconnected));
    client.disconnect().unwrap();
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn large_upload_preserves_final_denial_even_after_continue_or_fallback() {
    for delay in [false, true] {
        let (listener, code) = host();
        let server = thread::spawn(move || {
            pair(&listener, true);
            for status in [403, 401] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut input = BufReader::new(&mut stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert_ne!(input.read_line(&mut headers).unwrap(), 0);
                }
                assert!(headers.contains("Expect: 100-continue"));
                let interim = if delay {
                    thread::sleep(Duration::from_millis(800));
                    ""
                } else {
                    "HTTP/1.1 100 Continue\r\n\r\n"
                };
                let reply = format!("{interim}HTTP/1.1 {status} Denied\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                stream.write_all(reply.as_bytes()).unwrap();
                // Leave the request payload unread, just as an early denial would.
                thread::sleep(Duration::from_millis(20));
            }
        });
        let client = Cove::connect(&code).unwrap();
        let bytes = vec![0; 4 << 20];
        for error in [PermissionDenied, Disconnected] {
            assert_eq!(client.transcribe(&bytes, "test.wav", "m", ""), Err(error));
        }
        assert_eq!(client.models(), Err(Disconnected));
        client.disconnect().unwrap();
        server.join().unwrap();
    }
}

#[test]
fn truncated_http_is_never_a_complete_message() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, false);
        let (mut peer, _) = accept(&listener, "models");
        let body = r#"{"models":[]}"#;
        write!(peer, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{}\r\n0\r\n",body.len(),body).unwrap();
        drop(peer);
        for chunked in [false, true] {
            for suffix in ["", "\n"] {
                let (mut peer, _) = accept(&listener, "generate");
                let body =
                    format!("{{\"type\":\"delta\",\"text\":\"x\"}}\n{{\"type\":\"done\"}}{suffix}");
                let prefix = "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\n";
                if chunked {
                    write!(
                        peer,
                        "{prefix}Transfer-Encoding: chunked\r\n\r\n{:x}\r\n{body}\r\n0\r\n",
                        body.len()
                    )
                    .unwrap();
                } else {
                    write!(
                        peer,
                        "{prefix}Content-Length: {}\r\n\r\n{body}",
                        body.len() + 100
                    )
                    .unwrap();
                }
            }
        }
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    assert_eq!(client.models(), Err(Unavailable));
    for _ in 0..4 {
        assert_eq!(client.generate_local("x", "x"), Err(Incomplete));
    }
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn objects_and_model_ids_are_checked_before_use() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, false);
        for models in [
            json!([[["id", "name"]]]),
            json!({"models":[["id","name"]]}),
            json!({"models":[{"id":"","name":"name"}]}),
            json!({"models":[{"id":"x".repeat(256),"name":"name"}]}),
        ] {
            respond(accept(&listener, "models").0, 200, &models.to_string());
        }
        respond(
            accept(&listener, "tools").0,
            200,
            r#"{"capabilities":["ocr","ocr"],"models":[]}"#,
        );
        respond(
            accept(&listener, "tools").0,
            200,
            r#"{"capabilities":["ocr"],"models":[{"capability":"ocr","id":"","name":"x"}]}"#,
        );
        respond(accept(&listener, "ocr").0, 200, r#"["example"]"#);
        respond(
            accept(&listener, "search").0,
            200,
            r#"{"matches":[["text",1,1]]}"#,
        );
        respond(
            accept(&listener, "search").0,
            200,
            r#"{"matches":[{"text":"x","score":1,"page":null}]}"#,
        );
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    for _ in 0..4 {
        assert_eq!(client.models(), Err(Unavailable));
    }
    for _ in 0..2 {
        assert!(matches!(client.tools(), Err(Unavailable)));
    }
    assert_eq!(
        client.recognize_text(&[1], "x.png", "m"),
        Err(ProcessingFailed)
    );
    for _ in 0..2 {
        assert_eq!(
            client.search_document(&[1], "x.md", "q", "m"),
            Err(ProcessingFailed)
        );
    }
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn cancelling_pair_or_confirm_always_rolls_back_a_known_grant() {
    for stage in ["legacy", "pair", "confirm", "lost"] {
        let (listener, code) = host();
        let cancellation = CancellationToken::new();
        let cancel = cancellation.clone();
        let server = thread::spawn(move || {
            let (peer, _) = accept(&listener, "pair");
            let mut reply = json!({"token": "t".repeat(43)});
            if stage != "legacy" {
                reply["confirm"] = true.into();
            }
            if matches!(stage, "legacy" | "pair") {
                cancel.cancel();
            }
            respond(peer, 201, &reply.to_string());
            if matches!(stage, "confirm" | "lost") {
                let (peer, _) = accept(&listener, "confirm");
                if stage == "lost" {
                    drop(peer);
                } else {
                    cancel.cancel();
                    respond(peer, 204, "");
                }
            }
            let status = if stage == "lost" { 503 } else { 204 };
            respond(accept(&listener, "connection").0, status, "");
        });
        let error = Cove::connect_with_cancel(&code, &cancellation).err();
        assert_eq!(
            error,
            Some(if stage == "lost" {
                RevocationUnconfirmed
            } else {
                Cancelled
            })
        );
        server.join().unwrap();
    }
    assert_eq!(RevocationUnconfirmed.code(), "revocationUnconfirmed");
}

#[test]
fn pre_cancelled_work_never_dispatches_and_operation_tokens_are_independent() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, true);
        let (mut peer, _) = accept(&listener, "generate");
        let body = "{\"type\":\"delta\",\"text\":\"a\"}\n{\"type\":\"delta\",\"text\":\"b\"}\n{\"type\":\"done\"}\n";
        write!(peer, "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        respond(accept(&listener, "models").0, 200, r#"{"models":[]}"#);
        respond(accept(&listener, "connection").0, 204, "");
    });
    let stop = CancellationToken::new();
    stop.cancel();
    assert!(matches!(
        Cove::connect_with_cancel(&code, &stop),
        Err(Cancelled)
    ));
    let session = CancellationToken::new();
    let client = Cove::connect_with_cancel(&code, &session).unwrap();
    assert_eq!(client.models_with_cancel(&stop), Err(Cancelled));
    assert_eq!(
        client.generate_stream_with_cancel("x", "x", &stop, |_| panic!()),
        Err(Cancelled)
    );

    let generation = CancellationToken::new();
    let mut seen = 0;
    let result = client.generate_stream_with_cancel("x", "x", &generation, |_| {
        seen += 1;
        generation.cancel();
    });
    assert_eq!(result, Err(Cancelled));
    assert_eq!(seen, 1);
    assert!(client.models().unwrap().is_empty());

    session.cancel();
    assert_eq!(
        client.transcribe(&vec![0; 16 << 20], "test.wav", "m", ""),
        Err(Cancelled)
    );
    assert_eq!(client.models(), Err(Cancelled));
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn cancelled_inventory_unblocks_without_revoking_the_session() {
    let (listener, code) = host();
    let token = CancellationToken::new();
    let cancellation = token.clone();
    let server = thread::spawn(move || {
        pair(&listener, false);
        let (mut stream, _) = accept(&listener, "models");
        cancellation.cancel();
        assert_eq!(stream.read(&mut [0]).unwrap(), 0);
        respond(accept(&listener, "models").0, 200, r#"{"models":[]}"#);
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    assert_eq!(client.models_with_cancel(&token), Err(Cancelled));
    assert!(client.models().unwrap().is_empty());
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn reject_ambiguous_and_oversized_headers() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, false);
        for fields in [
            "Content-Length: 0\r\nTransfer-Encoding: chunked".to_string(),
            "Content-Length: 0\r\nContent-Length: 5".to_string(),
            "Transfer-Encoding: unsupported".to_string(),
            format!("X-Field: {}", "x".repeat(16 << 10)),
        ] {
            let (mut stream, _) = accept(&listener, "models");
            let response =
                format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n{fields}\r\n\r\n");
            let _ = stream.write_all(response.as_bytes());
        }
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    for _ in 0..4 {
        assert_eq!(client.models(), Err(Unavailable));
    }
    client.disconnect().unwrap();
    server.join().unwrap();
}
