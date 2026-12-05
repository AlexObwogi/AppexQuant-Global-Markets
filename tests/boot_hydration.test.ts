import { afterEach, describe, expect, it, vi } from 'vitest';
import * as dbClient from '../src/lib/db/client.ts';
import { fetchSignalsFromPrisma, listActiveBootUserIdsFromPrisma } from '../src/lib/db/prismaRepo.ts';

afterEach(() => vi.restoreAllMocks());

describe('boot hydration queries', () => {
  it('includes users with unsettled trades even without a running bot', async () => {
    const tradeFind = vi.fn().mockResolvedValue([{ userId: 'trade-only' }]);
    const prisma = {
      bot: { findMany: vi.fn().mockResolvedValue([{ userId: 'bot-user' }]) },
      marketAlertRule: { findMany: vi.fn().mockResolvedValue([{ userId: 'bot-user' }]) },
      trade: { findMany: tradeFind },
    };
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue(prisma as never);
    await expect(listActiveBootUserIdsFromPrisma(true)).resolves.toEqual(['bot-user', 'trade-only']);
    expect(tradeFind).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: { in: ['OPEN', 'UNCERTAIN'] } },
    }));
  });

  it('propagates database query failures rather than hydrating an empty runtime', async () => {
    const failure = new Error('query failed');
    const prisma = {
      bot: { findMany: vi.fn().mockRejectedValue(failure) },
      marketAlertRule: { findMany: vi.fn().mockResolvedValue([]) },
      trade: { findMany: vi.fn().mockResolvedValue([]) },
      signalRecord: { findMany: vi.fn().mockRejectedValue(failure) },
    };
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue(prisma as never);
    await expect(listActiveBootUserIdsFromPrisma(true)).rejects.toThrow('query failed');
    await expect(fetchSignalsFromPrisma(true)).rejects.toThrow('query failed');
  });
});
