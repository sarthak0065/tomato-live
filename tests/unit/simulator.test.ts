import { describe, expect, it } from 'vitest';
import { parseSimulatorOptions, riderPosition, parseTrackingFrame } from '../../scripts/simulator.js';

describe('HTTP simulator', () => {
  it('defaults to the competition G2 workload with bounded execution', () => {
    expect(parseSimulatorOptions({ PAYMENT_WEBHOOK_SECRET: 'test' })).toMatchObject({
      riders: 100, orders: 200, durationMs: 120_000, pingMs: 5000, timeoutMs: 240_000, checkAi: false,
    });
  });

  it('rejects invalid settings rather than starting an unbounded workload', () => {
    expect(() => parseSimulatorOptions({ PAYMENT_WEBHOOK_SECRET: 'test', SIMULATOR_RIDERS: '0' })).toThrow('SIMULATOR_RIDERS');
    expect(() => parseSimulatorOptions({ PAYMENT_WEBHOOK_SECRET: 'test', SIMULATOR_URL: 'file:///tmp/test' })).toThrow('SIMULATOR_URL');
    expect(() => parseSimulatorOptions({ PAYMENT_WEBHOOK_SECRET: 'test', SIMULATOR_TIMEOUT_MS: '1000' })).toThrow('SIMULATOR_TIMEOUT_MS');
    expect(() => parseSimulatorOptions({})).toThrow('PAYMENT_WEBHOOK_SECRET');
  });

  it('moves riders deterministically within a small area of the pickup', () => {
    const first = riderPosition(42, 2, 0);
    const next = riderPosition(42, 2, 1);
    expect(first).toEqual(riderPosition(42, 2, 0));
    expect(next).not.toEqual(first);
    expect(riderPosition(43, 2, 0)).not.toEqual(first);
    expect(Math.abs(first.lat - 19.076)).toBeLessThan(0.002);
    expect(Math.abs(first.lng - 72.8777)).toBeLessThan(0.002);
  });

  it('parses tracking frames and ignores heartbeat comments', () => {
    const payload = { order_id: 'order', status: 'READY', rider_id: 'rider', location: { lat: 19, lng: 72 }, eta_seconds: 10 };
    expect(parseTrackingFrame(`id: 12\nevent: location\ndata: ${JSON.stringify(payload)}`)).toEqual({ id: 12n, event: 'location', data: payload });
    expect(parseTrackingFrame(': heartbeat')).toBeNull();
    expect(() => parseTrackingFrame('id: invalid\nevent: location\ndata: {}')).toThrow();
  });
});
