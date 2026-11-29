/** Shared provider cascade for both characters. No character prompts or API keys here. */
export const HERO_MODELS=Object.freeze([
  {provider:'gemini',id:'gemini-3.5-flash-lite',timeoutMs:18000},
  {provider:'gemini',id:'gemini-3.1-flash-lite',timeoutMs:8000},
  {provider:'gemini',id:'gemini-3.6-flash',timeoutMs:7000},
  {provider:'gemini',id:'gemini-3.8-flash',timeoutMs:7000},
  {provider:'groq',id:'qwen/qwen3.8-27b',timeoutMs:8000},
  {provider:'openrouter',id:'baidu/ernie-5.5-flash-preview:free',timeoutMs:8000}
].map(Object.freeze));
const HERO_RETRY_HTTP=new Set([404,408,429,500,502,503,504]);
const HERO_BLOCK_REASONS=new Set(['SAFETY','PROHIBITED_CONTENT','RECITATION','SPII','BLOCKLIST','MODEL_ARMOR','IMAGE_SAFETY','content_filter','safety']);
const heroCooldown=new Map();
const heroHasKey=x=>typeof x==='string'&&x.trim().length>0;
export function heroProviderStatus(env){
  return HERO_MODELS.map(m=>({model:m.id,provider:m.provider,configured:
    m.provider==='gemini'?heroHasKey(env.GEMINI_API_KEY):
    m.provider==='groq'?heroHasKey(env.GROQ_API_KEY)&&env.GROQ_FREE_TIER==='true':
    heroHasKey(env.OPENROUTER_API_KEY)}));
}
function heroUsage(data){
  const u=data?.usage;if(!u)return null;
  const n=x=>Number.isSafeInteger(x)&&x>=0?x:null;
  return {promptTokenCount:n(u.prompt_tokens),candidatesTokenCount:n(u.completion_tokens),
    thoughtsTokenCount:n(u.completion_tokens_details?.reasoning_tokens),
    cachedContentTokenCount:n(u.prompt_tokens_details?.cached_tokens),
    totalTokenCount:n(u.total_tokens)};
}
function heroHttp(status,usage=null){
  return {ok:false,status,usage,reason:status===429?'provider_quota':'provider_busy',
    retryable:HERO_RETRY_HTTP.has(status)||status>=500};
}
async function heroCallCompatible(env,item,system,contents,maxOutputTokens,timeoutMs,transport){
  const groq=item.provider==='groq';
  const key=groq?env.GROQ_API_KEY:env.OPENROUTER_API_KEY;
  const body={
    model:item.id,stream:false,max_completion_tokens:Math.min(maxOutputTokens,1024),
    messages:[{role:'system',content:system},...contents.map(c=>({
      role:c.role==='model'?'assistant':'user',
      content:(c.parts||[]).filter(p=>typeof p.text==='string').map(p=>p.text).join('\n')
    }))]
  };
  if(groq)body.reasoning_effort='none';
  else{
    // Do not allow arbitrary paid models, provider fallback or nonzero pricing.
    if(!item.id.endsWith(':free'))return {ok:false,reason:'paid_route_forbidden',retryable:false};
    delete body.max_completion_tokens;body.max_tokens=Math.min(maxOutputTokens,1024);
    body.provider={max_price:{prompt:0,completion:0},allow_fallbacks:false};
    body.reasoning={enabled:false};
  }
  const url=groq?'https://api.groq.com/openai/v1/chat/completions':
    'https://openrouter.ai/api/v1/chat/completions';
  const response=await transport(url,{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
    body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
  let data;try{data=await response.json();}catch{data=null;}
  const usage=heroUsage(data);
  if(!response.ok)return heroHttp(response.status,usage);
  // Some OpenRouter failures arrive in a nominal 200 response.
  if(data?.error){const code=Number(data.error.code);return Number.isInteger(code)&&code>=400?
    heroHttp(code,usage):{ok:false,reason:'provider_busy',retryable:true,usage};}
  const choice=data?.choices?.[0],finish=String(choice?.finish_reason||'');
  if(HERO_BLOCK_REASONS.has(finish)||choice?.message?.refusal)
    return {ok:false,reason:'blocked',retryable:false,usage};
  if(finish==='length')return {ok:false,reason:'truncated_by_model',retryable:true,usage};
  const reply=typeof choice?.message?.content==='string'?choice.message.content.trim():'';
  return reply&&finish==='stop'?{ok:true,reply,usage,finishReason:finish}:
    {ok:false,reason:'provider_busy',retryable:true,usage};
}
export async function heroCallGemini(env,item,system,contents,maxOutputTokens,timeoutMs,transport=fetch,generationExtras={}){
  const response=await transport('https://generativelanguage.googleapis.com/v1beta/models/'+item.id+':generateContent',{
    method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
    body:JSON.stringify({systemInstruction:{parts:[{text:system}]},contents,
      generationConfig:{...generationExtras,maxOutputTokens}}),signal:AbortSignal.timeout(timeoutMs)});
  let data;try{data=await response.json();}catch{data=null;}
  const usage=data?.usageMetadata||null;
  if(!response.ok)return heroHttp(response.status,usage);
  const c=data?.candidates?.[0],finish=String(c?.finishReason||'');
  if(data?.promptFeedback?.blockReason&&data.promptFeedback.blockReason!=='BLOCK_REASON_UNSPECIFIED'||
    HERO_BLOCK_REASONS.has(finish))return {ok:false,reason:'blocked',retryable:false,usage};
  if(finish==='MAX_TOKENS'||finish==='CONTINUATION')return {ok:false,reason:'truncated_by_model',retryable:true,usage};
  const reply=(c?.content?.parts||[]).filter(p=>typeof p.text==='string'&&!p.thought).map(p=>p.text).join('').trim();
  return reply&&finish==='STOP'?{ok:true,reply,usage,finishReason:finish}:
    {ok:false,reason:'provider_busy',retryable:true,usage};
}
export async function heroRunCascade(env,system,contents,{maxOutputTokens=768,
  invokeGemini=heroCallGemini,transport=fetch,clock=Date.now,
  cooldown=heroCooldown,totalTimeoutMs=56000,models=HERO_MODELS}={}){
  const start=clock(),configured=heroProviderStatus(env),attempts=[];
  let last={reason:'provider_busy',retryable:true};
  for(const item of models){
    const providerReady=configured.some(c=>c.model===item.id&&c.configured);
    if(!providerReady)continue;
    const tag=item.provider+'/'+item.id;
    if((cooldown.get(tag)||0)>clock())continue;
    const remaining=totalTimeoutMs-(clock()-start);
    if(remaining<1000)break;
    const timeoutMs=Math.min(item.timeoutMs,remaining);
    let r;
    try{r=await (item.provider==='gemini'?
      invokeGemini(env,item,system,contents,maxOutputTokens,timeoutMs,transport):
      heroCallCompatible(env,item,system,contents,maxOutputTokens,timeoutMs,transport));}
    catch(e){r={ok:false,reason:e?.name==='TimeoutError'||e?.name==='AbortError'?'timeout':'network_error',retryable:true};}
    const model=item.provider==='gemini'?item.id:tag;
    attempts.push({model,provider:item.provider,result:r.ok?'answered':r.reason,
      usage:r.usage||null});
    if(r.ok)return {...r,model,provider:item.provider,
      fallbackUsed:item.id!==HERO_MODELS[0].id,attempts};
    last=r;
    // Only transient failures are eligible for another model. Never bypass blocks.
    if(!r.retryable)break;
    if(r.status===429||r.status===404||r.status>=500||r.reason==='timeout'||r.reason==='network_error')
      cooldown.set(tag,clock()+(r.status===429?60000:r.status===404?300000:15000));
  }
  return {ok:false,reason:last.reason,retryable:last.retryable,attempts,usage:last.usage||null,
    diagnostic:last.status?'provider_http_'+last.status:last.reason};
}
export class HeroCascadeAdapter{
  constructor(env,options={}){this.env=env;this.options=options;}
  async generate({system,history=[],message,maxOutputTokens=768}){
    const contents=[...history.map(h=>({role:h.role==='model'?'model':'user',parts:[{text:h.text}]})),
      {role:'user',parts:[{text:message}]}];
    const r=await heroRunCascade(this.env,system,contents,{...this.options,maxOutputTokens});
    if(!r.ok){const e=new Error(r.reason);e.code=r.diagnostic;e.attempts=r.attempts;e.usage=r.usage;throw e;}
    return {text:r.reply,model:r.model,usage:r.usage,attempts:r.attempts,fallbackUsed:r.fallbackUsed};
  }
}
