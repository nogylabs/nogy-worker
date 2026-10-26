import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveModes } from './mode-registry.js';

describe('WORKER_MODE', () => {
  it('accepts email, notification, and all', () => {
    assert.deepEqual(resolveModes('email'), ['email']);
    assert.deepEqual(resolveModes('notification'), ['notification']);
    assert.deepEqual(resolveModes('all'), ['email', 'notification']);
  });

  it('rejects unknown and reserved modes', () => {
    assert.throws(() => resolveModes('automation'), /reserved/);
    assert.throws(() => resolveModes('maintenance'), /reserved/);
    assert.throws(() => resolveModes('integration'), /reserved/);
    assert.throws(() => resolveModes('sms'), /not supported/);
    assert.throws(() => resolveModes(''), /not supported/);
  });
});
