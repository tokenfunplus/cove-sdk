// A classic script in the opaque sandbox has no base URL for relative imports.
import(new URL("./python/main.js", document.baseURI).href).catch(error =>
  globalThis.CoveBridge.fatal(error?.message || "The Python app failed."),
);
