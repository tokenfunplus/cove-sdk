mod cove;
use std::cell::Cell;

thread_local! {
    static LISTENER: Cell<i32> = const { Cell::new(0) };
    static EVENTS: Cell<usize> = const { Cell::new(0) };
}

fn subscribe() {
    cove::register_action(
        "echo",
        |_, reply| reply(Ok(r#"{"text":"action-ok"}"#.into())),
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
        "subscribe" => subscribe(),
        "events" => cove::finish(Ok(EVENTS.get().to_string())),
        "unsubscribe" => cove::off_context_change(LISTENER.get(), |result| {
            cove::finish_detailed(result.map(|_| "true".into()))
        }),
        "model" => cove::generate(&text, cove::finish),
        _ => cove::query("SELECT ? AS message", &[&text], cove::finish),
    }
}
