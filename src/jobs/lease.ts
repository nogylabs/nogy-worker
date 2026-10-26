export type JobStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED';

export type LeaseJob = {
  id: string;
  status: JobStatus;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  attempts: number;
  availableAt: number;
  startedAt: number | null;
};

export function claimJob(
  job: LeaseJob,
  now: number,
  token: string,
  ttlMs: number,
  legacyAgeMs: number,
): LeaseJob | null {
  if (job.availableAt > now) return null;
  if (job.status === 'DONE' || job.status === 'FAILED') return null;
  const pending = job.status === 'PENDING';
  const expired =
    job.status === 'PROCESSING' && job.leaseExpiresAt != null && job.leaseExpiresAt <= now;
  const legacy =
    job.status === 'PROCESSING' &&
    job.leaseOwner == null &&
    job.startedAt != null &&
    now - job.startedAt >= legacyAgeMs;
  if (!pending && !expired && !legacy) return null;
  return {
    ...job,
    status: 'PROCESSING',
    leaseOwner: token,
    leaseExpiresAt: now + ttlMs,
    attempts: job.attempts + 1,
    startedAt: now,
  };
}

export function renewJob(job: LeaseJob, token: string, now: number, ttlMs: number): LeaseJob | null {
  if (job.status !== 'PROCESSING' || job.leaseOwner !== token) return null;
  return { ...job, leaseExpiresAt: now + ttlMs };
}

export function finishJob(
  job: LeaseJob,
  token: string,
  status: 'DONE' | 'FAILED' | 'PENDING',
  availableAt?: number,
): LeaseJob | null {
  if (job.status !== 'PROCESSING' || job.leaseOwner !== token) return null;
  if (status === 'PENDING') {
    return {
      ...job,
      status,
      leaseOwner: null,
      leaseExpiresAt: null,
      availableAt: availableAt ?? job.availableAt,
    };
  }
  return { ...job, status, leaseOwner: null, leaseExpiresAt: null };
}

/** Commit a claim only when status and lease token are still the values that were read. */
export function commitClaim(stored: LeaseJob, read: LeaseJob, next: LeaseJob): LeaseJob | null {
  if (stored.status !== read.status || stored.leaseOwner !== read.leaseOwner || stored.leaseExpiresAt !== read.leaseExpiresAt) {
    return null;
  }
  return next;
}
