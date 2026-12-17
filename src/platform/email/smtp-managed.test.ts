import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { transportSecurity, smtpConfigFromEnv } from './smtp-env.js';

describe('hosted SMTP', () => {
  const config = {
    NOGY_SMTP_MANAGED: 'true', NOGY_SMTP_ENABLED: 'true',
    NOGY_SMTP_HOST: 'email-smtp.eu-west-2.amazonaws.com', NOGY_SMTP_PORT: '2587',
    NOGY_SMTP_USERNAME: 'fixture', NOGY_SMTP_PASSWORD: 'fixture',
    NOGY_SMTP_FROM_EMAIL: 'acme@nogy.app', NOGY_SMTP_FROM_NAME: 'Acme via NoGy',
    NOGY_SMTP_SECURE: 'false', FRONTEND_URL: 'https://acme.nogy.app',
  };
  it('resolves without reading or copying any database credentials', async () => {
    const original = process.env;
    try {
      process.env = { ...original, ...config };
      const { resolveEffectiveSmtp } = await import('../../handlers/email/send-email.js');
      assert.equal((await resolveEffectiveSmtp())?.fromEmail, 'acme@nogy.app');
      delete process.env.NOGY_SMTP_PASSWORD;
      assert.equal(await resolveEffectiveSmtp(), null);
    } finally {
      process.env = original;
    }
  });
  it('requires authenticated STARTTLS and the assigned sender', () => {
    assert.equal(smtpConfigFromEnv(config)?.fromEmail, 'acme@nogy.app');
    assert.equal(transportSecurity(config).requireTLS, true);
    assert.deepEqual(transportSecurity({}), {});
    for (const key of Object.keys(config).filter(k => k !== 'NOGY_SMTP_MANAGED')) {
      assert.equal(smtpConfigFromEnv({ ...config, [key]: '', SMTP_PASS: 'legacy' }), null, key);
    }
    for (const override of [
      { NOGY_SMTP_HOST: 'other.invalid' }, { NOGY_SMTP_FROM_EMAIL: 'other@nogy.app' },
      { NOGY_SMTP_SECURE: 'true' }, { NOGY_SMTP_PORT: '587' }, { NOGY_SMTP_ENABLED: 'false' },
    ]) assert.equal(smtpConfigFromEnv({ ...config, ...override }), null);
  });
});
