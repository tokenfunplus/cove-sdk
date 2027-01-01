import Foundation

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

final class DesktopTransport: Sendable {
    private let session: URLSession
    private let base: URL
    private let generate: @Sendable (URLRequest) -> GenerationStream

    init(port: UInt16, config: URLSessionConfiguration = .ephemeral,
         generate: @escaping @Sendable (URLRequest) -> GenerationStream = GenerationStream.open) {
        base = URL(string: "http://127.0.0.1:\(port)/api/desktop/v1/")!
        self.generate = generate
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForResource = 600
        session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    static func validSecret(_ value: String) -> Bool {
        value.utf8.count == 43 && value.utf8.allSatisfy {
            switch $0 {
            case 65...90, 97...122, 48...57, 45, 95: true
            default: false
            }
        }
    }

    static func parse(_ raw: String) throws -> (UInt16, String) {
        let parts = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == "cove1",
              let port = UInt16(parts[1]), port > 0, String(port) == parts[1],
              validSecret(String(parts[2])) else { throw CoveError.invalidCode }
        return (port, String(parts[2]))
    }

    func request(_ route: String, token: String? = nil) -> URLRequest {
        var request = URLRequest(url: base.appendingPathComponent(route))
        request.setValue("1", forHTTPHeaderField: "X-Cove-Desktop")
        // Compare response bytes directly with the host's declared length.
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        return request
    }

    func post(_ route: String, body: [String: String], token: String? = nil) throws -> URLRequest {
        var req = request(route, token: token)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder()
        // Slash escaping can take an otherwise valid Base64 payload over the request limit.
        encoder.outputFormatting = .withoutEscapingSlashes
        req.httpBody = try encoder.encode(body)
        return req
    }

    static func check(_ status: Int, route: String?) throws {
        let expected = switch route {
        case "pair": 201
        case "confirm", "connection": 204
        default: 200
        }
        if status == expected { return }
        if route == "confirm", status != 401 {
            throw CoveError.unavailable
        }
        switch status {
        case 400, 413:
            switch route {
            case "pair": throw CoveError.invalidCode
            case "image": throw CoveError.invalidImagePrompt
            case "generate": throw CoveError.invalidPrompt
            default: throw CoveError.invalidFile
            }
        case 401: throw route == "pair" ? CoveError.invalidCode : CoveError.disconnected
        case 403: throw CoveError.permissionDenied
        case 502: throw CoveError.processingFailed
        case 409: throw CoveError.busy
        case 422: throw CoveError.modelUnavailable
        default: throw CoveError.unavailable
        }
    }

    func revoke(_ token: String, timeout: TimeInterval = 15) async throws {
        var request = request("connection", token: token)
        request.httpMethod = "DELETE"
        request.timeoutInterval = timeout
        do {
            _ = try await send(request)
        } catch CoveError.disconnected {
            // The service no longer has this grant.
        }
    }

    func send(_ request: URLRequest) async throws -> Data {
        do {
            let (bytes, response) = try await session.bytes(for: request)
            let task = bytes.task
            defer { task.cancel() }
            try Task.checkCancellation()
            let route = request.url?.lastPathComponent
            if route == "tools", (response as? HTTPURLResponse)?.statusCode == 404 {
                // First-generation text-only desktop hosts have no optional tool inventory.
                return Data(#"{"capabilities":[],"models":[]}"#.utf8)
            }
            guard let http = response as? HTTPURLResponse else { throw CoveError.unavailable }
            try Self.check(http.statusCode, route: route)
            if route == "connection" || route == "confirm" { return Data() }
            let limit = route == "pair" ? 1024 : (route == "speech" ? 17 : 4) << 20
            guard response.expectedContentLength <= limit else { throw CoveError.unavailable }
            return try await withTaskCancellationHandler {
                var data = Data()
                for try await byte in bytes {
                    guard data.count < limit else { throw CoveError.unavailable }
                    data.append(byte)
                }
                guard response.expectedContentLength < 0 || response.expectedContentLength == data.count else {
                    throw CoveError.unavailable
                }
                // Let connect revoke a token if cancellation raced the final bytes.
                if route != "pair" { try Task.checkCancellation() }
                return data
            } onCancel: {
                task.cancel()
            }
        } catch {
            try Task.checkCancellation()
            throw error as? CoveError ?? .unavailable
        }
    }

    func stream(_ request: URLRequest, onUpdate: @Sendable (String) async -> Void) async throws -> String {
        try Task.checkCancellation()
        return try await generate(request).read(onUpdate: onUpdate)
    }
}

struct Answer {
    private enum Event: Decodable {
        case delta(String, reset: Bool)
        case done
        case error(String)

        private enum Keys: CodingKey { case type, text, reset, code }

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: Keys.self)
            switch try fields.decode(String.self, forKey: .type) {
            case "delta":
                let text = try fields.decode(String.self, forKey: .text)
                let reset = fields.contains(.reset) ? try fields.decode(Bool.self, forKey: .reset) : false
                self = .delta(text, reset: reset)
            case "done": self = .done
            case "error": self = .error(try fields.decode(String.self, forKey: .code))
            default: throw CoveError.incomplete
            }
        }
    }

    private(set) var text = ""

    mutating func consume(_ line: String) throws -> Bool {
        guard let event = try? JSONDecoder().decode(Event.self, from: Data(line.utf8)) else {
            throw CoveError.incomplete
        }
        switch event {
        case .delta(let delta, let reset):
            if reset { text = "" }
            guard text.utf8.count + delta.utf8.count <= 128 << 10 else { throw CoveError.incomplete }
            text += delta
            return false
        case .error("disconnected"):
            throw CoveError.disconnected
        case .done where !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty:
            return true
        default:
            throw CoveError.incomplete
        }
    }
}
