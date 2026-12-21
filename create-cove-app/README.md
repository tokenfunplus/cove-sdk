# @tokenfunplus/create-cove-app

Start a TypeScript Mini App from a working example. Use Node.js 22 or newer
and npm. A browser is sufficient for the mock preview. The Cove CLI is
required for the sandbox and for validating and packing an installable archive.

## Create a project

Run this in the directory containing the verified CLI release tarball.

```sh
npx --yes --package=./tokenfunplus-create-cove-app-0.1.0.tgz create-cove-app my-app
cd my-app
npm run dev
```

Open the printed loopback URL. In the default Translator example, choose
**Try a sample**, a language and **Translate**. Edit `src/app.ts` and refresh
to see your changes. Set `PORT` to choose a specific port.

To start from the Brief example instead, run this from the tarball directory.

```sh
npx --yes --package=./tokenfunplus-create-cove-app-0.1.0.tgz create-cove-app notes --template brief --publisher my-team
```

Once the scoped package is published and your npm account has access, you
can also run `npm create @tokenfunplus/cove-app@0.1.0 my-app`. Keep the
scope in this command. The unscoped package belongs to a different publisher.

| Option | Behavior |
| --- | --- |
| `--template translator` | Uses local generation and requests only `ai.generate`. The mock translates the sample phrase into three languages. |
| `--template brief` | Summarizes notes and adds reviewed text to a draft. Requests `ai.generate` and `chat.attach`. |
| `--publisher my-team` | Sets the publisher ID. The default is `local`. Assign your own ID before distributing the App. |
| `--no-install` | Writes the project without installing dependencies. Run `npm install` inside it later. |

Use a new directory with an existing parent. Its final component becomes the
App ID. Both IDs must start with a lowercase letter and contain at most 64
lowercase letters, digits or hyphens. Keep the publisher and App ID stable
for updates. The CLI refuses existing directories, files and symlinks.

## Project commands

| Command | Result |
| --- | --- |
| `npm run dev` | Serves a mock on 127.0.0.1. No real inference or Chat activity occurs. |
| `npm run check` | Runs strict TypeScript checking. |
| `npm run build` | Builds an installable `dist/` directory using `src/host.ts`. |
| `npm run preview` | Builds and opens the Cove sandbox with simulated generation. |
| `npm run pack` | Builds and validates the App and replaces `<app-id>.coveapp` after archive validation. |

For real local inference in preview, pass your own running OpenAI-compatible
loopback server and a model ID from its catalog.

```sh
npm run preview -- --model-endpoint http://127.0.0.1:8080/v1 --model-id YOUR_MODEL
```

Set `COVEAPP_BIN` to the absolute CLI path to override discovery. The build
script checks the standard macOS Cove installation and then the command
`coveapp` on PATH. For installed Apps, grant the declared permissions and
select a managed on-device model in Cove.

## What to edit

- Put application logic in `src/app.ts` and mock handlers in `src/demo.ts`.
  Both the mock and the hosted entry point call the same application code.
- Edit `manifest.json`, `index.html` and `style.css`. Keep the host script
  before `app.js`. Add any extra static files to the build and preview lists
  in `build.mjs`.
- Commit the SDK tarball under `vendor/` with `package.json` and
  `package-lock.json`. npm installs the bundled SDK locally. TypeScript and
  esbuild come from your npm registry or cache.
- Use `node_modules/@tokenfunplus/cove-sdk/API.md` for the API reference. The sandbox
  supplies the host connection, permissions and model selection.
