import type { TrackingEvent } from './service.js';

interface Sink {
  destroyed: boolean;
  writableEnded: boolean;
  write(frame: string): boolean;
  once(event: 'drain'|'close'|'error', listener: () => void): unknown;
  off(event: 'drain'|'close'|'error', listener: () => void): unknown;
}

export function encodeEvent(event: TrackingEvent): string {
  return `id: ${event.sequence}\nevent: ${event.event_type}\ndata: ${JSON.stringify(event.payload)}\n\n`;
}

export async function writeSseFrame(sink: Sink, frame: string, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
  if (signal.aborted || sink.destroyed || sink.writableEnded) return false;
  if (sink.write(frame)) return true;
  // Keep at most one pending frame. All outcomes remove listeners.
  return new Promise<boolean>(resolve => {
    const finish = (success:boolean) => {
      clearTimeout(timer); sink.off('drain',drain); sink.off('close',closed); sink.off('error',closed); signal.removeEventListener('abort',closed); resolve(success);
    };
    const drain = () => finish(true);
    const closed = () => finish(false);
    const timer = setTimeout(closed,timeoutMs);
    sink.once('drain',drain); sink.once('close',closed); sink.once('error',closed); signal.addEventListener('abort',closed,{once:true});
    if (signal.aborted || sink.destroyed || sink.writableEnded) closed();
  });
}
