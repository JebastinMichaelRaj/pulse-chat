'use strict';
const Room = require('../models/Room');
const Message = require('../models/Message');

const sid = (v) => String(v._id ?? v);

// Builds the per-viewer JSON representation of a room (name of a direct chat
// is the other person's username, unread count depends on the viewer).
async function roomView(room, userId) {
  await room.populate('members', 'username');
  const lastRead = (room.lastRead && room.lastRead.get(String(userId))) || new Date(0);
  const [unread, last] = await Promise.all([
    Message.countDocuments({ room: room._id, sender: { $ne: userId }, createdAt: { $gt: lastRead } }),
    Message.findOne({ room: room._id }).sort({ createdAt: -1 }).populate('sender', 'username'),
  ]);
  const other = room.members.find((m) => sid(m) !== String(userId));
  return {
    id: sid(room),
    type: room.type,
    name: room.type === 'direct' ? (other ? other.username : 'Deleted user') : room.name,
    members: room.members.map((m) => ({ id: sid(m), username: m.username })),
    createdBy: sid(room.createdBy),
    unread,
    lastMessage: last ? { content: last.content, sender: last.sender ? last.sender.username : null, createdAt: last.createdAt } : null,
    updatedAt: last ? last.createdAt : room.createdAt,
  };
}

// Pushes a room payload (with per-user view + who is online) to users' personal channels.
async function pushRoom(io, room, event, userIds) {
  await room.populate('members', 'username');
  const onlineIds = [];
  for (const m of room.members) {
    const sockets = await io.in(`user:${sid(m)}`).fetchSockets();
    if (sockets.length) onlineIds.push(sid(m));
  }
  await Promise.all(
    userIds.map(async (uid) => {
      const view = await roomView(room, uid);
      io.to(`user:${uid}`).emit(event, { ...view, onlineIds });
    })
  );
}

const joinSockets = (io, userId, roomId) => io.in(`user:${userId}`).socketsJoin(`room:${roomId}`);
const leaveSockets = (io, userId, roomId) => io.in(`user:${userId}`).socketsLeave(`room:${roomId}`);

const findMemberRoom = (roomId, userId) => Room.findOne({ _id: roomId, members: userId });

module.exports = { roomView, pushRoom, joinSockets, leaveSockets, findMemberRoom, sid };
