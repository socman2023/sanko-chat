/** Shared provider cascade for both characters. No character prompts or API keys here. */
export const HERO_MODELS=Object.freeze([
  {provider:'gemini',id:'gemini-3.5-flash-lite',timeoutMs:18000},
  {provider:'gemini',id:'gemini-3.1-flash-lite',timeoutMs:8000},
  {provider:'gemini',id:'gemini-3.6-flash',timeoutMs:7000},
  {provider:'gemini',id:'gemini-3.8-flash',timeoutMs:7000},
  {provider:'cloudflare',id:'@cf/zai-org/glm-4.7-flash',timeoutMs:8000},
  {provider:'cloudflare',id:'@cf/qwen/qwen3.8-27b',timeoutMs:8000}
].map(Object.freeze));
// Country is determined by the trusted Cloudflare edge, never by client JSON.
export function heroCountry(request){const c=String(request.cf?.country||"").toUpperCase();return /^[A-Z]{2}$/.test(c)?c:"XX";}
export function heroModelsForCountry(country,env={}){
  const ai=HERO_MODELS.filter(m=>m.provider==="cloudflare");
  if(country==="RU")return ai;
  if(env.CHAT_MODEL_ROUTE==="workers-ai-first")return [...ai,...HERO_MODELS.filter(m=>m.provider==="gemini")];
  return HERO_MODELS;
}
const HERO_RETRY_HTTP=new Set([404,408,429,500,502,503,504]);
const HERO_BLOCK_REASONS=new Set(['SAFETY','PROHIBITED_CONTENT','RECITATION','SPII','BLOCKLIST','MODEL_ARMOR','IMAGE_SAFETY','content_filter','safety']);
const heroCooldown=new Map();
const heroHasKey=x=>typeof x==='string'&&x.trim().length>0;
export function heroProviderStatus(env){
  return HERO_MODELS.map(m=>({model:m.id,provider:m.provider,configured:
    m.provider==='gemini'?heroHasKey(env.GEMINI_API_KEY):
    m.provider==='cloudflare'&&typeof env.AI?.run==='function'}));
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
// Native Workers AI uses the existing binding, not HTTP keys or AI Gateway.
// Do not race a binding invocation against a local timer: it could continue
// spending compute while a second model runs. Use native timeout/error handling
// and reject busy requests immediately instead of waiting in a queue.
function heroCloudflareError(error){
  const msg=String(error?.message||'');
  const code=Number(error?.code||error?.errors?.[0]?.code||
    msg.match(/\b(3036|3040|3007|3008|3042|5007|5028|5035)\b/u)?.[1]||0);
  const status=Number(error?.status||error?.statusCode||0);
  if(code===3036||/daily free allocation|daily.*neurons|account limited/iu.test(msg))
    return {ok:false,reason:'provider_quota',retryable:false,status:429,accountQuota:true};
  if(code===5035||status===402)return {ok:false,reason:'paid_route_forbidden',retryable:false,status:403};
  if(/safety|content.?filter|prohibited.content|moderation/iu.test(msg))
    return {ok:false,reason:'blocked',retryable:false};
  if([3042,5007,5028].includes(code))return heroHttp(404);
  if(code===3040)return heroHttp(429);
  if([3007,3008].includes(code)||error?.name==='TimeoutError'||error?.name==='AbortError')
    return {ok:false,reason:'timeout',retryable:true,status:408};
  if(status>=400)return heroHttp(status);
  // An unclassified exception is not evidence that bypassing a restriction
  // is safe. Treat it as a provider failure without another paid attempt.
  return {ok:false,reason:'provider_busy',retryable:false};
}
async function heroCallCloudflare(env,item,system,contents,maxOutputTokens){
  const body={
    messages:[{role:'system',content:system},...contents.map(c=>({
      role:c.role==='model'?'assistant':'user',
      content:(c.parts||[]).filter(p=>typeof p.text==='string').map(p=>p.text).join('\n')
    }))],
    stream:false,max_completion_tokens:Math.min(maxOutputTokens,1024),
    chat_template_kwargs:{enable_thinking:false}
  };
  let data;
  try{data=await env.AI.run(item.id,body,{rejectIfBusy:true});}
  catch(e){return heroCloudflareError(e);}
  if(data?.success===false||data?.error||data?.errors?.length)
    return heroCloudflareError(data.error||data.errors?.[0]||data);
  const result=data?.result||data;
  const usage=heroUsage(result);
  const choice=result?.choices?.[0],finish=String(choice?.finish_reason||result?.finish_reason||'');
  if(HERO_BLOCK_REASONS.has(finish)||choice?.message?.refusal)
    return {ok:false,reason:'blocked',retryable:false,usage};
  if(finish==='length'||finish==='MAX_TOKENS')
    return {ok:false,reason:'truncated_by_model',retryable:true,usage};
  const text=choice?.message?.content??result?.response;
  const reply=typeof text==='string'?text.trim():'';
  // Modern documented models return choices with a stop reason. Native
  // response-only payloads are also supported, without exposing reasoning.
  const complete=finish==='stop'||finish==='STOP'||(!choice&&!finish);
  if(/<think>|<\/think>/iu.test(reply))
    return {ok:false,reason:'model_response_unusable',retryable:true,usage};
  return reply&&complete?{ok:true,reply,usage,finishReason:finish||'STOP'}:
    {ok:false,reason:'provider_busy',retryable:true,usage};
}
export async function heroCallGemini(env,item,system,contents,maxOutputTokens,timeoutMs,transport=fetch,generationExtras={}){
  const response=await transport('https://generativelanguage.googleapis.com/v1beta/models/'+item.id+':generateContent',{
    method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
    body:JSON.stringify({systemInstruction:{parts:[{text:system}]},contents,
      generationConfig:{...generationExtras,maxOutputTokens}}),signal:AbortSignal.timeout(timeoutMs)});
  let data;try{data=await response.json();}catch{data=null;}
  const usage=data?.usageMetadata||null;
  if(!response.ok){
    const msg=String(data?.error?.message||"");
    if([400,403].includes(response.status)&&/location|region|country/i.test(msg)&&/not supported|unsupported|not available|not allowed/i.test(msg))
      return {ok:false,status:response.status,reason:"provider_region",retryable:true,providerUnavailable:true,usage};
    return heroHttp(response.status,usage);
  }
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
  const unavailable=new Set();
  for(const item of models){
    if(unavailable.has(item.provider))continue;
    const providerReady=configured.some(c=>c.model===item.id&&c.configured);
    if(!providerReady)continue;
    const tag=item.provider+'/'+item.id;
    if((cooldown.get(tag)||0)>clock()||
      (item.provider==='cloudflare'&&(cooldown.get('cloudflare/account')||0)>clock()))continue;
    const remaining=totalTimeoutMs-(clock()-start);
    if(remaining<1000)break;
    const timeoutMs=Math.min(item.timeoutMs,remaining);
    let r;
    try{r=await (item.provider==='gemini'?
      invokeGemini(env,item,system,contents,maxOutputTokens,timeoutMs,transport):
      heroCallCloudflare(env,item,system,contents,maxOutputTokens));}
    catch(e){r={ok:false,reason:e?.name==='TimeoutError'||e?.name==='AbortError'?'timeout':'network_error',retryable:true};}
    const model=item.id;
    attempts.push({model,provider:item.provider,result:r.ok?'answered':r.reason,
      usage:r.usage||null,status:r.status||null});
    if(r.ok)return {...r,model,provider:item.provider,
      fallbackUsed:item.id!==models[0].id,attempts};
    last=r;
    if(r.accountQuota)cooldown.set('cloudflare/account',Math.floor(clock()/86400000)*86400000+86400000);
    if(r.providerUnavailable)unavailable.add(item.provider);
    // Only transient failures are eligible for another model. Never bypass blocks.
    if(!r.retryable&&!r.accountQuota)break;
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
