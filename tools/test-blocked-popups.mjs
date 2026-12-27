import assert from 'node:assert/strict';
import { installBlockedPopups } from '../internal/mullvad/desktop/BlockedPopups.sys.mjs';

class Element {
  children = [];
  listeners = new Map();
  attributes = new Map();
  append(...children) { this.children.push(...children); }
  get firstElementChild() { return this.children[0]; }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  removeEventListener(type, fn) { assert.equal(this.listeners.get(type), fn); this.listeners.delete(type); }
  fire(type, event = {}) { this.listeners.get(type)?.({ isTrusted: true, ...event }); }
  focus() { win.document.activeElement = this; }
  remove() { this.removed = true; }
}

const win = new Element();
win.URL = URL;
win.document = { createElementNS: () => new Element() };
const gBrowser = win.gBrowser = new Element();
gBrowser.tabContainer = new Element();
const top = { currentWindowGlobal: { innerWindowId: 5 } };
top.top = top;
const frame = { top, currentWindowGlobal: { innerWindowId: 6 } };
const opened = [];
let reports = [], redirect, allowed = true, tool;
const blocker = {
  getBlockedPopupCount: () => reports.length,
  getBlockedPopups: async () => reports,
  isRedirectBlocked: () => !!redirect,
  getBlockedRedirect: async () => redirect,
  unblockPopup: (...args) => opened.push(['popup', ...args]),
  unblockRedirect: (...args) => opened.push(['redirect', ...args])
};
const browser = gBrowser.selectedBrowser = { browsingContext: top, popupAndRedirectBlocker: blocker };
const tab = gBrowser.selectedTab = { linkedBrowser: browser };
const popup = (popupWindowURISpec, reportIndex = 0) => ({ browsingContext: frame, innerWindowId: 6, reportIndex, popupWindowURISpec });
const ui = installBlockedPopups(win, { addTool(control) { tool = control; } }, candidate => allowed && candidate === tab);
const [trigger, menu] = tool.children;
const settle = () => new Promise(resolve => setImmediate(resolve));
async function update() {
  gBrowser.fire('DOMUpdateBlockedPopups', { originalTarget: browser });
  await settle();
}
assert.ok(tool.hidden);
reports = ['about:blank', 'file:///example', 'javascript:void(0)', 'data:,text', 'https://user:secret@provider.test/',
  'https://@provider.test/', 'https://home.shanshui.invalid/', 'https://other.test:0', 'https://other.test\\fake', 'https:///missing'].map(popup);
await update();
assert.ok(tool.hidden);
reports = [popup('https://pay.test/order?secret=demo#checkout')];
await update();
assert.equal(trigger.textContent, '打开弹窗 · pay.test');
assert.equal(trigger.title, trigger.textContent);
assert.equal(trigger.attributes.get('aria-label'), trigger.textContent);
trigger.fire('click', { isTrusted: false });
assert.equal(opened.length, 0);
trigger.fire('click');
trigger.fire('click');
await update();
assert.deepEqual(opened, [['popup', frame, 6, 0]]);
assert.ok(tool.hidden, 'a consumed native report stays hidden');

reports.push(popup('https://other.test/private', 1), popup('https://third.test/private', 2));
redirect = { browsingContext: top, innerWindowId: 5, redirectURISpec: 'http://next.test:8080/path?payment=demo' };
gBrowser.fire('DOMUpdateBlockedRedirect', { target: browser });
await settle();
trigger.fire('click');
assert.equal(menu.hidden, false);
assert.deepEqual(menu.children.map(item => item.textContent), ['打开弹窗 · other.test', '打开弹窗 · third.test', '继续跳转 · next.test:8080']);
await ui.refresh();
assert.equal(menu.hidden, false, 'unrelated UI updates keep the menu open');
const entry = menu.children[1];
entry.fire('click', { isTrusted: false });
entry.fire('click', { detail: 2 });
assert.equal(opened.length, 1);
entry.fire('click');
entry.fire('click');
await settle();
assert.deepEqual(opened.at(-1), ['popup', frame, 6, 2]);
assert.equal(opened.length, 2);
trigger.fire('click');
entry.fire('click');
assert.equal(opened.length, 2, 'a discarded entry must not open another report in the refreshed menu');
const stale = menu.children[0];
win.fire('pointerdown', { composedPath: () => [] });
stale.fire('click');
assert.equal(opened.length, 2);
trigger.fire('click');
menu.children[1].fire('click');
await settle();
assert.deepEqual(opened.at(-1), ['redirect', top, 5, redirect.redirectURISpec]);
assert.equal(trigger.textContent, '打开弹窗 · other.test');
trigger.fire('click', { detail: 2 });
assert.equal(opened.length, 3, 'a double click must not approve the remaining target');
frame.currentWindowGlobal = { innerWindowId: 8 };
trigger.fire('click');
await settle();
assert.ok(tool.hidden);
assert.equal(opened.length, 3);

reports = [{ ...popup('https://isolated.test/'), browsingContext: { top: {}, currentWindowGlobal: { innerWindowId: 6 } } }];
await update();
assert.ok(tool.hidden);
reports = [0, 1].map(index => ({ ...popup(`https://provider.test/?order=${index}`, index), innerWindowId: 8 }));
await update();
trigger.fire('click');
assert.deepEqual(menu.children.map(item => item.textContent), ['打开弹窗 · provider.test（第 1 项）', '打开弹窗 · provider.test（第 2 项）']);
const replaced = menu.children[1];
reports = [{ ...popup('https://provider.test/'), innerWindowId: 8 }];
await update();
replaced.fire('click');
assert.equal(opened.length, 3, 'refresh invalidates previous choices');
allowed = false;
trigger.fire('click');
assert.ok(tool.hidden);
allowed = true;
const delayed = Promise.withResolvers();
blocker.getBlockedPopups = () => delayed.promise;
const read = ui.refresh();
gBrowser.selectedTab = { linkedBrowser: {} };
gBrowser.tabContainer.fire('TabSelect');
gBrowser.selectedTab = tab;
delayed.resolve(reports);
await read;
assert.ok(tool.hidden, 'a late result must not survive switching away and back');
const changed = ui.refresh();
top.currentWindowGlobal = { innerWindowId: 9 };
await changed;
assert.ok(tool.hidden, 'a late result must not survive navigation');
const pending = ui.refresh();
ui.destroy();
await pending;
assert.ok(tool.removed && tool.hidden);
assert.equal(gBrowser.listeners.size + gBrowser.tabContainer.listeners.size + win.listeners.size, 0);
assert.equal(opened.length, 3);
console.log('Blocked popups: scoped single approvals, redirects, isolation and stale result handling passed.');
