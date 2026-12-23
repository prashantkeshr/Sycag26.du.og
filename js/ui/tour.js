import { h, icon, dialog } from './dom.js';
import { ls } from '../core/util.js';

// Three short cards shown once, the first time the app is opened.
const STEPS = [
  ['smartphone', 'Connect two devices', 'Tap the glowing circle on the dashboard to get a code or QR. Open Dhurta Sync on the other device and enter it. No account, no sign-in.'],
  ['send', 'Send anything, directly', 'Files, folders, text and messages go from one device straight to the other. Nothing is uploaded to a server, so there is no size limit and no copy left behind.'],
  ['shield-check', 'Devices remember each other', 'After the first connection, your devices find each other again. Trust a device to receive its files without a prompt each time.'],
];

export function maybeTour(hasDevices) {
  if (ls.get('toured') || hasDevices) return;
  ls.set('toured', 1);
  let i = 0, d = null;
  const body = h('div.tour');
  const paint = () => {
    const [ico, title, text] = STEPS[i];
    body.replaceChildren(
      h('div.tour-ico', { html: icon(ico, 'l') }),
      h('h3', null, title),
      h('p.muted', null, text),
      h('div.tour-dots', { 'aria-hidden': 'true' }, ...STEPS.map((_, k) => h('i' + (k === i ? '.on' : '')))),
      h('div.actions', null,
        h('button.btn.ghost', { onclick: () => d.close() }, 'Skip'),
        h('button.btn.primary', { onclick: () => { if (i < STEPS.length - 1) { i++; paint(); } else d.close(); } }, i < STEPS.length - 1 ? 'Next' : 'Get started')));
  };
  paint();
  d = dialog({ title: 'Welcome to Dhurta Sync', body });
}
