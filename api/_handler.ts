import type { IncomingMessage, ServerResponse } from 'http';
import type express from 'express';
import { createApp, getBuildId } from '../server.ts';
import { logger } from '../src/server/services/logger.ts';

type VercelIncomingRequest = IncomingMessage & {
  url?: string;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  _body?: boolean;
  readableEnded?: boolean;
};

let appPromise: Promise<express.Express> | null = null;

async function getServerlessApp(): Promise<express.Express> {
  if (!appPromise) {
    appPromise = createApp().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

export function normalizeVercelApiRequestUrl(req: VercelIncomingRequest): string {
  const rawUrl = req.url || '/';
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl, 'https://localhost');
  } catch {
    parsedUrl = new URL('/', 'https://localhost');
  }

  const query = req.query || {};
  const pathParam =
    query.__path ??
    query['...path'] ??
    query.path ??
    parsedUrl.searchParams.get('__path') ??
    parsedUrl.searchParams.get('...path') ??
    parsedUrl.searchParams.get('path');

  const hasRewritePathParam = pathParam !== undefined && pathParam !== null;
  const isAlreadyConcreteApiPath =
    parsedUrl.pathname.startsWith('/api/') &&
    parsedUrl.pathname !== '/api/index' &&
    !hasRewritePathParam;

  if (isAlreadyConcreteApiPath || (parsedUrl.pathname === '/api' && !hasRewritePathParam)) {
    const headerOriginalRaw =
      req.headers['x-vercel-original-uri'] ??
      req.headers['x-invoke-path'] ??
      req.headers['x-forwarded-uri'] ??
      req.headers['x-rewrite-url'];
    const headerOriginal = Array.isArray(headerOriginalRaw) ? headerOriginalRaw[0] : headerOriginalRaw;
    if (typeof headerOriginal === 'string' && headerOriginal.startsWith('/api/')) {
      try {
        const hdrUrl = new URL(headerOriginal, 'https://localhost');
        if (hdrUrl.pathname.startsWith('/api/') && hdrUrl.pathname !== '/api/index') {
          const mergedSearch = hdrUrl.search || parsedUrl.search;
          return `${hdrUrl.pathname}${mergedSearch}`;
        }
      } catch {
        // Ignore malformed header
      }
    }
    return `${parsedUrl.pathname}${parsedUrl.search}`;
  }

  const segments = Array.isArray(pathParam)
    ? pathParam.flatMap((s) => s.split('/')).filter(Boolean)
    : typeof pathParam === 'string' && pathParam
      ? pathParam.split('/').filter(Boolean)
      : [];

  const cleanParams = new URLSearchParams(parsedUrl.searchParams);
  cleanParams.delete('__path');
  cleanParams.delete('...path');
  cleanParams.delete('path');

  const queryString = cleanParams.toString();
  const pathname = segments.length > 0 ? `/api/${segments.join('/')}` : '/api';
  return queryString ? `${pathname}?${queryString}` : pathname;
}

export default async function handler(req: VercelIncomingRequest, res: ServerResponse): Promise<void> {
  try {
    req.url = normalizeVercelApiRequestUrl(req);
    const reqPathname = (req.url || '').split('?')[0];

    if (req.method === 'GET' && reqPathname === '/api/ping') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        JSON.stringify({
          ok: true,
          buildId: getBuildId(),
          node: process.version,
          vercel: Boolean(process.env.VERCEL),
          region: process.env.VERCEL_REGION || null,
        })
      );
      return;
    }

    // If Vercel already consumed the incoming stream and populated req.body,
    // mark req._body so Express's body-parser skips re-reading the ended stream.
    if (!req._body && req.body !== undefined) {
      if (Buffer.isBuffer(req.body)) {
        const rawStr = req.body.toString('utf8');
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (ct.includes('application/json')) {
          try {
            req.body = rawStr.trim() ? JSON.parse(rawStr) : {};
          } catch {
            req.body = rawStr;
          }
        } else {
          req.body = rawStr;
        }
      } else if (typeof req.body === 'string') {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (ct.includes('application/json')) {
          try {
            req.body = req.body.trim() ? JSON.parse(req.body) : {};
          } catch {
            // Leave raw string so downstream handlers/Express handle malformed JSON cleanly
          }
        }
      }
      req._body = true;
    }

    const app = await getServerlessApp();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      res.once('finish', done);
      res.once('close', done);

      (app as unknown as (
        req: IncomingMessage,
        res: ServerResponse,
        next: (err?: unknown) => void
      ) => void)(req, res, (err?: unknown) => {
        if (err && !settled) {
          settled = true;
          reject(err);
          return;
        }
        if (!res.headersSent) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'API endpoint not found.' }));
          return;
        }
        done();
      });
    });
  } catch (err: unknown) {
    console.error('auth/api error:', err);
    const detail = err instanceof Error ? err.message : 'Unknown serverless error';
    logger.error('Vercel serverless API invocation failed', {
      path: req.url,
      method: req.method,
      error: detail,
    });
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: 'Authentication or API request failed.',
          detail,
          code: 'SERVERLESS_API_ERROR',
          hint: 'Check /api/health for environment and database diagnostics, or inspect Vercel Function Logs.',
        })
      );
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
