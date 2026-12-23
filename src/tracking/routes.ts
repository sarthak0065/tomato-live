import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { parseInput } from '../app/validation.js';
import { ApiError } from '../app/errors.js';
import { idSchema, type Principal } from '../auth/principal.js';
import { initialTracking, pageSize, trackingPage } from './service.js';
import { encodeEvent, writeSseFrame } from './stream.js';

export interface TrackingRouteOptions {
  pool: Pool;
  authenticate: (request: FastifyRequest) => Principal | Promise<Principal>;
  pollMs?: number;
  heartbeatMs?: number;
  drainTimeoutMs?: number;
}

export function registerTrackingRoutes(app: FastifyInstance, options: TrackingRouteOptions): void {
  const pollMs = options.pollMs ?? 500;
  const heartbeatMs = options.heartbeatMs ?? 15000;
  const drainTimeoutMs = options.drainTimeoutMs ?? 5000;
  const streams = new Map<AbortController, Promise<void>>();
  let closing = false;
  app.addHook('preClose',async () => {
    closing=true;
    for (const controller of streams.keys()) controller.abort();
    await Promise.all(streams.values());
  });
  app.get<{Params:{id:string}}>('/api/orders/:id/track', {
    schema: { description:'Authorized SSE with snapshot or Last-Event-ID replay and 15-second heartbeats.', security:[{bearerAuth:[]}],
      params:{type:'object',required:['id'],properties:{id:{type:'string',format:'uuid'}}},
      headers:{type:'object',properties:{'last-event-id':{type:'string'}}},
      response:{200:{description:'Server-Sent Events',content:{'text/event-stream':{schema:{type:'string'}}}},
        429:{type:'object',required:['error'],properties:{error:{type:'object',required:['code','message'],properties:{code:{type:'string'},message:{type:'string'}}}}}} },
  }, async (request,reply) => {
    const actor = await options.authenticate(request);
    const id = parseInput(idSchema,request.params.id);
    const initial = await initialTracking(options.pool,id,actor,request.headers['last-event-id']);
    if (closing) throw new ApiError(503,'SERVER_CLOSING','Server is shutting down');
    const controller = new AbortController();
    const raw = reply.raw;
    let finishStream!: () => void;
    const finished = new Promise<void>(resolve => { finishStream=resolve; });
    streams.set(controller,finished);
    const abort = () => controller.abort();
    raw.once('close',abort); raw.once('error',abort);
    reply.hijack();
    let cursor = initial.cursor;
    let lastWrite = performance.now();
    const send = async (frame:string) => {
      if (controller.signal.aborted) return false;
      const written = await writeSseFrame(raw,frame,controller.signal,drainTimeoutMs);
      if (written) lastWrite=performance.now();
      else if (!raw.destroyed && (!controller.signal.aborted || raw.writableNeedDrain)) raw.destroy();
      return written;
    };
    try {
      raw.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
      raw.flushHeaders();
      if (initial.snapshot && !await send(encodeEvent(initial.snapshot))) return;
      while (!controller.signal.aborted) {
        const current = await options.authenticate(request);
        if (current.id!==actor.id || current.role!==actor.role) return;
        const events = await trackingPage(options.pool,id,current,cursor);
        if (events===null || controller.signal.aborted) return;
        for (const event of events) {
          if (BigInt(event.sequence)!==cursor+1n) return; // reconnect takes a snapshot if retention advanced
          if (!await send(encodeEvent(event))) return;
          cursor=BigInt(event.sequence);
        }
        if (events.length===pageSize) continue;
        if (performance.now()-lastWrite>=heartbeatMs && !await send(': heartbeat\n\n')) return;
        await delay(pollMs,undefined,{signal:controller.signal});
      }
    } catch(error) {
      if (!controller.signal.aborted && !(error instanceof ApiError)) request.log.error({code:'TRACKING_STREAM_ERROR'},'Tracking stream closed after read failure');
    } finally {
      controller.abort();
      raw.off('close',abort); raw.off('error',abort);
      try {
        if (!raw.destroyed && !raw.writableEnded) {
          await new Promise<void>(resolve => {
            const done = () => { raw.off('finish',done); raw.off('close',done); resolve(); };
            raw.once('finish',done); raw.once('close',done); raw.end();
          });
        }
      } finally { streams.delete(controller); finishStream(); }
    }
  });
}
