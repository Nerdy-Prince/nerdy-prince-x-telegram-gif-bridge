// Render static snapshots of each panel view (no reliance on runtime timers),
// so the design can be reviewed standalone.
import { readFileSync, writeFileSync } from 'fs';

const html = readFileSync('src/sidepanel/panel.html', 'utf8');
const css = readFileSync('src/sidepanel/panel.css', 'utf8');

const stub = `<script>
window.chrome={storage:{local:{_d:{},async get(k){return typeof k==='string'?{[k]:this._d[k]}:{...this._d};},async set(o){Object.assign(this._d,o);},async remove(k){delete this._d[k];},async clear(){this._d={};}}},runtime:{onMessage:{addListener(){}},sendMessage(){return Promise.resolve();}},tabs:{create(){},query(){return Promise.resolve([]);},sendMessage(){},update(){}}};
window.scrollTo=()=>{};
</script>`;

function base() {
  return html
    .replace('<link rel="stylesheet" href="panel.css" />', `<style>${css}</style>`)
    .replace('<script type="module" src="panel.bundle.js"></script>', '')
    .replace('</head>', `${stub}</head>`);
}

function showView(doc, name) {
  return doc.replace(/<section class="view" id="view-(\w+)"[^>]*>/g, (m, id) =>
    id === name ? m.replace(/\s+hidden/, '') : m.includes('hidden') ? m : m.replace('>', ' hidden>'),
  );
}

let creds = showView(base(), 'creds')
  .replace('<li data-key="open">', '<li data-key="open" class="active">')
  .replace('<li data-key="apikeys">', '<li data-key="apikeys" class="active">')
  .replace('id="inp-apiid" type="text"', 'id="inp-apiid" type="text" value="1234567"')
  .replace('id="inp-apihash" type="text"', 'id="inp-apihash" type="text" value="a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"');
writeFileSync('/tmp/snap_creds.html', creds);

let login = showView(base(), 'login')
  .replace('id="inp-phone" type="tel"', 'id="inp-phone" type="tel" value="+98 912 000 0000"');
writeFileSync('/tmp/snap_login.html', login);

let hub = showView(base(), 'hub');
hub = hub.replace('<div class="me-name" id="me-name">—</div>', '<div class="me-name" id="me-name">Nerdy Prince</div>');
hub = hub.replace('<div class="me-sub" id="me-sub"></div>', '<div class="me-sub" id="me-sub">@nerdyprince</div>');
hub = hub.replace('<span id="gif-count">…</span>', '<span id="gif-count">۲۴۸</span>');
hub = hub.replace('<div class="empty" id="queue-empty">هنوز چیزی در صف نیست.</div>', '<div class="empty" id="queue-empty" hidden>هنوز چیزی در صف نیست.</div>');
const rows = [
  ['گیف X', 'به ذخیره‌شده‌ها اضافه شد', 'done', '✓', 1],
  ['گیف X', 'آپلود ۷۲٪', 'working', 'در حال ارسال', 0.72],
  ['ویدیو X', 'در صف', 'pending', 'در صف', 0],
];
const rowsHtml = rows
  .map(
    ([t, d, s, lbl, p]) =>
      `<li><div class="q-thumb"></div><div class="q-body"><div class="q-title">${t}</div><div class="q-meta">${d}</div><div class="q-bar"><i style="width:${p * 100}%"></i></div></div><div class="q-state ${s}">${lbl}</div></li>`,
  )
  .join('');
hub = hub.replace('<ul class="queue" id="queue-list"></ul>', `<ul class="queue" id="queue-list">${rowsHtml}</ul>`);
writeFileSync('/tmp/snap_hub.html', hub);

// welcome view
let welcome = showView(base(), 'welcome');
writeFileSync('/tmp/snap_welcome.html', welcome);

console.log('wrote snap_welcome/creds/login/hub.html');
