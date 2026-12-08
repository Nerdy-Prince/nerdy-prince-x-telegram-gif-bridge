// Storage helpers.
//
// IMPORTANT: an offscreen document only has the `runtime` extension API — it has
// NO `chrome.storage`. So this module transparently falls back to proxying every
// read/write through the service worker when `chrome.storage` is unavailable.
// That lets the exact same Telegram + queue code run in the offscreen worker.

const KEYS = {
  CREDENTIALS: 'tg_credentials', // { apiId, apiHash }
  SESSION: 'tg_session', // StringSession string
  ME: 'tg_me', // { id, firstName, username }
  SETTINGS: 'settings', // { autoDelete, defaultCaption, theme }
};

function hasChromeStorage() {
  try {
    return !!(globalThis.chrome && chrome.storage && chrome.storage.local);
  } catch {
    return false;
  }
}

// Ask the service worker to perform a storage op on our behalf (offscreen path).
function proxy(op, key, value) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage({ to: 'sw', type: 'STORE', op, key, value }, (resp) => {
        const err = chrome.runtime.lastError;
        if (err) return reject(new Error(err.message || 'storage proxy failed'));
        if (resp && resp.ok === false) return reject(new Error(resp.error || 'storage proxy failed'));
        resolve(resp ? resp.value : undefined);
      });
    } catch (e) {
      reject(e);
    }
  });
}

export async function getLocal(key, fallback = null) {
  if (hasChromeStorage()) {
    const obj = await chrome.storage.local.get(key);
    return obj[key] ?? fallback;
  }
  const v = await proxy('get', key);
  return v ?? fallback;
}

export async function setLocal(key, value) {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }
  await proxy('set', key, value);
}

export async function removeLocal(key) {
  if (hasChromeStorage()) {
    await chrome.storage.local.remove(key);
    return;
  }
  await proxy('remove', key);
}

export const Store = {
  getCredentials: () => getLocal(KEYS.CREDENTIALS, null),
  saveCredentials: (c) => setLocal(KEYS.CREDENTIALS, c),
  clearCredentials: () => removeLocal(KEYS.CREDENTIALS),

  getSession: () => getLocal(KEYS.SESSION, ''),
  saveSession: (s) => setLocal(KEYS.SESSION, s),
  clearSession: () => removeLocal(KEYS.SESSION),

  getMe: () => getLocal(KEYS.ME, null),
  saveMe: (m) => setLocal(KEYS.ME, m),
  clearMe: () => removeLocal(KEYS.ME),

  getSettings: () => getLocal(KEYS.SETTINGS, { autoDelete: true }),
  saveSettings: (s) => setLocal(KEYS.SETTINGS, s),
};