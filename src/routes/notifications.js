'use strict';
const express = require('express');
const { z } = require('zod');
const Notification = require('../models/Notification');
const { toDTO } = require('../services/notify');
const { validate, objectId } = require('../middleware/validate');

const router = express.Router();

// GET /api/notifications -> latest 50 (read and unread) plus total unread
router.get('/', async (req, res, next) => {
  try {
    const [items, unread] = await Promise.all([
      Notification.find({ user: req.user.id }).sort({ createdAt: -1 }).limit(50),
      Notification.countDocuments({ user: req.user.id, read: false }),
    ]);
    res.json({ notifications: items.map(toDTO), unread });
  } catch (err) {
    next(err);
  }
});

// POST /api/notifications/read { roomId? } -> mark all (or one room's) notifications as read
router.post('/read', validate(z.object({ roomId: objectId.optional() })), async (req, res, next) => {
  try {
    const filter = { user: req.user.id, read: false };
    if (req.body.roomId) filter.room = req.body.roomId;
    const r = await Notification.updateMany(filter, { $set: { read: true } });
    req.app.get('io').to(`user:${req.user.id}`).emit('notifications:read', { roomId: req.body.roomId || null });
    res.json({ updated: r.modifiedCount });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
