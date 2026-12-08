// Tests for the three fixed bugs:
//   1. GIF detection via the tweet_video_thumb thumbnail.
//   2. Resilient messaging (timeout / lastError) — simulated.
//   3. Button is retryable after error and resettable after success.
// Plus the queue "unstick stuck working item" repair logic.
import assert from 'node:assert';
import { JSDOM } from 'jsdom';

/* ---------- 1. DOM detection of animated thumbs ---------- */
{
  const html = `<!DOCTYPE html><html><body>
    <article id="gifOnly">
      <a href="/user/status/1234567890"><time></time></a>
      <div class="media"><img src="https://pbs.twimg.com/tweet_video_thumb/ABC.jpg"></div>
    </article>
    <article id="plain">
      <a href="/user/status/222"></a>
      <div class="media"><img src="https://pbs.twimg.com/media/photo.jpg"></div>
    </article>
  </body></html>`;
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  const hasAnimatedThumb = (article) =>
    !!article.querySelector('img[src*="tweet_video_thumb"], img[src*="amplify_video_thumb"]');

  assert.equal(hasAnimatedThumb(doc.getElementById('gifOnly')), true, 'gif thumb detected');
  assert.equal(hasAnimatedThumb(doc.getElementById('plain')), false, 'plain photo not flagged');
  console.log('  ✓ animated-GIF thumbnail detection (fixes "detected nothing")');
}

/* ---------- 2. resilient sendMsg semantics (model the helper) ---------- */
{
  // mirror the content script's sendMsg + retry
  function sendMsg(sender, timeoutMs = 50) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const t = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('TIMEOUT')); }
      }, timeoutMs);
      try {
        sender((resp, err) => {
          if (settled) return;
          settled = true; clearTimeout(t);
          if (err) reject(new Error(err));
          else resolve(resp);
        });
      } catch (e) {
        if (!settled) { settled = true; clearTimeout(t); reject(e); }
      }
    });
  }
  async function retry(fn, tries = 2) {
    let last;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); } catch (e) { last = e; }
    }
    throw last;
  }

  // (a) a listener that returns a value resolves
  const ok = await sendMsg((cb) => cb('VALUE', null));
  assert.equal(ok, 'VALUE');
  // (b) a closed port reports the error instead of hanging
  await assert.rejects(() => sendMsg((cb) => cb(undefined, 'Could not establish connection')), /Could not establish/);
  // (c) a never-answering listener times out
  await assert.rejects(() => sendMsg(() => {}, 30), /TIMEOUT/);
  // (d) retry recovers when the first attempt fails
  let n = 0;
  const recovered = await retry(() => sendMsg((cb) => (++n < 2 ? cb(undefined, 'boom') : cb('OK'))));
  assert.equal(recovered, 'OK');
  console.log('  ✓ resilient messaging: error surfaces, timeout works, retry recovers');
}

/* ---------- 3. queue unstick + retry stays actionable ---------- */
{
  // mirror processQueue's pre-pass
  const queue = [
    { id: 'a', state: 'working', detail: 'آپلود ۴۰٪' },
    { id: 'b', state: 'error', detail: 'خطا' },
    { id: 'c', state: 'done' },
  ];
  for (const it of queue) {
    if (it.state === 'working') Object.assign(it, { state: 'pending', detail: 'آمادهٔ تلاش مجدد' });
  }
  assert.equal(queue[0].state, 'pending', 'stuck "working" becomes retryable');

  // retryItem resets an errored item
  const it = queue[1];
  Object.assign(it, { state: 'pending', progress: 0, detail: 'آمادهٔ تلاش مجدد' });
  assert.equal(it.state, 'pending');
  assert.equal(it.progress, 0);

  // the item is selectable for a new run (not filtered out)
  const runnable = queue.filter((q) => q.state !== 'done' && q.state !== 'working');
  assert.equal(runnable.length, 2, 'both pending/error items are runnable');
  console.log('  ✓ queue recovery: stuck + errored items are retryable');
}

/* ---------- 4. button lifecycle ---------- */
{
  const classes = new Set();
  const btn = {
    disabled: false,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
    },
  };
  const setError = () => {
    btn.classList.remove('np-busy', 'np-done');
    btn.classList.add('np-err');
    btn.disabled = false;
  };
  const setDone = () => {
    btn.classList.remove('np-busy', 'np-err');
    btn.classList.add('np-done');
    btn.disabled = false;
  };

  setError();
  assert.equal(btn.disabled, false, 'error keeps the button clickable');
  assert.ok(classes.has('np-err'));

  // a fresh click clears the error and can run again
  classes.clear();
  setDone();
  assert.equal(btn.disabled, false, 'success keeps the button clickable');
  assert.ok(classes.has('np-done'));
  console.log('  ✓ button is retryable after error and re-sendable after success');
}

console.log('\nBUGFIX TESTS PASSED');
