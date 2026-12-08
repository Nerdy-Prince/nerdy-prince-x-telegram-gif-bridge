// Side panel controller — a thin VIEW.
//
// All the real work (Telegram session, downloading, uploading, the queue) lives
// in the persistent offscreen worker so it keeps running with the panel closed.
// This file only renders state and forwards user actions as messages.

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

/* ------------------------- messaging to worker ------------------------- */
// Send a command to the offscreen worker (routed through the service worker).
// Never hangs: callback + timeout, like the content script uses.
function call(type, extra = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('TIMEOUT'));
    }, timeoutMs);
    try {
      chrome.runtime.sendMessage({ type, ...extra }, (resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message || 'runtime error'));
        else if (resp && resp.ok === false) reject(new Error(resp.message || resp.error || 'error'));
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
}

/* --------------------------- queue render --------------------------- */
let queue = [];

const STATE_ORDER = { working: 0, pending: 1, error: 2, done: 3 };
function sortedQueue() {
  return [...queue].sort((a, b) => {
    const s = (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9);
    if (s !== 0) return s;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

function renderQueue() {
  const list = $('queue-list');
  const doneCount = queue.filter((q) => q.state === 'done').length;
  const activeCount = queue.length - doneCount;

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
    li.querySelector('.q-retry')?.addEventListener('click', () => call('RETRY', { id: item.id }).catch(() => {}));
    li.querySelector('.q-remove').addEventListener('click', () => call('REMOVE', { id: item.id }).catch(() => {}));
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
  return { pending: 'در صف', working: 'در حال ارسال', done: '✓', error: 'خطا' }[s] || s;
}

async function refreshQueue() {
  try {
    const r = await call('STATE');
    if (Array.isArray(r?.queue)) {
      queue = r.queue;
      renderQueue();
    }
  } catch {
    /* keep last known */
  }
}

/* ----------------------------- routing ----------------------------- */
// Called at boot: figures out where the user actually is in the flow.
async function route() {
  const creds = await getCreds();
  if (!creds?.apiId || !creds?.apiHash) return show('welcome');

  const me = await getMe();
  if (me) {
    renderAccount(me);
    show('hub');
    refreshCount();
    try {
      const r = await call('IS_AUTHORIZED');
      if (r && r.authorized === false) show('login');
    } catch {
      // Network hiccup — keep the hub, don't bounce the user to login.
    }
    return;
  }

  try {
    const r = await call('IS_AUTHORIZED');
    if (r?.authorized) {
      renderAccount(await getMe());
      show('hub');
      refreshCount();
    } else {
      show('login');
    }
  } catch {
    show('login');
  }
}

async function startWizard() {
  const creds = await getCreds();
  if (!creds?.apiId || !creds?.apiHash) {
    prefillCreds(creds);
    return show('creds');
  }
  await route();
}

/* ------------------- local reads (shared chrome.storage) ------------------ */
const KEYS = { CREDENTIALS: 'tg_credentials', ME: 'tg_me' };
async function getCreds() {
  return (await chrome.storage.local.get(KEYS.CREDENTIALS))[KEYS.CREDENTIALS] || null;
}
async function getMe() {
  return (await chrome.storage.local.get(KEYS.ME))[KEYS.ME] || null;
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
  try {
    const r = await call('GET_COUNT');
    $('gif-count').textContent =
      r?.count == null ? '—' : Number(r.count).toLocaleString('fa');
  } catch {
    $('gif-count').textContent = '—';
  }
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
  await chrome.storage.local.set({ [KEYS.CREDENTIALS]: { apiId, apiHash } });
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
    const { isCodeViaApp } = await call('SEND_CODE', { phone });
    $('ls-phone').hidden = true;
    $('ls-code').hidden = false;
    $('code-hint').textContent = isCodeViaApp
      ? 'کد به‌صورت پیام داخل خود تلگرام برایت آمد.'
      : 'کد از طریق پیام‌کوتاه برایت ارسال شد.';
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
    const { me } = await call('SUBMIT_CODE', { code });
    await onLoggedIn(me);
  } catch (e) {
    if (/NEED_PASSWORD/.test(String(e.message || ''))) {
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
    const { me } = await call('SUBMIT_PASSWORD', { password: pwd });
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
  await refreshQueue();
  call('RUN').catch(() => {});
}

/* ------------------------------- hub ------------------------------- */
$('btn-open-x').onclick = () => chrome.tabs.create({ url: 'https://x.com/home' });
$('btn-clear-done').onclick = () => call('CLEAR_DONE').catch(() => {});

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

  let media = [];
  try {
    media = await chrome.runtime.sendMessage({
      type: 'EXTRACT_TWEET',
      tweetUrl: url,
      domCandidates,
    });
  } catch {
    /* ignore */
  }
  if (!Array.isArray(media) || !media.length) {
    toast('گیفی در این توییت پیدا نشد', 'err');
    return;
  }
  await call('ENQUEUE', { items: media, tweetUrl: url }).catch((e) => toast(prettyError(e), 'err'));
  $('inp-tweeturl').value = '';
  await refreshQueue();
}

$('btn-logout').onclick = async () => {
  if (!confirm('از اکانت تلگرام خارج می‌شوی. مطمئنی؟')) return;
  await call('LOGOUT').catch(() => {});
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
  const s = (await chrome.storage.local.get('settings')).settings || {};
  $('opt-autodelete').checked = s.autoDelete !== false;
})();
$('opt-autodelete').onchange = async () => {
  const s = (await chrome.storage.local.get('settings')).settings || {};
  s.autoDelete = $('opt-autodelete').checked;
  await chrome.storage.local.set({ settings: s });
};
$('opt-autoclose').onchange = async () => {
  const s = (await chrome.storage.local.get('settings')).settings || {};
  s.autoClose = $('opt-autoclose').checked;
  await chrome.storage.local.set({ settings: s });
};

/* --------------------------- live updates -------------------------- */
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  if (msg.to && msg.to !== 'panel') return;
  if (msg.type === 'STATE' && Array.isArray(msg.queue)) {
    queue = msg.queue;
    renderQueue();
    if (queue.some((q) => q.state === 'done')) refreshCount();
  } else if (msg.type === 'QUEUE_ADDED') {
    refreshQueue();
  }
});

/* ------------------------------ errors ----------------------------- */
function prettyError(e) {
  const m = String(e?.errorMessage || e?.message || e || '');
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
    OFFSCREEN_TIMEOUT: 'ورکر پس‌زمینه پاسخ نداد؛ دوباره تلاش کن.',
    TIMEOUT: 'ارتباط با ورکر قطع شد؛ دوباره تلاش کن.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m.replace(/^.*?: /, '').slice(0, 90);
}

/* ------------------------------ boot ------------------------------- */
(async function boot() {
  // Ask the service worker to spin up the offscreen worker right away.
  chrome.runtime.sendMessage({ type: 'ENSURE_OFFSCREEN' }).catch(() => {});
  await refreshQueue();
  await route();
  // Nudge the queue in case items are waiting (the offscreen worker also does
  // this on its own, so this is just a fast path when the panel is the opener).
  call('RUN').catch(() => {});
})();
