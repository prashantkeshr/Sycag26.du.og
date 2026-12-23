import { hub, xfer } from '../app.js';
import { takeShare } from '../core/share.js';
import { h, icon, dialog, toast } from './dom.js';
import { connectedPeers, pickPeer, sendFiles, expandPeer } from './dialogs.js';

// Waits for a device to connect (the app has only just opened when a share arrives).
function waitForPeer(ms = 120000) {
  return new Promise(resolve => {
    if (connectedPeers().length) return resolve(true);
    let settled = false;
    const done = ok => { if (settled) return; settled = true; clearTimeout(t); hub.off?.('link:state', on); d.close(); resolve(ok); };
    const on = () => { if (connectedPeers().length) done(true); };
    hub.on('link:state', on);
    const t = setTimeout(() => done(false), ms);
    const d = dialog({
      title: 'Sharing',
      body: h('div.waiting', { html: `${icon('satellite-dish')}<b>Looking for your devices…</b><span class="muted">Open Dhurta Sync on the device you want to send to. It will connect on its own.</span>` }),
      footer: [h('button.btn.ghost', { onclick: () => done(false) }, 'Cancel')],
      onClose: () => done(false),
    });
  });
}

// Called when the app is opened from the system share sheet.
export async function handleShareLaunch() {
  const share = await takeShare();
  if (!share) return;
  if (!(await waitForPeer())) { toast('No device was found. Open Dhurta Sync on the other device and share again.', { ico: 'unplug', ms: 6000 }); return; }
  if (share.files.length) {
    const id = await pickPeer(share.files);
    if (id) {
      await sendFiles(id, share.files);
      if (share.text) for (const x of expandPeer(id)) xfer.sendText(x, share.text);
    }
  } else {
    const id = await pickPeer([], 'Send this text to…');
    if (id) { for (const x of expandPeer(id)) await xfer.sendText(x, share.text); toast('Sent', { ico: 'send' }); }
  }
}
