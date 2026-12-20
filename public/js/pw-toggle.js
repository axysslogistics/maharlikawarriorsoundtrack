// Show/hide password buttons (the eye icon) for the sign-in page and the Users tab.
// Markup: <span class="pw"><input id="X" type="password" ...><button type="button" data-pw-toggle aria-controls="X"></button></span>
// It only switches the box between hidden dots and plain text. Nothing is saved, logged or put in
// the page address, and every box starts hidden when the page loads.
(function () {
  'use strict';
  var EYE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7c1.9 0 3.6-.6 5-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/></svg>';

  function setShown(btn, show) {
    var input = document.getElementById(btn.getAttribute('aria-controls'));
    if (!input) return;
    // Keep the browser from spell-checking, autocorrecting or capitalising it while it is visible.
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('autocorrect', 'off');
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    btn.title = show ? 'Hide password' : 'Show password';
    btn.innerHTML = show ? EYE_OFF : EYE;
  }

  // Sets up every eye button inside root (hidden to start). Call again after adding new boxes.
  function init(root) {
    var list = (root || document).querySelectorAll('[data-pw-toggle]');
    for (var i = 0; i < list.length; i++) {
      list[i].type = 'button';
      setShown(list[i], false);
    }
  }

  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-pw-toggle]') : null;
    if (!btn) return;
    e.preventDefault();
    setShown(btn, btn.getAttribute('aria-pressed') !== 'true');
    var input = document.getElementById(btn.getAttribute('aria-controls'));
    if (input && input.focus) { try { input.focus({ preventScroll: true }); } catch (err) { input.focus(); } }
  });
  // Before a form is sent, hide the password again so it is never handled as an ordinary text box.
  document.addEventListener('submit', function (e) {
    var shown = e.target.querySelectorAll ? e.target.querySelectorAll('[data-pw-toggle][aria-pressed="true"]') : [];
    for (var i = 0; i < shown.length; i++) setShown(shown[i], false);
  }, true);

  window.pwToggle = { init: init, setShown: setShown };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { init(); });
  else init();
})();
