import http from 'node:http';
import { verify, type Check } from './verify.js';

function post(socketPath: string, path: string, payload: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path, method: 'POST', headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(5000) }, res => {
      if (!res.statusCode || res.statusCode >= 300) { res.resume(); reject(Error('Portal check channel unavailable')); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (s: string) => { body += s; if (body.length > 65_536) res.destroy(Error('Oversized response')); });
      res.on('error', reject);
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.end(JSON.stringify(payload));
  });
}

export function startPortalChecks(socketPath: string) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await post(socketPath, '/internal/portal-mail', {});
      const { jobs }: { jobs: Check[] } = JSON.parse(await post(socketPath, '/internal/portal-checks/claim', {}));
      await Promise.all(jobs.map(async job => {
        const result = await verify(job);
        await post(socketPath, '/internal/portal-checks/' + job.id + '/result', { leaseToken: job.leaseToken, result });
      }));
    } catch { console.warn('[portal-checks] private channel unavailable; retrying'); }
    finally { running = false; }
  };
  void tick();
  setInterval(() => void tick(), 15_000).unref();
}
