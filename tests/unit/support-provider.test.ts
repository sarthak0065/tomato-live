import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { readSupportConfig } from '../../src/support/config.js';
import { ChatCompletionProvider } from '../../src/support/provider.js';

const key=randomBytes(24).toString('hex');
let servers:ReturnType<typeof createServer>[]=[];
afterEach(async()=>{await Promise.all(servers.map(server=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();})));servers=[];});
async function listen(handler:(req:IncomingMessage,res:ServerResponse)=>void){
  const server=createServer(handler);servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('Expected local listener');return `http://127.0.0.1:${address.port}/v1`;
}
const env={LLM_BASE_URL:'https://provider.example/v1',LLM_MODEL:'test-model',LLM_API_KEY:key};

describe('support provider configuration',()=>{
  it('validates complete settings and defaults without echoing values',()=>{
    expect(readSupportConfig(env)).toEqual({baseUrl:env.LLM_BASE_URL,model:env.LLM_MODEL,apiKey:key,timeoutMs:10000,maxConcurrent:4});
    expect(readSupportConfig({...env,LLM_TIMEOUT_MS:'2000',LLM_MAX_CONCURRENT:'2'})).toMatchObject({timeoutMs:2000,maxConcurrent:2});
  });
  it.each([{}, {...env,LLM_API_KEY:''},{...env,LLM_BASE_URL:'http://remote.example/v1'},{...env,LLM_BASE_URL:'https://user:password@provider.example/v1'},{...env,LLM_TIMEOUT_MS:'0'},{...env,LLM_MAX_CONCURRENT:'33'}])('invalid or missing configuration disables support',settings=>{
    expect(readSupportConfig(settings)).toBeUndefined();
  });
});

describe('OpenAI-compatible provider HTTP protocol (local test double)',()=>{
  it('sends only declared function tools, bounded tokens and messages to the configured endpoint',async()=>{
    let observed:unknown;let path:string|undefined;let authMatches=false;
    const url=await listen((req,res)=>{path=req.url;authMatches=req.headers.authorization===`Bearer ${key}`;let body='';req.on('data',chunk=>{body+=chunk;});req.on('end',()=>{observed=JSON.parse(body);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]}));});});
    const provider=new ChatCompletionProvider({baseUrl:url,model:'test-model',apiKey:key});
    const result=await provider.complete([{role:'user',content:'question'}],new AbortController().signal);
    expect(result).toHaveProperty('choices');expect(path).toBe('/v1/chat/completions');expect(authMatches).toBe(true);
    expect(observed).toMatchObject({model:'test-model',messages:[{role:'user',content:'question'}],stream:false,max_completion_tokens:1024,tools:[{function:{name:'get_order_context'}},{function:{name:'get_delay_reason'}}]});
  });
  it.each([429,500,401])('maps non-success provider status %i to a safe unavailable error',async(status)=>{
    const url=await listen((_req,res)=>{res.writeHead(status);res.end('private provider response');});const provider=new ChatCompletionProvider({baseUrl:url,model:'test',apiKey:key});
    await expect(provider.complete([],new AbortController().signal)).rejects.toMatchObject({statusCode:503,code:'SUPPORT_UNAVAILABLE'});
  });
  it('rejects malformed JSON and streamed oversized response bodies',async()=>{
    for(const body of ['{invalid','x'.repeat(65537)]){
      const url=await listen((_req,res)=>{res.writeHead(200);res.write(body);res.end();});const provider=new ChatCompletionProvider({baseUrl:url,model:'test',apiKey:key});
      await expect(provider.complete([],new AbortController().signal)).rejects.toMatchObject({statusCode:502,code:'SUPPORT_INVALID_RESPONSE'});
    }
  });
  it('honors cancellation and refuses to redirect provider credentials',async()=>{
    const slow=await listen(()=>{});const provider=new ChatCompletionProvider({baseUrl:slow,model:'test',apiKey:key});await expect(provider.complete([],AbortSignal.timeout(30))).rejects.toBeDefined();
    let redirected=false;const target=await listen((_req,res)=>{redirected=true;res.end('{}');});
    const redirect=await listen((_req,res)=>{res.writeHead(307,{location:target});res.end();});
    await expect(new ChatCompletionProvider({baseUrl:redirect,model:'test',apiKey:key}).complete([],new AbortController().signal)).rejects.toBeDefined();expect(redirected).toBe(false);
  });
});
