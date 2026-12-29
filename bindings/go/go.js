(async () => {
  const go = new Go();
  // wasm_exec.js resolves go.run even when a panic terminates the program.
  go.exit = code => CoveBridge.fatal("Go exited with status " + code + ". Reopen the app.");
  const bytes = await CoveBridge.wasm("app.wasm");
  const { instance } = await WebAssembly.instantiate(bytes, go.importObject);
  await go.run(instance);
})().catch(error => CoveBridge.fatal(error.message || "The Go app failed."));
