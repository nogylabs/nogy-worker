import { randomUUID } from 'crypto';
import { Prisma, type DomainEvent } from '@prisma/client';
import prisma from '../../platform/persistence/prisma.js';
import { confirmationMarkdownToEmailHtml, confirmationPlainText } from '../../platform/email/confirmation-markdown.js';
import { escapeHtml } from '../../platform/email/templates/html-escape.js';
import {
  composeCollaborationNotificationEmail,
  loadCollaborationEmailBranding,
} from '../../domains/notifications/collaboration-notification-email.js';
import { resolveActivityNotificationEvent } from '../../domains/notifications/resolvers/activity-notification.resolver.js';
import { resolveUserMentionedNotificationEvent } from '../../domains/notifications/resolvers/user-mentioned-notification.resolver.js';
import { resolveWorkspaceNotificationEvent } from '../../domains/notifications/resolvers/workspace-notification.resolver.js';
import { resolveSprintNotificationEvent } from '../../domains/notifications/sprint-notification.resolver.js';
import {
  unhandledEventDispatchError,
  workerHandlesDomainEventType,
} from '../../domains/notifications/worker-event-disposition.js';
import {
  applyTagActivityReference,
  type MentionSourceKind,
} from '../../domains/relationships/tag-activity-reference.service.js';

type EmailPayload = { to?: string; subject?: string; html?: string; text?: string; fullLink?: string };

function ttlMs(): number {
  const value = Number(process.env.LEASE_TTL_MS || 120_000);
  return Number.isFinite(value) && value >= 5_000 ? value : 120_000;
}

function isUnique(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

async function claimEvent(id: string, token: string, now: Date): Promise<boolean> {
  const taken = await prisma.domainEvent.updateMany({
    where: {
      id,
      dispatchStatus: 'PENDING',
      OR: [{ dispatchLeaseExpiresAt: null }, { dispatchLeaseExpiresAt: { lt: now } }],
    },
    data: {
      dispatchLeaseOwner: token,
      dispatchLeaseExpiresAt: new Date(now.getTime() + ttlMs()),
    },
  });
  return taken.count === 1;
}

async function markOwned(
  id: string,
  token: string,
  data: Prisma.DomainEventUpdateManyMutationInput,
): Promise<boolean> {
  const updated = await prisma.domainEvent.updateMany({
    where: { id, dispatchLeaseOwner: token, dispatchStatus: 'PENDING' },
    data: {
      ...data,
      dispatchLeaseOwner: null,
      dispatchLeaseExpiresAt: null,
    },
  });
  return updated.count === 1;
}

async function recipientCanOpenWorkspace(email: string, workspaceId: string): Promise<boolean> {
  const normalized = email.trim();
  if (!normalized) return false;
  const user = await prisma.user.findFirst({
    where: { email: { equals: normalized, mode: 'insensitive' } },
    select: { id: true, globalRole: true },
  });
  if (!user) return false;
  if (user.globalRole === 'SYSTEM_ADMIN') return true;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { ownerUserId: true },
  });
  if (workspace?.ownerUserId === user.id) return true;
  const membership = await prisma.workspaceMembership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: user.id } },
    select: { id: true },
  });
  return Boolean(membership);
}

async function createJobsAndDispatch(
  ev: DomainEvent,
  token: string,
  payloads: EmailPayload[],
  emptyReason: string | null,
): Promise<void> {
  const valid = payloads.filter((payload) => payload.to && payload.subject && payload.html);
  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.notificationJob.count({ where: { domainEventId: ev.id } });
      if (existing === 0 && valid.length > 0) {
        for (const payload of valid) {
          const perRecipient =
            ev.type.startsWith('WORKSPACE_') ||
            ev.type.startsWith('ACTIVITY_') ||
            ev.type.startsWith('SPRINT_') ||
            ev.type === 'USER_MENTIONED';
          const dedupeKey = perRecipient && payload.to
            ? `materialize-email:${ev.id}:${payload.to}`
            : `materialize-email:${ev.id}`;
          await tx.notificationJob.create({
            data: {
              type: 'EMAIL_DELIVERY',
              status: 'PENDING',
              domainEventId: ev.id,
              dedupeKey,
              payload: {
                to: payload.to,
                subject: payload.subject,
                html: payload.html,
                text: payload.text ?? '',
              },
            },
          });
        }
      }
      const owned = await tx.domainEvent.updateMany({
        where: { id: ev.id, dispatchLeaseOwner: token, dispatchStatus: 'PENDING' },
        data: {
          dispatchStatus: 'DISPATCHED',
          dispatchedAt: new Date(),
          dispatchError: valid.length === 0 ? emptyReason ?? 'No recipients configured' : null,
          dispatchLeaseOwner: null,
          dispatchLeaseExpiresAt: null,
        },
      });
      if (owned.count !== 1) {
        throw new Error('LEASE_LOST');
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'LEASE_LOST') return;
    if (isUnique(error)) {
      await markOwned(ev.id, token, {
        dispatchStatus: 'DISPATCHED',
        dispatchedAt: new Date(),
        dispatchError: null,
      });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    await markOwned(ev.id, token, {
      dispatchStatus: 'FAILED',
      dispatchedAt: new Date(),
      dispatchError: message.slice(0, 2000),
    });
  }
}

async function resolvePayloads(ev: DomainEvent): Promise<{ payloads: EmailPayload[]; emptyReason: string | null }> {
  if (ev.type.startsWith('WORKSPACE_')) {
    const payloads = await resolveWorkspaceNotificationEvent(ev);
    return { payloads, emptyReason: payloads.length === 0 ? 'No recipients configured' : null };
  }
  if (ev.type === 'USER_MENTIONED') {
    const resolved = await resolveUserMentionedNotificationEvent(ev);
    return { payloads: resolved.payloads, emptyReason: resolved.emptyReason };
  }
  if (ev.type.startsWith('ACTIVITY_')) {
    const resolved = await resolveActivityNotificationEvent(ev);
    return { payloads: resolved.payloads, emptyReason: resolved.emptyReason };
  }
  if (ev.type.startsWith('SPRINT_')) {
    const resolved = await resolveSprintNotificationEvent(ev);
    return { payloads: resolved.payloads, emptyReason: resolved.emptyReason };
  }
  return { payloads: [], emptyReason: null };
}

async function handleEvent(ev: DomainEvent, token: string): Promise<void> {
  if (ev.workspaceId) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: ev.workspaceId },
      select: { lifecycleStatus: true },
    });
    if (workspace?.lifecycleStatus === 'ARCHIVED') {
      await markOwned(ev.id, token, {
        dispatchStatus: 'DISPATCHED',
        dispatchedAt: new Date(),
        dispatchError: null,
      });
      return;
    }
  }

  if (!workerHandlesDomainEventType(ev.type)) {
    await markOwned(ev.id, token, {
      dispatchStatus: 'DISPATCHED',
      dispatchedAt: new Date(),
      dispatchError: unhandledEventDispatchError(ev.type),
    });
    return;
  }

  // NG-788-P4 — durable TAG_ACTIVITY_REFERENCE (relationship only; no email)
  if (ev.type === 'TAG_ACTIVITY_REFERENCE') {
    try {
      const payload = (ev.payload ?? {}) as {
        sourceKind?: MentionSourceKind;
        sourceId?: string;
        parentActivityId?: string | null;
        targetActivityId?: string;
        actorUserId?: string;
      };
      if (!payload.sourceKind || !payload.sourceId || !payload.targetActivityId || !payload.actorUserId) {
        await markOwned(ev.id, token, {
          dispatchStatus: 'FAILED',
          dispatchedAt: new Date(),
          dispatchError: 'TAG_ACTIVITY_REFERENCE payload incomplete',
        });
        return;
      }
      const result = await applyTagActivityReference({
        sourceKind: payload.sourceKind,
        sourceId: payload.sourceId,
        parentActivityId: payload.parentActivityId,
        targetActivityId: payload.targetActivityId,
        actorUserId: payload.actorUserId,
      });
      const terminal =
        result.status === 'permission_denied' ||
        result.status === 'invalid' ||
        result.status === 'not_found' ||
        result.status === 'skipped_self' ||
        result.status === 'skipped_other_edge' ||
        result.status === 'already_exists' ||
        result.status === 'created';
      await markOwned(ev.id, token, {
        dispatchStatus: terminal ? 'DISPATCHED' : 'FAILED',
        dispatchedAt: new Date(),
        dispatchError: terminal ? `tag_ref:${result.status}` : 'tag_ref:unexpected',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await markOwned(ev.id, token, {
        dispatchStatus: 'FAILED',
        dispatchedAt: new Date(),
        dispatchError: message.slice(0, 2000),
      });
    }
    return;
  }

  if (ev.type === 'NOTIFICATION_PIPELINE_TEST') {
    const toEmail = (ev.payload as { toEmail?: string }).toEmail;
    if (!toEmail) {
      await markOwned(ev.id, token, {
        dispatchStatus: 'FAILED',
        dispatchedAt: new Date(),
        dispatchError: 'Missing toEmail in payload',
      });
      return;
    }
    const branding = await loadCollaborationEmailBranding();
    await createJobsAndDispatch(ev, token, [{
      to: toEmail,
      subject: `${branding.productName} notification pipeline test`,
      html: '<p>This is a synthetic NG-096 pipeline test email.</p>',
      text: 'This is a synthetic NG-096 pipeline test email.',
    }], null);
    return;
  }

  if (ev.type === 'BOARD_SHARED_WITH_USER') {
    const payload = ev.payload as EmailPayload;
    if (!payload?.to || !payload?.subject || !payload?.html) {
      await markOwned(ev.id, token, {
        dispatchStatus: 'FAILED',
        dispatchedAt: new Date(),
        dispatchError: 'BOARD_SHARED_WITH_USER payload missing to/subject/html',
      });
      return;
    }
    await createJobsAndDispatch(ev, token, [payload], null);
    return;
  }

  if (ev.type === 'FORM_SUBMISSION_CONFIRMATION') {
    const payload = ev.payload as EmailPayload;
    const text = payload?.text?.trim() ?? '';
    const fullLink = payload?.fullLink?.trim() ?? '';
    if (!payload?.to || !payload?.subject || !text || !ev.workspaceId) {
      await markOwned(ev.id, token, {
        dispatchStatus: 'FAILED',
        dispatchedAt: new Date(),
        dispatchError: 'FORM_SUBMISSION_CONFIRMATION payload missing to, subject, or text',
      });
      return;
    }
    const canOpen = fullLink ? await recipientCanOpenWorkspace(payload.to, ev.workspaceId) : false;
    const resolved = text.split('{{fullLink}}').join(canOpen ? fullLink : '');
    const plain = confirmationPlainText(resolved);
    const branding = await loadCollaborationEmailBranding();
    const composed = composeCollaborationNotificationEmail(branding, {
      documentTitle: escapeHtml(payload.subject),
      preheader: escapeHtml(plain).slice(0, 140),
      subject: payload.subject,
      headline: 'Request received',
      introParagraphs: [plain],
      introInnerHtml: confirmationMarkdownToEmailHtml(resolved),
      ...(canOpen ? { primaryCta: { label: 'View request', href: fullLink } } : {}),
      disclaimerText: `You are receiving this email because you submitted a form on ${branding.productName}.`,
    });
    await createJobsAndDispatch(ev, token, [{
      to: payload.to,
      subject: composed.subject,
      html: composed.html,
      text: composed.text,
    }], null);
    return;
  }

  const resolved = await resolvePayloads(ev);
  await createJobsAndDispatch(ev, token, resolved.payloads, resolved.emptyReason);
}

export async function materializeDomainEvents(limit: number): Promise<number> {
  const now = new Date();
  const events = await prisma.domainEvent.findMany({
    where: {
      dispatchStatus: 'PENDING',
      OR: [{ dispatchLeaseExpiresAt: null }, { dispatchLeaseExpiresAt: { lt: now } }],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  let claimed = 0;
  for (const event of events) {
    const token = randomUUID();
    if (!(await claimEvent(event.id, token, new Date()))) continue;
    claimed += 1;
    try {
      await handleEvent(event, token);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await markOwned(event.id, token, {
        dispatchStatus: 'FAILED',
        dispatchedAt: new Date(),
        dispatchError: message.slice(0, 2000),
      });
    }
  }
  return claimed;
}
