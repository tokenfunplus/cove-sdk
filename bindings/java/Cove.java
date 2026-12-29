import java.util.function.Function;
import org.teavm.jso.JSBody;
import org.teavm.jso.JSFunctor;
import org.teavm.jso.JSObject;
import org.teavm.jso.JSProperty;
import org.teavm.jso.core.JSArrayReader;
import org.teavm.jso.core.JSMapLike;
import org.teavm.jso.core.JSPromise;
import org.teavm.jso.json.JSON;

public final class Cove {
    private Cove() {}

    @JSFunctor
    public interface Handler extends JSObject {
        void run(String input);
    }

    /** On failure, resultJSON is empty and errorText contains the message. */
    @JSFunctor
    public interface Done extends JSObject {
        void accept(String resultJSON, String errorText);
    }

    @JSBody(params = "handler", script = "globalThis.CoveBridge.onRun(handler);")
    public static native void onRun(Handler handler);

    /** argsJSON is the JSON array of positional arguments for the given SDK method. */
    @JSBody(params = {"method", "argsJSON", "done"},
            script = "globalThis.CoveBridge.call(method, argsJSON, done);")
    public static native void call(String method, String argsJSON, Done done);

    @JSBody(params = {"resultJSON", "errorText"},
            script = "globalThis.CoveBridge.finish(resultJSON, errorText);")
    public static native void finish(String resultJSON, String errorText);

    @JSBody(params = {"sql", "params"}, script = "return JSON.stringify([sql, params]);")
    private static native String queryArgs(String sql, String[] params);

    @JSBody(params = "prompt", script = "return JSON.stringify([prompt]);")
    private static native String promptArgs(String prompt);

    public static void query(String sql, String[] params, Done done) {
        call("sql.query", queryArgs(sql, params), done);
    }

    public static void generate(String prompt, Done done) {
        call("ai.generate", promptArgs(prompt), done);
    }

    public static final class RequestException extends RuntimeException {
        public final String code;
        private RequestException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    @JSFunctor
    private interface Response extends JSObject {
        void accept(String json, String error, String code);
    }

    @JSBody(params = {"method", "args", "done"},
            script = "globalThis.CoveBridge.call(method, args, done);")
    private static native void request(String method, String args, Response done);

    /** TeaVM promises chain with then/flatThen. The raw call resolves to JSON text. */
    public static JSPromise<String> call(String method, String argsJSON) {
        return new JSPromise<>((resolve, reject) -> request(method, argsJSON, (json, error, code) -> {
            if (error.isEmpty()) resolve.accept(json);
            else reject.accept(new RequestException(code, error));
        }));
    }

    @JSFunctor
    private interface AsyncHandler extends JSObject {
        void start(String input, Response complete);
    }

    @JSBody(params = "handler", script = "globalThis.CoveBridge.onRun(handler);")
    private static native void register(AsyncHandler handler);

    /** Return the JSON to display. Rejected requests end the run with an error. */
    public static void onRunAsync(Function<String, JSPromise<String>> handler) {
        register((input, complete) -> handler.apply(input).then(json -> {
            complete.accept(json, "", "");
            return null;
        }, error -> {
            if (error instanceof RequestException ex) complete.accept("", ex.getMessage(), ex.code);
            else complete.accept("", "App request failed.", "callback_failed");
            return null;
        }));
    }

    @JSBody(params = "text", script = "return JSON.stringify(text);")
    public static native String encodeText(String text);

    @JSBody(params = "json", script = "return JSON.parse(json);")
    private static native String decodeText(String json);

    public static JSPromise<String> generate(String prompt) {
        return call("ai.generate", promptArgs(prompt)).then(Cove::decodeText);
    }

    public static JSPromise<JSArrayReader<JSMapLike<JSObject>>> query(String sql, String[] params) {
        return call("sql.query", queryArgs(sql, params)).then(json -> JSON.parse(json).cast());
    }

    public interface TextFile extends JSObject {
        @JSProperty String getName();
        @JSProperty String getText();
    }

    public interface Image extends JSObject {
        @JSProperty String getMimeType();
        @JSProperty String getDataUrl();
        @JSProperty int getWidth();
        @JSProperty int getHeight();
    }

    /** File and image pickers resolve to null when the user cancels. */
    public static JSPromise<TextFile> openFile() {
        return call("files.open", "[]").then(json -> JSON.parse(json).cast());
    }

    @JSBody(params = "prompt", script = "return JSON.stringify([{prompt: prompt}]);")
    private static native String imageArgs(String prompt);

    public static JSPromise<Image> generateImage(String prompt) {
        return call("images.generate", imageArgs(prompt)).then(json -> JSON.parse(json).cast());
    }

    @JSBody(params = {"text", "language"}, script = "return JSON.stringify([{text: text, language: language}]);")
    private static native String speechArgs(String text, String language);

    @JSBody(params = "json", script = "var value = JSON.parse(json); return !!(value && value.started);")
    private static native boolean started(String json);

    public static JSPromise<Boolean> speak(String text, String language) {
        return call("speech.speak", speechArgs(text, language)).then(Cove::started);
    }
}
