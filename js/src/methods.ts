import type { CoveGroup, CoveMethod, CoveSDK } from "./contract.js";

export type RpcName = Exclude<
  CoveMethod,
  "ui.getContext" | "ui.onContextChange" | "actions.register" | "media.supportsExport"
>;
export type Handler<N extends RpcName> =
  N extends `browser.tabs.${infer T extends keyof CoveSDK["browser"]["tabs"]}`
    ? CoveSDK["browser"]["tabs"][T]
    : N extends `${infer G extends CoveGroup}.${infer M}`
      ? M extends keyof CoveSDK[G]
        ? CoveSDK[G][M]
        : never
      : never;

// The author kit exporter reads this exact property from the built host script.
export const api = { sdkVersion: "1.26.0-dev" } as const;

const plain = { document: false, timeout: 10_000 };
const bound = { document: true, timeout: 10_000 };
const review = { document: true, timeout: 120_000 };
export const longRequestTimeout = 630_000;
const media = { document: true, timeout: longRequestTimeout };

// The request lifetime and binding must match Cove's existing wire protocol.
// A method being present here never grants access to its host operation.
export const requests = {
  "ui.requestExpand": plain,
  "ui.openPanel": plain,
  "ui.reviewContext": bound,
  "ui.openPanelWithDraft": bound,
  "ui.setInlineHeight": bound,
  "ui.acceptBrowserSelection": bound,
  "ui.acceptBrowserTable": bound,
  "ui.openChromeSetup": bound,
  "ui.confirm": review,
  "ui.toast": bound,
  "chat.addToDraft": plain,
  "chat.updateReply": bound,
  "health.receive": media,
  "files.open": review,
  "files.save": review,
  "web.readPage": review,
  "camera.capture": review,
  "audio.open": review,
  "audio.save": review,
  "media.usage": bound,
  "media.put": bound,
  "media.get": bound,
  "media.remove": bound,
  "media.export": review,
  "browser.openSource": review,
  "browser.tabs.list": review,
  "browser.tabs.prepare": review,
  "browser.tabs.commit": review,
  "browser.requestSession": review,
  "browser.pick": review,
  "browser.nextPage": { document: true, timeout: 210_000 },
  "browser.extend": review,
  "browser.highlight": bound,
  "browser.annotate": bound,
  "browser.locate": bound,
  "browser.close": bound,
  "speech.speak": review,
  "speech.read": review,
  "speech.stop": bound,
  "speech.transcribe": media,
  "speech.record": media,
  "speech.stopRecording": bound,
  "speech.endCall": bound,
  "speech.setAutoplay": review,
  "images.recognize": media,
  "images.generate": media,
  "images.generatePixel": media,
  "images.clearPixelModel": media,
  "images.extractText": media,
  "images.removeBackground": media,
  "local.orient": media,
  "local.unwarp": media,
  "local.layout": media,
  "local.table": media,
  "local.cutout": media,
  "local.depth": media,
  "local.embed": media,
  "local.denoise": media,
  "local.segments": media,
  "local.rerank": media,
  "sql.query": plain,
  "sql.execute": plain,
  "sql.transaction": plain,
  "sql.migrate": plain,
  "sql.dataVersion": plain,
  "ai.generate": { document: false, timeout: 180_000 },
  "ai.generateLocal": { document: true, timeout: 180_000 },
  "ai.cancel": plain,
} satisfies Record<RpcName, { document: boolean; timeout: number }>;
