'use strict';
const http = require('http');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const mongoose = require('mongoose');
const { Server } = require('socket.io');

const config = require('./config');
const connectDB = require('./config/db');
const log = require('./utils/logger');
const requireAuth = require('./middleware/auth');
const { notFound, errorHandler } = require('./middleware/errors');
const initSockets = require('./sockets');

async function main() {
  await connectDB();

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { ...helmet.contentSecurityPolicy.getDefaultDirectives(), 'connect-src': ["'self'", 'ws:', 'wss:'] },
      },
    })
  );
  if (config.corsOrigins.length) app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '10kb' }));

  // Request log: method, path and status only (no bodies, headers or query strings).
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api')) log.info('request', { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start });
    });
    next();
  });

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: config.corsOrigins.length ? { origin: config.corsOrigins } : undefined,
    maxHttpBufferSize: 1e5,
  });
  app.set('io', io);

  app.get('/api/health', (req, res) => res.json({ status: 'ok', db: mongoose.connection.readyState === 1 }));
  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/users', requireAuth, require('./routes/users'));
  app.use('/api/rooms', requireAuth, require('./routes/rooms'));
  app.use('/api/notifications', requireAuth, require('./routes/notifications'));
  app.use('/api', notFound);

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use(errorHandler);

  initSockets(io);

  server.listen(config.port, () => log.info('Server listening', { port: config.port, env: config.nodeEnv }));

  const shutdown = (signal) => {
    log.info('Shutting down', { signal });
    io.close(() => mongoose.disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 8000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (err) => log.error('Unhandled rejection', { message: err && err.message }));

main().catch((err) => {
  log.error('Failed to start server', { message: err.message });
  process.exit(1);
});
