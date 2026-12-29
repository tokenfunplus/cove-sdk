import org.teavm.jso.core.JSPromise;
import org.teavm.jso.json.JSON;

public final class App {
    private static int events;
    private static int subscription;

    public static void main(String[] args) {
        Cove.onRunAsync(text -> switch (text) {
            case "subscribe" -> {
                Cove.registerAction("echo", (argsJSON, complete) ->
                    Cove.sdkVersion().flatThen(ignored -> Cove.sqlDataVersion()).then(version -> {
                        complete.accept("{\"text\":" + version + "}", "", "");
                        return null;
                    }));
                subscription = Cove.onContextChange(context -> events++);
                yield JSPromise.resolve("true");
            }
            case "events" -> JSPromise.resolve(Integer.toString(events));
            case "unsubscribe" -> {
                Cove.offContextChange(subscription);
                yield JSPromise.resolve("true");
            }
            case "model" -> Cove.generate(text).then(Cove::encodeText);
            case "pick-file" -> Cove.openFile().then(file ->
                file == null ? "null" : Cove.encodeText(file.getText()));
            case "pick-image" -> Cove.generateImage("test").then(image ->
                image == null ? "null" : Cove.encodeText(image.getDataUrl()));
            default -> Cove.queryValues("SELECT ? AS message", text).then(JSON::stringify);
        });
    }
}
