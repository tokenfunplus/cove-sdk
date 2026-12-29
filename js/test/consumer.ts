import {
  cove as sdk,
  getCove,
  type CoveSDK as Api,
  type CoveMethod,
  type CoveCameraLook,
} from "@tokenfunplus/cove-sdk";
import { createMockCove } from "@tokenfunplus/cove-sdk/mock";

const method: CoveMethod = "local.rerank";
const globalApi: Api = cove;
const current: Api = getCove();
if (current.supports(method)) {
  const reply = await globalApi.local.rerank({ query: "subject", passages: ["test"] });
  const score: number | undefined = reply?.ranking[0]?.score;
}
const mock: Api = createMockCove({
  handlers: {
    "ai.generateLocal": prompt => prompt.toUpperCase(),
    "sql.query": async (sql, params) => [{ sql, params }],
    "files.open": () => null,
  },
});
await mock.sql.query("SELECT ?", [true]);
sdk.supports("future.feature");
const look: CoveCameraLook = { saturation: 110, zoom: 2, exposure: 1 };
const capture = await sdk.camera.capture({ count: 3, look, timerSeconds: 3, highResolution: true });
const zoom: number | undefined = capture?.look?.zoom;
if (current.ui.getContext().phoneCanEdit && current.supports("media.put") && capture?.photos[0]) {
  const { id } = await current.media.put(capture.photos[0]);
  const photo = await current.media.get({ id });
  if (photo) await current.media.export({ name: "album.zip", files: [{ name: "one.jpg", ...photo }] });
}
// @ts-expect-error Only the advertised camera timers are valid.
await sdk.camera.capture({ timerSeconds: 2 });
// @ts-expect-error An export has either one file or an album.
await sdk.media.export({ name: "album.zip", files: [], dataUrl: "data:" });

// @ts-expect-error Only declared method names are in the typed registry.
const wrong: CoveMethod = "local.unknown";
// @ts-expect-error Capture is limited to at most four photos.
await sdk.camera.capture({ count: 5 });
// @ts-expect-error Parameters must be bindable SQLite values.
await mock.sql.execute("INSERT INTO t VALUES (?)", [{}]);
// @ts-expect-error The mock must return the same data as the public method.
createMockCove({ handlers: { "ai.generate": () => 12 } });
// @ts-expect-error Unknown handlers are not accepted.
createMockCove({ handlers: { "fake.method": () => false } });

const tabMethod: CoveMethod = "browser.tabs.list";
const desktop = createMockCove({
  context: { surface: "panel", suggestedText: { origin: "answer", text: "chapter", placement: "chat" } },
  handlers: {
    "browser.tabs.list": () => ({ ok: false, cancelled: true }),
    "browser.tabs.prepare": ({ token }) => ({ ok: true, approval: token }),
    "chat.updateReply": text => ({ ok: true, selectionId: text }),
    "audio.open": () => null,
  },
});
if (desktop.supports(tabMethod)) {
  const selection = await desktop.browser.tabs.list();
  if (selection.ok)
    await desktop.browser.tabs.prepare({ token: selection.token, action: "pull", ids: selection.selected });
}
const supported: boolean = desktop.media.supportsExport("video/mp4");
const publication = await desktop.chat.updateReply("chapter", "chapter", { editable: true });
await desktop.mock.invoke("chat.edit", { text: "revised" }, publication.selectionId);
// @ts-expect-error A tab namespace is not a callable SDK method.
const namespace: CoveMethod = "browser.tabs";
// @ts-expect-error Audio export requires binary data.
await desktop.audio.save({ name: "audio.wav", bytes: "data:audio/wav;base64" });
