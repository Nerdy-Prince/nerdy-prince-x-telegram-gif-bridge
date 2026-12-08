import { build } from 'esbuild';
import { createRequire } from 'module';
import { cp, mkdir, rm, copyFile, writeFile } from 'fs/promises';
import { existsSync } from 'fs';

const require = createRequire(import.meta.url);
const stdlib = require('node-stdlib-browser/helpers/esbuild/plugin');
const stdlibPackages = require('node-stdlib-browser');

const OUT = 'dist';

const common = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome116',
  logLevel: 'warning',
  legalComments: 'none',
  define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' },
};

async function main() {
  // fresh dist
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  // 1) Side panel bundle (includes the heavy GramJS client).
  await build({
    ...common,
    entryPoints: ['src/sidepanel/panel.js'],
    outfile: `${OUT}/sidepanel/panel.bundle.js`,
    plugins: [stdlib(stdlibPackages)],
    inject: ['node-stdlib-browser/helpers/esbuild/shim'],
  });

  // 1b) Offscreen worker bundle (owns the Telegram client + queue; also needs
  //     the node polyfills because it bundles GramJS).
  await build({
    ...common,
    entryPoints: ['src/offscreen/offscreen.js'],
    outfile: `${OUT}/offscreen/offscreen.bundle.js`,
    plugins: [stdlib(stdlibPackages)],
    inject: ['node-stdlib-browser/helpers/esbuild/shim'],
  });

  // 2) Background service worker: must be lean and node-free. It only needs the
  //    pure-JS extractor, so we bundle WITHOUT the node polyfills (those pull in
  //    process/global shims that crash an MV3 service worker on boot).
  await build({
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome116',
    logLevel: 'warning',
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
    entryPoints: ['src/background/service-worker.js'],
    outfile: `${OUT}/background/service-worker.js`,
  });

  // 3) Content scripts must be classic (non-module) scripts → IIFE.
  for (const name of ['x', 'mytelegram']) {
    await build({
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome116',
      logLevel: 'warning',
      legalComments: 'none',
      entryPoints: [`src/content/${name}.js`],
      outfile: `${OUT}/content/${name}.js`,
    });
  }

  // 4) Static assets.
  await copyFile('manifest.json', `${OUT}/manifest.json`);
  await copyFile('src/sidepanel/panel.html', `${OUT}/sidepanel/panel.html`);
  await copyFile('src/sidepanel/panel.css', `${OUT}/sidepanel/panel.css`);
  await copyFile('src/offscreen/offscreen.html', `${OUT}/offscreen/offscreen.html`);
  await copyFile('src/content/x.css', `${OUT}/content/x.css`);
  await copyFile('src/content/mytelegram.css', `${OUT}/content/mytelegram.css`);
  await cp('assets', `${OUT}/assets`, { recursive: true });
  await cp('src/_locales', `${OUT}/_locales`, { recursive: true });

  // 5) Make sure the panel HTML points at the bundled script.
  const html = await import('fs/promises').then((m) => m.readFile(`${OUT}/sidepanel/panel.html`, 'utf8'));
  if (!html.includes('panel.bundle.js')) {
    console.warn('⚠ panel.html does not reference panel.bundle.js');
  }

  if (!existsSync(`${OUT}/assets/icons/icon128.png`)) {
    console.warn('⚠ icons missing — run `node scripts/make-icons.mjs`');
  }

  console.log('\n✓ BUILD DONE → dist/  (load this folder in chrome://extensions)');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
