import { describe, expect, it } from 'vitest';
import { assertLegalTransition } from '../../src/orders/state.js';

describe('order state machine', () => {
  it.each([
    ['PLACED', 'ACCEPTED'],
    ['ACCEPTED', 'READY'],
    ['READY', 'PICKED_UP'],
    ['PICKED_UP', 'DELIVERED'],
    ['PLACED', 'CANCELLED'],
    ['ACCEPTED', 'CANCELLED'],
    ['READY', 'CANCELLED'],
  ] as const)('permits %s to %s', (from, to) => {
    expect(() => assertLegalTransition(from, to, 'PAID')).not.toThrow();
  });

  it.each([
    ['PLACED', 'READY'],
    ['PLACED', 'PLACED'],
    ['READY', 'ACCEPTED'],
    ['READY', 'DELIVERED'],
    ['PICKED_UP', 'CANCELLED'],
    ['DELIVERED', 'CANCELLED'],
    ['DELIVERED', 'READY'],
    ['CANCELLED', 'PLACED'],
  ] as const)('rejects %s to %s', (from, to) => {
    expect(() => assertLegalTransition(from, to, 'PAID')).toThrow(
      expect.objectContaining({ statusCode: 409, code: 'ILLEGAL_TRANSITION' }),
    );
  });

  it('rejects accepting an unpaid order', () => {
    expect(() => assertLegalTransition('PLACED', 'ACCEPTED', 'UNPAID')).toThrow(
      expect.objectContaining({ statusCode: 409, code: 'PAYMENT_REQUIRED' }),
    );
  });

  it('allows cancellation of an unpaid placed order', () => {
    expect(() => assertLegalTransition('PLACED', 'CANCELLED', 'UNPAID')).not.toThrow();
  });
});
