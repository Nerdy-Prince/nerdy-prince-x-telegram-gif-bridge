// Execute the REAL built service worker under a chrome.* stub and verify the
// message handlers respond (never hang), including the notifyPanel self-message
// that previously could drop the reply.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const code = readFileSync('dist/background/service-worker.js', 'utf8');

// ---- chrome stub ----
const listeners = [];
const storage = {};
let sendMessageCalls = 0;
let notifyThrew = false;

const chrome = {
  runtime: {
    onInstalled: { addListener() {} },
    onMessage: { addListener: (fn) => listeners.push(fn) },
    sendMessage: (msg) => {
      sendMessageCalls++;
      // Simulate "no receiver" → the real API rejects; our code must swallow it.
      return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
    },
  },
  action: { onClicked: { addListener() {} } },
  sidePanel: {
    setPanelBehavior: () => Promise.resolve(),
    open: () => Promise.reject(new Error('must be called during a user gesture')),
  },
  storage: {
    local: {
      get: async (k) => (typeof k === 'string' ? { [k]: storage[k] } : { ...storage }),
      set: async (o) => Object.assign(storage, o),
    },
  },
};

// Evaluate the SW with chrome + fetch injected.
globalThis.chrome = chrome;
globalThis.fetch = async (url) => {
  if (String(url).includes('syndication')) {
    return {
      ok: true,
      async json() {
        return {
          id_str: '2130021675483730209',
          mediaDetails: [
            {
              type: 'video',
              original_info: { width: 720, height: 720 },
              media_url_https: 'https://pbs.twimg.com/thumb.jpg',
              video_info: {
                variants: [
                  { type: 'video/mp4', bitrate: '2176000', src: 'https://video.twimg.com/vid/720x720/a.mp4' },
                ],
              },
            },
          ],
        };
      },
    };
  }
  throw new Error('net');
};

// Run the module code.
await import('data:text/javascript,' + encodeURIComponent(code));

assert.equal(listeners.length >= 1, true, 'onMessage listener registered');
const dispatch = (msg, sender) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('HANDLER HUNG (no response)')), 3000);
    const ret = listeners[0](msg, sender || {}, (resp) => {
      clearTimeout(timer);
      resolve(resp);
    });
    // return value true = async channel
    if (ret !== true && ret !== false) {
      // some impls return undefined; that's ok
    }
  });

// 1) BRIDGE_GIF must always answer, even though sidePanel.open rejects and the
//    notifyPanel self-message rejects.
{
  const resp = await dispatch(
    { type: 'BRIDGE_GIF', payload: { url: 'https://video.twimg.com/x.mp4', type: 'gif', width: 720, height: 720 } },
    { tab: { windowId: 42 } },
  );
  assert.equal(resp.ok, true, 'BRIDGE_GIF resolved ok');
  assert.ok(resp.id, 'returned an id');
  assert.equal(storage.queue.length, 1, 'queued one item');
  assert.equal(storage.queue[0].state, 'pending');
  console.log('  ✓ BRIDGE_GIF responds (survives sidePanel.open + self-message rejects)');
}

// 2) BRIDGE_GIF with no url answers an error (does not hang).
{
  const resp = await dispatch({ type: 'BRIDGE_GIF', payload: {} });
  assert.equal(resp.ok, false);
  assert.equal(resp.error, 'NO_URL');
  console.log('  ✓ BRIDGE_GIF without url returns an error, never hangs');
}

// 3) EXTRACT_TWEET returns media.
{
  const resp = await dispatch({
    type: 'EXTRACT_TWEET',
    tweetUrl: 'https://x.com/Amirho6ein/status/2130021675483730209',
    domCandidates: [],
  });
  assert.ok(Array.isArray(resp));
  assert.ok(resp.length >= 1, 'found media');
  assert.ok(resp[0].url.includes('video.twimg.com'));
  console.log('  ✓ EXTRACT_TWEET returns the mp4 for the real tweet');
}

// 4) Unknown message returns false and does not hang.
{
  const ret = listeners[0]({ type: 'NOPE' }, {}, () => {});
  assert.equal(ret, false);
  console.log('  ✓ unknown message returns false (no hang)');
}

console.log('  (notifyPanel self-message rejects were swallowed; calls:', sendMessageCalls, ')');
console.log('\nSERVICE WORKER TESTS PASSED');