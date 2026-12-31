import Darwin
import Foundation

/// A deliberate handoff to Cove's editable Quick Panel. This never sends a chat message.
public enum CoveQuickPanel {
    /// Pass the trusted Cove.app bundle chosen by the user. Requires the bundled
    /// draft command and a process allowed to run that helper on macOS.
    public static func openDraft(_ text: String, in applicationURL: URL) async throws {
        try await openDraft(text, in: applicationURL, timeout: .seconds(15))
    }

    static func openDraft(_ text: String, in applicationURL: URL, timeout: Duration) async throws {
        guard text.utf8.count <= 60_000, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CoveError.invalidDraft
        }
        guard applicationURL.isFileURL else { throw CoveError.draftUnavailable }
        let app = applicationURL.resolvingSymlinksInPath()
        let helper = app.appendingPathComponent("Contents/Helpers/cove")
        guard app.pathExtension == "app", Bundle(url: app)?.bundleIdentifier == "io.github.tokenfunplus.cove",
              helper.resolvingSymlinksInPath().path == helper.path,
              FileManager.default.isExecutableFile(atPath: helper.path) else { throw CoveError.draftUnavailable }

        try Task.checkCancellation()
        // Never put the draft on the command line. A stalled child might not
        // even read stdin, so the deadline must cover writing as well as exit.
        let pipe = Pipe()
        let writer = pipe.fileHandleForWriting
        let fd = writer.fileDescriptor
        defer { try? writer.close() }
        guard fcntl(fd, F_SETNOSIGPIPE, 1) != -1, fcntl(fd, F_SETFL, O_NONBLOCK) != -1 else {
            throw CoveError.draftUnavailable
        }
        let process = Process()
        process.executableURL = helper
        process.arguments = ["draft"]
        process.standardInput = pipe
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.environment = [:]
        let deadline = ContinuousClock.now + timeout
        do { try process.run() } catch { throw CoveError.draftUnavailable }
        defer {
            if process.isRunning {
                process.terminate()
                DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(250)) {
                    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
                }
            }
        }
        let data = Data(text.utf8)
        var sent = 0
        while true {
            try Task.checkCancellation()
            guard ContinuousClock.now < deadline else { throw CoveError.draftUnavailable }
            if sent < data.count {
                let written = data.withUnsafeBytes {
                    Darwin.write(fd, $0.baseAddress!.advanced(by: sent), data.count - sent)
                }
                if written > 0 {
                    sent += written
                    if sent == data.count { try? writer.close() }
                    continue
                }
                guard written < 0 && (errno == EAGAIN || errno == EINTR) else { throw CoveError.draftUnavailable }
            }
            if !process.isRunning {
                guard sent == data.count, process.terminationStatus == 0 else { throw CoveError.draftUnavailable }
                return
            }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
}
