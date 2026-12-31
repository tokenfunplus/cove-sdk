import Foundation

/// Owns the grant and all outstanding work, including reads and suspended stream callbacks.
actor DesktopConnection {
    private enum State {
        case active(String)
        case revoking(String)
        case closed
    }

    private let transport: DesktopTransport
    private var state: State
    private var closing: Task<Void, Error>?
    private var requests: [UUID: () -> Void] = [:]

    init(transport: DesktopTransport, token: String) {
        self.transport = transport
        self.state = .active(token)
    }

    func send(_ route: String, body: [String: String]? = nil) async throws -> Data {
        try await perform { transport, token in
            if let body {
                var request = try transport.post(route, body: body, token: token)
                request.timeoutInterval = 600
                try Task.checkCancellation()
                return try await transport.send(request)
            }
            return try await transport.send(transport.request(route, token: token))
        }
    }

    func perform<T: Sendable>(
        _ operation: @Sendable (DesktopTransport, String) async throws -> T
    ) async throws -> T {
        guard case .active(let token) = state else { throw CoveError.disconnected }
        try Task.checkCancellation()
        // The operation can borrow a nonescaping update callback. Always join its
        // task before returning, including when the connection closes mid-stream.
        return try await withoutActuallyEscaping(operation) { operation in
            let id = UUID()
            let task = Task { [transport] in
                try Task.checkCancellation()
                return try await operation(transport, token)
            }
            requests[id] = { task.cancel() }
            let result = await withTaskCancellationHandler {
                await task.result
            } onCancel: { task.cancel() }
            guard requests.removeValue(forKey: id) != nil else { throw CoveError.disconnected }
            if case .failure(let error) = result, error as? CoveError == .disconnected {
                self.state = .closed
                stopRequests()
            }
            try Task.checkCancellation()
            return try result.get()
        }
    }

    private func stopRequests() {
        for cancel in requests.values { cancel() }
        requests.removeAll()
    }

    func disconnect() async throws {
        if let closing { return try await closing.value }
        let token: String
        switch state {
        case .active(let bearer), .revoking(let bearer): token = bearer
        case .closed: return
        }
        state = .revoking(token)
        stopRequests()
        let close = Task {
            defer { closing = nil }
            try await transport.revoke(token)
            self.state = .closed
        }
        closing = close
        try await close.value
    }
}
