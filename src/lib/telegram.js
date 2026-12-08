// All Telegram / MTProto logic. Runs inside the side panel document.
//
// Flow to add a GIF to the user's saved-GIF collection with a real user account:
//   1. Send the clip to our own chat ("me") as a real animated document. This
//      yields a concrete Document with a valid access_hash + file_reference.
//   2. Read that Document off the sent message.
//   3. messages.SaveGif({ id: <InputDocument>, unsave:false }) -> the actual add.
//   4. Delete the temporary "me" message to keep chat clean.
//
// NOTE: calling messages.UploadMedia alone and then SaveGif fails with
// GIF_ID_INVALID, because UploadMedia's document reference cannot be reused.

import {
  TelegramClient,
  StringSession,
  Api,
  utils,
  computeCheck,
  CustomFile,
} from './gram-entry.js';
import { Store } from './store.js';
import { stripAudioFromMp4 } from './mp4.js';

let client = null;
let creds = null; // { apiId, apiHash }
let pending = {}; // holds code hash etc. between wizard steps

function newClient(sessionStr) {
  const session = new StringSession(sessionStr || '');
  return new TelegramClient(session, Number(creds.apiId), creds.apiHash, {
    connectionRetries: 5,
    useWSS: true, // must be true: we are a browser (wss://…web.telegram.org)
    deviceModel: 'Nerdy Prince',
    systemVersion: 'Chrome Extension',
    appVersion: '1.0.0',
    langCode: 'fa',
    systemLangCode: 'fa',
    useIPV6: false,
    autoReconnect: true,
  });
}

// ---------- Connection / auth ----------

export function isConnected() {
  return !!client && client.connected;
}

export async function ensureConnected() {
  const c = await Store.getCredentials();
  if (!c?.apiId || !c?.apiHash) {
    throw new Error('NO_CREDENTIALS');
  }
  creds = c;
  const session = await Store.getSession();
  if (!client) {
    client = newClient(session);
  }
  if (!client.connected) {
    await client.connect();
  }
  return client;
}
export async function isAuthorized() {
  await ensureConnected();
  return client.checkAuthorization();
}

// Step 1 of login: request an OTP for the phone number.
export async function sendLoginCode(phoneNumber) {
  await ensureConnected();
  const { phoneCodeHash, isCodeViaApp } = await client.sendCode(
    { apiId: Number(creds.apiId), apiHash: creds.apiHash },
    phoneNumber,
  );
  pending.phoneNumber = phoneNumber;
  pending.phoneCodeHash = phoneCodeHash;
  return { isCodeViaApp };
}

// Step 2: submit the OTP. May throw SESSION_PASSWORD_NEEDED (2FA).
export async function submitLoginCode(code) {
  await ensureConnected();
  try {
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: pending.phoneNumber,
        phoneCodeHash: pending.phoneCodeHash,
        phoneCode: String(code).trim(),
      }),
    );
  } catch (err) {
    const msg = err?.errorMessage || err?.message || '';
    if (msg.includes('SESSION_PASSWORD_NEEDED')) {
      const e = new Error('NEED_PASSWORD');
      e.code = 'NEED_PASSWORD';
      throw e;
    }
    throw err;
  }
  return finalizeLogin();
}

// Step 3 (optional): 2FA password.
export async function submitPassword(password) {
  await ensureConnected();
  const pwd = await client.invoke(new Api.account.GetPassword());
  const check = await computeCheck(pwd, password);
  await client.invoke(new Api.auth.CheckPassword({ password: check }));
  return finalizeLogin();
}

async function finalizeLogin() {
  const me = await client.getMe();
  const info = {
    id: String(me.id),
    firstName: me.firstName || '',
    lastName: me.lastName || '',
    username: me.username || '',
    phone: me.phone || '',
  };
  await Store.saveSession(client.session.save());
  await Store.saveMe(info);
  pending = {};
  return info;
}

export async function logout() {
  try {
    if (client?.connected) await client.invoke(new Api.auth.LogOut());
  } catch {
    /* ignore */
  }
  try {
    await client?.disconnect();
  } catch {
    /* ignore */
  }
  client = null;
  await Store.clearSession();
  await Store.clearMe();
}

// ---------- GIF upload + save ----------

/**
 * Add an mp4 "gif" to the user's Telegram saved-GIF collection.
 *
 * The thing that makes an upload a GIF (not a video) is DocumentAttributeAnimated.
 * IMPORTANT: do NOT set `nosoundVideo` on the media — per the official schema,
 * "if set, the documentAttributeAnimated attribute will not be set even for
 * videos without audio", which strips the GIF-ness and makes SaveGif fail with
 * GIF_ID_INVALID. We still strip the audio track from the file itself so the
 * clip plays like a GIF.
 *
 *   1. Strip the audio track (like Telegram's own "remove sound" toggle).
 *   2. Send to our own chat as an animated document (Send/sendMedia), which
 *      registers it server-side and returns a real Document carrying the
 *      Animated attribute.
 *   3. messages.SaveGif({ id, unsave:false })  -> the actual add.
 *   4. messages.DeleteMessages -> clean up the temp message.
 */
export async function addGifToSaved(bytes, filename, opts = {}) {
  await ensureConnected();
  if (!(await client.checkAuthorization())) throw new Error('NOT_AUTHORIZED');

  const { width = 0, height = 0, onProgress, keepMessage = false } = opts;

  // Strip the audio track so Telegram treats the clip as an animation/GIF.
  let data = bytes;
  let hadAudio = false;
  try {
    const res = stripAudioFromMp4(bytes);
    data = res.bytes;
    hadAudio = res.stripped;
  } catch {
    /* if parsing fails, send the original bytes */
  }

  const custom = new CustomFile(filename, data.length, '', data);

  // 1) Upload the raw bytes.
  const fileHandle = await client.uploadFile({
    file: custom,
    workers: 1,
    onProgress: (p) => onProgress?.(Math.min(0.8, p * 0.8)),
  });

  // 2) Build the media as an ANIMATION. The attributes are what make it a GIF:
  //    Video (dimensions) + Filename + Animated. NO nosoundVideo flag.
  const attributes = [
    new Api.DocumentAttributeVideo({
      w: width || 0,
      h: height || 0,
      duration: 0,
      roundMessage: false,
      supportsStreaming: true,
      nosound: true,
    }),
    new Api.DocumentAttributeFilename({ fileName: filename }),
    new Api.DocumentAttributeAnimated(), // <- this is what makes it a GIF
  ];

  const media = new Api.InputMediaUploadedDocument({
    file: fileHandle,
    mimeType: 'video/mp4',
    attributes,
    // NOTE: forceFile false, and crucially NO nosoundVideo (it strips Animated).
  });

  // 3) Send to self so the server registers it as an animation and returns a
  //    real Document with the Animated attribute.
  const message = await client.sendFile('me', {
    file: media,
    forceDocument: false,
    workers: 1,
  });
  onProgress?.(0.92);

  const doc = message?.media?.document;
  if (!doc) throw new Error('UPLOAD_FAILED');

  // 4) The actual "add to saved GIFs" call, using the real animated document.
  const inputDoc = utils.getInputDocument(doc);
  await client.invoke(new Api.messages.SaveGif({ id: inputDoc, unsave: false }));
  onProgress?.(0.98);

  // 5) Clean up the temp message (best-effort).
  if (!keepMessage && message?.id) {
    try {
      await client.invoke(new Api.messages.DeleteMessages({ revoke: true, id: [message.id] }));
    } catch {
      /* harmless if it stays */
    }
  }

  onProgress?.(1);
  return { added: true, strippedAudio: hadAudio };
}

export async function getSavedGifCount() {
  try {
    await ensureConnected();
    const res = await client.invoke(new Api.messages.GetSavedGifs({ hash: 0 }));
    return res?.gifs?.length ?? 0;
  } catch {
    return null;
  }
}
