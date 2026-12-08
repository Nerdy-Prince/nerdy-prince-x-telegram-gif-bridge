// Smoke test: bundle the gram-entry for node and confirm all APIs we rely on
// actually resolve and are constructible.
import { build } from 'esbuild';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const stdlib = require('node-stdlib-browser/helpers/esbuild/plugin');
const stdlibPackages = require('node-stdlib-browser');

await build({
  entryPoints: ['src/lib/gram-entry.js'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outfile: '/tmp/gramtest.mjs',
  plugins: [stdlib(stdlibPackages)],
  inject: ['node-stdlib-browser/helpers/esbuild/shim'],
  define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  logLevel: 'error',
});

const G = await import('/tmp/gramtest.mjs');
const need = ['TelegramClient', 'StringSession', 'Api', 'utils', 'computeCheck', 'CustomFile'];
let ok = true;
for (const n of need) {
  const has = typeof G[n] !== 'undefined';
  console.log(`  ${has ? '✓' : '✗'} ${n}`);
  if (!has) ok = false;
}

// Confirm the exact TL classes we invoke exist.
const tlNeeds = [
  ['Api.messages.SaveGif', G.Api?.messages?.SaveGif],
  ['Api.messages.UploadMedia', G.Api?.messages?.UploadMedia],
  ['Api.messages.GetSavedGifs', G.Api?.messages?.GetSavedGifs],
  ['Api.auth.SignIn', G.Api?.auth?.SignIn],
  ['Api.auth.CheckPassword', G.Api?.auth?.CheckPassword],
  ['Api.account.GetPassword', G.Api?.account?.GetPassword],
  ['Api.UploadMedia', G.Api?.messages?.UploadMedia],
  ['Api.InputMediaUploadedDocument', G.Api?.InputMediaUploadedDocument],
  ['Api.DocumentAttributeAnimated', G.Api?.DocumentAttributeAnimated],
  ['Api.DocumentAttributeVideo', G.Api?.DocumentAttributeVideo],
  ['Api.DocumentAttributeFilename', G.Api?.DocumentAttributeFilename],
  ['utils.getInputDocument', G.utils?.getInputDocument],
  ['CustomFile', G.CustomFile],
];
for (const [n, v] of tlNeeds) {
  const has = typeof v !== 'undefined';
  console.log(`  ${has ? '✓' : '✗'} ${n}`);
  if (!has) ok = false;
}

// Try constructing a client (no network connect).
try {
  const c = new G.TelegramClient(new G.StringSession(''), 12345, '0'.repeat(32), {
    useWSS: true,
    connectionRetries: 0,
    deviceModel: 'Nerdy Prince',
    systemVersion: 'Chrome Extension',
    appVersion: '1.0.0',
    langCode: 'fa',
    systemLangCode: 'fa',
  });
  console.log('  ✓ TelegramClient constructed:', c.constructor.name);
} catch (e) {
  console.log('  ✗ client construct failed:', e.message);
  ok = false;
}

console.log(ok ? '\nSMOKE TEST PASSED' : '\nSMOKE TEST FAILED');
process.exit(ok ? 0 : 1);
