# Language SDKs for desktop Mini Apps

Compile your App and its binding together. Java, Kotlin, Python and Dart
produce JavaScript. Go, Swift and Rust produce WebAssembly. Both run inside
Cove's browser sandbox and use the same host SDK, permissions and per-copy
SQLite database. Each binding covers the [72 SDK methods][api-md] in
`1.26.0-dev`. The host version, surface and grants determine which methods
an App can use. WebAssembly needs a desktop host and preview CLI with
[Cove's packaged module support](https://github.com/tokenfunplus/cove/pull/171).

## Get a binding

From the repository root, build the archives, verify their SHA-256 checksums
and extract your language. For example, these commands extract Go.

```sh
make install
make package-bindings
(cd bindings/dist && shasum -a 256 -c SHA256SUMS)
tar -xzf bindings/dist/cove-sdk-go.tgz
```

Each `cove-sdk-<language>/` directory includes source, `bridge.js` and the
required SDK loaders. Copy the source into your own build. Only the author
needs the compiler. The linked entry points run a parameterized query for
`"Hello"` and call the selected model for `"model"`. The [compile tests][compile-mjs]
show the exact source layout and commands.

| Entry point | Build with | Scripts to load after `bridge.js` |
| --- | --- | --- |
| [Java][app-java] | Compile `Cove.java` with JDK 21, Maven 3.9 and [TeaVM][pom-xml]. Call the emitted `main()`. | The resulting `app.js` |
| [Kotlin][app-kt] | Compile `Cove.kt` with the same tools and the Kotlin profile (`-Pkotlin`). Call the emitted `main()`. | The resulting `app.js` |
| [Go][main-go] | Set the [local module replacement][go-mod] to your unpacked SDK directory. Use Go 1.24+ and `GOOS=js GOARCH=wasm go build -o app.wasm .`. Keep `main` alive. | `wasm_exec.js` from `$(go env GOROOT)/lib/wasm/`, then `go.js` |
| [Swift][app-swift] | Compile `Cove.swift` in the same target with Swift.org 6.3.3 and its matching Embedded WebAssembly SDK. Use the [linker settings][package-swift] and rename the module to `app.wasm`. | `wasm.js` |
| [Python][main-py] | Place `cove.py` beside `main.py`. Run `transcrypt -b -n -od python main.py` with Transcrypt 3.9.4 on Python 3.12. Package the generated JS modules under `python/`. | `python.js` imports `./python/main.js` |
| [Rust][app-rs] | Declare `mod cove;` beside `cove.rs`. Install the `wasm32-unknown-unknown` target and compile a Rust 2021 `cdylib` to `app.wasm`. | `wasm.js` |
| [Dart][main-dart] | Import `cove.dart` and run `dart compile js --csp --no-source-maps -O2 -o app.js main.dart` with Dart 3.3+. | `app.js` |

Compile outside the App directory. For Python, copy only the generated
`*.js` modules into `python/`, preserving subdirectories. Leave
`python/main.project` in the build directory. For Dart, copy only `app.js`
and leave `app.js.deps` behind. Cove rejects these compiler metadata files
during validation.

Use browser-compatible libraries. TeaVM cannot load JNI libraries and
Transcrypt cannot load CPython extensions. Include required runtime notices
when distributing your App.

## Connect the page

Place `manifest.json`, the entry HTML and the compiled assets in your App
directory. Load the scripts in order. Cove supplies `/cove-sdk.js`.
Replace `app.js` with the scripts listed above for your language.

```html
<script src="/cove-sdk.js"></script>
<script src="bridge.js"></script>
<script src="app.js"></script>
<script type="module" src="page.js"></script>
```

In `page.js`, wait for both the host and the App's run handler.

```js
await CoveBridge.ready;
await cove.sql.migrate([]); // Supply ordered migrations if you have tables.
const rows = JSON.parse(await CoveBridge.run("Hello"));
console.log(rows); // With the linked examples, [{message: "Hello"}]
```

For WebAssembly, put `app.wasm` beside the entry page. The supplied loaders
import `app.wasm?cove-bytes` locally because the sandbox blocks network fetches.
Preview the built folder with `coveapp dev PATH --simulate` for simulated AI.
Use `coveapp validate PATH` and `coveapp pack PATH app.coveapp` for delivery.

## Call the SDK

Each binding provides 70 generated wrappers, two event APIs and calls for
`supports`, `version`, `sdkVersion` and `actions.thumbnailLimits`.
For AI, check support for `ai.generate`, declare it in the manifest and
start generation from a user action. The host may require review.
Choose a role from `ui.getContext().modelRoles` when available or omit it
to use the selected target.

These generated calls use `sql = "SELECT ? AS message"` and strings
`text` and `role`. The linked examples also show shorter convenience methods.

| Language | SQLite | AI with a role |
| --- | --- | --- |
| Java | `Cove.sqlQuery(sql, java.util.List.of(text))` | `Cove.aiGenerate(text, java.util.Map.of("role", role))` |
| Kotlin | `Cove.sqlQuery(sql, listOf(text))` | `Cove.aiGenerate(text, mapOf("role" to role))` |
| Go | `cove.SQLQuery(sql, []any{text}, complete)` | `cove.AIGenerate(text, map[string]any{"role": role}, complete)` |
| Swift | `await Cove.sqlQuery(sql, [.text(text)])` | `await Cove.aiGenerate(text, ["role": .text(role)])` |
| Python | `await cove.sql_query(sql, [text])` | `await cove.ai_generate(text, {"role": role})` |
| Rust | `cove::sql_query(sql, Some(&[cove::Value::Text(&text)]), cove::finish_detailed)` | `cove::ai_generate(&text, Some(&[("role", cove::Value::Text(&role))]), cove::finish_detailed)` |
| Dart | `await cove.sqlQuery(sql, [text])` | `await cove.aiGenerate(text, {'role': role})` |

Use string-keyed maps and lists for nested arguments, or `Cove.Value` in
Swift and `cove::Value` in Rust. Kotlin, Swift, Python and Dart allow
omitting trailing optional arguments. Supply `null` in Java, `nil` in Go
or `None` in Rust for unused optional arguments. Go takes a `*string` for
the optional `chat.updateReply` label. Rust takes `Option<&str>`.

| Run handler | Generic call | Generated result or error |
| --- | --- | --- |
| Java · `Cove.onRunAsync` | `Cove.call(method, argsJSON)` | TeaVM promise for JSON text or `Cove.RequestException` |
| Kotlin · `Cove.onRunAsync` | `Cove.call(method, argsJSON)` | Suspending call returning JSON text or throwing `Cove.RequestException` |
| Go · `cove.OnRunScoped` | `run.Call(method, args, complete)` | `json.RawMessage` and `error`, including `*cove.SDKError` |
| Swift · `func run(_ text: String)` | `await Cove.call(method, argsJSON)` | Return `Cove.Response` inside `Cove.task` with JSON text or `Cove.SDKError` |
| Python · `cove.on_run_async` | `await cove.call_async(method, args)` | Decoded value or `cove.CoveError` |
| Rust · `fn run(text: String)` | `cove::call_detailed(method, args_json, cove::finish_detailed)` | `cove::Response` with JSON text or `cove::CoveError` |
| Dart · `cove.onRunAsync` | `await cove.callAsync(method, args)` | Decoded value or `cove.RequestException` |

Generic calls take a method name and an argument array, such as `supports`
with `["ai.generate"]`. Pass JSON text for Java, Kotlin, Swift and Rust,
or a list for Go, Python and Dart.
Register one run handler per page. Await each `CoveBridge.run(text)` before
starting another or it rejects with `busy`. Check `error.code` on rejection.
A picker can return `null` on cancellation. Check saved state before retrying
a timed-out write. For `tab_commit_unknown`, refresh the tab list first.

## Events, browser sessions and binary data

- Declare actions in the manifest. Call `registerAction` once per name.
  Python and Dart async handlers receive input and a nullable reviewed
  selection as separate values. Other bindings receive the JSON pair
  `[input, reviewedOrNull]`. Return or complete once with a result such as
  `{"text":"Saved"}`.
- `onContextChange` delivers the initial context during registration. Keep
  the subscription ID for `offContextChange`. Swift and Rust deliver JSON
  `[context]`. Python and Rust use `register_action`, `on_context_change`
  and `off_context_change`. In Go, use `RegisterAction` and retain the
  stop function returned by `OnContextChange`.
- `browser.requestSession` returns `{id, domain}` or `null`. Pass the ID to
  `browser.pick`, `browser.extend` and related methods. Call `browser.close`
  with that ID when finished.
- For `audio.save` bytes, camera `backdrop` and `reference.pixels`, pass
  an array of integers from 0 to 255 or a Base64 string. `audio.open`
  returns bytes as an integer array. Use WAV bytes for audio export and
  RGBA pixels for the camera options.

## Maintain the bindings

After `make install`, edit [the SDK contract][contract] and run
`make generate-bindings` to refresh the generated blocks. `make check`
checks for drift. Run `make test-bindings` for bridge tests. With the
toolchains above and `COVE_BROWSER_BIN` set to a Chrome or Chromium
executable, run `make test-compiled` for all seven languages or
`LANGUAGES=go make test-compiled` for one. The compiled tests simulate host
responses.

[contract]: https://github.com/tokenfunplus/cove-sdk/blob/main/js/src/contract.ts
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
