# Cove SDK

Build Mini Apps that run inside Cove. The JavaScript SDK lets an App use the
host's local models, per-copy SQLite database, reviewed device tools and Chat
drafts. The host owns permissions, model selection and storage.

| Start here | What you get |
| --- | --- |
| [JavaScript quick start](js/README.md) | An ESM package with TypeScript declarations and a standalone mock |
| [API reference](js/API.md) | Signatures, grants and return types for 60 methods in 13 groups |
| [Brief](examples/js/brief) | A working Mini App that summarizes notes locally and adds reviewed text to Chat |
| [Release guide](RELEASING.md) | Versioning, verification and the Cove integration procedure |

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

## Develop the SDK

- `make check` builds the example, runs tests and checks types, documentation
  and formatting. Refresh the reference with `(cd js && pnpm docs:api)`.
- `make test-host` runs Cove's SDK tests at a pinned commit from a sibling
  `../cove` checkout. It reads Git objects without changing that checkout.
- `make release` checks the SDK and builds a versioned npm tarball and host
  assets locally. It installs the tarball in a clean consumer outside the repo.
- `make test-preview` runs the resulting App using the CLI and a temporary
  headless browser profile. Set the paths in the [release guide](RELEASING.md).

The package version tracks the developer bindings. `cove.sdkVersion` reports
the host API and `cove.version` reports the Cove release. Cove 0.1.0-beta.27
ships SDK 1.22. The development runtime targets SDK 1.23, including the local
processing tools. Test individual methods with `cove.supports` after startup.
A paired phone, an inline view and a desktop panel can expose different methods.

[MIT license](LICENSE)
