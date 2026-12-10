// Silence blocking browser dialogs inside extension contexts.
//
// Why this exists (a real, user-visible bug):
//   The bundled GramJS library calls `alert()` from its TypeNotFoundError
//   constructor (a debug leftover):
//       alert(`Missing MTProto Entity: Please, make sure to add TL definition ...`)
//   In the offscreen document `alert` is defined, so Chrome shows a modal
//   "The extension … says" dialog — and because `alert` is SYNCHRONOUS and
//   blocking, the whole offscreen worker (the only place downloads/uploads run)
//   freezes until the user dismisses it, and Chrome keeps re-showing it. That is
//   exactly the "download hangs / every click pops a message I can't dismiss
//   without ticking a box" report.
//
// A modal dialog must never come out of a headless extension page. We replace
// `alert`/`prompt` (and, in headless contexts, `confirm`) with safe stubs that
// log instead. The underlying error still throws normally, so it flows through
// the app's own error path and reaches the user as a proper message.

let installed = false;

export function silenceDialogs({ confirm = false } = {}) {
  try {
    const g = globalThis;
    const log = (kind, msg) => {
      try {
        console.warn(`[Nerdy Prince] suppressed ${kind}():`, msg);
      } catch {
        /* ignore */
      }
    };
    // Always: an alert() from a library must never freeze an extension page.
    if (typeof g.alert === 'function') {
      g.alert = (msg) => log('alert', msg);
    }
    // Nothing in this codebase relies on prompt().
    if (typeof g.prompt === 'function') {
      g.prompt = () => null;
    }
    // Only for headless contexts (the offscreen worker): a confirm() would block
    // forever with no one to click it.
    if (confirm && typeof g.confirm === 'function') {
      g.confirm = () => false;
    }
  } catch {
    /* ignore — never let this throw */
  }
  installed = true;
}

// Auto-install the always-safe part on import, so importing this module at the
// top of an entry point is enough.
if (!installed) silenceDialogs();

export function dialogsSilenced() {
  return installed;
}
