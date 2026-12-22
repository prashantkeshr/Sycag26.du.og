import { hub, known } from '../app.js';
import { h, icon, esc, dialog, toast, copyText } from './dom.js';
import { qrSvg, scanInline } from './dialogs.js';
import { decodePayload, looksLikePayload } from '../core/qrpair.js';

// Pair two devices with no internet: one shows a code, the other scans it and shows a reply code,
// and the first scans that. Works on the same Wi-Fi, or when one device is the other's hotspot.

export function openQrPair() {
  const box = h('div.qrp');
  let done = false, watch = null, scanner = null;
  const d = dialog({ title: 'Pair without internet', body: box, wide: true, onClose: () => { scanner?.stop(); hub.qrCancel(); if (watch) hub.off('link:state', watch); } });

  const step = (...nodes) => { box.innerHTML = ''; box.append(...nodes); };
  const qrCard = (payload, caption) => h('div.qrp-card', null,
    h('div.qr.qr-big-code', { html: qrSvg(payload, 'L') }),
    h('p.muted', null, caption));
  const paste = (label, onText) => {
    const ta = h('textarea.field', { rows: '3', placeholder: 'Paste the code here', 'aria-label': label, spellcheck: 'false', autocomplete: 'off' });
    const go = h('button.btn', { onclick: () => onText(ta.value) }, 'Continue');
    return h('details.qrp-paste', null, h('summary', null, 'No camera? Use the code as text'), ta, go);
  };
  const copyBtn = text => h('button.btn.sm', { onclick: () => copyText(text, 'Code copied'), html: `${icon('copy', 's')}Copy code as text` });
  const fail = e => toast(e?.message || 'That code did not work. Try again.', { ico: 'circle-alert', ms: 5000 });

  // Closes the dialog when the link to `id` comes up.
  function untilConnected(id) {
    watch = (pid, s) => {
      if (pid !== id || s !== 'connected' || done) return;
      done = true; d.close();
      toast(`Connected to ${hub.peers.get(id)?.name || known.map[id]?.name || 'the device'}`, { ico: 'link' });
    };
    hub.on('link:state', watch);
    if (hub.linkTo(id)?.state === 'connected') watch(id, 'connected');
    setTimeout(() => { if (!done) toast('Still connecting. Both devices must be on the same Wi-Fi. If it stays stuck, start again.', { ico: 'wifi-off', ms: 7000 }); }, 25000);
  }

  // ── Host ──
  async function host() {
    step(h('p.muted', null, 'Preparing a code…'));
    let offer;
    try { offer = await hub.qrOffer(); } catch (e) { fail(e); return start(); }
    const reply = async text => {
      scanner?.stop(); scanner = null;
      try { const id = await hub.qrFinish(text); step(h('div.qrp-wait', { html: `${icon('wifi')}<b>Connecting…</b><span>Keep both devices close and on the same Wi-Fi.</span>` })); untilConnected(id); }
      catch (e) { fail(e); }
    };
    const isReply = async t => (looksLikePayload(t) && (await decodePayload(t))?.t === 'answer') ? t : null;
    scanner = scanInline(isReply, reply, { hint: 'Waiting for the other device. Their reply code is read here automatically.', ratio: '16/10', radius: 14 });
    step(
      h('h4', null, 'Let the other device scan this code'),
      qrCard(offer, 'On the other device choose Pair without internet, then Scan a code. When they show their reply, hold it up to this camera.'),
      scanner.el,
      h('div.actions', null, copyBtn(offer)),
      paste('Reply code', t => reply(t)),
    );
  }

  // ── Guest ──
  function guest() {
    const accept = async text => {
      try {
        const { id, reply } = await hub.qrAccept(text);
        step(
          h('h4', null, 'Now show this back'),
          qrCard(reply, 'Hold this up to the other device’s camera. It is already watching for it. This closes by itself when you are connected.'),
          h('div.actions', null, copyBtn(reply)),
        );
        untilConnected(id);
      } catch (e) { fail(e); }
    };
    const isOffer = async t => (looksLikePayload(t) && (await decodePayload(t))?.t === 'offer') ? t : null;
    scanner = scanInline(isOffer, accept, { hint: 'Point the camera at the code on the other device.', fallback: 'paste the code' });
    step(h('h4', null, 'Scan the code on the other device'), scanner.el, paste('Their code', t => { scanner?.stop(); accept(t); }));
  }

  function start() {
    step(
      h('p.muted', null, 'Use this when there is no internet. Both devices must be on the same Wi-Fi, or one connected to the other’s hotspot. Nothing is sent to any server. It takes two quick scans, and the camera opens by itself.'),
      h('div.qrp-choice', null,
        h('button.dev-row', { onclick: host, html: `<span class="mark" style="--sz:40px;border-radius:12px">${icon('qr-code')}</span><span class="grow-t"><b>Show a code</b><small>This device goes first</small></span>${icon('chevron-right', 's')}` }),
        h('button.dev-row', { onclick: guest, html: `<span class="mark" style="--sz:40px;border-radius:12px">${icon('scan-line')}</span><span class="grow-t"><b>Scan a code</b><small>The other device is showing one</small></span>${icon('chevron-right', 's')}` })),
    );
  }
  start();
  return d;
}
