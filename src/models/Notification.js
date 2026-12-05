'use strict';
const { Schema, model } = require('mongoose');

const notificationSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, enum: ['message', 'room'], required: true },
  room: { type: Schema.Types.ObjectId, ref: 'Room' },
  text: { type: String, required: true, maxlength: 300 },
  read: { type: Boolean, default: false },
  // Notifications expire automatically after 30 days.
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

notificationSchema.index({ user: 1, read: 1, createdAt: -1 });

module.exports = model('Notification', notificationSchema);
