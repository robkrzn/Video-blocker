# CLAUDE.md

Guidance for AI coding assistants (Claude Code and similar) working in this repo.
**Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing blocking
behavior** — it documents approaches that were already tried and fail.

## What this is

A Manifest V3 Chrome extension that silently blocks autoplay videos on Facebook
and Instagram. Videos play only when the user clicks them. No build step, no
dependencies — plain JS/HTML/JSON loaded as an unpacked extension.

## Project layout

- `manifest.json` — MV3; two content scripts (`src/inject.js` MAIN world,
  `src/content.js` ISOLATED world), both `document_start`, `all_frames`.
- `src/inject.js` — PAGE world. Overrides `HTMLMediaElement.prototype.play()` and
  the `play` event; owns the allow/block decision. No `chrome.*` access.
- `src/content.js` — ISOLATED world. Reads `chrome.storage.local`, relays settings
  to `inject.js` via `postMessage`, runs the `MutationObserver`.
- `src/background.js` — service worker; seeds defaults on install.
- `src/popup.html` / `src/popup.js` — per-site toggles.
- `icons/` — extension icons. `docs/ARCHITECTURE.md` — deep dive.

## Critical guardrails — do NOT violate

1. **Never use `navigator.userActivation` for the allow decision.** It's global,
   not per-element; it caused the "whole feed autoplays after closing a Story"
   bug. Use coordinate hit-testing of clicks against `<video>` rects instead.
   (Full explanation: ARCHITECTURE.md §4a.)
2. **Keep approval per playback session.** Anything that approves a video
   (`allowed.add`) must be revoked on `loadstart`/`emptied`, because Instagram
   recycles a small pool of `<video>` nodes. (§4b.)
3. **Stay silent.** Never inject overlays, placeholders, or any visible DOM.
4. **`inject.js` is page-world** — no `chrome.*` APIs there. Cross-world comms go
   through `window.postMessage` with the `__avb_type` envelope.
5. **Keep both content scripts at `run_at: document_start`** so the `play()`
   override is installed before the site's scripts run.
6. Block by **rejecting with a `NotAllowedError` `DOMException`** (mimics Chrome's
   native autoplay policy). Don't change this without reading §7.

## How to verify a change

No tests/build. Load unpacked at `chrome://extensions`, then run the manual
workflow in ARCHITECTURE.md §9 — importantly **with DevTools closed**, since the
worst regression only reproduces when the page has real focus. For tracing, set
`DEBUG = true` at the top of `src/inject.js`.

## Common tasks

- Add a site / allow Reels / change block behavior → see ARCHITECTURE.md §7.
- Settings schema → ARCHITECTURE.md §6.
