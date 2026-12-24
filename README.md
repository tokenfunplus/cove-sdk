# Cove SDK

Build Mini Apps that run inside Cove. The JavaScript SDK lets an App use the
host's local models, per-copy SQLite database, reviewed device tools and Chat
drafts. The host owns permissions, model selection and storage.

| Start here | What you get |
| --- | --- |
| [create-cove-app](create-cove-app/README.md) | Create a project, run a browser mock and pack a Mini App |
| [JavaScript quick start](js/README.md) | An ESM package with TypeScript declarations and a standalone mock |
| [API reference](js/API.md) | Signatures, grants and return types for 65 methods in 14 groups |
| [Brief](examples/js/brief) | A working Mini App that summarizes notes locally and adds reviewed text to Chat |
| [Translator](examples/js/translator) | A minimal local AI example with language selection, cancellation and an offline sample |
| [Timebox](examples/js/timebox) | A panel suggested by Cove Intent that receives a reviewed Calendar task and saves an edited time block locally |
| [Release guide](RELEASING.md) | Versioning, verification and the Cove integration procedure |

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

## Try Timebox with Cove Intent and Tasks

Timebox is a repository example. Run `make install` and `make build` at the
repository root. Open `js/dist/timebox-demo/index.html` and choose **Try a
sample task**. The mock invokes the same action as Cove. Edit the proposal,
discard it or save it for this demo session. Reloading resets the mock.

For the full workflow, use a Cove Beta 29 development build with Tasks.
Pack the App and open `timebox.coveapp` in Cove. No model or device grants
are needed.

```sh
coveapp validate js/dist/timebox
coveapp pack js/dist/timebox timebox.coveapp
coveapp validate timebox.coveapp
```

- **Panel suggestion.** Install Cove Intent under **Settings → General**.
  In Chat, type `Plan a focus session` without sending it. Open **Task
  suggestions** and choose Timebox. Cove matches the
  [manifest](examples/js/timebox/manifest.json) using `views.suggestFor`.
  Opening the panel leaves the draft in Chat.
- **Reviewed action.** Type `Schedule a meeting tomorrow at 15:30 for 45 minutes`
  in Chat. Open **Tasks** or **Task suggestions → All tasks**. Check the
  fields, choose **Open Timebox to review**, then **Confirm in Timebox**.
  The manual Tasks flow also works without Cove Intent.
- **Save.** Edit the proposed block and choose **Save block**. Reopen the same
  copy to see the saved values. Each copy stores one block in SQLite. Saving
  another block replaces it. The system calendar stays unchanged.

The [handler](examples/js/timebox/app.ts) registers `schedule.prepare` after
`cove.ready`. On confirmation, Tasks sends `title`, `date`
(`YYYY-MM-DD`), `time` (local `HH:mm`) and `minutes` (1–720). The handler
validates them and fills the editor. Only the save button writes the block.

## Develop the SDK

- `make check` builds the examples, runs tests and checks types, documentation
  and formatting. Refresh the reference with `(cd js && pnpm docs:api)`.
- `make test-host` runs Cove's SDK tests at a pinned commit from a sibling
  `../cove` checkout. It reads Git objects without changing that checkout.
- `make release` checks the SDK and builds versioned SDK and CLI tarballs and host
  assets locally. It installs the tarball in a clean consumer outside the repo.
- `make test-preview` runs the resulting App using the CLI and a temporary
  headless browser profile. Set the paths in the [release guide](RELEASING.md).
- `make test-starter` installs the packaged CLI and exercises both templates.
  Set `COVEAPP_BIN` to include archive validation for both projects.

The package version tracks the developer bindings. `cove.sdkVersion` reports
the host API and `cove.version` reports the Cove release. Cove 0.1.0-beta.28
ships SDK 1.23.0 with reviewed local tools, paired phone capture and per-copy
photo storage. The Beta 29 development build uses the same API for Intent
and Tasks. Check individual methods with `cove.supports` after `cove.ready`.
A paired phone, an inline view and a desktop panel can expose different methods.

[MIT license](LICENSE)
