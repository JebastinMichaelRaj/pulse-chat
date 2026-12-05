'use strict';
const mongoose = require('mongoose');
const { z } = require('zod');

// validate(schema) parses req.body with a zod schema and replaces it with the parsed value.
const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue.path.join('.');
    return res.status(400).json({ error: field ? `${field}: ${issue.message}` : issue.message });
  }
  req.body = result.data;
  next();
};

const objectId = z.string().refine((v) => mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v), 'Invalid id');

module.exports = { validate, objectId };
