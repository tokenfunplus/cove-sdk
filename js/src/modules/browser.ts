import type { CoveBrowserSession, CoveSDK } from "../contract.js";
import type { Rpc } from "../host/requests.js";

export function createBrowser(rpc: Rpc) {
  const browser: CoveSDK["browser"] = {
    tabs: Object.freeze<CoveSDK["browser"]["tabs"]>({
      list: () => rpc("browser.tabs.list"),
      prepare: options => rpc("browser.tabs.prepare", options),
      commit: options => rpc("browser.tabs.commit", options),
    }),
    async requestSession(options) {
      const session = await rpc("browser.requestSession", options);
      if (!session) return null;
      const { id, domain } = session;
      return Object.freeze<CoveBrowserSession>({
        id,
        domain,
        pick: () => browser.pick(id),
        extend: () => browser.extend(id),
        highlight: anchor => browser.highlight(id, anchor),
        nextPage: () => browser.nextPage(id),
        annotate: marks => browser.annotate(id, marks),
        locate: anchor => browser.locate(id, anchor),
        close: () => browser.close(id),
      });
    },
    pick: id => rpc("browser.pick", { id }),
    extend: id => rpc("browser.extend", { id }),
    highlight: (id, anchor) => rpc("browser.highlight", { id, anchor }),
    nextPage: id => rpc("browser.nextPage", { id }),
    annotate: (id, marks) => rpc("browser.annotate", { id, marks }),
    openSource: source => rpc("browser.openSource", { source }),
    locate: (id, anchor) => rpc("browser.locate", { id, anchor }),
    close: id => rpc("browser.close", { id }),
  };
  return Object.freeze(browser);
}
