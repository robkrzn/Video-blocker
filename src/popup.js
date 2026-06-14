/*
 * popup.js — wires the two per-site toggles to chrome.storage.local.
 * content.js listens to storage.onChanged, so flipping a switch updates any
 * open Facebook/Instagram tab live without a reload.
 */
(function () {
  'use strict';

  var DEFAULTS = { facebook: true, instagram: true };
  var SITES = ['facebook', 'instagram'];

  chrome.storage.local.get(DEFAULTS, function (cfg) {
    SITES.forEach(function (site) {
      document.getElementById(site).checked = !!cfg[site];
    });
  });

  SITES.forEach(function (site) {
    document.getElementById(site).addEventListener('change', function (e) {
      var update = {};
      update[site] = e.target.checked;
      chrome.storage.local.set(update);
    });
  });
})();
