// Test lossless MP4 audio-strip: a synthetic moov with a video + audio trak.
// The audio trak must be renamed to `free`, the video trak untouched, and the
// total byte length must not change (so chunk offsets stay valid).
import assert from 'node:assert';
import { stripAudioFromMp4, mp4TrackTypes } from '../src/lib/mp4.js';

// --- tiny MP4 box builders ---
function box(type, payload) {
  const size = 8 + payload.length;
  const b = new Uint8Array(size);
  b[0] = (size >>> 24) & 255;
  b[1] = (size >>> 16) & 255;
  b[2] = (size >>> 8) & 255;
  b[3] = size & 255;
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  b.set(payload, 8);
  return b;
}
function hdlr(handlerType) {
  // version/flags(4) pre_defined(4) handler_type(4) + reserved
  const p = new Uint8Array(8 + 4 + 12);
  p[8] = handlerType.charCodeAt(0);
  p[9] = handlerType.charCodeAt(1);
  p[10] = handlerType.charCodeAt(2);
  p[11] = handlerType.charCodeAt(3);
  return box('hdlr', p);
}
function trak(handlerType) {
  return box('trak', box('mdia', hdlr(handlerType)));
}
function concat(...arrs) {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
const moov = box('moov', concat(trak('vide'), trak('soun')));
const mdat = box('mdat', new Uint8Array(64)); // fake media data
const mp4 = concat(ftyp, moov, mdat);

// baseline
assert.deepEqual(mp4TrackTypes(mp4), ['vide', 'soun'], 'detects both tracks');
console.log('  ✓ parser sees video + audio tracks');

const { bytes, stripped } = stripAudioFromMp4(mp4);
assert.equal(stripped, true, 'reported stripping');
assert.equal(bytes.length, mp4.length, 'length unchanged (offsets stay valid)');
assert.deepEqual(mp4TrackTypes(bytes), ['vide'], 'audio track no longer detected');
console.log('  ✓ audio trak renamed to free; video kept; size identical');

// video-only file: no-op
const mp4VideoOnly = concat(ftyp, box('moov', trak('vide')), mdat);
const r2 = stripAudioFromMp4(mp4VideoOnly);
assert.equal(r2.stripped, false, 'no audio → not stripped');
assert.equal(r2.bytes.length, mp4VideoOnly.length);
console.log('  ✓ video-only file is left untouched');

// fragmented mp4: untouched
const frag = concat(ftyp, box('moov', trak('vide')), box('moof', new Uint8Array(4)));
const r3 = stripAudioFromMp4(frag);
assert.equal(r3.stripped, false, 'fragmented mp4 not modified');
console.log('  ✓ fragmented mp4 left untouched');

// garbage input: no crash
const r4 = stripAudioFromMp4(new Uint8Array([1, 2, 3]));
assert.equal(r4.stripped, false);
console.log('  ✓ garbage input safe (no crash)');

console.log('\nMP4 AUDIO-STRIP TESTS PASSED');
