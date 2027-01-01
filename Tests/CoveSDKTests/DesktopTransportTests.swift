import AppKit
import Foundation
import os
import XCTest
@testable import CoveSDK
@testable import LocalDraft

private struct Reply: Sendable {
    var status: Int? = 200
    var length: Int?
    var chunks: [Data] = []
    var finish = true
    var failure: URLError.Code?
    var inspect: (@Sendable (URLRequest) -> Void)?
}

// Inject a bounded stream for parser tests. The other routes use URLProtocol.
private final class DesktopStub: URLProtocol, @unchecked Sendable {
    private static let replies = OSAllocatedUnfairLock(initialState: [Int: [Reply]]())

    static func transport(port: UInt16, _ responses: Reply...) -> DesktopTransport {
        replies.withLock { $0[Int(port)] = responses.reversed() }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DesktopStub.self]
        return DesktopTransport(port: port, config: config) { request in
            GenerationStream { stream in
                guard let reply = next(request) else { return stream.finish(.unavailable) }
                guard let status = reply.status else { return }
                guard stream.publish(.headers(status: status, type: "application/x-ndjson",
                                              length: Int64(reply.length ?? -1))) else { return }
                for chunk in reply.chunks {
                    guard stream.publish(.bytes(chunk)) else { return }
                }
                if reply.finish { stream.finish(reply.failure == nil ? nil : .incomplete) }
            }
        }
    }

    private static func next(_ request: URLRequest) -> Reply? {
        guard let reply = replies.withLock({ $0[request.url!.port!]?.popLast() }) else {
            XCTFail("Unexpected desktop request")
            return nil
        }
        reply.inspect?(request)
        return reply
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        guard let reply = Self.next(request) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        if let failure = reply.failure {
            client?.urlProtocol(self, didFailWithError: URLError(failure))
            return
        }
        guard let status = reply.status else { return }
        var headers = ["Content-Type": "application/json"]
        if let length = reply.length { headers["Content-Length"] = String(length) }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        for chunk in reply.chunks { client?.urlProtocol(self, didLoad: chunk) }
        if reply.finish { client?.urlProtocolDidFinishLoading(self) }
    }

    override func stopLoading() {}
}

@MainActor
final class DesktopTransportTests: XCTestCase {
    func testResponseLimitsWithAndWithoutLength() async throws {
        let block = Data(repeating: 32, count: 1024)
        let transport = DesktopStub.transport(
            port: 45101,
            Reply(status: 201, chunks: [block]),
            Reply(status: 201, chunks: [block, Data([32])]),
            Reply(length: (4 << 20) + 1),
            Reply(chunks: [Data(repeating: 32, count: 4 << 20), Data([32])]),
            Reply(status: 401, length: 8 << 20)
        )
        let data = try await transport.send(transport.request("pair"))
        XCTAssertEqual(data, block)
        for (route, expected) in [("pair", CoveError.unavailable), ("models", .unavailable),
                                  ("image", .unavailable), ("models", .disconnected)] {
            do {
                _ = try await transport.send(transport.request(route))
                XCTFail("Unexpected success for \(route)")
            } catch {
                XCTAssertEqual(error as? CoveError, expected)
            }
        }
    }

    func testStreamLimitsIncludeWhitespaceAndResetEvents() async throws {
        let delta = Data("{\"type\":\"delta\",\"text\":\"a\",\"reset\":true}\n".utf8)
        let done = Data(#"{"type":"done"}"#.utf8)
        let record = Data(repeating: 32, count: (1 << 20) - delta.count) + delta
        let transport = DesktopStub.transport(
            port: 45102,
            Reply(chunks: [delta, Data(repeating: 32, count: 1 << 20), done]),
            Reply(chunks: Array(repeating: record, count: 8) + [done]),
            Reply(length: (8 << 20) + 1, chunks: [delta, done])
        )
        for _ in 0..<3 {
            do {
                _ = try await transport.stream(transport.request("generate")) { _ in }
                XCTFail("Accepted an oversized stream")
            } catch {
                XCTAssertEqual(error as? CoveError, .incomplete)
            }
        }
    }

    func testSplitUTF8AndFinalLineWithoutNewline() async throws {
        let text = "{\"type\":\"delta\",\"text\":\"\u{1F603}\"}\r\n{\"type\":\"done\"}"
        let transport = DesktopStub.transport(port: 45103, Reply(chunks: text.utf8.map { Data([$0]) }))
        let result = try await transport.stream(transport.request("generate")) { _ in }
        XCTAssertEqual(result, "\u{1F603}")
    }

    func testDoneNeedsTheEntireDeclaredStream() async throws {
        for suffix in ["", "\n"] {
            let body = Data("{\"type\":\"delta\",\"text\":\"ok\"}\n{\"type\":\"done\"}\(suffix)".utf8)
            let transport = DesktopStub.transport(
                port: 45109,
                Reply(length: body.count + 10, chunks: [body]),
                Reply(length: body.count, chunks: [body])
            )
            do {
                _ = try await transport.stream(transport.request("generate")) { _ in }
                XCTFail("Accepted a truncated response")
            } catch {
                XCTAssertEqual(error as? CoveError, .incomplete)
            }
            let answer = try await transport.stream(transport.request("generate")) { _ in }
            XCTAssertEqual(answer, "ok")
        }
    }

    func testDoneDoesNotHideAFramingFailure() async {
        let body = Data("{\"type\":\"delta\",\"text\":\"ok\"}\n{\"type\":\"done\"}\n".utf8)
        let transport = DesktopStub.transport(port: 45110, Reply(chunks: [body], failure: .networkConnectionLost))
        do {
            _ = try await transport.stream(transport.request("generate")) { _ in }
            XCTFail("Returned success before the HTTP transfer completed")
        } catch {
            XCTAssertEqual(error as? CoveError, .incomplete)
        }
    }

    func testOversizedLineRejectedBeforeNewlineOrEOF() async {
        let record = Data(repeating: 32, count: (1 << 20) + 1)
        let transport = DesktopStub.transport(port: 45107, Reply(chunks: [record], finish: false))
        let read = Task { try await transport.stream(transport.request("generate")) { _ in } }
        let deadline = Task {
            try await Task.sleep(for: .seconds(3))
            read.cancel()
        }
        defer { deadline.cancel() }
        do {
            _ = try await read.value
            XCTFail("Accepted an oversized record")
        } catch {
            XCTAssertEqual(error as? CoveError, .incomplete)
        }
    }
}

@MainActor
final class DraftModelTests: XCTestCase {
    func testTransientDisconnectCanBeRetried() async {
        let transport = DesktopStub.transport(port: 45104, Reply(status: 503), Reply(status: 204))
        let model = DraftModel()
        let client = Cove(transport: transport, token: "test")
        model.client = client
        model.disconnect()
        for await busy in model.$busy.values where !busy { break }
        XCTAssertTrue(model.client === client)
        XCTAssertTrue(model.disconnectPending)
        XCTAssertFalse(model.message.isEmpty)
        model.disconnect()
        for await busy in model.$busy.values where !busy { break }
        XCTAssertNil(model.client)
        XCTAssertFalse(model.disconnectPending)
    }

    func testQuitWaitsForPairingAndDisconnects() async {
        let disconnected = OSAllocatedUnfairLock(initialState: false)
        let transport = DesktopStub.transport(port: 45105, Reply(status: 204, inspect: { request in
            XCTAssertEqual(request.httpMethod, "DELETE")
            XCTAssertEqual(request.url?.lastPathComponent, "connection")
            disconnected.withLock { $0 = true }
        }))
        let model = DraftModel()
        model.perform {
            await Task.yield()
            model.client = Cove(transport: transport, token: "test")
        }
        await withCheckedContinuation { continuation in
            model.shutDown { continuation.resume() }
        }
        XCTAssertTrue(disconnected.withLock { $0 })
    }

    func testQuitCanReplyInsideAppKitTerminationLoop() {
        let disconnected = OSAllocatedUnfairLock(initialState: false)
        let transport = DesktopStub.transport(port: 45108, Reply(status: 204, inspect: { request in
            XCTAssertEqual(request.httpMethod, "DELETE")
            disconnected.withLock { $0 = true }
        }))
        let model = DraftModel()
        model.client = Cove(transport: transport, token: "test")
        var replied = false
        model.shutDown { replied = true }
        // A nested modal loop can suspend dispatch to the main queue.
        let limit = Date().addingTimeInterval(1)
        while !replied && Date() < limit {
            RunLoop.main.run(mode: .modalPanel, before: limit)
        }
        XCTAssertTrue(replied)
        XCTAssertTrue(disconnected.withLock { $0 })
    }

    func testQuitCancelsWorkAndDoesNotBlockOnStalledDisconnect() async throws {
        let transport = DesktopStub.transport(port: 45106, Reply(status: nil))
        let model = DraftModel()
        model.client = Cove(transport: transport, token: "test")
        model.perform { try await Task.sleep(for: .seconds(30)) }
        let started = ContinuousClock.now
        var replies = 0
        model.shutDown(timeout: 0.1) { replies += 1 }
        while replies == 0 && started.duration(to: .now) < .seconds(2) {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertGreaterThanOrEqual(started.duration(to: .now), .milliseconds(100))
        XCTAssertFalse(model.busy)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(replies, 1)
    }
}

@MainActor
final class DesktopConnectionTests: XCTestCase {
    private let token = String(repeating: "g", count: 43)

    private func waitForRequest(_ started: OSAllocatedUnfairLock<Bool>) async throws {
        let end = ContinuousClock.now + .seconds(2)
        while !started.withLock({ $0 }) {
            guard ContinuousClock.now < end else { throw CoveError.unavailable }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    private func assertDisconnected(_ action: () async throws -> Void) async {
        await assertFailure(.disconnected, action)
    }

    private func assertFailure(
        _ expected: CoveError, _ action: () async throws -> Void,
        file: StaticString = #filePath, line: UInt = #line
    ) async {
        do {
            try await action()
            XCTFail("Expected \(expected)", file: file, line: line)
        } catch {
            XCTAssertEqual(error as? CoveError, expected, file: file, line: line)
        }
    }

    func testPairConfirmationAndLegacyService() async throws {
        for confirm in [true, false] {
            let payload = confirm ? #"{"token":"\#(token)","confirm":true}"# : #"{"token":"\#(token)"}"#
            let pair = Reply(status: 201, chunks: [Data(payload.utf8)], inspect: { request in
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(request.url?.lastPathComponent, "pair")
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Cove-Pair-Confirmation"), "1")
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            })
            let confirmation = Reply(status: 204, inspect: { [token] request in
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(request.url?.lastPathComponent, "confirm")
                XCTAssertNil(request.httpBody)
                XCTAssertNil(request.httpBodyStream)
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + token)
            })
            let revoke = Reply(status: 204, inspect: { request in
                XCTAssertEqual(request.httpMethod, "DELETE")
                XCTAssertEqual(request.url?.lastPathComponent, "connection")
            })
            let transport = confirm ? DesktopStub.transport(port: 45201, pair, confirmation, revoke)
                                    : DesktopStub.transport(port: 45202, pair, revoke)
            let client = try await Cove.connect(code: "test", transport: transport)
            try await client.disconnect()
            try await client.disconnect()
            await assertDisconnected { _ = try await client.models() }
            await assertDisconnected { _ = try await client.tools() }
            await assertDisconnected { _ = try await client.generateLocal("test", modelID: "local") }
            await assertDisconnected { _ = try await client.generateImage("test", modelID: "local") }
        }
    }

    func testOnlyTheRouteSuccessStatusIsAccepted() async throws {
        let grant = Data(#"{"token":"\#(token)"}"#.utf8)
        let stream = Data("{\"type\":\"delta\",\"text\":\"ok\"}\n{\"type\":\"done\"}\n".utf8)
        let transport = DesktopStub.transport(
            port: 45215,
            Reply(status: 200, chunks: [grant]),
            Reply(status: 201, chunks: [Data(#"{"models":[]}"#.utf8)]),
            Reply(status: 202, chunks: [Data(#"{"text":"ok"}"#.utf8)]),
            Reply(status: 206, chunks: [stream]),
            Reply(status: 404)
        )
        await assertFailure(.unavailable) { _ = try await Cove.connect(code: "test", transport: transport) }
        let client = Cove(transport: transport, token: token)
        await assertFailure(.unavailable) { _ = try await client.models() }
        await assertFailure(.unavailable) {
            _ = try await client.recognizeText(Data([1]), name: "test.png", modelID: "ocr")
        }
        await assertFailure(.unavailable) {
            _ = try await client.generateLocal("test", modelID: "local") { _ in
                XCTFail("Published data from a partial response")
            }
        }
        let tools = try await client.tools()
        XCTAssertTrue(tools.capabilities.isEmpty)
    }

    func testDuplicateCapabilitiesAreRejectedBeforeFiltering() async {
        for name in ["transcribe", "future"] {
            let inventory = Data(#"{"capabilities":["\#(name)","\#(name)"],"models":[]}"#.utf8)
            let transport = DesktopStub.transport(port: 45216, Reply(chunks: [inventory]), Reply(chunks: [inventory]))
            let client = Cove(transport: transport, token: token)
            await assertFailure(.unavailable) { _ = try await client.tools() }
            await assertFailure(.unavailable) {
                let data = Data(repeating: 1, count: (128 << 10) + 1)
                _ = try await client.transcribe(data, name: "test.wav", modelID: "audio")
            }
        }
    }

    func testCanceledOrFailedConfirmationRevokesGrant() async throws {
        for canceled in [true, false] {
            let started = OSAllocatedUnfairLock(initialState: false)
            let revoked = OSAllocatedUnfairLock(initialState: false)
            let payload = #"{"token":"\#(token)","confirm":true}"#
            let transport = DesktopStub.transport(
                port: canceled ? 45203 : 45204,
                Reply(status: 201, chunks: [Data(payload.utf8)]),
                Reply(status: canceled ? nil : 200, inspect: { request in
                    XCTAssertEqual(request.url?.lastPathComponent, "confirm")
                    started.withLock { $0 = true }
                }),
                Reply(status: 204, inspect: { request in
                    XCTAssertEqual(request.httpMethod, "DELETE")
                    revoked.withLock { $0 = true }
                })
            )
            let task = Task { try await Cove.connect(code: "test", transport: transport) }
            try await waitForRequest(started)
            if canceled { task.cancel() }
            do {
                _ = try await task.value
                XCTFail("Returned a client after a failed confirmation")
            } catch {
                if canceled { XCTAssertTrue(error is CancellationError) }
                else { XCTAssertEqual(error as? CoveError, .unavailable) }
            }
            XCTAssertTrue(revoked.withLock { $0 })
        }
    }

    func testLostConfirmationReportsUnconfirmedCleanup() async {
        let payload = #"{"token":"\#(token)","confirm":true}"#
        for status in [202, 503, 204, 401] {
            let transport = DesktopStub.transport(
                port: 45209,
                Reply(status: 201, chunks: [Data(payload.utf8)]),
                Reply(failure: .networkConnectionLost),
                Reply(status: status, inspect: { XCTAssertEqual($0.httpMethod, "DELETE") })
            )
            await assertFailure([204, 401].contains(status) ? .unavailable : .revocationUnconfirmed) {
                _ = try await Cove.connect(code: "test", transport: transport)
            }
        }
        XCTAssertTrue(CoveError.revocationUnconfirmed.localizedDescription.contains("Revoke access"))
    }

    func testPendingRevocationRemainsClosedAndRetryable() async throws {
        for status in [204, 401] {
            let transport = DesktopStub.transport(
                port: 45210, Reply(status: 202), Reply(status: 200),
                Reply(status: status, inspect: { XCTAssertEqual($0.httpMethod, "DELETE") })
            )
            let client = Cove(transport: transport, token: token)
            for _ in 0..<2 {
                await assertFailure(.unavailable) { try await client.disconnect() }
                await assertDisconnected { _ = try await client.models() }
            }
            try await client.disconnect()
            try await client.disconnect()
        }
    }

    func testBoundedModelIDsInInventoriesAndRequests() async throws {
        for id in ["", String(repeating: "a", count: 256)] {
            let inventory = Data("""
            {"capabilities":["ocr"],"models":[{"id":"\(id)","name":"Local","capability":"ocr"}]}
            """.utf8)
            let transport = DesktopStub.transport(port: 45211, Reply(chunks: [inventory]), Reply(chunks: [inventory]))
            let client = Cove(transport: transport, token: token)
            await assertFailure(.unavailable) { _ = try await client.models() }
            await assertFailure(.unavailable) { _ = try await client.tools() }
            await assertFailure(.modelUnavailable) { _ = try await client.generateLocal("test", modelID: id) }
            await assertFailure(.modelUnavailable) { _ = try await client.generateImage("test", modelID: id) }
            await assertFailure(.modelUnavailable) {
                _ = try await client.recognizeText(Data([1]), name: "file.jpg", modelID: id)
            }
        }
        let maxID = String(repeating: "\u{1F603}", count: 255)
        let model = Data(#"{"id":"\#(maxID)","name":"Local"}"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode(LocalModel.self, from: model).id, maxID)
    }

    func testSearchReplyBoundsAndOptionalPage() async throws {
        func matches(_ count: Int = 1, page: String? = nil) -> Reply {
            let field = page.map { ",\"page\":\($0)" } ?? ""
            let hit = #"{"text":"example","score":0.5\#(field)}"#
            let hits = Array(repeating: hit, count: count).joined(separator: ",")
            return Reply(chunks: [Data(#"{"matches":[\#(hits)]}"#.utf8)])
        }
        let transport = DesktopStub.transport(
            port: 45212,
            matches(6), matches(page: "0"), matches(page: "null"), matches(page: "1.5"),
            matches(5), matches(page: "1")
        )
        let client = Cove(transport: transport, token: token)
        func search() async throws -> [DocumentMatch] {
            try await client.searchDocument(Data([1]), name: "input.txt", query: "find", modelID: "local")
        }
        for _ in 0..<4 {
            await assertFailure(.processingFailed) { _ = try await search() }
        }
        let hits = try await search()
        XCTAssertEqual(hits.count, 5)
        XCTAssertTrue(hits.allSatisfy { $0.page == nil })
        let paged = try await search()
        XCTAssertEqual(paged.first?.page, 1)
    }

    func testLargeUploadChecksAccessAndNeverReplaysFile() async throws {
        let denied = Data(#"{"capabilities":[],"models":[]}"#.utf8)
        let granted = Data(#"{"capabilities":["transcribe"],"models":[]}"#.utf8)
        let transport = DesktopStub.transport(
            port: 45213,
            Reply(chunks: [denied], inspect: { XCTAssertEqual($0.httpMethod, "GET") }),
            Reply(chunks: [granted], inspect: { XCTAssertEqual($0.httpMethod, "GET") }),
            Reply(failure: .networkConnectionLost, inspect: { XCTAssertEqual($0.httpMethod, "POST") }),
            Reply(status: 401, inspect: { XCTAssertEqual($0.httpMethod, "GET") })
        )
        let client = Cove(transport: transport, token: token)
        let data = Data(repeating: 1, count: (128 << 10) + 1)
        for error in [CoveError.permissionDenied, .disconnected] {
            await assertFailure(error) { _ = try await client.transcribe(data, name: "file.wav", modelID: "local") }
        }
        await assertDisconnected { _ = try await client.models() }
        try await client.disconnect()
    }

    func testInvalidationOnUnauthorizedAndStreamRevocation() async throws {
        let revoked = Data(#"{"type":"error","code":"disconnected"}"#.utf8)
        for response in [Reply(status: 401), Reply(chunks: [revoked])] {
            let transport = DesktopStub.transport(port: 45205, response)
            let client = Cove(transport: transport, token: token)
            await assertDisconnected { _ = try await client.generateLocal("test", modelID: "local") }
            await assertDisconnected { _ = try await client.models() }
            try await client.disconnect()
            try await client.disconnect()
        }
    }

    func testDisconnectInsideUpdateDropsBufferedEvents() async throws {
        let events = """
        {"type":"delta","text":"first"}
        {"type":"delta","text":"second"}
        {"type":"done"}
        """
        let transport = DesktopStub.transport(port: 45206, Reply(chunks: [Data(events.utf8)]), Reply(status: 204))
        let client = Cove(transport: transport, token: token)
        let updates = OSAllocatedUnfairLock(initialState: [String]())
        await assertDisconnected {
            _ = try await client.generateLocal("test", modelID: "local") { answer in
                updates.withLock { $0.append(answer) }
                try? await client.disconnect()
            }
        }
        XCTAssertEqual(updates.withLock { $0 }, ["first"])
        try await client.disconnect()
    }

    func testConcurrentDisconnectStopsPendingRead() async throws {
        let started = OSAllocatedUnfairLock(initialState: false)
        let transport = DesktopStub.transport(
            port: 45207, Reply(status: nil, inspect: { _ in started.withLock { $0 = true } }),
            Reply(status: 401)
        )
        let client = Cove(transport: transport, token: token)
        let request = Task { try await client.models() }
        try await waitForRequest(started)
        async let first: Void = client.disconnect()
        async let second: Void = client.disconnect()
        _ = try await (first, second)
        await assertDisconnected { _ = try await request.value }
        await assertDisconnected { _ = try await client.models() }
    }

    func testCancellationWaitsForSocketReleaseBeforeImmediateRetry() async throws {
        let updating = OSAllocatedUnfairLock(initialState: false)
        let stopped = OSAllocatedUnfairLock(initialState: false)
        let transport = DesktopTransport(port: 45217) { _ in
            GenerationStream { stream in
                let retry = updating.withLock { $0 }
                let status = retry && !stopped.withLock { $0 } ? 409 : 200
                guard stream.publish(.headers(status: status, type: "application/x-ndjson", length: -1)) else { return }
                if retry {
                    let body = Data("{\"type\":\"delta\",\"text\":\"ok\"}\n{\"type\":\"done\"}\n".utf8)
                    if stream.publish(.bytes(body)) { stream.finish() }
                } else {
                    let record = Data("{\"type\":\"delta\",\"text\":\"first\"}\n".utf8)
                    XCTAssertFalse(stream.publish(.bytes(record)), "Producer read ahead of a suspended callback")
                    // Simulate the transport returning from a pending socket poll.
                    Thread.sleep(forTimeInterval: 0.05)
                    stopped.withLock { $0 = true }
                }
            }
        }
        let client = Cove(transport: transport, token: token)
        let request = Task {
            try await client.generateLocal("first", modelID: "local") { _ in
                updating.withLock { $0 = true }
                try? await Task.sleep(for: .seconds(30))
            }
        }
        try await waitForRequest(updating)
        XCTAssertFalse(stopped.withLock { $0 })
        request.cancel()
        do {
            _ = try await request.value
            XCTFail("Returned an answer after cancellation")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
        XCTAssertTrue(stopped.withLock { $0 })
        let answer = try await client.generateLocal("retry", modelID: "local")
        XCTAssertEqual(answer, "ok")
    }

    func testDisconnectWhileWaitingForGenerationHeaders() async throws {
        let started = OSAllocatedUnfairLock(initialState: false)
        let transport = DesktopStub.transport(
            port: 45214, Reply(status: nil, inspect: { _ in started.withLock { $0 = true } }), Reply(status: 204)
        )
        let client = Cove(transport: transport, token: token)
        let request = Task { try await client.generateLocal("test", modelID: "local") }
        try await waitForRequest(started)
        try await client.disconnect()
        await assertDisconnected { _ = try await request.value }
    }

    func testCallerCancellationAllowsReuse() async throws {
        let started = OSAllocatedUnfairLock(initialState: false)
        let transport = DesktopStub.transport(
            port: 45208, Reply(status: nil, inspect: { _ in started.withLock { $0 = true } }),
            Reply(chunks: [Data(#"{"models":[]}"#.utf8)]), Reply(status: 204)
        )
        let client = Cove(transport: transport, token: token)
        let request = Task { try await client.models() }
        try await waitForRequest(started)
        request.cancel()
        do {
            _ = try await request.value
            XCTFail("Unexpected response after cancellation")
        } catch { XCTAssertTrue(error is CancellationError) }
        let models = try await client.models()
        XCTAssertTrue(models.isEmpty)
        try await client.disconnect()
    }
}

extension DesktopTransportTests {
    func testMediaTools() async throws {
        var audio = Data(repeating: 0, count: 44)
        audio.replaceSubrange(0..<4, with: "RIFF".utf8)
        audio.replaceSubrange(8..<12, with: "WAVE".utf8)
        let transport = DesktopStub.transport(port: 45081,
            Reply(chunks: [try JSONEncoder().encode(["wav_base64": audio])]),
            Reply(chunks: [Data(#"{"text":"Toolbar"}"#.utf8)]),
            Reply(chunks: [Data(#"{"words":[{"text":"Hello","start":0,"end":0.5}]}"#.utf8)]),
            Reply(chunks: [Data(#"{"words":[{"text":"bad","start":1,"end":0.5}]}"#.utf8)]))
        let client = Cove(transport: transport, token: "test")
        let voice = try await client.synthesizeSpeech("Hello", modelID: "voice", language: .english)
        XCTAssertEqual(audio, voice)
        let answer = try await client.describeImage(Data([137,80,78,71,13,10,26,10]), prompt: "What?", modelID: "vision")
        XCTAssertEqual(answer, "Toolbar")
        let intervals = try await client.timedSpeech(audio, name: "movie.wav", modelID: "word-timing-en_US")
        XCTAssertEqual(intervals.first?.end, 0.5)
        do {
            _ = try await client.timedSpeech(audio, name: "movie.wav", modelID: "word-timing-en_US")
            XCTFail("Invalid times were accepted")
        } catch CoveError.processingFailed {}
    }
}
