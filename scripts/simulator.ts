import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const near = { lat: 19.076, lng: 72.8777 };
const actor = z.object({ id: z.string().uuid(), token: z.string().min(1) });
const rider = actor.extend({ capacity: z.number().int().positive() });
const actorsSchema = z.object({ riders: z.array(rider), restaurants: z.array(actor), customers: z.array(actor) });
const orderSchema = z.object({ id: z.string().uuid(), status: z.string(), total: z.number() });
const offersSchema = z.object({ offers: z.array(z.object({ offer_id: z.string().uuid(), order_id: z.string().uuid() })) });
const ok = z.object({ status: z.literal('ok') });
const apiError = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const trackingData = z.object({ order_id: z.string(), status: z.string(), rider_id: z.string().nullable(),
  location: z.object({ lat: z.number(), lng: z.number() }).nullable(), eta_seconds: z.number().nullable() });
type Actor = z.infer<typeof actor>;
type Rider = z.infer<typeof rider>;
type Frame = { id: bigint; event: string; data: z.infer<typeof trackingData> };

export interface SimulatorOptions {
  url: string; secret: string; riders: number; orders: number; durationMs: number;
  pingMs: number; timeoutMs: number; seed: number; checkAi: boolean;
}

export function parseSimulatorOptions(env: NodeJS.ProcessEnv): SimulatorOptions {
  const integer = (key: string, fallback: number, min: number, max: number) => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${key}`);
    return value;
  };
  let url: URL;
  try { url = new URL(env.SIMULATOR_URL ?? 'http://127.0.0.1:3000'); }
  catch { throw new Error('Invalid SIMULATOR_URL'); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('Invalid SIMULATOR_URL (use HTTPS or local HTTP)');
  }
  const secret = env.PAYMENT_WEBHOOK_SECRET;
  if (!secret?.trim()) throw new Error('PAYMENT_WEBHOOK_SECRET is required');
  const durationMs = integer('SIMULATOR_DURATION_MS', 120_000, 0, 600_000);
  const timeoutMs = integer('SIMULATOR_TIMEOUT_MS', 240_000, durationMs + 10_000, 900_000);
  if (env.SIMULATOR_CHECK_AI !== undefined && !['true', 'false'].includes(env.SIMULATOR_CHECK_AI)) throw new Error('Invalid SIMULATOR_CHECK_AI');
  return { url: url.origin, secret, riders: integer('SIMULATOR_RIDERS', 100, 1, 500),
    orders: integer('SIMULATOR_ORDERS', 200, 1, 1000), durationMs, timeoutMs,
    pingMs: integer('SIMULATOR_PING_MS', 5000, 100, 5000), seed: integer('SIMULATOR_SEED', 42, 0, 2 ** 32 - 1),
    checkAi: env.SIMULATOR_CHECK_AI === 'true' };
}

export function riderPosition(seed: number, index: number, tick: number) {
  const angle = (seed * 0.618 + index * 2.399 + tick * 0.19) % (2 * Math.PI);
  const radius = 0.0003 + (index % 10) * 0.00012;
  return { lat: near.lat + Math.sin(angle) * radius, lng: near.lng + Math.cos(angle) * radius };
}

export function parseTrackingFrame(text: string): Frame | null {
  const lines = text.split(/\r?\n/);
  if (lines.every(line => line.startsWith(':') || !line)) return null;
  const id = lines.find(line => line.startsWith('id:'))?.slice(3).trim();
  const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
  if (!id || !/^\d+$/.test(id) || !event || !['snapshot', 'status', 'assignment', 'location'].includes(event)) throw new Error('Invalid SSE frame');
  const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
  return { id: BigInt(id), event, data: trackingData.parse(JSON.parse(data)) };
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

class Http {
  constructor(private readonly url: string, private readonly signal: AbortSignal) {}
  async json<T>(path: string, schema: z.ZodType<T>, expected: number, actor?: Actor, body?: unknown, extra?: Record<string, string>, raw?: string): Promise<T> {
    const headers = new Headers(extra);
    if (actor) headers.set('Authorization', `Bearer ${actor.token}`);
    if (body !== undefined || raw !== undefined) headers.set('Content-Type', 'application/json');
    let response: Response;
    try {
      response = await fetch(this.url + path, { method: body !== undefined || raw !== undefined ? 'POST' : 'GET', headers,
        body: raw ?? (body === undefined ? null : JSON.stringify(body)), redirect: 'error', signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]) });
    } catch (error) {
      if (this.signal.aborted) throw error;
      const cause = error instanceof Error ? error.cause : undefined;
      const code = typeof cause === 'object' && cause !== null && 'code' in cause ? String(cause.code) : 'no code';
      throw new Error(`${path} request failed (${error instanceof Error ? error.name : 'unknown'}, ${code})`);
    }
    if (response.status !== expected) { await response.body?.cancel(); throw new Error(`${path} returned ${response.status}, expected ${expected}`); }
    return schema.parse(await response.json());
  }
  async stream(path: string, customer: Actor, cursor?: bigint) {
    const controller = new AbortController();
    const headers = new Headers({ Authorization: `Bearer ${customer.token}`, Accept: 'text/event-stream' });
    if (cursor !== undefined) headers.set('Last-Event-ID', cursor.toString());
    const response = await fetch(this.url + path, { headers, redirect: 'error', signal: AbortSignal.any([this.signal, controller.signal]) });
    if (response.status !== 200 || !response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
      controller.abort(); throw new Error(`Tracking connection failed (${response.status})`);
    }
    return new TrackingStream(response.body.getReader(), controller, cursor);
  }
}

class TrackingStream {
  private buffer = '';
  private readonly decoder = new TextDecoder();
  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>, private readonly controller: AbortController, private cursor?: bigint) {}
  async next(orderId: string): Promise<Frame> {
    for (;;) {
      const boundary = /\r?\n\r?\n/.exec(this.buffer);
      if (boundary) {
        const frame = parseTrackingFrame(this.buffer.slice(0, boundary.index));
        this.buffer = this.buffer.slice(boundary.index + boundary[0].length);
        if (!frame) continue;
        check(frame.data.order_id === orderId, 'Tracking returned an unauthorized order');
        check(this.cursor === undefined || frame.id === this.cursor + 1n, 'SSE event loss, duplicate or ordering violation');
        this.cursor = frame.id;
        return frame;
      }
      const chunk = await this.reader.read();
      check(!chunk.done, 'Tracking stream closed before expected event');
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
      check(this.buffer.length <= 256_000, 'Unbounded SSE frame');
    }
  }
  async until(orderId: string, predicate: (frame: Frame) => boolean): Promise<Frame> {
    for (;;) { const frame = await this.next(orderId); if (predicate(frame)) return frame; }
  }
  close() { this.controller.abort(); void this.reader.cancel().catch(() => {}); }
}

interface PendingOrder { id: string; customer: Actor; readyAt: number; tracking?: TrackingStream }
export interface SimulatorResult {
  ordersCreated: number; delivered: number; riders: number; pings: number; assignments: number;
  duplicateAssignments: number; capacityViolations: number; assignmentP95Ms: number; assignmentMaxMs: number;
  submissionMs: number; assignmentWindowMs: number; assignmentsWithin120s: number; deliveryWindowMs: number;
  trackingVerified: boolean; ai: 'verified' | 'skipped'; elapsedMs: number;
}

export async function runSimulator(options: SimulatorOptions): Promise<SimulatorResult> {
  const start = performance.now();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeoutMs)]);
  const http = new Http(options.url, signal);
  const runId = randomUUID();
  const pending = new Map<string, PendingOrder>();
  const accepted = new Set<string>();
  const active = new Map<string, number>();
  const busy = new Set<string>();
  const latencies: number[] = [];
  const streams = new Set<TrackingStream>();
  let created = 0, delivered = 0, pings = 0, tick = 0;
  let lastAssignmentAt = 0, assignmentsWithin120s = 0;
  let trackingVerified = false, ai: SimulatorResult['ai'] = 'skipped';
  let backgroundError: unknown;
  const background: Promise<unknown>[] = [];
  const transition = async (id: string, user: Actor, status: string) => {
    const result = await http.json(`/api/orders/${id}/status`, orderSchema, 200, user, { status });
    check(result.id === id && result.status === status, `Unexpected order state after ${status}`);
  };
  const ping = async (who: Rider, index: number, step: number) => {
    await http.json(`/api/riders/${who.id}/location`, ok, 200, who, riderPosition(options.seed, index, step));
    pings++;
  };
  const launch = (work: () => Promise<void>) => {
    background.push(work().catch(error => { if (!controller.signal.aborted) { backgroundError = error; controller.abort(); } }));
  };
  const batch = async (riders: Rider[], work: (who: Rider, index: number) => Promise<void>) => {
    for (let i = 0; i < riders.length; i += 16) {
      await Promise.all(riders.slice(i, i + 16).map((who, index) => work(who, i + index)));
    }
  };
  try {
    await http.json('/health', z.object({ status: z.string() }), 200);
    await http.json('/ready', z.object({ status: z.string() }), 200);
    const docs = await http.json('/docs', z.object({ paths: z.record(z.string(), z.unknown()) }), 200);
    for (const path of ['/api/orders', '/api/orders/{id}', '/api/orders/{id}/status', '/api/orders/{id}/track',
      '/api/riders/{id}/location', '/api/riders/{id}/offers', '/api/riders/{id}/offers/{offerId}/accept',
      '/api/eval/actors', '/api/payments/webhook', '/api/support/ask']) {
      check(Object.hasOwn(docs.paths, path), `OpenAPI missing ${path}`);
    }
    const actors = await http.json('/api/eval/actors', actorsSchema, 200, undefined,
      { riders: options.riders, restaurants: 1, customers: 1, near, rider_capacity: 2 });
    check(actors.riders.length === options.riders && actors.riders.every(r => r.capacity === 2) &&
      actors.restaurants.length === 1 && actors.customers.length === 1, 'Evaluator actor counts or capacity mismatch');
    const restaurant = actors.restaurants[0]!, customer = actors.customers[0]!;
    await batch(actors.riders, (who, index) => ping(who, index, tick));
    const submissionStart = performance.now();
    launch(async () => {
      const pingStart = performance.now();
      while (!signal.aborted) {
        tick++;
        await sleep(Math.max(0, pingStart + tick * options.pingMs - performance.now()), undefined, { signal });
        await batch(actors.riders, (who, index) => ping(who, index, tick));
      }
    });
    launch(async () => {
      while (!signal.aborted) {
        await batch(actors.riders, async (who, index) => {
          if (busy.has(who.id)) return;
          const { offers } = await http.json(`/api/riders/${who.id}/offers`, offersSchema, 200, who);
          if (!offers.some(offer => pending.has(offer.order_id))) return;
          busy.add(who.id);
          launch(async () => {
            try {
              const assigned: PendingOrder[] = [];
              for (const offer of offers) {
                const order = pending.get(offer.order_id);
                if (!order) continue;
                try { await http.json(`/api/riders/${who.id}/offers/${offer.offer_id}/accept`, ok, 200, who, {}); }
                catch (error) {
                  // A competing/expired offer can legitimately conflict; the durable worker retries it.
                  if (error instanceof Error && error.message.endsWith('returned 409, expected 200')) continue;
                  throw error;
                }
                check(!accepted.has(order.id), 'Duplicate assignment accepted');
                accepted.add(order.id); lastAssignmentAt = performance.now(); latencies.push(lastAssignmentAt - order.readyAt);
                if (lastAssignmentAt - submissionStart <= 120_000) assignmentsWithin120s++;
                const load = (active.get(who.id) ?? 0) + 1;
                check(load <= who.capacity, 'Rider capacity exceeded'); active.set(who.id, load);
                assigned.push(order);
              }
              for (const order of assigned) {
                if (order.tracking) {
                  await order.tracking.until(order.id, frame => frame.event === 'status' && frame.data.status === 'READY');
                  const assignment = await order.tracking.until(order.id, frame => frame.event === 'assignment');
                  check(assignment.data.rider_id === who.id && assignment.data.status === 'READY', 'Assignment tracking mismatch');
                  order.tracking.close(); streams.delete(order.tracking);
                  await ping(who, index, tick + 1);
                  const stream = await http.stream(`/api/orders/${order.id}/track`, customer, assignment.id); streams.add(stream);
                  const location = await stream.until(order.id, frame => frame.event === 'location');
                  check(location.data.rider_id === who.id && location.data.location !== null && location.data.eta_seconds !== null, 'Missing rider movement or pickup ETA');
                  order.tracking = stream;
                  if (options.checkAi) {
                    const support = z.object({ order_id: z.string(), status: z.string(), answer: z.string().min(1), delay_reason: z.string(), eta_seconds: z.number().nullable() });
                    for (const question of ['where is my order?', 'why is it late?']) {
                      const answer = await http.json('/api/support/ask', support, 200, customer, { order_id: order.id, question });
                      check(answer.order_id === order.id && answer.status === 'READY', 'Ungrounded AI support response');
                    }
                    ai = 'verified';
                  }
                }
                await transition(order.id, who, 'PICKED_UP'); await transition(order.id, who, 'DELIVERED');
                active.set(who.id, (active.get(who.id) ?? 1) - 1);
                if (order.tracking) {
                  await order.tracking.until(order.id, frame => frame.event === 'status' && frame.data.status === 'PICKED_UP');
                  const terminal = await order.tracking.until(order.id, frame => frame.event === 'status' && frame.data.status === 'DELIVERED');
                  check(terminal.data.eta_seconds === 0, 'Terminal ETA mismatch');
                  order.tracking.close(); streams.delete(order.tracking); trackingVerified = true;
                }
                const final = await http.json(`/api/orders/${order.id}`, orderSchema, 200, order.customer);
                check(final.status === 'DELIVERED', 'Delivery state did not persist');
                delivered++;
              }
            } finally { busy.delete(who.id); }
          });
        });
        await sleep(250, undefined, { signal });
      }
    });
    const submit = async (i: number) => {
      const body = { restaurant_id: restaurant.id, total: 100 + i % 50,
        delivery_location: { lat: near.lat + 0.01 + (i % 3) * 0.003, lng: near.lng + (i % 5) * 0.0001 } };
      const key = { 'Idempotency-Key': `${runId}:${i}` };
      const order = await http.json('/api/orders', orderSchema, 201, customer, body, key);
      check(order.status === 'PLACED' && order.total === body.total && !pending.has(order.id), 'Invalid or duplicate creation');
      const retry = await http.json('/api/orders', orderSchema, 201, customer, body, key);
      check(retry.id === order.id && retry.status === order.status && retry.total === order.total, 'Order idempotency failed');
      if (i === 0) {
        await http.json(`/api/orders/${order.id}`, apiError, 401);
        await http.json('/api/orders', apiError, 409, customer, { ...body, total: body.total + 1 }, key);
        await http.json(`/api/orders/${order.id}/status`, apiError, 409, restaurant, { status: 'ACCEPTED' });
      }
      const raw = JSON.stringify({ id: `${runId}:${i}`, type: 'payment.succeeded', data: { order_id: order.id, amount: body.total } });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', options.secret).update(`${timestamp}.${raw}`).digest('hex');
      const headers = { 'X-Signature': `t=${timestamp},v1=${signature}` };
      if (i === 0) await http.json('/api/payments/webhook', apiError, 400, undefined, undefined,
        { 'X-Signature': `t=${timestamp},v1=${'0'.repeat(64)}` }, raw);
      await http.json('/api/payments/webhook', ok, 200, undefined, undefined, headers, raw);
      if (i === 0) await http.json('/api/payments/webhook', apiError, 409, undefined, undefined, headers, raw);
      const item: PendingOrder = { id: order.id, customer, readyAt: 0 };
      if (i === 0) {
        const stream = await http.stream(`/api/orders/${order.id}/track`, customer); streams.add(stream);
        const initial = await stream.next(order.id);
        check(initial.event === 'snapshot' && initial.data.status === 'PLACED', 'Unexpected initial tracking state');
        item.tracking = stream;
      }
      await transition(order.id, restaurant, 'ACCEPTED');
      if (item.tracking) await item.tracking.until(order.id, frame => frame.event === 'status' && frame.data.status === 'ACCEPTED');
      item.readyAt = performance.now(); pending.set(order.id, item);
      await transition(order.id, restaurant, 'READY'); created++;
    };
    const submissions = new Set<Promise<void>>();
    for (let i = 0; i < options.orders; i++) {
      const due = submissionStart + i * options.durationMs / options.orders;
      await sleep(Math.max(0, due - performance.now()), undefined, { signal });
      while (submissions.size >= 6) await Promise.race(submissions);
      if (signal.aborted) throw signal.reason;
      const work = submit(i).catch(error => {
        if (!controller.signal.aborted) { backgroundError = error; controller.abort(); }
      }).finally(() => submissions.delete(work));
      submissions.add(work); background.push(work);
    }
    await Promise.all(submissions);
    if (signal.aborted) throw signal.reason;
    const submissionMs = performance.now() - submissionStart;
    while (delivered < options.orders) await sleep(100, undefined, { signal });
    check(created === options.orders && accepted.size === options.orders && trackingVerified, 'Incomplete simulation');
    const sorted = latencies.sort((a, b) => a - b);
    return { ordersCreated: created, delivered, riders: actors.riders.length, pings, assignments: accepted.size,
      duplicateAssignments: 0, capacityViolations: 0, assignmentP95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1]!,
      assignmentMaxMs: sorted.at(-1)!, submissionMs, assignmentWindowMs: lastAssignmentAt - submissionStart,
      assignmentsWithin120s, deliveryWindowMs: performance.now() - submissionStart,
      trackingVerified, ai, elapsedMs: performance.now() - start };
  } catch (error) {
    const cause = backgroundError ?? error;
    // Never print a response body, authorization header, signature, secret or model output.
    throw new Error(`Simulator failed after ${created} created, ${accepted.size} assigned, ${delivered} delivered: ${cause instanceof z.ZodError ? 'unexpected response schema' : cause instanceof Error ? cause.message : 'unknown failure'}`);
  } finally {
    controller.abort(); streams.forEach(stream => stream.close()); await Promise.allSettled(background);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSimulator(parseSimulatorOptions(process.env)).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    console.error(error instanceof Error ? error.message : 'Simulator failed'); process.exitCode = 1;
  });
}
