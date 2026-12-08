// Content script for my.telegram.org.
// Provides the in-page "spotlight" the side-panel wizard triggers, and a small
// floating helper card so the user never feels lost.

let spotlight = null;
let bubble = null;

function ensureNodes() {
  if (!spotlight) {
    spotlight = document.createElement('div');
    spotlight.className = 'np-spot';
    document.documentElement.appendChild(spotlight);
  }
  if (!bubble) {
    bubble = document.createElement('div');
    bubble.className = 'np-bubble';
    document.documentElement.appendChild(bubble);
  }
}

// Find the element that matches a wizard step.
function findTarget(key) {
  const links = [...document.querySelectorAll('a, button, .btn')];
  switch (key) {
    case 'apikeys':
      return links.find((a) => /API development tools/i.test(a.textContent));
    case 'appform':
      return (
        document.querySelector('input[name="app_title"]')?.closest('form') ||
        document.querySelector('form')
      );
    case 'copy':
      return [...document.querySelectorAll('input, code, .form-control')].find((el) =>
        /api_?hash|api_?id/i.test(el.name || el.id || el.previousElementSibling?.textContent || ''),
      ) || document.querySelector('table');
    default:
      return null;
  }
}

const COPY = {
  apikeys: 'اینجا بزن: «API development tools»',
  appform: 'این فرم را پر کن — فقط App title و Short name لازم است.',
  copy: 'این‌ها همان api_id و api_hash هستند؛ کپی‌شان کن و در پنل بچسبان.',
};

function highlight(key) {
  ensureNodes();
  const target = findTarget(key);
  bubble.textContent = COPY[key] || '';
  bubble.classList.add('show');

  if (!target) {
    spotlight.classList.remove('show');
    return;
  }
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const r = target.getBoundingClientRect();
  const pad = 8;
  spotlight.style.top = `${r.top + window.scrollY - pad}px`;
  spotlight.style.left = `${r.left + window.scrollX - pad}px`;
  spotlight.style.width = `${r.width + pad * 2}px`;
  spotlight.style.height = `${r.height + pad * 2}px`;
  spotlight.classList.add('show');

  bubble.style.top = `${r.top + window.scrollY - 52}px`;
  bubble.style.left = `${r.left + window.scrollX}px`;
}

function clear() {
  spotlight?.classList.remove('show');
  bubble?.classList.remove('show');
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'HIGHLIGHT') highlight(msg.target);
  if (msg?.type === 'CLEAR_HIGHLIGHT') clear();
});

window.addEventListener('scroll', () => clear(), { passive: true });

// Greet the user once.
(function greet() {
  ensureNodes();
  bubble.textContent = 'از پنل کنار صفحه قدم‌به‌قدم راهنمایی می‌شوی 👋';
  bubble.style.top = '14px';
  bubble.style.left = '14px';
  bubble.classList.add('show');
  setTimeout(() => clear(), 5200);
})();
