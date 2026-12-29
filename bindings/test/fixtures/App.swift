func run(_ text: String) {
    Cove.task {
        if text == "model" { return await Cove.generate(text) }
        return await Cove.query("SELECT ? AS message", [text])
    }
}
