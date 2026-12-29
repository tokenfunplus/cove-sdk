mod cove;

fn run(text: String) {
    if text == "model" {
        cove::generate(&text, cove::finish);
    } else {
        cove::query("SELECT ? AS message", &[&text], cove::finish);
    }
}
