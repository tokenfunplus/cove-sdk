# Cove SDK

Build [standalone desktop apps](#desktop-apps) that use Cove on the same Mac,
or build Mini Apps that run inside Cove. The JavaScript SDK lets a Mini App use the
host's local models, per-copy SQLite database, reviewed device tools and Chat
drafts. The host owns permissions, model selection and storage.

**[SDK documentation](https://tokenfunplus.github.io/cove-sdk/)** ·
[简体中文](https://tokenfunplus.github.io/cove-sdk/zh/) ·
[日本語](https://tokenfunplus.github.io/cove-sdk/ja/) ·
[Español](https://tokenfunplus.github.io/cove-sdk/es/)

| Start here | What you get |
| --- | --- |
| [Build with Cove](https://www.hicove.io/build) | Explore Mini App development on the Cove website |
| [create-cove-app](create-cove-app/README.md) | Create a project, run a browser mock and pack a Mini App |
| [JavaScript quick start](js/README.md) | An ESM package with TypeScript declarations and a standalone mock |
| [Language SDKs](bindings/README.md) | Source bindings for Java, Kotlin, Go, Swift, Python, Rust and Dart Mini Apps |
| [API reference](js/API.md) | Signatures, grants and return types for 72 methods in 15 groups |
| [Brief](examples/js/brief) | A working Mini App that summarizes notes locally and adds reviewed text to Chat |
| [Translator](examples/js/translator) | A minimal local AI example with language selection, cancellation and an offline sample |
| [Release guide](RELEASING.md) | Versioning, verification and the Cove integration procedure |

## Desktop apps

Keep a build of Cove with **Settings → General → Desktop apps** running on
the same Mac. Install a local model under **On this Mac**. Name a connection,
enable just the tools the app needs and enter the code in a trusted client.
The name is a label. The first client to redeem the code gets access.

| Client | Start from this checkout |
| --- | --- |
| [Swift](Sources/CoveSDK) | Add this directory as a local Swift package and import `CoveSDK`. Run `make build-desktop` for the [Local Draft](examples/swift/LocalDraft) app. |
| [Python 3.9+](python) | In a virtual environment, run `python -m pip install ./python`, then `cove-desktop generate` or [read and summarize](examples/python/read_and_summarize.py) with OCR enabled. |
| [Node.js / TypeScript](js/src/desktop.ts) | Run `make install build`. Install the local `js` package in the consuming project. Import `Cove` from `@tokenfunplus/cove-sdk/desktop` in the native process. |
| [Rust](rust) | Add the local crate with `cargo add --path /path/to/cove-sdk/rust`. Use `cove_desktop::AsyncCove::connect(&code).await` in async code or `cove_desktop::Cove::connect(&code)` on a worker thread. |
| [Tauri](examples/desktop/tauri) | Run `make tauri` with Cargo. Connect once, choose a local text model and stream drafts through the async Rust SDK. Stop restores the last complete draft. If quitting fails to release access, retry or revoke it in Cove before choosing Quit anyway. No Node.js runtime is needed. |
| [Electron](examples/desktop/electron) | Run `make install`, then `make electron`. This demo uses the first ready text model and disconnects after each draft. |

Codes are single-use and expire after five minutes. A connection lasts up
to twelve hours or until revoked or Cove restarts. Keep the code and bearer
out of logs and storage. Each CLI invocation uses a new code. Run
`cove-desktop --help` for file formats and commands. For multiple calls,
keep the client returned by `Cove.connect` and disconnect when finished.
Current clients automatically confirm pairing. Cove releases unconfirmed
reservations after 30 seconds. Legacy clients and hosts can still pair in
one step. After revocation or disconnect, create a new client. If disconnect
fails, the old client can only retry disconnection. If pairing reports
`revocationUnconfirmed` (`revocation_unconfirmed` in Python), revoke the
connection in Cove under Settings → General → Desktop apps.

A connection can run one operation at a time. Streaming updates contain the
whole answer so far. Cancel the Swift task, call `cancel()` in Rust or Python, or pass
an `AbortSignal` in Node.js. In Rust, pass a `CancellationToken` to
`connect_with_cancel` to cancel pairing or the entire session. To cancel just
one operation, pass a separate token to its `_with_cancel` method, such as
`models_with_cancel` or `generate_stream_with_cancel`. Call
`disconnect()` to release a paired session. Use `tools()` to discover grants and installed
models for OCR, transcription, image generation and single-document search.
These tools process only app-supplied data. Pairing grants no access to chat
history or the document library. App storage is unencrypted and survives
revocation. Only open a Quick Panel draft after user review.

Use Node.js 24, pnpm 10, Python 3.9+, Swift 6 and Rust with Cargo on macOS
for `make test-desktop`. This includes `make test-conformance`, which runs
the four clients against the same [v1 protocol](protocol/desktop-v1.json),
[schema](protocol/desktop-v1.schema.json), [error mappings](protocol/errors.json)
and [test cases](protocol/fixtures/cases.json). Set `COVE_BINARY` to the
path of a built `cove-local-service` to test the host in a temporary data
directory as well. With uv installed,
`make package-desktop` builds local app bundles in `.build/` and a wheel and
standalone Python CLI in `python/dist/`. Run `npm pack` in `js/` for the
Node.js package. Archives under `bindings/` target the Mini App runtime.

## Create a Mini App

From the SDK checkout, use Node.js 24.22.1, pnpm 10.11.0 and Make.
The `@tokenfunplus/create-cove-app` CLI bundles `@tokenfunplus/cove-sdk`
and installs TypeScript and esbuild with npm.

```sh
make install
make release
node create-cove-app/cli.mjs ../my-app --publisher my-team
cd ../my-app
npm run dev
```

Choose **Try a sample** in the browser mock. Use `--template brief` when
creating the project to start with summarization and Chat drafts instead.
Inside either project, `npm run preview` opens the Cove sandbox and
`npm run pack` produces a validated archive. See the
[CLI guide](create-cove-app/README.md) to use the tarball without a checkout.

## Try Brief

Use Node.js 24.22.1, pnpm 10.11.0 and Make. From the repository root run

```sh
make install
make build
```

Open `js/dist/demo/index.html` in a browser. Choose **Use sample notes**,
then **Summarize**. Edit the result and add it to the mock draft. The mock
uses a deterministic text transformation and works without a model.

For a sandboxed preview, use the Cove developer CLI.

```sh
coveapp validate js/dist/brief
coveapp dev js/dist/brief --simulate
```

The preview labels simulated output. For real inference, supply a loopback
model endpoint as described in the [quick start](js/README.md). To install
the App in Cove, run `coveapp pack js/dist/brief brief.coveapp` and open
the archive in Cove. Grant text generation and Chat draft access, then choose
a managed on-device model in App settings.

## Try Translator

After `make build`, open `js/dist/translator-demo/index.html`, click
**Try a sample**, choose a language and select **Translate**. This offline
demo uses a fixed phrasebook. The [App code](examples/js/translator/app.ts)
waits for the SDK, checks method support and calls `ai.generateLocal`.
The [manifest](examples/js/translator/manifest.json) requests only
`ai.generate`. The [mock](examples/js/translator/demo.ts) stays out of the
installable App.

```sh
coveapp validate js/dist/translator
coveapp pack js/dist/translator translator.coveapp
```

Install the archive in Cove, grant text generation and select a managed
on-device model for arbitrary input. The App never switches to an external
model if local generation is unavailable.

## Build the documentation

Run `make docs` with Node.js 24 and pnpm 10.11.0. Open `docs/dist/index.html`
or serve `docs/dist/` locally. The site uses relative links and includes all
fonts, icons and search indexes. Keep generated files out of Git.

Edit the guides in `docs/content/{en,zh,ja,es}.md`. Each page starts with
`# page-id Title` and each section with `## anchor Heading`. Keep the IDs
and order consistent across languages. Share examples in `snippets.md`
using `{{name}}`. The build reads signatures from `js/src/contract.ts`
and checks translations, section IDs and internal links. In `api.txt`,
use one row per group or member with fields separated by ` | ` in the
order key, English, Simplified Chinese, Japanese and Spanish.

For GitHub Pages, choose **GitHub Actions** under **Settings → Pages → Build
and deployment**. The SDK documentation workflow checks relevant pull
requests and deploys changes on `main`. It can also run manually from
`main`. Only the generated site is published.

## Develop the SDK

- `make check` builds the example, runs tests and checks types, documentation
  and formatting. Refresh the reference with `(cd js && pnpm docs:api)`.
- `make test-host` runs Cove's SDK tests at a pinned commit from a sibling
  `../cove` checkout. It reads Git objects without changing that checkout.
- `make release` verifies the npm SDK and CLI, stages host assets and all seven
  language archives in `js/dist/release`, and checks the shared `SHA256SUMS`.
- `make test-preview` runs the resulting App using the CLI and a temporary
  headless browser profile. Set the paths in the [release guide](RELEASING.md).
- `make test-starter` installs the packaged CLI and exercises both templates.
  Set `COVEAPP_BIN` to include archive validation for both projects.

The package version tracks the developer bindings. `cove.sdkVersion` reports
the host API and `cove.version` reports the Cove release. Cove 0.1.0-beta.27
ships SDK 1.22. The development runtime targets SDK `1.26.0-dev`, including
audio files, browser tabs and reviewed reply edits. Test individual methods with `cove.supports` after startup.
A paired phone, an inline view and a desktop panel can expose different methods.

[MIT license](LICENSE)

### Local media tools for Swift

Pair with a host offering the relevant optional desktop permissions. Use
`try await cove.tools()` and inspect `models(for:)` for each capability.
A previous host or an unapproved grant has no ready models for that operation.

- `.speech` provides `synthesizeSpeech(_:modelID:language:)` for a short local WAV reading of up to 480 characters. Choose English, Chinese or Japanese explicitly.
- `.vision` provides `describeImage(_:prompt:modelID:)` for a PNG up to 4 MiB and a question up to 1,000 characters.
- `.timing` provides `timedSpeech(_:name:modelID:)`. Each SpeechInterval contains text and start and end times in seconds relative to the supplied audio. Timing locales depend on installed macOS speech resources. Plain transcription remains available separately.

Keep each operation sequential on a connection. The host uses local models only.
