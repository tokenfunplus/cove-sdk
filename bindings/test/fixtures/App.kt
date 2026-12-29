import org.teavm.jso.json.JSON

fun main(args: Array<String>) {
    Cove.onRunAsync { text ->
        if (text == "model") Cove.encodeText(Cove.generate(text))
        else JSON.stringify(Cove.query("SELECT ? AS message", arrayOf(text)))
    }
}
