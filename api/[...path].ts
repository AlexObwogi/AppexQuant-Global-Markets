import type { IncomingMessage, ServerResponse } from 'http';
import type express from 'express';
import { createApp, syncServerlessReadinessOnce } from '../server.ts';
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
    appPromise = (async () => {
      await syncServerlessReadinessOnce();
      return createApp();
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

export function normalizeVercelApiRequestUrl(req: VercelIncomingRequest): string {
  const rawUrl = req.url || '/';
  if (rawUrl === '/api' || rawUrl.startsWith('/api/') || rawUrl.startsWith('/api?')) {
    return rawUrl;
  }

  const query = req.query || {};
  const pathParam = query['...path'] ?? query.path;
  const segments = Array.isArray(pathParam)
    ? pathParam.filter(Boolean)
    : typeof pathParam === 'string' && pathParam
      ? pathParam.split('/').filter(Boolean)
      : [];

  const qIndex = rawUrl.indexOf('?');
  const search = qIndex >= 0 ? rawUrl.slice(qIndex) : '';
  const pathname = segments.length > 0 ? `/api/${segments.join('/')}` : '/api';
  return `${pathname}${search}`;
}

export default async function handler(req: VercelIncomingRequest, res: ServerResponse): Promise<void> {
  try {
    req.url = normalizeVercelApiRequestUrl(req);

    // If Vercel already consumed the incoming stream and populated req.body,
    // mark req._body so Express's body-parser skips re-reading the ended stream.
    if (req.readableEnded && !req._body && req.body !== undefined) {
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
    logger.error('Vercel serverless API invocation failed', {
      path: req.url,
      method: req.method,
      error: err instanceof Error ? err.message : 'Unknown serverless error',
    });
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: 'Internal API service error.',
          code: 'SERVERLESS_API_ERROR',
        })
      );
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
