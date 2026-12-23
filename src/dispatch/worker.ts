import { setTimeout as delay } from 'node:timers/promises';
import type { DispatchService } from './service.js';

interface WorkerMaintenance { run: () => Promise<unknown>; onError: () => void; intervalMs?: number }

export function startDispatchWorker(service: DispatchService, onError: () => void, maintenance?: WorkerMaintenance): { stop: () => Promise<void> } {
  const controller = new AbortController();
  const run = async () => {
    while (!controller.signal.aborted) {
      try { if (await service.runOnce()) continue; }
      catch { onError(); }
      try { await delay(250, undefined, { signal: controller.signal }); }
      catch { if (!controller.signal.aborted) onError(); }
    }
  };
  const maintain = async (options: WorkerMaintenance) => {
    while (!controller.signal.aborted) {
      try { await options.run(); } catch { options.onError(); }
      try { await delay(options.intervalMs ?? 10_000, undefined, { signal: controller.signal }); }
      catch { if (!controller.signal.aborted) options.onError(); }
    }
  };
  const running = run();
  const maintaining = maintenance ? maintain(maintenance) : Promise.resolve();
  return { stop: async () => { controller.abort(); await Promise.all([running, maintaining]); } };
}
