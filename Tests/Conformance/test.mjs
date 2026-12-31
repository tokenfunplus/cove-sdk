import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { cases, expected, host } from "./host.mjs";

const here = import.meta.dirname;
const swiftBin = execFileSync("swift", ["build", "--package-path", here, "--show-bin-path"], {
  encoding: "utf8",
}).trim();
const rustManifest = join(here, "RustClient", "Cargo.toml");
const rust = JSON.parse(
  execFileSync(
    "cargo",
    ["metadata", "--format-version=1", "--no-deps", "--locked", "--manifest-path", rustManifest],
    { encoding: "utf8" },
  ),
);
const drivers = {
  rust: [join(rust.target_directory, "debug", "cove-conformance")],
  swift: [join(swiftBin, "SwiftClient")],
  node: [process.execPath, join(here, "client.mjs")],
  python: [process.env.PYTHON ?? "python3", join(here, "client.py")],
};

for (const [language, [command, ...args]] of Object.entries(drivers)) {
  for (const sample of cases) {
    test(language + " / " + sample.id, async () => {
      const server = await host(sample);
      try {
        const output = await new Promise((resolve, reject) => {
          const child = execFile(
            command,
            [...args, sample.operation ?? "stream"],
            {
              timeout: 15000,
              env: { ...process.env, PYTHONPATH: join(here, "../../python/src") },
            },
            (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
          );
          child.stdin.end(server.code + "\n");
        });
        server.verify();
        const [outcome, count] = output.split(" ");
        assert.equal(outcome, expected(sample));
        if (sample.operation === "disconnect" || sample.error || sample.stream === "eof")
          assert.equal(count, "1");
        if (sample.stream === "reset") assert.equal(count, "3");
        if (sample.stream === "over" || (sample.route === "generate" && sample.replyStatus))
          assert.equal(count, "0");
      } finally {
        server.close();
      }
    });
  }
}
