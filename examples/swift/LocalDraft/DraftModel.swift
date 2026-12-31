import CoveSDK
import SwiftUI
import UniformTypeIdentifiers

enum Mode: String, CaseIterable {
    case text = "Write", ocr = "Read text", transcribe = "Transcribe", image = "Create image", search = "Search file"

    var capability: DesktopCapability? {
        switch self {
        case .text: nil
        case .ocr: .ocr
        case .transcribe: .transcribe
        case .image: .image
        case .search: .search
        }
    }

    var action: String {
        switch self {
        case .text: "Generate"
        case .ocr: "Recognize text"
        case .transcribe: "Transcribe"
        case .image: "Create image"
        case .search: "Search"
        }
    }

    var input: String? {
        switch self {
        case .text: "Prompt"
        case .image: "Image description"
        case .search: "Search query"
        default: nil
        }
    }

    var extensions: [String] {
        switch self {
        case .ocr: ["png", "jpg", "jpeg", "pdf"]
        case .transcribe: ["wav", "m4a", "mp3", "aac", "aiff", "caf", "flac"]
        case .search: ["txt", "md", "markdown", "pdf"]
        default: []
        }
    }

    var hint: String {
        switch self {
        case .text: "Each prompt starts fresh. No chat history."
        case .ocr: "Choose a PNG, JPEG or PDF up to 4 MiB."
        case .transcribe: "Choose up to five minutes of audio, 16 MiB maximum."
        case .image: "Describe an image in up to 1,000 characters."
        case .search: "Choose a text, Markdown or text-based PDF file up to 4 MiB."
        }
    }
}

@MainActor
final class DraftModel: ObservableObject {
    @Published var code = ""
    @Published var client: Cove?
    @Published var chatModels: [LocalModel] = []
    @Published var tools: DesktopTools?
    @Published var selected = ""
    @Published var mode = Mode.text {
        didSet {
            if oldValue != mode {
                prompt = ""
                file = nil
                clearResult()
                selected = models.first?.id ?? ""
            }
        }
    }
    @Published var prompt = ""
    @Published var answer = ""
    @Published var png: Data?
    @Published var file: URL?
    @Published var message = ""
    @Published var busy = false
    @Published private(set) var disconnectPending = false
    @Published var generating = false
    private var work: Task<Void, Never>?
    private var closing = false
    private var quitDeadline: Timer?

    var permitted: Bool {
        guard let capability = mode.capability else { return true }
        return tools?.capabilities.contains(capability) == true
    }

    var models: [LocalModel] {
        guard let capability = mode.capability else { return chatModels }
        return tools?.models(for: capability) ?? []
    }

    var ready: Bool {
        guard !busy, permitted, !selected.isEmpty else { return false }
        if !mode.extensions.isEmpty && file == nil { return false }
        return mode.input == nil || !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard !busy, !closing else { return }
        busy = true
        message = ""
        work = Task {
            defer { busy = false; generating = false; work = nil }
            do {
                try await action()
            } catch is CancellationError {
                message = "Stopped."
            } catch {
                if error as? CoveError == .disconnected { clearConnection() }
                message = error.localizedDescription
            }
        }
    }

    func connect() {
        perform {
            let code = self.code
            self.code = ""
            self.client = try await Cove.connect(pairingCode: code)
            if !self.closing { try await self.loadModels() }
        }
    }

    func loadModels() async throws {
        guard let client else { return }
        chatModels = try await client.models()
        defer {
            if !models.contains(where: { $0.id == selected }) { selected = models.first?.id ?? "" }
        }
        tools = try await client.tools()
    }

    func chooseFile() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = mode.extensions.compactMap { UTType(filenameExtension: $0) }
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        file = url
        clearResult()
    }

    private func readFile() throws -> (Data, String) {
        guard let file, (try file.resourceValues(forKeys: [.isRegularFileKey])).isRegularFile == true else {
            throw CoveError.invalidFile
        }
        let limit = (mode == .transcribe ? 16 : 4) << 20
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        guard let data = try handle.read(upToCount: limit + 1), !data.isEmpty, data.count <= limit else {
            throw CoveError.invalidFile
        }
        return (data, file.lastPathComponent)
    }

    func generate() {
        guard ready, let client else { return }
        generating = true
        clearResult()
        perform {
            switch self.mode {
            case .text:
                self.answer = try await client.generateLocal(self.prompt, modelID: self.selected) { text in
                    await MainActor.run { self.answer = text }
                }
            case .image:
                self.png = try await client.generateImage(self.prompt, modelID: self.selected)
            case .ocr:
                let (data, name) = try self.readFile()
                self.answer = try await client.recognizeText(data, name: name, modelID: self.selected)
            case .transcribe:
                let (data, name) = try self.readFile()
                self.answer = try await client.transcribe(data, name: name, modelID: self.selected)
            case .search:
                let (data, name) = try self.readFile()
                let matches = try await client.searchDocument(data, name: name, query: self.prompt, modelID: self.selected)
                self.answer = matches.enumerated().map { index, match in
                    let label = match.page.map { "Page \($0)" } ?? "Match \(index + 1)"
                    return "\(label) · \(String(format: "%.2f", match.score))\n\(match.text)"
                }.joined(separator: "\n\n")
            }
            if self.png == nil && self.answer.isEmpty { self.message = "No results found." }
        }
    }

    func stop() { work?.cancel() }

    func disconnect() {
        perform {
            self.disconnectPending = true
            try await self.client?.disconnect()
            self.clearConnection()
        }
    }

    // AppKit can run a nested event loop while awaiting its termination reply.
    // Keep cleanup off the main queue and deliver completion in that loop too.
    func shutDown(timeout: TimeInterval = 2, reply: @escaping @MainActor () -> Void) {
        guard !closing else { return }
        closing = true
        if client != nil { stop() }
        let cleanup = Task.detached { [client, work] in
            if let client {
                try? await client.disconnect()
            } else {
                // Pairing may already have consumed the single-use code.
                await work?.value
                try? await self.client?.disconnect()
            }
            RunLoop.main.perform(inModes: [.common, .modalPanel]) {
                MainActor.assumeIsolated { self.finishQuit(reply) }
            }
        }
        let deadline = Timer(timeInterval: timeout, repeats: false) { _ in
            MainActor.assumeIsolated {
                cleanup.cancel()
                self.stop()
                self.finishQuit(reply)
            }
        }
        quitDeadline = deadline
        RunLoop.main.add(deadline, forMode: .common)
        RunLoop.main.add(deadline, forMode: .modalPanel)
    }

    private func finishQuit(_ reply: @MainActor () -> Void) {
        guard let quitDeadline else { return }
        quitDeadline.invalidate()
        self.quitDeadline = nil
        reply()
    }

    private func clearResult() {
        answer = ""
        png = nil
        message = ""
    }

    private func clearConnection() {
        disconnectPending = false
        client = nil
        tools = nil
        chatModels = []
        selected = ""
        mode = .text
        prompt = ""
        file = nil
        clearResult()
    }

    func saveImage() {
        guard let png else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.png]
        panel.nameFieldStringValue = "Local Draft.png"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try png.write(to: url, options: .atomic)
            message = "Saved PNG."
        } catch { message = "Could not save the image." }
    }

    func saveText() {
        perform {
            try await CoveAppStorage().write(Data(self.answer.utf8), for: "answer.txt")
            self.message = "Saved one result on this Mac."
        }
    }

    func restoreText() {
        perform {
            guard let data = try await CoveAppStorage().read("answer.txt"), let text = String(data: data, encoding: .utf8) else {
                self.message = "No saved result."
                return
            }
            self.answer = text
            self.message = "Loaded the saved result."
        }
    }

    func deleteText() {
        perform {
            try await CoveAppStorage().remove("answer.txt")
            self.message = "Removed the saved result."
        }
    }

    func openDraft() {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "io.github.tokenfunplus.cove")
        let sibling = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("Cove.app")
        let available = apps.compactMap { $0.bundleURL }
        let selection = available.count == 1 ? available.first : available.first { $0.path == sibling.path }
        guard let url = selection else {
            message = "Keep one copy of Cove running to open a draft."
            return
        }
        let alert = NSAlert()
        alert.messageText = "Open this result in Quick Panel?"
        alert.informativeText = "Review the draft before sending it in Cove.\n\n" + url.path
        alert.addButton(withTitle: "Open Draft")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        perform {
            try await CoveQuickPanel.openDraft(self.answer, in: url)
            self.message = "Opened for review in Cove."
        }
    }
}
