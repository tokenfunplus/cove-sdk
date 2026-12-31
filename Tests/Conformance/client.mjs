import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Cove, CoveError } from "../../js/dist/desktop.js";

const operation = process.argv[2];
let updates = 0;
let outcome = "ok";
try {
  const client = await Cove.connect(readFileSync(0, "utf8"));
  const data = Buffer.from([1]);
  try {
    switch (operation) {
      case "inventory":
        assert.equal((await client.models()).length, 1);
        assert.equal((await client.tools()).capabilities.size, 0);
        break;
      case "tools":
        assert.equal((await client.tools()).capabilities.size, 4);
        assert.equal(await client.recognizeText(data, { name: "test.png", modelID: "read" }), "ok");
        assert.equal(await client.transcribe(data, { name: "test.wav", modelID: "listen" }), "ok");
        assert.ok(await client.generateImage("example", { modelID: "draw" }));
        assert.equal(
          (await client.searchDocument(data, { name: "test.txt", query: "example", modelID: "find" }))[0]
            .text,
          "ok",
        );
        break;
      case "upload":
        await client.transcribe(Buffer.alloc(2 << 20), { name: "test.wav", modelID: "listen" });
        break;
      case "retry":
        await assert.rejects(client.disconnect(), { code: "unavailable" });
        await assert.rejects(client.models(), { code: "disconnected" });
        break;
      default:
        assert.equal(
          await client.generateLocal("example", {
            modelID: "text",
            async onUpdate() {
              updates++;
              if (operation === "disconnect") await client.disconnect();
            },
          }),
          "ok",
        );
    }
  } catch (error) {
    if (!(error instanceof CoveError)) throw error;
    outcome = error.code;
  }
  await client.disconnect();
  await client.disconnect();
  await assert.rejects(client.models(), { code: "disconnected" });
} catch (error) {
  if (!(error instanceof CoveError)) throw error;
  outcome = error.code;
}
console.log(outcome, updates);
