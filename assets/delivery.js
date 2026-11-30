/* Shared browser delivery protocol: no hidden repeat generation. */
(() => {
  'use strict';
  const keyPattern=/^[0-9a-f]{64}$/;
  const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const delay=ms=>new Promise(r=>setTimeout(r,ms));
  function newPending(conversationId,question){
    const bytes=crypto.getRandomValues(new Uint8Array(32));
    return {deliveryKey:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''),
      conversationId,question,createdAt:Date.now(),clientIssue:''};
  }
  function valid(p,conversationId){
    return !!p&&keyPattern.test(p.deliveryKey||'')&&uuidPattern.test(p.conversationId||'')&&p.conversationId===conversationId&&
      typeof p.question==='string'&&p.question.length>0&&p.question.length<=4000&&Number.isFinite(p.createdAt);
  }
  async function request(url,body,ms,signal){
    if(signal?.aborted)return {issue:'cancelled'};
    const c=new AbortController(),t=setTimeout(()=>c.abort(),ms);
    const cancel=()=>c.abort();signal?.addEventListener('abort',cancel,{once:true});
    try{
      const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body),signal:c.signal,cache:'no-store'});
      let data;try{data=await r.json();}catch(e){return {issue:c.signal.aborted?'timeout':'invalid_response'};}
      if(!data||typeof data!=='object')return {issue:'invalid_response'};
      return {status:r.status,ok:r.ok,data};
    }catch(e){return {issue:c.signal.aborted||e?.name==='AbortError'?'timeout':'network'};}
    finally{clearTimeout(t);signal?.removeEventListener('abort',cancel);}
  }
  function terminal(r){
    if(r?.ok&&r.status!==202&&typeof r.data?.reply==='string'&&r.data.reply.trim())
      return {state:'ready',data:r.data};
    if(r?.data?.delivery==='unknown')return {state:'pending',data:r.data,unknown:true};
    if(r?.data?.delivery==='complete')return {state:'failed',data:r.data};
    return null;
  }
  const credentials=p=>({conversationId:p.conversationId,deliveryKey:p.deliveryKey,clientIssue:p.clientIssue||''});
  async function recover(api,p,{attempts=8,wait=2500,onPhase=()=>{},signal}={}){
    if(signal?.aborted)return {state:'cancelled'};
    onPhase('recovering');
    p.notFound=false;
    for(let i=0;i<attempts;i++){
      if(signal?.aborted)return {state:'cancelled'};
      const r=await request(api+'/result',credentials(p),8000,signal);
      if(signal?.aborted)return {state:'cancelled'};
      const result=terminal(r);if(result)return result;
      p.notFound=r.status===404&&r.data?.delivery==='not_found';
      if(r.issue&&!p.clientIssue)p.clientIssue=r.issue;
      // 404 may mean the original request has not yet been admitted. Never
      // start a new generation automatically, even if the lookup misses.
      if(i+1<attempts)await delay(wait);
    }
    return {state:'pending'};
  }
  async function submit(api,p,payload,{allowLegacy=false,onPhase=()=>{},attempts=8,wait=2500,signal}={}){
    if(signal?.aborted)return {state:'cancelled'};
    p.notFound=false;onPhase('sending');
    const body={...payload,conversationId:p.conversationId,deliveryKey:p.deliveryKey};
    let r=await request(api+'/submit',body,100000,signal);
    if(signal?.aborted)return {state:'cancelled'};
    // Transitional compatibility only: a confirmed unsupported route cannot
    // have called the old chat generator. Never fall back after network errors.
    if(allowLegacy&&r.status===404&&['Not found','not_found'].includes(r.data?.error)){
      r=await request(api,payload,100000,signal);
      if(signal?.aborted)return {state:'cancelled'};
      const legacy=terminal(r);
      if(legacy)return {...legacy,legacy:true};
      return {state:'failed',data:r.data||{error:'legacy_delivery_unknown'},legacy:true};
    }
    const result=terminal(r);if(result)return result;
    if(r.data?.error&&r.status!==202&&r.status!==503&&r.status!==504)
      return {state:'failed',data:r.data};
    if(r.data?.error&&['provider_unavailable','provider_quota','provider_busy','service_unavailable','response_blocked','response_quality_failed','chronicle_unavailable','profile_not_approved','not_configured','quota_exhausted'].includes(r.data.error))
      return {state:'failed',data:r.data};
    p.clientIssue=r.issue||'interrupted';
    return recover(api,p,{attempts,wait,onPhase,signal});
  }
  async function ack(api,p){return request(api+'/ack',credentials(p),5000);}
  function errorText(data={}){
    const code=data.error;
    if(code==='quota_exhausted')return 'Достигнут лимит сообщений. Новый запрос пока невозможен.';
    if(['provider_quota','provider_busy','provider_unavailable','model_unavailable'].includes(code))return 'Модели сейчас недоступны. Ответ не получен.';
    if(['response_blocked','response_quality_failed'].includes(code))return 'Ответ не прошёл проверку. Попробуй сформулировать вопрос иначе.';
    if(['chronicle_unavailable','knowledge_unavailable','profile_not_approved'].includes(code))return 'Не удалось загрузить необходимые сведения для ответа.';
    if(code==='legacy_delivery_unknown')return 'Связь прервалась на старой версии сервера. Получение ответа не подтверждено.';
    if(code==='delivery_unknown')return 'Сервер не подтвердил завершение запроса. Повторная проверка не создаст новый ответ.';
    return 'Сервер не смог завершить запрос. Вопрос сохранён.';
  }
  globalThis.HeroDelivery=Object.freeze({newPending,valid,submit,recover,ack,errorText});
})();
