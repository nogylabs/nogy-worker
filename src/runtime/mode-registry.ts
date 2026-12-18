export type WorkerMode = 'email' | 'notification' | 'portals';

const FUTURE = new Set(['automation', 'maintenance', 'integration']);

export function resolveModes(raw: string | undefined): WorkerMode[] {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'email') return ['email'];
  if (value === 'notification') return ['notification'];
  if (value === 'portals') return ['portals'];
  if (value === 'all' && process.env.PORTAL_CHECK_SOCKET) return ['email', 'notification', 'portals'];
  if (value === 'all') return ['email', 'notification'];
  if (FUTURE.has(value)) {
    throw new Error(`WORKER_MODE=${value} is reserved and is not implemented`);
  }
  throw new Error(`WORKER_MODE=${raw ?? ''} is not supported`);
}
