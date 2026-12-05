'use strict';
const { Schema, model } = require('mongoose');

const userSchema = new Schema(
  {
    username: { type: String, required: true, unique: true, trim: true, lowercase: true, match: /^[a-z0-9_]{3,20}$/ },
    passwordHash: { type: String, required: true, select: false },
    lastSeen: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = model('User', userSchema);
