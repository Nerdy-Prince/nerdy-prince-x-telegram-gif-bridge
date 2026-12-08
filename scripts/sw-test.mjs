// Execute the REAL built service worker under a chrome.* stub and verify:
//   - it registers a message listener,
//   - it routes panel commands to the offscreen worker (creating it first),
//   - BRIDGE_GIF enqueues via offscreen and always answers (never hangs),
//   - EXTRACT_TWEET still works,
//   - unknown/foreign messages return false (no hang).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const code = readFileSync('dist/background/service-worker.js', 'utf8');

// ---- chrome stub ----
const listeners = [];
let offscreenCreated = 0;
let offscreenExists = false;
const offMessages = []; // messages delivered to the "offscreen worker"

const chrome = {
  runtime: {
    id: 'test',
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    getURL: (p) => `chrome-extension://test/${p}`,
    getContexts: async ({ contextTypes }) =>
      contextTypes.includes('OFFSCREEN_DOCUMENT') && offscreenExists ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : [],
    onMessage: { addListener: (fn) => listeners.push(fn) },
    sendMessage: (msg, cb) => {
      // Router → offscreen worker.
      if (msg && msg.to === 'off') {
        offMessages.push(msg);
        // Simulate the offscreen worker replying.
        const resp =
          msg.type === 'ENQUEUE'
            ? { ok: true, queued: (msg.items || []).length }
            : { ok: true };
        if (typeof cb === 'function') setTimeout(() => cb(resp), 0);
        return;
      }
      // Broadcasts destined for the panel: reject (no panel open) — must be swallowed.
      const err = new Error('Could not establish connection. Receiving end does not exist.');
      if (typeof cb === 'function') setTimeout(() => cb(undefined), 0);
      return Promise.reject(err);
    },
  },
  offscreen: {
    createDocument: async () => {
      offscreenCreated++;
      offscreenExists = true;
    },
  },
  alarms: { create() {}, onAlarm: { addListener() {} } },
  action: { onClicked: { addListener() {} } },
  sidePanel: {
    setPanelBehavior: () => Promise.resolve(),
    open: () => Promise.reject(new Error('must be called during a user gesture')),
  },
  storage: {
    local: { get: async () => ({}), set: async () => {} },
  },
};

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
    listeners[0](msg, sender || {}, (resp) => {
      clearTimeout(timer);
      resolve(resp);
    });
  });

// 1) BRIDGE_GIF enqueues through the offscreen worker and answers.
{
  const resp = await dispatch(
    { type: 'BRIDGE_GIF', payload: { url: 'https://video.twimg.com/x.mp4', type: 'gif', width: 720, height: 720 } },
    { tab: { windowId: 42 } },
  );
  assert.equal(resp.ok, true, 'BRIDGE_GIF resolved ok');
  assert.ok(
    offMessages.some((m) => m.type === 'ENQUEUE'),
    'BRIDGE_GIF routed ENQUEUE to the offscreen worker',
  );
  assert.ok(offscreenCreated >= 1, 'created the offscreen document first');
  console.log('  ✓ BRIDGE_GIF → ENQUEUE to offscreen (survives sidePanel.open + broadcast rejects)');
}

// 2) Panel command (RUN) is routed to offscreen and answered.
{
  const resp = await dispatch({ type: 'RUN' });
  assert.equal(resp.ok, true);
  assert.ok(offMessages.some((m) => m.type === 'RUN'), 'RUN forwarded to offscreen');
  console.log('  ✓ panel commands (RUN) are forwarded to the offscreen worker');
}

// 3) STATE is routed to offscreen.
{
  const resp = await dispatch({ type: 'STATE' });
  assert.equal(resp.ok, true);
  assert.ok(offMessages.some((m) => m.type === 'STATE'));
  console.log('  ✓ STATE forwarded to offscreen');
}

// 4) BRIDGE_GIF with no url answers an error (does not hang).
{
  const resp = await dispatch({ type: 'BRIDGE_GIF', payload: {} });
  assert.equal(resp.ok, false);
  assert.equal(resp.error, 'NO_URL');
  console.log('  ✓ BRIDGE_GIF without url returns an error, never hangs');
}

// 5) EXTRACT_TWEET returns media.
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

// 6) Foreign / unknown messages return false and do not hang.
{
  assert.equal(listeners[0]({ type: 'NOPE' }, {}, () => {}), false);
  assert.equal(listeners[0]({ to: 'panel', type: 'STATE' }, {}, () => {}), false, 'panel broadcasts ignored');
  assert.equal(listeners[0]({ to: 'off', type: 'RUN' }, {}, () => {}), false, 'off broadcasts ignored');
  console.log('  ✓ unknown/foreign messages return false (no hang)');
}

console.log('\nSERVICE WORKER TESTS PASSED');
