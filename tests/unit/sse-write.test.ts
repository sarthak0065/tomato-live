import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { writeSseFrame } from '../../src/tracking/stream.js';

class BlockedSink extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  writes: string[] = [];
  write(frame: string) { this.writes.push(frame); return false; }
}

describe('SSE backpressure', () => {
  it('waits for drain before reporting delivery and removes listeners', async () => {
    const sink = new BlockedSink(); const controller = new AbortController();
    const pending = writeSseFrame(sink, 'data: {}\n\n', controller.signal, 1000);
    sink.emit('drain'); expect(await pending).toBe(true);
    expect(sink.writes).toHaveLength(1); expect(sink.listenerCount('drain')).toBe(0);
  });
  it('returns failure for stalled consumers and disconnection without further writes', async () => {
    const sink = new BlockedSink(); const controller = new AbortController();
    expect(await writeSseFrame(sink,'data: {}\n\n',controller.signal,10)).toBe(false);
    const pending=writeSseFrame(sink,'data: {}\n\n',controller.signal,1000);controller.abort();expect(await pending).toBe(false);
    expect(await writeSseFrame(sink,'data: {}\n\n',controller.signal,1000)).toBe(false);
    expect(sink.writes).toHaveLength(2);expect(sink.listenerCount('drain')).toBe(0);
  });
});
