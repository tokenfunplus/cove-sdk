import CoveHTTP
import Foundation
import os

/// One transfer on a blocking queue. The producer cannot read another chunk
/// until the async consumer has finished the current one, including updates.
final class GenerationStream: Sendable {
    enum Part: Sendable {
        case headers(status: Int, type: String?, length: Int64)
        case bytes(Data)
    }

    private let channel = AsyncThrowingStream<Part, Error>.makeStream(bufferingPolicy: .bufferingOldest(1))
    private let consumed = DispatchSemaphore(value: 0)
    private let stopped = OSAllocatedUnfairLock(initialState: false)
    private let producer = DispatchGroup()

    init(_ produce: @escaping @Sendable (GenerationStream) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async(group: producer) { produce(self) }
    }

    static func open(_ request: URLRequest) -> GenerationStream {
        GenerationStream { stream in
            guard let port = request.url?.port.flatMap(UInt16.init(exactly:)),
                  let auth = request.value(forHTTPHeaderField: "Authorization"),
                  let body = request.httpBody, !body.isEmpty else {
                stream.finish(.unavailable)
                return
            }
            let complete = CoveHTTPGenerate(
                port, "Authorization: " + auth, [UInt8](body), body.count,
                { status, type, length in
                    stream.publish(.headers(status: Int(status), type: type.map(String.init(cString:)), length: length))
                },
                { bytes, count in stream.publish(.bytes(Data(bytes: bytes, count: count))) },
                { stream.stopped.withLock { $0 } }
            )
            stream.finish(complete ? nil : .incomplete)
        }
    }

    func publish(_ part: Part) -> Bool {
        guard case .enqueued = channel.continuation.yield(part) else { return false }
        consumed.wait()
        return !stopped.withLock { $0 }
    }

    func finish(_ failure: CoveError? = nil) {
        channel.continuation.finish(throwing: failure)
    }

    private func cancel() {
        stopped.withLock { $0 = true }
        consumed.signal()
        channel.continuation.finish()
    }

    func read(onUpdate: @Sendable (String) async -> Void) async throws -> String {
        do {
            return try await readResponse(onUpdate: onUpdate)
        } catch {
            cancel()
            // The grant has one operation slot. Wait for libcurl to close the
            // socket before the caller can immediately start another request.
            await withCheckedContinuation { continuation in
                producer.notify(queue: .global(qos: .userInitiated)) { continuation.resume() }
            }
            throw error
        }
    }

    private func readResponse(onUpdate: @Sendable (String) async -> Void) async throws -> String {
        try await withTaskCancellationHandler {
            let limit = 8 << 20
            var length: Int64?
            var count = 0
            var record = Data()
            var answer = Answer()
            var done = false

            func consume() async throws {
                try Task.checkCancellation()
                guard let line = String(data: record, encoding: .utf8) else { throw CoveError.incomplete }
                done = try answer.consume(line)
                record.removeAll(keepingCapacity: true)
                if !done {
                    await onUpdate(answer.text)
                    try Task.checkCancellation()
                }
            }

            for try await part in channel.stream {
                try Task.checkCancellation()
                switch part {
                case let .headers(status, type, expected):
                    try DesktopTransport.check(status, route: "generate")
                    let mime = type?.split(separator: ";", maxSplits: 1).first?.trimmingCharacters(in: .whitespaces)
                    guard mime?.lowercased() == "application/x-ndjson", expected <= limit else {
                        throw CoveError.incomplete
                    }
                    length = expected
                case .bytes(let bytes):
                    count += bytes.count
                    guard length != nil, count <= limit else { throw CoveError.incomplete }
                    var start = bytes.startIndex
                    while start < bytes.endIndex {
                        let end = bytes[start...].firstIndex(of: 0x0A) ?? bytes.endIndex
                        guard !done, record.count + end - start <= 1 << 20 else { throw CoveError.incomplete }
                        record.append(bytes[start..<end])
                        if end == bytes.endIndex { break }
                        try await consume()
                        start = end + 1
                    }
                }
                consumed.signal()
            }
            try Task.checkCancellation()
            guard let length, length < 0 || length == count else { throw CoveError.incomplete }
            if !record.isEmpty { try await consume() }
            guard done else { throw CoveError.incomplete }
            return answer.text
        } onCancel: {
            self.cancel()
        }
    }
}
