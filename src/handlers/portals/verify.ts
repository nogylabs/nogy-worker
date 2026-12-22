import { createHash } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';

export type Check = {
  id: string; kind: 'DNS' | 'HTTPS'; generation: number; leaseToken: string;
  hostname: string; portalId: string; hash: string; addresses: string[]; dnsTarget: string | null;
};
export type Outcome = 'OK' | 'TXT_MISSING' | 'ROUTING_MISMATCH' | 'HTTPS_PENDING' | 'TRANSIENT';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
interface Lookup {
  resolveTxt(name: string): Promise<string[][]>;
  resolveCname(name: string): Promise<string[]>;
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
}

async function optional<T>(p: Promise<T[]>): Promise<T[]> {
  try { return await p; } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENODATA' || code === 'ENOTFOUND') return [];
    throw err;
  }
}

function canon(ip: string) {
  return isIP(ip) === 6 ? new URL('http://[' + ip + ']').hostname : ip;
}

export async function verifyDns(job: Check, resolver: Lookup): Promise<Outcome> {
  try {
    const txt = await optional(resolver.resolveTxt('_nogy-verification.' + job.hostname));
    if (!txt.some(parts => hash([job.hostname, job.portalId, job.generation, parts.join('')].join('\n')) === job.hash)) return 'TXT_MISSING';
    let name = job.hostname;
    const visited = new Set<string>();
    while (true) {
      if (visited.size >= 9 || visited.has(name)) return 'ROUTING_MISMATCH';
      visited.add(name);
      const cnames = await optional(resolver.resolveCname(name));
      if (!cnames.length) break;
      if (cnames.length !== 1) return 'ROUTING_MISMATCH';
      name = cnames[0].toLowerCase().replace(/\.$/, '');
    }
    const [v4, v6] = await Promise.all([optional(resolver.resolve4(name)), optional(resolver.resolve6(name))]);
    const ips = [...v4, ...v6];
    const pinned = new Set(job.addresses.filter(ip => isIP(ip)).map(canon));
    if (!ips.length || !ips.every(ip => pinned.has(canon(ip)))) return 'ROUTING_MISMATCH';
    if (visited.size > 1 && job.dnsTarget && !visited.has(job.dnsTarget)) return 'ROUTING_MISMATCH';
    return 'OK';
  } catch { return 'TRANSIENT'; }
}

function verifyCertificate(job: Check, address: string): Promise<boolean> {
  return new Promise(resolve => {
    // Connect only to an installation-pinned IP. The claimed name is used for SNI and Host.
    const req = https.request({ hostname: address, port: 443, servername: job.hostname, rejectUnauthorized: true,
      method: 'GET', path: '/.well-known/nogy-ready', headers: { Host: job.hostname },
      signal: AbortSignal.timeout(3000), agent: false,
    }, res => {
      if (res.statusCode !== 200) { res.destroy(); resolve(false); return; }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('error', () => resolve(false));
      res.on('data', (part: Buffer) => {
        bytes += part.length;
        if (bytes > 128) { res.destroy(); resolve(false); }
        else chunks.push(part);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').trim() === hash('ready\n' + job.hash)));
    });
    req.on('error', () => resolve(false));
    req.end();
  });
}

export async function verify(job: Check): Promise<Outcome> {
  if (job.kind === 'DNS') {
    const resolver = new Resolver({ timeout: 3000, tries: 1 });
    const timer = setTimeout(() => resolver.cancel(), 10_000);
    try { return await verifyDns(job, resolver); } finally { clearTimeout(timer); }
  }
  if (!job.addresses.length || !job.addresses.every(ip => isIP(ip))) return 'HTTPS_PENDING';
  for (const ip of job.addresses) {
    if (!await verifyCertificate(job, ip)) return 'HTTPS_PENDING';
  }
  return 'OK';
}
