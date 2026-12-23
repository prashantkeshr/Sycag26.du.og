import { settings } from '../app.js';

// System notifications. They go through the service worker when there is one, because that is the only way Android shows
// them and the only way they can carry buttons (Answer, Decline). Without a service worker (local development) it falls back to a plain notification.
// There is no push server, so they appear while the app is running in the background, not after it has been closed.

export const canNotify = () => 'Notification' in window && Notification.permission === 'granted' && settings.get('notify');

export async function notify(title, { body = '', tag = 'dhurta', actions = [], data = {}, sticky = false, silent = false, vibrate } = {}) {
  if (!canNotify()) return;
  const opts = { body, tag, icon: 'assets/logo.png', badge: 'assets/logo.png', data, renotify: true, requireInteraction: sticky, silent, actions, ...(vibrate ? { vibrate } : {}) };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg?.active) { await reg.showNotification(title, opts); return; }
  } catch { /* fall through */ }
  try {
    delete opts.actions;                                   // plain notifications cannot have buttons
    const n = new Notification(title, opts);
    n.onclick = () => { window.focus(); if (data.hash) location.hash = data.hash; n.close(); };
  } catch { /* notifications unavailable */ }
}

export async function closeNotification(tag) {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    (await reg?.getNotifications({ tag }))?.forEach(n => n.close());
  } catch { /* nothing to close */ }
}

// Called from a tap, so the browser is willing to ask. Turns notifications on when allowed.
export async function askForNotifications() {
  if (!('Notification' in window) || Notification.permission !== 'default') return;
  try { if ((await Notification.requestPermission()) === 'granted') settings.set('notify', true); } catch { /* ignore */ }
}
