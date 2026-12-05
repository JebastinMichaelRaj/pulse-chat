'use strict';
const mongoose = require('mongoose');
const config = require('./index');
const log = require('../utils/logger');

async function connectDB() {
  mongoose.set('strictQuery', true);
  mongoose.connection.on('disconnected', () => log.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => log.info('MongoDB reconnected'));
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
  log.info('MongoDB connected');
}

module.exports = connectDB;
