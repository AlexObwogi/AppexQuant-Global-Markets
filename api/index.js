import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let loaded = null;
let loadError = null;

function sanitizeErrorDetails(err) {
  const rawMessage = err instanceof Error ? err.message : String(err || 'Unknown serverless error');
  const message = rawMessage.replace(/postgres(?:ql)?:\/\/([^:@\s]+):([^@\s]+)@/gi, 'postgresql://$1:***@').slice(0, 300);
  const rawStack = err instanceof Error && typeof err.stack === 'string' ? err.stack : '';
  const stackLines = rawStack
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const firstFrame = stackLines.find((line) => line.startsWith('at ')) || stackLines[1] || stackLines[0] || '';
  const stackLine = firstFrame.replace(/postgres(?:ql)?:\/\/([^:@\s]+):([^@\s]+)@/gi, 'postgresql://$1:***@').slice(0, 260);
  return { message, stackLine };
}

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
    const details = loadError
      ? sanitizeErrorDetails(loadError)
      : { message: 'api/_bundle.cjs did not export a callable request handler', stackLine: '' };
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: 'Serverless API handler failed to initialize.',
        code: 'SERVERLESS_INIT_FAILED',
        message: details.message,
        stackLine: details.stackLine,
      })
    );
    return;
  }

  try {
    return await target(req, res);
  } catch (err) {
    const details = sanitizeErrorDetails(err);
    console.error('auth/api error: unhandled invocation failure:', details.message);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: 'Serverless API invocation failed.',
          code: 'SERVERLESS_INIT_FAILED',
          message: details.message,
          stackLine: details.stackLine,
        })
      );
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
