'use strict';
const express = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const Room = require('../models/Room');
const Message = require('../models/Message');
const User = require('../models/User');
const config = require('../config');
const { validate, objectId } = require('../middleware/validate');
const { roomView, pushRoom, joinSockets, leaveSockets, findMemberRoom, sid } = require('../services/rooms');
const { notify } = require('../services/notify');

const router = express.Router();

const directSchema = z.object({ userId: objectId });
const groupSchema = z.object({
  name: z.string().trim().min(1, 'is required').max(40).transform((s) => s.replace(/<[^>]*>/g, '')),
  memberIds: z.array(objectId).min(1, 'add at least one member').max(49),
});
const addSchema = z.object({ userId: objectId });

const loadId = (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid room id' });
  next();
};

// GET /api/rooms -> my rooms with unread counts and last message
router.get('/', async (req, res, next) => {
  try {
    const rooms = await Room.find({ members: req.user.id });
    const views = await Promise.all(rooms.map((r) => roomView(r, req.user.id)));
    views.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    res.json({ rooms: views });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/direct { userId } -> get or create a one-to-one room
router.post('/direct', validate(directSchema), async (req, res, next) => {
  try {
    const me = req.user.id;
    const { userId } = req.body;
    if (userId === me) return res.status(400).json({ error: 'You cannot chat with yourself' });
    if (!(await User.exists({ _id: userId }))) return res.status(404).json({ error: 'User not found' });

    const directKey = [me, userId].sort().join(':');
    let room = await Room.findOne({ directKey });
    let created = false;
    if (!room) {
      try {
        const now = new Date();
        room = await Room.create({ type: 'direct', members: [me, userId], createdBy: me, directKey, lastRead: { [me]: now, [userId]: now } });
        created = true;
      } catch (err) {
        if (err.code !== 11000) throw err;
        room = await Room.findOne({ directKey }); // lost a creation race
      }
    }
    const io = req.app.get('io');
    if (created) {
      joinSockets(io, me, room._id);
      joinSockets(io, userId, room._id);
      await pushRoom(io, room, 'room:created', [me, userId]);
    }
    res.status(created ? 201 : 200).json({ room: await roomView(room, me) });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/group { name, memberIds }
router.post('/group', validate(groupSchema), async (req, res, next) => {
  try {
    const me = req.user.id;
    const ids = [...new Set([me, ...req.body.memberIds])];
    if (ids.length < 2) return res.status(400).json({ error: 'Add at least one other member' });
    if ((await User.countDocuments({ _id: { $in: ids } })) !== ids.length) return res.status(404).json({ error: 'One or more users were not found' });

    const now = new Date();
    const lastRead = Object.fromEntries(ids.map((id) => [id, now]));
    const room = await Room.create({ type: 'group', name: req.body.name, members: ids, createdBy: me, lastRead });
    const io = req.app.get('io');
    ids.forEach((id) => joinSockets(io, id, room._id));
    await pushRoom(io, room, 'room:created', ids);
    const others = ids.filter((id) => id !== me);
    await notify(io, others, { type: 'room', room: room._id, text: `${req.user.username} added you to the group "${room.name}"` });
    res.status(201).json({ room: await roomView(room, me) });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/:id/members { userId } -> any member can add someone to a group
router.post('/:id/members', loadId, validate(addSchema), async (req, res, next) => {
  try {
    const room = await findMemberRoom(req.params.id, req.user.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (room.type !== 'group') return res.status(400).json({ error: 'Members can only be added to groups' });
    const { userId } = req.body;
    if (room.members.some((m) => String(m) === userId)) return res.status(409).json({ error: 'Already a member' });
    const target = await User.findById(userId).select('username');
    if (!target) return res.status(404).json({ error: 'User not found' });

    const existing = room.members.map(String);
    room.members.push(userId);
    room.lastRead.set(userId, new Date());
    await room.save();

    const io = req.app.get('io');
    joinSockets(io, userId, room._id);
    await pushRoom(io, room, 'room:created', [userId]);
    await pushRoom(io, room, 'room:updated', existing);
    await notify(io, [userId], { type: 'room', room: room._id, text: `${req.user.username} added you to the group "${room.name}"` });
    await notify(io, existing.filter((id) => id !== req.user.id), { type: 'room', room: room._id, text: `${target.username} joined "${room.name}"` });
    res.json({ room: await roomView(room, req.user.id) });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/:id/leave -> leave a group
router.post('/:id/leave', loadId, async (req, res, next) => {
  try {
    const room = await findMemberRoom(req.params.id, req.user.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (room.type !== 'group') return res.status(400).json({ error: 'You can only leave groups' });

    const io = req.app.get('io');
    room.members = room.members.filter((m) => String(m) !== req.user.id);
    room.lastRead.delete(req.user.id);
    leaveSockets(io, req.user.id, room._id);
    io.to(`user:${req.user.id}`).emit('room:removed', { id: sid(room) });
    if (room.members.length === 0) {
      await Promise.all([Message.deleteMany({ room: room._id }), Room.deleteOne({ _id: room._id })]);
      return res.json({ ok: true });
    }
    await room.save();
    const remaining = room.members.map(String);
    await pushRoom(io, room, 'room:updated', remaining);
    await notify(io, remaining, { type: 'room', room: room._id, text: `${req.user.username} left "${room.name}"` });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/rooms/:id/messages?before=<ISO date>&limit=50 -> older history (ascending order)
router.get('/:id/messages', loadId, async (req, res, next) => {
  try {
    if (!(await findMemberRoom(req.params.id, req.user.id))) return res.status(404).json({ error: 'Room not found' });
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || config.historyPageSize, 1), 100);
    const filter = { room: req.params.id };
    if (req.query.before) {
      const d = new Date(String(req.query.before));
      if (Number.isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid "before" date' });
      filter.createdAt = { $lt: d };
    }
    const msgs = await Message.find(filter).sort({ createdAt: -1 }).limit(limit).populate('sender', 'username');
    res.json({
      hasMore: msgs.length === limit,
      messages: msgs.reverse().map((m) => ({ id: sid(m), room: String(m.room), sender: { id: sid(m.sender), username: m.sender.username }, content: m.content, createdAt: m.createdAt })),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
