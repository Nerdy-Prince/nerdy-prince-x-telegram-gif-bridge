// One click must never queue the same clip twice, even if the same video shows
// up from several sources (DOM + syndication) or at several resolutions, and even
// if the user clicks the button again.
import assert from 'node:assert';
import { createQueueRunner } from '../src/lib/queue-runner.js';
import { extractMediaFromTweet } from '../src/lib/x-extract.js';

function store(initial = []) {
  let q = JSON.parse(JSON.stringify(initial));
  return { load: async () => JSON.parse(JSON.stringify(q)), persist: async (n) => { q = n; }, raw: () => q };
}

/* 1) enqueueAll de-dups the same video id at different resolutions */
{
  const s = store();
  const r = createQueueRunner({
    telegram: { isAuthorized: async () => true, addGifToSaved: async () => ({}) },
    load: s.load, persist: s.persist,
    fetchImpl: async () => ({ ok: true, headers: { get: () => '1' }, body: null, arrayBuffer: async () => new ArrayBuffer(1) }),
  });
  const res = await r.enqueueAll([
    { url: 'https://video.twimg.com/amplify_video/123/vid/avc1/720x720/a.mp4', type: 'gif' },
    { url: 'https://video.twimg.com/amplify_video/123/vid/avc1/1280x1280/b.mp4', type: 'gif' },
    { url: 'https://video.twimg.com/amplify_video/999/vid/avc1/720x720/c.mp4', type: 'gif' },
  ], 'x');
  assert.equal(res.queued, 2, 'two distinct videos kept');
  assert.equal(res.skipped, 1, 'the duplicate-resolution of video 123 skipped');
  console.log('  ✓ same video at two resolutions → one entry');
}

/* 2) clicking again does not duplicate what is already queued/done */
{
  const s = store([
    { id: 'old', url: 'https://video.twimg.com/tweet_video/555.mp4', state: 'done', createdAt: 1 },
  ]);
  const r = createQueueRunner({
    telegram: { isAuthorized: async () => true, addGifToSaved: async () => ({}) },
    load: s.load, persist: s.persist,
    fetchImpl: async () => ({ ok: true, headers: { get: () => '1' }, body: null, arrayBuffer: async () => new ArrayBuffer(1) }),
  });
  const res = await r.enqueueAll([
    { url: 'https://video.twimg.com/tweet_video/555.mp4', type: 'gif' }, // already there
    { url: 'https://video.twimg.com/tweet_video/777.mp4', type: 'gif' }, // new
  ], 'x');
  assert.equal(res.queued, 1, 'only the new clip added');
  assert.equal(res.skipped, 1, 'already-sent clip skipped');
  assert.equal(s.raw().length, 2, 'queue not duplicated');
  console.log('  ✓ re-clicking a tweet does not re-add a clip that is already queued/done');
}

/* 3) a failed item may be retried → it is not treated as a permanent duplicate */
{
  const s = store([
    { id: 'err', url: 'https://video.twimg.com/tweet_video/888.mp4', state: 'error', createdAt: 1 },
  ]);
  const r = createQueueRunner({
    telegram: { isAuthorized: async () => true, addGifToSaved: async () => ({}) },
    load: s.load, persist: s.persist,
    fetchImpl: async () => ({ ok: true, headers: { get: () => '1' }, body: null, arrayBuffer: async () => new ArrayBuffer(1) }),
  });
  const res = await r.enqueueAll([{ url: 'https://video.twimg.com/tweet_video/888.mp4', type: 'gif' }], 'x');
  assert.equal(res.queued, 1, 'erroring item can be queued again');
  console.log('  ✓ an errored clip is not blocked as a duplicate');
}

/* 4) extractor collapses DOM+syndication copies of the same video id */
{
  const fetchImpl = async (url) => {
    if (String(url).includes('syndication')) {
      return {
        ok: true,
        async json() {
          return {
            id_str: '1',
            mediaDetails: [{
              type: 'video',
              original_info: { width: 1280, height: 1280 },
              video_info: { variants: [{ type: 'video/mp4', bitrate: '2176000', src: 'https://video.twimg.com/amplify_video/123/vid/avc1/1280x1280/z.mp4' }] },
            }],
          };
        },
      };
    }
    throw new Error('net');
  };
  globalThis.fetch = fetchImpl;
  const media = await extractMediaFromTweet('https://x.com/u/status/1', {
    domCandidates: [{ url: 'https://video.twimg.com/amplify_video/123/vid/avc1/720x720/a.mp4?tag=29', type: 'gif', width: 720, height: 720 }],
  });
  assert.equal(media.length, 1, 'one entry for one video');
  console.log('  ✓ DOM + syndication of the same video collapse to a single clip');
}

console.log('\nDEDUPE TESTS PASSED');
