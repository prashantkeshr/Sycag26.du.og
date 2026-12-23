import { hub } from '../app.js';
import { icon, esc } from './dom.js';
import { info } from './uistate.js';

// How a device is connected to this one, in words people use:
//   lan      same Wi-Fi or network, straight between the two devices
//   offline  same Wi-Fi with no internet (paired by QR code)
//   direct   over the internet, still straight between the two devices
//   relay    over the internet through a relay server
const ROUTES = {
  lan: { label: 'Same network', ico: 'wifi', tip: 'Connected straight over your local network. Fast, and nothing leaves it.' },
  offline: { label: 'Local, no internet', ico: 'wifi-off', tip: 'Connected over the local network without the internet.' },
  direct: { label: 'Over the internet', ico: 'globe', tip: 'Connected straight over the internet. Files go from one device to the other.' },
  relay: { label: 'Via relay', ico: 'server', tip: 'Connected through a relay server because a direct path was blocked. Slower, still encrypted.' },
};

// null when the device is not connected yet or the route is not known yet.
export function routeOf(id) {
  if (hub.linkTo(id)?.state !== 'connected') return null;
  const path = info(id).path;
  const p = hub.peers.get(id);
  const qrOnly = !!p && p.rooms.size > 0 && [...p.rooms].every(c => c === 'qr');
  if (path === 'lan') return { key: qrOnly ? 'offline' : 'lan', ...ROUTES[qrOnly ? 'offline' : 'lan'] };
  if (ROUTES[path]) return { key: path, ...ROUTES[path] };
  return null;
}

// A small coloured label with an icon. Returns '' until the route is known.
export function routePill(id) {
  const r = routeOf(id);
  return r ? `<span class="route route-${r.key}" title="${esc(r.tip)}">${icon(r.ico, 's')}${esc(r.label)}</span>` : '';
}

export const routeLabel = id => routeOf(id)?.label || '';
