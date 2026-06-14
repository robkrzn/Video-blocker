/*
 * content.js — runs in the ISOLATED world at document_start.
 *
 * Responsibilities:
 *   - Read the per-site toggle from chrome.storage.local (page world can't).
 *   - Relay the enabled/disabled state to inject.js (MAIN world) via postMessage.
 *   - Run a subtree MutationObserver so dynamically injected videos (infinite
 *     scroll, React virtual-DOM re-mounts) are neutralized as they appear.
 *
 * The heavy lifting (intercepting play(), telling clicks from autoplay) is done
 * by inject.js. Here we strip the declarative `autoplay`/`preload` hints up
 * front so videos never even request a frame before the interceptor runs.
 */
(function () {
  'use strict';

  var host = location.hostname;
  var SITE = host.indexOf('instagram.com') !== -1 ? 'instagram'
           : host.indexOf('facebook.com') !== -1 ? 'facebook'
           : null;

  var DEFAULTS = { facebook: true, instagram: true };
  var enabled = true; // mirrors what we last told the page world

  function postSettings() {
    window.postMessage({ __avb_type: 'AVB_SETTINGS', enabled: enabled }, '*');
  }

  // inject.js may load first and ask for settings before our broadcast.
  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data) return;
    if (e.data.__avb_type === 'AVB_REQUEST') postSettings();
  }, false);

  // --- Defense in depth: strip declarative autoplay on each media node -----
  function neutralize(el) {
    if (!enabled) return;
    try {
      el.removeAttribute('autoplay');
      el.autoplay = false;
      // Avoid pre-buffering a video that won't play unless clicked.
      if (el.preload === 'auto' || el.preload === '') el.preload = 'none';
    } catch (_) {}
  }

  function sweep(root) {
    var nodes = (root || document).querySelectorAll('video, audio');
    for (var i = 0; i < nodes.length; i++) neutralize(nodes[i]);
  }

  // --- MutationObserver for dynamically loaded videos ---------------------
  // IG/FB mount <video> nodes long after initial load and re-mount them on
  // scroll; observing the whole subtree catches every late injection.
  var observer = new MutationObserver(function (mutations) {
    if (!enabled) return;
    for (var i = 0; i < mutations.length; i++) {
      var added = mutations[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        var node = added[j];
        if (node.nodeType !== 1) continue; // elements only
        if (node.matches && node.matches('video, audio')) neutralize(node);
        if (node.querySelectorAll) sweep(node);
      }
    }
  });

  function startObserving() {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
    sweep();
  }

  // documentElement exists at document_start; guard just in case.
  if (document.documentElement) {
    startObserving();
  } else {
    document.addEventListener('DOMContentLoaded', startObserving);
  }

  // --- Load settings & keep them in sync ---------------------------------
  function applyFromStorage() {
    chrome.storage.local.get(DEFAULTS, function (cfg) {
      enabled = SITE ? !!cfg[SITE] : false;
      postSettings();
      if (enabled) sweep();
    });
  }

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local') applyFromStorage();
  });

  applyFromStorage();
})();
