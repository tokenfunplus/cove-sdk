import Foundation
import XCTest
@testable import CoveSDK

final class CoveTests: XCTestCase {
    func testPairingAcceptsOnlyCanonicalLocalCodes() throws {
        let secret = String(repeating: "A", count: 43)
        let (port, value) = try DesktopTransport.parse("  cove1.47213.\(secret)\n")
        XCTAssertEqual(port, 47213)
        XCTAssertEqual(value, secret)
        for invalid in [
            "47213.\(secret)", "cove1.0.\(secret)", "cove1.65536.\(secret)",
            "cove1.004.\(secret)", "cove1.20.\(secret)/", "cove1.2.example.com.\(secret)",
            "cove1.42.\(secret.dropFirst())!", "cove1.42.\(secret)\nFolded",
        ] {
            XCTAssertThrowsError(try DesktopTransport.parse(invalid))
        }
    }

    func testNativeRequestsUseFixedLoopbackAndSeparateCredentials() throws {
        let transport = DesktopTransport(port: 47213)
        let pair = try transport.post("pair", body: ["code": "example"])
        XCTAssertEqual(pair.url?.absoluteString, "http://127.0.0.1:47213/api/desktop/v1/pair")
        XCTAssertEqual(pair.value(forHTTPHeaderField: "X-Cove-Desktop"), "1")
        XCTAssertNil(pair.value(forHTTPHeaderField: "Authorization"))
        let request = try transport.post("generate", body: ["prompt": "Hello", "model_id": "local"], token: "sample")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer sample")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertNil(request.url?.query)
        XCTAssertNil(request.value(forHTTPHeaderField: "X-Cove-Session-Token"))
    }

    func testStreamPreservesNewlinesAndHonorsReset() throws {
        var answer = Answer()
        XCTAssertFalse(try answer.consume(#"{"type":"delta","text":"one\ntwo"}"#))
        XCTAssertEqual(answer.text, "one\ntwo")
        XCTAssertFalse(try answer.consume(#"{"type":"delta","text":"new","reset":true}"#))
        XCTAssertFalse(try answer.consume(#"{"type":"delta","text":" text","reset":false}"#))
        XCTAssertTrue(try answer.consume(#"{"type":"done"}"#))
        XCTAssertEqual(answer.text, "new text")
    }

    func testIncompleteAnswersAreRejected() throws {
        var answer = Answer()
        XCTAssertThrowsError(try answer.consume(#"{"type":"done"}"#))
        XCTAssertFalse(try answer.consume(#"{"type":"delta","text":"start"}"#))
        for event in ["{", "{}", #"{"type":"delta"}"#, #"{"type":"error","code":"generation_failed"}"#,
                      #"{"type":"delta","text":"corrupt","reset":null}"#] {
            XCTAssertThrowsError(try answer.consume(event))
        }
        XCTAssertEqual(answer.text, "start")
        let huge = String(repeating: "z", count: 128 << 10)
        XCTAssertThrowsError(try answer.consume(#"{"type":"delta","text":"\#(huge)"}"#))
    }
}
