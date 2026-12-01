/**
 * QUANTIS — Deriv WebSocket Stream Handler (Vercel Serverless / HTTP Upgrade + SSE)
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { IncomingMessage } from 'http';
import { derivGateway } from '../../src/server/deriv/gateway.ts';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    if (derivGateway.getConnectionState() === 'DISCONNECTED') {
      derivGateway.connect().catch(() => {});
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

      const symbol = (req.query?.symbol as string) || 'R_100';
      const unsubTick = derivGateway.subscribeTick(symbol, (tick) => {
        try {
          res.write(`data: ${JSON.stringify({ type: 'tick', data: tick })}\n\n`);
        } catch {
          // ignore
        }
      });

      const unsubStatus = derivGateway.onStatusChange((status) => {
        try {
          res.write(`data: ${JSON.stringify({ type: 'status', data: status })}\n\n`);
        } catch {
          // ignore
        }
      });

      const ssePing = setInterval(() => {
        try {
          res.write(`: ping ${Date.now()}\n\n`);
        } catch {
          // ignore
        }
      }, 15_000);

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
