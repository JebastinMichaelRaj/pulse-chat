'use strict';
const Notification = require('../models/Notification');

const toDTO = (n) => ({ id: String(n._id), type: n.type, room: n.room ? String(n.room) : null, text: n.text, read: n.read, createdAt: n.createdAt });

// Stores a notification for each user and pushes it in real time to any
// connected sockets. Offline users get it on reconnect (see sockets/index.js).
async function notify(io, userIds, { type, room, text }) {
  if (!userIds.length) return [];
  const docs = await Notification.insertMany(userIds.map((user) => ({ user, type, room, text: text.slice(0, 300) })));
  docs.forEach((d) => io.to(`user:${d.user}`).emit('notification:new', toDTO(d)));
  return docs;
}

module.exports = { notify, toDTO };
