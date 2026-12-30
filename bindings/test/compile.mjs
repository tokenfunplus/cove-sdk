import childProcess from "node:child_process";
import { cp, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bindings = fileURLToPath(new URL("../", import.meta.url));
const fixtures = join(bindings, "test", "fixtures");

// Keep compilers and intermediate files in a disposable directory. Serve only webRoot.
export async function compile(language, workingDirectory, webRoot, sdkRoot, prepare) {
  const source = sdkRoot ?? join(bindings, language);
  const fixture = async (name, dest = name) => {
    const target = join(workingDirectory, dest);
    await cp(join(fixtures, name), target);
    if (prepare && /^(main|app|App)\./.test(name))
      await writeFile(target, prepare(language, await readFile(target, "utf8")));
  };
  const binding = (name, dest = name) => cp(join(source, name), join(workingDirectory, dest));
  const run = (tool, args, env = process.env) =>
    childProcess
      .execFileSync(tool, args, {
        cwd: workingDirectory,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      })
      .trim();
  const app = join(webRoot, "app.js");
  const wasm = join(webRoot, "app.wasm");
  switch (language) {
    case "java":
    case "kotlin": {
      const kotlin = language === "kotlin";
      const ext = kotlin ? "kt" : "java";
      await fixture("pom.xml");
      await fixture("App." + ext, "src/main/java/App." + ext);
      await binding("Cove." + ext, "src/main/java/Cove." + ext);
      run("mvn", ["-B", "-q", ...(kotlin ? ["-Pkotlin"] : []), "process-classes"]);
      const script = await readFile(join(workingDirectory, "target/javascript/app.js"), "utf8");
      await writeFile(app, "(function () {\n" + script + "\nmain();\n})();\n");
      break;
    }
    case "go": {
      await fixture("go.mod");
      await fixture("main.go");
      await binding("go.mod", "sdk/go.mod");
      await binding("cove/cove.go", "sdk/cove/cove.go");
      const env = { ...process.env, GOOS: "js", GOARCH: "wasm", GOWORK: "off" };
      run("go", ["build", "-trimpath", "-ldflags=-s -w", "-o", wasm, "."], env);
      const goRoot = run("go", ["env", "GOROOT"], env);
      const runtime = await readFile(join(goRoot, "lib/wasm/wasm_exec.js"), "utf8");
      const loader = await readFile(join(source, "go.js"), "utf8");
      await writeFile(app, runtime + "\n;" + loader);
      break;
    }
    case "swift": {
      await fixture("Package.swift");
      await fixture("App.swift", "Sources/App.swift");
      await binding("Cove.swift", "Sources/Cove.swift");
      const release = run("swift", ["--version"]).match(/swift-[0-9.]+-RELEASE/)?.[0];
      if (!release) throw new Error("Expected a Swift.org release toolchain");
      const args = ["build", "--swift-sdk", release + "_wasm-embedded", "-c", "release"];
      if (process.env.SWIFT_SDKS_PATH) args.push("--swift-sdks-path", process.env.SWIFT_SDKS_PATH);
      run("swift", args);
      const bin = run("swift", [...args, "--show-bin-path"]);
      await cp(join(bin, "App.wasm"), wasm);
      await cp(join(sdkRoot ?? bindings, "wasm.js"), app);
      break;
    }
    case "rust":
      await fixture("app.rs");
      await binding("cove.rs");
      run("rustc", [
        "--edition=2021",
        "--crate-type=cdylib",
        "--target=wasm32-unknown-unknown",
        "-C",
        "opt-level=s",
        "-C",
        "strip=symbols",
        "-C",
        "panic=abort",
        "app.rs",
        "-o",
        wasm,
      ]);
      await cp(join(sdkRoot ?? bindings, "wasm.js"), app);
      break;
    case "python":
      await fixture("main.py");
      await binding("cove.py");
      run("transcrypt", ["-b", "-n", "-od", "python", "main.py"]);
      await cp(join(workingDirectory, "python"), join(webRoot, "python"), {
        recursive: true,
        filter: async path => path.endsWith(".js") || (await stat(path)).isDirectory(),
      });
      await cp(join(source, "python.js"), app);
      break;
    case "dart":
      await fixture("main.dart");
      await binding("cove.dart");
      run("dart", [
        "--suppress-analytics",
        "compile",
        "js",
        "--csp",
        "--no-source-maps",
        "-O2",
        "-o",
        "app.js",
        "main.dart",
      ]);
      await cp(join(workingDirectory, "app.js"), app);
      break;
    default:
      throw new Error("Unknown binding " + language);
  }
}
