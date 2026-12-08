// Framework-free queue runner.
//
// It owns the GIF queue: download a clip from X, upload it to Telegram as a
// saved GIF, track per-item state/progress, and recover from slow or hung work.
//
// It touches no DOM and no chrome.* APIs, so it can run inside the offscreen
// document in production (where it survives the side panel being closed) and be
// unit-tested directly in node.

export const STATE = {
  PENDING: 'pending',
  WORKING: 'working',
  DONE: 'done',
  ERROR: 'error',
};

// A failed fetch/timeout is (almost always) the user's network, and we say so
// distinctly instead of a generic "download failed" — the user explicitly asked
// to know whether the problem is their connection.
export function isNetError(e) {
  const m = String(e?.message || e?.name || e || '');
  if (/Failed to fetch|NetworkError|net::|Load failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(m))
    return true;
  if (/AbortError|طول کشید|timed out|timeout/i.test(m)) return true;
  return false;
}

const ERR_MAP = {
  NO_CREDENTIALS: 'اول کلیدهای API را وارد کن.',
  NOT_AUTHORIZED: 'ابتدا وارد اکانت شو.',
  PHONE_NUMBER_INVALID: 'شمارهٔ موبایل نامعتبر است.',
  PHONE_CODE_INVALID: 'کد وارد‌شده درست نیست.',
  PHONE_CODE_EXPIRED: 'کد منقضی شده؛ دوباره درخواست کن.',
  PASSWORD_HASH_INVALID: 'رمز دو مرحله‌ای اشتباه است.',
  FLOOD_WAIT: 'تلگرام فعلاً محدودیت گذاشته؛ کمی بعد تلاش کن.',
  UPLOAD_FAILED: 'آپلود فایل ناموفق بود.',
  GIF_ID_INVALID: 'تلگرام این فایل را به‌عنوان گیف قبول نکرد.',
  FILE_PARTS_INVALID: 'فایل ناقص ارسال شد؛ دوباره تلاش کن.',
  VIDEO_FILE_INVALID: 'فرمت ویدیو برای تلگرام قابل خواندن نبود.',
  MEDIA_EMPTY: 'فایل خالی یا ناقص بود.',
};

export function describeError(e) {
  const m = String(e?.errorMessage || e?.message || e || '');
  // Message-source first (network) so the user gets an actionable hint.
  if (/دانلود طول کشید|AbortError|timed out/i.test(m)) return 'دانلود طول کشید — شبکه کند است';
  if (isNetError(e) && /fetch|Network|Load failed|net::/i.test(m))
    return 'خطای شبکه — اتصال اینترنت را بررسی کن';
  for (const k of Object.keys(ERR_MAP)) if (m.includes(k)) return ERR_MAP[k];
  if (/^دانلود ناموفق|^آپلود/.test(m)) return m.slice(0, 80);
  return m.replace(/^.*?: /, '').slice(0, 90) || 'خطای نامشخص';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pickFilename(url, type) {
  const m = String(url || '').match(/\/([^/?]+)\.(mp4|m3u8|jpg|jpeg|png|webp)/);
  const base = (m && m[1]) || `nerdy-${Date.now()}`;
  const ext = type === 'gif' ? 'mp4' : 'mp4';
  return `${base.slice(0, 40)}.${ext}`;
}

function withTimeout(promise, ms, message) {
  let t;
  const timeout = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

export function createQueueRunner(options = {}) {
  const {
    telegram, // { isAuthorized(), addGifToSaved(bytes, filename, opts) }
    load, // async () => queue[]
    persist, // async (queue) => void
    onUpdate = () => {}, // (queue) => void — UI broadcast
    getSettings = async () => ({ autoDelete: true }),
    fetchImpl = (...a) => fetch(...a),
    downloadTimeoutMs = 90000,
    uploadTimeoutMs = 300000,
    downloadTries = 2,
    keepDone = 3,
  } = options;

  let queue = [];
  let processing = false;
  let seq = 0;
  let loaded = false;

  const publish = () => onUpdate(queue);

  async function ensureLoaded() {
    if (loaded) return queue;
    const q = await load();
    queue = Array.isArray(q) ? q : [];
    loaded = true;
    return queue;
  }

  async function save() {
    await persist(queue);
  }

  function find(id) {
    return queue.find((x) => x.id === id);
  }

  function patch(id, obj) {
    const it = find(id);
    if (!it) return;
    Object.assign(it, obj);
    publish();
  }

  /* ------------------------------ downloads ------------------------------ */

  async function downloadOnce(url, onProgress) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    let res;
    try {
      res = await fetchImpl(url, { signal: controller.signal, credentials: 'omit' });
    } catch (e) {
      clearTimeout(timeout);
      throw new Error(e.name === 'AbortError' ? 'دانلود طول کشید' : 'Failed to fetch');
    }
    if (!res.ok) {
      clearTimeout(timeout);
      throw new Error(`دانلود ناموفق (${res.status})`);
    }
    const total = Number(res.headers?.get?.('content-length')) || 0;
    if (!res.body || !total) {
      const buf = new Uint8Array(await res.arrayBuffer());
      clearTimeout(timeout);
      return buf;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (received > 200 * 1024 * 1024) throw new Error('فایل خیلی بزرگ بود');
        onProgress?.(received / total);
      }
    } finally {
      clearTimeout(timeout);
    }
    const out = new Uint8Array(received);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  async function downloadBytes(url, onProgress) {
    let lastErr;
    for (let attempt = 0; attempt < downloadTries; attempt++) {
      try {
        return await withTimeout(downloadOnce(url, onProgress), downloadTimeoutMs, 'دانلود طول کشید');
      } catch (e) {
        lastErr = e;
        if (attempt < downloadTries - 1) await sleep(700 * (attempt + 1));
      }
    }
    throw lastErr;
  }

  /* ------------------------------- queue ops ----------------------------- */

  async function enqueueAll(mediaList, tweetUrl) {
    await ensureLoaded();
    const list = Array.isArray(mediaList) ? mediaList : [mediaList];
    for (const m of list) {
      if (!m || !m.url) continue;
      queue.push({
        id: `${Date.now()}-${seq++}`,
        url: m.url,
        poster: m.poster || '',
        width: m.width || null,
        height: m.height || null,
        filename: m.filename || pickFilename(m.url, m.type),
        tweetId: m.tweetId || tweetUrl || null,
        label: m.type === 'gif' ? 'گیف X' : 'ویدیو X',
        detail: `${m.width || '?'}×${m.height || '?'}`,
        state: STATE.PENDING,
        progress: 0,
        createdAt: Date.now(),
      });
    }
    await save();
    publish();
    return { queued: list.length };
  }

  async function retryItem(id) {
    await ensureLoaded();
    const it = find(id);
    if (!it) return { ok: false };
    Object.assign(it, { state: STATE.PENDING, progress: 0, detail: 'آمادهٔ تلاش مجدد' });
    await save();
    publish();
    processQueue('retry');
    return { ok: true };
  }

  async function retryAll() {
    await ensureLoaded();
    let n = 0;
    for (const it of queue) {
      if (it.state === STATE.ERROR || it.state === STATE.PENDING) {
        Object.assign(it, { state: STATE.PENDING, progress: 0, detail: 'آمادهٔ تلاش مجدد' });
        n++;
      }
    }
    await save();
    publish();
    if (n) processQueue('retry-all');
    return { retried: n };
  }

  async function removeItem(id) {
    await ensureLoaded();
    queue = queue.filter((x) => x.id !== id);
    await save();
    publish();
    return { ok: true };
  }

  async function clearDone() {
    await ensureLoaded();
    queue = queue.filter((x) => x.state !== STATE.DONE);
    await save();
    publish();
    return { ok: true };
  }

  async function pruneDone() {
    const done = queue.filter((x) => x.state === STATE.DONE);
    if (done.length <= keepDone) return;
    const keepIds = new Set(
      done
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, keepDone)
        .map((x) => x.id),
    );
    queue = queue.filter((x) => x.state !== STATE.DONE || keepIds.has(x.id));
    await save();
  }

  // Anything left "working" from a previous (killed) session is retryable, never
  // permanently stuck.
  async function repairStuck() {
    let repaired = false;
    for (const it of queue) {
      if (it.state === STATE.WORKING) {
        Object.assign(it, { state: STATE.PENDING, progress: 0, detail: 'آمادهٔ تلاش مجدد' });
        repaired = true;
      }
    }
    if (repaired) await save();
    return repaired;
  }

  /* ------------------------------ the runner ----------------------------- */

  async function processQueue(reason = 'manual') {
    await ensureLoaded();
    if (processing) return { started: false, reason: 'busy' };

    await repairStuck();
    if (!queue.some((q) => q.state === STATE.PENDING)) {
      publish();
      return { started: false, reason: 'empty' };
    }

    processing = true;
    let ranAtLeastOne = false;
    try {
      const settings = await getSettings();
      const workIds = queue.filter((q) => q.state === STATE.PENDING).map((q) => q.id);

      for (const id of workIds) {
        const item = find(id);
        if (!item || item.state !== STATE.PENDING) continue;

        // Stop if the user isn't signed in; leave the rest queued, not failed.
        let authorized = false;
        try {
          authorized = await telegram.isAuthorized();
        } catch {
          authorized = false;
        }
        if (!authorized) {
          patch(id, { state: STATE.PENDING, detail: 'منتظر ورود به تلگرام' });
          break;
        }

        ranAtLeastOne = true;
        patch(id, { state: STATE.WORKING, progress: 0, detail: 'دریافت از X…' });
        try {
          const bytes = await downloadBytes(item.url, (p) =>
            patch(id, { progress: p * 0.35, detail: `دریافت ${Math.round(p * 100)}%` }),
          );
          patch(id, { detail: 'آپلود به تلگرام…' });
          const res = await withTimeout(
            telegram.addGifToSaved(bytes, item.filename, {
              width: item.width,
              height: item.height,
              keepMessage: settings.autoDelete === false,
              onProgress: (p) =>
                patch(id, { progress: 0.35 + p * 0.65, detail: `آپلود ${Math.round(p * 100)}%` }),
            }),
            uploadTimeoutMs,
            'آپلود طول کشید',
          );
          patch(id, {
            state: STATE.DONE,
            progress: 1,
            detail: res?.strippedAudio ? 'گیف شد (صدا حذف شد)' : 'به ذخیره‌شده‌ها اضافه شد',
          });
        } catch (e) {
          patch(id, {
            state: STATE.ERROR,
            progress: 0,
            netError: isNetError(e),
            detail: describeError(e),
          });
        }
        await save();
        publish();
      }

      await pruneDone();
      await save();
      publish();
    } finally {
      processing = false;
    }

    // Items may have arrived while we were busy — pick them up right away.
    if (queue.some((q) => q.state === STATE.PENDING) && ranAtLeastOne) {
      return processQueue('drain');
    }
    return { started: true };
  }

  return {
    // state
    getQueue: async () => {
      await ensureLoaded();
      return queue;
    },
    hasPending: async () => {
      await ensureLoaded();
      return queue.some((q) => q.state === STATE.PENDING);
    },
    isProcessing: () => processing,
    // commands
    enqueueAll,
    processQueue,
    retryItem,
    retryAll,
    removeItem,
    clearDone,
    repairStuck,
  };
}
