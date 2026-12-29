import _Concurrency

nonisolated(unsafe) private var events = 0
nonisolated(unsafe) private var listener = 0
nonisolated(unsafe) private var staleResult = "pending"

func run(_ text: String) {
    Cove.task {
        if text == "start-child" {
            Task {
                switch await Cove.call("sql.dataVersion", "[]") {
                case .failure(let error): staleResult = error.code
                case .success: staleResult = "incorrectly-delivered"
                }
                // This old task must not settle the next run.
                Cove.finish(.success(Cove.quote("stale")))
            }
            // Yield to the bridge so the delayed child request starts first.
            _ = await Cove.call("sdkVersion", "[]")
            return .success("true")
        }
        if text == "await-version" { return await Cove.call("sql.dataVersion", "[]") }
        if text == "child-status" { return .success(Cove.quote(staleResult)) }
        if text == "subscribe" {
            let registered = await Cove.registerAction("echo") { _ in .success(#"{"text":"action-ok"}"#) }
            if case .failure = registered { return registered }
            let result = await Cove.onContextChange { _ in events += 1 }
            return result.map { id in
                listener = id
                return "true"
            }
        }
        if text == "events" { return .success(String(events)) }
        if text == "unsubscribe" { return await Cove.offContextChange(listener).map { _ in "true" } }
        if text == "model" { return await Cove.generate(text) }
        return await Cove.query("SELECT ? AS message", [text])
    }
}
