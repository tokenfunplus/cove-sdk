import org.teavm.jso.json.JSON;

public final class App {
    public static void main(String[] args) {
        Cove.onRunAsync(text -> switch (text) {
            case "model" -> Cove.generate(text).then(Cove::encodeText);
            case "pick-file" -> Cove.openFile().then(file ->
                file == null ? "null" : Cove.encodeText(file.getText()));
            case "pick-image" -> Cove.generateImage("test").then(image ->
                image == null ? "null" : Cove.encodeText(image.getDataUrl()));
            default -> Cove.query("SELECT ? AS message", new String[]{text}).then(JSON::stringify);
        });
    }
}
