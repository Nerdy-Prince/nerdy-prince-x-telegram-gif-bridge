// Background service worker (MV3).
//
// Deliberately node-free and tiny. It is a *router*: it keeps the persistent
// offscreen worker (which owns the Telegram session + queue) alive, forwards
// panel/content-script commands to it, and uses chrome.alarms so the queue keeps
// draining even when neither the panel nor the worker is otherwise running.
//
// Why an offscreen document at all: MV3 service workers are killed after ~30s of
// inactivity and cannot hold a long-lived WebSocket, so the GramJS client can't
// live here. The offscreen document is a real extension page that stays alive.

import { extractMediaFromTweet } from '../lib/x-extract.js';

const OFFSCREEN_PATH = 'offscreen/offscreen.html';
const KEEP_ALIVE_ALARM = 'np-heartbeat';

/* ----------------------------- offscreen mgmt ----------------------------- */

async function hasOffscreen() {
  try {
    if (chrome.runtime.getContexts) {
      const ctxs = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
      });
      return ctxs.length > 0;
    }
  } catch {
    /* fall through */
  }
  return false;
}

let creating = null; // de-dupe concurrent creates
async function ensureOffscreen() {
  if (await hasOffscreen()) return true;
  if (creating) {
    await creating;
    return true;
  }
  creating = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['WORKERS'],
      justification:
        'Maintain a long-lived Telegram (MTProto) session and keep downloading/uploading queued GIFs while the side panel is closed.',
    })
    .catch((e) => {
      // "Only a single offscreen document may be created" → it already exists.
      if (!/single offscreen|already exists/i.test(String(e?.message || e))) throw e;
    })
    .finally(() => {
      creating = null;
    });
  await creating;
  return true;
}

// Talk to the offscreen worker. Wakes/creates it first if needed, and retries
// briefly because createDocument can resolve before the document's script has
// registered its listener.
async function off(message, timeoutMs = 32000, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    await ensureOffscreen();
    try {
      return await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('OFFSCREEN_TIMEOUT'));
        }, timeoutMs);
        try {
          chrome.runtime.sendMessage({ to: 'off', ...message }, (resp) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const err = chrome.runtime.lastError;
            if (err) reject(new Error(err.message || 'runtime error'));
            else resolve(resp);
          });
        } catch (e) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(e);
          }
        }
      });
    } catch (e) {
      lastErr = e;
      // Only retry the "no listener yet" race; not a genuine timeout/handler error.
      if (!/Receiving end does not exist|Could not establish connection/i.test(String(e?.message || e)))
        throw e;
      await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw lastErr;
}

/* -------------------------------- alarms --------------------------------- */

async function heartbeat() {
  try {
    await ensureOffscreen();
    await off({ type: 'RUN' }, 10000).catch(() => {});
  } catch {
    /* ignore */
  }
}

function installAlarm() {
  // 1 min (the minimum on Chrome 116). Keeps the offscreen worker alive and
  // nudges the queue forward without needing the panel to be open.
  chrome.alarms.create(KEEP_ALIVE_ALARM, { periodInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  installAlarm();
  ensureOffscreen().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  installAlarm();
  ensureOffscreen().catch(() => {});
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === KEEP_ALIVE_ALARM) heartbeat();
});

/* ------------------------------- action click ----------------------------- */

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch {
    /* already open */
  }
});

/* ------------------------------ message router ---------------------------- */

// Commands the panel sends through us to the offscreen worker.
const PANEL_CMDS = new Set([
  'IS_AUTHORIZED',
  'SEND_CODE',
  'SUBMIT_CODE',
  'SUBMIT_PASSWORD',
  'GET_COUNT',
  'LOGOUT',
  'STATE',
  'ENQUEUE',
  'RUN',
  'RETRY',
  'RETRY_ALL',
  'REMOVE',
  'CLEAR_DONE',
]);

// Every handler is wrapped so a thrown error still produces a response and the
// caller never hangs with "خطا در ارتباط".
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  try {
    if (!msg || typeof msg !== 'object') return false;

    // Broadcasts to/from the offscreen worker are not ours to answer.
    if (msg.to === 'panel' || msg.to === 'off') return false;

    if (msg.type === 'BRIDGE_GIF') {
      handleBridgeGif(msg.payload, sender)
        .then((r) => sendResponse(r))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }

    if (msg.type === 'EXTRACT_TWEET') {
      extractMediaFromTweet(msg.tweetUrl, {
        domCandidates: msg.domCandidates || [],
        tweetId: msg.tweetId,
      })
        .then((media) => sendResponse(Array.isArray(media) ? media : []))
        .catch(() => sendResponse([]));
      return true;
    }

    if (PANEL_CMDS.has(msg.type)) {
      const { to, ...rest } = msg;
      off(rest)
        .then((resp) => sendResponse(resp || { ok: true }))
        .catch((e) =>
          sendResponse({
            ok: false,
            error: String(e?.message || e),
            message: String(e?.message || e),
          }),
        );
      return true;
    }

    if (msg.type === 'ENSURE_OFFSCREEN') {
      ensureOffscreen()
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }
  } catch (e) {
    try {
      sendResponse({ ok: false, error: String(e?.message || e) });
    } catch {
      /* ignore */
    }
    return false;
  }
  return false;
});

async function handleBridgeGif(payload, sender) {
  if (!payload || !payload.url) return { ok: false, error: 'NO_URL' };

  const item = {
    url: payload.url,
    poster: payload.poster || '',
    width: payload.width || null,
    height: payload.height || null,
    filename: payload.filename || `nerdy-${Date.now()}.mp4`,
    tweetId: payload.tweetId || null,
    type: payload.type || 'video',
  };

  // Open the side panel first so the user sees progress (best-effort).
  try {
    if (sender?.tab?.windowId != null) {
      await chrome.sidePanel.open({ windowId: sender.tab.windowId });
    }
  } catch {
    /* ignore */
  }

  const resp = await off({ type: 'ENQUEUE', items: [item] }, 10000).catch((e) => ({
    ok: false,
    error: String(e?.message || e),
  }));
  notifyPanel();
  return resp?.ok === false ? resp : { ok: true, id: item.filename };
}

// Best-effort notification to an open side panel. Never rejects.
function notifyPanel() {
  try {
    const p = chrome.runtime.sendMessage({ to: 'panel', type: 'QUEUE_ADDED' });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* no receiver — fine */
  }
}
