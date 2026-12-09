'use strict';

const bundle = require('./_bundle.cjs');
const handler = bundle.default || bundle;

async function vercelApiEntry(req, res) {
  return handler(req, res);
}

vercelApiEntry.normalizeVercelApiRequestUrl = bundle.normalizeVercelApiRequestUrl;
module.exports = vercelApiEntry;
