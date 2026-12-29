import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Run the upstream regression suite against our generated artifacts without
// modifying the host checkout or depending on the branch checked out there.
const root = fileURLToPath(new URL("../", import.meta.url));
const host = resolve(process.argv[2] ?? process.env.COVE_REPO ?? "../../cove");
const ref = process.argv[3] ?? "c270656d2303b942c3ad10b1adad7e685afd38d5";
const temp = await mkdtemp(join(tmpdir(), "cove-sdk-test-"));
const runtime = "services/local-service/internal/appruntime";
try {
  const git = (...args) => execFileSync("git", ["-C", host, ...args]);
  const revision = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
    .toString()
    .trim();
  console.log("Testing against Cove", revision);
  const phone = "services/local-service/internal/phoneweb/assets";
  for (const path of [
    "scripts/browser-sdk.test.mjs",
    "apps/web/src/lib/browser-app-contract.ts",
    "apps/web/src/lib/browser-app-export.ts",
    ...["phone.js", "index.html", "tasks.js", "apps.js"].map(name => phone + "/" + name),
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
  for (const dependency of ["typescript", "jsdom"]) {
    await symlink(
      join(root, "node_modules", dependency),
      join(temp, "apps/web/node_modules", dependency),
      "junction",
    );
  }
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
