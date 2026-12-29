import assert from "node:assert/strict";

// The host delays both dataVersion replies. The first task outlives its run.
export async function checkSwiftStale(run, frame) {
  assert.deepEqual(await run("start-child"), { value: true });
  assert.deepEqual(await run("await-version"), { value: "token" });
  assert.deepEqual(await run("child-status"), { value: "cancelled" });
  assert.deepEqual(await run("child-registration"), { value: "cancelled" });
  assert.equal(await frame.evaluate(() => Object.hasOwn(globalThis, "staleEcho")), false);
}
