@_spi(ExperimentalCustomExecutors) import _Concurrency

@_extern(wasm, module: "cove", name: "call")
private func send(
    _ method: UnsafePointer<UInt8>, _ methodLength: Int,
    _ args: UnsafePointer<UInt8>, _ argsLength: Int, _ id: Int, _ runID: Int
)

@_extern(wasm, module: "cove", name: "finish")
private func display(_ text: UnsafePointer<UInt8>, _ length: Int, _ ok: Int32, _ codeLength: Int, _ runID: Int)

@_extern(wasm, module: "cove", name: "respond")
private func respond(_ invocation: Int, _ text: UnsafePointer<UInt8>, _ length: Int, _ ok: Int32, _ codeLength: Int)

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

    enum Value: Sendable {
        case null, bool(Bool), number(Double), text(String)
        case array([Value]), object([String: Value])

        func json() -> String? {
            switch self {
            case .null: return "null"
            case .bool(let value): return value ? "true" : "false"
            case .number(let value): return value.isFinite ? String(value) : nil
            case .text(let value): return Cove.quote(value)
            case .array(let values):
                var elements: [String] = []
                for value in values {
                    guard let json = value.json() else { return nil }
                    elements.append(json)
                }
                return "[" + elements.joined(separator: ",") + "]"
            case .object(let values):
                var fields: [String] = []
                for (key, value) in values {
                    guard let json = value.json() else { return nil }
                    fields.append(Cove.quote(key) + ":" + json)
                }
                return "{" + fields.joined(separator: ",") + "}"
            }
        }
    }
    typealias SQLValue = Value

    fileprivate struct Request {
        let runID: Int
        let resumeOnDiscard: Bool
        let done: (Response) -> Void
    }

    fileprivate enum Listener {
        case context((String) -> Void)
        case action(@Sendable (String) async -> Response)
    }

    // The browser delivers callbacks on the same WebAssembly thread.
    nonisolated(unsafe) fileprivate static var pending: [Request?] = []
    nonisolated(unsafe) fileprivate static var listeners: [Int: Listener] = [:]
    nonisolated(unsafe) private static var nextListener = 1
    // Embedded Swift cannot instantiate TaskLocal. Each invocation drains the
    // cooperative executor before returning control to the browser.
    nonisolated(unsafe) private static var runID = 0

    fileprivate static func withRun(_ id: Int, _ operation: () -> Void) {
        let previous = runID
        runID = id
        defer { runID = previous }
        operation()
    }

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
        request(method, args, resumeOnDiscard: false, done: done)
    }

    private static func request(
        _ method: String, _ args: String, resumeOnDiscard: Bool, done: @escaping (Response) -> Void
    ) {
        let id = pending.firstIndex(where: { $0 == nil }) ?? pending.count
        if id == pending.count { pending.append(nil) }
        pending[id] = Request(runID: runID, resumeOnDiscard: resumeOnDiscard, done: done)
        var method = method, args = args
        method.withUTF8 { m in
            args.withUTF8 { a in
                send(m.baseAddress!, m.count, a.baseAddress!, a.count, id, runID)
            }
        }
    }

    static func finish(_ reply: Reply) {
        switch reply {
        case .success(let value): finishDetailed(.success(value))
        case .failure(let message): finishDetailed(.failure(SDKError(code: "", message: message)))
        }
    }

    static func finishDetailed(_ response: Response) {
        sendResponse(response, invocation: 0)
    }

    fileprivate static func sendResponse(_ response: Response, invocation: Int) {
        var text: String
        let ok: Int32
        let prefix: Int
        switch response {
        case .success(let value): (text, ok, prefix) = (value, 1, 0)
        case .failure(let error):
            (text, ok, prefix) = (error.code + error.message, 0, error.code.utf8.count)
        }
        text.withUTF8 { bytes in
            if invocation == 0 {
                display(bytes.baseAddress!, bytes.count, ok, prefix, runID)
            } else {
                respond(invocation, bytes.baseAddress!, bytes.count, ok, prefix)
            }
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
        let id = runID
        Task {
            let result = await operation()
            withRun(id) { finishDetailed(result) }
        }
    }

    static func call(_ method: String, _ args: String) async -> Response {
        await withUnsafeContinuation { continuation in
            request(method, args, resumeOnDiscard: true) { continuation.resume(returning: $0) }
        }
    }

    private static var invalidNumber: Response {
        .failure(SDKError(code: "invalid_arguments", message: "JSON requires finite numbers."))
    }

    static func callValues(_ method: String, _ args: [Value]) async -> Response {
        guard let json = Value.array(args).json() else { return invalidNumber }
        return await call(method, json)
    }

    static func queryValues(_ sql: String, _ params: [SQLValue], done: @escaping (Response) -> Void) {
        guard let args = Value.array([.text(sql), .array(params)]).json() else {
            done(invalidNumber)
            return
        }
        callDetailed("sql.query", args, done: done)
    }

    static func queryValues(_ sql: String, _ params: [SQLValue]) async -> Response {
        await callValues("sql.query", [.text(sql), .array(params)])
    }

    private static func listen(_ handler: Listener) -> Int {
        let id = nextListener
        nextListener += 1
        listeners[id] = handler
        return id
    }

    /// The handler receives [input, reviewed] as JSON and returns a JSON action result.
    static func registerAction(
        _ name: String, handler: @escaping @Sendable (String) async -> Response
    ) async -> Response {
        let id = listen(.action(handler))
        let result = await call("actions.register", "[\(quote(name)),\(id)]")
        if case .failure = result { listeners[id] = nil }
        return result
    }

    /// The first [context] notification can arrive before registration completes.
    static func onContextChange(_ handler: @escaping (String) -> Void) async -> Result<Int, SDKError> {
        let id = listen(.context(handler))
        let result = await call("ui.onContextChange", "[\(id)]")
        if case .failure = result { listeners[id] = nil }
        return result.map { _ in id }
    }

    static func offContextChange(_ id: Int) async -> Response {
        let result = await call("ui.offContextChange", "[\(id)]")
        if case .success = result { listeners[id] = nil }
        return result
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
public func invoke(_ ptr: UnsafeMutablePointer<UInt8>, _ count: Int, _ runID: Int) {
    Cove.withRun(runID) {
        run(takeText(ptr, count))
        drainTasks()
    }
}

@_cdecl("cove_event")
public func receiveEvent(_ ptr: UnsafeMutablePointer<UInt8>, _ count: Int, _ id: Int, _ invocation: Int) {
    let args = takeText(ptr, count)
    switch (Cove.listeners[id], invocation) {
    case (.context(let handler), 0):
        handler(args)
    case (_, 0): return
    case (.action(let handler), _):
        Task { Cove.sendResponse(await handler(args), invocation: invocation) }
    default:
        let error = Cove.SDKError(code: "callback_failed", message: "No active action handler.")
        Cove.sendResponse(.failure(error), invocation: invocation)
    }
    drainTasks()
}

@_cdecl("cove_done")
public func complete(_ ptr: UnsafeMutablePointer<UInt8>, _ count: Int, _ id: Int, _ status: Int32, _ codeLength: Int) {
    defer { ptr.deallocate() }
    guard let request = Cove.pending[id] else { return }
    Cove.pending[id] = nil
    if status == -1 && !request.resumeOnDiscard { return }
    let bytes = UnsafeBufferPointer(start: ptr, count: count)
    let text = String(decoding: bytes.dropFirst(codeLength), as: UTF8.self)
    Cove.withRun(request.runID) {
        switch status {
        case 1: request.done(.success(text))
        case -1:
            // Resume the suspended task exactly once under its original run ID.
            request.done(.failure(Cove.SDKError(code: "cancelled", message: "Run ended.")))
        default:
            let code = String(decoding: bytes.prefix(codeLength), as: UTF8.self)
            request.done(.failure(Cove.SDKError(code: code, message: text)))
        }
        drainTasks()
    }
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

// Generated by bindings/generate.mjs from js/src/contract.ts.
extension Cove {
    static func localOrient(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.orient", [options.map(Value.object) ?? .null])
    }

    static func localUnwarp(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.unwarp", [options.map(Value.object) ?? .null])
    }

    static func localLayout(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.layout", [options.map(Value.object) ?? .null])
    }

    static func localTable(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.table", [options.map(Value.object) ?? .null])
    }

    static func localCutout(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.cutout", [options.map(Value.object) ?? .null])
    }

    static func localDepth(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.depth", [options.map(Value.object) ?? .null])
    }

    static func localEmbed(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.embed", [options.map(Value.object) ?? .null])
    }

    static func localDenoise(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.denoise", [options.map(Value.object) ?? .null])
    }

    static func localSegments(_ options: [String: Value]? = nil) async -> Response {
        await callValues("local.segments", [options.map(Value.object) ?? .null])
    }

    static func localRerank(_ options: [String: Value]) async -> Response {
        await callValues("local.rerank", [.object(options)])
    }

    static func version() async -> Response {
        await callValues("version", [])
    }

    static func sdkVersion() async -> Response {
        await callValues("sdkVersion", [])
    }

    static func supports(_ method: String) async -> Response {
        await callValues("supports", [.text(method)])
    }

    static func browserTabsList() async -> Response {
        await callValues("browser.tabs.list", [])
    }

    static func browserTabsPrepare(_ options: [String: Value]) async -> Response {
        await callValues("browser.tabs.prepare", [.object(options)])
    }

    static func browserTabsCommit(_ options: [String: Value]) async -> Response {
        await callValues("browser.tabs.commit", [.object(options)])
    }

    static func browserOpenSource(_ source: [String: Value]) async -> Response {
        await callValues("browser.openSource", [.object(source)])
    }

    static func browserRequestSession(_ options: [String: Value]) async -> Response {
        await callValues("browser.requestSession", [.object(options)])
    }

    static func browserPick(_ id: String) async -> Response {
        await callValues("browser.pick", [.text(id)])
    }

    static func browserNextPage(_ id: String) async -> Response {
        await callValues("browser.nextPage", [.text(id)])
    }

    static func browserExtend(_ id: String) async -> Response {
        await callValues("browser.extend", [.text(id)])
    }

    static func browserHighlight(_ id: String, _ anchor: String?) async -> Response {
        await callValues("browser.highlight", [.text(id), anchor.map(Value.text) ?? .null])
    }

    static func browserAnnotate(_ id: String, _ marks: [Value]) async -> Response {
        await callValues("browser.annotate", [.text(id), .array(marks)])
    }

    static func browserLocate(_ id: String, _ anchor: String) async -> Response {
        await callValues("browser.locate", [.text(id), .text(anchor)])
    }

    static func browserClose(_ id: String) async -> Response {
        await callValues("browser.close", [.text(id)])
    }

    static func uiAcceptBrowserTable(_ id: String) async -> Response {
        await callValues("ui.acceptBrowserTable", [.text(id)])
    }

    static func uiAcceptBrowserSelection(_ id: String) async -> Response {
        await callValues("ui.acceptBrowserSelection", [.text(id)])
    }

    static func uiGetContext() async -> Response {
        await callValues("ui.getContext", [])
    }

    static func uiOpenChromeSetup() async -> Response {
        await callValues("ui.openChromeSetup", [])
    }

    static func uiRequestExpand() async -> Response {
        await callValues("ui.requestExpand", [])
    }

    static func uiOpenPanel() async -> Response {
        await callValues("ui.openPanel", [])
    }

    static func uiReviewContext() async -> Response {
        await callValues("ui.reviewContext", [])
    }

    static func uiOpenPanelWithDraft(_ text: String) async -> Response {
        await callValues("ui.openPanelWithDraft", [.text(text)])
    }

    static func uiSetInlineHeight(_ height: Double) async -> Response {
        await callValues("ui.setInlineHeight", [.number(height)])
    }

    static func uiConfirm(_ options: [String: Value]) async -> Response {
        await callValues("ui.confirm", [.object(options)])
    }

    static func uiToast(_ message: String) async -> Response {
        await callValues("ui.toast", [.text(message)])
    }

    static func healthReceive() async -> Response {
        await callValues("health.receive", [])
    }

    static func webReadPage(_ options: [String: Value]) async -> Response {
        await callValues("web.readPage", [.object(options)])
    }

    static func mediaUsage() async -> Response {
        await callValues("media.usage", [])
    }

    static func mediaPut(_ options: [String: Value]) async -> Response {
        await callValues("media.put", [.object(options)])
    }

    static func mediaGet(_ options: [String: Value]) async -> Response {
        await callValues("media.get", [.object(options)])
    }

    static func mediaRemove(_ options: [String: Value]) async -> Response {
        await callValues("media.remove", [.object(options)])
    }

    static func mediaSupportsExport(_ mimeType: String) async -> Response {
        await callValues("media.supportsExport", [.text(mimeType)])
    }

    static func mediaExport(_ options: [String: Value]) async -> Response {
        await callValues("media.export", [.object(options)])
    }

    static func audioOpen() async -> Response {
        await callValues("audio.open", [])
    }

    static func audioSave(_ options: [String: Value]) async -> Response {
        await callValues("audio.save", [.object(options)])
    }

    static func filesOpen() async -> Response {
        await callValues("files.open", [])
    }

    static func filesSave(_ options: [String: Value]) async -> Response {
        await callValues("files.save", [.object(options)])
    }

    static func cameraCapture(_ options: [String: Value]? = nil) async -> Response {
        await callValues("camera.capture", [options.map(Value.object) ?? .null])
    }

    static func imagesRecognize(_ options: [String: Value]) async -> Response {
        await callValues("images.recognize", [.object(options)])
    }

    static func imagesGenerate(_ options: [String: Value]) async -> Response {
        await callValues("images.generate", [.object(options)])
    }

    static func imagesGeneratePixel(_ options: [String: Value]) async -> Response {
        await callValues("images.generatePixel", [.object(options)])
    }

    static func imagesClearPixelModel() async -> Response {
        await callValues("images.clearPixelModel", [])
    }

    static func imagesExtractText(_ options: [String: Value]? = nil) async -> Response {
        await callValues("images.extractText", [options.map(Value.object) ?? .null])
    }

    static func imagesRemoveBackground() async -> Response {
        await callValues("images.removeBackground", [])
    }

    static func speechSpeak(_ options: [String: Value]) async -> Response {
        await callValues("speech.speak", [.object(options)])
    }

    static func speechRead(_ options: [String: Value]) async -> Response {
        await callValues("speech.read", [.object(options)])
    }

    static func speechSetAutoplay(_ options: [String: Value]) async -> Response {
        await callValues("speech.setAutoplay", [.object(options)])
    }

    static func speechRecord(_ options: [String: Value]? = nil) async -> Response {
        await callValues("speech.record", [options.map(Value.object) ?? .null])
    }

    static func speechStopRecording() async -> Response {
        await callValues("speech.stopRecording", [])
    }

    static func speechEndCall() async -> Response {
        await callValues("speech.endCall", [])
    }

    static func speechStop() async -> Response {
        await callValues("speech.stop", [])
    }

    static func speechTranscribe() async -> Response {
        await callValues("speech.transcribe", [])
    }

    static func sqlDataVersion() async -> Response {
        await callValues("sql.dataVersion", [])
    }

    static func sqlQuery(_ sql: String, _ params: [Value]? = nil) async -> Response {
        await callValues("sql.query", [.text(sql), params.map(Value.array) ?? .null])
    }

    static func sqlExecute(_ sql: String, _ params: [Value]? = nil) async -> Response {
        await callValues("sql.execute", [.text(sql), params.map(Value.array) ?? .null])
    }

    static func sqlTransaction(_ statements: [Value]) async -> Response {
        await callValues("sql.transaction", [.array(statements)])
    }

    static func sqlMigrate(_ steps: [Value]) async -> Response {
        await callValues("sql.migrate", [.array(steps)])
    }

    static func aiGenerate(_ prompt: String, _ options: [String: Value]? = nil) async -> Response {
        await callValues("ai.generate", [.text(prompt), options.map(Value.object) ?? .null])
    }

    static func aiGenerateLocal(_ prompt: String) async -> Response {
        await callValues("ai.generateLocal", [.text(prompt)])
    }

    static func aiCancel() async -> Response {
        await callValues("ai.cancel", [])
    }

    static func chatAddToDraft(_ text: String) async -> Response {
        await callValues("chat.addToDraft", [.text(text)])
    }

    static func chatUpdateReply(_ text: String, _ label: String? = nil, _ options: [String: Value]? = nil) async -> Response {
        await callValues("chat.updateReply", [.text(text), label.map(Value.text) ?? .null, options.map(Value.object) ?? .null])
    }

    static func actionsThumbnailLimits() async -> Response {
        await callValues("actions.thumbnailLimits", [])
    }
}
