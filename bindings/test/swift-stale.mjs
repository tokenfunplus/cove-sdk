import assert from "node:assert/strict";

// The host delays both dataVersion replies. The first task outlives its run.
export async function checkSwiftStale(run) {
  assert.deepEqual(await run("start-child"), { value: true });
  assert.deepEqual(await run("await-version"), { value: "token" });
  assert.deepEqual(await run("child-status"), { value: "cancelled" });
}
