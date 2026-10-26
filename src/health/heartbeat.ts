import { PrismaClient } from '@prisma/client';
import type { WorkerMode } from '../runtime/mode-registry.js';

export function heartbeatIntervalMs(): number {
  const value = Number(process.env.HEARTBEAT_INTERVAL_MS || 15_000);
  if (!Number.isFinite(value) || value < 5_000) return 5_000;
  return value;
}

export function heartbeatDatabaseUrl(raw = process.env.DATABASE_URL || ''): string {
  const url = new URL(raw);
  url.searchParams.set('connection_limit', '1');
  url.searchParams.set('pool_timeout', '5');
  url.searchParams.set('application_name', 'nogira-worker-heartbeat');
  return url.toString();
}

let heartbeatPrisma: PrismaClient | null = null;

function heartbeatClient(): PrismaClient {
  if (!heartbeatPrisma) {
    heartbeatPrisma = new PrismaClient({
      datasources: { db: { url: heartbeatDatabaseUrl() } },
      log: [],
    });
  }
  return heartbeatPrisma;
}

export function startHeartbeat(instanceId: string, modes: WorkerMode[], readError: () => string | null): void {
  const write = async () => {
    const lastQueueError = readError();
    const data = {
      modes: modes.join(','),
      version: process.env.APP_VERSION || '',
      lastHeartbeatAt: new Date(),
      lastQueueError: lastQueueError ? lastQueueError.slice(0, 200) : null,
    };
    await heartbeatClient().workerHeartbeat.upsert({
      where: { instanceId },
      create: { instanceId, ...data },
      update: data,
    });
  };

  void write().catch((error) => {
    console.warn('[nogira-worker] heartbeat failed', error instanceof Error ? error.message : error);
  });
  setInterval(() => {
    void write().catch((error) => {
      console.warn('[nogira-worker] heartbeat failed', error instanceof Error ? error.message : error);
    });
  }, heartbeatIntervalMs());
}
