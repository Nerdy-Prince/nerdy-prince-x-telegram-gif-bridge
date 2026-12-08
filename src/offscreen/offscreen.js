// Persistent background worker (offscreen document).
//
// Why this exists: the MTProto client (GramJS) and the queue used to live in the
// side panel, so closing the panel froze every download and upload mid-flight,
// and the MV3 service worker cannot hold a long-lived WebSocket. An offscreen
// document is a real, long-lived extension page with full API access, so it can
// own the Telegram connection and the queue independently of the panel.
//
// It is the single writer of the `queue` storage key and the single owner of the
// Telegram session. The side panel and service worker talk to it by message.

import * as Telegram from '../lib/telegram.js';
import { Store, getLocal, setLocal } from '../lib/store.js';
import { createQueueRunner } from '../lib/queue-runner.js';

/* ------------------------------ queue runner ------------------------------ */

const runner = createQueueRunner({
  telegram: {
    isAuthorized: () => Telegram.isAuthorized(),
    addGifToSaved: (bytes, filename, opts) => Telegram.addGifToSaved(bytes, filename, opts),
  },
  load: async () => {
    // getLocal transparently proxies through the SW (offscreen has no storage).
    const queue = await getLocal('queue', []);
    return Array.isArray(queue) ? queue : [];
  },
  persist: async (queue) => {
    await setLocal('queue', Array.isArray(queue) ? queue : []);
  },
  getSettings: () => Store.getSettings(),
  onUpdate: (queue) => broadcastState(queue),
});

// Push the full queue to any listening side panel so the UI stays live even when
// the change was made by a retry/alarm rather than the panel itself.
function broadcastState(queue) {
  try {
    const p = chrome.runtime.sendMessage({ to: 'panel', type: 'STATE', queue });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* no panel open — fine */
  }
}

/* ------------------------------ messaging -------------------------------- */

function reply(sendResponse, fn) {
  Promise.resolve()
    .then(fn)
    .then((data) => sendResponse({ ok: true, ...(data || {}) }))
    .catch((e) => {
      const code = e?.code || e?.errorMessage || e?.message || String(e);
      sendResponse({ ok: false, error: code, message: String(e?.message || e) });
    });
}

const OTEL = {
  IS_AUTHORIZED: () => Telegram.isAuthorized().then((ok) => ({ authorized: !!ok })),
  SEND_CODE: (m) => Telegram.sendLoginCode(m.phone).then((r) => ({ isCodeViaApp: r.isCodeViaApp })),
  SUBMIT_CODE: (m) => Telegram.submitLoginCode(m.code).then((me) => ({ me })),
  SUBMIT_PASSWORD: (m) => Telegram.submitPassword(m.password).then((me) => ({ me })),
  GET_COUNT: () => Telegram.getSavedGifCount().then((count) => ({ count })),
  LOGOUT: () => Telegram.logout().then(() => ({ ok: true })),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.to !== 'off') return false;
  const type = msg.type;

  if (type in OTEL) {
    reply(sendResponse, () => OTEL[type](msg));
    return true;
  }

  switch (type) {
    case 'PING':
      reply(sendResponse, () => ({ alive: true }));
      return true;

    case 'STATE':
      reply(sendResponse, async () => ({ queue: await runner.getQueue() }));
      return true;

    case 'ENQUEUE':
      reply(sendResponse, async () => {
        const r = await runner.enqueueAll(msg.items, msg.tweetUrl);
        runner.processQueue('enqueue'); // fire and forget; updates stream back
        return r;
      });
      return true;

    case 'RUN':
      // Fire-and-forget: reply immediately so the caller's message channel never
      // times out while a long download/upload runs. Progress streams via STATE.
      reply(sendResponse, () => {
        runner.processQueue('cmd').catch(() => {});
        return { started: true };
      });
      return true;

    case 'RETRY':
      reply(sendResponse, async () => {
        const r = await runner.retryItem(msg.id);
        return { ...r, queue: await runner.getQueue() };
      });
      return true;

    case 'RETRY_ALL':
      reply(sendResponse, async () => {
        const r = await runner.retryAll();
        return { ...r, queue: await runner.getQueue() };
      });
      return true;

    case 'REMOVE':
      reply(sendResponse, async () => ({
        queue: (await runner.removeItem(msg.id)).queue ?? (await runner.getQueue()),
      }));
      return true;

    case 'CLEAR_DONE':
      reply(sendResponse, async () => {
        await runner.clearDone();
        return { queue: await runner.getQueue() };
      });
      return true;

    default:
      return false;
  }
});

/* -------------------------------- startup -------------------------------- */

// If the extension/offscreen was just (re)created while items were queued, pick
// them up immediately.
(async () => {
  try {
    const q = await runner.getQueue();
    if (q.some((it) => it.state === 'pending')) {
      runner.processQueue('startup');
    } else {
      broadcastState(q);
    }
  } catch {
    /* ignore */
  }
})();
