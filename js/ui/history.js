import { store } from '../store.js';
import { formatBytes } from '../core/util.js';
import { pathLabel } from './dialogs.js';
import { bus } from '../app.js';
import { h, icon, esc, dialog, fileIcon, timeAgo } from './dom.js';

const STATUS = { done: ['Completed', 'ok'], failed: ['Failed', 'bad'], cancelled: ['Cancelled', 'mute'], declined: ['Declined', 'mute'] };

export function mount(root) {
  root.innerHTML = '';
  const page = h('div.page');
  root.append(page);
  let filter = 'all', query = '';

  async function render() {
    const rows = (await store.all('history')).reverse().filter(r => filter === 'all' || r.dir === filter);
    page.innerHTML = '';
    const seg = h('div.seg', { role: 'group', 'aria-label': 'Filter' }, ...[['all', 'All'], ['out', 'Sent'], ['in', 'Received']].map(([k, l]) =>
      h('button', { 'aria-pressed': String(filter === k), onclick: () => { filter = k; render(); } }, l)));
    page.append(h('header.page-head', null,
      h('div', null, h('h1', null, 'History'), h('p.muted', null, 'Only names and sizes are kept, on this device. File contents are never stored here.')),
      h('div.page-actions', null, seg,
        rows.length && h('button.btn.sm.danger', { onclick: confirmClear, html: `${icon('trash-2', 's')}Clear` })),
    ));
    if (!rows.length) {
      page.append(h('div.empty.big', { html: `${icon('history')}<b>Nothing here yet</b><span>Transfers you send or receive will be listed here.</span>` }));
      return;
    }
    const search = h('input.field.hist-search', { type: 'search', placeholder: 'Search by file or device name', 'aria-label': 'Search history', value: query });
    page.append(search);
    const list = h('div.card.hist');
    for (const r of rows) {
      const [label, tone] = STATUS[r.status] || [r.status, 'mute'];
      const first = r.files[0];
      const title = r.files.length === 1 ? first.name : `${first?.name || 'Files'} and ${r.files.length - 1} more`;
      const hay = `${r.files.map(f => f.name).join(' ')} ${r.peerName}`.toLowerCase();
      list.append(h('div.hist-row', { dataset: { hay }, html:
        `<span class="hist-ico">${icon(r.dir === 'out' ? 'arrow-up-right' : 'arrow-down-left')}</span>
         <span class="grow-t"><b>${esc(title)}</b><small>${r.dir === 'out' ? 'To' : 'From'} ${esc(r.peerName)} · ${formatBytes(r.total)} · ${timeAgo(r.at)}</small>${r.avg ? `<small class="hist-speed">${formatBytes(r.avg)}/s average${r.peak ? ` · peak ${formatBytes(r.peak)}/s` : ''}${r.path ? ` · ${esc(pathLabel(r.path))}` : ''} · ${r.secs}s</small>` : ''}</span>
         <span class="pill ${tone}">${label}</span>` }));
    }
    page.append(list);
    const apply = () => { query = search.value; const q = query.trim().toLowerCase(); let n = 0; for (const row of list.children) { const ok = !q || row.dataset.hay.includes(q); row.hidden = !ok; if (ok) n++; } empty.hidden = n > 0; };
    const empty = h('div.empty', { hidden: '', html: `${icon('search')}<span><b>No match</b><br>Try another name.</span>` });
    page.append(empty);
    search.addEventListener('input', apply); apply();
  }
  function confirmClear() {
    const d = dialog({ title: 'Clear history?', body: h('p.muted', null, 'This removes the list of past transfers from this device. Files you already saved stay where they are.'),
      footer: [h('button.btn.ghost', { onclick: () => d.close() }, 'Cancel'), h('button.btn.danger', { onclick: async () => { await store.clear('history'); d.close(); render(); }, html: 'Clear history' })] });
  }
  render();
  return { show: render };
}
