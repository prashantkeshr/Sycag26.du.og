import { ls } from '../core/util.js';
import { h, icon } from './dom.js';

// A small emoji picker that works offline: tabs for each group, and the ones you used most recently first.
const GROUPS = [
  ['smile', 'Smileys', '😀 😃 😄 😁 😆 😅 😂 🤣 🙂 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😋 😛 😜 🤪 😝 🤗 🤭 🤫 🤔 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 💀 💩 🤡 👻 👽 🤖'],
  ['hand', 'People', '👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤝 🙏 💪 👏 🙌 👐 🤲 ✍️ 🤳 💅 👀 👅 👄 🧠 🫶 🫡 🫠 🧑 👶 👦 👧 👨 👩 🧓 👴 👵 💃 🕺 🚶 🏃 🙋 🙆 🙅 🤷 🤦 🙇'],
  ['heart', 'Hearts', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ♥️ 💋 💯 💢 💥 💫 💦 💨 ✨ 🔥 ⭐ 🌟 ⚡ 🎉 🎊 🎁 🏆 🥇'],
  ['paw-print', 'Nature', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🦆 🦅 🦉 🐺 🐴 🦄 🐝 🦋 🐌 🐞 🐢 🐍 🐙 🦀 🐠 🐬 🐳 🌵 🌲 🌳 🌴 🌱 🍀 🍁 🌸 🌼 🌻 🌹 🌈 ☀️ 🌙 ⛅ ☔ ❄️ 🌊'],
  ['utensils', 'Food', '🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🌽 🥕 🥔 🍞 🧀 🍳 🥞 🥓 🍔 🍟 🍕 🌭 🌮 🌯 🍝 🍜 🍣 🍤 🍙 🍚 🍦 🍩 🍪 🎂 🍰 🍫 🍬 🍿 ☕ 🍵 🥤 🍺 🍷 🥂'],
  ['car', 'Travel', '🚗 🚕 🚌 🚎 🏎️ 🚓 🚑 🚒 🚲 🛵 🏍️ ✈️ 🚀 🛸 🚁 ⛵ 🚢 🚂 🏠 🏢 🏫 🏥 🏖️ 🏔️ 🗽 🗼 🎡 🎢 ⛺ 🌍 🌎 🌏 🗺️ ⏰ 📍'],
  ['lightbulb', 'Objects', '📱 💻 🖥️ ⌨️ 🖱️ 🎧 🎤 📷 📹 🎥 📺 📻 🔋 💡 🔦 📚 📖 📝 ✏️ 📎 📌 ✂️ 🔒 🔑 🔨 🔧 ⚙️ 💰 💳 📦 📬 🎮 🎲 🎸 🎹 🎬 🎨 ⚽ 🏀 🏏 🎾 🏐 🎯'],
  ['circle-check', 'Symbols', '✅ ❌ ❓ ❗ ‼️ ⚠️ 🚫 ⭕ ✔️ ➕ ➖ ➗ ✖️ ♻️ 🔔 🔕 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ ▶️ ⏸️ ⏹️ ⏩ ⏪ 🔀 🔁 🔊 🔇 💬 💭 🗯️ 📢 🆗 🆒 🆕 🆓'],
];
export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

export function remember(e) { const r = [e, ...(ls.get('recentEmoji') || []).filter(x => x !== e)].slice(0, 24); ls.set('recentEmoji', r); }

// Opens the picker next to `anchor` (an element). `onPick(emoji)` runs for each tap; the panel stays open for composing unless `once`.
export function openEmoji(anchor, onPick, { once = false } = {}) {
  document.querySelector('.emoji-pop')?.remove();
  const body = h('div.emoji-grid', { role: 'listbox', 'aria-label': 'Emoji' });
  const tabs = h('div.emoji-tabs', { role: 'tablist' });
  const pop = h('div.emoji-pop', { role: 'dialog', 'aria-label': 'Choose an emoji' }, tabs, body);
  const recent = () => ls.get('recentEmoji') || [];
  const groups = () => [...(recent().length ? [['clock', 'Recent', recent().join(' ')]] : []), ...GROUPS];
  let cur = 0;
  const paint = () => {
    const g = groups()[cur];
    body.replaceChildren(...g[2].split(' ').map(e => h('button.em', { type: 'button', role: 'option', 'aria-label': e, onclick: () => { remember(e); onPick(e); if (once) close(); } }, e)));
    body.scrollTop = 0;
    [...tabs.children].forEach((t, i) => t.setAttribute('aria-selected', String(i === cur)));
  };
  const drawTabs = () => tabs.replaceChildren(...groups().map((g, i) => h('button.et', { type: 'button', role: 'tab', title: g[1], 'aria-label': g[1], onclick: () => { cur = i; paint(); }, html: icon(g[0], 's') })));
  drawTabs(); paint();
  document.body.append(pop);
  const place = () => {
    const a = anchor.getBoundingClientRect(), r = pop.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(a.left, innerWidth - r.width - 8)) + 'px';
    pop.style.top = Math.max(8, a.top - r.height - 8 < 8 ? a.bottom + 8 : a.top - r.height - 8) + 'px';
  };
  place();
  const close = () => { pop.remove(); document.removeEventListener('pointerdown', away, true); removeEventListener('keydown', esc, true); removeEventListener('hashchange', close); };
  const away = e => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('pointerdown', away, true); addEventListener('keydown', esc, true); addEventListener('hashchange', close);
  return { close };
}
