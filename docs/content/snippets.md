# create
```sh
npm create @tokenfunplus/cove-app@latest my-app
cd my-app
npm run dev
```

# brief
```sh
npm create @tokenfunplus/cove-app@latest notes -- --template brief --publisher my-team
```

# connect
```html
<script src="/cove-sdk.js"></script>
<script defer src="app.js"></script>
```

# context
```ts
import { cove } from "@tokenfunplus/cove-sdk";

await cove.ready;
const stop = cove.ui.onContextChange(({ surface }) => {
  console.log(surface, cove.supports("ai.generateLocal"));
});
window.addEventListener("pagehide", () => stop(), { once: true });
```

# summarize
```ts
import { cove } from "@tokenfunplus/cove-sdk";

export async function summarize(notes: string) {
  await cove.ready;
  if (!cove.supports("ai.generateLocal")) {
    throw new Error("Local generation unavailable");
  }
  return cove.ai.generateLocal("Summarize these notes.\n\n" + notes);
}

export async function addReviewedText(text: string) {
  await cove.ready;
  if (!cove.supports("chat.addToDraft")) {
    throw new Error("Drafts unavailable");
  }
  return cove.chat.addToDraft(text);
}
```

# sql
```ts
import { cove } from "@tokenfunplus/cove-sdk";

await cove.ready;
await cove.sql.migrate([
  [{ sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)" }],
]);
```

# query
```ts
await cove.sql.execute("INSERT INTO notes (body) VALUES (?)", ["Hello"]);
const rows = await cove.sql.query(
  "SELECT id, body FROM notes WHERE body = ?",
  ["Hello"],
);
```

# mock
```ts
import { createMockCove } from "@tokenfunplus/cove-sdk/mock";

const sdk = createMockCove({
  handlers: { "ai.generateLocal": prompt => "Summary of " + prompt },
});
await sdk.ready;
console.log(await sdk.ai.generateLocal("sample notes"));
sdk.mock.setContext({ surface: "inline", width: 360 });
```

# preview
```sh
npm run preview -- --model-endpoint http://127.0.0.1:8080/v1 --model-id YOUR_MODEL
```

# pack
```sh
npm run check
npm run build
npm run pack
```

# cli
```sh
coveapp validate dist
coveapp dev dist --simulate
coveapp pack dist my-app.coveapp
coveapp validate my-app.coveapp
```

# bindings
```sh
make install
make package-bindings
(cd bindings/dist && shasum -a 256 -c SHA256SUMS)
tar -xzf bindings/dist/cove-sdk-go.tgz
```

# go
```html
<script src="/cove-sdk.js"></script>
<script src="bridge.js"></script>
<script src="wasm_exec.js"></script>
<script src="go.js"></script>
<script type="module" src="page.js"></script>
```

# run
```js
await CoveBridge.ready;
const rows = JSON.parse(await CoveBridge.run("Hello"));
console.log(rows);
```
