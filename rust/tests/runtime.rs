mod common;
use common::*;
use cove_desktop::Cove;
use std::{io::Write, sync::mpsc, thread, time::Duration};

fn many_frames() {
    let (listener, code) = host();
    let server = thread::spawn(move || {
        pair(&listener, true);
        let (mut stream, _) = accept(&listener, "generate");
        stream.set_nodelay(true).unwrap();
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\n\r\n")
            .unwrap();
        for _ in 0..200 {
            stream
                .write_all(b"{\"type\":\"delta\",\"text\":\"a\"}\n")
                .unwrap();
            thread::sleep(Duration::from_millis(1));
        }
        stream.write_all(b"{\"type\":\"done\"}\n").unwrap();
        drop(stream);
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    let mut updates = 0;
    let result = client.generate_stream("example", "model", |_| updates += 1);
    assert_eq!(result.unwrap().len(), 200);
    assert_eq!(updates, 200);
    client.disconnect().unwrap();
    server.join().unwrap();
}

#[test]
fn blocking_calls_do_not_enter_a_nested_executor_or_exhaust_a_tokio_task() {
    // Use an external watchdog because a stalled current-thread runtime
    // cannot run a timeout future on that same runtime.
    let (done, wait) = mpsc::channel();
    let caller = thread::spawn(move || {
        futures_executor::block_on(async { many_frames() });
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async { many_frames() });
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap()
            .block_on(async { tokio::spawn(async { many_frames() }).await.unwrap() });
        done.send(()).unwrap();
    });
    wait.recv_timeout(Duration::from_secs(12)).unwrap();
    caller.join().unwrap();
}

#[cfg(unix)]
#[test]
fn initialization_can_be_retried_after_file_descriptors_are_available() {
    // Limit only a clean child process. The parent's open files and other tests
    // are unaffected, and the runtime singleton starts uninitialized.
    const FLAG: &str = "COVE_TEST_LIMITED_FD";
    if std::env::var_os(FLAG).is_none() {
        let status = std::process::Command::new("/bin/sh")
            .args(["-c", "ulimit -n 64 && exec \"$1\" --exact initialization_can_be_retried_after_file_descriptors_are_available", "child"])
            .arg(std::env::current_exe().unwrap()).env(FLAG,"1").status().unwrap();
        assert!(status.success());
        return;
    }
    let (listener, code) = host();
    let files = (0..128)
        .map_while(|_| std::fs::File::open("/dev/null").ok())
        .collect::<Vec<_>>();
    assert!(files.len() < 128);
    assert!(matches!(
        Cove::connect(&code),
        Err(cove_desktop::CoveError::Unavailable)
    ));
    drop(files);
    let server = thread::spawn(move || {
        pair(&listener, false);
        respond(accept(&listener, "connection").0, 204, "");
    });
    let client = Cove::connect(&code).unwrap();
    client.disconnect().unwrap();
    server.join().unwrap();
}
