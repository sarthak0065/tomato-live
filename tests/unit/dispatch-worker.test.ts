import { describe, expect, it, vi } from 'vitest';
import type { DispatchService } from '../../src/dispatch/service.js';
import { startDispatchWorker } from '../../src/dispatch/worker.js';

describe('dispatch worker concurrency', () => {
  it('starts four parallel loops, runs maintenance once and awaits every worker during shutdown', async () => {
    const releases: Array<(value: boolean) => void> = [];

    const runOnce = vi.fn(() => new Promise<boolean>((resolve) => {
      releases.push(resolve);
    }));

    const service = { runOnce } as unknown as DispatchService;
    const onError = vi.fn();
    const maintenance = vi.fn(async () => {});
    const worker = startDispatchWorker(service, onError, {
      run: maintenance,
      onError,
    }, 4);

    let stopped = false;
    let stopping: Promise<void> | undefined;

    try {
      expect(runOnce).toHaveBeenCalledTimes(4);
      expect(maintenance).toHaveBeenCalledTimes(1);

      stopping = worker.stop().then(() => {
        stopped = true;
      });

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopped).toBe(false);

      for (const release of releases.slice(0, 3)) {
        release(false);
      }

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopped).toBe(false);

      releases[3]!(false);
      await stopping;
      expect(stopped).toBe(true);
    } finally {
      stopping ??= worker.stop();
      for (const release of releases) {
        release(false);
      }
      await stopping;
    }

    expect(runOnce).toHaveBeenCalledTimes(4);
    expect(maintenance).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });
});
