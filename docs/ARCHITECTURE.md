# ARCHITECTURE.md

Deep-dive documentation for contributors and AI coding assistants. Read this
before changing how blocking works — several "obvious" approaches have already
been tried and fail in specific ways documented below.

## 1. Purpose & hard requirements

A Manifest V3 Chrome extension that **silently blocks autoplay videos** on
Facebook and Instagram. Non-negotiable constraints:

- **No UI over videos.** No overlays, placeholders, blur, or injected DOM.
  Blocking must be invisible — a blocked video is simply paused.
- **Click-to-play.** A video plays only when the user explicitly clicks it.
- **Works with infinite scroll & React virtual DOM.** Videos are mounted and
  recycled long after page load.
- **Per-site toggle**, persisted in `chrome.storage.local`.
- **MV3-compliant.** No persistent background page; service worker only.

## 2. File map & responsibilities

```
manifest.json      MV3 manifest. Declares TWO content scripts on FB/IG:
                     - src/inject.js  → "world": "MAIN"     (page JS context)
                     - src/content.js → "world": "ISOLATED" (extension context)
                   Both run_at document_start, all_frames: true.

src/inject.js      PAGE world. The actual interceptor + allow/block decision.
                   Cannot access chrome.* APIs. Talks to content.js via
                   window.postMessage.

src/content.js     ISOLATED world. Reads chrome.storage, relays the per-site
                   enabled flag to inject.js, runs the MutationObserver, strips
                   declarative autoplay/preload.

src/background.js  Service worker. Only seeds default settings on install.

src/popup.html/js  Two toggles bound to chrome.storage.local.

icons/             16/48/128 px PNG icons (generated, no build step).
docs/              This file.
```

## 3. Why two worlds?

Content scripts run in an **isolated world**: they share the DOM but NOT the
JS objects/prototypes of the page. Facebook/Instagram call
`HTMLMediaElement.prototype.play()` from the **page** world, so an isolated-world
override would never be seen by their code.

`inject.js` is declared with `"world": "MAIN"` (Chrome 102+), so it runs in the
page's own JS context at `document_start` and can replace `play()` before the
site uses it. This replaces the older "inject a `<script src=...>` tag" trick —
no `web_accessible_resources`, no load-order race.

Trade-off: the MAIN-world script can't read `chrome.storage`. So:

```
content.js (ISOLATED, can read storage)
   --- window.postMessage({__avb_type:'AVB_SETTINGS', enabled}) --->
inject.js (MAIN, applies the decision)

inject.js on load posts {__avb_type:'AVB_REQUEST'} in case it loaded first;
content.js replies with the current settings.
```

`enabled` defaults to `true` in `inject.js` so blocking is active during the
brief window before settings arrive (fail safe = block).

## 4. The allow/block decision (the crux)

Located in `inject.js` → `shouldAllow(el)`:

```js
function shouldAllow(el) {
  if (!enabled) return true;        // blocking off for this site
  if (allowed.has(el)) return true; // user clicked this exact video
  if (inStoryView()) return true;   // /stories/... → autoplay desired
  return false;                     // block everything else
}
```

Three enforcement points all funnel through `shouldAllow`:

1. **`HTMLMediaElement.prototype.play()` override** — if blocked, returns a
   rejected `Promise` with a `NotAllowedError` `DOMException`. This *mimics
   Chrome's native autoplay policy*, which FB/IG already handle gracefully (no
   retry storms, no broken UI).
2. **Capture-phase `play` event listener** — catches playback started via the
   `autoplay` attribute or internal engine paths that bypass `play()`. `play`
   doesn't bubble, hence capture phase on `document`. If blocked → `el.pause()`.
3. **`content.js` MutationObserver** — strips `autoplay`/`preload` attributes
   from new media nodes (defense in depth; reduces a flash before #1/#2 act).

### 4a. How "user wants to play" is detected — AND WHAT FAILS

> ⚠️ **Do NOT reintroduce `navigator.userActivation`.** It was tried and is the
> root cause of the worst bug.

- ❌ **`navigator.userActivation.isActive`** is a **global** transient flag, not
  bound to an element. Closing an Instagram Story (a click) opened a ~5s window
  in which *feed* videos autoplayed. Symptom: "after I close a Story the whole
  home feed starts autoplaying until I refresh." It deceptively appeared to work
  with DevTools open, because clicks inside the console don't grant the page
  user activation.

- ❌ **`composedPath()` containing the `<video>`** alone is insufficient:
  Instagram covers videos with transparent overlay `<div>`s, so the click target
  (and its ancestor path) usually does **not** include the `<video>`.

- ✅ **Coordinate hit-testing** (`markFromEvent` in `inject.js`): on
  `pointerdown`/`click`, compare `clientX/Y` against each `<video>`'s
  `getBoundingClientRect()`. Approve only the video under the pointer. This is
  overlay-proof and leak-proof (approves exactly one element). `composedPath` is
  still checked first as a fast path for direct hits.

- ✅ **Story viewer exception** (`inStoryView`): `location.pathname` starts with
  `/stories/`. Checked **live** at decision time, so closing the Story (URL → `/`)
  immediately re-blocks the feed. No stored state, so no leak.

### 4b. Approval lifecycle & the recycled-pool bug

Instagram virtualizes the feed: a **small pool** of `<video>` nodes is reused,
with `src` swapped as you scroll. Approval must be **per playback session**:

- `allowed` is a `WeakSet` of elements (GC-friendly for detached nodes).
- When a pooled node loads a new source it fires `loadstart` and/or `emptied`.
  Capture-phase listeners (`revoke`) **delete the element from `allowed`**, so a
  recycled node must earn a fresh click before it can play again.
- These events do **not** fire during normal continuous playback (adaptive
  bitrate uses `SourceBuffer` appends, not new resource loads), so a video the
  user is actively watching is not interrupted.

Without revocation: a node approved while watching a Story keeps autoplaying
every later clip reused into it → cascading autoplay across the whole feed.

## 5. Data flow summary

```
[install] background.js → chrome.storage.local defaults {facebook:true, instagram:true}

[popup]   user toggles → chrome.storage.local.set
                ↓ storage.onChanged
[content.js] reads storage → postMessage AVB_SETTINGS(enabled) → [inject.js] updates `enabled`

[page load] inject.js overrides play() (default enabled=true) at document_start
            content.js MutationObserver strips autoplay on every new media node

[playback attempt] site calls play() OR autoplay fires `play` event
            → inject.js shouldAllow()? → allow (native play) / block (reject + pause)

[user click] inject.js markFromEvent → rect hit-test → allowed.add(video)
[scroll/recycle] loadstart/emptied → allowed.delete(video)
```

## 6. Settings schema (`chrome.storage.local`)

```jsonc
{
  "facebook":  true,  // block autoplay on facebook.com
  "instagram": true   // block autoplay on instagram.com
}
```

`content.js` maps the current hostname to one of these keys (`SITE`) and sends
only that boolean to the page as `enabled`.

## 7. How to extend safely

**Add a new site (e.g. X/Twitter, TikTok web):**
1. Add the host to `host_permissions` and both `content_scripts[].matches` in
   `manifest.json`.
2. Add a key to `DEFAULTS` in `content.js` and `popup.js`, and a row in
   `popup.html`.
3. Extend the `SITE` hostname mapping in `content.js`.
4. If the new site has its own "deliberate full-screen viewer" akin to Stories,
   add an analogous URL/DOM exception to `inStoryView` (consider renaming it).

**Allow autoplay on Reels (`/reels/`):** widen `inStoryView` (rename to
`isAutoplayContext`) to also match `/reels/`. Keep the check live/URL-based so it
can't leak back to the home feed.

**Change blocked-play behavior:** keep rejecting with `NotAllowedError`. Other
return values were considered: `Promise.resolve()` makes the site think playback
started (black/stuck players); throwing synchronously breaks callers that
`await` it. The native-mimicking rejection is the safe choice.

### Guardrails (please keep)

- Do **not** use `navigator.userActivation` for the play/allow decision (§4a).
- Keep approval per-session: anything that approves an element must be balanced
  by `loadstart`/`emptied` revocation (§4b).
- Keep it silent: never inject visible DOM or overlays.
- Keep `inject.js` free of `chrome.*` APIs (it's in the page world).
- Prefer capture-phase listeners for media events (`play` doesn't bubble).
- `inject.js` and `content.js` must both stay `run_at: document_start` so the
  override is in place before the site's scripts run.

## 8. Known limitations

- **Facebook MSE/blob players** vary by surface; `all_frames: true` covers
  iframe-embedded players, but new FB markup may need a revisit. Turn on `DEBUG`
  in `inject.js` to trace.
- **Reels** are blocked by default (click to play) — by design; see §7 to change.
- The Story exception trusts the URL shape `/stories/...`; if Instagram changes
  its routing, update `inStoryView`.
- No automated tests — verification is manual (see the workflow in §9). There is
  no build step; files load as-is.

## 9. Manual verification workflow (the regression that drove the design)

Test with the DevTools console **closed** (the `userActivation` bug only
reproduces when the page actually has focus):

1. Reload the extension in `chrome://extensions`, refresh Instagram.
2. Home feed → videos must NOT autoplay.
3. Open a Story → its video plays (desired).
4. Close the Story → back on the home feed → videos must STAY blocked.
5. Scroll the feed → still blocked.
6. Click a feed video → it plays.
7. Toggle Instagram off in the popup → autoplay returns immediately (no reload).
