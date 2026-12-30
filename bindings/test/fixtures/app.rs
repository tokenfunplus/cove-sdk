mod cove;
use std::cell::Cell;

thread_local! {
    static LISTENER: Cell<i32> = const { Cell::new(0) };
    static EVENTS: Cell<usize> = const { Cell::new(0) };
    static RELEASED: Cell<usize> = const { Cell::new(0) };
}

struct Capture;
impl Drop for Capture {
    fn drop(&mut self) {
        RELEASED.set(RELEASED.get() + 1);
    }
}

fn subscribe() {
    cove::register_action(
        "echo",
        |_, reply| {
            cove::sdk_version(move |_| {
                cove::sql_data_version(move |result| {
                    reply(result.map(|version| format!(r#"{{"text":{version}}}"#)))
                })
            })
        },
        |registered| {
            if let Err(error) = registered {
                return cove::finish_detailed(Err(error));
            }
            cove::on_context_change(
                |_| EVENTS.with(|events| events.set(events.get() + 1)),
                |result| {
                    cove::finish_detailed(result.map(|id| {
                        LISTENER.set(id);
                        "true".into()
                    }))
                },
            );
        },
    );
}

fn run(text: String) {
    match text.as_str() {
        "abandon-listeners" => {
            let context = Capture;
            let action = Capture;
            cove::on_context_change(
                move |_| {
                    let _ = &context;
                },
                |_| unreachable!(),
            );
            cove::register_action(
                "abandoned",
                move |_, _| {
                    let _ = &action;
                },
                |_| unreachable!(),
            );
            cove::finish(Ok("true".into()));
        }
        "released" => cove::finish(Ok(RELEASED.get().to_string())),
        "race-listener" => {
            cove::sdk_version(cove::finish_detailed);
            cove::on_context_change(
                |_| EVENTS.set(EVENTS.get() + 1),
                |result| LISTENER.set(result.unwrap()),
            );
        }
        "subscribe" => subscribe(),
        "events" => cove::finish(Ok(EVENTS.get().to_string())),
        "unsubscribe" => cove::off_context_change(LISTENER.get(), |result| {
            cove::finish_detailed(result.map(|_| "true".into()))
        }),
        "model" => cove::generate(&text, cove::finish),
        _ => cove::query("SELECT ? AS message", &[&text], cove::finish),
    }
}
