'use strict';
require('dotenv').config();

const missing = ['MONGODB_URI', 'JWT_SECRET'].filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(', ')}. Copy .env.example to .env and fill them in.`);
  process.exit(1);
}
if (process.env.JWT_SECRET.length < 16) {
  console.error('JWT_SECRET must be at least 16 characters long.');
  process.exit(1);
}

const int = (v, d) => (Number.isInteger(parseInt(v, 10)) ? parseInt(v, 10) : d);

module.exports = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: int(process.env.PORT, 3000),
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  bcryptRounds: int(process.env.BCRYPT_ROUNDS, 12),
  corsOrigins: (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: process.env.TRUST_PROXY === '1',
  authRateLimitMax: int(process.env.AUTH_RATE_LIMIT_MAX, 20),
  authRateLimitWindowMin: int(process.env.AUTH_RATE_LIMIT_WINDOW_MIN, 15),
  historyPageSize: 50,
  maxMessageLength: 2000,
};
