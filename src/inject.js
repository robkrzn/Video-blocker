/*
 * inject.js — runs in the PAGE (MAIN) world at document_start.
 *
 * This is the core interceptor. Because it lives in the same JS world as
 * Facebook/Instagram's own code, it can override the prototype method that
 * THEIR scripts call. A content script in the isolated world cannot do this.
 *
 * Strategy:
 *   1. Override HTMLMediaElement.prototype.play() to silently reject
 *      programmatic autoplay (mimicking the browser's own autoplay policy,
 *      which FB/IG already handle gracefully).
 *   2. Capture the non-bubbling "play" event to catch playback started via the
 *      `autoplay` attribute or internal engine paths that skip play().
 *   3. Tell a real user click apart from autoplay using navigator.userActivation
 *      (transient activation) plus a WeakSet of elements the user touched.
 *
 * No overlays, placeholders, or DOM of our own — blocking is invisible.
 */
(function () {
  'use strict';

  // Flip to true to log every allow/block decision to the page console — handy
  // when a site changes its markup and autoplay starts slipping through.
  var DEBUG = false;

  // Default to blocking on these (manifest-matched) hosts until content.js
  // relays the real per-site setting. Blocking-by-default is the safe choice.
  let enabled = true;

  // Elements the user has explicitly chosen to play. WeakSet so detached
  // (recycled by React's virtual DOM) nodes are garbage-collected.
  //
  // IMPORTANT: this approval is per *playback session*, not permanent.
  // Instagram virtualizes its feed: it keeps a small pool of <video> nodes and
  // swaps their `src` as you scroll. If approval stuck to the element forever,
  // a node approved while watching a Story would keep autoplaying every later
  // feed video reused into that same node — which is exactly the bug where
  // everything autoplays after you close a Story. So we revoke approval the
  // moment the element loads a new source (see "recycling" listeners below).
  const allowed = new WeakSet();

  // --- Debug logging -----------------------------------------------------
  var seq = 0;
  function idOf(el) {
    // Tag each media element with a stable id so we can track recycling:
    // the same id reappearing with a different src == a reused pool node.
    if (!el.__avbId) el.__avbId = ++seq;
    return el.__avbId;
  }
  function srcOf(el) {
    var s = el.currentSrc || el.src || '';
    if (!s && el.querySelector) {
      var srcEl = el.querySelector('source');
      if (srcEl) s = srcEl.src || '';
    }
    return s ? s.slice(0, 60) : '(no src)';
  }
  function log(tag, el, extra) {
    if (!DEBUG) return;
    try {
      console.log(
        '%c[AVB]%c ' + tag,
        'color:#fff;background:#2d7ff9;padding:1px 4px;border-radius:3px',
        'color:#2d7ff9;font-weight:bold',
        {
          id: el ? idOf(el) : '-',
          src: el ? srcOf(el) : '-',
          enabled: enabled,
          storyView: inStoryView(),
          approved: el ? allowed.has(el) : '-',
          extra: extra || ''
        }
      );
    } catch (_) {}
  }

  // --- Settings channel from the isolated-world content script -------------
  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data) return;
    if (e.data.__avb_type === 'AVB_SETTINGS') {
      enabled = !!e.data.enabled;
      if (DEBUG) console.log('[AVB] settings received — enabled =', enabled);
    }
  }, false);

  // Ask content.js for the current setting in case our load order beat its
  // proactive broadcast.
  window.postMessage({ __avb_type: 'AVB_REQUEST' }, '*');
  if (DEBUG) console.log('[AVB] inject.js loaded in', location.href);

  // --- Allow decision ----------------------------------------------------
  // We deliberately do NOT use navigator.userActivation here. It is a GLOBAL
  // transient flag, not tied to a specific element, so any recent click
  // (e.g. closing a Story) opened a window in which feed videos autoplayed.
  // That was the "breaks after closing a Story" bug — and why it looked fine
  // with DevTools open (clicks in the console don't grant the page activation).
  //
  // Instead a video plays only if:
  //   - the user clicked directly on it (see markFromEvent -> `allowed`), or
  //   - we're inside the Story viewer, where autoplay is the desired behavior.
  function inStoryView() {
    // IG opens stories at /stories/<user>/<id>/ — checked live, so when you
    // close the story and the URL returns to "/", the feed blocks again.
    return location.pathname.indexOf('/stories/') === 0;
  }

  function shouldAllow(el) {
    if (!enabled) return true;
    if (allowed.has(el)) return true;
    if (inStoryView()) return true;
    return false;
  }

  // --- 1. Override play() -------------------------------------------------
  var nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (shouldAllow(this)) {
      var reason = !enabled ? 'disabled'
                 : allowed.has(this) ? 'approved'
                 : 'storyView';
      log('play() ALLOW (' + reason + ')', this);
      return nativePlay.apply(this, arguments);
    }
    log('play() BLOCK', this);
    // Reject like the browser's native autoplay block so site code that
    // expects a NotAllowedError handles it cleanly (no retry storms).
    return Promise.reject(
      new DOMException('Autoplay blocked by Autoplay Video Blocker', 'NotAllowedError')
    );
  };

  // --- 2. Catch attribute-/engine-driven playback ------------------------
  // "play" does not bubble, so we listen in the capture phase on document.
  document.addEventListener('play', function (e) {
    var el = e.target;
    if (!(el instanceof HTMLMediaElement)) return;
    if (shouldAllow(el)) {
      var reason = !enabled ? 'disabled'
                 : allowed.has(el) ? 'approved'
                 : 'storyView';
      log('play EVENT ALLOW (' + reason + ')', el);
      return;
    }
    log('play EVENT BLOCK -> pause()', el);
    el.pause();
  }, true);

  // --- 3. Approve the video the user actually clicked --------------------
  // IG covers videos with transparent overlay <div>s, so the click target is
  // usually NOT the <video>. We approve by hit-testing the click coordinates
  // against each video's box — robust to overlays, and only approves the one
  // video under the pointer (no global leak to other feed videos).
  function approve(el, how) {
    allowed.add(el);
    log('user click -> APPROVE (' + how + ')', el);
  }

  function markFromEvent(e) {
    // 1) Direct hit: the video (or an ancestor of it) is in the event path.
    var path = (e.composedPath && e.composedPath()) || [e.target];
    for (var i = 0; i < path.length; i++) {
      if (path[i] instanceof HTMLMediaElement) {
        approve(path[i], e.type + ':path');
        return;
      }
    }
    // 2) Coordinate hit-test: did the click land within a video's box?
    var x = e.clientX, y = e.clientY;
    if (x == null || y == null) return;
    var vids = document.getElementsByTagName('video');
    for (var j = 0; j < vids.length; j++) {
      var r = vids[j].getBoundingClientRect();
      if (r.width > 0 && r.height > 0 &&
          x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        approve(vids[j], e.type + ':rect');
        return;
      }
    }
  }
  document.addEventListener('pointerdown', markFromEvent, true);
  document.addEventListener('click', markFromEvent, true);

  // --- 4. Revoke approval when an element is recycled ---------------------
  // When Instagram reuses a pooled <video> for a different clip it swaps the
  // source, which fires `loadstart` (new resource) and/or `emptied` (reset).
  // Dropping the element from `allowed` here forces the next, recycled video to
  // earn a fresh user gesture instead of inheriting the previous one's
  // approval. This is what stops the "everything autoplays after a Story"
  // cascade. These do NOT fire during normal continuous playback (adaptive
  // bitrate uses SourceBuffer appends, not new loads), so a video the user is
  // actively watching keeps playing.
  function revoke(e) {
    var el = e.target;
    if (el instanceof HTMLMediaElement && allowed.has(el)) {
      allowed.delete(el);
      log('recycle (' + e.type + ') -> REVOKE approval', el);
    }
  }
  document.addEventListener('loadstart', revoke, true);
  document.addEventListener('emptied', revoke, true);
})();
