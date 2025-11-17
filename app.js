(function () {
  'use strict';

  // BB10 browser compatibility: avoid ES6 features.
  var d = document;

  // Elements
  var el = function (id) { return d.getElementById(id); };
  var main = el('main');
  var listView = el('listView');
  var chatView = el('chatView');
  var itemsList = el('itemsList');
  var listStatus = el('listStatus');
  var messagesEl = el('messages');
  var chatTitle = el('chatTitle');
  var chatSubTitle = el('chatSubTitle');
  var messageInput = el('messageInput');

  // Modal elements
  var modalOverlay = el('modalOverlay');
  var inpServerUrl = el('inpServerUrl');
  var inpSessionId = el('inpSessionId');
  var inpApiKey = el('inpApiKey');
  var chkRemember = el('chkRemember');
  var modalStatus = el('modalStatus');
  // QR elements removed (session initialization handled server-side)

  // State
  var state = {
    view: 'chats',
    serverUrl: '',
    sessionId: '',
    apiKey: '',
    socket: null,
    currentChatId: null,
    phoneNumber: null,
    isReady: false,
    reconnectTimer: null,
    caches: {
      chats: [],
      contacts: []
    }
  };

  // Storage Keys
  var STORAGE_KEY = 'whatsberry.settings';
  var HINT_KEY = 'whatsberry.pullHintSeen';

  function saveSettings() {
    try {
      var payload = {
        serverUrl: inpServerUrl.value,
        sessionId: inpSessionId.value,
        apiKey: inpApiKey.value
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) { console.log(e); }
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      return obj;
    } catch (e) { console.log(e); return null; }
  }

  function applySettings(obj) {
    if (!obj) return;
    inpServerUrl.value = obj.serverUrl || '';
    inpSessionId.value = obj.sessionId || '';
    inpApiKey.value = obj.apiKey || '';
  }

  function getBase() { return (state.serverUrl || inpServerUrl.value || '').replace(/\/$/, ''); }
  function buildHeaders(xhr) {
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('X-API-Key', state.apiKey || inpApiKey.value || '');
  }

  // Simple toast/status in listStatus area
  function toast(msg) { listStatus.innerHTML = msg; setTimeout(function(){ listStatus.innerHTML=''; }, 3000); }

  // XHR helper
  function http(method, path, body, cb) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, getBase() + path, true);
    buildHeaders(xhr);
    xhr.onreadystatechange = function () {
      if (xhr.readyState === 4) {
        var res = null;
        try { res = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) {}
        cb(xhr.status, res, xhr);
      }
    };
    try {
      xhr.send(body ? JSON.stringify(body) : null);
    } catch (e) { cb(0, { error: e && e.message }, xhr); }
  }

  // API functions
  function getChats(limit, offset, cb) {
    var lim = typeof limit === 'number' ? limit : 20;
    var off = typeof offset === 'number' ? offset : 0;
    http('GET', '/session/' + encodeURIComponent(state.sessionId) + '/chats?includeProfilePics=true&limit=' + lim + '&offset=' + off, null, cb);
  }
  function getContacts(limit, offset, cb) {
    var lim = typeof limit === 'number' ? limit : 20;
    var off = typeof offset === 'number' ? offset : 0;
    http('GET', '/session/' + encodeURIComponent(state.sessionId) + '/contacts?includeProfilePics=true&limit=' + lim + '&offset=' + off, null, cb);
  }
  function getMessages(chatId, limit, cb) {
    var lim = typeof limit === 'number' ? limit : 50;
    http('GET', '/session/' + encodeURIComponent(state.sessionId) + '/chat/' + encodeURIComponent(chatId) + '/messages?limit=' + lim, null, cb);
  }
  function sendMessageApi(to, message, cb) { http('POST', '/session/' + encodeURIComponent(state.sessionId) + '/send-message', { to: to, message: message }, cb); }
  function markRead(chatId, cb) { http('POST', '/session/' + encodeURIComponent(state.sessionId) + '/chat/' + encodeURIComponent(chatId) + '/mark-read', {}, cb); }
  // Removed startSession/status/qr logic; server expected to manage session readiness

  // Rendering
  function clearChildren(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function renderList(items, type, append) {
    if (!append) { clearChildren(itemsList); }
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var li = d.createElement('li');
      li.setAttribute('data-id', it.id);
      li.setAttribute('data-type', type);

      var av = d.createElement('div');
      av.className = 'avatar';
      if (it.profilePic) {
        var img = d.createElement('img');
        img.src = it.profilePic;
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = 'cover';
        av.appendChild(img);
      }

  var wrap = d.createElement('div');
  wrap.style.flex = '1';
  wrap.className = 'wrap';
      var title = d.createElement('div');
      title.className = 'title';
      title.appendChild(d.createTextNode(it.name || it.pushname || it.number || it.id));
      var subtitle = d.createElement('div');
      subtitle.className = 'subtitle';
      if (type === 'chats' && it.lastMessage) {
        subtitle.appendChild(d.createTextNode((it.lastMessage.fromMe ? 'You: ' : '') + (it.lastMessage.body || '')));
      } else if (type === 'contacts') {
        subtitle.appendChild(d.createTextNode(it.number || ''));
      }
      wrap.appendChild(title); wrap.appendChild(subtitle);

      li.appendChild(av); li.appendChild(wrap);
      if (it.unreadCount) {
        var b = d.createElement('span'); b.className = 'badge'; b.appendChild(d.createTextNode(it.unreadCount)); li.appendChild(b);
      }

      itemsList.appendChild(li);
    }
  }

  function formatTime(ts) {
    if (!ts) return '';
    try {
      var dt = new Date(ts * (String(ts).length > 10 ? 1 : 1000));
      var h = dt.getHours();
      var m = dt.getMinutes();
      if (m < 10) m = '0' + m;
      return h + ':' + m;
    } catch (e) { return ''; }
  }

  // Recursive renderer for message content including referenced/quoted messages
  function buildMessageContent(msg) {
    var frag = d.createDocumentFragment();
    // Detect referenced / quoted message fields (support different possible shapes)
    var ref = msg.referenced_message || msg.quotedMsg || (msg._data && msg._data.quotedMsg) || null;
    if (ref) {
      var quote = d.createElement('div');
      quote.className = 'quote';
      // Avoid infinite loops by trimming deep chains
      if (ref !== msg && (ref.body || ref.referenced_message || ref.quotedMsg)) {
        quote.appendChild(buildMessageContent(ref));
      } else {
        quote.appendChild(d.createTextNode((ref.senderName || ref.from || '') + (ref.body ? (': ' + ref.body) : ' [attachment]')));
      }
      frag.appendChild(quote);
    }
  var body = d.createElement('div');
  body.className = 'msg-body';
  body.appendChild(d.createTextNode(msg.body || (msg.type === 'ptt' ? '[voice message]' : '[media]')));
  frag.appendChild(body);
    return frag;
  }

  function renderMessageBubble(msg) {
    var div = d.createElement('div');
    div.className = 'msg ' + (msg.fromMe ? 'out' : 'in');
    if (msg.id) div.setAttribute('data-id', msg.id);
    // Sender name for group (incoming) messages
    if (!msg.fromMe && state.currentChatId && state.currentChatId.indexOf('@g.us') !== -1) {
      var senderName = null;
      if (msg.contact && msg.contact.name) senderName = msg.contact.name;
      else if (msg.quotedMsg && msg.quotedMsg.who) senderName = msg.quotedMsg.who; // fallback if available
      else if (msg.author) senderName = msg.author;
      if (senderName) {
        var senderDiv = d.createElement('div');
        senderDiv.className = 'sender';
        senderDiv.appendChild(d.createTextNode(senderName));
        div.appendChild(senderDiv);
      }
    }
    div.appendChild(buildMessageContent(msg));
    var meta = d.createElement('div'); meta.className = 'meta';
    meta.appendChild(d.createTextNode(formatTime(msg.timestamp)));
    // Ack ticks for outgoing messages (only if ack present)
    if (msg.fromMe && typeof msg.ack !== 'undefined') {
      var ticks = d.createElement('span');
      ticks.className = 'ticks';
      var status = msg.ack; // 0: pending, 1: sent, 2: delivered, 3: read (typical WhatsApp mapping)
      var txt = '';
      if (status === 0) { txt = '✔'; div.className += ' pending'; }
      else if (status === 1) { txt = '✔'; div.className += ' sent'; }
      else if (status === 2) { txt = '✔✔'; div.className += ' delivered'; }
      else if (status >= 3) { txt = '✔✔'; div.className += ' read'; }
      ticks.appendChild(d.createTextNode(txt));
      meta.appendChild(ticks);
    }
    div.appendChild(meta);
    return div;
  }

  function sameDay(tsA, tsB) {
    var a = new Date(tsA * (String(tsA).length > 10 ? 1 : 1000));
    var b = new Date(tsB * (String(tsB).length > 10 ? 1 : 1000));
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function dateLabel(ts) {
    var dte = new Date(ts * (String(ts).length > 10 ? 1 : 1000));
    return dte.toDateString();
  }

  function makeDateSeparator(ts) {
    var div = d.createElement('div');
    div.className = 'date-sep';
    var span = d.createElement('span');
    span.appendChild(d.createTextNode(dateLabel(ts)));
    div.appendChild(span);
    return div;
  }

  function renderMessages(list, preserveScroll, showTopStatus) {
    clearChildren(messagesEl);
    if (showTopStatus) {
      messagesEl.appendChild(showTopStatus);
    }
    var prevTs = null;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!prevTs || !sameDay(prevTs, m.timestamp)) {
        messagesEl.appendChild(makeDateSeparator(m.timestamp));
      }
      messagesEl.appendChild(renderMessageBubble(m));
      prevTs = m.timestamp;
    }
    if (!preserveScroll) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  }

  // Track per-chat load limit
  var chatLimits = {};
  var noMoreHistory = {};

  function createPullHint() {
    var hint = d.createElement('div');
    hint.className = 'history-status';
    hint.id = 'pullHint';
    hint.appendChild(d.createTextNode('Pull down to load older messages'));
    return hint;
  }

  function showChat(chat) {
    state.currentChatId = chat.id;
    chatTitle.innerHTML = chat.name || chat.id;
    chatSubTitle.innerHTML = chat.isGroup ? 'Group' : 'Private';
    listView.classList.add('hidden');
    chatView.classList.remove('hidden');
    // Hide bottom bar in chat mode
    document.body.classList.add('chat-mode');
    // Load messages
    listStatus.innerHTML = '';
    if (!chatLimits[state.currentChatId]) chatLimits[state.currentChatId] = 50;
    getMessages(state.currentChatId, chatLimits[state.currentChatId], function (code, data) {
      if (code === 200 && data && data.messages) {
        var topStatus = null;
        try {
          var seen = localStorage.getItem(HINT_KEY);
          if (!seen && !noMoreHistory[state.currentChatId]) { topStatus = createPullHint(); }
        } catch (e) {}
        renderMessages(data.messages, false, topStatus);
        markRead(state.currentChatId, function (){});
      } else if (code === 503) { showReconnecting(); retry(function(){ showChat(chat); }); }
      else {
        renderMessages([]); toast('Failed to load messages');
      }
    });
  }

  // Tabs
  function activateTab(tab) {
    var tabChats = el('tabChats');
    var tabContacts = el('tabContacts');
    if (tab === 'chats') { tabChats.classList.add('active'); tabContacts.classList.remove('active'); state.view = 'chats'; resetPager('chats'); loadChats(); }
    else { tabContacts.classList.add('active'); tabChats.classList.remove('active'); state.view = 'contacts'; resetPager('contacts'); loadContacts(); }
  }

  // Loaders
  var pager = {
    chats: { limit: 20, offset: 0, loading: false, end: false },
    contacts: { limit: 20, offset: 0, loading: false, end: false }
  };

  function resetPager(type) {
    pager[type].limit = 20; pager[type].offset = 0; pager[type].loading = false; pager[type].end = false;
    if (type === 'chats') { state.caches.chats = []; }
    if (type === 'contacts') { state.caches.contacts = []; }
    clearChildren(itemsList);
    listStatus.innerHTML = '';
  }

  function applySearchFilterIfAny() {
    var sb = el('searchBox');
    if (!sb) return;
    var q = sb.value ? sb.value.toLowerCase() : '';
    if (!q) return;
    var els = itemsList.children;
    for (var i=0;i<els.length;i++){ var t = els[i].querySelector('.title'); var s = t ? t.textContent.toLowerCase() : ''; els[i].style.display = s.indexOf(q) >= 0 ? '' : 'none'; }
  }

  function loadChats() {
    if (pager.chats.loading || pager.chats.end) return;
    pager.chats.loading = true;
    listStatus.innerHTML = pager.chats.offset === 0 ? 'Loading chats...' : 'Loading more...';
    getChats(pager.chats.limit, pager.chats.offset, function (code, data) {
      pager.chats.loading = false;
      if (code === 200 && data && data.chats) {
        var items = data.chats;
        if (pager.chats.offset === 0) { state.caches.chats = items.slice(); renderList(items, 'chats', false); }
        else { Array.prototype.push.apply(state.caches.chats, items); renderList(items, 'chats', true); }
        pager.chats.offset += items.length;
        if (items.length < pager.chats.limit) { pager.chats.end = true; }
        listStatus.innerHTML = '';
        applySearchFilterIfAny();
      } else if (code === 503) { showReconnecting(); retry(loadChats); }
      else { listStatus.innerHTML = 'Failed to load chats.'; }
    });
  }

  function loadContacts() {
    if (pager.contacts.loading || pager.contacts.end) return;
    pager.contacts.loading = true;
    listStatus.innerHTML = pager.contacts.offset === 0 ? 'Loading contacts...' : 'Loading more...';
    getContacts(pager.contacts.limit, pager.contacts.offset, function (code, data) {
      pager.contacts.loading = false;
      if (code === 200 && data && data.contacts) {
        var items = data.contacts;
        if (pager.contacts.offset === 0) { state.caches.contacts = items.slice(); renderList(items, 'contacts', false); }
        else { Array.prototype.push.apply(state.caches.contacts, items); renderList(items, 'contacts', true); }
        pager.contacts.offset += items.length;
        if (items.length < pager.contacts.limit) { pager.contacts.end = true; }
        listStatus.innerHTML = '';
        applySearchFilterIfAny();
      } else if (code === 503) { showReconnecting(); retry(loadContacts); }
      else { listStatus.innerHTML = 'Failed to load contacts.'; }
    });
  }

  // Reconnect helper
  function showReconnecting() { listStatus.innerHTML = 'Reconnecting...'; }
  function retry(fn) {
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    state.reconnectTimer = setTimeout(fn, 3500);
  }

  // Socket.IO loader - dynamic script injection
  function ensureSocketIo(callback) {
    if (window.io) return callback();
    var script = d.createElement('script');
    script.src = getBase() + '/socket.io/socket.io.js';
    script.onload = function () { callback(); };
    script.onerror = function () { modalStatus.innerHTML = 'Failed to load Socket.IO'; };
    d.body.appendChild(script);
  }

  function connectSocket(loadInitial) {
    ensureSocketIo(function () {
      try {
        if (state.socket) { try { state.socket.disconnect(); } catch (e) {} }
        var url = getBase();
        var s = window.io(url, { transports: ['websocket', 'polling'] });
        state.socket = s;

        s.on('connect', function () {
          modalStatus.innerHTML = 'Socket connected';
          // join session room
          s.emit('join_session', state.sessionId);
        });
  s.on('session_joined', function () { modalStatus.innerHTML = 'Session joined'; if (loadInitial) { if (state.view === 'chats') loadChats(); else loadContacts(); } });
  s.on('authenticated', function () { modalStatus.innerHTML = 'Authenticated'; });
  s.on('ready', function (data) { state.isReady = true; state.phoneNumber = data && data.phoneNumber; modalStatus.innerHTML = 'Ready'; if (loadInitial) { if (state.view === 'chats') loadChats(); else loadContacts(); } });
        s.on('loading_screen', function (p, msg) { modalStatus.innerHTML = 'Loading ' + p + '% ' + (msg || ''); });
        s.on('disconnected', function (why) { state.isReady = false; toast('Disconnected: ' + why); });
        s.on('message', function (message) {
          // If current chat is open, append; otherwise refresh list
          if (state.currentChatId && (message.from === state.currentChatId || message.to === state.currentChatId)) {
            // Append message, but add a date separator if day changed vs last child
            var lastMsgTs = null;
            for (var i = messagesEl.children.length - 1; i >= 0; i--) {
              var node = messagesEl.children[i];
              if (node && node.className && node.className.indexOf('msg') !== -1) { break; }
              if (node && node.className && node.className.indexOf('date-sep') !== -1) { break; }
            }
            // Find last message node timestamp by caching is not trivial here; just insert separator based on current date vs today
            var needSep = false;
            if (messagesEl.lastChild && messagesEl.lastChild.className && messagesEl.lastChild.className.indexOf('msg') !== -1) {
              // No timestamp available from node; conservatively compare with now
              needSep = false; // keep simple
            }
            // Append separator based on last rendered message time if we track it; for now rely on full re-render after pagination
            messagesEl.appendChild(renderMessageBubble(message));
            messagesEl.scrollTop = messagesEl.scrollHeight;
          } else {
            if (state.view === 'chats') loadChats();
          }
        });
        s.on('message_ack', function (message, ack) {
          // message may contain id; ack status mapping similar to WhatsApp (0..3/4)
          try {
            var id = message && (message.id || message._id || message.key || message.msgId);
            if (!id) return;
            // find bubble
            var bubbles = messagesEl.getElementsByClassName('msg');
            for (var i=0;i<bubbles.length;i++) {
              var b = bubbles[i];
              if (b.getAttribute('data-id') === id) {
                // update class & ticks text
                var was = b.className;
                // remove previous ack state classes
                b.className = was.replace(/\b(pending|sent|delivered|read)\b/g,'').trim();
                var ticksEl = b.querySelector('.ticks');
                if (!ticksEl) {
                  // create if missing
                  var metaEl = b.querySelector('.meta');
                  ticksEl = d.createElement('span'); ticksEl.className='ticks'; metaEl.appendChild(ticksEl);
                }
                var txt2='';
                if (ack === 0 || ack === undefined) { txt2='✔'; b.className += ' pending'; }
                else if (ack === 1) { txt2='✔'; b.className += ' sent'; }
                else if (ack === 2) { txt2='✔✔'; b.className += ' delivered'; }
                else if (ack >= 3) { txt2='✔✔'; b.className += ' read'; }
                while (ticksEl.firstChild) ticksEl.removeChild(ticksEl.firstChild);
                ticksEl.appendChild(d.createTextNode(txt2));
                break;
              }
            }
          } catch (e) {}
        });
      } catch (e) { modalStatus.innerHTML = 'Socket error: ' + (e && e.message); }
    });
  }

  // Events
  el('btnConnection').addEventListener('click', function () { openModal(); });
  el('modalClose').addEventListener('click', function () { closeModal(); });
  // Save button removed: on Connect we persist if Remember checked
  // Single Connect button
  var btnConnect = el('btnConnect');
  if (btnConnect) {
    btnConnect.addEventListener('click', function(){
      state.serverUrl = inpServerUrl.value; state.sessionId = inpSessionId.value; state.apiKey = inpApiKey.value;
      if (!state.serverUrl || !state.sessionId || !state.apiKey) { modalStatus.innerHTML = 'Fill all fields'; return; }
      if (chkRemember && chkRemember.checked) { saveSettings(); }
      else { try { localStorage.removeItem(STORAGE_KEY); } catch (e) {} }
      closeModal();
      connectSocket(true);
    });
  }
  el('btnBack').addEventListener('click', function(){ chatView.classList.add('hidden'); listView.classList.remove('hidden'); state.currentChatId = null; document.body.classList.remove('chat-mode'); });
  el('tabChats').addEventListener('click', function(){ activateTab('chats'); });
  el('tabContacts').addEventListener('click', function(){ activateTab('contacts'); });

  itemsList.addEventListener('click', function (e) {
    var li = e.target;
    while (li && li.tagName !== 'LI') li = li.parentNode;
    if (!li) return;
    var id = li.getAttribute('data-id');
    var type = li.getAttribute('data-type');
    if (type === 'contacts') { // open chat with contact id
      showChat({ id: id, name: li.querySelector('.title').textContent, isGroup: id.indexOf('@g.us')>0 });
    } else {
      var found = null; for (var i=0;i<state.caches.chats.length;i++){ if (state.caches.chats[i].id===id){found=state.caches.chats[i]; break;} }
      showChat(found || { id: id, name: id });
    }
  });

  // Infinite scroll for list (chats/contacts)
  itemsList.addEventListener('scroll', function(){
    // Load more when scrolled within ~120px of bottom
    try {
      var nearBottom = itemsList.scrollTop + itemsList.clientHeight >= itemsList.scrollHeight - 120;
      if (!nearBottom) return;
      if (state.view === 'chats') { loadChats(); }
      else { loadContacts(); }
    } catch (e) {}
  });

  el('sendBtn').addEventListener('click', function(){
    var text = messageInput.value; if (!text) return; var to = state.currentChatId; var optimisticId = 'local-' + Date.now() + '-' + Math.random();
    // Optimistic render with pending ack
    messagesEl.appendChild(renderMessageBubble({ id: optimisticId, body: text, timestamp: Math.floor(Date.now()/1000), fromMe: true, ack: 0 })); messagesEl.scrollTop = messagesEl.scrollHeight;
    messageInput.value='';
    sendMessageApi(to, text, function (code, data) {
      if (code===200 && data) {
        // Replace optimistic id if server returns message id
        var realId = data.id || data.messageId || data.msgId || (data.message && data.message.id);
        if (realId) {
          var bubble = messagesEl.querySelector('[data-id="' + optimisticId + '"]');
          if (bubble) bubble.setAttribute('data-id', realId);
        }
      } else {
        // mark bubble as failed (optional visual)
        var bub = messagesEl.querySelector('[data-id="' + optimisticId + '"]');
        if (bub) { bub.className += ' failed'; }
      }
    });
  });

  // Pull-down detection for older messages
  var loadingOlder = false;
  messagesEl.addEventListener('scroll', function(){
    if (messagesEl.scrollTop === 0 && !loadingOlder && state.currentChatId) {
      if (noMoreHistory[state.currentChatId]) return; // already exhausted
      loadingOlder = true;
      // Mark hint as seen and remove if present
      try { localStorage.setItem(HINT_KEY, '1'); } catch (e) {}
      var existingHint = d.getElementById('pullHint');
      if (existingHint && existingHint.parentNode) existingHint.parentNode.removeChild(existingHint);
      var spinner = d.createElement('div'); spinner.className = 'spinner';
      var statusWrap = d.createElement('div'); statusWrap.className = 'history-status'; statusWrap.appendChild(spinner);
      var previousHeight = messagesEl.scrollHeight;
      var previousScrollFromBottom = previousHeight - messagesEl.scrollTop;
      // Increase limit
      chatLimits[state.currentChatId] = (chatLimits[state.currentChatId] || 50) + 20;
      getMessages(state.currentChatId, chatLimits[state.currentChatId], function(code, data){
        if (code===200 && data && data.messages) {
          var newCount = data.messages.length;
          // If server returned fewer than requested limit, mark end
          if (newCount < chatLimits[state.currentChatId]) { noMoreHistory[state.currentChatId] = true; }
          // Build optional top status (spinner or end)
          var topStatus = null;
          if (noMoreHistory[state.currentChatId]) {
            topStatus = d.createElement('div'); topStatus.className = 'history-status'; topStatus.appendChild(d.createTextNode('No more messages'));
          } else {
            topStatus = statusWrap; // show spinner briefly until rendered
          }
          renderMessages(data.messages, true, topStatus);
          var newHeight = messagesEl.scrollHeight;
          // Maintain relative position: scroll so user stays near where they were
          messagesEl.scrollTop = newHeight - previousScrollFromBottom;
          // If spinner was used and not end, remove after short delay
          if (!noMoreHistory[state.currentChatId]) {
            setTimeout(function(){ if (topStatus && topStatus.parentNode) { topStatus.parentNode.removeChild(topStatus); } }, 600);
          }
        } else if (code===503) { showReconnecting(); retry(function(){ loadingOlder=false; }); }
        loadingOlder = false;
      });
    }
  });

  // Modal logic
  function openModal() { modalOverlay.classList.remove('hidden'); modalStatus.innerHTML=''; }
  function closeModal() { modalOverlay.classList.add('hidden'); }

  // Init
  function init() {
    // Restore settings
    var saved = loadSettings();
    if (saved) { applySettings(saved); state.serverUrl = saved.serverUrl; state.sessionId = saved.sessionId; state.apiKey = saved.apiKey; }
    if (!saved || !saved.serverUrl || !saved.sessionId || !saved.apiKey) { openModal(); }
    else { connectSocket(true); }
    activateTab('chats');
  }

  // Basic search filter
  el('searchBox').addEventListener('input', function(){
    var q = this.value.toLowerCase();
    var els = itemsList.children;
    for (var i=0;i<els.length;i++){ var t = els[i].querySelector('.title'); var s = t ? t.textContent.toLowerCase() : ''; els[i].style.display = s.indexOf(q) >= 0 ? '' : 'none'; }
  });

  // Start
  init();
})();
