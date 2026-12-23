import { setTimeout as delay } from 'node:timers/promises';
import type { DispatchService } from './service.js';

export function startDispatchWorker(service: DispatchService, onError: () => void): { stop: () => Promise<void> } {
  const controller = new AbortController();
  const run = async () => {
    while (!controller.signal.aborted) {
      try { if (await service.runOnce()) continue; }
      catch { onError(); }
      try { await delay(250, undefined, { signal: controller.signal }); }
      catch { if (!controller.signal.aborted) onError(); }
    }
  };
  const running = run();
  return { stop: async () => { controller.abort(); await running; } };
}
