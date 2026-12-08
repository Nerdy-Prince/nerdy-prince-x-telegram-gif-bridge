// Render a static snapshot of the hub view with a populated, tidy queue so the
// new layout (compact preview + sections) can be reviewed.
import { readFileSync, writeFileSync } from 'fs';

const html = readFileSync('src/sidepanel/panel.html', 'utf8');
const css = readFileSync('src/sidepanel/panel.css', 'utf8');

const stub = `<script>
window.chrome={storage:{local:{_d:{},async get(k){return typeof k==='string'?{[k]:this._d[k]}:{...this._d};},async set(o){Object.assign(this._d,o);},async remove(k){delete this._d[k];},async clear(){this._d={};}}},runtime:{onMessage:{addListener(){}},sendMessage(){return Promise.resolve();}},tabs:{create(){},query(){return Promise.resolve([]);},sendMessage(){},update(){}}};
window.scrollTo=()=>{};
</script>`;

let out = html
  .replace('<link rel="stylesheet" href="panel.css" />', `<style>${css}</style>`)
  .replace('<script type="module" src="panel.bundle.js"></script>', '')
  .replace('</head>', `${stub}</head>`);

// show hub only
out = out.replace(/<section class="view" id="view-(welcome|creds|login)"([^>]*)>/g, (m, id) =>
  m.includes('hidden') ? m : m.replace('>', ' hidden>'),
);
out = out.replace(/<section class="view" id="view-hub"([^>]*)>/, (m) => m.replace(/\s+hidden/, ''));
out = out.replace('<div class="me-name" id="me-name">—</div>', '<div class="me-name" id="me-name">Nerdy Prince</div>');
out = out.replace('<div class="me-sub" id="me-sub"></div>', '<div class="me-sub" id="me-sub">@Nerdy_Prince1</div>');
out = out.replace('<span id="gif-count">…</span>', '<span id="gif-count">۲۴۸</span>');

const rows = [
  ['working', 'گیف X', 'آپلود ۶۵٪', 0.65],
  ['pending', 'ویدیو X', 'در صف', 0],
  ['error', 'گیف X', 'خطا — دوباره بزن', 0.2],
];
const doneRows = [
  ['گیف X', 'به ذخیره‌شده‌ها اضافه شد'],
  ['گیف X', 'گیف شد (صدا حذف شد)'],
];
const rowHtml = (state, title, detail, prog) => `
  <li class="q-item q-${state}">
    <div class="q-preview"><span class="q-thumb q-thumb-empty"></span></div>
    <div class="q-body">
      <div class="q-title">${title}</div>
      <div class="q-meta">${detail}</div>
      ${state === 'working' || state === 'pending' ? `<div class="q-bar"><i style="width:${prog * 100}%"></i></div>` : ''}
    </div>
    <div class="q-actions">
      <div class="q-state ${state}">${{ working: 'در حال ارسال', pending: 'در صف', error: 'خطا', done: '✓' }[state]}</div>
      ${state === 'error' || state === 'pending' ? '<button class="q-retry">↻</button>' : ''}
      <button class="q-remove">✕</button>
    </div>
  </li>`;

let queueHtml = rows.map((r) => rowHtml(...r)).join('');
queueHtml += '<li class="q-sep">انجام‌شده‌ها</li>';
queueHtml += doneRows.map(([t, d]) => rowHtml('done', t, d, 1)).join('');

out = out.replace('<ul class="queue" id="queue-list"></ul>', `<ul class="queue" id="queue-list">${queueHtml}</ul>`);
out = out.replace('<div class="empty" id="queue-empty">هنوز چیزی در صف نیست.</div>', '<div class="empty" id="queue-empty" hidden>هنوز چیزی در صف نیست.</div>');
out = out.replace('<div class="queue-toolbar" id="queue-toolbar" hidden>', '<div class="queue-toolbar" id="queue-toolbar">');
out = out.replace('<span class="q-count" id="queue-count"></span>', '<span class="q-count" id="queue-count">۳ در جریان · ۲ انجام‌شده</span>');
out = out.replace('<button class="mini-link" id="btn-clear-done" hidden>', '<button class="mini-link" id="btn-clear-done">');

writeFileSync('/tmp/snap_hub2.html', out);
console.log('wrote /tmp/snap_hub2.html');
