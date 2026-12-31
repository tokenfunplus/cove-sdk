import Foundation
import XCTest
@testable import CoveSDK

final class LocalToolsTests: XCTestCase {
    func testToolDiscoverySeparatesGrantsFromReadyModels() throws {
        let data = Data(#"""
        {"capabilities":["search","transcribe","future"],"models":[
           {"id":"text","name":"Text","capability":"ocr"},
           {"id":"index","name":"Search","capability":"search"},
           {"id":"extra","name":"Extra","capability":"future"}
        ]}
        """#.utf8)
        let inventory = try JSONDecoder().decode(DesktopTools.self, from: data)
        XCTAssertEqual(inventory.capabilities, [.search, .transcribe])
        XCTAssertTrue(inventory.models(for: .ocr).isEmpty)
        XCTAssertTrue(inventory.models(for: .transcribe).isEmpty)
        XCTAssertEqual(inventory.models(for: .search).map(\.id), ["index"])
    }

    func testFileEncodingDoesNotExposeOriginalNames() throws {
        let data = Data(repeating: 255, count: 1024)
        let payload = try Cove.fileBody(data, name: "/private/notes/Receipt.JpG", modelID: "test", tool: .ocr)
        XCTAssertEqual(payload["name"], "input.jpg")
        let request = try DesktopTransport(port: 49213).post("ocr", body: payload)
        let body = try XCTUnwrap(request.httpBody)
        XCTAssertLessThan(body.count, 1500)
        XCTAssertFalse(String(decoding: body, as: UTF8.self).contains("Receipt"))
        XCTAssertEqual(Data(base64Encoded: try XCTUnwrap(payload["data_base64"])), data)
    }

    func testRejectsWrongFormatsAndOversizedPayloads() {
        let empty = Data()
        let short = Data("text".utf8)
        let large = Data(repeating: 42, count: (4 << 20) + 1)
        for (bytes, name, tool) in [(empty, "test.wav", DesktopCapability.transcribe), (short, "file.txt", .ocr),
                                    (short, "file.pdf", .transcribe), (short, "file.jpg", .search),
                                    (large, "file.pdf", .search), (large, "file.png", .ocr)] {
            XCTAssertThrowsError(try Cove.fileBody(bytes, name: name, modelID: "test", tool: tool))
        }
        XCTAssertFalse(Cove.validText("  ", limit: 400))
        XCTAssertFalse(Cove.validText("a\0b", limit: 400))
        XCTAssertTrue(Cove.validText(String(repeating: "\u{1F603}", count: 400), limit: 400))
        XCTAssertFalse(Cove.validText(String(repeating: "a", count: 401), limit: 400))
    }

    @MainActor
    func testDraftHandoffRequiresNonemptyBoundedTextAndCove() async {
        let app = FileManager.default.temporaryDirectory.appendingPathComponent("missing.app")
        for (text, expected) in [(" ", CoveError.invalidDraft), (String(repeating: "A", count: 60001), .invalidDraft),
                                 ("Review this", .draftUnavailable)] {
            do {
                try await CoveQuickPanel.openDraft(text, in: app)
                XCTFail("Unexpected draft acceptance")
            } catch {
                XCTAssertEqual(error as? CoveError, expected)
            }
        }
    }
}

extension LocalToolsTests {
    @MainActor
    private func helperApp(script: String) throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let app = directory.appendingPathComponent("Test.app")
        let helpers = app.appendingPathComponent("Contents/Helpers")
        try FileManager.default.createDirectory(at: helpers, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: directory) }
        let plist = ["CFBundleIdentifier": "io.github.tokenfunplus.cove", "CFBundlePackageType": "APPL"]
        let info = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        try info.write(to: app.appendingPathComponent("Contents/Info.plist"))
        let helper = helpers.appendingPathComponent("cove")
        try script.write(to: helper, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: helper.path)
        return app
    }

    @MainActor
    func testDraftHelperReceivesOnlyDraftCommandAndStandardInput() async throws {
        let script = """
        #!/bin/sh
        set -eu
        test "$#" = 1
        test "$1" = draft
        test "$(/bin/cat)" = 'A draft for review'
        """
        try await CoveQuickPanel.openDraft("A draft for review", in: helperApp(script: script))
    }

    @MainActor
    func testStalledDraftCannotBlockWritesOrIgnoreCancellation() async throws {
        for cancel in [true, false] {
            let app = try helperApp(script: """
            #!/bin/sh
            trap '' TERM
            echo $$ > "$0.pid"
            exec /bin/sleep 15
            """)
            let marker = app.appendingPathComponent("Contents/Helpers/cove.pid")
            func helperPID() -> pid_t? {
                guard let text = try? String(contentsOf: marker, encoding: .utf8), text.hasSuffix("\n") else {
                    return nil
                }
                return pid_t(text.dropLast())
            }
            let start = ContinuousClock.now
            let task = Task {
                try await CoveQuickPanel.openDraft(String(repeating: "a", count: 60_000), in: app,
                                                   timeout: cancel ? .seconds(15) : .seconds(4))
            }
            // A cold shell launch can take over a second during concurrent builds.
            // Wait for the installed signal handler before measuring cancellation.
            if cancel {
                while helperPID() == nil && start.duration(to: .now) < .seconds(6) {
                    try await Task.sleep(for: .milliseconds(10))
                }
            }
            let measuredFrom = cancel ? ContinuousClock.now : start
            if cancel { task.cancel() }
            do {
                try await task.value
                XCTFail("A stalled draft was reported as successful")
            } catch {
                if cancel { XCTAssertTrue(error is CancellationError) }
                else { XCTAssertEqual(error as? CoveError, .draftUnavailable) }
            }
            let elapsed = measuredFrom.duration(to: .now)
            XCTAssertLessThan(elapsed, cancel ? .seconds(2) : .seconds(6))
            if !cancel { XCTAssertGreaterThanOrEqual(elapsed, .seconds(4)) }
            let pid = try XCTUnwrap(helperPID(), "Helper did not start")
            let cleanupDeadline = ContinuousClock.now + .seconds(2)
            while kill(pid, 0) == 0 && ContinuousClock.now < cleanupDeadline {
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertNotEqual(kill(pid, 0), 0)
        }
    }
}
