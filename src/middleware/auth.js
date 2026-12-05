'use strict';
const jwt = require('jsonwebtoken');
const config = require('../config');
const User = require('../models/User');

// Verifies "Authorization: Bearer <jwt>" and attaches req.user = { id, username }.
module.exports = async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    const payload = jwt.verify(token, config.jwtSecret);
    const user = await User.findById(payload.sub).select('username');
    if (!user) return res.status(401).json({ error: 'Invalid session' });
    req.user = { id: String(user._id), username: user.username };
    next();
  } catch (err) {
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    next(err);
  }
};
