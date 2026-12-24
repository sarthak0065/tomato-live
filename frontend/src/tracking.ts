import type { Actor, Coordinates, OrderStatus } from './api';

export type TrackingPayload = {
  order_id: string;
  status: OrderStatus;
  rider_id: string | null;
  location: Coordinates | null;
  eta_seconds: number | null;
};

export type TrackingEvent = {
  sequence: string;
  event_type: 'snapshot' | 'status' | 'assignment' | 'location';
  payload: TrackingPayload;
};

function isTrackingPayload(
  value: unknown,
  orderId: string,
): value is TrackingPayload {
  if (!value || typeof value !== 'object') return false;

  const p = value as Record<string, unknown>;

  if (p.order_id !== orderId) return false;

  if (
    typeof p.status !== 'string' ||
    ![
      'PLACED',
      'ACCEPTED',
      'READY',
      'PICKED_UP',
      'DELIVERED',
      'CANCELLED',
    ].includes(p.status)
  ) return false;

  if (
    p.rider_id !== null &&
    typeof p.rider_id !== 'string'
  ) return false;

  if (
    p.eta_seconds !== null &&
    (
      typeof p.eta_seconds !== 'number' ||
      !Number.isFinite(p.eta_seconds) ||
      p.eta_seconds < 0
    )
  ) return false;

  if (p.location !== null) {
    if (!p.location || typeof p.location !== 'object') {
      return false;
    }

    const location = p.location as Record<string, unknown>;

    if (
      typeof location.lat !== 'number' ||
      typeof location.lng !== 'number' ||
      !Number.isFinite(location.lat) ||
      !Number.isFinite(location.lng) ||
      Math.abs(location.lat) > 90 ||
      Math.abs(location.lng) > 180
    ) return false;
  }

  return true;
}

export class TrackingHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly retryAfterMs: number,
  ) {
    super(`Tracking unavailable (HTTP ${status}).`);
    this.name = 'TrackingHttpError';
  }
}

export async function streamTracking(
  actor: Actor,
  orderId: string,
  signal: AbortSignal,
  onEvent: (event: TrackingEvent) => void,
  lastEventId?: string,
  onActivity?: () => void,
): Promise<void> {
  const headers = new Headers({
    Authorization: `Bearer ${actor.token}`,
    Accept: 'text/event-stream',
  });

  if (lastEventId !== undefined) {
    headers.set('Last-Event-ID', lastEventId);
  }

  const response = await fetch(
    `/api/orders/${encodeURIComponent(orderId)}/track`,
    { headers, signal, cache: 'no-store' },
  );

  if (!response.ok || !response.body) {
    const header = response.headers.get('Retry-After');
    const seconds = header === null ? NaN : Number(header);
    const delay = Number.isFinite(seconds)
      ? Math.min(300000, Math.max(1000, seconds * 1000))
      : 60000;

    throw new TrackingHttpError(response.status, delay);
  }

  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('Invalid tracking response.');
  }

  onActivity?.();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let cursor = lastEventId === undefined ? -1n : BigInt(lastEventId);

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      onActivity?.();

      buffer += decoder.decode(value, { stream: true });

      let boundary: number;

      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        if (boundary > 65536) {
          throw new Error('Tracking frame exceeds size limit.');
        }

        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        let sequence = '';
        let eventType = '';
        const data: string[] = [];

        for (const line of frame.split('\n')) {
          if (line.startsWith('id:')) sequence = line.slice(3).trim();
          if (line.startsWith('event:')) eventType = line.slice(6).trim();
          if (line.startsWith('data:')) data.push(line.slice(5).trim());
        }

        if (!data.length) continue;

        if (!/^\d{1,19}$/.test(sequence)) {
          throw new Error('Invalid tracking sequence.');
        }

        if (
          eventType !== 'snapshot' &&
          eventType !== 'status' &&
          eventType !== 'assignment' &&
          eventType !== 'location'
        ) {
          throw new Error('Unknown tracking event.');
        }

        const next = BigInt(sequence);

        if (eventType !== 'snapshot') {
          if (next <= cursor) continue;
          if (cursor >= 0n && next !== cursor + 1n) {
            throw new Error('Tracking sequence gap.');
          }
        }

        const payload: unknown = JSON.parse(data.join('\n'));

        if (!isTrackingPayload(payload, orderId)) {
          throw new Error('Invalid tracking payload.');
        }

        cursor = next;
        onEvent({
          sequence,
          event_type: eventType,
          payload,
        });
      }

      if (buffer.length > 65536) {
        throw new Error('Tracking frame exceeds size limit.');
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function getTrackingSnapshot(
  actor: Actor,
  orderId: string,
  signal?: AbortSignal,
): Promise<TrackingPayload> {
  const controller = new AbortController();
  const combined = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(10000),
    ...(signal ? [signal] : []),
  ]);

  let snapshot: TrackingPayload | undefined;

  try {
    await streamTracking(actor, orderId, combined, event => {
      if (event.event_type === 'snapshot') {
        snapshot = event.payload;
        controller.abort();
      }
    });
  } catch (cause) {
    if (!snapshot) throw cause;
  } finally {
    controller.abort();
  }

  if (!snapshot) {
    throw new Error('Tracking snapshot was not received.');
  }

  return snapshot;
}
