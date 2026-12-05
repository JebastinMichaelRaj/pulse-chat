'use strict';
const log = require('../utils/logger');

const notFound = (req, res) => res.status(404).json({ error: 'Not found' });

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
  log.error('Unhandled request error', { path: req.path, name: err.name, message: err.message });
  res.status(500).json({ error: 'Internal server error' });
};

module.exports = { notFound, errorHandler };
