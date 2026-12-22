import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Run the upstream regression suite against our generated artifacts without
// modifying the host checkout or depending on the branch checked out there.
const root = fileURLToPath(new URL("../", import.meta.url));
const host = resolve(process.argv[2] ?? "../../cove");
const ref = process.argv[3] ?? "fa68a03c181aba178c570b1e683c644197999034";
const temp = await mkdtemp(join(tmpdir(), "cove-sdk-test-"));
const runtime = "services/local-service/internal/appruntime";
try {
  const git = (...args) => execFileSync("git", ["-C", host, ...args]);
  const revision = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
    .toString()
    .trim();
  console.log("Testing against Cove", revision);
  const exportParser = "apps/web/src/lib/browser-app-export.ts";
  for (const path of [
    "scripts/browser-sdk.test.mjs",
    "apps/web/src/lib/browser-app-contract.ts",
    ...(git("ls-tree", "--name-only", revision, "--", exportParser).length ? [exportParser] : []),
    "apps/web/package.json",
    runtime + "/assets/container.js",
    runtime + "/testdata/excerpt/shelf.js",
  ]) {
    const target = join(temp, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, git("show", revision + ":" + path));
  }
  await mkdir(join(temp, "docs"));
  await mkdir(join(temp, "apps/web/node_modules"));
  await symlink(
    join(root, "node_modules/typescript"),
    join(temp, "apps/web/node_modules/typescript"),
    "junction",
  );
  await copyFile(join(root, "dist/host/cove-sdk.js"), join(temp, runtime, "assets/cove-sdk.js"));
  await copyFile(join(root, "dist/host/cove-sdk.d.ts"), join(temp, "docs/cove-sdk.d.ts"));
  execFileSync(process.execPath, ["--test", "scripts/browser-sdk.test.mjs"], {
    cwd: temp,
    stdio: "inherit",
    env: { ...process.env, COVE_DATA_DIR: join(temp, "data") },
  });
} finally {
  await rm(temp, { recursive: true, force: true });
}
