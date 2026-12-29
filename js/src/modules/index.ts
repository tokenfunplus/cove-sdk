import type { CoveSDK } from "../contract.js";
import type { Rpc } from "../host/requests.js";
import type { Context } from "../state.js";
import { createBrowser } from "./browser.js";
import { createMedia } from "./media.js";
import { createPhotoLibrary } from "./photos.js";

export function createModules(rpc: Rpc, context: Context, phone: boolean) {
  return {
    ...createMedia(rpc, phone),
    media: createPhotoLibrary(rpc, context, phone),
    browser: createBrowser(rpc),
    ui: Object.freeze<CoveSDK["ui"]>({
      getContext: context.getContext,
      onContextChange: context.onContextChange,
      acceptBrowserTable: id => rpc("ui.acceptBrowserTable", { id }),
      acceptBrowserSelection: id => rpc("ui.acceptBrowserSelection", { id }),
      openChromeSetup: () => rpc("ui.openChromeSetup"),
      requestExpand: () => rpc("ui.requestExpand"),
      openPanel: () => rpc("ui.openPanel"),
      reviewContext: () => rpc("ui.reviewContext"),
      openPanelWithDraft: text => rpc("ui.openPanelWithDraft", { text }),
      setInlineHeight: height => rpc("ui.setInlineHeight", { height }),
      confirm: options => rpc("ui.confirm", options),
      toast: message => rpc("ui.toast", { message }),
    }),
    health: Object.freeze<CoveSDK["health"]>({ receive: () => rpc("health.receive") }),
    web: Object.freeze<CoveSDK["web"]>({ readPage: options => rpc("web.readPage", options) }),
    files: Object.freeze<CoveSDK["files"]>({
      open: () => rpc("files.open"),
      save: options => rpc("files.save", options),
    }),
    sql: Object.freeze<CoveSDK["sql"]>({
      dataVersion: () => rpc("sql.dataVersion"),
      query: (sql, params = []) =>
        rpc("sql.query", { statement: { sql, params } }).then(result => result.rows ?? []),
      execute: (sql, params = []) => rpc("sql.execute", { statement: { sql, params } }),
      transaction: statements => rpc("sql.transaction", { statements }),
      migrate: steps => rpc("sql.migrate", { steps }),
    }),
    ai: Object.freeze<CoveSDK["ai"]>({
      generate: (prompt, options) =>
        rpc("ai.generate", { prompt, ...(options?.role !== undefined && { role: options.role }) }),
      generateLocal: prompt => rpc("ai.generateLocal", { prompt }),
      cancel: () => rpc("ai.cancel"),
    }),
    chat: Object.freeze<CoveSDK["chat"]>({
      addToDraft: text => rpc("chat.addToDraft", { text }),
      updateReply: (text, label, options) =>
        rpc("chat.updateReply", { text, label, editable: options?.editable }),
    }),
  };
}
