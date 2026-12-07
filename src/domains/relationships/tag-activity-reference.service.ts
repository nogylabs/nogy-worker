import type { Prisma } from '@prisma/client';
import prisma from '../../platform/persistence/prisma.js';

export type MentionSourceKind = 'ACTIVITY' | 'ACTIVITY_COMMENT' | 'WIKI_PAGE';

export type TagReferenceApplyResult =
  | { status: 'created'; relationshipId: string }
  | { status: 'already_exists'; relationshipId: string; relationshipType: string }
  | { status: 'skipped_other_edge'; relationshipId: string; relationshipType: string }
  | { status: 'permission_denied'; message: string }
  | { status: 'skipped_self' }
  | { status: 'not_found'; message: string }
  | { status: 'invalid'; message: string };

type Db = Prisma.TransactionClient | typeof prisma;

async function isAncestorWorkspaceOwner(userId: string, startParentId: string | null): Promise<boolean> {
  let parentId: string | null = startParentId;
  const seen = new Set<string>();
  while (parentId) {
    if (seen.has(parentId)) break;
    seen.add(parentId);
    const parent: { ownerUserId: string; parentId: string | null } | null =
      await prisma.workspace.findUnique({
        where: { id: parentId },
        select: { ownerUserId: true, parentId: true },
      });
    if (!parent) break;
    if (parent.ownerUserId === userId) return true;
    parentId = parent.parentId;
  }
  return false;
}

/**
 * Slim EDIT_ACTIVITIES check for worker (parity with core workspace-authz `can`).
 * Loads actor globalRole when not supplied.
 */
async function canEditActivities(
  userId: string,
  workspaceId: string,
  actorGlobalRole?: string,
): Promise<boolean> {
  let globalRole = actorGlobalRole;
  if (globalRole === undefined) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { globalRole: true },
    });
    globalRole = user?.globalRole;
  }
  if (globalRole === 'SYSTEM_ADMIN' || globalRole === 'ADMIN') return true;

  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      ownerUserId: true,
      parentId: true,
      lifecycleStatus: true,
    },
  });
  if (!ws || ws.lifecycleStatus === 'ARCHIVED') return false;
  if (ws.ownerUserId === userId) return true;
  if (await isAncestorWorkspaceOwner(userId, ws.parentId)) return true;

  const membership = await prisma.workspaceMembership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true },
  });
  if (!membership) return false;

  // Owners already returned; map membership → matrix role row
  const roleForMatrix =
    membership.role === 'MANAGER'
      ? 'MANAGER'
      : membership.role === 'MEMBER'
        ? 'MEMBER'
        : membership.role === 'GUEST'
          ? 'GUEST'
          : null;
  if (!roleForMatrix) return false;

  const perm = await prisma.permission.findUnique({
    where: { code: 'EDIT_ACTIVITIES' },
    select: { id: true },
  });
  if (!perm) return false;

  const row = await prisma.workspaceRolePermission.findUnique({
    where: {
      workspaceId_role_permissionId: {
        workspaceId,
        role: roleForMatrix,
        permissionId: perm.id,
      },
    },
    select: { enabled: true },
  });
  return row?.enabled === true;
}

/**
 * NG-788-P4 — create REFERENCE from durable TAG_ACTIVITY_REFERENCE intents (idempotent).
 * Mirrors nogira-core tag-activity-reference.service.
 */
export async function applyTagActivityReference(args: {
  db?: Db;
  sourceKind: MentionSourceKind;
  sourceId: string;
  parentActivityId?: string | null;
  targetActivityId: string;
  actorUserId: string;
  actorGlobalRole?: string;
}): Promise<TagReferenceApplyResult> {
  const db = args.db ?? prisma;

  let sourceType: 'ACTIVITY' = 'ACTIVITY';
  let sourceId: string;
  let targetType: 'ACTIVITY' | 'WIKI_PAGE';
  let targetId: string;

  if (args.sourceKind === 'WIKI_PAGE') {
    sourceId = args.targetActivityId;
    targetType = 'WIKI_PAGE';
    targetId = args.sourceId;
  } else {
    const parentId =
      args.sourceKind === 'ACTIVITY'
        ? args.sourceId
        : args.parentActivityId ?? null;
    if (!parentId) {
      return { status: 'invalid', message: 'Missing parent activity for comment reference' };
    }
    sourceId = parentId;
    targetType = 'ACTIVITY';
    targetId = args.targetActivityId;
  }

  if (sourceType === 'ACTIVITY' && targetType === 'ACTIVITY' && sourceId === targetId) {
    return { status: 'skipped_self' };
  }

  // ACTIVITY→ACTIVITY REFERENCE and ACTIVITY→WIKI_PAGE REFERENCE are allowed (registry parity)
  if (
    !(
      (sourceType === 'ACTIVITY' && targetType === 'ACTIVITY') ||
      (sourceType === 'ACTIVITY' && targetType === 'WIKI_PAGE')
    )
  ) {
    return { status: 'invalid', message: 'REFERENCE not allowed for this endpoint pair' };
  }

  const sourceActivity = await db.activity.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, archivedAt: true },
  });
  if (!sourceActivity || sourceActivity.archivedAt) {
    return { status: 'not_found', message: 'Source activity not found' };
  }

  if (targetType === 'ACTIVITY') {
    const target = await db.activity.findUnique({
      where: { id: targetId },
      select: { id: true, archivedAt: true },
    });
    if (!target || target.archivedAt) {
      return { status: 'not_found', message: 'Target activity not found' };
    }
  } else {
    const page = await db.wikiPage.findFirst({
      where: { id: targetId, archivedAt: null },
      select: { id: true },
    });
    if (!page) {
      return { status: 'not_found', message: 'Wiki page not found' };
    }
  }

  const mayLink = await canEditActivities(
    args.actorUserId,
    sourceActivity.workspaceId,
    args.actorGlobalRole,
  );
  if (!mayLink) {
    // Owner lock: silent skip — inline tag already saved; no email / no user noise
    return {
      status: 'permission_denied',
      message: 'Inline reference saved; relationship was not created (insufficient permission)',
    };
  }

  const existing = await db.entityRelationship.findUnique({
    where: {
      sourceType_sourceId_targetType_targetId: {
        sourceType,
        sourceId,
        targetType,
        targetId,
      },
    },
    select: { id: true, relationshipType: true },
  });

  if (existing) {
    if (existing.relationshipType === 'REFERENCE') {
      return {
        status: 'already_exists',
        relationshipId: existing.id,
        relationshipType: existing.relationshipType,
      };
    }
    return {
      status: 'skipped_other_edge',
      relationshipId: existing.id,
      relationshipType: existing.relationshipType,
    };
  }

  const created = await db.entityRelationship.create({
    data: {
      sourceType,
      sourceId,
      targetType,
      targetId,
      relationshipType: 'REFERENCE',
      createdByUserId: args.actorUserId,
      linkedAt: new Date(),
      metadata: { source: 'tagging', sourceKind: args.sourceKind },
    },
    select: { id: true },
  });

  return { status: 'created', relationshipId: created.id };
}
