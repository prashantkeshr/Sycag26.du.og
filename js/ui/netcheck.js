import { hub } from '../app.js';
import { h, icon, dialog, toast, copyText } from './dom.js';

// "Connection check": says in plain words why two devices are, or are not, connecting.
// It looks at three things: the message servers devices find each other through, what this network allows,
// and where each unfinished connection is stuck.

export const isAndroid = /Android/i.test(navigator.userAgent);

// Chrome on Android must be allowed the "Nearby devices" permission before it will talk to other devices on the same Wi-Fi.
// A web page cannot grant it. It can only ask the browser what it knows and send the person to the right settings page.
async function nearbyState() {
  for (const name of ['local-network-access', 'local-network']) {
    try { return (await navigator.permissions.query({ name })).state; } catch { /* this Chrome does not know the name */ }
  }
  return null;
}

async function retryAll() {
  let n = 0;
  for (const x of await hub.diagnose()) if (x.state !== 'connected') { hub.retryNow(x.id); n++; }
  return n;
}

// The step-by-step screen for the Nearby devices permission. `other` is true when the phone needing it is the other device.
export async function openNearbyGuide({ other = false } = {}) {
  const state = isAndroid ? await nearbyState() : null;
  const who = other ? 'the Android phone' : 'this phone';
  // A web page can read Chrome's setting for this site, but it cannot read Android's own app permission.
  const status = state === 'granted' ? { level: 'ok', text: 'Chrome says this site may reach devices on your network. The Android app permission cannot be checked from here, so follow the steps if it still will not connect.' }
    : state === 'denied' ? { level: 'bad', text: 'Chrome has this site blocked from reaching devices on your network. Allow it with step 4 below.' }
    : null;
  const openSettings = () => {
    // Chrome may refuse to open a settings page from a web page. If nothing happens, the steps below still work.
    location.href = 'intent:#Intent;action=android.settings.APPLICATION_DETAILS_SETTINGS;data=package:com.android.chrome;end';
    setTimeout(() => { if (document.visibilityState === 'visible') toast('Could not open it from here. Follow the steps instead.', { ico: 'info', ms: 5000 }); }, 1600);
  };
  const body = h('div.nc',
    h('p', null, `Android only lets Chrome connect to other devices on your Wi-Fi when its Nearby devices permission is on. Without it, devices find each other online but never finish connecting, and stay on “Connecting”. It needs to be allowed on ${who}.`),
    status ? h('div.nc-line', { html: `<span class="nc-pill ${status.level}">${status.level === 'ok' ? 'OK' : 'Problem'}</span><span></span>` }) : null,
    h('ol.nc-steps', null,
      h('li', null, h('b', null, 'Open app settings. '), 'Settings → Apps → Chrome. You can also press and hold the Chrome icon and tap App info.'),
      h('li', null, h('b', null, 'Tap Permissions, then Nearby devices.')),
      h('li', null, h('b', null, 'Choose Allow. '), 'If Dhurta Sync is installed as an app and also lists Nearby devices, allow that one too.'),
      h('li', null, h('b', null, 'Check the site setting too. '), 'In Chrome, tap the icon at the left of the address bar, then Permissions, and allow Nearby devices or Local network if it is listed.'),
      h('li', null, h('b', null, 'Come back here and tap Try again.'))),
    h('div.actions', null,
      isAndroid && !other ? h('button.btn.primary', { onclick: openSettings, html: `${icon('settings', 's')}Open app settings` }) : null,
      h('button.btn', { onclick: async () => { const n = await retryAll(); g.close(); toast(n ? 'Trying again…' : 'Nothing was waiting to connect.', { ico: 'refresh-cw' }); }, html: `${icon('refresh-cw', 's')}I allowed it. Try again` }),
      h('button.btn.ghost', { onclick: () => { g.close(); openConnectionCheck(); } }, 'Run connection check')));
  if (status) body.querySelector('.nc-line > span:last-child').textContent = status.text;
  const g = dialog({ title: 'Allow Nearby devices', body, wide: true });
  return g;
}

// Asks the STUN/TURN servers what this network looks like, using a throwaway connection.
async function probeNetwork() {
  const pc = new RTCPeerConnection({ iceServers: hub.iceServers, iceCandidatePoolSize: 0 });
  pc.createDataChannel('probe');
  const kinds = { host: 0, hostMdns: 0, srflx: 0, relay: 0 }, errors = [];
  pc.onicecandidate = e => {
    const c = e.candidate; if (!c) return;
    if (c.type === 'host') kinds[(c.address || '').endsWith('.local') ? 'hostMdns' : 'host']++;
    else if (c.type in kinds) kinds[c.type]++;
  };
  pc.onicecandidateerror = e => { if (errors.length < 5) errors.push({ url: e.url, code: e.errorCode, text: e.errorText }); };
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise(res => {
      const t = setTimeout(res, 7000);
      pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } };
    });
  } finally { pc.close(); }
  const hasTurn = hub.iceServers.some(s => [].concat(s.urls).some(u => /^turns?:/i.test(u)));
  return { ...kinds, errors, hasTurn, nearby: isAndroid ? await nearbyState() : undefined };
}

// Turns the numbers into sentences. Each item is { level: 'ok' | 'warn' | 'bad', text }.
function judgeNetwork(n, servers) {
  const out = [];
  if (!servers.rooms) out.push({ level: 'warn', text: 'This device is not in a space yet, so there is nothing to look for. Connect a device first.' });
  else if (servers.connected === 0) out.push({ level: 'bad', text: 'Cannot reach the message servers, so devices cannot find each other. Turn off any VPN, ad blocker or Private DNS, or try another network.' });
  else out.push({ level: 'ok', text: `Message servers reachable (${servers.connected} of ${servers.total}).` });

  if (!n.srflx && !n.relay) out.push({ level: 'bad', text: 'No reply from the network-discovery servers. The internet may be down, or this network blocks them. Direct connections across the internet will not work from here.' });
  else out.push({ level: 'ok', text: 'This network can tell the device how it looks from the internet.' });

  if (n.host) out.push({ level: 'ok', text: 'Your local network address is visible, so devices on the same Wi-Fi can connect straight to each other.' });
  else if (n.hostMdns) out.push({ level: 'warn', text: 'Chrome hides your local address behind a made-up name. On the same Wi-Fi the other device can only reach you if the network allows local broadcast, which dongles, hotspots and guest Wi-Fi often block. Fix: open chrome://flags/#enable-webrtc-hide-local-ips-with-mdns on both devices, set it to Disabled and restart Chrome.' });

  if (isAndroid) {
    if (n.nearby === 'granted') out.push({ level: 'ok', text: 'Chrome is allowed to reach nearby devices on this phone.' });
    else out.push({ level: 'warn', text: n.nearby === 'denied' ? 'Chrome has this site blocked from reaching devices on your network. Devices will stay on “Connecting” until you allow it.' : 'On Android, Chrome needs the Nearby devices permission to connect to other devices on the same Wi-Fi. Check that it is allowed.', fix: 'nearby' });
  }

  if (n.relay) out.push({ level: 'ok', text: 'A relay server is working. Connections still succeed when direct paths are blocked.' });
  else if (n.hasTurn) out.push({ level: 'bad', text: 'A relay server is set but did not answer. Check its address, user name and password in Settings.' });
  else out.push({ level: 'warn', text: 'No relay server is set. About one network in ten blocks direct connections, and then only a relay can connect them. Add one in Settings, Connection.' });
  return out;
}

// Says why one unfinished connection is stuck.
function judgeLink(d) {
  if (d.noLink) return { level: 'warn', text: 'The last attempt did not work and a new one starts shortly. Use Try again to start it now.' };
  if (d.state === 'connected') return { level: 'ok', text: { lan: 'Connected directly over the same network.', direct: 'Connected directly over the internet.', relay: 'Connected through a relay.' }[d.path] || 'Connected.' };
  const sec = Math.round(d.ageMs / 1000);
  if (d.qr) return { level: 'warn', text: 'Paired without the internet, so this only works on the same Wi-Fi. Make sure both devices are on it, then pair again.' };
  if (!d.hasRemote) return { level: sec > 20 ? 'bad' : 'warn', text: 'Still waiting for the other device to answer through the message servers. Check that it has the app open, is online and is not in power-saving.' };
  const r = d.remote, l = d.local;
  const rAny = r.host + r.hostMdns + r.srflx + r.relay, lAny = l.host + l.hostMdns + l.srflx + l.relay;
  if (!rAny) return { level: 'bad', text: 'The other device has not shared any network address. It may be blocking WebRTC or have the browser in a restricted mode.' };
  if (!lAny) return { level: 'bad', text: 'This device found no network address to offer. WebRTC may be blocked here.' };
  if (sec < 12) return { level: 'warn', text: 'Both devices have shared their addresses and are trying them now. This usually takes a few seconds.' };
  if (l.relay || r.relay) return { level: 'warn', text: 'Trying through the relay. This can take up to 30 seconds.' };
  const sameNet = l.pub.some(a => r.pub.includes(a));            // the same public address on both sides means the same router or dongle
  const theirs = r.loc[0] ? ` Their local address is ${r.loc[0]}. Yours should start with the same first three numbers (for example 192.168.1).` : '';
  const droid = isAndroid || /android/i.test(d.os || d.name || '');
  if (sameNet && droid) return { level: 'bad', fix: 'nearby', other: !isAndroid, text: `Both devices are on the same network but still cannot reach each other after ${sec} s. On an Android phone the usual cause is the Nearby devices permission: without it Chrome cannot talk to other devices on the Wi-Fi. Allow it on ${isAndroid ? 'this phone' : 'the Android phone'}, then try again. If it is already allowed, turn off Switch to mobile data and AP isolation, or add a relay server.${theirs}` };
  if (sameNet) return { level: 'bad', text: `Both devices are on the same network (same public address) but still cannot reach each other after ${sec} s. A router, dongle or firewall is blocking them. Turn off “AP isolation” or “client isolation” in the router, or use a phone hotspot for both devices, or add a relay server.${theirs}` };
  return { level: 'bad', text: `The devices are on different networks and cannot reach each other directly after ${sec} s. Put both on the same Wi-Fi, or add a relay server in Settings to connect across networks.` };
}

export function openConnectionCheck() {
  const body = h('div.nc');
  let closed = false;
  const d = dialog({ title: 'Connection check', body, wide: true, onClose: () => { closed = true; clearInterval(timer); } });
  const pill = l => `<span class="nc-pill ${l}">${l === 'ok' ? 'OK' : l === 'warn' ? 'Check' : 'Problem'}</span>`;
  const line = ({ level, text, fix, other }) => {
    const el = h('div.nc-line', { html: `${pill(level)}<span></span>` });
    const sp = el.lastChild; sp.textContent = text;
    if (fix === 'nearby') sp.append(h('div.nc-fix', null, h('button.btn.sm.primary', { onclick: () => openNearbyGuide({ other: !!other }), html: `${icon('smartphone', 's')}${other ? 'How to allow it' : 'Allow Nearby devices'}` })));
    return el;
  };
  let net = null, running = false, timer = 0, devices = [];
  const report = () => {
    const sv = hub.serverStatus;
    const lines = [`Dhurta Sync connection check`, `Message servers: ${sv.connected}/${sv.total}`];
    if (net) lines.push(`Network: host ${net.host}, host(.local) ${net.hostMdns}, public ${net.srflx}, relay ${net.relay}, relay set ${net.hasTurn}${isAndroid ? ', nearby permission ' + (net.nearby || 'unknown') : ''}`);
    const kinds = o => o ? JSON.stringify({ host: o.host, hostMdns: o.hostMdns, srflx: o.srflx, relay: o.relay }) : '-';   // counts only: no addresses in a report you may share
    for (const x of devices) lines.push(`${x.name}: ${x.state}, ICE ${x.ice || '-'}, waited ${Math.round((x.ageMs || 0) / 1000)} s, local ${kinds(x.local)}, remote ${kinds(x.remote)}, same public address ${x.local && x.remote ? x.local.pub.some(a => x.remote.pub.includes(a)) : '-'}${x.path ? ', path ' + x.path : ''}`);
    return lines.join('\n');
  };

  async function refreshDevices() { try { devices = await hub.diagnose(); } catch { devices = []; } paint(); }

  function paint() {
    if (closed) return;
    const sv = hub.serverStatus;
    const netBox = h('section.nc-sec', null, h('h4', null, 'This network'),
      net ? judgeNetwork(net, sv).map(line) : h('p.muted', null, running ? 'Testing the network. This takes a few seconds…' : 'Not tested yet.'));
    const devBox = h('section.nc-sec', null, h('h4', null, 'Devices'));
    if (!devices.length) devBox.append(h('p.muted', null, 'No device is trying to connect right now.'));
    for (const x of devices) {
      const j = judgeLink(x);
      devBox.append(h('div.nc-dev', null,
        h('div.nc-dev-head', null, h('b', null, x.name), h('span.muted', null, x.state === 'connected' ? 'Connected' : x.state === 'connecting' ? `Connecting for ${Math.round(x.ageMs / 1000)} s` : x.state === 'waiting' ? 'Waiting to retry' : x.state)),
        line(j),
        x.state !== 'connected' ? h('div.actions', null, h('button.btn.sm', { onclick: () => { hub.retryNow(x.id); toast('Trying again…', { ico: 'refresh-cw' }); setTimeout(refreshDevices, 2500); }, html: `${icon('refresh-cw', 's')}Try again` })) : null));
    }
    body.replaceChildren(netBox, devBox,
      h('div.actions', null,
        h('button.btn', { onclick: run, disabled: running, html: `${icon('refresh-cw', 's')}${running ? 'Testing…' : 'Test again'}` }),
        h('button.btn', { onclick: () => { d.close(); location.hash = '#/settings'; }, html: `${icon('settings', 's')}Relay settings` }),
        h('button.btn.ghost', { onclick: () => copyText(report(), 'Report copied'), html: `${icon('copy', 's')}Copy report` })));
  }

  async function run() {
    running = true; net = null; paint();
    try { net = await probeNetwork(); } catch { net = { host: 0, hostMdns: 0, srflx: 0, relay: 0, errors: [], hasTurn: false }; }
    running = false; await refreshDevices();
  }

  timer = setInterval(refreshDevices, 3000);
  run();
  return d;
}
