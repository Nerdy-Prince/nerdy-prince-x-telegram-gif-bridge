// Independent verification: does a standard MP4 demuxer (mp4box) agree that the
// stripped file has only the video track?
import { createRequire } from 'node:module';
import assert from 'node:assert';
const require = createRequire(import.meta.url);
const MP4Box = require('mp4box');
const { stripAudioFromMp4 } = await import('../src/lib/mp4.js');

function box(type, payload) {
  const size = 8 + payload.length;
  const b = new Uint8Array(size);
  new DataView(b.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  b.set(payload, 8);
  return b;
}
function hdlr(t) {
  const p = new Uint8Array(24);
  for (let i = 0; i < 4; i++) p[8 + i] = t.charCodeAt(i); // handler_type at offset 8
  return box('hdlr', p);
}
function trak(t) { return box('trak', box('mdia', hdlr(t))); }
function concat(...a) {
  const n = a.reduce((s, x) => s + x.length, 0);
  const o = new Uint8Array(n);
  let p = 0;
  for (const x of a) { o.set(x, p); p += x.length; }
  return o;
}

const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d]));
const mp4 = concat(ftyp, box('moov', concat(trak('vide'), trak('soun'))), box('mdat', new Uint8Array(64)));

function trackTypes(data) {
  const f = MP4Box.createFile();
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  ab.fileStart = 0;
  const info = f.appendBuffer(ab);
  f.flush();
  return (info?.tracks || []).map((t) => t.track_type || t.codec);
}

const before = trackTypes(mp4);
console.log('  demuxer sees BEFORE:', JSON.stringify(before));
assert.ok(before.some((t) => /soun|mp4a|audio/i.test(String(t))), 'audio present before');

const { bytes } = stripAudioFromMp4(mp4);
const after = trackTypes(bytes);
console.log('  demuxer sees AFTER :', JSON.stringify(after));

assert.equal(bytes.length, mp4.length, 'byte length preserved (offsets valid)');
assert.ok(!after.some((t) => /soun|mp4a|audio/i.test(String(t))), 'no audio track after strip');
assert.ok(after.some((t) => /vide|avc|h26/i.test(String(t))), 'video track still present');

console.log('  ✓ real mp4box demuxer confirms audio is gone, video remains, size equal');
console.log('\nMP4BOX VERIFICATION PASSED');
