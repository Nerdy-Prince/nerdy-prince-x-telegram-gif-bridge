// Content script for x.com / twitter.com.
//
// - Injects an "add to Telegram" button under every tweet that contains a video
//   or an animated GIF (detected via the player OR the GIF thumbnail).
// - Harvests real video.twimg.com URLs straight from the DOM.
// - Uses a resilient message bridge with timeout + lastError handling.
// - The button is re-usable: it can be retried after an error and re-sent after
//   a success.

const BTN_CLASS = 'np-bridge-btn';
const HOLDER_CLASS = 'np-bridge-holder';
const seen = new WeakSet();

/* ------------------------------ messaging ------------------------------ */
// Callback-based sendMessage so a closed port / missing listener becomes a
// catchable error instead of a silent hang, with a hard timeout.
function sendMsg(message, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('TIMEOUT'));
    }, timeoutMs);
    try {
      chrome.runtime.sendMessage(message, (resp) => {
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
}

async function sendMsgRetry(message, tries = 2, timeoutMs = 30000) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await sendMsg(message, timeoutMs);
    } catch (e) {
      lastErr = e;
      if (/context invalidated/i.test(e.message || '')) throw e; // extension reloaded
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw lastErr;
}

/* ------------------------------ discovery ------------------------------ */
function tweetUrlOf(article) {
  const link = article.querySelector('a[href*="/status/"]');
  if (!link) return null;
  try {
    const u = new URL(link.href, location.origin);
    const m = u.pathname.match(/^\/[^/]+\/status\/(\d+)/);
    return m ? u.origin + '/i/status/' + m[1] : null;
  } catch {
    return null;
  }
}

// X marks GIF posters with "tweet_video_thumb" in the image URL.
function hasAnimatedThumb(article) {
  return !!article.querySelector(
    'img[src*="tweet_video_thumb"], img[src*="amplify_video_thumb"]',
  );
}

function mediaAnchorOf(article) {
  return (
    article.querySelector('[data-testid="videoPlayer"]') ||
    article.querySelector('[data-testid="videoComponent"]') ||
    article.querySelector('video')?.closest('div') ||
    article.querySelector('img[src*="tweet_video_thumb"]')?.closest('div') ||
    null
  );
}

// Pull every video.twimg.com URL out of this tweet's <video> elements.
function domCandidatesOf(article) {
  const out = [];
  const seenUrls = new Set();
  article.querySelectorAll('video').forEach((v) => {
    const cands = new Set();
    const add = (u) => {
      if (u && !u.startsWith('blob:') && !u.startsWith('data:')) cands.add(u);
    };
    add(v.getAttribute('src'));
    add(v.src);
    add(v.currentSrc);
    v.querySelectorAll('source').forEach((s) => {
      add(s.getAttribute('src'));
    });
    for (const u of cands) {
      if (!/video\.twimg\.com/.test(u) || seenUrls.has(u)) continue;
      seenUrls.add(u);
      out.push({
        url: u,
        type: /tweet_video/.test(u) ? 'gif' : 'video',
        width: v.videoWidth || null,
        height: v.videoHeight || null,
        poster: v.poster || v.getAttribute('poster') || null,
      });
    }
  });
  return out;
}

/* ------------------------------- button -------------------------------- */
function makeButton() {
  const btn = document.createElement('button');
  btn.className = BTN_CLASS;
  btn.type = 'button';
  btn.innerHTML = `
    <span class="np-ico">
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path fill="currentColor" d="M21.9 4.6 18.6 19c-.2 1.1-.9 1.4-1.9.9l-5.1-3.8-2.5 2.4c-.3.3-.5.5-1 .5l.3-5.1L18 3.9c.4-.3-.1-.5-.6-.2L6.7 11l-5-1.6c-1.1-.3-1.1-1 .2-1.5L20.4 1c.9-.3 1.7.2 1.5 3.6z"/>
      </svg>
    </span>
    <span class="np-text">افزودن به تلگرام</span>`;
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!btn.classList.contains('np-busy')) addToTelegram(btn);
  });
  return btn;
}

function resetButton(btn) {
  btn.classList.remove('np-busy', 'np-done', 'np-err');
  btn.disabled = false;
  btn.querySelector('.np-text').textContent = 'افزودن به تلگرام';
}

function setBusy(btn, text) {
  btn.classList.remove('np-done', 'np-err');
  btn.classList.add('np-busy');
  btn.disabled = true;
  btn.querySelector('.np-text').textContent = text;
}

function setDone(btn, text) {
  btn.classList.remove('np-busy', 'np-err');
  btn.classList.add('np-done');
  btn.disabled = false;
  btn.querySelector('.np-text').textContent = text;
  // Let the user send the same gif again later.
  setTimeout(() => resetButton(btn), 4000);
}

function setError(btn, text) {
  btn.classList.remove('np-busy', 'np-done');
  btn.classList.add('np-err');
  btn.disabled = false; // actionable again
  btn.querySelector('.np-text').textContent = text;
}

async function addToTelegram(btn) {
  const article = btn.closest('article');
  const tweetUrl = article ? tweetUrlOf(article) : null;
  if (!tweetUrl) {
    setError(btn, 'توییت پیدا نشد');
    return;
  }

  setBusy(btn, 'در حال خواندن…');
  const domCandidates = article ? domCandidatesOf(article) : [];

  try {
    const media = await sendMsgRetry({
      type: 'EXTRACT_TWEET',
      tweetUrl,
      domCandidates,
      tweetId: (tweetUrl.match(/status\/(\d+)/) || [])[1],
    });

    if (!Array.isArray(media) || !media.length) {
      setError(btn, 'گیفی پیدا نشد');
      return;
    }

    setBusy(btn, 'در حال افزودن…');
    for (const m of media) {
      await sendMsgRetry({
        type: 'BRIDGE_GIF',
        payload: {
          ...m,
          tweetId: m.tweetId || (tweetUrl.match(/status\/(\d+)/) || [])[1] || null,
          filename: `nerdy-${m.tweetId || Date.now()}-${m.type}.mp4`,
        },
      });
    }
    setDone(btn, 'به صف اضافه شد ✓');
  } catch (err) {
    const msg = String(err?.message || err);
    if (/context invalidated/i.test(msg)) {
      setError(btn, 'اکستنشن را دوباره لود کن');
    } else if (/TIMEOUT|port closed|receiving end/i.test(msg)) {
      setError(btn, 'ارتباط قطع شد — دوباره بزن');
    } else {
      setError(btn, 'خطا — دوباره بزن');
    }
  }
}

/* -------------------------------- scan --------------------------------- */
function scan() {
  document.querySelectorAll('article').forEach((article) => {
    if (seen.has(article)) return;
    const hasMedia =
      article.querySelector('video, [data-testid="videoPlayer"], [data-testid="videoComponent"]') ||
      hasAnimatedThumb(article);
    if (!hasMedia) return;

    const anchor = mediaAnchorOf(article);
    if (!anchor) return;
    seen.add(article);

    const holder = document.createElement('div');
    holder.className = HOLDER_CLASS;
    holder.appendChild(makeButton());
    anchor.parentElement?.insertBefore(holder, anchor.nextSibling);
  });
}

const obs = new MutationObserver(() => scan());
obs.observe(document.body, { childList: true, subtree: true });
scan();

// The side panel can ask us to harvest video URLs for a specific tweet.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'HARVEST_DOM') {
    const wantId = (String(msg.tweetUrl || '').match(/status\/(\d+)/) || [])[1];
    const out = [];
    const seenUrls = new Set();
    document.querySelectorAll('article').forEach((article) => {
      const url = tweetUrlOf(article);
      if (!url) return;
      const id = (url.match(/status\/(\d+)/) || [])[1];
      if (wantId && id !== wantId) return;
      domCandidatesOf(article).forEach((c) => {
        if (seenUrls.has(c.url)) return;
        seenUrls.add(c.url);
        out.push(c);
      });
    });
    sendResponse(out);
    return true;
  }
  return false;
});
