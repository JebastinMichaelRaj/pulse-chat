'use strict';
const { Schema, model } = require('mongoose');

const roomSchema = new Schema(
  {
    type: { type: String, enum: ['direct', 'group'], required: true },
    name: { type: String, trim: true, maxlength: 40 },
    members: [{ type: Schema.Types.ObjectId, ref: 'User', required: true }],
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Sorted "idA:idB" key; the unique index guarantees one direct room per pair.
    directKey: { type: String, unique: true, sparse: true },
    // userId -> time of last read; unread = messages newer than this.
    lastRead: { type: Map, of: Date, default: {} },
  },
  { timestamps: true }
);

roomSchema.index({ members: 1 });

module.exports = model('Room', roomSchema);
