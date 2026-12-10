# Changelog

All notable changes to this project are documented here.

## [1.3.2] — 2026-12-10

### Fixed — the real cause of the hangs and the un-dismissable popup
- **A bundled library was calling `alert()` — and that froze everything.** The
  GramJS error constructors ship a debug leftover:
  `alert("Missing MTProto Entity: ...")`. In the offscreen worker (our only
  download/upload place) `alert` is a real, **synchronous, blocking** modal, so
  every time it fired the whole worker locked up until you dismissed the dialog —
  and Chrome kept re-showing it. That is exactly the report: downloads hanging,
  and "a message from the extension" that would not close unless you ticked
  "prevent this page from creating additional dialogs". The worker now silences
  `alert`/`prompt` (and `confirm`) at startup, so a library can never block it
  again. Verified in a real browser: `alert()` returns instantly and the worker
  stays responsive (`quiet-verify`).
- **A stalled Telegram connect could freeze the whole queue.** `isAuthorized()`
  (which opens the MTProto socket) had no time limit; on a bad network it could
  hang forever with nothing to interrupt it. It is now bounded (20s), so the
  queue moves on and the item stays retryable instead of spinning.

### Notes
- The download/upload engine itself was already sound; the "hang" was the blocking
  dialog + the unbounded connect, not the transfer logic.
- Added `scripts/quiet-test.mjs` (unit) and `scripts/quiet-verify.mjs` (real
  browser) so a future re-introduced dialog fails the suite.

## [1.3.1] — 2026-12-08

### Fixed (the extension was effectively broken after v1.3.0)
- **The offscreen worker had no storage API.** Per Chrome's docs, an offscreen
  document can only use `browser.runtime` — `chrome.storage` does not exist there.
  The v1.3.0 queue runner read `chrome.storage` directly, so every queue/session
  operation threw instantly and the message port closed (looked like "broken").
  Storage now goes through a transparent proxy to the service worker when the API
  is missing. Verified in a real browser: `STATE`/`ENQUEUE` now work end-to-end.
- **"Reload the extension" was a dead end.** That message came from an orphaned
  content script in an already-open X tab; reloading the extension can never fix
  it (only the tab can be re-scripted). The service worker now **re-injects the
  content script into open X tabs** on install/update, and the script is
  idempotent so no duplicate buttons appear. The error text is now the honest
  "صفحه را رفرش کن (Ctrl+R)" for the rare case re-injection can't reach the tab.

### Improved — download system rebuild
- **No more total-download cap.** A healthy slow download used to be killed at a
  fixed wall-clock limit and retried forever. It now uses a **stall timeout** (fail
  only when no bytes arrive for 25s) plus a 10-minute absolute ceiling.
- **Integrity check.** If the server's `content-length` and the bytes received
  disagree (dropped connection), the clip is retried instead of uploading a
  truncated, broken GIF.
- **Smarter retries.** Hard 4xx/5xx responses (e.g. a deleted clip) fail once
  instead of looping; transient/network errors retry with backoff.

### Improved — one-click
- A multi-clip tweet is sent in **one message** (`BRIDGE_GIFS`) instead of one
  round-trip per clip, so it can't half-add and it's faster.
- **Dedupe**: the same clip (by real video id) is never queued twice — not when it
  appears from both the page DOM and the API, not at two resolutions, and not when
  you click the button again. An *errored* clip can still be retried.

### Tests
- New suites: `storage-proxy-test`, `dedupe-test`, `download-test`, plus real
  browser runs `e2e-verify` and `reinject-verify` (all green).

## [1.3.0] — 2026-12-08

### Fixed
- **Downloads no longer freeze or get stuck when the panel is closed.** All of the
  work (the Telegram session, downloading from X, uploading, and the queue) used
  to live in the side panel itself, so closing the panel killed everything
  mid-flight and items sat in the queue until you re-opened it. That work now
  runs in a persistent **offscreen worker**, which keeps running regardless of
  the panel. The side panel is now just a view.
- **The queue drains on its own.** A `chrome.alarms` heartbeat wakes the service
  worker every minute, recreates the offscreen worker if needed, and pushes the
  queue forward — so a queued GIF finishes even if you never open the panel.
- **Hung steps time out and become retryable** instead of spinning forever:
  downloads have a hard timeout with retries, uploads have an upload timeout,
  and any item left "working" by a killed session is auto-repaired to retryable.
- **Clearer errors — including network ones.** The user asked to know whether
  the problem is their connection, so network failures are labeled distinctly
  ("خطای شبکه — اتصال اینترنت را بررسی کن") instead of a generic failure.

## [1.2.0] — 2026-12-08

### Added
- **Inline preview**: each queue item shows a small thumbnail that plays the clip
  on hover (or on tap), so you can tell what you're sending at a glance.

### Changed
- **Tidier queue**: active items (sending/queued/errored) stay on top and finished
  items drop to a separate, visually quieter "انجام‌شده‌ها" section.
- Added a queue toolbar showing the counts and a **"پاک کردن انجام‌شده‌ها"**
  button to clear finished items in one click.
- Finished items now **auto-prune**: only the newest few are kept, so the list
  never piles up.

## [1.1.0] — 2026-12-08

### Fixed
- **Saved GIFs now work end-to-end.** The root cause of `GIF_ID_INVALID` was the
  `nosound_video` flag on `inputMediaUploadedDocument`: per the official Telegram
  schema, when set, the `documentAttributeAnimated` attribute is **not** added
  even for videos without audio — so the file became a plain video and
  `messages.saveGif` rejected it. The flag is now omitted, and the correct
  attribute set (`Animated` + `Video` + `Filename`) is sent.
- **Audio is stripped from the clip itself** (lossless MP4 `trak` removal), the
  same effect as Telegram's own "remove sound" toggle, so clips play as GIFs.
- **Robust tweet extraction** across three sources: the page DOM (most reliable),
  the syndication API (with the correct react-tweet token), and the public
  fxtwitter API as a fallback.
- **"Add to Telegram" button now detects more GIFs** (including posts that only
  show a `tweet_video_thumb` before playback) and is re-usable: retry after an
  error, and re-send after success.
- **No more login flash on open** when a saved session already exists.
- **Queue recovery**: items stuck mid-flight are retryable, with per-item
  retry/remove controls and a resilient download (timeout + one retry).
- **Service worker** rebuilt without Node polyfills (crashed MV3 on boot) and
  hardened so message handlers always reply — fixing "خطا در ارتباط".

### Added
- Side-panel wizard with step-by-step guidance on `my.telegram.org` (in-page
  spotlight), Persian UI, and an offline Vazirmatn font.
- Automatic deletion of the temporary "me" message after saving.

## [1.0.0] — 2026-12-07

### Added
- Initial release: Manifest V3 extension, one-click add from X to Telegram
  saved GIFs via MTProto (GramJS), side panel, and API-credential wizard.
