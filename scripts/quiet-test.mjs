// The bundled GramJS library calls alert() from its error constructors. In the
// offscreen worker (headless) a real alert() is a SYNCHRONOUS modal that freezes
// the whole worker — the reported "hang + a message I can't dismiss" bug. This
// proves the silencer stubs the dialogs so they can never block.
import assert from 'node:assert';

// Fresh module instance per import tag.
const { silenceDialogs, dialogsSilenced } = await import('../src/lib/quiet.js');

// A fake window-like global with real dialog functions.
let alertCalls = 0;
let confirmCalls = 0;
let promptCalls = 0;
globalThis.alert = () => { alertCalls++; };
globalThis.confirm = () => { confirmCalls++; return true; };
globalThis.prompt = () => { promptCalls++; return 'x'; };

silenceDialogs({ confirm: true });
assert.equal(dialogsSilenced(), true, 'reports installed');

// Calling them now must NOT reach the originals.
const a = globalThis.alert('boom');
const c = globalThis.confirm('sure?');
const p = globalThis.prompt('name?');
assert.equal(alertCalls, 0, 'alert() no longer reaches the real (blocking) dialog');
assert.equal(confirmCalls, 0, 'confirm() is stubbed in headless mode');
assert.equal(promptCalls, 0, 'prompt() is stubbed');
assert.equal(a, undefined);
assert.equal(c, false, 'confirm returns false (safe default)');
assert.equal(p, null, 'prompt returns null');
console.log('  ✓ alert/confirm/prompt are all silenced and non-blocking');

// A missing global must not throw.
delete globalThis.alert;
delete globalThis.confirm;
delete globalThis.prompt;
assert.doesNotThrow(() => silenceDialogs({ confirm: true }));
console.log('  ✓ silencing is safe when a dialog global is absent');

console.log('\nQUIET-DIALOG UNIT TESTS PASSED');
