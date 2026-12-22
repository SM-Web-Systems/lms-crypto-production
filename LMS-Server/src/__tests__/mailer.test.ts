import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createTransport } = vi.hoisted(() => ({ createTransport: vi.fn((options: object) => ({ options, sendMail: vi.fn() })) }));
vi.mock('nodemailer', () => ({ createTransport, default: { createTransport } }));

describe('shared SMTP transports', () => {
  beforeEach(() => {
    createTransport.mockClear();
    vi.resetModules();
    vi.stubEnv('SMTP_HOST', 'smtp.example.invalid');
  });

  it('pools one connection per transport and stays under the 5 per second server limit together', async () => {
    const { urgentTransport, bulkTransport, mailRates } = await import('../services/mailer.js');
    const urgent = urgentTransport() as unknown as { options: Record<string, unknown> };
    const bulk = bulkTransport() as unknown as { options: Record<string, unknown> };
    for (const transport of [urgent, bulk]) {
      expect(transport.options).toMatchObject({ pool: true, maxConnections: 1, rateDelta: 1000, requireTLS: true });
    }
    expect(urgent.options.rateLimit).toBe(mailRates.urgent);
    expect(bulk.options.rateLimit).toBe(mailRates.bulk);
    expect(mailRates.urgent + mailRates.bulk).toBeLessThan(5);
    // The mail server refuses an 11th message on one SMTP session.
    for (const transport of [urgent, bulk]) expect(transport.options.maxMessages as number).toBeLessThanOrEqual(10);
    expect(urgent).not.toBe(bulk);
  });

  it('reuses the same transport for every send and has none without SMTP', async () => {
    const { urgentTransport, bulkTransport } = await import('../services/mailer.js');
    expect(urgentTransport()).toBe(urgentTransport());
    expect(bulkTransport()).toBe(bulkTransport());
    expect(createTransport).toHaveBeenCalledTimes(2);
    vi.stubEnv('SMTP_HOST', '');
    vi.resetModules();
    const fresh = await import('../services/mailer.js');
    expect(fresh.urgentTransport()).toBeNull();
    expect(fresh.bulkTransport()).toBeNull();
  });
});
