import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { ApiError } from '../app/errors.js';
import { zodCompiler } from '../app/validation.js';
import type { Principal } from '../auth/principal.js';
import { orderStatuses } from '../orders/state.js';
import { delayReasons } from './context.js';
import type { SupportProvider } from './provider.js';
import { SupportService, supportRequestSchema } from './service.js';

export interface SupportRouteOptions {
  pool:Pool;
  authenticate:(request:FastifyRequest)=>Principal|Promise<Principal>;
  provider:SupportProvider|undefined;
  timeoutMs?:number;
  maxConcurrent?:number;
}

const error={type:'object',required:['error'],properties:{error:{type:'object',required:['code','message'],properties:{code:{type:'string'},message:{type:'string'}}}}};

export function registerSupportRoutes(app:FastifyInstance,options:SupportRouteOptions):void{
  const service=new SupportService(options.pool,options.provider,options.timeoutMs,options.maxConcurrent);
  const actors=new WeakMap<FastifyRequest,Principal>();
  app.post('/api/support/ask',{
    bodyLimit:8192,
    onRequest:async(request)=>{actors.set(request,await options.authenticate(request));},
    validatorCompiler:zodCompiler({body:supportRequestSchema}),
    schema:{description:'Read-only support with authorized order-context and delay-reason tools. The model selects an answer focus and the server renders persisted facts.',security:[{bearerAuth:[]}],
      body:{type:'object',additionalProperties:false,required:['order_id','question'],properties:{order_id:{type:'string',format:'uuid'},question:{type:'string',minLength:1,maxLength:1000}}},
      response:{200:{type:'object',required:['order_id','answer','status','delay_reason','eta_seconds'],properties:{order_id:{type:'string',format:'uuid'},answer:{type:'string'},status:{type:'string',enum:orderStatuses},delay_reason:{type:'string',enum:delayReasons},eta_seconds:{type:['integer','null']}}},400:error,401:error,404:error,413:error,429:error,500:error,502:error,503:error}},
  },async(request,reply)=>{
    const actor=actors.get(request);if(!actor)throw new ApiError(401,'UNAUTHENTICATED','Authentication required');
    const controller=new AbortController();const abort=()=>controller.abort();
    reply.raw.once('close',abort);request.raw.once('aborted',abort);
    if(reply.raw.destroyed||request.raw.aborted)abort();
    try{return await service.ask(actor,request.body,controller.signal);}
    finally{reply.raw.off('close',abort);request.raw.off('aborted',abort);}
  });
}
