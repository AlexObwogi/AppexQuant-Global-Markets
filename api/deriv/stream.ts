/**
 * QUANTIS — Deriv Stream & Discovery Handler
 *
 * Architectural role:
 * - Primary live market streaming happens DIRECTLY from the browser to Deriv's
 *   public WebSocket (`wss://api.derivws.com/trading/v1/options/ws/public`), so
 *   Vercel serverless functions are NEVER held open for public market ticks.
 * - Standard GET `/api/deriv/stream` responds immediately (<2s) with gateway status,
 *   direct public WebSocket endpoint config, active symbols, and latest cached ticks.
 * - Legacy SSE callers (`?format=sse`) receive a strictly bounded window (18s) on
 *   serverless runtimes and terminate cleanly well before Vercel's 30s hard limit.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';

interface DerivGatewayLike {
  getConnectionState: () => string;
  getPublicWsUrl?: () => string;
  connect: () => Promise<void>;
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  getStatus: () => Record<string, unknown>;
  subscribeTick: (symbol: string, cb: (tick: unknown) => void) => () => void;
  onStatusChange: (cb: (status: unknown) => void) => () => void;
  ensureSymbolSubscribed: (symbol: string) => Promise<void>;
  getTick: (symbol: string) => unknown;
  getLatestTicks?: () => unknown[];
}

const DEFAULT_PUBLIC_DERIV_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
const SERVERLESS_SSE_WINDOW_MS = 18_000;

let cachedGateway: DerivGatewayLike | null = null;

async function resolveDerivGateway(): Promise<DerivGatewayLike> {
  if (cachedGateway) return cachedGateway;

  try {
    // @ts-ignore - compiled production CJS bundle included via vercel.json `includeFiles`
    const serverBundle = await import('../../dist/server.cjs');
    const gw = serverBundle.derivGateway || serverBundle.default?.derivGateway;
    if (gw) {
      cachedGateway = gw as DerivGatewayLike;
      return cachedGateway;
    }
  } catch {
    // Fallback for unbundled local dev / Vitest execution
  }

  const devSpecifier = ['..', '..', 'src', 'server', 'deriv', 'gateway.ts'].join('/');
  const devModule = (await import(/* @vite-ignore */ devSpecifier)) as {
    derivGateway?: DerivGatewayLike;
    default?: { derivGateway?: DerivGatewayLike };
  };
  const fallbackGw = devModule.derivGateway || devModule.default?.derivGateway;
  if (!fallbackGw) {
    throw new Error('derivGateway export not found in dist/server.cjs or gateway module.');
  }
  cachedGateway = fallbackGw;
  return cachedGateway;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const derivGateway = await resolveDerivGateway();
    const publicWsUrl =
      (typeof derivGateway.getPublicWsUrl === 'function' ? derivGateway.getPublicWsUrl() : '') ||
      process.env.DERIV_PUBLIC_WS_URL?.trim() ||
      DEFAULT_PUBLIC_DERIV_WS;

    const upgradeHeader = req.headers['upgrade'];
    const connectionHeader = req.headers['connection'];
    const isWsUpgrade =
      (typeof upgradeHeader === 'string' && upgradeHeader.toLowerCase() === 'websocket') ||
      (typeof connectionHeader === 'string' && connectionHeader.toLowerCase().includes('upgrade'));

    if (isWsUpgrade) {
      // Vercel serverless functions cannot sustain inbound long-lived RFC 6455 upgrades;
      // fail fast with direct endpoint metadata if serverless runtime doesn't support it.
      if (process.env.VERCEL === '1') {
        res.status(426).json({
          status: 'upgrade_not_supported_on_serverless',
          message: 'Connect directly to Deriv public WebSocket for live market streaming.',
          publicWsUrl,
        });
        return;
      }

      if (derivGateway.getConnectionState() === 'DISCONNECTED') {
        await Promise.race([
          derivGateway.connect().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 1800)),
        ]);
      }

      const socket = req.socket || (res as unknown as { socket?: IncomingMessage['socket'] })?.socket;
      if (!socket) {
        res.status(400).json({ error: 'Socket unavailable for WebSocket upgrade', publicWsUrl });
        return;
      }
      const head = (req as unknown as { rawBody?: Buffer }).rawBody || Buffer.alloc(0);
      derivGateway.handleUpgrade(req as unknown as IncomingMessage, socket, head);
      return;
    }

    const rawSymbol = typeof req.query?.symbol === 'string' ? req.query.symbol.trim() : '';
    const symbol = rawSymbol || 'R_100';

    const acceptHeader = req.headers['accept'] || '';
    const isSSE =
      (typeof acceptHeader === 'string' && acceptHeader.includes('text/event-stream')) ||
      req.query?.format === 'sse';

    if (derivGateway.getConnectionState() === 'DISCONNECTED') {
      await Promise.race([
        derivGateway.connect().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    }

    derivGateway.ensureSymbolSubscribed(symbol).catch(() => {});

    if (isSSE) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
        (res as unknown as { flushHeaders: () => void }).flushHeaders();
      }

      let closed = false;
      let ssePing: ReturnType<typeof setInterval> | null = null;
      let boundedCloseTimer: ReturnType<typeof setTimeout> | null = null;

      res.write(
        `data: ${JSON.stringify({
          type: 'status',
          data: { ...derivGateway.getStatus(), publicWsUrl },
        })}\n\n`
      );

      const initialTick = derivGateway.getTick(symbol);
      if (initialTick) {
        res.write(`data: ${JSON.stringify({ type: 'tick', data: initialTick })}\n\n`);
      }

      const unsubTick = derivGateway.subscribeTick(symbol, (tick) => {
        if (closed) return;
        try {
          res.write(`data: ${JSON.stringify({ type: 'tick', data: tick })}\n\n`);
        } catch {
          cleanup();
        }
      });

      const unsubStatus = derivGateway.onStatusChange((status) => {
        if (closed) return;
        try {
          res.write(`data: ${JSON.stringify({ type: 'status', data: status })}\n\n`);
        } catch {
          cleanup();
        }
      });

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (ssePing) clearInterval(ssePing);
        if (boundedCloseTimer) clearTimeout(boundedCloseTimer);
        unsubTick();
        unsubStatus();
        try {
          res.end();
        } catch {
          // ignore
        }
      };

      ssePing = setInterval(() => {
        if (closed) return;
        try {
          res.write(`: ping ${Date.now()}\n\n`);
          if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
            (res as unknown as { flushHeaders: () => void }).flushHeaders();
          }
        } catch {
          cleanup();
        }
      }, 8_000);

      // Strictly bound SSE lifetime on serverless runtimes so Vercel never hits the 30s timeout
      const isServerless = Boolean(process.env.VERCEL === '1' || process.env.AWS_LAMBDA_FUNCTION_NAME || req.query?.bounded === '1');
      if (isServerless) {
        boundedCloseTimer = setTimeout(() => {
          if (closed) return;
          try {
            res.write(`retry: 1000\nevent: reconnect\ndata: ${JSON.stringify({ reason: 'bounded_serverless_window', publicWsUrl })}\n\n`);
          } catch {
            // ignore
          }
          cleanup();
        }, Number(req.query?.windowMs) > 0 && Number(req.query?.windowMs) <= SERVERLESS_SSE_WINDOW_MS ? Number(req.query?.windowMs) : SERVERLESS_SSE_WINDOW_MS);
      }

      req.on('close', cleanup);
      return;
    }

    res.status(200).json({
      status: 'ok',
      endpoint: '/api/deriv/stream',
      gateway: 'QUANTIS-Deriv-Gateway',
      publicWsUrl,
      protocols: ['Direct Browser Deriv WebSocket (Primary)', 'Snapshot JSON', 'Bounded SSE'],
      ...derivGateway.getStatus(),
      ticks: typeof derivGateway.getLatestTicks === 'function' ? derivGateway.getLatestTicks() : [],
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    if (!res.headersSent) {
      res.status(500).json({
        status: 'error',
        message: err instanceof Error ? err.message : 'Internal Gateway Error',
      });
    }
  }
}
