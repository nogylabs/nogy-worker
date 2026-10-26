import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimJob, commitClaim, finishJob, renewJob, type LeaseJob } from './lease.js';

const ttl = 120_000;
const legacyAge = 60_000;

function pending(over: Partial<LeaseJob> = {}): LeaseJob {
  return {
    id: 'job-1',
    status: 'PENDING',
    leaseOwner: null,
    leaseExpiresAt: null,
    attempts: 0,
    availableAt: 0,
    startedAt: null,
    ...over,
  };
}

describe('job lease fencing', () => {
  it('lets only one claimer keep a pending job', () => {
    const read = pending();
    const first = claimJob(read, 1_000, 'token-a', ttl, legacyAge);
    const second = claimJob(read, 1_000, 'token-b', ttl, legacyAge);
    assert.ok(first);
    assert.ok(second);
    const stored = commitClaim(read, read, first);
    assert.equal(stored?.leaseOwner, 'token-a');
    const lost = commitClaim(stored!, read, second!);
    assert.equal(lost, null);
    assert.equal(finishJob(stored!, 'token-b', 'DONE'), null);
    assert.equal(finishJob(stored!, 'token-a', 'DONE')?.status, 'DONE');
  });

  it('recovers an expired lease and blocks the crashed worker', () => {
    const claimed = claimJob(pending(), 1_000, 'token-a', ttl, legacyAge);
    assert.ok(claimed);
    const crashedAt = 1_000 + ttl + 1;
    assert.equal(renewJob(claimed, 'token-b', crashedAt, ttl), null);
    const recovered = claimJob(claimed, crashedAt, 'token-b', ttl, legacyAge);
    assert.equal(recovered?.leaseOwner, 'token-b');
    assert.equal(recovered?.attempts, 2);
    assert.equal(recovered?.status, 'PROCESSING');
    assert.equal(finishJob(recovered!, 'token-a', 'FAILED'), null);
    assert.equal(finishJob(recovered!, 'token-a', 'DONE'), null);
    assert.equal(finishJob(recovered!, 'token-b', 'DONE')?.status, 'DONE');
  });

  it('does not leave an expired processing job unclaimable', () => {
    const claimed = claimJob(pending(), 5_000, 'token-a', ttl, legacyAge);
    assert.ok(claimed);
    const again = claimJob(claimed, 5_000 + ttl, 'token-c', ttl, legacyAge);
    assert.equal(again?.status, 'PROCESSING');
    assert.notEqual(again?.leaseOwner, 'token-a');
  });

  it('reclaims a legacy processing row after the age and keeps attempts', () => {
    const legacy: LeaseJob = {
      ...pending(),
      status: 'PROCESSING',
      attempts: 1,
      startedAt: 0,
    };
    assert.equal(claimJob(legacy, legacyAge - 1, 'token-b', ttl, legacyAge), null);
    const recovered = claimJob(legacy, legacyAge, 'token-b', ttl, legacyAge);
    assert.equal(recovered?.attempts, 2);
    assert.equal(recovered?.leaseOwner, 'token-b');
  });

  it('allows the current token to renew and refuses other tokens', () => {
    const claimed = claimJob(pending(), 1_000, 'token-a', ttl, legacyAge);
    assert.ok(claimed);
    assert.equal(renewJob(claimed, 'other', 2_000, ttl), null);
    const renewed = renewJob(claimed, 'token-a', claimed.leaseExpiresAt! + 1, ttl);
    assert.equal(renewed?.leaseOwner, 'token-a');
    assert.ok((renewed?.leaseExpiresAt ?? 0) > claimed.leaseExpiresAt!);
  });
});
