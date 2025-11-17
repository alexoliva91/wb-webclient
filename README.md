# WhatsBerry HTML Client (BlackBerry 10 Friendly)

Lightweight, dependency‑free (except dynamic Socket.IO loader) web client for the WhatsBerry relay server. Designed to run in the legacy BlackBerry 10 browser, so it only uses ES5 JavaScript, `XMLHttpRequest`, and simple DOM APIs.

## Features

* Persist connection settings (Server URL, Session ID, X-API-Key) in `localStorage`.
* Modal to configure / start / join session and display QR code until authenticated.
* Chats & Contacts tabs with BB10 style dark UI.
* Chat view with incoming/outgoing bubbles and basic quoting support.
* Real-time updates through Socket.IO events (`qr`, `ready`, `message`, `loading_screen`, etc.).
* Reconnection notice when server returns `503` with reconnecting state.

## Browser Compatibility Notes

BlackBerry 10 browser (WebKit based) lacks many modern APIs. This client intentionally avoids:

* ES6 syntax/features (no arrow functions, let/const, promises).
* `fetch()` (uses `XMLHttpRequest`).
* Modules / bundlers.
* Large libraries; Socket.IO client is loaded directly from the server's served script.

## Future Enhancements (Ideas)

* Media download & playback (respecting BB10 format support, add mp3 conversion param `?format=mp3`).
* Delivery/read tick indicators using `message_ack` acks.
* Group participants fetch on header tap.
* Long-press actions (quote, copy, mark unread).
* Pagination (pass `limit` / `offset`).