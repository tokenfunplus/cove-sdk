import Foundation
import XCTest
@testable import CoveSDK

@MainActor
final class CoveAppStorageTests: XCTestCase {
    private func temporarySupport() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false)
        addTeardownBlock { try FileManager.default.removeItem(at: url) }
        return url
    }

    private func expectError(_ expected: CoveAppStorage.StorageError, _ action: () async throws -> Void,
                             file: StaticString = #filePath, line: UInt = #line) async throws {
        do {
            try await action()
            XCTFail("Expected a storage error", file: file, line: line)
        } catch let error as CoveAppStorage.StorageError {
            XCTAssertEqual(error, expected, file: file, line: line)
        }
    }

    func testPrivateValuesPersistWithinOneApp() async throws {
        let root = try temporarySupport()
        let storage = try CoveAppStorage(applicationSupport: root, appID: "test.writer")
        let key = "draft-1_backup.txt"
        try await storage.write(Data(), for: key)
        let empty = try await storage.read(key)
        XCTAssertEqual(empty, Data())
        let value = Data([0, 1, 255])
        try await storage.write(value, for: key)
        let reopened = try CoveAppStorage(applicationSupport: root, appID: "test.writer")
        let restored = try await reopened.read(key)
        XCTAssertEqual(restored, value)
        let other = try CoveAppStorage(applicationSupport: root, appID: "test.reader")
        let separate = try await other.read(key)
        XCTAssertNil(separate)

        let directory = root.appendingPathComponent("test.writer/CoveSDKStorage")
        let manager = FileManager.default
        XCTAssertEqual(try manager.contentsOfDirectory(atPath: directory.path), [key])
        for (url, mode) in [(directory, 0o700), (directory.appendingPathComponent(key), 0o600)] {
            let attributes = try manager.attributesOfItem(atPath: url.path)
            XCTAssertEqual(attributes[.posixPermissions] as? Int, mode)
        }
        try await storage.remove(key)
        try await storage.remove(key)
        let deleted = try await reopened.read(key)
        XCTAssertNil(deleted)
    }

    func testKeysAndSizesAreBounded() async throws {
        let root = try temporarySupport()
        let storage = try CoveAppStorage(applicationSupport: root, appID: "swift-LocalDraft")
        for key in ["", ".", "..", "/file", "../file", "ab..c", "x/y", "z\\y", "a\0b", "x\u{4e00}", String(repeating: "a", count: 129)] {
            try await expectError(.invalidKey) { _ = try await storage.read(key) }
            try await expectError(.invalidKey) { try await storage.write(Data(), for: key) }
            try await expectError(.invalidKey) { try await storage.remove(key) }
        }
        let limit = Data(repeating: 7, count: 4 << 20)
        try await storage.write(limit, for: "entry")
        try await expectError(.valueTooLarge) { try await storage.write(limit + Data([8]), for: "entry") }
        let intact = try await storage.read("entry")
        XCTAssertEqual(intact, limit)
        let url = root.appendingPathComponent("swift-LocalDraft/CoveSDKStorage/entry")
        try (limit + Data([9])).write(to: url)
        try await expectError(.valueTooLarge) { _ = try await storage.read("entry") }
    }

    func testRejectsLinkedDirectoriesAndNeverFollowsLinkedFiles() async throws {
        let root = try temporarySupport()
        let storage = try CoveAppStorage(applicationSupport: root, appID: "test.writer")
        let directory = root.appendingPathComponent("test.writer/CoveSDKStorage")
        let manager = FileManager.default
        let outside = root.appendingPathComponent("outside")
        try Data([1]).write(to: outside)
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: outside.path)
        try manager.createSymbolicLink(at: directory.appendingPathComponent("link"), withDestinationURL: outside)
        try await expectError(.unavailable) { _ = try await storage.read("link") }
        try await storage.write(Data([2]), for: "link")
        XCTAssertEqual(try Data(contentsOf: outside), Data([1]))
        try manager.linkItem(at: outside, to: directory.appendingPathComponent("hardlink"))
        try await expectError(.unavailable) { _ = try await storage.read("hardlink") }

        try manager.createSymbolicLink(at: root.appendingPathComponent("test.other"), withDestinationURL: directory)
        XCTAssertThrowsError(try CoveAppStorage(applicationSupport: root, appID: "test.other"))
        XCTAssertThrowsError(try CoveAppStorage(applicationSupport: root, appID: "../test.writer"))
        try manager.moveItem(at: directory, to: root.appendingPathComponent("original"))
        try manager.createSymbolicLink(at: directory, withDestinationURL: root)
        XCTAssertThrowsError(try CoveAppStorage(applicationSupport: root, appID: "test.writer"))
        try await storage.remove("outside")
        XCTAssertEqual(try Data(contentsOf: outside), Data([1]))
    }
}
