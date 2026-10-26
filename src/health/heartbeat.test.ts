import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { heartbeatDatabaseUrl, heartbeatIntervalMs } from './heartbeat.js';

describe('heartbeat interval', () => {
  it('refuses an interval below five seconds', () => {
    process.env.HEARTBEAT_INTERVAL_MS = '1000';
    assert.equal(heartbeatIntervalMs(), 5_000);
    delete process.env.HEARTBEAT_INTERVAL_MS;
    assert.equal(heartbeatIntervalMs(), 15_000);
  });
});

describe('heartbeat database url', () => {
  it('keeps one connection for the heartbeat and leaves the work pool alone', () => {
    const url = heartbeatDatabaseUrl('postgresql://nogira_worker:secret@db:5432/nogira?connection_limit=2&pool_timeout=20&application_name=nogira-worker-local');
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('connection_limit'), '1');
    assert.equal(parsed.searchParams.get('pool_timeout'), '5');
    assert.equal(parsed.searchParams.get('application_name'), 'nogira-worker-heartbeat');
    assert.equal(parsed.username, 'nogira_worker');
    assert.equal(parsed.password, 'secret');
  });
});
