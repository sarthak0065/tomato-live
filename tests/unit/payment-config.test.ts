import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readPaymentSecret } from '../../src/payments/config.js';

describe('payment webhook configuration', () => {
  it.each([undefined, '', '   '])('rejects a missing or blank shared secret', (secret) => {
    expect(() => readPaymentSecret({ PAYMENT_WEBHOOK_SECRET: secret })).toThrow(/PAYMENT_WEBHOOK_SECRET/);
  });

  it('preserves the configured secret exactly for HMAC verification', () => {
    const secret = ` ${randomBytes(16).toString('hex')} `;
    expect(readPaymentSecret({ PAYMENT_WEBHOOK_SECRET: secret })).toBe(secret);
  });
});
