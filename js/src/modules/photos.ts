import type { CoveSDK } from "../contract.js";
import type { Rpc } from "../host/requests.js";
import type { Context } from "../state.js";
import { photoAlbum } from "./photo-album.js";

// 168 KiB of bytes per request stays within both the preview and phone frame budgets.
const chunkSize = 224 * 1024;
const maxEncoded = 32 * 1024 * 1024;
type Library = CoveSDK["media"];

export function createPhotoLibrary(rpc: Rpc, context: Context, phone: boolean): Library {
  function requireAccess(method: keyof Library) {
    if (!context.supports("media." + method) || (phone && !context.getContext().connected)) {
      throw new Error("Open this Mini App in a compatible Cove workspace.");
    }
  }

  // Share one burst budget across reads and writes. Leave room for SQL and UI traffic.
  let next = 0;
  function delay() {
    if (phone) return 0;
    const now = globalThis.performance?.now() ?? Date.now();
    next = Math.max(next, now - 200) + 25;
    return next - now;
  }

  return Object.freeze<Library>({
    supportsExport: context.supportsExport,
    async usage() {
      requireAccess("usage");
      return rpc("media.usage");
    },
    async put({ dataUrl }) {
      requireAccess("put");
      const prefix = typeof dataUrl === "string" && /^data:(image\/(?:jpeg|png));base64,/.exec(dataUrl);
      if (!prefix || dataUrl.length <= prefix[0].length || dataUrl.length - prefix[0].length > maxEncoded)
        throw new Error("Choose a JPEG or PNG up to 24 MiB.");
      let interrupted = false;
      const unsubscribe = phone
        ? context.onContextChange(value => {
            if (!value.connected) interrupted = true;
          })
        : undefined;
      try {
        let id = "";
        for (let offset = prefix[0].length, part = 0; ; offset += chunkSize, part++) {
          const wait = delay();
          if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
          if (interrupted) throw new Error("Photo transfer interrupted. Check the Mac before retrying.");
          const final = offset + chunkSize >= dataUrl.length;
          const result = await rpc("media.put", {
            media: { id, part, mime: prefix[1], final, chunk: dataUrl.slice(offset, offset + chunkSize) },
          });
          if (final) return result;
          if (!result?.id) throw new Error("Photo transfer was interrupted.");
          id = result.id;
        }
      } finally {
        unsubscribe?.();
      }
    },
    async get({ id }) {
      requireAccess("get");
      const pieces: string[] = [];
      for (let part = 0; part * chunkSize < maxEncoded; part++) {
        const wait = delay();
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        requireAccess("get");
        const item = await rpc("media.get", { media: { id, part } });
        if (!item && !part) return null;
        if (!item?.chunk) throw new Error("Photo transfer was interrupted.");
        if (!part) pieces.push("data:" + item.mime + ";base64,");
        pieces.push(item.chunk);
        if (item.final) return { dataUrl: pieces.join("") };
      }
      throw new Error("Photo is too large.");
    },
    async remove({ id }) {
      requireAccess("remove");
      return rpc("media.remove", { media: { id } });
    },
    async export({ name, dataUrl, files }) {
      requireAccess("export");
      if (files !== undefined) {
        if (dataUrl !== undefined) throw new Error("Use a single file or an album.");
        dataUrl = await photoAlbum(files);
        requireAccess("export");
      }
      return rpc("media.export", { name, dataUrl });
    },
  });
}
