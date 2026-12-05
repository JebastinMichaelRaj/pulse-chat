'use strict';
const express = require('express');
const User = require('../models/User');
const { escapeRegex } = require('../utils/sanitize');

const router = express.Router();

// GET /api/users?q=ali  -> up to 10 users whose username starts with q (excludes the caller)
router.get('/', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 20);
    const filter = { _id: { $ne: req.user.id } };
    if (q) filter.username = { $regex: `^${escapeRegex(q)}` };
    const users = await User.find(filter).sort({ username: 1 }).limit(10).select('username');
    res.json({ users: users.map((u) => ({ id: String(u._id), username: u.username })) });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
