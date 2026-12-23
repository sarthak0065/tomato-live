import { ApiError } from '../app/errors.js';

export interface ToolCall { id:string; type:'function'; function:{name:string;arguments:string} }
export interface Message { role:'system'|'user'|'assistant'|'tool'; content:string|null; tool_calls?:ToolCall[]; tool_call_id?:string }
export interface SupportProvider { complete(messages:readonly Message[],signal:AbortSignal):Promise<unknown> }

const definitions = ['get_order_context','get_delay_reason'].map(name => ({
  type:'function',function:{name, description:name==='get_order_context'?'Read authorized persisted order, payment, rider and tracking facts':'Classify observed delay factors for the authorized order',
    parameters:{type:'object',properties:{order_id:{type:'string',description:'The exact requested order ID'}},required:['order_id'],additionalProperties:false}},
}));

export function invalidProvider(): ApiError { return new ApiError(502,'SUPPORT_INVALID_RESPONSE','AI provider did not return a valid grounded response'); }
export function unavailableProvider(): ApiError { return new ApiError(503,'SUPPORT_UNAVAILABLE','AI support is temporarily unavailable'); }

export class ChatCompletionProvider implements SupportProvider {
  private readonly endpoint: URL;
  constructor(private readonly config:{baseUrl:string;model:string;apiKey:string}){
    this.endpoint=new URL(config.baseUrl);
    this.endpoint.pathname=this.endpoint.pathname.replace(/\/+$/,'')+'/chat/completions';
  }
  async complete(messages:readonly Message[],signal:AbortSignal):Promise<unknown>{
    const response=await fetch(this.endpoint,{method:'POST',redirect:'error',signal,
      headers:{authorization:`Bearer ${this.config.apiKey}`,'content-type':'application/json'},
      body:JSON.stringify({model:this.config.model,messages,tools:definitions,tool_choice:'auto',max_completion_tokens:1024,stream:false})});
    if(!response.ok){await response.body?.cancel();throw unavailableProvider();}
    const limit=64*1024;
    if(!response.body||Number(response.headers.get('content-length'))>limit){await response.body?.cancel();throw invalidProvider();}
    const reader=response.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});let text='';let bytes=0;
    try{
      for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;if(bytes>limit){await reader.cancel();throw invalidProvider();}text+=decoder.decode(chunk.value,{stream:true});}
      text+=decoder.decode();
    }catch(error){await reader.cancel().catch(()=>{});if(signal.aborted)throw unavailableProvider();if(error instanceof ApiError)throw error;throw invalidProvider();}
    finally{reader.releaseLock();}
    try{return JSON.parse(text);}catch{throw invalidProvider();}
  }
}
