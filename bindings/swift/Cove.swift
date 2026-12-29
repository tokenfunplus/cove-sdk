@_spi(ExperimentalCustomExecutors) import _Concurrency

@_extern(wasm, module: "cove", name: "call")
private func send(
    _ method: UnsafePointer<UInt8>, _ methodLength: Int,
    _ args: UnsafePointer<UInt8>, _ argsLength: Int, _ id: Int
)

@_extern(wasm, module: "cove", name: "finish")
private func display(_ text: UnsafePointer<UInt8>, _ length: Int, _ ok: Int32, _ codeLength: Int)

enum Cove {
    enum Reply {
        case success(String)
        case failure(String)
    }

    struct SDKError: Error {
        let code: String
        let message: String
    }

    typealias Response = Result<String, SDKError>

    // The browser delivers callbacks on the same WebAssembly thread.
    nonisolated(unsafe) fileprivate static var pending: [((Response) -> Void)?] = []

    /// Send a JSON argument array. Success returns JSON, failure returns plain text.
    static func call(_ method: String, _ args: String, done: @escaping (Reply) -> Void) {
        callDetailed(method, args) { reply in
            switch reply {
            case .success(let value): done(.success(value))
            case .failure(let error): done(.failure(error.message))
            }
        }
    }

    static func callDetailed(_ method: String, _ args: String, done: @escaping (Response) -> Void) {
        let id = pending.firstIndex(where: { $0 == nil }) ?? pending.count
        if id == pending.count { pending.append(nil) }
        pending[id] = done
        var method = method, args = args
        method.withUTF8 { m in
            args.withUTF8 { a in
                send(m.baseAddress!, m.count, a.baseAddress!, a.count, id)
            }
        }
    }

    static func finish(_ reply: Reply) {
        var text: String
        let ok: Int32
        switch reply {
        case .success(let value): (text, ok) = (value, 1)
        case .failure(let error): (text, ok) = (error, 0)
        }
        text.withUTF8 { display($0.baseAddress!, $0.count, ok, 0) }
    }

    static func finishDetailed(_ response: Response) {
        switch response {
        case .success(let value): finish(.success(value))
        case .failure(let error):
            var text = error.code + error.message
            text.withUTF8 { display($0.baseAddress!, $0.count, 0, error.code.utf8.count) }
        }
    }

    static func query(_ sql: String, _ params: [String], done: @escaping (Reply) -> Void) {
        let values = params.map(quote).joined(separator: ",")
        call("sql.query", "[\(quote(sql)),[\(values)]]", done: done)
    }

    static func generate(_ prompt: String, done: @escaping (Reply) -> Void) {
        call("ai.generate", "[\(quote(prompt))]", done: done)
    }

    /// Start an async run and finish it with the returned response.
    static func task(_ operation: @escaping @Sendable () async -> Response) {
        Task { finishDetailed(await operation()) }
    }

    static func call(_ method: String, _ args: String) async -> Response {
        await withUnsafeContinuation { continuation in
            callDetailed(method, args) { continuation.resume(returning: $0) }
        }
    }

    static func query(_ sql: String, _ params: [String]) async -> Response {
        let values = params.map(quote).joined(separator: ",")
        return await call("sql.query", "[\(quote(sql)),[\(values)]]")
    }

    static func generate(_ prompt: String, role: String? = nil) async -> Response {
        let options = role.map { ",{\"role\":\(quote($0))}" } ?? ""
        return await call("ai.generate", "[\(quote(prompt))\(options)]")
    }

    static func openFile() async -> Response {
        await call("files.open", "[]")
    }

    static func saveFile(name: String, text: String) async -> Response {
        await call("files.save", "[{\"name\":\(quote(name)),\"text\":\(quote(text))}]")
    }

    static func generateImage(_ prompt: String) async -> Response {
        await call("images.generate", "[{\"prompt\":\(quote(prompt))}]")
    }

    static func speak(_ text: String, language: String, rate: Double = 1) async -> Response {
        let args = "[{\"text\":\(quote(text)),\"language\":\(quote(language)),\"rate\":\(rate)}]"
        return await call("speech.speak", args)
    }

    static func quote(_ text: String) -> String {
        let hex = Array("0123456789abcdef".utf8)
        var bytes: [UInt8] = [34]
        for byte in text.utf8 {
            switch byte {
            case 34, 92: bytes.append(contentsOf: [92, byte])
            case 0...31: bytes.append(contentsOf: [92, 117, 48, 48, hex[Int(byte / 16)], hex[Int(byte % 16)]])
            default: bytes.append(byte)
            }
        }
        bytes.append(34)
        return String(decoding: bytes, as: UTF8.self)
    }
}

// The adapter transfers one UTF-8 allocation to each entry point.
@_cdecl("cove_alloc")
public func allocate(_ length: Int) -> UnsafeMutablePointer<UInt8> {
    .allocate(capacity: length)
}

private func takeText(_ ptr: UnsafeMutablePointer<UInt8>, _ count: Int) -> String {
    defer { ptr.deallocate() }
    return String(decoding: UnsafeBufferPointer(start: ptr, count: count), as: UTF8.self)
}

@_cdecl("cove_run")
public func invoke(_ ptr: UnsafeMutablePointer<UInt8>, _ count: Int) {
    run(takeText(ptr, count))
    drainTasks()
}

@_cdecl("cove_done")
public func complete(_ ptr: UnsafeMutablePointer<UInt8>, _ count: Int, _ id: Int, _ status: Int32, _ codeLength: Int) {
    defer { ptr.deallocate() }
    let done = Cove.pending[id]
    Cove.pending[id] = nil
    if status == -1 { return } // Discarded reply from a completed run.
    let bytes = UnsafeBufferPointer(start: ptr, count: count)
    let text = String(decoding: bytes.dropFirst(codeLength), as: UTF8.self)
    if status == 1 {
        done?(.success(text))
    } else {
        let code = String(decoding: bytes.prefix(codeLength), as: UTF8.self)
        done?(.failure(Cove.SDKError(code: code, message: text)))
    }
    drainTasks()
}

// Embedded Swift has no background worker. Run ready tasks until the queue
// empties, then return to the browser so it can deliver the next SDK reply.
private func drainTasks() {
    do {
        try PlatformExecutorFactory.mainExecutor.run()
    } catch {
        Cove.finish(.failure("Could not resume the Swift app."))
    }
}
