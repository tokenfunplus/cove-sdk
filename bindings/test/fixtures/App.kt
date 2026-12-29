import org.teavm.jso.json.JSON

fun main(args: Array<String>) {
    var events = 0
    var subscription = 0
    Cove.onRunAsync { text ->
        when (text) {
            "subscribe" -> {
                Cove.registerAction("echo") { _, complete ->
                    complete.accept("""{"text":"action-ok"}""", "", "")
                }
                subscription = Cove.onContextChange { events++ }
                "true"
            }
            "events" -> events.toString()
            "unsubscribe" -> {
                Cove.offContextChange(subscription)
                "true"
            }
            "model" -> Cove.encodeText(Cove.generate(text))
            else -> JSON.stringify(Cove.queryValues("SELECT ? AS message", text))
        }
    }
}
