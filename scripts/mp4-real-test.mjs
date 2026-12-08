// Real-file test: strip audio from a genuine MP4 that HAS an audio track, then
// confirm (a) no audio track remains, (b) the container is still structurally
// valid, (c) byte length is preserved so chunk offsets stay valid.
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { stripAudioFromMp4, mp4TrackTypes } from '../src/lib/mp4.js';

const SRC = process.argv[2] || '/tmp/withaudio.mp4';
if (!existsSync(SRC)) {
  console.log(`SKIP: ${SRC} not found (provide a real mp4 with audio)`);
  process.exit(0);
}

const input = new Uint8Array(readFileSync(SRC));
const before = mp4TrackTypes(input);
console.log(`  input: ${SRC} (${input.length} bytes) tracks=${JSON.stringify(before)}`);
assert.ok(before.includes('soun'), 'test file must contain an audio track');

const { bytes, stripped } = stripAudioFromMp4(input);
const after = mp4TrackTypes(bytes);
console.log(`  output tracks=${JSON.stringify(after)}`);

assert.equal(stripped, true, 'audio was stripped');
assert.equal(bytes.length, input.length, 'byte length preserved (offsets valid)');
assert.ok(!after.includes('soun'), 'no audio track remains');
assert.ok(after.includes('vide'), 'video track remains');

// Structural sanity: walk top-level boxes and ensure they cover the file exactly.
function walkExact(d) {
  let p = 0;
  const tops = [];
  while (p + 8 <= d.length) {
    let size = ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
    tops.push(String.fromCharCode(d[p + 4], d[p + 5], d[p + 6], d[p + 7]));
    if (size < 8) return { ok: false, tops };
    p += size;
  }
  return { ok: p === d.length, tops };
}
const w = walkExact(bytes);
assert.ok(w.ok, 'top-level boxes walk covers the whole file exactly');
console.log('  ✓ audio removed, video kept, size preserved, container valid');
console.log('\nREAL-FILE AUDIO STRIP PASSED');
