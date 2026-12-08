// Background service worker (MV3).
// Deliberately node-free and tiny: relays "add this gif" messages from the X
// content script into storage, opens the side panel, and nudges an open panel
// to process the queue. It also serves EXTRACT_TWEET for the panel/paste path.

import { extractMediaFromTweet } from '../lib/x-extract.js';

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch {
    /* already open */
  }
});

// Every handler is wrapped so a thrown error still produces a response and the
// content script never hangs with "خطا در ارتباط".
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  try {
    if (msg?.type === 'BRIDGE_GIF') {
      handleBridgeGif(msg.payload, sender)
        .then((r) => sendResponse(r))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true; // keep the channel open for the async response
    }
    if (msg?.type === 'EXTRACT_TWEET') {
      extractMediaFromTweet(msg.tweetUrl, {
        domCandidates: msg.domCandidates || [],
        tweetId: msg.tweetId,
      })
        .then((media) => sendResponse(Array.isArray(media) ? media : []))
        .catch(() => sendResponse([]));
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

// Best-effort notification to an open side panel. Never rejects, never targets
// the service worker itself in a way that could disturb the reply.
function notifyPanel() {
  try {
    const p = chrome.runtime.sendMessage({ type: 'QUEUE_ADDED' });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* no receiver — fine */
  }
}

async function handleBridgeGif(payload, sender) {
  if (!payload || !payload.url) return { ok: false, error: 'NO_URL' };

  const { queue = [] } = await chrome.storage.local.get('queue');
  const list = Array.isArray(queue) ? queue : [];
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  list.push({
    id,
    url: payload.url,
    poster: payload.poster || '',
    width: payload.width || null,
    height: payload.height || null,
    filename: payload.filename || `nerdy-${Date.now()}.mp4`,
    tweetId: payload.tweetId || null,
    label: payload.type === 'gif' ? 'گیف X' : 'ویدیو X',
    detail: `${payload.width || '?'}×${payload.height || '?'}`,
    state: 'pending',
    progress: 0,
    createdAt: Date.now(),
  });
  await chrome.storage.local.set({ queue: list });

  // Open the side panel so the user sees progress (best-effort, non-blocking).
  try {
    if (sender?.tab?.windowId != null) {
      await chrome.sidePanel.open({ windowId: sender.tab.windowId });
    }
  } catch {
    /* ignore */
  }

  notifyPanel();
  return { ok: true, id };
}