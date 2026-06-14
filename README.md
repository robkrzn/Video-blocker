# Autoplay Video Blocker for Facebook & Instagram

A Manifest V3 Chrome extension that **silently** blocks autoplay videos on
Facebook and Instagram. No overlays, placeholders, or UI on top of the videos —
playback simply doesn't start until **you click the video**.

- 🔇 **Silent** — nothing is drawn over the page; blocked videos just stay paused.
- ♾️ **Survives infinite scroll** — a subtree `MutationObserver` plus a
  prototype-level `play()` override cover videos React mounts on the fly.
- 👆 **Click to play** — a video plays only when you actually click on it.
- 🎚️ **Per-site toggle** — turn blocking on/off for Facebook and Instagram
  independently.
- 💾 **Persistent** — settings are stored in `chrome.storage.local`.
- 🧩 **MV3** — no background page; an event-driven service worker only seeds
  defaults.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder.
4. Open Facebook or Instagram. Autoplay is blocked by default; click a video to
   play it.

Use the toolbar popup to toggle each site. Changes apply to open tabs instantly
(no reload needed).

> Requires Chrome/Edge 102+ (for content-script `"world": "MAIN"`).

## How it works

```
manifest.json        MV3 manifest
src/
  inject.js          MAIN-world interceptor (overrides play())
  content.js         ISOLATED-world settings relay + MutationObserver
  background.js      service worker (seeds defaults)
  popup.html/js      per-site toggles
icons/               extension icons (16/48/128)
docs/ARCHITECTURE.md deep-dive for contributors / AI tools
```

| File | World | Job |
|------|-------|-----|
| [`src/inject.js`](src/inject.js) | **MAIN** (page) | Overrides `HTMLMediaElement.prototype.play()` and captures the `play` event to stop autoplay. Decides what's allowed. |
| [`src/content.js`](src/content.js) | **ISOLATED** | Reads the per-site setting, relays it to `inject.js`, and runs the subtree `MutationObserver`. |
| [`src/background.js`](src/background.js) | service worker | Seeds default settings on install. |
| [`src/popup.html`](src/popup.html) / [`src/popup.js`](src/popup.js) | — | Per-site on/off toggles, persisted to `chrome.storage.local`. |

### Why a page-world script?

Content scripts run in an **isolated world** and cannot replace the `play()`
method that Facebook/Instagram's own code calls. `inject.js` is declared with
`"world": "MAIN"` so it runs in the page's JS context at `document_start` and can
override the prototype before the site uses it — no `<script>` injection, no
`web_accessible_resources`, no race.

### What counts as "the user wanting to play"

This is the subtle part, and where the first attempts failed:

- ❌ **`navigator.userActivation` does NOT work.** It's a *global* transient flag,
  not tied to an element. Any recent click — e.g. **closing an Instagram
  Story** — opened a window in which feed videos autoplayed. (It looked fine
  with DevTools open only because clicks in the console don't grant the page
  activation.)
- ✅ **Coordinate hit-testing does.** On click we compare the pointer position
  against each `<video>`'s bounding box, so we approve *only* the one video
  under the cursor — even though Instagram covers videos with transparent
  overlay `<div>`s, so the click target is rarely the `<video>` itself.
- ✅ **Story viewer exception.** Inside `/stories/...` autoplay is allowed (that's
  the desired behavior). The check is live, so when the Story closes and the URL
  returns to `/`, the feed blocks again.

### Surviving infinite scroll / virtual DOM

Instagram virtualizes its feed: it keeps a small **pool** of `<video>` nodes and
swaps their `src` as you scroll. Approval is therefore **per playback session**,
not permanent — when a pooled node loads a new source (`loadstart`/`emptied`) its
approval is revoked, so a video approved while watching a Story can't keep
autoplaying every later clip reused into that same node.

The `MutationObserver` (in `content.js`) watches `document.documentElement` with
`subtree: true` and strips declarative `autoplay`/`preload` from every media node
the moment it enters the DOM — defense in depth alongside the `play()` override.

## Debugging

Set `DEBUG = true` at the top of [`src/inject.js`](src/inject.js) and reload the
extension. Every allow/block decision logs to the page console with the
element's tracked `id`, `src`, and the reason — useful if Facebook/Instagram
change their markup and autoplay starts slipping through.

## Architecture notes for contributors / AI tools

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for a deep dive into the message flow,
the allow/block decision tree, and known gotchas — written so an AI coding
assistant can safely extend the extension.

## License

[MIT](LICENSE)
