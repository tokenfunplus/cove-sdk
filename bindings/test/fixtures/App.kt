import org.teavm.jso.json.JSON

fun main(args: Array<String>) {
    var events = 0
    var subscription = 0
    Cove.onRunAsync { text ->
        when (text) {
            "subscribe" -> {
                Cove.registerAction("echo") { _, complete ->
                    Cove.call("sdkVersion", "[]") { _, _ ->
                        Cove.call("sql.dataVersion", "[]") { version, error ->
                            complete.accept("""{"text":$version}""", error, "")
                        }
                    }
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
