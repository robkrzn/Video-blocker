/*
 * background.js — MV3 service worker.
 *
 * The extension is event-driven; there is no persistent background page. The
 * only job here is to seed sensible defaults the first time it's installed so
 * blocking is on out of the box for both sites.
 */
chrome.runtime.onInstalled.addListener(function () {
  chrome.storage.local.get({ facebook: null, instagram: null }, function (cfg) {
    var seed = {};
    if (cfg.facebook === null) seed.facebook = true;
    if (cfg.instagram === null) seed.instagram = true;
    if (Object.keys(seed).length) chrome.storage.local.set(seed);
  });
});
