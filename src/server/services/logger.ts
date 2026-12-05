import type { NextFunction, Request, Response } from 'express';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'encryptedtoken',
  'encryptedaccesstoken',
  'authorization',
  'cookie',
  'set-cookie',
  'codeverifier',
  'code_verifier',
  'codechallenge',
  'code_challenge',
  'mfasecret',
  'mfasecretencrypted',
  'secret',
  'session',
  'quantis_session',
  'quantis_oauth_tx',
]);

export function sanitizeLogValue(val: unknown, depth = 0): unknown {
  if (depth > 4) return '[Nested]';
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    if (val.length > 500) return `${val.slice(0, 500)}...[truncated]`;
    return val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const lower = k.toLowerCase().replace(/[-_]/g, '');
      if (SENSITIVE_KEYS.has(lower) || SENSITIVE_KEYS.has(k.toLowerCase())) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return clean;
  }
  return String(val);
}

class StructuredLogger {
  private format(level: LogLevel, message: string, meta?: Record<string, unknown>): string {
    const entry = {
      timestamp: new Date().toISOString(),
      level: level.toUpperCase(),
      message,
      ...(meta ? (sanitizeLogValue(meta) as Record<string, unknown>) : {}),
    };
    return JSON.stringify(entry);
  }

  public info(message: string, meta?: Record<string, unknown>): void {
    if (process.env.NODE_ENV === 'test' && !process.env.DEBUG_TESTS) return;
    console.log(this.format('info', message, meta));
  }

  public warn(message: string, meta?: Record<string, unknown>): void {
    if (process.env.NODE_ENV === 'test' && !process.env.DEBUG_TESTS) return;
    console.warn(this.format('warn', message, meta));
  }

  public error(message: string, meta?: Record<string, unknown>): void {
    console.error(this.format('error', message, meta));
  }

  public debug(message: string, meta?: Record<string, unknown>): void {
    if (process.env.DEBUG || process.env.NODE_ENV === 'development') {
      console.debug(this.format('debug', message, meta));
    }
  }
}

export const logger = new StructuredLogger();

export function requestLoggingMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  const path = req.path;

  // Don't log spammy static assets or favicon
  if (path.startsWith('/assets') || path === '/favicon.ico') {
    return next();
  }

  res.on('finish', () => {
    const durationMs = Date.now() - start;
    const statusCode = res.statusCode;
    const isError = statusCode >= 400;

    const meta: Record<string, unknown> = {
      method: req.method,
      path,
      statusCode,
      durationMs,
      ip: req.ip,
      userAgent: req.headers['user-agent']?.slice(0, 100),
    };

    if (isError) {
      logger.warn(`HTTP ${req.method} ${path} returned ${statusCode} (${durationMs}ms)`, meta);
    } else {
      logger.info(`HTTP ${req.method} ${path} ${statusCode} (${durationMs}ms)`, meta);
    }
  });

  next();
}
