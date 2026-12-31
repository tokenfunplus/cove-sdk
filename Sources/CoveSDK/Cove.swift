import Foundation

public struct LocalModel: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String

    private enum Keys: CodingKey { case id, name }

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Keys.self)
        id = try fields.decode(String.self, forKey: .id)
        guard Cove.validText(id, limit: 255) else { throw CoveError.unavailable }
        name = try fields.decode(String.self, forKey: .name)
    }
}

public enum CoveError: LocalizedError, Equatable {
    case invalidCode, disconnected, revocationUnconfirmed, invalidPrompt, modelUnavailable, busy, unavailable, incomplete
    case permissionDenied, invalidFile, invalidQuery, invalidImagePrompt, processingFailed, draftUnavailable, invalidDraft

    public var errorDescription: String? {
        switch self {
        case .invalidCode: "Create a new desktop code in Cove and paste the entire code."
        case .disconnected: "Access expired or was revoked. Pair with Cove again."
        case .revocationUnconfirmed:
            "Could not confirm disconnection. Revoke access in Cove under Settings → General → Desktop apps."
        case .invalidPrompt: "Enter a prompt of up to 12,000 characters."
        case .modelUnavailable: "Refresh models and choose an installed model for this tool."
        case .permissionDenied: "Pair again with this tool enabled in Cove."
        case .invalidFile: "Check the file type, size and contents."
        case .invalidQuery: "Enter a search query of up to 400 characters."
        case .invalidImagePrompt: "Enter an image description of up to 1,000 characters."
        case .processingFailed: "The local model could not process this input."
        case .draftUnavailable: "Check Quick Panel before retrying. Cove could not confirm the draft."
        case .invalidDraft: "Enter nonempty text up to 60,000 UTF-8 bytes."
        case .busy: "Wait for the current request to stop before starting another."
        case .unavailable: "Check that Cove is running and supports desktop apps."
        case .incomplete: "Generation stopped before the answer was complete."
        }
    }
}

/// A single in-memory desktop grant. Pair each independent app separately.
public final class Cove: Sendable, CustomStringConvertible {
    let connection: DesktopConnection
    public var description: String { "Cove desktop connection" }

    init(transport: DesktopTransport, token: String) {
        connection = DesktopConnection(transport: transport, token: token)
    }

    public static func connect(pairingCode: String) async throws -> Cove {
        let (port, code) = try DesktopTransport.parse(pairingCode)
        return try await connect(code: code, transport: DesktopTransport(port: port))
    }

    static func connect(code: String, transport: DesktopTransport) async throws -> Cove {
        struct Grant: Decodable {
            enum Keys: CodingKey { case token, confirm }
            let token: String
            let confirm: Bool
            let valid: Bool

            init(from decoder: Decoder) throws {
                let fields = try decoder.container(keyedBy: Keys.self)
                token = try fields.decode(String.self, forKey: .token)
                confirm = fields.contains(.confirm)
                // Only an absent field selects the legacy single-step handshake.
                valid = !confirm || (try? fields.decode(Bool.self, forKey: .confirm)) == true
            }
        }
        try Task.checkCancellation()
        var request = try transport.post("pair", body: ["code": code])
        request.setValue("1", forHTTPHeaderField: "X-Cove-Pair-Confirmation")
        let data = try await transport.send(request)
        guard let grant = try? JSONDecoder().decode(Grant.self, from: data),
              DesktopTransport.validSecret(grant.token) else { throw CoveError.invalidCode }
        do {
            try Task.checkCancellation()
            guard grant.valid else { throw CoveError.invalidCode }
            if grant.confirm {
                var confirm = transport.request("confirm", token: grant.token)
                confirm.httpMethod = "POST"
                _ = try await transport.send(confirm)
            }
            try Task.checkCancellation()
            return Cove(transport: transport, token: grant.token)
        } catch {
            // Confirmation may already have reached the service. Cleanup must
            // outlive caller cancellation because no client is returned for retry.
            if error as? CoveError != .disconnected {
                do {
                    try await Task.detached { try await transport.revoke(grant.token, timeout: 2) }.value
                } catch {
                    throw CoveError.revocationUnconfirmed
                }
            }
            throw error
        }
    }

    public func models() async throws -> [LocalModel] {
        struct Inventory: Decodable { let models: [LocalModel] }
        let data = try await connection.send("models")
        guard let inventory = try? JSONDecoder().decode(Inventory.self, from: data) else {
            throw CoveError.unavailable
        }
        return inventory.models
    }

    /// Receives the entire answer so far, including any model revisions.
    /// Cancel the calling Swift task to stop inference. A partial answer is never returned as success.
    public func generateLocal(
        _ prompt: String, modelID: String,
        onUpdate: @Sendable (String) async -> Void = { _ in }
    ) async throws -> String {
        guard Self.validText(prompt, limit: 12_000) else { throw CoveError.invalidPrompt }
        guard Self.validText(modelID, limit: 255) else { throw CoveError.modelUnavailable }
        return try await connection.perform { transport, token in
            let request = try transport.post("generate", body: ["model_id": modelID, "prompt": prompt], token: token)
            return try await transport.stream(request, onUpdate: onUpdate)
        }
    }

    /// Revoke this connection and stop any active request without affecting other apps.
    public func disconnect() async throws {
        try await connection.disconnect()
    }
}
