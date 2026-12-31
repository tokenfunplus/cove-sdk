import Foundation
import CoveSDK

private actor Updates {
    var count = 0
    func append() { count += 1 }
}

@main
struct Client {
    static func main() async throws {
        let operation = CommandLine.arguments[1]
        let updates = Updates()
        var outcome = "ok"
        do {
            let client = try await Cove.connect(pairingCode: readLine()!)
            do {
                switch operation {
                case "inventory":
                    let models = try await client.models()
                    let tools = try await client.tools()
                    guard models.count == 1, tools.capabilities.isEmpty else { fatalError("Wrong inventory") }
                case "tools":
                    let tools = try await client.tools()
                    let data = Data([1])
                    let ocr = try await client.recognizeText(data, name: "test.png", modelID: "read")
                    let audio = try await client.transcribe(data, name: "test.wav", modelID: "listen")
                    let png = try await client.generateImage("example", modelID: "draw")
                    let hits = try await client.searchDocument(data, name: "test.txt", query: "example", modelID: "find")
                    guard tools.capabilities.count == 4, ocr == "ok", audio == "ok",
                          !png.isEmpty, hits.first?.text == "ok" else { fatalError("Tool mismatch") }
                case "upload":
                    _ = try await client.transcribe(Data(repeating: 0, count: 2 << 20), name: "test.wav", modelID: "listen")
                case "retry":
                    do {
                        try await client.disconnect()
                        fatalError("Expected a transient failure")
                    } catch CoveError.unavailable {}
                    do {
                        _ = try await client.models()
                        fatalError("Reused a grant after failed revocation")
                    } catch CoveError.disconnected {}
                default:
                    let answer = try await client.generateLocal("example", modelID: "text") { _ in
                        await updates.append()
                        if operation == "disconnect" { try? await client.disconnect() }
                    }
                    guard answer == "ok" else { fatalError("Wrong final answer") }
                }
            } catch let error as CoveError {
                outcome = String(describing: error)
            }
            try await client.disconnect()
            try await client.disconnect()
            do {
                _ = try await client.models()
                fatalError("Used a closed client")
            } catch CoveError.disconnected {}
        } catch let error as CoveError {
            outcome = String(describing: error)
        }
        print(outcome, await updates.count)
    }
}
