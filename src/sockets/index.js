'use strict';
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const config = require('../config');
const User = require('../models/User');
const Room = require('../models/Room');
const Message = require('../models/Message');
const Notification = require('../models/Notification');
const { notify, toDTO } = require('../services/notify');
const { sanitizeContent } = require('../utils/sanitize');
const log = require('../utils/logger');

// Allows `max` events per `windowMs` per socket.
function limiter(max, windowMs) {
  let hits = [];
  return () => {
    const now = Date.now();
    hits = hits.filter((t) => now - t < windowMs);
    if (hits.length >= max) return false;
    hits.push(now);
    return true;
  };
}

const validId = (v) => (typeof v === 'string' && mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v) ? v : null);
const safeAck = (ack) => (typeof ack === 'function' ? ack : () => {});

module.exports = function initSockets(io) {
  // userId -> Set(socketId); a user is online while at least one tab is connected.
  const online = new Map();

  // 1) Authenticate every connection: the JWT must be valid and the user must still exist.
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth && socket.handshake.auth.token;
      if (typeof token !== 'string' || !token) return next(new Error('unauthorized'));
      const payload = jwt.verify(token, config.jwtSecret);
      const user = await User.findById(payload.sub).select('username');
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = { id: String(user._id), username: user.username };
      socket.data.roomDocs = await Room.find({ members: user._id }).select('_id members');
      next();
    } catch (err) {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const { id: userId, username } = socket.data.user;
    const rooms = socket.data.roomDocs;
    delete socket.data.roomDocs;
    const allowMessage = limiter(20, 10000);
    const allowTyping = limiter(30, 10000);

    // 2) Join the personal channel and every room channel the user belongs to.
    socket.join(`user:${userId}`);
    rooms.forEach((r) => socket.join(`room:${r._id}`));

    // 3) Presence: tell peers this user is online (only on first connection) and send who is online now.
    const set = online.get(userId) || new Set();
    const wasOffline = set.size === 0;
    set.add(socket.id);
    online.set(userId, set);
    const peers = new Set(rooms.flatMap((r) => r.members.map(String)));
    socket.emit('presence:list', [...peers].filter((id) => online.has(id)));
    if (wasOffline) rooms.forEach((r) => socket.to(`room:${r._id}`).emit('presence:update', { userId, online: true }));

    // 4) Deliver notifications missed while offline.
    Notification.find({ user: userId, read: false })
      .sort({ createdAt: -1 })
      .limit(50)
      .then(async (items) => {
        const total = await Notification.countDocuments({ user: userId, read: false });
        if (items.length) socket.emit('notifications:missed', { items: items.map(toDTO), total });
      })
      .catch((err) => log.error('Failed to load missed notifications', { message: err.message }));

    // Join a room channel and receive the latest history.
    socket.on('room:join', async (payload, ack) => {
      ack = safeAck(ack);
      try {
        const roomId = validId(payload && payload.roomId);
        if (!roomId || !(await Room.exists({ _id: roomId, members: userId }))) return ack({ ok: false, error: 'Room not found' });
        socket.join(`room:${roomId}`);
        const limit = config.historyPageSize;
        const msgs = await Message.find({ room: roomId }).sort({ createdAt: -1 }).limit(limit).populate('sender', 'username');
        ack({
          ok: true,
          hasMore: msgs.length === limit,
          messages: msgs.reverse().map((m) => ({ id: String(m._id), room: roomId, sender: { id: String(m.sender._id), username: m.sender.username }, content: m.content, createdAt: m.createdAt })),
        });
      } catch (err) {
        log.error('room:join failed', { message: err.message });
        ack({ ok: false, error: 'Could not load history' });
      }
    });

    // Send, persist, broadcast and notify.
    socket.on('message:send', async (payload, ack) => {
      ack = safeAck(ack);
      try {
        const roomId = validId(payload && payload.roomId);
        const content = sanitizeContent(payload && payload.content);
        if (!roomId) return ack({ ok: false, error: 'Invalid room' });
        if (!content) return ack({ ok: false, error: 'Message is empty' });
        if (!allowMessage()) return ack({ ok: false, error: 'You are sending messages too fast' });
        const room = await Room.findOne({ _id: roomId, members: userId }).select('type name members');
        if (!room) return ack({ ok: false, error: 'Room not found' });

        const msg = await Message.create({ room: roomId, sender: userId, content });
        const dto = { id: String(msg._id), room: roomId, sender: { id: userId, username }, content, createdAt: msg.createdAt };
        io.to(`room:${roomId}`).emit('message:new', dto);

        const preview = content.length > 80 ? `${content.slice(0, 80)}…` : content;
        const where = room.type === 'group' ? ` in ${room.name}` : '';
        await notify(io, room.members.map(String).filter((id) => id !== userId), { type: 'message', room: roomId, text: `${username}${where}: ${preview}` });
        ack({ ok: true, id: dto.id });
      } catch (err) {
        log.error('message:send failed', { message: err.message });
        ack({ ok: false, error: 'Message could not be sent' });
      }
    });

    // Typing indicator (relayed, never stored).
    socket.on('typing', (payload) => {
      const roomId = validId(payload && payload.roomId);
      if (!roomId || !socket.rooms.has(`room:${roomId}`) || !allowTyping()) return;
      socket.to(`room:${roomId}`).emit('typing', { roomId, userId, username, isTyping: Boolean(payload.isTyping) });
    });

    // Mark a room as read: resets unread count and clears its notifications; syncs the user's other tabs.
    socket.on('room:read', async (payload, ack) => {
      ack = safeAck(ack);
      try {
        const roomId = validId(payload && payload.roomId);
        if (!roomId) return ack({ ok: false });
        const r = await Room.updateOne({ _id: roomId, members: userId }, { $set: { [`lastRead.${userId}`]: new Date() } });
        if (!r.matchedCount) return ack({ ok: false });
        await Notification.updateMany({ user: userId, room: roomId, read: false }, { $set: { read: true } });
        io.to(`user:${userId}`).emit('room:read', { roomId });
        ack({ ok: true });
      } catch (err) {
        log.error('room:read failed', { message: err.message });
        ack({ ok: false });
      }
    });

    socket.on('disconnecting', () => {
      const s = online.get(userId);
      if (s) {
        s.delete(socket.id);
        if (s.size === 0) {
          online.delete(userId);
          const lastSeen = new Date();
          User.updateOne({ _id: userId }, { $set: { lastSeen } }).catch(() => {});
          [...socket.rooms].filter((r) => r.startsWith('room:')).forEach((r) => {
            socket.to(r).emit('presence:update', { userId, online: false, lastSeen });
            socket.to(r).emit('typing', { roomId: r.slice(5), userId, username, isTyping: false });
          });
        }
      }
    });
  });
};
