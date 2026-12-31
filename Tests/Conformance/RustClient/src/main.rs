use cove_desktop::{Cove, CoveError};
use std::{env, io};

fn run(client: &Cove, operation: &str, updates: &mut usize) -> Result<(), CoveError> {
    match operation {
        "inventory" => {
            assert_eq!(client.models()?.len(), 1);
            assert!(client.tools()?.capabilities.is_empty());
        }
        "tools" => {
            assert_eq!(client.tools()?.capabilities.len(), 4);
            assert!(client.recognize_text(&[1], "test.png", "read")? == "ok");
            assert!(client.transcribe(&[1], "test.wav", "listen", "")? == "ok");
            assert!(!client.generate_image("example", "draw")?.is_empty());
            let hits = client.search_document(&[1], "test.txt", "example", "find")?;
            assert!(hits.first().is_some_and(|item| item.text == "ok"));
        }
        "upload" => {
            client.transcribe(&vec![0; 2 << 20], "test.wav", "listen", "")?;
        }
        "retry" => {
            assert!(matches!(client.disconnect(), Err(error) if error.code() == "unavailable"));
            assert!(matches!(client.models(), Err(error) if error.code() == "disconnected"));
        }
        "stream" | "disconnect" => {
            let answer = client.generate_stream("example", "text", |_| {
                *updates += 1;
                if operation == "disconnect" {
                    assert!(client.disconnect().is_ok());
                }
            })?;
            assert!(answer == "ok");
        }
        _ => panic!("Unknown conformance operation"),
    }
    Ok(())
}

fn main() {
    let operation = env::args().nth(1).expect("Missing conformance operation");
    let mut code = String::new();
    io::stdin()
        .read_line(&mut code)
        .expect("Could not read test input");
    let mut updates = 0;
    let result = Cove::connect(code.trim()).and_then(|client| {
        let outcome = run(&client, &operation, &mut updates);
        client.disconnect()?;
        client.disconnect()?;
        assert!(matches!(client.models(), Err(error) if error.code() == "disconnected"));
        outcome
    });
    let status = result.map_or_else(|error| error.code(), |()| "ok");
    println!("{status} {updates}");
}
