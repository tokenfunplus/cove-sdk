# index Overview

Build Mini Apps that run inside Cove. Use on-device models, store data in SQLite, and add reviewed text to Chat drafts.

{{diagram}}

## create Create a Mini App

With Node.js 22 or later and npm, run these commands to open a Translator project in your browser.

{{create}}

Choose **Try a sample**, select a language, then click **Translate**. The demo uses a built-in phrasebook. See the [quickstart](quickstart.html) to try your own text with a model.

## capabilities What you can build

- [Summarize notes](generation.html) with a local model and let the user edit the result before sharing it with Chat.
- [Save a reading list](storage.html) in the private SQLite database for each installed copy.
- [Import a text file](files.html), [capture a photo](camera.html), or [transcribe audio](speech.html) with user approval.

## compatibility Check compatibility

This reference covers **{{count}} methods in {{groups}} groups** for SDK `{{version}}`. An installed host may expose fewer methods. Check `cove.supports` after `cove.ready` before enabling each feature.

# quickstart Quickstart

Run the Translator sample, change its behavior, and preview it in the Cove sandbox.

## setup Create the project

Install Node.js 22 or later with npm. Use a new directory name starting with a lowercase letter. The generator bundles the SDK and installs TypeScript and esbuild.

{{create}}

Open the printed local URL. Choose **Try a sample**, a language and **Translate**. The browser demo works without Cove. Stop the server with Ctrl+C.

## edit Edit your app

Edit `src/app.ts` and refresh the page. Both the demo and installed app use this file. Put simulated responses in `src/demo.ts`. The installed bundle starts from `src/host.ts`.

## sandbox Preview in Cove

Install the Cove CLI and run `npm run preview` for simulated output. For real inference, start a local OpenAI-compatible server and replace the port and model ID below.

{{preview}}

See [testing](testing.html) if the CLI cannot be found. When the preview works, [package your app](packaging.html).

## template Start with Brief

For editable summaries, run this command from the parent directory. Brief also requests `chat.attach` to add reviewed text to a draft.

{{brief}}

# architecture How it works

Cove runs your HTML, styles and bundled code in a browser sandbox. The host manages permissions, model selection and storage.

{{diagram}}

## startup Connect to the host

Cove provides `/cove-sdk.js` at runtime. The npm package reads that connection. Wait for `cove.ready` to receive the initial view context, then run your own initialization, including database migrations.

## permissions Request capabilities

List only the capabilities your app needs in `manifest.json`. This is the [Translator manifest](https://github.com/tokenfunplus/cove-sdk/blob/main/examples/js/translator/manifest.json).

{{manifest}}

A method can be available while permission is missing. Start generation and file selection from user actions. Handle denied requests and allow the user to cancel.

## versions Adapt to the current view

`cove.version` identifies the Cove release. `cove.sdkVersion` identifies the host API. The npm version tracks the bindings. A panel, inline view and paired phone can expose different methods even with the same SDK. [Subscribe to context changes](javascript.html#context) to refresh controls.

{{connection}}

# javascript JavaScript & TypeScript

Connect an existing project to Cove with the ESM package and its bundled TypeScript declarations.

## install Install the SDK

```sh
npm install @tokenfunplus/cove-sdk
```

If you used the generator, the project already includes the SDK in `vendor/`. Bundle your application code as `app.js` and load the host script first in `index.html`.

{{connect}}

## context Track method availability

Use `cove` or `getCove()` inside Cove. In a standalone browser, inject a [mock](testing.html) instead. The listener receives the initial context and subsequent updates. Call the returned function when unmounting.

{{context}}

## errors Handle failures

Catch rejected promises even when `supports` returns true. A picker can resolve to `null` when dismissed. Keep unsaved input on failure and inspect stored data before retrying a timed-out write.

# bindings Language bindings

Build desktop Mini Apps in Java, Kotlin, Python, Dart, Go, Swift or Rust. Click a language to open its working example.

## tools Choose a compiler

{{tools}}

JavaScript and WebAssembly use the same host permissions. WebAssembly requires a desktop host and preview CLI that support packaged modules. Compile outside the app folder and copy only runtime assets.

## archive Extract a binding

From the SDK checkout, use Node.js 24.22.1, pnpm 10.11.0 and Make. This example extracts Go. See the [build commands](https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/compile.mjs) for each toolchain.

{{bindings}}

## bridge Connect the bridge

For Go, put `app.wasm` beside the entry page. Copy `wasm_exec.js` from the matching Go toolchain. Load these scripts in order.

{{go}}

Register one run handler. In `page.js` wait for readiness and call the example. It returns a row with `message` set to `Hello`.

{{run}}

Wait for each call to finish before starting another. Overlapping calls reject with `busy`.

# generation Local AI & Chat

Use Brief to turn notes into a summary that the user can review and add to a Chat draft.

## setup Configure the app

Declare `ai.generate` and `chat.attach` in the [manifest](architecture.html#permissions). Grant both in Cove and choose a managed on-device model. Keep prompts within 32 KiB and draft additions within 16 KiB of UTF-8.

## review Separate generation and sharing

Call `summarize` from a button, display the result in an editor and call `addReviewedText` only when the user confirms. Only the user sends the message.

{{summarize}}

## cancel Handle cancellation

`generateLocal` requires a local model. `generate` uses the selected target and may require review. Offer [ai.cancel](ai.html#cancel) while a request is running. Keep the notes and let the user decide whether to retry.

# storage SQLite storage

Each installed copy has its own SQLite database. The following snippets run in order in a new app.

## migrate Create a table

Run [migrations](sql.html#migrate) after the host is ready. Each inner array is one step. Append new steps when the schema changes and preserve existing steps.

{{sql}}

## query Write and read a note

Bind values with `?` placeholders. The query returns an array of rows with `id` and `body` fields.

{{query}}

## consistency Keep writes consistent

Use `sql.transaction` for related changes. After a timeout, query the database before repeating a write. Compare `dataVersion()` tokens for equality only within the same session.

# testing Testing & mocks

Test UI behavior in a browser and verify host behavior in the Cove sandbox.

## mock Inject a mock

Pass the mock to your app as a `CoveSDK`. This example prints `Summary of sample notes` and switches to a narrow inline view.

{{mock}}

The mock provides built-in methods and supplied handlers. It does not enforce grants, persist data or run a model. Omit a handler to test an unavailable operation.

## preview Test the sandbox

Run `npm run preview` in a generated project. If discovery fails, set `COVEAPP_BIN` to the absolute path of `coveapp`. Test cancellation, missing permissions and model selection in an installed copy.

# packaging Packaging

Validate a Mini App and install the resulting archive in Cove.

## identity Choose stable IDs

Set `publisher` and `app` in `manifest.json` before distribution. Each ID starts with a lowercase letter and contains up to 64 lowercase letters, digits or hyphens. Keep both values stable across updates.

## build Build the archive

Run these commands in the generated project. The pack step validates the archive before replacing `<app-id>.coveapp`.

{{pack}}

For an existing build in `dist/`, use the CLI directly.

{{cli}}

## install Install and verify

Open the archive in Cove. Approve the requested capabilities and select a managed model for local generation. Test with your own text to verify that the installed app uses the host.

# types Data types

Import these types from `@tokenfunplus/cove-sdk` using `import type`. Check optional fields before using them.
