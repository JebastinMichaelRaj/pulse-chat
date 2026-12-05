'use strict';
// Minimal JSON logger. Callers pass only safe, non-sensitive metadata
// (never passwords, tokens, or message bodies).
const write = (level, msg, meta = {}) => {
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...meta });
  (level === 'error' ? console.error : console.log)(line);
};

module.exports = {
  info: (m, meta) => write('info', m, meta),
  warn: (m, meta) => write('warn', m, meta),
  error: (m, meta) => write('error', m, meta),
};
