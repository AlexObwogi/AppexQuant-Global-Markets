/**
 * QUANTIS — Deriv WebSocket & SSE Stream Handler
 *
 * Resolves the bundled gateway singleton from `dist/server.cjs` in Vercel
 * serverless production (eliminating runtime `.ts` extension ERR_MODULE_NOT_FOUND),
 * with dynamic fallback to source gateway module during local tsx/Vitest runs.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';

interface DerivGatewayLike {
  getConnectionState: () => string;
  connect: () => Promise<void>;
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  getStatus: () => Record<string, unknown>;
  subscribeTick: (symbol: string, cb: (tick: unknown) => void) => () => void;
  onStatusChange: (cb: (status: unknown) => void) => () => void;
  ensureSymbolSubscribed: (symbol: string) => Promise<void>;
  getTick: (symbol: string) => unknown;
}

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

    if (derivGateway.getConnectionState() === 'DISCONNECTED') {
      await Promise.race([
        derivGateway.connect().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1800)),
      ]);
    }

    const upgradeHeader = req.headers['upgrade'];
    const connectionHeader = req.headers['connection'];
    const isWsUpgrade =
      (typeof upgradeHeader === 'string' && upgradeHeader.toLowerCase() === 'websocket') ||
      (typeof connectionHeader === 'string' && connectionHeader.toLowerCase().includes('upgrade'));

    if (isWsUpgrade) {
      const socket = req.socket || (res as unknown as { socket?: IncomingMessage['socket'] })?.socket;
      if (!socket) {
        res.status(400).json({ error: 'Socket unavailable for WebSocket upgrade' });
        return;
      }
      const head = (req as unknown as { rawBody?: Buffer }).rawBody || Buffer.alloc(0);
      derivGateway.handleUpgrade(req as unknown as IncomingMessage, socket, head);
      return;
    }

    const rawSymbol = typeof req.query?.symbol === 'string' ? req.query.symbol.trim() : '';
    const symbol = rawSymbol || 'R_100';
    derivGateway.ensureSymbolSubscribed(symbol).catch(() => {});

    const acceptHeader = req.headers['accept'] || '';
    const isSSE =
      (typeof acceptHeader === 'string' && acceptHeader.includes('text/event-stream')) ||
      req.query?.format === 'sse';

    if (isSSE) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
        (res as unknown as { flushHeaders: () => void }).flushHeaders();
      }

      res.write(`data: ${JSON.stringify({ type: 'status', data: derivGateway.getStatus() })}\n\n`);

      const initialTick = derivGateway.getTick(symbol);
      if (initialTick) {
        res.write(`data: ${JSON.stringify({ type: 'tick', data: initialTick })}\n\n`);
      }

      const unsubTick = derivGateway.subscribeTick(symbol, (tick) => {
        try {
          res.write(`data: ${JSON.stringify({ type: 'tick', data: tick })}\n\n`);
        } catch {
          // client closed
        }
      });

      const unsubStatus = derivGateway.onStatusChange((status) => {
        try {
          res.write(`data: ${JSON.stringify({ type: 'status', data: status })}\n\n`);
        } catch {
          // client closed
        }
      });

      const ssePing = setInterval(() => {
        try {
          res.write(`: ping ${Date.now()}\n\n`);
          if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
            (res as unknown as { flushHeaders: () => void }).flushHeaders();
          }
        } catch {
          // client closed
        }
      }, 10_000);

      req.on('close', () => {
        clearInterval(ssePing);
        unsubTick();
        unsubStatus();
        res.end();
      });

      return;
    }

    res.status(200).json({
      status: 'ok',
      endpoint: '/api/deriv/stream',
      gateway: 'QUANTIS-Deriv-Gateway',
      protocols: ['WebSocket (RFC 6455)', 'Server-Sent Events (SSE)'],
      ...derivGateway.getStatus(),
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
