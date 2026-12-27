const HTML = 'http://www.w3.org/1999/xhtml';

// The browser's native warning and its options menu live in the hidden Firefox
// toolbars. Keep Gecko's blocker and expose only individual, current reports.
export function installBlockedPopups(win, bar, canOpen) {
  const { document, gBrowser } = win;
  const element = name => document.createElementNS(HTML, name);
  const tool = element('div');
  tool.className = 'blocked-popups';
  tool.hidden = true;
  const trigger = element('button');
  trigger.type = 'button';
  trigger.setAttribute('aria-expanded', 'false');
  const menu = element('div');
  menu.className = 'blocked-popup-list';
  menu.hidden = true;
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', '选择要打开的页面');
  tool.append(trigger, menu);
  bar.addTool(tool);

  const consumed = new WeakMap();
  let generation = 0, current, destroyed = false;
  function close() {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }
  function clear() {
    generation++;
    current = undefined;
    close();
    menu.replaceChildren();
    trigger.textContent = '';
    trigger.title = '';
    trigger.removeAttribute('aria-label');
    tool.hidden = true;
  }
  function active(tab, top) {
    return !destroyed && tab === gBrowser.selectedTab && !tab.closing && !document.fullscreenElement &&
      tab.linkedBrowser?.browsingContext?.currentWindowGlobal === top && canOpen(tab);
  }
  function target(report, redirect, browser) {
    const source = report.browsingContext;
    const frame = source?.currentWindowGlobal;
    if (!frame || frame.innerWindowId !== report.innerWindowId || source.top !== browser.browsingContext) return;
    const id = redirect ? 'redirect' : report.reportIndex;
    if ((!redirect && (!Number.isInteger(id) || id < 0)) || consumed.get(frame)?.has(id)) return;
    const spec = redirect ? report.redirectURISpec : report.popupWindowURISpec;
    if (typeof spec !== 'string' || spec.length > 32767 || !/^https?:\/\/[^/?#]+/i.test(spec) ||
        /^https?:\/\/[^/?#]*@/i.test(spec) || /[\x00-\x20\\]/.test(spec)) return;
    let uri;
    try { uri = new win.URL(spec); } catch { return; }
    if (!uri.hostname || uri.username || uri.password || uri.port === '0' || uri.hostname.replace(/\.$/, '') === 'home.shanshui.invalid') return;
    const label = (redirect ? '继续跳转' : '打开弹窗') + ' · ' + uri.host;
    return { frame, id, report, redirect, label };
  }
  function open(item) {
    if (!current?.items.includes(item)) return;
    const { tab, top, blocker } = current;
    const { report, redirect, frame, id } = item;
    if (!active(tab, top) || target(report, redirect, tab.linkedBrowser)?.frame !== frame) {
      refresh(true);
      return;
    }
    // Gecko retains the report after unblocking, even while the child loads.
    if (!consumed.has(frame)) consumed.set(frame, new Set());
    consumed.get(frame).add(id);
    clear();
    try {
      if (redirect) blocker.unblockRedirect(report.browsingContext, report.innerWindowId, report.redirectURISpec);
      else blocker.unblockPopup(report.browsingContext, report.innerWindowId, report.reportIndex);
    } finally {
      refresh();
    }
  }
  function show(tab, top, blocker, items) {
    if (!items.length) return;
    current = { tab, top, blocker, items };
    const multiple = items.length > 1;
    const text = multiple ? `已拦截 ${items.length} 个页面` : items[0].label;
    trigger.title = text;
    trigger.setAttribute('aria-label', text);
    trigger.textContent = text;
    if (multiple) {
      const counts = new Map();
      for (const item of items) counts.set(item.label, (counts.get(item.label) || 0) + 1);
      for (const [index, item] of items.entries()) {
        const button = element('button');
        button.type = 'button';
        // Two checkout links can differ only in their private path or query.
        button.textContent = counts.get(item.label) > 1
          ? `${item.label}（第 ${index + 1} 项）` : item.label;
        button.addEventListener('click', event => {
          if (!event.isTrusted || event.detail > 1 || menu.hidden) return;
          open(item);
        });
        menu.append(button);
      }
    }
    tool.hidden = false;
  }
  async function refresh(force = false) {
    const tab = gBrowser.selectedTab;
    const browser = tab?.linkedBrowser;
    const top = browser?.browsingContext?.currentWindowGlobal;
    if (!top || !active(tab, top)) return clear();
    // Passive title, status and permission refreshes must not dismiss a menu.
    if (!force && current?.top === top && current.tab === tab) return;
    clear();
    const revision = generation;
    const blocker = browser.popupAndRedirectBlocker;
    if (!blocker) return;
    try {
      const [popups, redirect] = await Promise.all([
        blocker.getBlockedPopupCount() ? blocker.getBlockedPopups() : [],
        blocker.isRedirectBlocked() ? blocker.getBlockedRedirect() : null
      ]);
      if (revision !== generation || !active(tab, top)) return;
      const items = popups.map(report => target(report, false, browser));
      if (redirect) items.push(target(redirect, true, browser));
      show(tab, top, blocker, items.filter(Boolean));
    } catch {
      // A source frame can close while the native actor is being queried.
    }
  }
  trigger.addEventListener('click', event => {
    if (!event.isTrusted || event.detail > 1 || !current || tool.hidden) return;
    if (current.items.length === 1) open(current.items[0]);
    else if (!menu.hidden) close();
    else {
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      menu.firstElementChild?.focus();
    }
  });
  tool.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.repeat) {
      event.preventDefault();
    } else if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close();
      trigger.focus();
    }
  });
  function outside(event) {
    if (!menu.hidden && !event.composedPath().includes(tool)) close();
  }
  function update(event) {
    if ((event.originalTarget || event.target) === gBrowser.selectedBrowser) refresh(true);
  }
  gBrowser.addEventListener('DOMUpdateBlockedPopups', update);
  gBrowser.addEventListener('DOMUpdateBlockedRedirect', update);
  gBrowser.tabContainer.addEventListener('TabSelect', refresh);
  win.addEventListener('fullscreenchange', refresh, true);
  win.addEventListener('pointerdown', outside, true);
  win.addEventListener('focusin', outside, true);
  win.addEventListener('blur', close);
  refresh();
  return {
    refresh,
    destroy() {
      destroyed = true;
      clear();
      gBrowser.removeEventListener('DOMUpdateBlockedPopups', update);
      gBrowser.removeEventListener('DOMUpdateBlockedRedirect', update);
      gBrowser.tabContainer.removeEventListener('TabSelect', refresh);
      win.removeEventListener('fullscreenchange', refresh, true);
      win.removeEventListener('pointerdown', outside, true);
      win.removeEventListener('focusin', outside, true);
      win.removeEventListener('blur', close);
      tool.remove();
    }
  };
}
