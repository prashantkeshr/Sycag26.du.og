import { hub, settings, pwa, bus } from '../app.js';
import { trust } from '../core/trust.js';
import { h, icon, toast } from './dom.js';
import { mark } from './marks.js';
import { sounds } from './sound.js';
import { openChatAppearance } from './chat-theme.js';

const THEMES = [['midnight', 'Midnight', '#070b18', '#121a33'], ['oled', 'Black', '#000000', '#0d0d10'], ['graphite', 'Graphite', '#16181c', '#23262c'], ['daylight', 'Daylight', '#f4f6fa', '#ffffff'], ['system', 'System', null, null]];
const ACCENTS = [['cyan', '#22d3ee'], ['coral', '#ff6a45'], ['violet', '#a78bfa'], ['lime', '#a3e635'], ['amber', '#fbbf24'], ['rose', '#fb7185']];

function row(title, desc, control) {
  return h('div.setting', null, h('div.grow-t', null, h('b', null, title), desc && h('small', null, desc)), control);
}
function toggle(key, after) {
  const input = h('input', { type: 'checkbox', checked: !!settings.v[key], 'aria-label': key });
  input.addEventListener('change', () => { settings.set(key, input.checked); after?.(input); });
  return h('label.switch', null, input, h('i'));
}
function segment(key, options) {
  const seg = h('div.seg', { role: 'group' });
  const paint = () => [...seg.children].forEach((b, i) => b.setAttribute('aria-pressed', String(settings.v[key] === options[i][0])));
  options.forEach(([v, label]) => seg.append(h('button', { onclick: () => { settings.set(key, v); paint(); } }, label)));
  paint();
  return seg;
}
const section = (title, ...rows) => h('section.card.settings-card', null, h('h2', null, title), ...rows);

export function mount(root) {
  root.innerHTML = '';
  const page = h('div.page.narrow');
  root.append(page);

  const name = h('input.field', { value: hub.me.name, maxlength: '32', 'aria-label': 'Device name' });
  name.addEventListener('change', () => { hub.setName(name.value); name.value = hub.me.name; toast('Device name updated', { ico: 'check' }); });

  const themes = h('div.theme-grid', { role: 'group', 'aria-label': 'Theme' });
  const paintThemes = () => [...themes.children].forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === settings.v.theme)));
  for (const [v, label, bg, fg] of THEMES) {
    themes.append(h('button.theme-tile', { dataset: { v }, onclick: () => { settings.set('theme', v); paintThemes(); } },
      h('span.theme-prev', { style: bg ? `background:${bg}` : 'background:linear-gradient(135deg,#070b18 50%,#f4f6fa 50%)' }, bg && h('i', { style: `background:${fg}` })),
      h('span', null, label)));
  }
  paintThemes();

  const accents = h('div.accent-row', { role: 'group', 'aria-label': 'Accent colour' });
  const paintAcc = () => [...accents.children].forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === settings.v.accent)));
  for (const [v, c] of ACCENTS) accents.append(h('button.swatch', { dataset: { v }, 'aria-label': v, style: `--c:${c}`, onclick: () => { settings.set('accent', v); paintAcc(); } }));
  paintAcc();

  const turn = h('textarea.field', { placeholder: 'turn:turn.example.com:3478\nusername\ncredential', rows: '3', spellcheck: 'false', 'aria-label': 'TURN server' });
  turn.value = settings.v.turn || '';
  const saveTurn = () => {
    const lines = turn.value.split('\n').map(s => s.trim()).filter(Boolean);
    settings.set('turn', turn.value);
    if (!lines.length) { hub.setIceServers(null); toast('Using the built-in STUN servers', { ico: 'info' }); return; }
    const [urls, username, credential] = lines;
    if (!/^(turns?|stuns?):/i.test(urls)) { toast('The first line must start with turn: or turns:', { ico: 'circle-alert' }); return; }
    hub.setIceServers([username ? { urls, username, credential: credential || '' } : { urls }]);
    toast('Relay server saved. It applies to new connections.', { ico: 'check' });
  };

  const notify = toggle('notify', async input => {
    if (input.checked && 'Notification' in window && Notification.permission !== 'granted') {
      const r = await Notification.requestPermission();
      if (r !== 'granted') { input.checked = false; settings.set('notify', false); toast('Notifications are blocked in this browser', { ico: 'circle-alert' }); }
    }
  });

  function trustedList() {
    const box = h('div.trusted-list');
    const paint = () => {
      box.innerHTML = '';
      const all = trust.list();
      if (!all.length) { box.append(h('div.muted.pad', null, 'No trusted devices yet. Open a connected device and choose “Codes match, trust it” after checking the same code shows on both screens.')); return; }
      for (const t of all) {
        const st = trust.check(t.id, hub.linkTo(t.id));
        box.append(h('div.setting', null,
          h('div.grow-t', null, h('b', null, t.name), h('small', null, (st === 'ok' ? 'Connected and verified' : st === 'changed' ? 'Identity changed. Check it' : 'Not connected') + ' · trusted ' + new Date(t.since).toLocaleDateString())),
          h('button.btn.sm.ghost', { onclick: () => { trust.remove(t.id); toast('Trust removed', { ico: 'shield' }); } }, 'Remove')));
      }
    };
    trust.on('change', paint); paint();
    return box;
  }

  const installBox = h('div.install');
  const paintInstall = () => {
    installBox.innerHTML = '';
    if (pwa.installed) { installBox.append(h('span.badge', { html: `${icon('circle-check', 's')}Installed` })); return; }
    if (pwa.deferred) { installBox.append(h('button.btn.primary.sm', { onclick: async () => { const e = pwa.deferred; pwa.deferred = null; e.prompt(); await e.userChoice.catch(() => {}); paintInstall(); }, html: `${icon('download', 's')}Install` })); return; }
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    installBox.append(h('small.muted', null, ios ? 'Tap Share, then Add to Home Screen.' : 'Open your browser menu and choose Install app.'));
  };
  paintInstall(); bus.on('pwa', paintInstall);

  page.append(
    h('header.page-head', null, h('div', null, h('h1', null, 'Settings'), h('p.muted', null, 'Everything is stored on this device.'))),
    section('This device',
      h('div.me-row', null, h('div', { html: mark(hub.me.id, hub.me.kind, 56) }), h('div.grow-t', null, h('label.lbl', { for: 'nm' }, 'Name shown to other devices'), Object.assign(name, { id: 'nm' }))),
    ),
    section('App',
      row('Install Dhurta Sync', 'Opens in its own window, works offline, and appears in your share menu on Android and desktop Chrome.', installBox),
    ),
    section('Appearance',
      row('Theme', null, themes),
      row('Accent', 'Used for buttons and your own transfers.', accents),
      row('Text size', null, segment('scale', [['small', 'Small'], ['default', 'Default'], ['large', 'Large']])),
      row('Motion', 'Turn off the animated stage and link effects.', segment('motion', [['auto', 'On'], ['off', 'Off']])),
      row('Chat appearance', 'Wallpaper, bubble colour and shape, text size and spacing for your conversations.', h('button.btn.sm', { onclick: () => openChatAppearance(), html: `${icon('palette', 's')}Customise` })),
    ),
    section('Receiving',
      row('Incoming files', 'Choose whether to confirm each transfer.', segment('autoAccept', [['ask', 'Ask me'], ['paired', 'Trusted devices'], ['always', 'Always']])),
      row('Save automatically', 'Download files as soon as they finish.', toggle('autoSave')),
      row('Bundle several files as a ZIP', 'When saving automatically, a transfer of two or more files becomes one ZIP.', toggle('zipMulti')),
    ),
    section('Trusted devices', trustedList()),
    section('Links',
      row('Show a preview when I send a link', 'Adds the page title and a small picture to links you send. Your device looks the link up once through the public service microlink.io, which sees the address, and sends the card along, so the other device never contacts the site. Off by default.', toggle('linkPreviews', i => toast(i.checked ? 'Link previews are on' : 'Link previews are off', { ico: 'link' }))),
    ),
    section('Clipboard',
      row('Sync clipboard between my devices', 'Text you copy on another device is sent here when you return to this tab, and the other way round. Both devices must turn this on. Clipboards often hold passwords, so leave it off on any device other people use.', toggle('clipSync', async input => {
        if (input.checked) {
          try { await navigator.clipboard.readText(); toast('Clipboard sync is on', { ico: 'clipboard-check' }); }
          catch { toast('Allow clipboard access in your browser, or sync cannot read what you copy.', { ico: 'clipboard', ms: 6000 }); }
        }
      })),
    ),
    section('Alerts',
      row('Pop out calls automatically', 'When you switch tabs or windows during a call, it floats above other apps so you can keep talking. Chrome and Edge on a computer.', toggle('autoPop')),
      row('Sounds', 'A ringtone for calls and soft tones for messages and incoming files.', toggle('sounds', i => { if (i.checked) sounds.message(); })),
      row('Hear them', 'Preview the tones.', h('div.actions', null,
        h('button.btn.sm', { onclick: () => { sounds.ring(true); setTimeout(() => sounds.stop(), 3300); }, html: `${icon('phone', 's')}Ringtone` }),
        h('button.btn.sm', { onclick: () => sounds.message(), html: `${icon('message-square', 's')}Message` }),
        h('button.btn.sm', { onclick: () => sounds.done(), html: `${icon('check', 's')}Done` }))),
      row('Notifications', 'Show a system notification when the tab is in the background.', notify),
    ),
    section('Connection',
      /Android/i.test(navigator.userAgent) ? row('Nearby devices (Android)', 'Chrome needs this permission to connect to other devices on your Wi-Fi.', h('button.btn.sm', { onclick: () => import('./netcheck.js').then(m => m.openNearbyGuide()), html: `${icon('smartphone', 's')}How to allow` })) : null,
      row('Connection check', 'Find out why a device will not connect, and what to change.', h('button.btn.sm', { onclick: () => import('./netcheck.js').then(m => m.openConnectionCheck()), html: `${icon('wifi', 's')}Run check` })),
      row('Always use a relay', 'Hides your IP address from the other device. Needs a relay server and is slower.', toggle('relayOnly')),
      h('div.setting.col', null, h('div.grow-t', null, h('b', null, 'Relay (TURN) server'), h('small', null, 'About one connection in ten cannot go direct. Add your own TURN server on three lines: address, username, password.')), turn,
        h('div.actions', null, h('button.btn.sm', { onclick: saveTurn }, 'Save relay'))),
    ),
    section('About',
      h('p.muted', null, 'Dhurta Sync sends files and messages straight between your devices. Pairing codes are encrypted before they reach the public signalling servers, and file contents never touch a server.'),
    ),
  );
  return { show() { name.value = hub.me.name; } };
}
