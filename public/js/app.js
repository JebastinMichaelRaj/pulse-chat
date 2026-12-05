(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const state = {
    token: localStorage.getItem('pulse_token'),
    user: null,
    socket: null,
    rooms: new Map(),
    messages: new Map(), // roomId -> { list, hasMore }
    activeId: null,
    online: new Set(),
    typing: new Map(), // roomId -> Map(userId -> { username, timer })
    notifications: [],
    mode: 'login',
    modal: null,
    selected: new Map(),
    firstConnect: true,
  };

  // ---------- helpers ----------
  const initials = (n) => (n || '?').slice(0, 2).toUpperCase();
  const fmtTime = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dayKey = (d) => new Date(d).toDateString();
  function dayLabel(d) {
    const dt = new Date(d), today = new Date(), y = new Date();
    y.setDate(today.getDate() - 1);
    if (dt.toDateString() === today.toDateString()) return 'Today';
    if (dt.toDateString() === y.toDateString()) return 'Yesterday';
    return dt.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); });
    kids.forEach((k) => k && n.append(k));
    return n;
  }
  function toast(text, opts = {}) {
    const t = el('div', { class: `toast${opts.error ? ' error' : ''}`, text });
    t.addEventListener('click', () => { t.remove(); if (opts.onClick) opts.onClick(); });
    $('#toasts').append(t);
    setTimeout(() => t.remove(), opts.error ? 6000 : 4500);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    let res;
    try {
      res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new Error('Cannot reach the server. Check your connection.');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.user) { logout(); throw new Error('Your session expired. Sign in again.'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  }

  // ---------- auth ----------
  function setMode(mode) {
    state.mode = mode;
    $('#tab-login').setAttribute('aria-selected', mode === 'login');
    $('#tab-register').setAttribute('aria-selected', mode === 'register');
    $('#auth-submit').textContent = mode === 'login' ? 'Sign in' : 'Create account';
    $('#auth-password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    $('#auth-error').textContent = '';
  }
  $('#tab-login').addEventListener('click', () => setMode('login'));
  $('#tab-register').addEventListener('click', () => setMode('register'));
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#auth-submit');
    btn.disabled = true;
    $('#auth-error').textContent = '';
    try {
      const data = await api(`/auth/${state.mode}`, { method: 'POST', body: { username: $('#auth-username').value, password: $('#auth-password').value } });
      state.token = data.token;
      localStorage.setItem('pulse_token', data.token);
      $('#auth-password').value = '';
      await start(data.user);
    } catch (err) {
      $('#auth-error').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  function logout() {
    localStorage.removeItem('pulse_token');
    if (state.socket) state.socket.disconnect();
    Object.assign(state, { token: null, user: null, socket: null, activeId: null, firstConnect: true });
    state.rooms.clear(); state.messages.clear(); state.online.clear(); state.typing.clear(); state.notifications = [];
    $('#app-view').hidden = true; $('#auth-view').hidden = false; $('#conn-banner').hidden = true;
    $('#notif-panel').hidden = true; document.title = 'Pulse Chat';
  }
  $('#logout-btn').addEventListener('click', logout);

  // ---------- bootstrap ----------
  async function start(user) {
    state.user = user;
    $('#auth-view').hidden = true; $('#app-view').hidden = false;
    $('#me-name').textContent = user.username;
    $('#me-avatar').textContent = initials(user.username);
    setConn('connecting');
    try {
      const [r, n] = await Promise.all([api('/rooms'), api('/notifications')]);
      r.rooms.forEach((room) => state.rooms.set(room.id, room));
      state.notifications = n.notifications;
    } catch (err) { toast(err.message, { error: true }); }
    renderRooms(); renderNotifications();
    connectSocket();
  }

  function connectSocket() {
    const socket = io({ auth: { token: state.token }, reconnectionDelayMax: 5000 });
    state.socket = socket;

    socket.on('connect', () => {
      setConn('online');
      if (!state.firstConnect && state.activeId) loadHistory(state.activeId); // resync after a drop
      state.firstConnect = false;
    });
    socket.on('disconnect', (reason) => {
      setConn('offline');
      if (reason === 'io server disconnect') socket.connect();
    });
    socket.on('connect_error', (err) => {
      if (err.message === 'unauthorized') { logout(); $('#auth-error').textContent = 'Your session expired. Sign in again.'; return; }
      setConn('offline');
    });
    socket.io.on('reconnect_attempt', () => setConn('connecting'));

    socket.on('presence:list', (ids) => { state.online = new Set(ids); renderRooms(); renderHeader(); });
    socket.on('presence:update', ({ userId, online }) => {
      online ? state.online.add(userId) : state.online.delete(userId);
      renderRooms(); renderHeader();
    });
    socket.on('typing', ({ roomId, userId, username, isTyping }) => setTyping(roomId, userId, username, isTyping));
    socket.on('message:new', onMessage);
    socket.on('room:created', (room) => { addOnline(room); state.rooms.set(room.id, room); renderRooms(); });
    socket.on('room:updated', (room) => { addOnline(room); state.rooms.set(room.id, { ...room, unread: state.rooms.get(room.id)?.unread ?? room.unread }); renderRooms(); renderHeader(); });
    socket.on('room:removed', ({ id }) => {
      state.rooms.delete(id); state.messages.delete(id);
      if (state.activeId === id) closeChat();
      renderRooms();
    });
    socket.on('room:read', ({ roomId }) => { const r = state.rooms.get(roomId); if (r) { r.unread = 0; renderRooms(); } });
    socket.on('notification:new', (n) => {
      state.notifications.unshift(n);
      renderNotifications();
      const viewing = n.room === state.activeId && !document.hidden;
      if (!viewing) toast(n.text, { onClick: () => n.room && openRoom(n.room) });
    });
    socket.on('notifications:missed', ({ items, total }) => {
      const known = new Set(state.notifications.map((n) => n.id));
      items.filter((n) => !known.has(n.id)).forEach((n) => state.notifications.push(n));
      state.notifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      renderNotifications();
      toast(`You have ${total} unread notification${total === 1 ? '' : 's'}`, { onClick: toggleNotifs });
    });
    socket.on('notifications:read', ({ roomId }) => {
      state.notifications.forEach((n) => { if (!roomId || n.room === roomId) n.read = true; });
      renderNotifications();
    });
  }
  const addOnline = (room) => (room.onlineIds || []).forEach((id) => state.online.add(id));

  function setConn(status) {
    const pill = $('#conn-pill'), banner = $('#conn-banner');
    pill.className = `pill ${status}`;
    pill.textContent = { online: 'Connected', offline: 'Disconnected', connecting: 'Connecting…' }[status];
    banner.hidden = status === 'online';
    banner.className = `conn-banner${status === 'offline' ? ' error' : ''}`;
    banner.textContent = status === 'offline' ? 'Connection lost. Messages can’t be sent until you reconnect.' : 'Reconnecting…';
    $('#send-btn').disabled = status !== 'online';
  }

  // ---------- rooms ----------
  const otherMember = (room) => room.members.find((m) => m.id !== state.user.id);
  const isOnline = (room) => (room.type === 'direct' ? Boolean(otherMember(room) && state.online.has(otherMember(room).id)) : false);

  function renderRooms() {
    const filter = $('#room-filter').value.trim().toLowerCase();
    const list = $('#room-list');
    list.replaceChildren();
    const rooms = [...state.rooms.values()].filter((r) => r.name.toLowerCase().includes(filter)).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    $('#room-empty').hidden = state.rooms.size > 0;
    rooms.forEach((r) => {
      const av = el('span', { class: `avatar${r.type === 'group' ? ' group' : ''}`, text: initials(r.name) });
      if (isOnline(r)) av.append(el('span', { class: 'dot', title: 'Online' }));
      const last = r.lastMessage;
      const preview = last ? `${last.sender === state.user.username ? 'You: ' : r.type === 'group' && last.sender ? `${last.sender}: ` : ''}${last.content}` : 'No messages yet';
      const li = el('li', { class: `room${r.id === state.activeId ? ' active' : ''}${r.unread ? ' unread' : ''}`, tabindex: '0', role: 'button' },
        av,
        el('div', { class: 'meta' },
          el('div', { class: 'row' }, el('span', { class: 'name', text: r.name }), el('span', { class: 'time', text: last ? fmtTime(last.createdAt) : '' })),
          el('div', { class: 'row2' }, el('span', { class: 'preview', text: preview }), r.unread ? el('span', { class: 'badge', text: r.unread > 99 ? '99+' : String(r.unread) }) : null)));
      li.addEventListener('click', () => openRoom(r.id));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') openRoom(r.id); });
      list.append(li);
    });
    const total = [...state.rooms.values()].reduce((s, r) => s + (r.unread || 0), 0);
    document.title = total ? `(${total}) Pulse Chat` : 'Pulse Chat';
  }
  $('#room-filter').addEventListener('input', renderRooms);

  function renderHeader() {
    const r = state.rooms.get(state.activeId);
    if (!r) return;
    $('#chat-name').textContent = r.name;
    const av = $('#chat-avatar');
    av.textContent = initials(r.name);
    av.className = `avatar${r.type === 'group' ? ' group' : ''}`;
    $('#add-member-btn').hidden = r.type !== 'group';
    $('#leave-btn').hidden = r.type !== 'group';
    renderStatus();
  }
  function renderStatus() {
    const r = state.rooms.get(state.activeId);
    if (!r) return;
    const typers = [...(state.typing.get(r.id)?.values() || [])].map((t) => t.username);
    $('#typing').textContent = typers.length ? (typers.length === 1 ? `${typers[0]} is typing…` : `${typers.join(', ')} are typing…`) : '';
    if (r.type === 'direct') $('#chat-status').textContent = isOnline(r) ? 'Online' : 'Offline';
    else $('#chat-status').textContent = `${r.members.length} members, ${r.members.filter((m) => state.online.has(m.id)).length} online`;
  }

  async function openRoom(id) {
    if (!state.rooms.has(id)) return;
    state.activeId = id;
    $('#chat-empty').hidden = true; $('#chat-panel').hidden = false;
    $('#app-view').classList.add('show-chat');
    $('#notif-panel').hidden = true;
    renderHeader(); renderRooms();
    $('#messages').replaceChildren();
    await loadHistory(id);
    $('#composer-input').focus();
  }
  function closeChat() {
    state.activeId = null;
    $('#chat-panel').hidden = true; $('#chat-empty').hidden = false;
    $('#app-view').classList.remove('show-chat');
    renderRooms();
  }
  $('#back-btn').addEventListener('click', closeChat);

  function loadHistory(roomId) {
    return new Promise((resolve) => {
      state.socket.timeout(8000).emit('room:join', { roomId }, (err, res) => {
        if (err || !res || !res.ok) { toast((res && res.error) || 'Could not load messages', { error: true }); return resolve(); }
        state.messages.set(roomId, { list: res.messages, hasMore: res.hasMore });
        if (roomId === state.activeId) { renderMessages(true); markRead(roomId); }
        resolve();
      });
    });
  }

  function markRead(roomId) {
    const r = state.rooms.get(roomId);
    if (!r || document.hidden) return;
    if (r.unread || state.notifications.some((n) => n.room === roomId && !n.read)) {
      r.unread = 0;
      state.socket.emit('room:read', { roomId });
      renderRooms();
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.activeId) markRead(state.activeId); });

  // ---------- messages ----------
  function renderMessages(scrollToEnd) {
    const box = $('#messages');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const data = state.messages.get(state.activeId);
    box.replaceChildren();
    if (!data) return;
    if (data.hasMore) {
      const b = el('button', { class: 'btn ghost small older', text: 'Load older messages' });
      b.addEventListener('click', loadOlder);
      box.append(b);
    }
    if (!data.list.length) box.append(el('p', { class: 'muted', text: 'No messages yet. Say hello.', style: 'text-align:center;margin:auto' }));
    let lastDay = null;
    data.list.forEach((m) => {
      if (dayKey(m.createdAt) !== lastDay) { lastDay = dayKey(m.createdAt); box.append(el('div', { class: 'day', text: dayLabel(m.createdAt) })); }
      const mine = m.sender.id === state.user.id;
      const room = state.rooms.get(state.activeId);
      const node = el('div', { class: `msg${mine ? ' mine' : ''}` },
        !mine && room.type === 'group' ? el('div', { class: 'who', text: m.sender.username }) : null,
        el('div', { class: 'body', text: m.content }),
        el('time', { datetime: new Date(m.createdAt).toISOString(), text: fmtTime(m.createdAt) }));
      box.append(node);
    });
    if (scrollToEnd || atBottom) box.scrollTop = box.scrollHeight;
  }

  async function loadOlder() {
    const data = state.messages.get(state.activeId);
    if (!data || !data.list.length) return;
    try {
      const res = await api(`/rooms/${state.activeId}/messages?before=${encodeURIComponent(data.list[0].createdAt)}`);
      const box = $('#messages'), prev = box.scrollHeight;
      data.list = [...res.messages, ...data.list];
      data.hasMore = res.hasMore;
      renderMessages(false);
      box.scrollTop = box.scrollHeight - prev;
    } catch (err) { toast(err.message, { error: true }); }
  }

  function onMessage(m) {
    const room = state.rooms.get(m.room);
    if (!room) return;
    const data = state.messages.get(m.room);
    if (data && !data.list.some((x) => x.id === m.id)) data.list.push(m);
    room.lastMessage = { content: m.content, sender: m.sender.username, createdAt: m.createdAt };
    room.updatedAt = m.createdAt;
    setTyping(m.room, m.sender.id, m.sender.username, false);
    const mine = m.sender.id === state.user.id;
    if (m.room === state.activeId) {
      renderMessages(mine);
      if (!mine) { if (document.hidden) room.unread = (room.unread || 0) + 1; else markRead(m.room); }
    } else if (!mine) room.unread = (room.unread || 0) + 1;
    renderRooms();
  }

  const input = $('#composer-input');
  function send() {
    const content = input.value.trim();
    if (!content || !state.activeId) return;
    if (!state.socket || !state.socket.connected) return toast('You are offline. Reconnect to send messages.', { error: true });
    state.socket.timeout(8000).emit('message:send', { roomId: state.activeId, content }, (err, res) => {
      if (err || !res || !res.ok) toast((res && res.error) || 'Message not delivered. Try again.', { error: true });
    });
    input.value = ''; autosize(); stopTyping();
  }
  $('#composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; };

  // typing: emit "start" at most every 2s while typing, "stop" after 2s idle
  let typingTimer = null, lastTypingSent = 0;
  input.addEventListener('input', () => {
    autosize();
    if (!state.activeId || !input.value) return stopTyping();
    const now = Date.now();
    if (now - lastTypingSent > 2000) { state.socket.emit('typing', { roomId: state.activeId, isTyping: true }); lastTypingSent = now; }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(stopTyping, 2000);
  });
  function stopTyping() {
    clearTimeout(typingTimer);
    if (lastTypingSent && state.activeId && state.socket) state.socket.emit('typing', { roomId: state.activeId, isTyping: false });
    lastTypingSent = 0;
  }
  function setTyping(roomId, userId, username, isTyping) {
    let m = state.typing.get(roomId);
    if (!m) state.typing.set(roomId, (m = new Map()));
    if (m.has(userId)) clearTimeout(m.get(userId).timer);
    if (isTyping) m.set(userId, { username, timer: setTimeout(() => { m.delete(userId); renderStatus(); }, 4000) });
    else m.delete(userId);
    if (roomId === state.activeId) renderStatus();
  }

  // ---------- notifications ----------
  function renderNotifications() {
    const unread = state.notifications.filter((n) => !n.read).length;
    const badge = $('#bell-badge');
    badge.hidden = !unread; badge.textContent = unread > 99 ? '99+' : String(unread);
    const ul = $('#notif-list');
    ul.replaceChildren();
    $('#notif-empty').hidden = state.notifications.length > 0;
    state.notifications.slice(0, 50).forEach((n) => {
      const li = el('li', { class: n.read ? '' : 'unread' }, el('span', { text: n.text }), el('small', { text: `${dayLabel(n.createdAt)}, ${fmtTime(n.createdAt)}` }));
      li.addEventListener('click', () => { if (n.room) openRoom(n.room); });
      ul.append(li);
    });
  }
  function toggleNotifs() { $('#notif-panel').hidden = !$('#notif-panel').hidden; }
  $('#bell-btn').addEventListener('click', toggleNotifs);
  $('#notif-read').addEventListener('click', async () => {
    try { await api('/notifications/read', { method: 'POST', body: {} }); state.notifications.forEach((n) => { n.read = true; }); renderNotifications(); }
    catch (err) { toast(err.message, { error: true }); }
  });

  // ---------- modal: new chat / new group / add member ----------
  let searchTimer = null;
  function openModal(mode) {
    state.modal = mode; state.selected.clear();
    $('#modal-title').textContent = { direct: 'Start a new chat', group: 'Create a group', add: 'Add a member' }[mode];
    $('#modal-name').hidden = mode !== 'group'; $('#modal-name').value = '';
    $('#modal-ok').hidden = mode !== 'group';
    $('#modal-search').value = ''; $('#modal-error').textContent = '';
    $('#modal').hidden = false;
    renderChips(); search();
    ($('#modal-name').hidden ? $('#modal-search') : $('#modal-name')).focus();
  }
  const closeModal = () => { $('#modal').hidden = true; state.modal = null; };
  function renderChips() {
    const box = $('#modal-chips');
    box.replaceChildren();
    state.selected.forEach((name, id) => {
      const b = el('button', { type: 'button', 'aria-label': `Remove ${name}`, text: '×' });
      b.addEventListener('click', () => { state.selected.delete(id); renderChips(); });
      box.append(el('span', { class: 'chip', text: name }, b));
    });
  }
  async function search() {
    try {
      const { users } = await api(`/users?q=${encodeURIComponent($('#modal-search').value.trim())}`);
      const existing = state.modal === 'add' ? new Set(state.rooms.get(state.activeId).members.map((m) => m.id)) : new Set();
      const ul = $('#modal-results');
      ul.replaceChildren();
      users.filter((u) => !existing.has(u.id)).forEach((u) => {
        const li = el('li', { text: u.username, tabindex: '0' });
        li.addEventListener('click', () => pick(u));
        li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(u); });
        ul.append(li);
      });
      if (!ul.children.length) ul.append(el('li', { class: 'muted', text: 'No people found' }));
    } catch (err) { $('#modal-error').textContent = err.message; }
  }
  async function pick(u) {
    $('#modal-error').textContent = '';
    try {
      if (state.modal === 'group') { state.selected.set(u.id, u.username); renderChips(); return; }
      if (state.modal === 'direct') {
        const { room } = await api('/rooms/direct', { method: 'POST', body: { userId: u.id } });
        state.rooms.set(room.id, room); closeModal(); renderRooms(); openRoom(room.id);
      } else {
        const { room } = await api(`/rooms/${state.activeId}/members`, { method: 'POST', body: { userId: u.id } });
        state.rooms.set(room.id, { ...room, unread: 0 }); closeModal(); renderHeader(); renderRooms();
        toast(`${u.username} added to ${room.name}`);
      }
    } catch (err) { $('#modal-error').textContent = err.message; }
  }
  $('#modal-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 250); });
  $('#modal-ok').addEventListener('click', async () => {
    try {
      const { room } = await api('/rooms/group', { method: 'POST', body: { name: $('#modal-name').value, memberIds: [...state.selected.keys()] } });
      state.rooms.set(room.id, room); closeModal(); renderRooms(); openRoom(room.id);
    } catch (err) { $('#modal-error').textContent = err.message; }
  });
  $('#modal-cancel').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); $('#notif-panel').hidden = true; } });
  $('#new-chat-btn').addEventListener('click', () => openModal('direct'));
  $('#new-group-btn').addEventListener('click', () => openModal('group'));
  $('#add-member-btn').addEventListener('click', () => openModal('add'));
  $('#leave-btn').addEventListener('click', async () => {
    const r = state.rooms.get(state.activeId);
    if (!r || !window.confirm(`Leave "${r.name}"?`)) return;
    try { await api(`/rooms/${r.id}/leave`, { method: 'POST' }); } catch (err) { toast(err.message, { error: true }); }
  });

  // ---------- init ----------
  (async () => {
    setMode('login');
    if (!state.token) { $('#auth-view').hidden = false; return; }
    try {
      const { user } = await api('/auth/me');
      state.user = null; // api() treats 401 as session expiry only when a user is set
      await start(user);
    } catch {
      localStorage.removeItem('pulse_token'); state.token = null; $('#auth-view').hidden = false;
    }
  })();
})();
