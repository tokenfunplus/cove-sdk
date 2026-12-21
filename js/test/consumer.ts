import { cove as sdk, getCove, type CoveSDK as Api, type CoveMethod } from "@tokenfunplus/cove-sdk";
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
