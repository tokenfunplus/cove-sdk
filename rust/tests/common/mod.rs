use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    time::Duration,
};

pub fn host() -> (TcpListener, String) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    (listener, format!("cove1.{port}.{}", "a".repeat(43)))
}

pub fn accept(host: &TcpListener, route: &str) -> (TcpStream, Value) {
    let (mut stream, _) = host.accept().unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let mut input = BufReader::new(&mut stream);
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        assert_ne!(input.read_line(&mut headers).unwrap(), 0);
    }
    let method = match route {
        "models" | "tools" => "GET",
        "connection" => "DELETE",
        _ => "POST",
    };
    assert!(headers.starts_with(&format!("{method} /api/desktop/v1/{route} ")));
    assert!(headers.contains(&format!("Host: {}\r\n", host.local_addr().unwrap())));
    assert!(headers.contains("X-Cove-Desktop: 1\r\n"));
    if route == "pair" {
        assert!(!headers.contains("Authorization:"));
        assert!(headers.contains("X-Cove-Pair-Confirmation: 1\r\n"));
    } else {
        assert!(headers.contains(&format!("Authorization: Bearer {}\r\n", "t".repeat(43))));
    }
    let count = headers
        .lines()
        .find_map(|s| s.strip_prefix("Content-Length: ")?.parse().ok())
        .unwrap_or(0);
    if headers.contains("Expect: 100-continue") {
        input
            .get_mut()
            .write_all(b"HTTP/1.1 100 Continue\r\n\r\n")
            .unwrap();
    }
    let mut body = vec![0; count];
    input.read_exact(&mut body).unwrap();
    let value = if count > 0 {
        serde_json::from_slice(&body).unwrap()
    } else {
        Value::Null
    };
    (stream, value)
}

pub fn respond(mut stream: TcpStream, status: u16, body: &str) {
    write!(stream,"HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
}

pub fn pair(listener: &TcpListener, confirmed: bool) {
    let (stream, body) = accept(listener, "pair");
    assert!(body["code"] == "a".repeat(43));
    let mut pair = json!({"token":"t".repeat(43)});
    if confirmed {
        pair["confirm"] = true.into();
    }
    respond(stream, 201, &pair.to_string());
    if confirmed {
        let (stream, body) = accept(listener, "confirm");
        assert!(body.is_null());
        respond(stream, 204, "");
    }
}
