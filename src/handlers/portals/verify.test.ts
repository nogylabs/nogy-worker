import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { verifyDns, type Check } from './verify.js';
const job: Check = { id: 'test', kind: 'DNS', generation: 3, leaseToken: 'leased', hostname: 'docs.example.test', portalId: 'portal',
  hash: createHash('sha256').update('docs.example.test\nportal\n3\nproof').digest('hex'), addresses: ['192.0.2.1'], dnsTarget: 'edge.example.test' };
const dns = { resolveTxt: async () => [['pro','of']], resolveCname: async (name: string) => name === job.hostname ? ['edge.example.test.'] : [],
  resolve4: async () => ['192.0.2.1'], resolve6: async () => [] };
test('DNS proof requires the current generation and exclusively approved routing', async () => {
  assert.equal(await verifyDns(job, dns),'OK');
  assert.equal(await verifyDns({ ...job, generation: 4 },dns),'TXT_MISSING');
  assert.equal(await verifyDns(job,{ ...dns, resolve6: async () => ['2001:db8::42'] }),'ROUTING_MISMATCH');
  assert.equal(await verifyDns(job,{ ...dns, resolveCname: async () => [job.hostname] }),'ROUTING_MISMATCH');
  assert.equal(await verifyDns(job,{ ...dns, resolveTxt: async () => { throw Error('timeout'); } }),'TRANSIENT');
});
