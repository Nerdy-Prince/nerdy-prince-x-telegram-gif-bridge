# Changelog

All notable changes to this project are documented here.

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
