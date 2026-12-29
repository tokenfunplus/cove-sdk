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
    private fun interface Response : JSObject {
        fun accept(json: String, error: String, code: String)
    }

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
                    complete.accept("", it.message ?: "App request failed.", code)
                })
            }
        })
    }

    /** Raw calls return JSON. Typed helpers below return decoded values. */
    suspend fun call(method: String, argsJSON: String): String = suspendCoroutine { continuation ->
        request(method, argsJSON) { json, error, code ->
            if (error.isEmpty()) continuation.resume(json)
            else continuation.resumeWithException(RequestException(code, error))
        }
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
}
