import Foundation

public enum DesktopCapability: String, Sendable, CaseIterable {
    case ocr, transcribe, image, search, speech, vision, timing
}

public struct DesktopTools: Decodable, Sendable {
    public let capabilities: Set<DesktopCapability>
    private let models: [ToolModel]
    private struct ToolModel: Decodable, Sendable {
        let model: LocalModel
        let capability: String

        private enum Keys: CodingKey { case capability }

        init(from decoder: Decoder) throws {
            model = try LocalModel(from: decoder)
            let fields = try decoder.container(keyedBy: Keys.self)
            capability = try fields.decode(String.self, forKey: .capability)
        }
    }
    private enum CodingKeys: CodingKey { case capabilities, models }

    public init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        let names = try data.decode([String].self, forKey: .capabilities)
        guard Set(names).count == names.count else { throw CoveError.unavailable }
        capabilities = Set(names.compactMap(DesktopCapability.init(rawValue:)))
        models = try data.decode([ToolModel].self, forKey: .models)
    }

    /// Empty means either no grant or no ready model. Check capabilities to distinguish the two.
    public func models(for capability: DesktopCapability) -> [LocalModel] {
        guard capabilities.contains(capability) else { return [] }
        return models.filter { $0.capability == capability.rawValue }.map(\.model)
    }
}

public struct DocumentMatch: Decodable, Equatable, Sendable {
    public let text: String
    public let score: Double
    public let page: Int?

    private enum Keys: CodingKey { case text, score, page }

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Keys.self)
        text = try fields.decode(String.self, forKey: .text)
        score = try fields.decode(Double.self, forKey: .score)
        page = fields.contains(.page) ? try fields.decode(Int.self, forKey: .page) : nil
        if let page, page <= 0 { throw CoveError.processingFailed }
    }
}

extension Cove {
    /// Reports this connection's permissions and available on-device tool models.
    public func tools() async throws -> DesktopTools {
        let data = try await connection.send("tools")
        guard let result = try? JSONDecoder().decode(DesktopTools.self, from: data) else { throw CoveError.unavailable }
        return result
    }

    /// Reads a single PNG, JPEG or PDF supplied by the app.
    public func recognizeText(_ data: Data, name: String, modelID: String) async throws -> String {
        let body = try Self.fileBody(data, name: name, modelID: modelID, tool: .ocr)
        let reply: TextReply = try await runTool(.ocr, body, fileSize: data.count)
        return reply.text
    }

    public enum TranscriptionLanguage: String, Sendable {
        case automatic = "", english = "en", chinese = "zh", japanese = "ja"
    }

    public func transcribe(_ data: Data, name: String, modelID: String,
                           language: TranscriptionLanguage = .automatic) async throws -> String {
        var body = try Self.fileBody(data, name: name, modelID: modelID, tool: .transcribe)
        body["language"] = language.rawValue
        let reply: TextReply = try await runTool(.transcribe, body, fileSize: data.count)
        return reply.text
    }

    /// Generates a PNG without writing it to disk.
    public func generateImage(_ prompt: String, modelID: String) async throws -> Data {
        guard Self.validText(prompt, limit: 1000) else { throw CoveError.invalidImagePrompt }
        guard Self.validText(modelID, limit: 255) else { throw CoveError.modelUnavailable }
        struct ImageReply: Decodable { let png_base64: Data }
        let reply: ImageReply = try await runTool(.image, ["model_id": modelID, "prompt": prompt])
        guard reply.png_base64.count <= 2 << 20, reply.png_base64.starts(with: [137,80,78,71,13,10,26,10]) else {
            throw CoveError.processingFailed
        }
        return reply.png_base64
    }

    /// Searches only the supplied document. No Cove library or project access is needed.
    public func searchDocument(_ data: Data, name: String, query: String, modelID: String) async throws -> [DocumentMatch] {
        guard Self.validText(query, limit: 400) else { throw CoveError.invalidQuery }
        var body = try Self.fileBody(data, name: name, modelID: modelID, tool: .search)
        body["query"] = query
        struct SearchReply: Decodable { let matches: [DocumentMatch] }
        let reply: SearchReply = try await runTool(.search, body, fileSize: data.count)
        guard reply.matches.count <= 5 else { throw CoveError.processingFailed }
        return reply.matches
    }

    private struct TextReply: Decodable { let text: String }

    private func checkAccess(_ tool: DesktopCapability) async throws {
        guard try await tools().capabilities.contains(tool) else { throw CoveError.permissionDenied }
    }

    func runTool<T: Decodable>(
        _ tool: DesktopCapability, _ body: [String: String], fileSize: Int = 0
    ) async throws -> T {
        // An early rejection can close the socket while URLSession is uploading.
        // Check access before large transfers and on write failure. Never replay the file.
        let large = fileSize > 128 << 10
        if large { try await checkAccess(tool) }
        let data: Data
        do {
            data = try await connection.send(tool.rawValue, body: body)
        } catch CoveError.unavailable where large {
            try await checkAccess(tool)
            throw CoveError.unavailable
        }
        guard let result = try? JSONDecoder().decode(T.self, from: data) else { throw CoveError.processingFailed }
        return result
    }

    static func validText(_ text: String, limit: Int) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !text.utf8.contains(0) && text.unicodeScalars.count <= limit
    }

    static func fileBody(_ data: Data, name: String, modelID: String, tool: DesktopCapability) throws -> [String: String] {
        let ext = (name as NSString).pathExtension.lowercased()
        let allowed: [String]
        switch tool {
        case .ocr: allowed = ["png", "jpeg", "jpg", "pdf"]
        case .transcribe, .timing: allowed = ["wav", "m4a", "mp3", "aac", "aiff", "caf", "flac"]
        case .search: allowed = ["txt", "md", "markdown", "pdf"]
        case .image, .vision, .speech: throw CoveError.invalidFile
        }
        let limit = (tool == .transcribe || tool == .timing ? 16 : 4) << 20
        guard allowed.contains(ext), !data.isEmpty, data.count <= limit else { throw CoveError.invalidFile }
        guard validText(modelID, limit: 255) else { throw CoveError.modelUnavailable }
        // The service only needs a format hint. Keep even the original basename on the client.
        return ["model_id": modelID, "name": "input." + ext, "data_base64": data.base64EncodedString()]
    }
}
