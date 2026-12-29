import org.teavm.jso.JSBody
import org.teavm.jso.JSFunctor
import org.teavm.jso.JSObject
import org.teavm.jso.JSProperty
import org.teavm.jso.core.JSArrayReader
import org.teavm.jso.core.JSMapLike
import org.teavm.jso.json.JSON
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.startCoroutine
import kotlin.coroutines.suspendCoroutine

object Cove {
    @JSFunctor
    fun interface Handler : JSObject {
        fun run(input: String)
    }

    /** On failure, resultJSON is empty and errorText contains the message. */
    @JSFunctor
    fun interface Done : JSObject {
        fun accept(resultJSON: String, errorText: String)
    }

    @JvmStatic
    @JSBody(params = ["handler"], script = "globalThis.CoveBridge.onRun(handler);")
    external fun onRun(handler: Handler)

    /** argsJSON is the JSON array of positional arguments for the given SDK method. */
    @JvmStatic
    @JSBody(params = ["method", "argsJSON", "done"],
        script = "globalThis.CoveBridge.call(method, argsJSON, done);")
    external fun call(method: String, argsJSON: String, done: Done)

    @JvmStatic
    @JSBody(params = ["resultJSON", "errorText"],
        script = "globalThis.CoveBridge.finish(resultJSON, errorText);")
    external fun finish(resultJSON: String, errorText: String)

    @JvmStatic
    @JSBody(params = ["sql", "params"], script = "return JSON.stringify([sql, params]);")
    private external fun queryArgs(sql: String, params: Array<String>): String

    @JvmStatic
    @JSBody(params = ["prompt"], script = "return JSON.stringify([prompt]);")
    private external fun promptArgs(prompt: String): String

    fun query(sql: String, params: Array<String>, done: Done) =
        call("sql.query", queryArgs(sql, params), done)

    fun generate(prompt: String, done: Done) =
        call("ai.generate", promptArgs(prompt), done)

    class RequestException(val code: String, message: String) : RuntimeException(message)

    @JSFunctor
    fun interface Response : JSObject {
        fun accept(json: String, error: String, code: String)
    }

    /** argsJSON contains [input, reviewedOrNull]. Call complete.accept exactly once. */
    @JSFunctor
    fun interface ActionHandler : JSObject {
        fun run(argsJSON: String, complete: Response)
    }

    @JvmStatic
    @JSBody(params = ["name", "handler"], script = "globalThis.CoveBridge.registerAction(name, handler);")
    external fun registerAction(name: String, handler: ActionHandler)

    /** The handler receives the current context as JSON immediately and on each change. */
    @JvmStatic
    @JSBody(params = ["handler"], script = "return globalThis.CoveBridge.onContextChange(handler);")
    external fun onContextChange(handler: Handler): Int

    @JvmStatic
    @JSBody(params = ["id"], script = "globalThis.CoveBridge.offContextChange(id);")
    external fun offContextChange(id: Int)

    @JvmStatic
    @JSBody(params = ["method", "args", "done"],
        script = "globalThis.CoveBridge.call(method, args, done);")
    private external fun request(method: String, args: String, done: Response)

    @JSFunctor
    private fun interface AsyncHandler : JSObject {
        fun start(input: String, complete: Response)
    }

    @JvmStatic
    @JSBody(params = ["handler"], script = "globalThis.CoveBridge.onRun(handler);")
    private external fun register(handler: AsyncHandler)

    /** Launch one suspending handler for each input. Return the JSON to display. */
    fun onRunAsync(handler: suspend (String) -> String) = register { input, complete ->
        handler.startCoroutine(input, object : Continuation<String> {
            override val context = EmptyCoroutineContext
            override fun resumeWith(result: Result<String>) {
                result.fold({ complete.accept(it, "", "") }, {
                    val code = (it as? RequestException)?.code ?: "callback_failed"
                    complete.accept("", it.message?.takeIf { message -> message.isNotEmpty() } ?: "App request failed.", code)
                })
            }
        })
    }

    /** Raw calls return JSON. Typed helpers below return decoded values. */
    suspend fun call(method: String, argsJSON: String): String = suspendCoroutine { continuation ->
        request(method, argsJSON) { json, error, code ->
            if (error.isEmpty() && code.isEmpty()) continuation.resume(json)
            else continuation.resumeWithException(RequestException(
                code.ifEmpty { "request_failed" }, error.ifEmpty { "Cove request failed." }
            ))
        }
    }

    /** Encode JSON-compatible positional arguments, including nested arrays and string-keyed maps. */
    suspend fun callValues(method: String, vararg args: Any?): String = call(method, encodeValue(args))

    private fun encodeValue(value: Any?): String = when (value) {
        null -> "null"
        is String -> encodeText(value)
        is Boolean -> value.toString()
        is Number -> {
            if (!value.toDouble().isFinite()) throw RequestException("invalid_arguments", "Expected a finite number.")
            value.toString()
        }
        is Map<*, *> -> value.entries.joinToString(",", "{", "}") { (key, item) ->
            if (key !is String) throw RequestException("invalid_arguments", "JSON object keys must be strings.")
            encodeText(key) + ":" + encodeValue(item)
        }
        is List<*> -> value.joinToString(",", "[", "]") { encodeValue(it) }
        is Array<*> -> value.joinToString(",", "[", "]") { encodeValue(it) }
        is ByteArray -> value.joinToString(",", "[", "]") { (it.toInt() and 255).toString() }
        is ShortArray -> encodeValue(value.asList())
        is IntArray -> encodeValue(value.asList())
        is LongArray -> encodeValue(value.asList())
        is FloatArray -> encodeValue(value.asList())
        is DoubleArray -> encodeValue(value.asList())
        is BooleanArray -> encodeValue(value.asList())
        else -> throw RequestException("invalid_arguments", "Expected a JSON value.")
    }

    @JvmStatic
    @JSBody(params = ["json"], script = "return JSON.parse(json);")
    private external fun decodeText(json: String): String

    @JvmStatic
    @JSBody(params = ["text"], script = "return JSON.stringify(text);")
    external fun encodeText(text: String): String

    suspend fun generate(prompt: String): String =
        decodeText(call("ai.generate", promptArgs(prompt)))

    suspend fun query(sql: String, params: Array<String>): JSArrayReader<JSMapLike<JSObject>> =
        JSON.parse(call("sql.query", queryArgs(sql, params))).cast()

    suspend fun queryValues(sql: String, vararg params: Any?): JSArrayReader<JSMapLike<JSObject>> =
        JSON.parse(callValues("sql.query", sql, params)).cast()

    interface TextFile : JSObject {
        @get:JSProperty val name: String
        @get:JSProperty val text: String
    }

    interface Image : JSObject {
        @get:JSProperty val mimeType: String
        @get:JSProperty val dataUrl: String
        @get:JSProperty val width: Int
        @get:JSProperty val height: Int
    }

    suspend fun openFile(): TextFile? = JSON.parse(call("files.open", "[]"))?.cast()

    @JvmStatic
    @JSBody(params = ["prompt"], script = "return JSON.stringify([{prompt: prompt}]);")
    private external fun imageArgs(prompt: String): String

    suspend fun generateImage(prompt: String): Image? =
        JSON.parse(call("images.generate", imageArgs(prompt)))?.cast()

    @JvmStatic
    @JSBody(params = ["text", "language"], script = "return JSON.stringify([{text: text, language: language}]);")
    private external fun speechArgs(text: String, language: String): String

    @JvmStatic
    @JSBody(params = ["json"], script = "var value = JSON.parse(json); return !!(value && value.started);")
    private external fun started(json: String): Boolean

    suspend fun speak(text: String, language: String): Boolean =
        started(call("speech.speak", speechArgs(text, language)))

    // Generated by bindings/generate.mjs from js/src/contract.ts.
    suspend fun localOrient(options: Map<String, Any?>? = null): String =
        callValues("local.orient", options)

    suspend fun localUnwarp(options: Map<String, Any?>? = null): String =
        callValues("local.unwarp", options)

    suspend fun localLayout(options: Map<String, Any?>? = null): String =
        callValues("local.layout", options)

    suspend fun localTable(options: Map<String, Any?>? = null): String =
        callValues("local.table", options)

    suspend fun localCutout(options: Map<String, Any?>? = null): String =
        callValues("local.cutout", options)

    suspend fun localDepth(options: Map<String, Any?>? = null): String =
        callValues("local.depth", options)

    suspend fun localEmbed(options: Map<String, Any?>? = null): String =
        callValues("local.embed", options)

    suspend fun localDenoise(options: Map<String, Any?>? = null): String =
        callValues("local.denoise", options)

    suspend fun localSegments(options: Map<String, Any?>? = null): String =
        callValues("local.segments", options)

    suspend fun localRerank(options: Map<String, Any?>): String =
        callValues("local.rerank", options)

    suspend fun version(): String =
        callValues("version")

    suspend fun sdkVersion(): String =
        callValues("sdkVersion")

    suspend fun supports(method: String): String =
        callValues("supports", method)

    suspend fun browserTabsList(): String =
        callValues("browser.tabs.list")

    suspend fun browserTabsPrepare(options: Map<String, Any?>): String =
        callValues("browser.tabs.prepare", options)

    suspend fun browserTabsCommit(options: Map<String, Any?>): String =
        callValues("browser.tabs.commit", options)

    suspend fun browserOpenSource(source: Map<String, Any?>): String =
        callValues("browser.openSource", source)

    suspend fun browserRequestSession(options: Map<String, Any?>): String =
        callValues("browser.requestSession", options)

    suspend fun browserPick(id: String): String =
        callValues("browser.pick", id)

    suspend fun browserNextPage(id: String): String =
        callValues("browser.nextPage", id)

    suspend fun browserExtend(id: String): String =
        callValues("browser.extend", id)

    suspend fun browserHighlight(id: String, anchor: String?): String =
        callValues("browser.highlight", id, anchor)

    suspend fun browserAnnotate(id: String, marks: List<Any?>): String =
        callValues("browser.annotate", id, marks)

    suspend fun browserLocate(id: String, anchor: String): String =
        callValues("browser.locate", id, anchor)

    suspend fun browserClose(id: String): String =
        callValues("browser.close", id)

    suspend fun uiAcceptBrowserTable(id: String): String =
        callValues("ui.acceptBrowserTable", id)

    suspend fun uiAcceptBrowserSelection(id: String): String =
        callValues("ui.acceptBrowserSelection", id)

    suspend fun uiGetContext(): String =
        callValues("ui.getContext")

    suspend fun uiOpenChromeSetup(): String =
        callValues("ui.openChromeSetup")

    suspend fun uiRequestExpand(): String =
        callValues("ui.requestExpand")

    suspend fun uiOpenPanel(): String =
        callValues("ui.openPanel")

    suspend fun uiReviewContext(): String =
        callValues("ui.reviewContext")

    suspend fun uiOpenPanelWithDraft(text: String): String =
        callValues("ui.openPanelWithDraft", text)

    suspend fun uiSetInlineHeight(height: Double): String =
        callValues("ui.setInlineHeight", height)

    suspend fun uiConfirm(options: Map<String, Any?>): String =
        callValues("ui.confirm", options)

    suspend fun uiToast(message: String): String =
        callValues("ui.toast", message)

    suspend fun healthReceive(): String =
        callValues("health.receive")

    suspend fun webReadPage(options: Map<String, Any?>): String =
        callValues("web.readPage", options)

    suspend fun mediaUsage(): String =
        callValues("media.usage")

    suspend fun mediaPut(options: Map<String, Any?>): String =
        callValues("media.put", options)

    suspend fun mediaGet(options: Map<String, Any?>): String =
        callValues("media.get", options)

    suspend fun mediaRemove(options: Map<String, Any?>): String =
        callValues("media.remove", options)

    suspend fun mediaSupportsExport(mimeType: String): String =
        callValues("media.supportsExport", mimeType)

    suspend fun mediaExport(options: Map<String, Any?>): String =
        callValues("media.export", options)

    suspend fun audioOpen(): String =
        callValues("audio.open")

    suspend fun audioSave(options: Map<String, Any?>): String =
        callValues("audio.save", options)

    suspend fun filesOpen(): String =
        callValues("files.open")

    suspend fun filesSave(options: Map<String, Any?>): String =
        callValues("files.save", options)

    suspend fun cameraCapture(options: Map<String, Any?>? = null): String =
        callValues("camera.capture", options)

    suspend fun imagesRecognize(options: Map<String, Any?>): String =
        callValues("images.recognize", options)

    suspend fun imagesGenerate(options: Map<String, Any?>): String =
        callValues("images.generate", options)

    suspend fun imagesGeneratePixel(options: Map<String, Any?>): String =
        callValues("images.generatePixel", options)

    suspend fun imagesClearPixelModel(): String =
        callValues("images.clearPixelModel")

    suspend fun imagesExtractText(options: Map<String, Any?>? = null): String =
        callValues("images.extractText", options)

    suspend fun imagesRemoveBackground(): String =
        callValues("images.removeBackground")

    suspend fun speechSpeak(options: Map<String, Any?>): String =
        callValues("speech.speak", options)

    suspend fun speechRead(options: Map<String, Any?>): String =
        callValues("speech.read", options)

    suspend fun speechSetAutoplay(options: Map<String, Any?>): String =
        callValues("speech.setAutoplay", options)

    suspend fun speechRecord(options: Map<String, Any?>? = null): String =
        callValues("speech.record", options)

    suspend fun speechStopRecording(): String =
        callValues("speech.stopRecording")

    suspend fun speechEndCall(): String =
        callValues("speech.endCall")

    suspend fun speechStop(): String =
        callValues("speech.stop")

    suspend fun speechTranscribe(): String =
        callValues("speech.transcribe")

    suspend fun sqlDataVersion(): String =
        callValues("sql.dataVersion")

    suspend fun sqlQuery(sql: String, params: List<Any?>? = null): String =
        callValues("sql.query", sql, params)

    suspend fun sqlExecute(sql: String, params: List<Any?>? = null): String =
        callValues("sql.execute", sql, params)

    suspend fun sqlTransaction(statements: List<Any?>): String =
        callValues("sql.transaction", statements)

    suspend fun sqlMigrate(steps: List<Any?>): String =
        callValues("sql.migrate", steps)

    suspend fun aiGenerate(prompt: String, options: Map<String, Any?>? = null): String =
        callValues("ai.generate", prompt, options)

    suspend fun aiGenerateLocal(prompt: String): String =
        callValues("ai.generateLocal", prompt)

    suspend fun aiCancel(): String =
        callValues("ai.cancel")

    suspend fun chatAddToDraft(text: String): String =
        callValues("chat.addToDraft", text)

    suspend fun chatUpdateReply(text: String, label: String? = null, options: Map<String, Any?>? = null): String =
        callValues("chat.updateReply", text, label, options)

    suspend fun actionsThumbnailLimits(): String =
        callValues("actions.thumbnailLimits")
}
