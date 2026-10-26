import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import prisma from '../platform/persistence/prisma.js';
import { isSmtpReady, sendEmail } from '../handlers/email/send-email.js';
import { MAX_DELIVERY_ATTEMPTS, backoffMs } from './retries.js';

type EmailPayload = {
  to?: string;
  subject?: string;
  html?: string;
  text?: string;
  smtpMessageId?: string;
};

function ttlMs(): number {
  const value = Number(process.env.LEASE_TTL_MS || 120_000);
  return Number.isFinite(value) && value >= 5_000 ? value : 120_000;
}

function legacyAgeMs(): number {
  const value = Number(process.env.LEGACY_PROCESSING_MAX_AGE_MS || 60_000);
  return Number.isFinite(value) && value >= 0 ? value : 60_000;
}

function renewEveryMs(): number {
  const value = Number(process.env.LEASE_RENEW_MS || 30_000);
  return Number.isFinite(value) && value >= 5_000 ? value : 30_000;
}

function claimWhere(id: string, now: Date, legacyBefore: Date): Prisma.NotificationJobWhereInput {
  return {
    id,
    availableAt: { lte: now },
    OR: [
      { status: 'PENDING' },
      { status: 'PROCESSING', leaseExpiresAt: { lt: now } },
      { status: 'PROCESSING', leaseOwner: null, startedAt: { lt: legacyBefore } },
    ],
  };
}

async function finishOwned(
  id: string,
  token: string,
  data: Prisma.NotificationJobUpdateManyMutationInput,
): Promise<boolean> {
  const updated = await prisma.notificationJob.updateMany({
    where: { id, leaseOwner: token, status: 'PROCESSING' },
    data: { ...data, leaseOwner: null, leaseExpiresAt: null },
  });
  return updated.count === 1;
}

async function renewOwned(id: string, token: string): Promise<boolean> {
  const updated = await prisma.notificationJob.updateMany({
    where: { id, leaseOwner: token, status: 'PROCESSING' },
    data: { leaseExpiresAt: new Date(Date.now() + ttlMs()) },
  });
  return updated.count === 1;
}

async function deliverOwned(id: string, token: string, attempts: number, payload: EmailPayload): Promise<void> {
  if (attempts >= MAX_DELIVERY_ATTEMPTS) {
    await finishOwned(id, token, {
      status: 'FAILED',
      completedAt: new Date(),
      lastError: 'Attempt limit reached',
    });
    return;
  }
  if (!payload.to || !payload.subject || !payload.html) {
    await finishOwned(id, token, {
      status: 'FAILED',
      completedAt: new Date(),
      lastError: 'Invalid EMAIL_DELIVERY payload',
    });
    return;
  }
  if (!(await isSmtpReady())) {
    await finishOwned(id, token, {
      status: 'FAILED',
      completedAt: new Date(),
      lastError: 'SKIPPED: outbound SMTP disabled or incomplete; no email sent.',
    });
    return;
  }

  const timer = setInterval(() => {
    void renewOwned(id, token);
  }, renewEveryMs());
  try {
    const stillOwner = await renewOwned(id, token);
    if (!stillOwner) return;
    const result = await sendEmail({
      to: payload.to,
      subject: payload.subject,
      html: payload.html,
      text: payload.text ?? '',
    });
    const sent = result.sent && result.accepted.length > 0;
    if (!sent) {
      await retryOrFail(id, token, attempts, 'SMTP accepted no recipients', payload);
      return;
    }
    await finishOwned(id, token, {
      status: 'DONE',
      completedAt: new Date(),
      lastError: null,
      payload: { ...payload, smtpMessageId: result.messageId } as Prisma.InputJsonValue,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await retryOrFail(id, token, attempts, message, payload);
  } finally {
    clearInterval(timer);
  }
}

async function retryOrFail(
  id: string,
  token: string,
  attempts: number,
  message: string,
  _payload: EmailPayload,
): Promise<void> {
  if (attempts >= MAX_DELIVERY_ATTEMPTS) {
    await finishOwned(id, token, {
      status: 'FAILED',
      completedAt: new Date(),
      lastError: message.slice(0, 2000),
    });
    return;
  }
  await finishOwned(id, token, {
    status: 'PENDING',
    availableAt: new Date(backoffMs(attempts)),
    lastError: message.slice(0, 2000),
  });
}

export async function consumeEmailJobs(limit: number): Promise<number> {
  const now = new Date();
  const legacyBefore = new Date(now.getTime() - legacyAgeMs());
  const jobs = await prisma.notificationJob.findMany({
    where: {
      type: 'EMAIL_DELIVERY',
      availableAt: { lte: now },
      OR: [
        { status: 'PENDING' },
        { status: 'PROCESSING', leaseExpiresAt: { lt: now } },
        { status: 'PROCESSING', leaseOwner: null, startedAt: { lt: legacyBefore } },
      ],
    },
    orderBy: { availableAt: 'asc' },
    take: limit,
  });

  let claimed = 0;
  for (const job of jobs) {
    const token = randomUUID();
    const expiry = new Date(Date.now() + ttlMs());
    const taken = await prisma.notificationJob.updateMany({
      where: claimWhere(job.id, new Date(), legacyBefore),
      data: {
        status: 'PROCESSING',
        leaseOwner: token,
        leaseExpiresAt: expiry,
        startedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    if (taken.count !== 1) continue;
    claimed += 1;
    const row = await prisma.notificationJob.findUnique({ where: { id: job.id } });
    if (!row || row.leaseOwner !== token) continue;
    await deliverOwned(job.id, token, row.attempts, job.payload as EmailPayload);
  }
  return claimed;
}
