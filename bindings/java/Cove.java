import java.lang.reflect.Array;
import java.util.List;
import java.util.Map;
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
            super(message == null || message.isEmpty() ? "Cove request failed." : message);
            this.code = code == null || code.isEmpty() ? "request_failed" : code;
        }
    }

    @JSFunctor
    public interface Response extends JSObject {
        void accept(String json, String error, String code);
    }

    /** argsJSON contains [input, reviewedOrNull]. Call complete.accept exactly once. */
    @JSFunctor
    public interface ActionHandler extends JSObject {
        void run(String argsJSON, Response complete);
    }

    @JSBody(params = {"name", "handler"}, script = "globalThis.CoveBridge.registerAction(name, handler);")
    public static native void registerAction(String name, ActionHandler handler);

    /** The handler receives the current context as JSON immediately and on each change. */
    @JSBody(params = "handler", script = "return globalThis.CoveBridge.onContextChange(handler);")
    public static native int onContextChange(Handler handler);

    @JSBody(params = "id", script = "globalThis.CoveBridge.offContextChange(id);")
    public static native void offContextChange(int id);

    @JSBody(params = {"method", "args", "done"},
            script = "globalThis.CoveBridge.call(method, args, done);")
    private static native void request(String method, String args, Response done);

    /** TeaVM promises chain with then/flatThen. The raw call resolves to JSON text. */
    public static JSPromise<String> call(String method, String argsJSON) {
        return new JSPromise<>((resolve, reject) -> request(method, argsJSON, (json, error, code) -> {
            if (error.isEmpty() && code.isEmpty()) resolve.accept(json);
            else reject.accept(new RequestException(code, error));
        }));
    }

    /** Encode JSON-compatible positional arguments, including nested arrays and string-keyed maps. */
    public static JSPromise<String> callValues(String method, Object... args) {
        try {
            StringBuilder json = new StringBuilder();
            appendValue(json, args);
            return call(method, json.toString());
        } catch (RequestException error) {
            return JSPromise.reject(error);
        }
    }

    private static void appendValue(StringBuilder out, Object value) {
        if (value == null) {
            out.append("null");
        } else if (value instanceof String text) {
            out.append(encodeText(text));
        } else if (value instanceof Boolean flag) {
            out.append(flag.booleanValue());
        } else if (value instanceof Number number && Double.isFinite(number.doubleValue())) {
            out.append(number.toString());
        } else if (value instanceof Map<?, ?> map) {
            out.append('{');
            boolean first = true;
            for (var entry : map.entrySet()) {
                if (!(entry.getKey() instanceof String key))
                    throw new RequestException("invalid_arguments", "JSON object keys must be strings.");
                if (!first) out.append(',');
                first = false;
                out.append(encodeText(key)).append(':');
                appendValue(out, entry.getValue());
            }
            out.append('}');
        } else if (value instanceof List<?> list) {
            out.append('[');
            boolean first = true;
            for (Object item : list) {
                if (!first) out.append(',');
                first = false;
                appendValue(out, item);
            }
            out.append(']');
        } else if (value.getClass().isArray()) {
            out.append('[');
            int length = Array.getLength(value);
            for (int i = 0; i < length; i++) {
                if (i > 0) out.append(',');
                if (value instanceof byte[] bytes) out.append(bytes[i] & 255);
                else appendValue(out, Array.get(value, i));
            }
            out.append(']');
        } else {
            throw new RequestException("invalid_arguments", "Expected a JSON value with finite numbers.");
        }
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

    public static JSPromise<JSArrayReader<JSMapLike<JSObject>>> queryValues(String sql, Object... params) {
        return callValues("sql.query", sql, params).then(json -> JSON.parse(json).cast());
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

    // Generated by bindings/generate.mjs from js/src/contract.ts.
    public static JSPromise<String> localOrient(java.util.Map<String, ?> options) {
        return callValues("local.orient", options);
    }

    public static JSPromise<String> localUnwarp(java.util.Map<String, ?> options) {
        return callValues("local.unwarp", options);
    }

    public static JSPromise<String> localLayout(java.util.Map<String, ?> options) {
        return callValues("local.layout", options);
    }

    public static JSPromise<String> localTable(java.util.Map<String, ?> options) {
        return callValues("local.table", options);
    }

    public static JSPromise<String> localCutout(java.util.Map<String, ?> options) {
        return callValues("local.cutout", options);
    }

    public static JSPromise<String> localDepth(java.util.Map<String, ?> options) {
        return callValues("local.depth", options);
    }

    public static JSPromise<String> localEmbed(java.util.Map<String, ?> options) {
        return callValues("local.embed", options);
    }

    public static JSPromise<String> localDenoise(java.util.Map<String, ?> options) {
        return callValues("local.denoise", options);
    }

    public static JSPromise<String> localSegments(java.util.Map<String, ?> options) {
        return callValues("local.segments", options);
    }

    public static JSPromise<String> localRerank(java.util.Map<String, ?> options) {
        return callValues("local.rerank", options);
    }

    public static JSPromise<String> version() {
        return callValues("version");
    }

    public static JSPromise<String> sdkVersion() {
        return callValues("sdkVersion");
    }

    public static JSPromise<String> supports(String method) {
        return callValues("supports", method);
    }

    public static JSPromise<String> browserTabsList() {
        return callValues("browser.tabs.list");
    }

    public static JSPromise<String> browserTabsPrepare(java.util.Map<String, ?> options) {
        return callValues("browser.tabs.prepare", options);
    }

    public static JSPromise<String> browserTabsCommit(java.util.Map<String, ?> options) {
        return callValues("browser.tabs.commit", options);
    }

    public static JSPromise<String> browserOpenSource(java.util.Map<String, ?> source) {
        return callValues("browser.openSource", source);
    }

    public static JSPromise<String> browserRequestSession(java.util.Map<String, ?> options) {
        return callValues("browser.requestSession", options);
    }

    public static JSPromise<String> browserPick(String id) {
        return callValues("browser.pick", id);
    }

    public static JSPromise<String> browserNextPage(String id) {
        return callValues("browser.nextPage", id);
    }

    public static JSPromise<String> browserExtend(String id) {
        return callValues("browser.extend", id);
    }

    public static JSPromise<String> browserHighlight(String id, String anchor) {
        return callValues("browser.highlight", id, anchor);
    }

    public static JSPromise<String> browserAnnotate(String id, java.util.List<?> marks) {
        return callValues("browser.annotate", id, marks);
    }

    public static JSPromise<String> browserLocate(String id, String anchor) {
        return callValues("browser.locate", id, anchor);
    }

    public static JSPromise<String> browserClose(String id) {
        return callValues("browser.close", id);
    }

    public static JSPromise<String> uiAcceptBrowserTable(String id) {
        return callValues("ui.acceptBrowserTable", id);
    }

    public static JSPromise<String> uiAcceptBrowserSelection(String id) {
        return callValues("ui.acceptBrowserSelection", id);
    }

    public static JSPromise<String> uiGetContext() {
        return callValues("ui.getContext");
    }

    public static JSPromise<String> uiOpenChromeSetup() {
        return callValues("ui.openChromeSetup");
    }

    public static JSPromise<String> uiRequestExpand() {
        return callValues("ui.requestExpand");
    }

    public static JSPromise<String> uiOpenPanel() {
        return callValues("ui.openPanel");
    }

    public static JSPromise<String> uiReviewContext() {
        return callValues("ui.reviewContext");
    }

    public static JSPromise<String> uiOpenPanelWithDraft(String text) {
        return callValues("ui.openPanelWithDraft", text);
    }

    public static JSPromise<String> uiSetInlineHeight(double height) {
        return callValues("ui.setInlineHeight", height);
    }

    public static JSPromise<String> uiConfirm(java.util.Map<String, ?> options) {
        return callValues("ui.confirm", options);
    }

    public static JSPromise<String> uiToast(String message) {
        return callValues("ui.toast", message);
    }

    public static JSPromise<String> healthReceive() {
        return callValues("health.receive");
    }

    public static JSPromise<String> webReadPage(java.util.Map<String, ?> options) {
        return callValues("web.readPage", options);
    }

    public static JSPromise<String> mediaUsage() {
        return callValues("media.usage");
    }

    public static JSPromise<String> mediaPut(java.util.Map<String, ?> options) {
        return callValues("media.put", options);
    }

    public static JSPromise<String> mediaGet(java.util.Map<String, ?> options) {
        return callValues("media.get", options);
    }

    public static JSPromise<String> mediaRemove(java.util.Map<String, ?> options) {
        return callValues("media.remove", options);
    }

    public static JSPromise<String> mediaSupportsExport(String mimeType) {
        return callValues("media.supportsExport", mimeType);
    }

    public static JSPromise<String> mediaExport(java.util.Map<String, ?> options) {
        return callValues("media.export", options);
    }

    public static JSPromise<String> audioOpen() {
        return callValues("audio.open");
    }

    public static JSPromise<String> audioSave(java.util.Map<String, ?> options) {
        return callValues("audio.save", options);
    }

    public static JSPromise<String> filesOpen() {
        return callValues("files.open");
    }

    public static JSPromise<String> filesSave(java.util.Map<String, ?> options) {
        return callValues("files.save", options);
    }

    public static JSPromise<String> cameraCapture(java.util.Map<String, ?> options) {
        return callValues("camera.capture", options);
    }

    public static JSPromise<String> imagesRecognize(java.util.Map<String, ?> options) {
        return callValues("images.recognize", options);
    }

    public static JSPromise<String> imagesGenerate(java.util.Map<String, ?> options) {
        return callValues("images.generate", options);
    }

    public static JSPromise<String> imagesGeneratePixel(java.util.Map<String, ?> options) {
        return callValues("images.generatePixel", options);
    }

    public static JSPromise<String> imagesClearPixelModel() {
        return callValues("images.clearPixelModel");
    }

    public static JSPromise<String> imagesExtractText(java.util.Map<String, ?> options) {
        return callValues("images.extractText", options);
    }

    public static JSPromise<String> imagesRemoveBackground() {
        return callValues("images.removeBackground");
    }

    public static JSPromise<String> speechSpeak(java.util.Map<String, ?> options) {
        return callValues("speech.speak", options);
    }

    public static JSPromise<String> speechRead(java.util.Map<String, ?> options) {
        return callValues("speech.read", options);
    }

    public static JSPromise<String> speechSetAutoplay(java.util.Map<String, ?> options) {
        return callValues("speech.setAutoplay", options);
    }

    public static JSPromise<String> speechRecord(java.util.Map<String, ?> options) {
        return callValues("speech.record", options);
    }

    public static JSPromise<String> speechStopRecording() {
        return callValues("speech.stopRecording");
    }

    public static JSPromise<String> speechEndCall() {
        return callValues("speech.endCall");
    }

    public static JSPromise<String> speechStop() {
        return callValues("speech.stop");
    }

    public static JSPromise<String> speechTranscribe() {
        return callValues("speech.transcribe");
    }

    public static JSPromise<String> sqlDataVersion() {
        return callValues("sql.dataVersion");
    }

    public static JSPromise<String> sqlQuery(String sql, java.util.List<?> params) {
        return callValues("sql.query", sql, params);
    }

    public static JSPromise<String> sqlExecute(String sql, java.util.List<?> params) {
        return callValues("sql.execute", sql, params);
    }

    public static JSPromise<String> sqlTransaction(java.util.List<?> statements) {
        return callValues("sql.transaction", statements);
    }

    public static JSPromise<String> sqlMigrate(java.util.List<?> steps) {
        return callValues("sql.migrate", steps);
    }

    public static JSPromise<String> aiGenerate(String prompt, java.util.Map<String, ?> options) {
        return callValues("ai.generate", prompt, options);
    }

    public static JSPromise<String> aiGenerateLocal(String prompt) {
        return callValues("ai.generateLocal", prompt);
    }

    public static JSPromise<String> aiCancel() {
        return callValues("ai.cancel");
    }

    public static JSPromise<String> chatAddToDraft(String text) {
        return callValues("chat.addToDraft", text);
    }

    public static JSPromise<String> chatUpdateReply(String text, String label, java.util.Map<String, ?> options) {
        return callValues("chat.updateReply", text, label, options);
    }

    public static JSPromise<String> actionsThumbnailLimits() {
        return callValues("actions.thumbnailLimits");
    }
}
