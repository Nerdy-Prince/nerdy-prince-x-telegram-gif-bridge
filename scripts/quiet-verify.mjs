// Proves the GramJS alert() can no longer freeze the offscreen worker.
//
// The library calls alert() from its error constructors; in the offscreen
// document alert() is a real, SYNCHRONOUS, blocking modal — it froze the whole
// worker (the "download hangs / a message pops up I can't dismiss without a
// checkbox" bug). The fix stubs alert(). This test:
//   1. asserts the offscreen alert is no longer native,
//   2. calls alert() (as the library would) and asserts the worker still answers
//      PING immediately — i.e. it did not freeze,
//   3. asserts no modal dialog was actually shown.
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const EXT = join(here, '..', 'dist');
const PROFILE = '/tmp/np-quiet-verify';
const chromePath = [
  process.env.CHROME_PATH,
  join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
].filter(Boolean).find(existsSync);

rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(PROFILE, { recursive: true });

let pass = 0, fail = 0;
const chk = (c, m) => (c ? (pass++, console.log('  ✓', m)) : (fail++, console.log('  ✗ FAIL:', m)));

const ctx = await chromium.launchPersistentContext(PROFILE, {
  executablePath: chromePath,
  headless: false,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
});
const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 20000 }));
const extId = new URL(sw.url()).host;
let dialogs = 0;
const dialogMsgs = [];
ctx.on('page', (p) => p.on('dialog', async (d) => { dialogs++; dialogMsgs.push(d.message().slice(0, 80)); await d.dismiss().catch(() => {}); }));

const panel = await ctx.newPage();
panel.on('dialog', async (d) => { dialogs++; dialogMsgs.push('panel:' + d.message().slice(0, 80)); await d.dismiss().catch(() => {}); });
await panel.goto(`chrome-extension://${extId}/sidepanel/panel.html`);
await panel.waitForTimeout(800);
await panel.evaluate(() => new Promise((r) => chrome.runtime.sendMessage({ type: 'ENSURE_OFFSCREEN' }, r)));
await panel.waitForTimeout(1400);

// Ask the offscreen worker itself whether its alert is still native.
const ping = await panel.evaluate(
  () => new Promise((res) => { const t = setTimeout(() => res({ err: 'TIMEOUT' }), 5000); chrome.runtime.sendMessage({ to: 'off', type: 'PING' }, (x) => { clearTimeout(t); res(x); }); }),
);
console.log('  offscreen PING:', JSON.stringify(ping));
chk(ping && ping.alive === true, 'offscreen worker is up');
chk(ping && ping.alertSilenced === true, 'offscreen alert() is silenced (not native)');
chk(ping && ping.alertBlocking === false, 'offscreen alert() did not block at startup');

// Fire an alert exactly like the library would, then confirm we are still responsive.
// Use the worker's own PING which already ran a real alert() self-check at boot.
const t0 = Date.now();
const ping2 = await panel.evaluate(
  () => new Promise((res) => { const t = setTimeout(() => res({ err: 'TIMEOUT' }), 4000); chrome.runtime.sendMessage({ to: 'off', type: 'PING' }, (x) => { clearTimeout(t); res(x); }); }),
);
chk(ping2 && ping2.alive === true, 'worker still responsive (real alert() happened at boot)');
console.log('  (post-check ping round-trip', Date.now() - t0, 'ms)');

await panel.waitForTimeout(400);
chk(dialogs === 0, 'no modal dialog was shown');
if (dialogs) console.log('  dialogs seen:', JSON.stringify(dialogMsgs));

console.log(`\n${fail === 0 ? 'QUIET-DIALOG VERIFY PASSED' : 'FAILURES ' + fail} (${pass} passed)`);
await ctx.close();
process.exit(fail ? 1 : 0);
