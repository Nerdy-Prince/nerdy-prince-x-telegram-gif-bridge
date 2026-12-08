// Static cross-check: every DOM id/selector the panel JS relies on must exist
// in panel.html, and every data-act must have a handler.
import { readFileSync } from 'fs';

const html = readFileSync('src/sidepanel/panel.html', 'utf8');
const js = readFileSync('src/sidepanel/panel.js', 'utf8');

const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const htmlActs = new Set([...html.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]));

const usedIds = [...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);
const usedGetById = [...js.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]);
const all = [...new Set([...usedIds, ...usedGetById])];

let bad = 0;
console.log('--- ids referenced by JS ---');
for (const id of all) {
  const ok = htmlIds.has(id);
  if (!ok) bad++;
  console.log(`  ${ok ? '✓' : '✗ MISSING'} ${id}`);
}

// data-act handlers
const jsActTargets = [...js.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]);
console.log('--- data-act ---');
for (const a of htmlActs) {
  const handled = js.includes(a);
  if (!handled) bad++;
  console.log(`  ${handled ? '✓' : '✗ UNHANDLED'} ${a}`);
}

// view ids
const viewIds = ['view-welcome', 'view-creds', 'view-login', 'view-hub'];
console.log('--- views ---');
for (const v of viewIds) {
  const ok = htmlIds.has(v);
  if (!ok) bad++;
  console.log(`  ${ok ? '✓' : '✗ MISSING'} ${v}`);
}

console.log(bad ? `\n${bad} PROBLEM(S)` : '\nALL IDS + HANDLERS OK');
process.exit(bad ? 1 : 0);
