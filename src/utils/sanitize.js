'use strict';
const config = require('../config');

// Strips control characters and HTML tags, collapses excessive blank lines,
// trims and caps length. The client renders with textContent, so output is
// also safe against XSS even if a tag-like string slips through.
function sanitizeContent(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, config.maxMessageLength);
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { sanitizeContent, escapeRegex };
