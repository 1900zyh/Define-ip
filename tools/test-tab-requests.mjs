import assert from 'node:assert/strict';

// Exercise the shipped listener with the same channel metadata Gecko supplies.
let authorize;
globalThis.ChromeUtils = { importESModule: () => ({ WebRequest: { onBeforeRequest: {
  addListener(listener) { authorize = listener; },
  removeListener() {}
} } }) };
const { watchTabRequests } = await import('../internal/mullvad/desktop/TabRequests.sys.mjs');
const blocked = [], sent = [];
const watcher = watchTabRequests({ tabs: new Map([[7, { id: 'managed', guarded: true }]]), win: globalThis,
  block: kind => blocked.push(kind), send: event => sent.push(event) });
const target = 'https://fixture.test/resource';
for (const metadata of [
  { originUrl: 'https://fixture.test/worker.js' },
  { documentUrl: 'https://fixture.test/page' },
  { originUrl: 'moz-extension://test/background', documentUrl: 'https://fixture.test/' },
  {}, { originUrl: 'about:blank' }
]) {
  assert.deepEqual(authorize({ tabId: -1, url: target, ...metadata }), { cancel: true });
}
assert.equal(blocked.length, 5);
assert.equal(authorize({ tabId: -1, url: target, originUrl: 'moz-extension://test/background.html' }), undefined);
assert.equal(authorize({ tabId: -1, url: target, originUrl: 'chrome://browser/content/browser.xhtml' }), undefined);
assert.deepEqual(authorize({ tabId: 8, url: target }), { cancel: true });
const decision = authorize({ tabId: 7, url: target, method: 'GET', type: 'script' });
assert.equal(sent.length, 1);
watcher.decide({ context: 'managed', request: sent[0].request.request, allow: true });
assert.deepEqual(await decision, { cancel: false });
watcher.close();

// Keep the original POST in Gecko until the window and the host agree on
// its native tab. Never put the body into a controller message.
const post = { tabId: 9, url: target, method: 'POST', type: 'main_frame', requestBody: { order: 'private' } };
function popupFixture() {
  const events = [];
  let expire, discarded = 0;
  const child = { id: 'child', popupParent: 'merchant', guarded: false, validOpener: () => true, discardPopup() { discarded++; } };
  const win = {
    setTimeout(fn) { expire = fn; return fn; },
    clearTimeout(id) { if (id === expire) expire = null; }
  };
  const watcher = watchTabRequests({
    tabs: new Map([[9, child], [10, { id: 'other' }]]), win,
    send: event => events.push(event), popup: tab => tab === child
  });
  return {
    events, watcher,
    bind() { child.guarded = true; delete child.popupParent; },
    navigateOpener() { child.validOpener = () => false; },
    decide(fields = {}) {
      watcher.decide({ context: 'child', request: events[0].request.request, allow: true, keepPopup: true, ...fields });
    },
    timeout() { expire(); },
    get discarded() { return discarded; }
  };
}

const checkout = popupFixture();
assert.deepEqual(authorize({ ...post, tabId: 10 }), { cancel: true });
assert.deepEqual(authorize({ ...post, type: 'script' }), { cancel: true });
const original = authorize(post);
assert.deepEqual(authorize(post), { cancel: true }, 'no second pending channel per child');
assert.deepEqual(checkout.events, [{
  context: 'child', popupParent: 'merchant', document: true,
  request: { request: '1', url: target, method: 'POST' }
}]);
checkout.decide({ context: 'other', allow: false });
checkout.bind();
assert.deepEqual(authorize(post), { cancel: true }, 'still waiting for final policy');
checkout.decide();
checkout.decide({ allow: false });
assert.deepEqual(await original, { cancel: false });
assert.equal(checkout.discarded, 0);
const followUp = authorize({ ...post, method: 'GET' });
assert.equal(checkout.events[1].popupParent, undefined);
checkout.watcher.decide({ context: 'child', request: '2', allow: false });
assert.deepEqual(await followUp, { cancel: true }, 'redirect gets an independent authorization');
checkout.watcher.close();

for (const scenario of ['unbound', 'timeout', 'closed', 'disconnect', 'lost reply', 'stale opener', 'domain prompt']) {
  const fixture = popupFixture();
  const pending = authorize(post);
  if (scenario !== 'unbound') fixture.bind();
  switch (scenario) {
    case 'timeout': fixture.timeout(); break;
    case 'closed': fixture.watcher.closeTab('child'); break;
    case 'disconnect': fixture.watcher.close(); break;
    case 'lost reply': fixture.decide({ keepPopup: false }); break;
    case 'stale opener': fixture.navigateOpener(); fixture.decide(); break;
    case 'domain prompt': fixture.decide({ allow: false }); break;
    case 'unbound': fixture.decide(); break;
  }
  fixture.decide();
  assert.deepEqual(await pending, { cancel: true }, scenario);
  assert.equal(fixture.discarded, scenario === 'domain prompt' ? 0 : 1, scenario);
  fixture.watcher.close();
}
console.log('Gecko request attribution checks passed.');
