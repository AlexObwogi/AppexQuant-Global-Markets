import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const loaded = require('./_bundle.cjs');
const target = loaded?.default ?? loaded?.handler ?? loaded;

export const normalizeVercelApiRequestUrl = loaded?.normalizeVercelApiRequestUrl;

export default async function handler(req, res) {
  if (typeof target !== 'function') {
    console.error('auth/api error: api/_bundle.cjs did not export a callable request handler');
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: 'Serverless API handler is unavailable.',
        code: 'INVALID_SERVERLESS_HANDLER',
      })
    );
    return;
  }
  return target(req, res);
}
