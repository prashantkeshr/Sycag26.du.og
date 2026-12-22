# Dhurta Sync

Send files and messages straight between your own devices, in the browser. No accounts, no uploads, no server in the middle.

**Live:** https://sync.dhurta.com

## Using it

1. Open the site on two devices.
2. On one, show the pairing card (QR plus an 8-character code). On the other, scan it, open the link, or type the code.
3. The devices appear on the stage. Drop files on one, or tap it for the actions sheet. The receiver accepts, and the file streams straight across.

A space stays paired, so your devices find each other again on every visit.

## Features

- **Transfers** — multiple files and folders, any size, parallel channels, per-block SHA-256 verification, written to disk as they arrive (OPFS, File System Access, or memory fallback). Cancel from either end. If the connection drops, transfers pause and resume from the last verified block once the devices reconnect (up to two minutes).
- **Chat** — per-device conversations with typing indicator, stored locally. Files, images, video, audio, text and call logs all appear in the thread with live progress, previews, and Download, Decline and Save buttons. Drag and drop or paste an image to send it.
- **Message actions:** right-click, long-press, or use the arrow on a message to copy it, select several, delete it for yourself, or delete your own text message for everyone (the other device removes it too, but only messages that came from you). Clear a whole chat from the menu in its header. Every message shows its time, with day dividers, and conversations come back whenever you reconnect to the same device, because each browser keeps a stable device identity.
- **Link previews (optional):** turn on in Settings to add the page title and a thumbnail to links you send. Your device looks the link up once through microlink.io and sends the finished card, so the other device never contacts the site. Off by default.
- **Installable app:** full PWA with the Dhurta Sync icon set (any, maskable and monochrome), shortcuts, share target and offline shell, plus an Install button in Settings.
- **Dashboard messages:** a Messages card lists recent chats with unread counts; each row opens that conversation.
- **Offline QR pairing:** no internet needed. One device shows a QR code, the other scans it and shows a reply code, and the first scans that. Works on the same network only, and the text can be pasted instead of scanned.
- **ZIP:** save a multi-file transfer as one ZIP (store-only, ZIP64 for huge files), by button or automatically.
- **Trusted devices:** each browser keeps a stable device identity. After you compare the six-digit code on both screens you can trust a device, and it is recognised by that identity from then on. "Trusted devices" auto-accept only works for those, and a trusted device that shows up with a different identity is flagged instead of accepted.
- **Share target:** on Android and desktop Chrome, install the app and share files, text or links to it from any other app's share sheet.
- **Clipboard:** send what you last copied from the device sheet, or turn on optional sync between your own devices (off by default; both devices must opt in).
- **Text and links** — send or paste to send.
- **Spaces and devices** — several spaces, rename, QR, leave, devices seen before.
- **History** — names and sizes only, never file contents.
- **Customisation** — four themes plus System, six accents, text size, motion off, sounds, notifications, auto-accept, auto-save.
- **Connection info** — same network, direct or relayed, and a 6-digit code to compare on both devices.
- **PWA** — installable, offline shell.

## How it works

| Layer | Detail |
| --- | --- |
| Pairing | 8 symbols from a 30-character alphabet (about 39 bits), generated with rejection sampling. Link form: `/#/join/CODE`. |
| Signalling | Code → PBKDF2-SHA256 (120k) → AES-GCM key and opaque topic. Messages are sealed and published to four public MQTT-over-WSS brokers at once, de-duplicated on receipt. |
| Transport | WebRTC perfect negotiation, one `ctl` channel and three striped `bulk` channels, 1 MiB low and 4 MiB high backpressure marks. |
| Integrity | ~960 KB blocks, each hashed with SHA-256 and checked before it is committed. |
| Storage | Settings in localStorage, history and chat in IndexedDB. Nothing leaves the device. |

### Relay (TURN)

About one connection in ten cannot go direct (strict NATs, some mobile networks, corporate Wi-Fi). Free public TURN servers are not reliable, so add your own in **Settings → Connection** (three lines: address, username, password). "Always use a relay" also hides your IP from the other device.

## Project layout

```
index.html          shell and SEO
css/                tokens (themes, accents), base controls, app layout
js/core/            engine: crypto, signalling, peer, hub, transfer, sinks, chat
js/ui/              views and components (send, chat, devices, history, settings)
js/main.js          routing and wiring
vendor/             mqtt.js, qrcode-generator, jsQR (lazy)
sw.js               offline shell, network-first
```

No build step. It is native ES modules, so any static host works.

## Run locally

```powershell
python -m http.server 5173 --bind 127.0.0.1
```

Open `http://localhost:5173/`. To simulate two devices on one machine, open `/?p=a` and `/?p=b` in two tabs; each uses its own storage namespace.

Run the engine tests (codes, sealing, ZIP, QR payloads, formatting) with `node --test tests/`. Transfers and calls need real browsers and are tested by hand with two tabs.

## Known limits

- Both devices must be online together; there is no queue or cloud storage.
- Resume survives dropped connections, not a closed or reloaded tab. Reloading either page ends the transfer.
- iOS Safari does not support share targets, and clipboard sync needs the clipboard permission and a focused tab.
- Safari and iOS buffer incoming files in memory, so very large files may fail there.
- Public MQTT brokers are used for discovery only, and can be unavailable; the app uses four to reduce that risk.
