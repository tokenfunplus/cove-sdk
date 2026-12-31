import CoveSDK
import SwiftUI

@main
struct LocalDraft: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate

    var body: some Scene {
        Window("Local Draft", id: "main") {
            DraftView(model: delegate.model)
                .frame(minWidth: 630, minHeight: 480)
        }
        .defaultSize(width: 710, height: 560)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = DraftModel()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard model.client != nil || model.busy else { return .terminateNow }
        model.shutDown { sender.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }
}

struct DraftView: View {
    @ObservedObject var model: DraftModel

    var body: some View {
        VStack(spacing: 16) {
            if model.client == nil {
                pairing
            } else if model.disconnectPending {
                Text("Local work has stopped. Confirm disconnection here or revoke access in Cove.")
                Button("Retry disconnect") { model.disconnect() }.disabled(model.busy)
            } else {
                Workspace(model: model)
            }
            if !model.message.isEmpty {
                Text(model.message).font(.callout).foregroundStyle(.secondary)
            }
        }
        .padding(24)
    }

    private var pairing: some View {
        VStack(alignment: .leading, spacing: 16) {
            Image(systemName: "text.and.command.macwindow")
                .font(.system(size: 36)).foregroundStyle(Color.accentColor)
            Text("Local Draft").font(.largeTitle.bold())
            Text("Write with a model on this Mac. Open Cove → Settings → General → Desktop apps. Name this connection, choose any optional tools and create a desktop code.")
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            SecureField("Paste desktop code", text: $model.code)
                .textFieldStyle(.roundedBorder)
                .onSubmit { model.connect() }
            Button("Connect to Cove") { model.connect() }
                .buttonStyle(.borderedProminent)
                .disabled(model.code.isEmpty)
                .keyboardShortcut(.defaultAction)
        }
        .controlSize(.large)
        .disabled(model.busy)
        .frame(maxWidth: 380)
    }

}
