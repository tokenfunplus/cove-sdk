# @tokenfunplus/cove-sdk

Use typed JavaScript bindings for the Mini App API provided by Cove. The
package has no runtime dependencies. It includes a separate mock for tests.

## Quick start

Install the public package in your project with npm.

```sh
npm install @tokenfunplus/cove-sdk
```

For an offline install, use a verified `tokenfunplus-cove-sdk-*.tgz` from a
release or build it with `make release` at the root of the SDK checkout.

To reproduce the Brief example, run the following in a new, empty directory.
Set `SDK` to the absolute path of the SDK checkout.

```sh
npm init -y
npm install @tokenfunplus/cove-sdk@0.1.0
npm install --save-dev esbuild@0.28.2
mkdir app
cp "$SDK"/examples/js/brief/{host.ts,app.ts} .
cp "$SDK"/examples/js/brief/{index.html,manifest.json,style.css} app/
npx esbuild host.ts --bundle --target=es2022 --outfile=app/app.js
coveapp validate app
coveapp dev app --simulate
```

The preview uses an isolated draft. To try real generation, start an
OpenAI-compatible local model server and replace `--simulate` with
`--model-endpoint http://127.0.0.1:8080/v1 --model-id YOUR_MODEL`.
Use the port and model ID your local server exposes.

Run `coveapp pack app brief.coveapp`, then `coveapp validate brief.coveapp`.
Install the archive in Cove and grant `ai.generate` and `chat.attach`.
Select a managed on-device model in Cove, enter notes, generate a summary,
edit the result and add it to a Chat draft. Only the user can send it.

## Build your own Mini App

Choose a unique publisher and App ID. This manifest targets the first host
release with local-only text generation.

```json
{
  "format": "cove.browser-app/1",
  "publisher": "example",
  "app": "my-notes",
  "name": "My Notes",
  "version": "1.0.0",
  "min_host_version": "0.1.0-beta.21",
  "entry": "index.html",
  "capabilities": ["ai.generate", "chat.attach"]
}
```

Load the host script first in `index.html`. Package only your own HTML,
assets, manifest and bundled application code. Cove supplies the runtime at
`/cove-sdk.js`. Loading the npm module alone does not open a host connection.

```html
<script src="/cove-sdk.js"></script>
<script defer src="app.js"></script>
```

Call this helper from a button handler. Render errors and let the user
edit the returned text before a separate action adds it to Chat.

```ts
import { cove } from "@tokenfunplus/cove-sdk";

export async function summarize(notes: string) {
  await cove.ready;
  if (!cove.supports("ai.generateLocal")) {
    throw new Error("Local generation is unavailable in this view.");
  }
  return cove.ai.generateLocal("Summarize these notes.\n\n" + notes);
}

export async function addReviewedText(text: string) {
  await cove.ready;
  if (!cove.supports("chat.addToDraft")) {
    throw new Error("Chat drafts are unavailable in this view.");
  }
  return cove.chat.addToDraft(text);
}
```

Keep prompts within 32 KiB and draft additions within 16 KiB of UTF-8.
Support can change during the session. Use `cove.ui.onContextChange` to
refresh the UI and call its return value when unmounting. Handle rejected
promises even for supported methods. A missing grant, unavailable model or
cancelled review can prevent a call from completing.

## Test without Cove

Pass the mock into your application as a `CoveSDK`. Only supplied handlers
and the applicable built-in methods are available. No global is installed.

```ts
import { createMockCove } from "@tokenfunplus/cove-sdk/mock";

const sdk = createMockCove({
  handlers: { "ai.generateLocal": prompt => "Summary of " + prompt },
});
await sdk.ready;
console.log(await sdk.ai.generateLocal("sample notes"));
sdk.mock.setContext({ surface: "inline", width: 360 });
```

Use `sdk.mock.invoke(name, input)` to exercise a registered action. To test
reviewed edits, supply a `chat.updateReply` handler, set the surface to
`panel` and include `placement: "chat"` in `context.suggestedText`. Pass
the latest reply's `selectionId` to `sdk.mock.invoke("chat.edit", input, selectionId)`.

The mock does not enforce user grants, run real inference or persist state. Exercise
those behaviors inside Cove. See the [API reference](API.md) for method
signatures and data types.
