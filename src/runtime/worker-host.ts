import { startPortalChecks } from '../handlers/portals/poll.js';
import { randomUUID } from 'crypto';
import prisma from '../platform/persistence/prisma.js';
import { consumeEmailJobs } from '../jobs/job-consumer.js';
import { materializeDomainEvents } from '../handlers/notification/notification.handler.js';
import { startHeartbeat } from '../health/heartbeat.js';
import type { WorkerMode } from './mode-registry.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function positive(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function waitForDatabase(): Promise<void> {
  for (;;) {
    try {
      await prisma.$connect();
      return;
    } catch (error) {
      console.warn('[nogy-worker] database not ready', error instanceof Error ? error.message : error);
      await sleep(positive('WORKER_SETUP_POLL_MS', 30_000));
    }
  }
}

async function waitForInstance(): Promise<void> {
  for (;;) {
    try {
      const settings = await prisma.instanceSettings.findUnique({
        where: { id: 'INSTANCE' },
        select: { setupCompleted: true },
      });
      if (settings?.setupCompleted) return;
      console.log('[nogy-worker] waiting for instance setup');
    } catch (error) {
      console.warn('[nogy-worker] setup check failed', error instanceof Error ? error.message : error);
    }
    await sleep(positive('WORKER_SETUP_POLL_MS', 30_000));
  }
}

let tickInFlight = false;
let lastQueueError: string | null = null;

async function tick(modes: WorkerMode[]): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    if (modes.includes('notification')) {
      await materializeDomainEvents(positive('NOTIFICATION_CONCURRENCY', 2));
    }
    if (modes.includes('email')) {
      await consumeEmailJobs(positive('EMAIL_CONCURRENCY', 2));
    }
    lastQueueError = null;
  } catch (error) {
    lastQueueError = error instanceof Error ? error.message : String(error);
    console.warn('[nogy-worker] queue read failed', lastQueueError);
  } finally {
    tickInFlight = false;
  }
}

export async function runWorker(modes: WorkerMode[]): Promise<void> {
  console.log(`[nogy-worker] mode=${modes.join(',')} version=${process.env.APP_VERSION || ''}`);
  await waitForDatabase();
  startHeartbeat(randomUUID(), modes, () => lastQueueError);
  await waitForInstance();
  if (modes.includes('portals') && process.env.PORTAL_CHECK_SOCKET) startPortalChecks(process.env.PORTAL_CHECK_SOCKET);
  if (modes.includes('email')) {
    await prisma.notificationJob.updateMany({
      where: { status: 'DONE', lastError: { startsWith: 'SKIPPED:' } },
      data: { status: 'FAILED' },
    });
  }
  await tick(modes);
  const poll = positive('WORKER_POLL_MS', 60_000);
  setInterval(() => {
    void tick(modes);
  }, poll);
}
