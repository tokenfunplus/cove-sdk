import {
  Cove,
  CoveAppStorage,
  CoveError,
  openDraft,
  type DesktopCapability,
  type LocalModel,
  type DocumentMatch,
} from "@tokenfunplus/cove-sdk/desktop";

declare const code: string;
const signal = new AbortController().signal;
const client = await Cove.connect(code, { signal });
const models: LocalModel[] = await client.models();
const tools = await client.tools();
const canUse: ReadonlySet<DesktopCapability> = tools.capabilities;
const modelID = models[0]!.id;
const result: string = await client.generateLocal("Write a title", {
  modelID,
  signal,
  onUpdate: snapshot => {
    snapshot.toUpperCase();
  },
});
const image: Uint8Array = await client.generateImage(result, { modelID: tools.modelsFor("image")[0]!.id });
await client.recognizeText(image, { name: "test.png", modelID });
await client.transcribe(image, { name: "test.wav", modelID, language: "en", signal });
const matches: DocumentMatch[] = await client.searchDocument(image, {
  name: "test.txt",
  modelID,
  query: "find",
});
await client.disconnect();
const storage = new CoveAppStorage("example.test");
await storage.write("test.png", image);
await openDraft(result, "/Applications/Cove.app");
const unavailable = new CoveError("modelUnavailable");
// @ts-expect-error Generation always names a local model.
await client.generateLocal("Draft", { signal });
// @ts-expect-error Arbitrary file paths cannot replace supplied bytes.
await client.recognizeText("/tmp/file.png", { name: "test.png", modelID });
// @ts-expect-error Only tools defined in the desktop API are available.
tools.modelsFor("camera");
// @ts-expect-error Keep the bearer private.
client.token;
