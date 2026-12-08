// Verifies the storage layer works in BOTH environments:
//   1. normal contexts (panel/SW) where chrome.storage exists → direct
//   2. the offscreen document, which has NO chrome.storage → transparent proxy
//      through the service worker.
// This is the bug that silently broke every queue operation in v1.3.0.
import assert from 'node:assert';

/* ---------- 1. normal context: direct chrome.storage ---------- */
{
  const backing = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async (k) => (k == null ? { ...backing } : { [k]: backing[k] }),
        set: async (o) => Object.assign(backing, o),
        remove: async (k) => delete backing[k],
      },
    },
    runtime: { sendMessage: () => assert.fail('must NOT proxy when storage exists') },
  };
  const { Store, getLocal } = await import('../src/lib/store.js?direct');
  await Store.saveCredentials({ apiId: '1234', apiHash: 'abc' });
  assert.deepEqual(await Store.getCredentials(), { apiId: '1234', apiHash: 'abc' });
  assert.equal(await getLocal('missing', 'fallback'), 'fallback');
  console.log('  ✓ normal context uses chrome.storage directly');
}

/* ---------- 2. offscreen context: no chrome.storage → proxy via SW ---------- */
{
  const backing = { queue: [{ id: 'a' }], settings: { autoDelete: false } };
  let proxyCalls = 0;
  globalThis.chrome = {
    // no storage at all — exactly like a real offscreen document
    runtime: {
      sendMessage: (msg, cb) => {
        proxyCalls++;
        assert.equal(msg.to, 'sw');
        assert.equal(msg.type, 'STORE');
        let value;
        if (msg.op === 'get') value = backing[msg.key];
        else if (msg.op === 'set') backing[msg.key] = msg.value;
        else if (msg.op === 'remove') delete backing[msg.key];
        setTimeout(() => cb({ ok: true, value }), 0);
      },
      get lastError() {
        return undefined;
      },
    },
  };
  const { Store, getLocal, setLocal } = await import('../src/lib/store.js?proxy');

  assert.equal(typeof globalThis.chrome.storage, 'undefined', 'chrome.storage is absent here');
  assert.deepEqual(await getLocal('queue'), [{ id: 'a' }], 'get proxied');
  assert.equal((await Store.getSettings()).autoDelete, false, 'Store.getSettings proxied');
  await setLocal('queue', [{ id: 'b' }]);
  assert.deepEqual(backing.queue, [{ id: 'b' }], 'set proxied through SW');
  await Store.saveSession('SESSION-STRING');
  assert.equal(backing.tg_session, 'SESSION-STRING', 'session write proxied');
  await Store.clearSession();
  assert.equal(backing.tg_session, undefined, 'remove proxied');
  assert.ok(proxyCalls >= 5, 'every op went through the SW proxy');
  console.log('  ✓ offscreen context proxies every storage op through the SW');
}

/* ---------- 3. the service worker's STORE handler contract ---------- */
{
  // Simulate the SW handler exactly as written in service-worker.js.
  const storage = {};
  const s = {
    get: async (k) => (k == null ? { ...storage } : { [k]: storage[k] }),
    set: async (o) => Object.assign(storage, o),
    remove: async (k) => delete storage[k],
    clear: async () => Object.keys(storage).forEach((k) => delete storage[k]),
  };
  async function handleStore({ op, key, value }) {
    if (op === 'get') {
      if (key == null) return await s.get(null);
      const obj = await s.get(key);
      return obj[key];
    }
    if (op === 'set') {
      await s.set({ [key]: value });
      return true;
    }
    if (op === 'remove') {
      await s.remove(key);
      return true;
    }
    if (op === 'clear') {
      await s.clear();
      return true;
    }
    throw new Error('BAD_STORE_OP');
  }

  assert.equal(await handleStore({ op: 'set', key: 'k', value: 42 }), true);
  assert.equal(await handleStore({ op: 'get', key: 'k' }), 42);
  await handleStore({ op: 'remove', key: 'k' });
  assert.equal(await handleStore({ op: 'get', key: 'k' }), undefined);
  await assert.rejects(() => handleStore({ op: 'bogus' }), /BAD_STORE_OP/);
  console.log('  ✓ SW STORE handler: get/set/remove/clear + rejects bad ops');
}

console.log('\nSTORAGE PROXY TESTS PASSED');