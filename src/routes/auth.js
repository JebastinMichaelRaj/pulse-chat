'use strict';
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const config = require('../config');
const User = require('../models/User');
const requireAuth = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const log = require('../utils/logger');

const router = express.Router();

const limiter = rateLimit({
  windowMs: config.authRateLimitWindowMin * 60 * 1000,
  limit: config.authRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again later.' },
});

const registerSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,20}$/, '3-20 characters: letters, numbers, underscore'),
  // bcrypt only uses the first 72 bytes, so cap there.
  password: z.string().min(8, 'must be at least 8 characters').max(72, 'must be at most 72 characters'),
});
const loginSchema = z.object({ username: z.string().trim().toLowerCase().max(20), password: z.string().max(72) });

const sign = (user) => jwt.sign({ sub: String(user._id), username: user.username }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
const publicUser = (u) => ({ id: String(u._id), username: u.username });

// Hash compared against when the user does not exist, so response time doesn't reveal valid usernames.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.bcryptRounds);

router.post('/register', limiter, validate(registerSchema), async (req, res, next) => {
  try {
    const { username, password } = req.body;
    const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
    const user = await User.create({ username, passwordHash });
    log.info('User registered', { userId: String(user._id) });
    res.status(201).json({ token: sign(user), user: publicUser(user) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Username is already taken' });
    next(err);
  }
});

router.post('/login', limiter, validate(loginSchema), async (req, res, next) => {
  try {
    const { username, password } = req.body;
    const user = await User.findOne({ username }).select('+passwordHash');
    const ok = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !ok) return res.status(401).json({ error: 'Incorrect username or password' });
    res.json({ token: sign(user), user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

module.exports = router;
