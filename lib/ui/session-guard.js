// Keeps this tab in step with the 15-minute inactivity sign-out. The server enforces the limit;
// this only reports activity and brings the tab back to the sign-in page by itself.
// Copied into the owner and viewer pages by scripts/build-ui.mjs.
//   - Activity = clicking, typing or scrolling in this tab (loading the page counts too),
//     or owner file work still running, such as sending a song or making a sample (isBusy()).
//   - About every 15 seconds the tab tells the server whether there was activity, and asks whether
//     the login is still signed in. Activity in any tab or device keeps every tab signed in.
//   - When the server says the login has ended (15 minutes idle, Log out anywhere, account turned
//     off), the tab goes to the sign-in page. Other tabs in this browser are told at once.
function startSessionGuard(isBusy) {
  const POLL_MS = 15000;
  let lastInput = Date.now();
  let reported = 0;
  let timer = null;
  let stopped = false;
  const ch = typeof BroadcastChannel === 'function' ? new BroadcastChannel('mws-session') : null;
  function leave(reason) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    try { if (ch) ch.postMessage({ out: reason || 'ended' }); } catch (e) { /* ignore */ }
    location.replace('/admin' + (reason === 'idle' ? '?signedout=idle' : ''));
  }
  if (ch) ch.onmessage = (e) => { if (e.data && e.data.out) leave(e.data.out); };
  const onInput = () => { lastInput = Date.now(); };
  ['pointerdown', 'keydown', 'wheel', 'scroll', 'touchstart', 'input'].forEach((t) => window.addEventListener(t, onInput, { passive: true, capture: true }));
  async function check() {
    if (stopped) return;
    clearTimeout(timer);
    const busy = Boolean(isBusy && isBusy());
    const sentInput = lastInput;
    const activity = busy || sentInput > reported;
    const idleSec = busy ? 0 : Math.round((Date.now() - sentInput) / 1000);
    let next = POLL_MS;
    try {
      const r = await fetch('/api/auth/session', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activity, idleSec }),
      });
      if (r.status === 401) { const d = await r.json().catch(() => ({})); leave(d.reason); return; }
      if (r.ok) {
        const d = await r.json();
        if (activity) reported = sentInput;
        next = Math.min(POLL_MS, (Number(d.idleLeftSec) + 1) * 1000);
      }
    } catch (e) { /* offline for a moment: try again shortly */ }
    if (!stopped) timer = setTimeout(check, Math.max(1000, next));
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  check();
  return { leave };
}
