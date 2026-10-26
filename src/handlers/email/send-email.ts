import nodemailer from 'nodemailer';
import prisma from '../../platform/persistence/prisma.js';
import { smtpConfigFromEnv, type SmtpEnvConfig } from '../../platform/email/smtp-env.js';

type EffectiveSmtp = SmtpEnvConfig & { source: 'instance' | 'env' };

const INSTANCE_SMTP_SELECT = {
  smtpEnabled: true,
  smtpHost: true,
  smtpPort: true,
  smtpUsername: true,
  smtpPassword: true,
  smtpSecure: true,
  fromEmail: true,
  fromName: true,
  replyToEmail: true,
} as const;

export async function resolveEffectiveSmtp(): Promise<EffectiveSmtp | null> {
  const settings = await prisma.instanceSettings.findUnique({
    where: { id: 'INSTANCE' },
    select: INSTANCE_SMTP_SELECT,
  });
  if (
    settings?.smtpEnabled &&
    settings.smtpHost &&
    settings.smtpPort &&
    settings.smtpUsername &&
    settings.smtpPassword
  ) {
    return {
      host: settings.smtpHost,
      port: settings.smtpPort,
      secure: settings.smtpSecure || false,
      username: settings.smtpUsername,
      password: settings.smtpPassword,
      fromEmail: settings.fromEmail || settings.smtpUsername,
      fromName: settings.fromName,
      replyToEmail: settings.replyToEmail || settings.fromEmail,
      source: 'instance',
    };
  }
  const fromEnv = smtpConfigFromEnv();
  return fromEnv ? { ...fromEnv, source: 'env' } : null;
}

export async function isSmtpReady(): Promise<boolean> {
  return Boolean(await resolveEffectiveSmtp());
}

export type SendEmailResult = {
  sent: boolean;
  messageId: string | null;
  accepted: string[];
};

function addressOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'address' in value) {
    const address = (value as { address?: unknown }).address;
    if (typeof address === 'string') return address;
  }
  return '';
}

export async function sendEmail(options: {
  to: string;
  subject: string;
  html: string;
  text?: string;
}): Promise<SendEmailResult> {
  const failed: SendEmailResult = { sent: false, messageId: null, accepted: [] };
  const smtp = await resolveEffectiveSmtp();
  if (!smtp) return failed;
  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: { user: smtp.username, pass: smtp.password },
  });
  const info = await transporter.sendMail({
    from: smtp.fromName ? `"${smtp.fromName}" <${smtp.fromEmail}>` : smtp.fromEmail,
    to: options.to,
    subject: options.subject,
    text: options.text || '',
    html: options.html,
    replyTo: smtp.replyToEmail || undefined,
  });
  const accepted = (info.accepted ?? []).map(addressOf).filter(Boolean);
  return { sent: accepted.length > 0, messageId: info.messageId ?? null, accepted };
}
