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
  // Local network diagnostics only: never store message, reply, capability or VK identity.
  const diagnosticKey='heroes-network-diagnostics-v1';
  function recordDiagnostic(url,result,started,httpStatus){
    try{
      const u=new URL(url),entries=JSON.parse(localStorage.getItem(diagnosticKey)||'[]');
      const list=Array.isArray(entries)?entries:[];
      list.push({at:new Date(started).toISOString(),host:u.hostname,path:u.pathname,elapsedMs:Date.now()-started,result:result.issue||'http',httpStatus:httpStatus??result.status??null,serverCode:typeof result.data?.error==='string'&&/^[a-z0-9_]{1,80}$/i.test(result.data.error)?result.data.error:null,delivery:['complete','pending','unknown','not_found'].includes(result.data?.delivery)?result.data.delivery:null});
      localStorage.setItem(diagnosticKey,JSON.stringify(list.slice(-100)));
    }catch{}
    return result;
  }
  async function request(url,body,ms,signal,simple=false){
    const started=Date.now();
    const done=(value,status)=>recordDiagnostic(url,value,started,status);
    if(signal?.aborted)return done({issue:'cancelled'});
    const c=new AbortController(),t=setTimeout(()=>c.abort(),ms);
    const cancel=()=>c.abort();signal?.addEventListener('abort',cancel,{once:true});
    try{
      const r=await fetch(url,{method:'POST',headers:{'Content-Type':simple?'text/plain;charset=UTF-8':'application/json'},
        body:JSON.stringify(body),signal:c.signal,cache:'no-store'});
      let data;try{data=await r.json();}catch(e){return done({issue:signal?.aborted?'cancelled':c.signal.aborted?'timeout':'invalid_response'},r.status);}
      if(!data||typeof data!=='object')return done({issue:'invalid_response'},r.status);
      return done({status:r.status,ok:r.ok,data});
    }catch(e){return done({issue:signal?.aborted?'cancelled':c.signal.aborted||e?.name==='AbortError'?'timeout':'network'});}
    finally{clearTimeout(t);signal?.removeEventListener('abort',cancel);}
  }

  // Verified public API Gateway; direct Worker remains primary. No client secrets.
  const GATEWAY_URL='https://d5d9l6jdevcr81g7r5na.k1mxzkh0.apigw.yandexcloud.net/chat';
  function gatewayFor(api){
    if(!GATEWAY_URL)return null;
    try{
      const u=new URL(api),g=new URL(GATEWAY_URL);
      const hero=({'oleshka-chat-api.boysinger2008.workers.dev':'oleshka','sanko-chat-api.boysinger2008.workers.dev':'sanko'})[u.hostname];
      if(!hero||u.protocol!=='https:'||u.pathname!=='/api/chat'||g.protocol!=='https:'||!g.hostname.endsWith('.apigw.yandexcloud.net')||g.pathname!=='/chat'||g.username||g.password||g.search||g.hash)return null;
      return {url:g.href,hero};
    }catch{return null;}
  }
  function isTransportIssue(r){
    return !!(r?.issue&&r.issue!=='cancelled')||[502,504].includes(r?.status)||['upstream_timeout','upstream_unavailable','gateway_public_disabled','pilot_access_denied','unverified_http_context','unverified_source_ip','gateway_signature_invalid'].includes(r?.data?.error);
  }
  function routedRequest(api,op,body,ms,signal,route){
    const g=route==='gateway'&&gatewayFor(api);
    return g?request(g.url,{hero:g.hero,op,payload:body},ms,signal,true):request(api+'/'+op,body,ms,signal,true);
  }
  async function routedRecover(api,p,{attempts=16,wait=2500,onPhase=()=>{},signal,deadline=Date.now()+65000,initialDelay=0,onDirectFailure=()=>{}}={}){
    if(signal?.aborted)return {state:'cancelled'};
    onPhase('recovering');p.notFound=false;
    if(initialDelay)await delay(initialDelay);
    let route=p.route==='gateway'?'gateway':'direct';
    for(let i=0;i<attempts&&Date.now()<deadline;i++){
      if(signal?.aborted)return {state:'cancelled'};
      // A transport failure may change the next poll; never creates a message here.
      if(p.route==='gateway'&&route==='direct'&&i===0)route='gateway';
      const r=await routedRequest(api,'result',credentials(p),Math.max(1,Math.min(6000,deadline-Date.now())),signal,route);
      if(signal?.aborted)return {state:'cancelled'};
      if(isTransportIssue(r)){
        if(r.issue&&!p.clientIssue)p.clientIssue=r.issue;
        if(route==='direct')onDirectFailure();
        route=route==='direct'?'gateway':'direct';
      }else{
        const result=terminal(r);
        if(result&&result.state!=='pending'){p.route=route;return result;}
        if(r.ok||r.status===404||r.status===409)p.route=route;
        p.notFound=r.status===404&&r.data?.delivery==='not_found';
      }
      if(i+1<attempts&&Date.now()<deadline)await delay(Math.min(wait,Math.max(0,deadline-Date.now())));
    }
    return {state:'pending'};
  }
  async function routedSubmit(api,p,payload,{onPhase=()=>{},attempts=16,wait=2500,signal}={}){
    if(signal?.aborted)return {state:'cancelled'};
    p.notFound=false;p.route='direct';onPhase('sending');
    const controller=new AbortController(),cancel=()=>controller.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    const deadline=Date.now()+65000;
    const body={...payload,conversationId:p.conversationId,deliveryKey:p.deliveryKey,compact:true};
    let finished=false,secondaryStarted=false,resolveTerminal;
    const found=new Promise(resolve=>{resolveTerminal=resolve;});
    function finish(r,route){
      if(finished||controller.signal.aborted)return;
      finished=true;p.route=route;resolveTerminal(r);
    }
    const secondary=()=>{
      if(secondaryStarted||finished||controller.signal.aborted)return;
      secondaryStarted=true;p.route='gateway';void send('gateway');
    };
    async function send(route){
      const r=await routedRequest(api,'submit',body,Math.max(1,Math.min(route==='gateway'?9500:65000,deadline-Date.now())),controller.signal,route);
      if(controller.signal.aborted||finished)return;
      if(isTransportIssue(r)){
        if(r.issue&&!p.clientIssue)p.clientIssue=r.issue;
        if(route==='direct')secondary();
        return;
      }
      const result=terminal(r);
      if(result&&result.state!=='pending'){finish(result,route);return;}
      if(r.data?.error&&r.status!==202&&r.data.delivery!=='unknown'&&r.data.delivery!=='pending'){
        // A quota/auth/content error is definitive, not a reason to route around it.
        // If a second transport was already started, recover the authoritative record.
        if(!secondaryStarted||route==='gateway')finish({state:'failed',data:r.data},route);
      }
    }
    const cancelled=new Promise(resolve=>controller.signal.addEventListener('abort',()=>resolve({state:'cancelled'}),{once:true}));
    const timer=setTimeout(()=>resolveTerminal({state:'pending'}),Math.max(1,deadline-Date.now()));
    try{
      void send('direct');
      const poll=routedRecover(api,p,{attempts,wait,onPhase,signal:controller.signal,deadline,initialDelay:2000,onDirectFailure:secondary});
      // Poll exhaustion does not cancel an in-flight generation before the common deadline.
      const polled=poll.then(r=>r.state==='pending'?found:r);
      return await Promise.race([found,polled,cancelled]);
    }finally{finished=true;clearTimeout(timer);controller.abort();signal?.removeEventListener('abort',cancel);}
  }

  function terminal(r){
    if(r?.ok&&r.status!==202&&typeof r.data?.reply==='string'&&r.data.reply.trim())
      return {state:'ready',data:r.data};
    if(r?.data?.delivery==='unknown')return {state:'pending',data:r.data,unknown:true};
    if(r?.data?.delivery==='complete')return {state:'failed',data:r.data};
    return null;
  }
  const credentials=p=>({conversationId:p.conversationId,deliveryKey:p.deliveryKey,clientIssue:p.clientIssue||'',compact:true});
  // Poll the saved answer independently of the original connection.
  // Never send a second generation request automatically.
  async function recover(api,p,{attempts=16,wait=2500,onPhase=()=>{},signal,deadline=Date.now()+65000,initialDelay=0}={}){
    if(signal?.aborted)return {state:'cancelled'};
    if(gatewayFor(api))return routedRecover(api,p,{attempts,wait,onPhase,signal,deadline,initialDelay});
    onPhase('recovering');
    p.notFound=false;
    if(initialDelay)await delay(initialDelay);
    for(let i=0;i<attempts&&Date.now()<deadline;i++){
      if(signal?.aborted)return {state:'cancelled'};
      const r=await request(api+'/result',credentials(p),Math.max(1,Math.min(4500,deadline-Date.now())),signal,true);
      if(signal?.aborted)return {state:'cancelled'};
      const result=terminal(r);if(result&&result.state!=='pending')return result;
      p.notFound=r.status===404&&r.data?.delivery==='not_found';
      if(r.issue&&!p.clientIssue)p.clientIssue=r.issue;
      if(i+1<attempts&&Date.now()<deadline)await delay(Math.min(wait,Math.max(0,deadline-Date.now())));
    }
    return {state:'pending'};
  }
  async function submit(api,p,payload,{allowLegacy=false,onPhase=()=>{},attempts=16,wait=2500,signal}={}){
    if(signal?.aborted)return {state:'cancelled'};
    if(gatewayFor(api))return routedSubmit(api,p,payload,{onPhase,attempts,wait,signal});
    p.notFound=false;onPhase('sending');
    const controller=new AbortController(),cancel=()=>controller.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    const deadline=Date.now()+65000;
    const body={...payload,conversationId:p.conversationId,deliveryKey:p.deliveryKey,compact:true};
    const poll=recover(api,p,{attempts,wait,onPhase,signal:controller.signal,deadline,initialDelay:2000});
    const direct=(async()=>{
      // JSON carried as text/plain is a CORS-safelisted POST; no separate OPTIONS round trip.
      let r=await request(api+'/submit',body,Math.max(1,deadline-Date.now()),controller.signal,true);
      if(controller.signal.aborted)return {state:'cancelled'};
      // Only a definitive unsupported route permits legacy compatibility.
      if(allowLegacy&&r.status===404&&['Not found','not_found'].includes(r.data?.error)){
        r=await request(api,payload,Math.max(1,deadline-Date.now()),controller.signal);
        const legacy=terminal(r);
        if(legacy&&legacy.state!=='pending')return {...legacy,legacy:true};
        return {state:'failed',data:r.data||{error:'legacy_delivery_unknown'},legacy:true};
      }
      const result=terminal(r);if(result&&result.state!=='pending')return result;
      if(r.data?.error&&r.status!==202&&r.data.delivery!=='unknown'&&r.data.delivery!=='pending')
        return {state:'failed',data:r.data};
      if(r.issue)p.clientIssue=r.issue;
      return null;
    })();
    try{
      const first=await Promise.race([direct,poll]);
      if(first===null)return await poll;
      // If polling ran out slightly earlier than the original request,
      // allow the already-running submit to finish within the same deadline.
      if(first.state==='pending')return (await direct)||first;
      return first;
    }finally{controller.abort();signal?.removeEventListener('abort',cancel);}
  }
  async function ack(api,p){
    if(!gatewayFor(api))return request(api+'/ack',credentials(p),5000,undefined,true);
    const route=p.route==='gateway'?'gateway':'direct';
    const r=await routedRequest(api,'ack',credentials(p),6000,undefined,route);
    return isTransportIssue(r)?routedRequest(api,'ack',credentials(p),6000,undefined,route==='gateway'?'direct':'gateway'):r;
  }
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
