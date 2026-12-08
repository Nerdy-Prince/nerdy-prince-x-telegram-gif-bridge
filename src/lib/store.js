// Small helpers around chrome.storage for settings + telegram session.

const KEYS = {
  CREDENTIALS: 'tg_credentials', // { apiId, apiHash }
  SESSION: 'tg_session',         // StringSession string
  ME: 'tg_me',                   // { id, firstName, username }
  SETTINGS: 'settings',          // { autoDelete, defaultCaption, theme }
};

export async function getLocal(key, fallback = null) {
  const obj = await chrome.storage.local.get(key);
  return obj[key] ?? fallback;
}

export async function setLocal(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

export async function removeLocal(key) {
  await chrome.storage.local.remove(key);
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

  getSettings: () => getLocal(KEYS.SETTINGS, { autoDelete: true, defaultCaption: '' }),
  saveSettings: (s) => setLocal(KEYS.SETTINGS, s),
};
