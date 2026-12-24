import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  streamTracking,
  getTrackingSnapshot,
  TrackingHttpError,
  type TrackingEvent,
} from './tracking';

const actor = {
  id: 'customer-test',
  token: 'test-token',
};

const orderId = 'order-test';

const payload = {
  order_id: orderId,
  status: 'READY',
  rider_id: 'rider-test',
  location: { lat: 28.61, lng: 77.20 },
  eta_seconds: 120,
};

function frame(
  sequence: string,
  eventType: string,
  data: unknown = payload,
) {
  return `id: ${sequence}\nevent: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
}

function mockStream(...chunks: string[]) {
  const encoder = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  const fetchMock = vi.fn().mockResolvedValue(
    new Response(body, {
      headers: { 'Content-Type': 'text/event-stream' },
    }),
  );

  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function collect(cursor?: string) {
  const events: TrackingEvent[] = [];

  await streamTracking(
    actor,
    orderId,
    new AbortController().signal,
    event => events.push(event),
    cursor,
  );

  return events;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('frontend SSE tracking client', () => {
  it('parses an authenticated snapshot', async () => {
    const fetchMock = mockStream(frame('1', 'snapshot'));
    const events = await collect();

    expect(events).toEqual([
      {
        sequence: '1',
        event_type: 'snapshot',
        payload,
      },
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/orders/${orderId}/track`,
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.any(Headers),
      }),
    );

    const headers = fetchMock.mock.calls[0]?.[1].headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer test-token');
    expect(headers.get('Accept')).toBe('text/event-stream');
  });

  it('handles fragmented network chunks', async () => {
    const message = frame('1', 'snapshot');

    mockStream(
      message.slice(0, 12),
      message.slice(12, 40),
      message.slice(40),
    );

    expect(await collect()).toHaveLength(1);
  });

  it('ignores heartbeat frames', async () => {
    mockStream(
      ': heartbeat\n\n',
      frame('1', 'snapshot'),
      ': heartbeat\n\n',
    );

    expect(await collect()).toHaveLength(1);
  });

  it('suppresses duplicate events', async () => {
    mockStream(
      frame('1', 'snapshot'),
      frame('2', 'location'),
      frame('2', 'location'),
      frame('3', 'status'),
    );

    expect((await collect()).map(event => event.sequence))
      .toEqual(['1', '2', '3']);
  });

  it('rejects sequence gaps', async () => {
    mockStream(
      frame('1', 'snapshot'),
      frame('3', 'location'),
    );

    await expect(collect()).rejects.toThrow('sequence gap');
  });

  it('rejects payloads belonging to another order', async () => {
    mockStream(frame('1', 'snapshot', {
      ...payload,
      order_id: 'different-order',
    }));

    await expect(collect()).rejects.toThrow('Invalid tracking payload');
  });

  it('rejects invalid geographic coordinates', async () => {
    mockStream(frame('1', 'snapshot', {
      ...payload,
      location: { lat: 91, lng: 77 },
    }));

    await expect(collect()).rejects.toThrow('Invalid tracking payload');
  });

  it('rejects negative ETA values', async () => {
    mockStream(frame('1', 'snapshot', {
      ...payload,
      eta_seconds: -1,
    }));

    await expect(collect()).rejects.toThrow('Invalid tracking payload');
  });

  it('rejects unknown event types', async () => {
    mockStream(frame('1', 'unexpected'));

    await expect(collect()).rejects.toThrow('Unknown tracking event');
  });

  it('rejects invalid sequence identifiers', async () => {
    mockStream(frame('invalid', 'snapshot'));

    await expect(collect()).rejects.toThrow('Invalid tracking sequence');
  });

  it('rejects oversized frames', async () => {
    mockStream('x'.repeat(65537) + '\n\n');

    await expect(collect()).rejects.toThrow('exceeds size limit');
  });

  it('sends the replay cursor and accepts subsequent events', async () => {
    const fetchMock = mockStream(frame('11', 'location'));

    expect((await collect('10')).map(event => event.sequence))
      .toEqual(['11']);

    const headers = fetchMock.mock.calls[0]?.[1].headers as Headers;
    expect(headers.get('Last-Event-ID')).toBe('10');
  });

  it('accepts a replacement snapshot after cursor recovery', async () => {
    mockStream(
      frame('2', 'snapshot'),
      frame('3', 'location'),
    );

    expect((await collect('100')).map(event => event.sequence))
      .toEqual(['2', '3']);
  });

  it('exposes rate-limit retry timing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(null, {
        status: 429,
        headers: { 'Retry-After': '60' },
      }),
    ));

    await expect(collect()).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 60000,
    });
  });

  it('exposes authorization failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(null, { status: 401 }),
    ));

    await expect(collect()).rejects.toBeInstanceOf(TrackingHttpError);
  });

  it('rejects non-SSE responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('{}', {
        headers: { 'Content-Type': 'application/json' },
      }),
    ));

    await expect(collect()).rejects.toThrow('Invalid tracking response');
  });

  it('returns a one-shot tracking snapshot', async () => {
    mockStream(frame('1', 'snapshot'));

    await expect(getTrackingSnapshot(actor, orderId))
      .resolves.toEqual(payload);
  });

  it('rejects a stream without a snapshot', async () => {
    mockStream(': heartbeat\n\n');

    await expect(getTrackingSnapshot(actor, orderId))
      .rejects.toThrow('Tracking snapshot was not received');
  });
});