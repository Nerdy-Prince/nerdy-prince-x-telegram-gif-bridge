// Side panel controller — the brain of the UI.
import * as Telegram from '../lib/telegram.js';
import { Store } from '../lib/store.js';
import { extractMediaFromTweet } from '../lib/x-extract.js';

const $ = (id) => document.getElementById(id);
const views = ['welcome', 'creds', 'login', 'hub'];

function show(view) {
  views.forEach((v) => ($(`view-${v}`).hidden = v !== view));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ----------------------------- toasts ----------------------------- */
function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 320);
  }, 3800);
}

/* --------------------------- queue store --------------------------- */
let queue = [];
let processing = false;

async function loadQueue() {
  const { queue: q } = await chrome.storage.local.get('queue');
  queue = Array.isArray(q) ? q : [];
  renderQueue();
}

async function saveQueue() {
  await chrome.storage.local.set({ queue });
}

// Sort so active work is on top and finished items fall to the bottom, then by
// recency. This keeps the list tidy and keeps what you're actually doing visible.
const STATE_ORDER = { working: 0, pending: 1, error: 2, done: 3 };
function sortedQueue() {
  return [...queue].sort((a, b) => {
    const s = (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9);
    if (s !== 0) return s;
    return (b.createdAt || 0) - (a.createdAt || 0); // newest first within a group
  });
}

function renderQueue() {
  const list = $('queue-list');
  const doneCount = queue.filter((q) => q.state === 'done').length;
  const activeCount = queue.length - doneCount;

  // toolbar: count + "clear finished"
  const bar = $('queue-toolbar');
  if (bar) {
    bar.hidden = queue.length === 0;
    $('queue-count').textContent = activeCount
      ? `${activeCount} در جریان${doneCount ? ` · ${doneCount} انجام‌شده` : ''}`
      : `${doneCount} انجام‌شده`;
    $('btn-clear-done').hidden = doneCount === 0;
  }

  list.innerHTML = '';
  $('queue-empty').hidden = queue.length > 0;

  const items = sortedQueue();
  let lastGroup = null;
  items.forEach((item) => {
    // a small separator before the finished section
    const group = item.state === 'done' ? 'done' : 'active';
    if (group === 'done' && lastGroup !== 'done') {
      const sep = document.createElement('li');
      sep.className = 'q-sep';
      sep.textContent = 'انجام‌شده‌ها';
      list.appendChild(sep);
    }
    lastGroup = group;

    const li = document.createElement('li');
    li.dataset.id = item.id;
    li.className = `q-item q-${item.state}`;
    const canRetry = item.state === 'error' || item.state === 'pending';
    const showBar = item.state === 'working' || item.state === 'pending';
    const thumb = item.poster
      ? `<img class="q-thumb" alt="" src="${item.poster}" />`
      : `<span class="q-thumb q-thumb-empty"></span>`;
    li.innerHTML = `
      <div class="q-preview" title="پیش‌نمایش">
        ${thumb}
        ${item.url ? `<video class="q-hover" muted loop playsinline preload="none" src="${item.url}"></video>` : ''}
      </div>
      <div class="q-body">
        <div class="q-title">${item.label || 'گیف X'}</div>
        <div class="q-meta">${item.detail || ''}</div>
        ${showBar ? `<div class="q-bar"><i style="width:${Math.round((item.progress || 0) * 100)}%"></i></div>` : ''}
      </div>
      <div class="q-actions">
        <div class="q-state ${item.state}">${stateLabel(item.state)}</div>
        ${canRetry ? '<button class="q-retry" title="تلاش مجدد">↻</button>' : ''}
        <button class="q-remove" title="حذف">✕</button>
      </div>`;
    wirePreview(li);
    li.querySelector('.q-retry')?.addEventListener('click', () => retryItem(item.id));
    li.querySelector('.q-remove').addEventListener('click', () => removeItem(item.id));
    list.appendChild(li);
  });
}

// Hover-to-play preview videos, lazily loaded so we don't fetch every clip.
function wirePreview(li) {
  const wrap = li.querySelector('.q-preview');
  const vid = li.querySelector('.q-hover');
  if (!wrap || !vid) return;
  let loaded = false;
  const load = () => {
    if (!loaded) {
      vid.load();
      loaded = true;
    }
    vid.play().catch(() => {});
  };
  const stop = () => {
    try {
      vid.pause();
      vid.currentTime = 0;
    } catch {
      /* ignore */
    }
  };
  wrap.addEventListener('mouseenter', load);
  wrap.addEventListener('mouseleave', stop);
  wrap.addEventListener('focusin', load);
  wrap.addEventListener('focusout', stop);
  wrap.addEventListener('click', () => {
    wrap.classList.toggle('playing');
    if (wrap.classList.contains('playing')) load();
    else stop();
  });
}

function stateLabel(s) {
  return (
    { pending: 'در صف', working: 'در حال ارسال', done: '✓', error: 'خطا' }[s] || s
  );
}

function updateItem(id, patch) {
  const it = queue.find((x) => x.id === id);
  if (!it) return;
  Object.assign(it, patch);
  renderQueue();
}

async function retryItem(id) {
  const it = queue.find((x) => x.id === id);
  if (!it) return;
  Object.assign(it, { state: 'pending', progress: 0, detail: 'آمادهٔ تلاش مجدد' });
  await saveQueue();
  renderQueue();
  processQueue();
}

async function removeItem(id) {
  queue = queue.filter((x) => x.id !== id);
  await saveQueue();
  renderQueue();
}

async function clearDone() {
  queue = queue.filter((x) => x.state !== 'done');
  await saveQueue();
  renderQueue();
}

// Keep the finished list from piling up: after each successful add we retain at
// most the newest few "done" items, pruning older ones automatically.
async function pruneDone(keep = 3) {
  const done = queue.filter((x) => x.state === 'done');
  if (done.length <= keep) return;
  const keepIds = new Set(
    done.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, keep).map((x) => x.id),
  );
  const before = queue.length;
  queue = queue.filter((x) => x.state !== 'done' || keepIds.has(x.id));
  if (queue.length !== before) await saveQueue();
}

/* ----------------------------- routing ----------------------------- */
// Called at boot: figures out where the user actually is in the flow.
// If a session was saved before, we optimistically show the hub immediately so
// the panel never flashes the login screen while we re-check over the network.
async function route() {
  const creds = await Store.getCredentials();
  if (!creds?.apiId || !creds?.apiHash) return show('welcome');

  const savedSession = await Store.getSession();
  const savedMe = await Store.getMe();

  // Saved session present → show the hub right away; verify quietly in the
  // background and only fall back to login if the session is truly dead.
  if (savedSession && savedMe) {
    renderAccount(savedMe);
    show('hub');
    refreshCount();
    try {
      const ok = await Telegram.isAuthorized();
      if (!ok) show('login');
    } catch {
      // Network hiccup — keep the hub, don't bounce the user to login.
    }
    return;
  }

  // No saved session: we genuinely need to sign in.
  try {
    const ok = await Telegram.isAuthorized();
    if (ok) {
      const me = await Store.getMe();
      renderAccount(me);
      show('hub');
      refreshCount();
    } else {
      show('login');
    }
  } catch {
    show('login');
  }
}

// Called by the "let's start" button: advances one step from wherever we are.
async function startWizard() {
  const creds = await Store.getCredentials();
  if (!creds?.apiId || !creds?.apiHash) {
    prefillCreds(creds);
    return show('creds');
  }
  await route();
}

function prefillCreds(creds) {
  if (!creds) return;
  if (creds.apiId && !$('inp-apiid').value) $('inp-apiid').value = creds.apiId;
  if (creds.apiHash && !$('inp-apihash').value) $('inp-apihash').value = creds.apiHash;
}

function renderAccount(me) {
  if (!me) return;
  const initials = (me.firstName?.[0] || '') + (me.lastName?.[0] || '') || 'NP';
  $('me-avatar').textContent = initials;
  $('me-name').textContent = [me.firstName, me.lastName].filter(Boolean).join(' ') || 'کاربر تلگرام';
  $('me-sub').textContent = me.username ? `@${me.username}` : me.phone || '';
}

async function refreshCount() {
  const n = await Telegram.getSavedGifCount();
  $('gif-count').textContent = n == null ? '—' : n.toLocaleString('fa');
}

/* --------------------------- credentials --------------------------- */
$('btn-start').onclick = () => startWizard();

document.querySelectorAll('[data-act="open-mytelegram"]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await chrome.tabs.create({ url: 'https://my.telegram.org/apps' });
    markGuide('apikeys');
  });
});

function markGuide(key) {
  document.querySelectorAll('#guide-creds > li').forEach((li) => {
    li.classList.toggle('active', li.dataset.key === key);
  });
}

document.querySelectorAll('[data-act="highlight"]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = btn.dataset.target;
    markGuide(target);
    // Ask the content script on the my.telegram.org tab to spotlight the area.
    const [tab] = await chrome.tabs.query({ url: 'https://my.telegram.org/*' });
    if (tab) {
      chrome.tabs.sendMessage(tab.id, { type: 'HIGHLIGHT', target }).catch(() => {});
      chrome.tabs.update(tab.id, { active: true });
    } else {
      toast('اول صفحهٔ my.telegram.org را باز کن', 'err');
    }
  });
});

$('btn-save-creds').onclick = async () => {
  const apiId = $('inp-apiid').value.trim();
  const apiHash = $('inp-apihash').value.trim();
  const st = $('creds-status');
  if (!/^\d{4,}$/.test(apiId)) {
    st.className = 'status err';
    st.textContent = 'api_id باید عدد باشد.';
    return;
  }
  if (apiHash.length < 30) {
    st.className = 'status err';
    st.textContent = 'api_hash درست به‌نظر نمی‌رسد.';
    return;
  }
  st.className = 'status ok';
  st.textContent = 'ذخیره شد ✓';
  await Store.saveCredentials({ apiId, apiHash });
  setTimeout(() => show('login'), 450);
};

/* ------------------------------ login ------------------------------ */
$('btn-sendcode').onclick = async () => {
  const phone = $('inp-phone').value.trim();
  const st = $('phone-status');
  if (phone.replace(/\D/g, '').length < 8) {
    st.className = 'status err';
    st.textContent = 'شماره را با کد کشور وارد کن.';
    return;
  }
  st.className = 'status busy';
  st.textContent = 'در حال ارسال کد…';
  try {
    const { isCodeViaApp } = await Telegram.sendLoginCode(phone);
    $('ls-phone').hidden = true;
    $('ls-code').hidden = false;
    $('code-hint').textContent = isCodeViaApp
      ? 'کد به‌صورت پیام داخل خود تلگرام برایت آمد.'
      : 'کد از طریق پیامک برایت ارسال شد.';
  } catch (e) {
    st.className = 'status err';
    st.textContent = prettyError(e);
  }
};

$('btn-backphone').onclick = () => {
  $('ls-code').hidden = true;
  $('ls-phone').hidden = false;
  $('phone-status').textContent = '';
};

$('btn-submitcode').onclick = async () => {
  const code = $('inp-code').value.trim();
  const st = $('code-status');
  st.className = 'status busy';
  st.textContent = 'در حال بررسی…';
  try {
    const me = await Telegram.submitLoginCode(code);
    await onLoggedIn(me);
  } catch (e) {
    if (e.code === 'NEED_PASSWORD') {
      $('ls-code').hidden = true;
      $('ls-password').hidden = false;
      st.textContent = '';
      return;
    }
    st.className = 'status err';
    st.textContent = prettyError(e);
  }
};

$('btn-submitpassword').onclick = async () => {
  const pwd = $('inp-password').value;
  const st = $('password-status');
  st.className = 'status busy';
  st.textContent = 'در حال ورود…';
  try {
    const me = await Telegram.submitPassword(pwd);
    await onLoggedIn(me);
  } catch (e) {
    st.className = 'status err';
    st.textContent = prettyError(e);
  }
};

async function onLoggedIn(me) {
  renderAccount(me);
  toast('به تلگرام وصل شدی ✅', 'ok');
  show('hub');
  refreshCount();
  processQueue();
}

/* ------------------------------- hub ------------------------------- */
$('btn-open-x').onclick = () => chrome.tabs.create({ url: 'https://x.com/home' });
$('btn-clear-done').onclick = () => clearDone();

$('btn-add-url').onclick = () => addByUrl($('inp-tweeturl').value.trim());
$('inp-tweeturl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addByUrl($('inp-tweeturl').value.trim());
});

async function addByUrl(url) {
  if (!url) return;
  if (!/status\/\d+/.test(url)) {
    toast('لینک توییت معتبر نیست', 'err');
    return;
  }
  // If the user has an X tab open, harvest real video URLs from its DOM first —
  // that is by far the most reliable source.
  let domCandidates = [];
  try {
    const [tab] = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] });
    if (tab?.id) {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: 'HARVEST_DOM', tweetUrl: url });
      if (Array.isArray(resp)) domCandidates = resp;
    }
  } catch {
    /* no X tab open — fine */
  }

  const media = await extractMediaFromTweet(url, { domCandidates });
  if (!media.length) {
    toast('گیفی در این توییت پیدا نشد', 'err');
    return;
  }
  for (const m of media) enqueue(m, url);
  $('inp-tweeturl').value = '';
  processQueue();
}

$('btn-logout').onclick = async () => {
  if (!confirm('از اکانت تلگرام خارج می‌شوی. مطمئنی؟')) return;
  await Telegram.logout();
  show('welcome');
  toast('خارج شدی');
};

$('btn-reset').onclick = async () => {
  if (!confirm('همهٔ تنظیمات و سشن پاک شود؟')) return;
  await chrome.storage.local.clear();
  location.reload();
};

// settings
(async function initSettings() {
  const s = await Store.getSettings();
  $('opt-autodelete').checked = s.autoDelete !== false;
})();
$('opt-autodelete').onchange = async () => {
  const s = await Store.getSettings();
  s.autoDelete = $('opt-autodelete').checked;
  await Store.saveSettings(s);
};
$('opt-autoclose').onchange = async () => {
  const s = await Store.getSettings();
  s.autoClose = $('opt-autoclose').checked;
  await Store.saveSettings(s);
};

/* ----------------------------- queueing ---------------------------- */
let seq = 0;
async function enqueue(media, tweetUrl) {
  const id = `${Date.now()}-${seq++}`;
  const filename = pickFilename(media.url, media.type);
  queue.push({
    id,
    url: media.url,
    poster: media.poster,
    width: media.width,
    height: media.height,
    filename,
    tweetId: media.tweetId,
    label: media.type === 'gif' ? 'گیف X' : 'ویدیو X',
    detail: `${media.width || '?'}×${media.height || '?'}`,
    state: 'pending',
    progress: 0,
    createdAt: Date.now(),
  });
  await saveQueue();
  renderQueue();
}

function pickFilename(url, type) {
  const ext = type === 'gif' ? 'mp4' : 'mp4';
  const m = url.match(/\/([^/?]+)\.(mp4|m3u8|jpg)/);
  const base = (m && m[1]) || 'nerdy-' + Date.now();
  return `${base.slice(0, 40)}.${ext}`;
}

async function processQueue() {
  if (processing) return;
  // Anything left mid-flight from a previous session is retryable, not stuck.
  let repaired = false;
  for (const it of queue) {
    if (it.state === 'working') {
      Object.assign(it, { state: 'pending', detail: 'آمادهٔ تلاش مجدد' });
      repaired = true;
    }
  }
  if (repaired) await saveQueue();

  processing = true;
  try {
    for (const item of queue) {
      if (item.state === 'done' || item.state === 'working') continue;
      if (!(await Telegram.isAuthorized())) {
        updateItem(item.id, { state: 'pending', detail: 'منتظر ورود به تلگرام' });
        processing = false;
        return;
      }
      updateItem(item.id, { state: 'working', detail: 'دریافت از X…' });
      try {
        const bytes = await downloadBytes(item.url, (p) =>
          updateItem(item.id, { progress: p * 0.35, detail: `دریافت ${Math.round(p * 100)}%` }),
        );
        updateItem(item.id, { detail: 'آپلود به تلگرام…' });
        const res = await Telegram.addGifToSaved(bytes, item.filename, {
          width: item.width,
          height: item.height,
          onProgress: (p) =>
            updateItem(item.id, {
              progress: 0.35 + p * 0.65,
              detail: `آپلود ${Math.round(p * 100)}%`,
            }),
        });
        updateItem(item.id, {
          state: 'done',
          progress: 1,
          detail: res?.strippedAudio ? 'گیف شد (صدا حذف شد)' : 'به ذخیره‌شده‌ها اضافه شد',
        });
      } catch (e) {
        updateItem(item.id, { state: 'error', detail: prettyError(e) });
      }
      await saveQueue();
    }
    const doneCount = queue.filter((q) => q.state === 'done').length;
    if (doneCount) refreshCount();
    // Keep the finished list from piling up.
    await pruneDone(3);
    renderQueue();
    const s = await Store.getSettings();
    if (s.autoClose && queue.length && queue.every((q) => q.state === 'done')) {
      setTimeout(() => window.close(), 1500);
    }
  } finally {
    processing = false;
  }
}

// Download with a timeout, one retry, and graceful limits.
async function downloadBytes(url, onProgress) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await downloadOnce(url, onProgress);
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastErr;
}

async function downloadOnce(url, onProgress) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);
  let res;
  try {
    res = await fetch(url, { signal: controller.signal, credentials: 'omit' });
  } catch (e) {
    clearTimeout(timeout);
    throw new Error(e.name === 'AbortError' ? 'دانلود طول کشید' : 'دانلود ناموفق');
  }
  if (!res.ok) {
    clearTimeout(timeout);
    throw new Error(`دانلود ناموفق (${res.status})`);
  }
  const total = Number(res.headers.get('content-length')) || 0;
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

/* --------------------------- live updates -------------------------- */
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'QUEUE_ADDED') {
    loadQueue().then(processQueue);
  }
});

/* ------------------------------ errors ----------------------------- */
function prettyError(e) {
  const m = e?.errorMessage || e?.message || String(e);
  const map = {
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
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m.replace(/^.*?: /, '').slice(0, 90);
}

/* ------------------------------ boot ------------------------------- */
(async function boot() {
  await loadQueue();
  await route();
  // If we came here because the user clicked an X gif, start processing.
  if (queue.some((q) => q.state === 'pending')) processQueue();
})();
