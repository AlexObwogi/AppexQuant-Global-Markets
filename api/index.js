import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let loaded = null;
let loadError = null;

try {
  loaded = require('./_bundle.cjs');
} catch (err) {
  loadError = err;
  console.error('auth/api error: failed to load api/_bundle.cjs:', err);
}

const target = loaded?.default ?? loaded?.handler ?? loaded;

export const normalizeVercelApiRequestUrl = loaded?.normalizeVercelApiRequestUrl;

export default async function handler(req, res) {
  if (loadError || typeof target !== 'function') {
    const detail =
      loadError instanceof Error
        ? loadError.message
        : 'api/_bundle.cjs did not export a callable request handler';
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: 'Serverless API handler failed to initialize.',
        detail,
        code: 'INVALID_SERVERLESS_HANDLER',
      })
    );
    return;
  }
  return target(req, res);
}
