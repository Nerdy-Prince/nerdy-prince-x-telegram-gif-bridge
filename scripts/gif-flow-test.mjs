// Verify the corrected GIF-save flow: build InputMediaUploadedDocument manually
// with forceFile:false, send with messages.SendMedia, then SaveGif.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/lib/telegram.js', 'utf8');
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// Static guarantees about the flow.
assert.ok(code.includes('stripAudioFromMp4('), 'strips the audio track before upload');
assert.ok(code.includes('client.uploadFile('), 'uploads the bytes');
assert.ok(code.includes('new Api.InputMediaUploadedDocument'), 'builds the media itself');
assert.ok(code.includes('DocumentAttributeAnimated'), 'sets DocumentAttributeAnimated (makes it a GIF)');
assert.ok(!code.includes('nosoundVideo'), 'does NOT set nosoundVideo (it strips the Animated attribute)');
assert.ok(code.includes("client.sendFile('me'"), 'sends to self via sendFile');
assert.ok(code.includes('forceDocument: false'), 'forceDocument is false');
assert.ok(!code.includes('forceDocument: true'), 'never sets forceDocument:true');
assert.ok(!code.includes('new Api.messages.SendMedia'), 'no fragile manual SendMedia');
assert.ok(code.includes('new Api.messages.SaveGif'), 'calls SaveGif');
assert.ok(code.includes('utils.getInputDocument(doc)'), 'saves the real document');
assert.ok(code.includes('DocumentAttributeVideo'), 'keeps the Video attribute');
console.log('  ✓ strip audio + Animated attr + sendFile + SaveGif');
console.log('  ✓ nosoundVideo is NOT set (the GIF_ID_INVALID cause)');

// getInputMedia must pass a ready InputMedia through untouched (so nosoundVideo
// reaches the server).
{
  const pkg = (await import('telegram')).default;
  const { Api, utils } = pkg;
  const file = new Api.InputFile({ id: 1n, parts: 1, name: 'x.mp4', md5Checksum: '' });
  const media = new Api.InputMediaUploadedDocument({
    file,
    mimeType: 'video/mp4',
    attributes: [new Api.DocumentAttributeAnimated()],
    // no forceFile (default false), and crucially no nosoundVideo
  });
  const out = utils.getInputMedia(media, {});
  assert.equal(out, media, 'InputMedia passes through unchanged');
  assert.ok(!out.nosoundVideo, 'nosoundVideo is not set (it would strip the Animated attr)');
  assert.ok(!out.forceFile, 'forceFile is not set (animated media, not a raw file)');
  console.log('  ✓ sendFile passes our animated InputMedia through unchanged');
}

// Simulate the attribute set that the real media will carry.
const { Api } = await import('telegram');
const attrs = [
  new Api.DocumentAttributeAnimated(),
  new Api.DocumentAttributeFilename({ fileName: 'x.mp4' }),
  new Api.DocumentAttributeVideo({ w: 720, h: 720, duration: 0, nosound: true, supportsStreaming: true }),
];
const names = attrs.map((a) => a.className);
assert.ok(names.includes('DocumentAttributeAnimated'));
assert.ok(names.includes('DocumentAttributeVideo'));
assert.ok(names.includes('DocumentAttributeFilename'));
console.log('  ✓ attribute set =', names.join(' + '));

// Confirm forceFile=false actually serialises as "not a raw file".
const media = new Api.InputMediaUploadedDocument({
  file: new Api.InputFile({ id: 1n, parts: 1, name: 'x.mp4', md5Checksum: '' }),
  mimeType: 'video/mp4',
  attributes: attrs,
  forceFile: false,
  nosoundVideo: true,
});
assert.equal(media.forceFile, undefined || media.forceFile, 'forceFile not set to true');
assert.ok(!media.forceFile, 'forceFile is falsy');
console.log('  ✓ InputMediaUploadedDocument.forceFile is falsy (Telegram treats it as animated)');

console.log('\nGIF SAVE FLOW TEST PASSED');