# Language SDKs for desktop Mini Apps

Compile your App and its binding together. Java, Kotlin, Python and Dart
produce JavaScript. Go, Swift and Rust produce WebAssembly. Both run inside
Cove's browser sandbox and use the same host SDK, permissions and per-copy
SQLite database. WebAssembly needs a desktop host and preview CLI with
[Cove's packaged module support](https://github.com/tokenfunplus/cove/pull/171).

## Get a binding

From the repository root, run `make package-bindings` and unpack the archive
for your language. For example, `tar -xzf bindings/dist/cove-sdk-go.tgz`
creates `cove-sdk-go/`. Each archive contains source, `bridge.js` and any
language-specific loader. Copy the source into your own build. Only the
author needs the compiler.

Each linked entry point demonstrates both a parameterized SQLite query and
a call to the selected model. Pass `"model"` to run the AI example or any
other input for SQL. The [compile tests][compile-mjs] show the
exact source layout and commands.

| Entry point | Build with | Scripts to load after `bridge.js` |
| --- | --- | --- |
| [Java][app-java] | Compile `Cove.java` with JDK 21, Maven 3.9 and [TeaVM][pom-xml]. Call the emitted `main()`. | The resulting `app.js` |
| [Kotlin][app-kt] | Compile `Cove.kt` with the same tools and the Kotlin profile (`-Pkotlin`). Call the emitted `main()`. | The resulting `app.js` |
| [Go][main-go] | Set the [local module replacement][go-mod] to your unpacked SDK directory. Use Go 1.24+ and `GOOS=js GOARCH=wasm go build -o app.wasm .`. Keep `main` alive. | `wasm_exec.js` from `$(go env GOROOT)/lib/wasm/`, then `go.js` |
| [Swift][app-swift] | Compile `Cove.swift` in the same target with Swift.org 6.3.3 and its matching Embedded WebAssembly SDK. Use the [linker settings][package-swift] and rename the module to `app.wasm`. | `wasm.js` |
| [Python][main-py] | Place `cove.py` beside `main.py`. Run `transcrypt -b -n -od python main.py` with Transcrypt 3.9.4. Package the generated JS modules under `python/`. | `python.js` imports `./python/main.js` |
| [Rust][app-rs] | Declare `mod cove;` beside `cove.rs`. Install the `wasm32-unknown-unknown` target and compile a Rust 2021 `cdylib` to `app.wasm`. | `wasm.js` |
| [Dart][main-dart] | Import `cove.dart` and run `dart compile js --csp --no-source-maps -O2 -o app.js main.dart` with Dart 3.3+. | `app.js` |

Use browser-compatible libraries. TeaVM cannot load JNI libraries and
Transcrypt cannot load CPython extensions. Include required runtime notices
when distributing your App.

## Connect the page

Place `manifest.json`, the entry HTML and the compiled assets in your App
directory. Load classic scripts in order. Cove supplies `/cove-sdk.js`.
The following page excerpt assumes your build produces `app.js`. For other
outputs, substitute the scripts from the table.

```html
<script src="/cove-sdk.js"></script>
<script src="bridge.js"></script>
<script src="app.js"></script>
<script type="module">
  await CoveBridge.ready;
  await cove.sql.migrate([]); // Use your ordered migrations if you have tables.
  const rows = JSON.parse(await CoveBridge.run("Hello"));
  console.log(rows); // With the linked examples, [{message: "Hello"}]
</script>
```

For WebAssembly, put `app.wasm` beside the entry page. The supplied loaders
import `app.wasm?cove-bytes` locally because the sandbox blocks network fetches.
Preview the built folder with `coveapp dev PATH --simulate` for simulated AI.
Use `coveapp validate PATH` and `coveapp pack PATH app.coveapp` for delivery.

## Call the SDK

Register one handler per page. `CoveBridge.run(text)` waits for the host
and the handler, then returns a promise for JSON text. Await it before
starting another run. For AI, declare `ai.generate` in the manifest, call
from a user action and handle denied permission or declined prompt review.

The examples below use `sql = "SELECT ? AS message"` and a string `text`.

| Handler | Query | Generate | Other JSON-compatible calls |
| --- | --- | --- | --- |
| Java · `Cove.onRunAsync` | `Cove.query(sql, new String[]{text}).then(JSON::stringify)` | `Cove.generate(text).then(Cove::encodeText)` | `Cove.call(method, argsJSON)` |
| Kotlin · `Cove.onRunAsync` | `JSON.stringify(Cove.query(sql, arrayOf(text)))` | `Cove.encodeText(Cove.generate(text))` | `Cove.call(method, argsJSON)` |
| Go · `cove.OnRunAsync` | `cove.Query(sql, []any{text}, complete)` | `cove.Generate(text, complete)` | `cove.Call(method, args, complete)` |
| Swift · `func run(_ text: String)` | `await Cove.query(sql, [text])` | `await Cove.generate(text)` | `await Cove.call(method, argsJSON)` |
| Python · `cove.on_run_async` | `await cove.query_async(sql, [text])` | `await cove.generate_async(text)` | `await cove.call_async(method, args)` |
| Rust · `fn run(text: String)` | `cove::query(sql, &[&text], cove::finish)` | `cove::generate(&text, cove::finish)` | `cove::call_detailed(method, args_json, cove::finish_detailed)` |
| Dart · `cove.onRunAsync` | `await cove.queryAsync(sql, [text])` | `await cove.generateAsync(text)` | `await cove.callAsync(method, args)` |

Return JSON text in Java (TeaVM promise) and Kotlin (suspending handler).
In Swift, return a `Cove.Response` inside `Cove.task`. In Python and Dart,
return a JSON-encodable value from an async handler. Go supplies `complete`
per run. In Rust, use the detailed variants to preserve error codes.

Use the [SDK method names][api-md] and positional arguments.
For example, call `sql.query` with `["SELECT ? AS message", ["Hello"]]`.
Pass this array as JSON text for Java, Kotlin, Swift and Rust, or a list
for Go, Python and Dart. Callback handlers must complete once. Check
`error.code` on a rejected run and avoid automatic retries after a timeout.

Call `supports` with `["ai.generate"]` to check availability. The host still
checks permissions at call time. Handle callbacks
(`actions.register`, `ui.onContextChange`), live browser sessions and
binary audio directly in page JavaScript.

Run `make test-bindings` for bridge tests. For compiled tests, run `make install`,
set `COVE_BROWSER_BIN` to your Chrome or Chromium executable, then run
`make test-compiled` with the toolchains above. Use `LANGUAGES=go make test-compiled`
to test a single language.

[compile-mjs]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/compile.mjs
[app-java]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/App.java
[pom-xml]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/pom.xml
[app-kt]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/App.kt
[main-go]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/main.go
[go-mod]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/go.mod
[app-swift]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/App.swift
[package-swift]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/Package.swift
[main-py]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/main.py
[app-rs]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/app.rs
[main-dart]: https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/fixtures/main.dart
[api-md]: https://github.com/tokenfunplus/cove-sdk/blob/main/js/API.md
