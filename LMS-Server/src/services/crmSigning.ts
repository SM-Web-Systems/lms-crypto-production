import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** Settings for the CRM integration. Both directions are off unless their switch is "true" and their secret is set. */
export function crmConfig() {
  const env = process.env;
  const secrets = (value: string | undefined) => (value ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
  const intakeUrl = (env.CRM_INTAKE_URL ?? '').trim();
  const intakeSecret = (env.CRM_INTAKE_SECRET ?? '').trim();
  const actionsSecrets = secrets(env.CRM_ACTIONS_SECRET);
  return {
    syncEnabled: env.CRM_SYNC_ENABLED === 'true' && !!intakeUrl && !!intakeSecret,
    actionsEnabled: env.CRM_ACTIONS_ENABLED === 'true' && actionsSecrets.length > 0,
    intakeUrl,
    intakeSource: (env.CRM_INTAKE_SOURCE ?? '').trim() || 'lms-helpdesk',
    intakeSecret,
    actionsSecrets,
  };
}

export const crmIntakePath = '/internal/intake';
export const crmActionsPath = '/internal/crm/ticket-actions';

export type SignedHeaders = {
  timestamp: string;
  nonce: string;
  idempotencyKey: string;
  bodySha256: string;
  source: string;
};

export function sha256Hex(body: string | Buffer): string {
  return createHash('sha256').update(body).digest('hex');
}

/** The seven-line canonical string from the shared spec, joined with \n and no trailing newline. */
export function canonicalString(path: string, headers: SignedHeaders): string {
  return ['POST', path, headers.timestamp, headers.nonce, headers.idempotencyKey, headers.bodySha256, headers.source].join('\n');
}

export function signCanonical(secret: string, path: string, headers: SignedHeaders): string {
  return createHmac('sha256', secret).update(canonicalString(path, headers)).digest('hex');
}

/** Constant-time check against every live secret (two can be live during rotation). */
export function signatureMatches(secrets: string[], path: string, headers: SignedHeaders, signature: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(signature)) return false;
  const given = Buffer.from(signature, 'hex');
  let ok = false;
  for (const secret of secrets) {
    const expected = Buffer.from(signCanonical(secret, path, headers), 'hex');
    if (expected.length === given.length && timingSafeEqual(expected, given)) ok = true;
  }
  return ok;
}
