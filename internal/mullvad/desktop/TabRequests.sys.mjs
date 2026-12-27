const { WebRequest } = ChromeUtils.importESModule('resource://gre/modules/WebRequest.sys.mjs');

// Gecko runs this listener in the same WebRequest dispatch as its privacy
// extensions. A tab without an application policy cannot send a web request.
export function watchTabRequests({ tabs, win, send, block, popup }) {
  const pending = new Map();
  let sequence = 0;
  function finish(id, allow, keepPopup = false) {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    win.clearTimeout(item.timer);
    const { tab } = item;
    const popup = tab.popupRequest === id;
    const bound = tab.guarded && !tab.popupParent && (!popup || (keepPopup && tab.validOpener?.()));
    // A declined navigation may still need the tab for a domain prompt.
    // An incomplete handoff, including a lost RPC reply, owns no such tab.
    item.resolve({ cancel: !allow || !bound });
    if (!popup) return;
    if (!bound) return tab.discardPopup();
    delete tab.popupRequest;
    delete tab.validOpener;
    delete tab.discardPopup;
  }
  function authorize(request) {
    if (request.tabId < 0) {
      if (!/^(?:https?|wss?|file):/i.test(request.url)) return;
      // Gecko can report both extension traffic and detached page workers
      // without a browser element. Use its channel provenance, never headers.
      const origins = [request.originUrl, request.documentUrl].filter(Boolean);
      if (origins.length && origins.every(url => /^(?:moz-extension|chrome|resource):\/\//i.test(url))) return;
      block('unbound');
      return { cancel: true };
    }
    const tab = tabs.get(request.tabId);
    if (request.url.startsWith('file:')) {
      block('file:');
      return { cancel: true };
    }
    if (!/^(?:https?|wss?):\/\//i.test(request.url)) return;
    if (!tab || tab.popupRequest) return { cancel: true };
    const document = request.type === 'main_frame';
    if (tab.popupParent) {
      if (!document || !popup(tab, request)) return { cancel: true };
    } else if (!tab.guarded) return { cancel: true };
    if (document) tab.method = request.method;
    return new Promise((resolve) => {
      const id = String(++sequence);
      if (tab.popupParent) tab.popupRequest = id;
      pending.set(id, {
        tab,
        resolve,
        timer: win.setTimeout(() => finish(id, false), 15000)
      });
      try {
        send({
          context: tab.id,
          popupParent: tab.popupParent || undefined,
          document,
          request: { request: id, url: request.url, method: request.method }
        });
      } catch {
        finish(id, false);
      }
    });
  }
  WebRequest.onBeforeRequest.addListener(authorize, {}, ['blocking']);
  return {
    decide({ context, request, allow, keepPopup }) {
      if (pending.get(request)?.tab.id === context) finish(request, allow === true, keepPopup === true);
    },
    closeTab(context) {
      for (const [id, item] of pending) if (item.tab.id === context) finish(id, false);
    },
    close() {
      for (const id of pending.keys()) finish(id, false);
      WebRequest.onBeforeRequest.removeListener(authorize);
    }
  };
}
