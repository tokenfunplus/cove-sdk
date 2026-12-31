import SwiftUI

struct Workspace: View {
    @ObservedObject var model: DraftModel
    @State private var confirmDelete = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Label("On this Mac", systemImage: "laptopcomputer").foregroundStyle(.secondary)
                if !model.models.isEmpty {
                    Picker("Local model", selection: $model.selected) {
                        ForEach(model.models) { Text($0.name).tag($0.id) }
                    }.labelsHidden()
                }
                Button { model.perform { try await model.loadModels() } } label: {
                    Label("Refresh models", systemImage: "arrow.clockwise")
                }.labelStyle(.iconOnly).help("Refresh models")
                Spacer()
                Button("Disconnect") { model.disconnect() }
            }.disabled(model.busy)
            Picker("Tool", selection: $model.mode) {
                ForEach(Mode.allCases, id: \.self) { mode in Text(mode.rawValue).tag(mode) }
            }.pickerStyle(.segmented).labelsHidden().disabled(model.busy)
            if !model.permitted || model.models.isEmpty {
                Spacer()
                VStack(spacing: 10) {
                    Image(systemName: model.permitted ? "arrow.down.circle" : "lock").font(.title)
                    Text(model.permitted ? "No model available" : "Permission needed").font(.headline)
                    Text(model.permitted
                         ? "Install a compatible model in Cove → Settings → On this Mac, then refresh models here."
                         : "Disconnect and pair again with this tool enabled in Cove → Settings → General → Desktop apps.")
                        .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 380)
                }.frame(maxWidth: .infinity)
                Spacer()
            } else {
                input.disabled(model.busy)
                Divider()
                result
                HStack {
                    Text(model.mode.hint).font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    if model.generating {
                        Button("Stop") { model.stop() }.keyboardShortcut(.cancelAction)
                    } else {
                        Button(model.mode.action) { model.generate() }
                            .keyboardShortcut(.return, modifiers: .command)
                            .buttonStyle(.borderedProminent).disabled(!model.ready)
                    }
                }
            }
        }
    }

    @ViewBuilder private var input: some View {
        if !model.mode.extensions.isEmpty {
            HStack {
                Button("Choose file…") { model.chooseFile() }
                Text(model.file?.lastPathComponent ?? "No file selected")
                    .lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary)
            }
        }
        if model.mode == .search {
            TextField("Search query", text: $model.prompt).textFieldStyle(.roundedBorder)
        } else if let label = model.mode.input {
            VStack(alignment: .leading, spacing: 8) {
                Text(label).font(.headline)
                TextEditor(text: $model.prompt)
                    .accessibilityLabel(label)
                    .font(.body).scrollContentBackground(.hidden).padding(8)
                    .background(.background, in: RoundedRectangle(cornerRadius: 8))
                    .frame(minHeight: 68, maxHeight: 124)
            }
        }
    }

    @ViewBuilder private var result: some View {
        HStack {
            Text("Result").font(.headline)
            if model.generating { ProgressView().controlSize(.small) }
            Spacer()
            if model.mode == .image {
                Button("Save PNG…") { model.saveImage() }.disabled(model.png == nil)
            } else {
                Button("Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(model.answer, forType: .string)
                }.disabled(model.answer.isEmpty)
                Button("Open in Cove…") { model.openDraft() }.disabled(model.answer.isEmpty || model.busy)
                Menu {
                    Button("Save as latest result") { model.saveText() }.disabled(model.answer.isEmpty)
                    Button("Load saved result") { model.restoreText() }
                    Button("Delete saved result…", role: .destructive) { confirmDelete = true }
                } label: { Label("Local storage", systemImage: "externaldrive") }
                    .fixedSize().disabled(model.busy)
                    .confirmationDialog("Delete the saved result on this Mac?", isPresented: $confirmDelete) {
                        Button("Delete", role: .destructive) { model.deleteText() }
                    }
            }
        }
        if let png = model.png, let image = NSImage(data: png) {
            Image(nsImage: image).resizable().interpolation(.none).scaledToFit()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                Text(model.answer.isEmpty ? (model.generating ? "Working…" : "Your result will appear here.") : model.answer)
                    .foregroundStyle(model.answer.isEmpty ? .secondary : .primary)
                    .textSelection(.enabled).lineSpacing(3).frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
