import Foundation

public struct SpeechInterval: Decodable, Equatable, Sendable {
    public let text: String
    public let start: Double
    public let end: Double
}

extension Cove {
    /// Produces local WAV narration. No cloud voice or account setting is inherited.
    public func synthesizeSpeech(_ text: String, modelID: String, language: TranscriptionLanguage) async throws -> Data {
        guard language != .automatic, Self.validText(text, limit: 480),
              Self.validText(modelID, limit: 255) else { throw CoveError.invalidFile }
        struct Audio: Decodable { let wav_base64: Data }
        let reply: Audio = try await runTool(.speech, ["text": text, "language": language.rawValue, "model_id": modelID])
        let data = reply.wav_base64
        guard (44...(12 << 20)).contains(data.count), data.starts(with: "RIFF".utf8),
              data[8..<12].elementsEqual("WAVE".utf8) else { throw CoveError.processingFailed }
        return data
    }

    /// The model sees only the supplied PNG and question.
    public func describeImage(_ png: Data, prompt: String, modelID: String) async throws -> String {
        guard png.count <= 4 << 20, png.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
              Self.validText(modelID, limit: 255), Self.validText(prompt, limit: 1000)
        else { throw CoveError.invalidFile }
        struct Answer: Decodable { let text: String }
        let reply: Answer = try await runTool(.vision, ["png_base64": png.base64EncodedString(), "prompt": prompt,
                                                       "model_id": modelID], fileSize: png.count)
        guard Self.validText(reply.text, limit: 65536) else { throw CoveError.processingFailed }
        return reply.text
    }

    /// Use an installed timing locale from tools(). Times are in seconds relative to this clip.
    public func timedSpeech(_ data: Data, name: String, modelID: String) async throws -> [SpeechInterval] {
        let body = try Self.fileBody(data, name: name, modelID: modelID, tool: .timing)
        struct Words: Decodable { let words: [SpeechInterval] }
        let reply: Words = try await runTool(.timing, body, fileSize: data.count)
        guard reply.words.count <= 6000 else { throw CoveError.processingFailed }
        var previous = 0.0
        for word in reply.words {
            guard word.start >= previous, word.end > word.start, word.end <= 300.001,
                  Self.validText(word.text, limit: 60_000) else { throw CoveError.processingFailed }
            previous = word.end
        }
        return reply.words
    }
}
