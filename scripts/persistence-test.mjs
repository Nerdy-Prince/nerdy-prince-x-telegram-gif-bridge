// Tests for the persistent queue runner: the piece that fixes "downloads get
// stuck / only work when the panel is open". It runs in the offscreen worker,
// independent of any UI, so we test it directly with fake telegram/fetch/storage.
import assert from 'node:assert';
import { createQueueRunner, isNetError, describeError } from '../src/lib/queue-runner.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeStorage(initial = []) {
  let queue = initial;
  return {
    load: async () => JSON.parse(JSON.stringify(queue)),
    persist: async (q) => {
      queue = JSON.parse(JSON.stringify(q));
    },
    raw: () => queue,
  };
}

// A fake Telegram that records calls and can be told to fail/succeed.
function makeTelegram(behavior = 'ok') {
  const calls = [];
  return {
    calls,
    isAuthorized: async () => true,
    addGifToSaved: async (bytes, filename) => {
      calls.push({ filename, len: bytes.length });
      if (behavior === 'gif_invalid') throw new Error('GIF_ID_INVALID');
      return { added: true, strippedAudio: true };
    },
  };
}

const okFetch = async () => ({
  ok: true,
  headers: { get: () => '8' },
  body: null,
  arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer,
});

/* ---------- 1. processes the whole queue with no panel involved ---------- */
{
  const tg = makeTelegram();
  const store = makeStorage([]);
  const updates = [];
  const runner = createQueueRunner({
    telegram: tg,
    load: store.load,
    persist: store.persist,
    onUpdate: (q) => updates.push(q.filter((x) => x.state).length),
    fetchImpl: okFetch,
  });

  await runner.enqueueAll(
    [
      { url: 'https://video.twimg.com/a.mp4', type: 'gif', width: 100, height: 100 },
      { url: 'https://video.twimg.com/b.mp4', type: 'video', width: 200, height: 200 },
    ],
    'https://x.com/u/status/1',
  );
  const res = await runner.processQueue('test');
  assert.equal(res.started, true);
  assert.equal(tg.calls.length, 2, 'both clips uploaded');
  const q = store.raw();
  assert.ok(q.every((i) => i.state === 'done'), 'all done');
  assert.ok(updates.length > 0, 'streamed progress updates');
  console.log('  ✓ processes an entire queue with no UI present:', tg.calls.length, 'uploads');
}

/* ---------- 2. a hung/failed download becomes "error", not "stuck" ------- */
{
  const tg = makeTelegram();
  const store = makeStorage([]);
  const runner = createQueueRunner({
    telegram: tg,
    load: store.load,
    persist: store.persist,
    fetchImpl: async () => ({ ok: false, status: 503, headers: { get: () => 0 }, body: null }),
    downloadTries: 1,
  });
  await runner.enqueueAll([{ url: 'https://video.twimg.com/dead.mp4', type: 'video' }], 'x');
  await runner.processQueue('test');
  const [it] = store.raw();
  assert.equal(it.state, 'error', 'failed download ends as error (retryable), not stuck');
  assert.equal(tg.calls.length, 0, 'never uploaded');
  console.log('  ✓ a failed download ends as a retryable error, never stuck');
}

/* ---------- 3. network errors are labeled as the user's network ---------- */
{
  assert.equal(isNetError(new Error('Failed to fetch')), true);
  assert.equal(isNetError(new Error('دانلود طول کشید')), true);
  assert.equal(isNetError(new Error('GIF_ID_INVALID')), false);
  assert.match(describeError(new Error('Failed to fetch')), /شبکه|اینترنت/);
  assert.match(describeError(new Error('GIF_ID_INVALID')), /گیف/);
  console.log('  ✓ network vs Telegram errors are told apart for the user');
}

/* ---------- 4. a stuck "working" item from a dead session is retryable --- */
{
  const store = makeStorage([
    { id: 'z', url: 'https://video.twimg.com/z.mp4', state: 'working', progress: 0.4, createdAt: 1 },
  ]);
  const tg = makeTelegram();
  const runner = createQueueRunner({
    telegram: tg,
    load: store.load,
    persist: store.persist,
    fetchImpl: okFetch,
  });
  await runner.processQueue('resume');
  assert.equal(store.raw()[0].state, 'done', 'stuck working item was repaired and finished');
  console.log('  ✓ a "working" item left by a dead session recovers and completes');
}

/* ---------- 5. items queued while busy are drained (no starvation) ------- */
{
  const tg = makeTelegram();
  const store = makeStorage([]);
  const runner = createQueueRunner({
    telegram: tg,
    load: store.load,
    persist: store.persist,
    fetchImpl: async () => {
      await sleep(20);
      return { ok: true, headers: { get: () => '8' }, body: null, arrayBuffer: async () => new Uint8Array(8).buffer };
    },
  });
  await runner.enqueueAll([{ url: 'https://video.twimg.com/1.mp4', type: 'video' }], 'x');
  // Enqueue a second batch right after starting the first run.
  const run = runner.processQueue('test');
  await sleep(5);
  await runner.enqueueAll([{ url: 'https://video.twimg.com/2.mp4', type: 'video' }], 'x');
  await run;
  // The drain recursion should have picked up #2 as well.
  assert.equal(tg.calls.length, 2, 'both batches processed (queue drained)');
  console.log('  ✓ items added mid-run are picked up, not stranded');
}

/* ---------- 6. not authorized → left pending, not failed ----------------- */
{
  const store = makeStorage([]);
  const runner = createQueueRunner({
    telegram: { isAuthorized: async () => false, addGifToSaved: async () => { throw new Error('x'); } },
    load: store.load,
    persist: store.persist,
    fetchImpl: okFetch,
  });
  await runner.enqueueAll([{ url: 'https://video.twimg.com/n.mp4', type: 'video' }], 'x');
  await runner.processQueue('test');
  const [it] = store.raw();
  assert.equal(it.state, 'pending', 'stays pending, not error, when signed out');
  assert.match(it.detail, /ورود|تلگرام/);
  console.log('  ✓ signed-out items wait as pending instead of failing');
}

/* ---------- 7. retry + remove + clearDone -------------------------------- */
{
  const store = makeStorage([]);
  const tg = makeTelegram('gif_invalid');
  const runner = createQueueRunner({
    telegram: tg,
    load: store.load,
    persist: store.persist,
    fetchImpl: okFetch,
  });
  await runner.enqueueAll([{ url: 'https://video.twimg.com/r.mp4', type: 'video' }], 'x');
  await runner.processQueue('test');
  assert.equal(store.raw()[0].state, 'error');
  const id = store.raw()[0].id;
  await runner.retryItem(id);
  await sleep(30);
  assert.equal(store.raw()[0].state, 'error', 'retry ran and failed again (same behavior)');
  await runner.removeItem(id);
  assert.equal(store.raw().length, 0, 'remove works');

  // clearDone removes finished items (drive a real success).
  const okRunner = createQueueRunner({
    telegram: makeTelegram(),
    load: store.load,
    persist: store.persist,
    fetchImpl: okFetch,
  });
  await okRunner.enqueueAll([{ url: 'https://video.twimg.com/c.mp4', type: 'video' }], 'x');
  await okRunner.processQueue('test');
  assert.equal(store.raw()[0].state, 'done', 'item finished');
  await okRunner.clearDone();
  assert.equal(store.raw().length, 0, 'clearDone removes finished items');
  console.log('  ✓ retry / remove / clearDone behave correctly');
}

console.log('\nQUEUE RUNNER (PERSISTENCE) TESTS PASSED');
