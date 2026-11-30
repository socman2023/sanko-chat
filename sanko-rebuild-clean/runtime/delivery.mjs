import {heroCountry,heroModelsForCountry} from '../engine/provider-cascade.mjs';
/** Delivery protocol v1. A random 256-bit capability stays in the browser.
 * Only its conversation-bound SHA-256 digest is stored as the admission ID.
 * No prompts/keys enter diagnostics; no generation on result/ack routes.
 */
const HD_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HD_KEY=/^[0-9a-f]{64}$/;
const HD_TABLE='hero_chat_delivery_v1';
const HD_PENDING_SECONDS=300,HD_RETENTION_SECONDS=30*86400;
export const HD_AUDIT='hero_chat_attempt_log_v1';
const auditSchemas=new WeakMap();
export async function hdAuditSchema(db){
  if(!auditSchemas.has(db)){
    const task=(async()=>{
      await db.prepare('CREATE TABLE IF NOT EXISTS '+HD_AUDIT+' (admission_id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, created_at INTEGER NOT NULL, question TEXT NOT NULL, country TEXT NOT NULL, colo TEXT NOT NULL, route TEXT NOT NULL, finished_at INTEGER, http_status INTEGER, error_code TEXT, attempts TEXT)').run();
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_hero_attempt_created ON '+HD_AUDIT+' (created_at)').run();
    })();
    auditSchemas.set(db,task);
    try{await task;}catch(e){auditSchemas.delete(db);throw e;}
  }else await auditSchemas.get(db);
}
async function hdAuditStart(db,identity,body,env){
  const q=typeof body.message==='string'?body.message.trim():'';
  if(!q||q.length>4000)return;
  await hdAuditSchema(db);
  await db.prepare('INSERT INTO '+HD_AUDIT+' (admission_id,conversation_id,created_at,question,country,colo,route) SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM '+HD_AUDIT+' WHERE created_at>=?)<2000 ON CONFLICT(admission_id) DO NOTHING')
    .bind(identity.id,identity.conversationId,hdNow(),q,identity.country,identity.colo,heroModelsForCountry(identity.country,env).map(m=>m.id).join(' → '),hdNow()-86400).run();
}
async function hdAuditFinish(db,identity,result){
  if(!identity.claimed){const admitted=await db.prepare('SELECT request_id FROM chat_admissions WHERE request_id=?').bind(identity.id).first();if(admitted)return;}
  let data;try{data=await result.clone().json();}catch{}
  const error=result.ok?null:(typeof data?.error==='string'&&/^[a-z0-9_]{1,80}$/i.test(data.error)?data.error:'http_'+result.status);
  const attempts=JSON.stringify((identity.attempts||[]).map(a=>({model:a.model,provider:a.provider,result:a.result,status:a.status||null})));
  await db.prepare('UPDATE '+HD_AUDIT+' SET finished_at=?,http_status=?,error_code=?,attempts=? WHERE admission_id=? AND (finished_at IS NULL OR ?=1)')
    .bind(hdNow(),result.status,error,attempts,identity.id,identity.claimed?1:0).run();
}
const hdNow=()=>Math.floor(Date.now()/1000);
const hdEncoder=new TextEncoder();
const hdSchemas=new WeakMap();
export async function hdSchema(db){
  if(!db?.prepare)throw Error('delivery_database_unavailable');
  if(!hdSchemas.has(db)){
    const task=db.prepare('CREATE TABLE IF NOT EXISTS '+HD_TABLE+' (admission_id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, created_at INTEGER NOT NULL, finished_at INTEGER, acknowledged_at INTEGER, recovered_at INTEGER, client_issue TEXT, http_status INTEGER, error_code TEXT, payload TEXT)').run();
    hdSchemas.set(db,task);
    try{await task;}catch(e){hdSchemas.delete(db);throw e;}
  }else await hdSchemas.get(db);
}
async function hdHash(character,conversation,key){
  const bytes=await crypto.subtle.digest('SHA-256',hdEncoder.encode('heroes-delivery-v1|'+character+'|'+conversation+'|'+key));
  return 'delivery:'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function hdIdentity(character,body){
  if(!['oleshka','sanko'].includes(character)||typeof body?.conversationId!=='string'||typeof body?.deliveryKey!=='string'||!HD_UUID.test(body.conversationId)||!HD_KEY.test(body.deliveryKey))
    return null;
  return {id:await hdHash(character,body.conversationId,body.deliveryKey),conversationId:body.conversationId};
}
async function hdJson(request,max=35000){
  const declared=Number(request.headers.get('Content-Length')||0);
  if(declared>max||!request.body)throw Error('invalid_body');
  const reader=request.body.getReader(),decoder=new TextDecoder();let size=0,text='';
  try{
    while(true){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>max){void reader.cancel().catch(()=>{});throw Error('body_too_large');}
      text+=decoder.decode(value,{stream:true});}
    text+=decoder.decode();
  }finally{reader.releaseLock();}
  const v=JSON.parse(text);if(!v||typeof v!=='object'||Array.isArray(v))throw Error('invalid_body');return v;
}
const hdJsonResponse=(value,status=200,origin='')=>new Response(JSON.stringify(value),{status,headers:{
  'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',...(origin?{'Access-Control-Allow-Origin':origin,'Vary':'Origin'}:{})}});
function hdCompact(data){
  const out={};
  for(const k of ['conversationId','reply','model','delivery','error','retryAt','limitType','limitUntil','greetingId','recovered','fallbackUsed'])if(Object.hasOwn(data,k))out[k]=data[k];
  if(typeof data.knowledge?.focusDate==='string')out.knowledge={focusDate:data.knowledge.focusDate};
  return out;
}
async function hdLookup(db,identity){
  const row=await db.prepare('SELECT * FROM '+HD_TABLE+' WHERE admission_id=? AND conversation_id=?')
    .bind(identity.id,identity.conversationId).first();
  const admitted=await db.prepare('SELECT created_at FROM chat_admissions WHERE request_id=?').bind(identity.id).first();
  if(!admitted){
    try{const a=await db.prepare('SELECT finished_at,http_status,error_code FROM '+HD_AUDIT+' WHERE admission_id=? AND conversation_id=?').bind(identity.id,identity.conversationId).first();
      if(a?.finished_at&&a.http_status>=400&&a.http_status!==429)return {status:Number(a.http_status),data:{delivery:'complete',error:a.error_code||'server_processing_failed'}};
    }catch{}
    return {status:404,data:{delivery:'not_found'}};
  }
  let cached; if(row?.payload&&row.finished_at){
    try{cached=JSON.parse(row.payload);}catch{}
    if(cached&&row.http_status===200&&typeof cached.reply==='string'&&cached.reply.trim())
      return {status:200,data:{...cached,delivery:'complete'}};
  }
  // Recover a paid answer even if the request was disconnected before the
  // final HTTP envelope was saved. No lookup by conversation ID alone.
  const turn=await db.prepare('SELECT reply,model,status FROM chat_turns WHERE admission_id=? AND conversation_id=? ORDER BY id DESC LIMIT 1')
    .bind(identity.id,identity.conversationId).first();
  if(turn?.status==='answered'&&typeof turn.reply==='string'&&turn.reply.trim())
    return {status:200,data:{conversationId:identity.conversationId,reply:turn.reply,model:turn.model,delivery:'complete',recovered:true}};
  if(cached&&typeof cached==='object')return {status:Number(row.http_status)||503,data:{...cached,delivery:'complete'}};
  if(turn&&turn.status!=='answered')return {status:503,data:{error:'server_processing_failed',delivery:'complete'}};
  if(hdNow()-Number(admitted.created_at)>HD_PENDING_SECONDS)
    return {status:409,data:{error:'delivery_unknown',delivery:'unknown'}};
  return {status:202,data:{delivery:'pending'}};
}
export async function hdStart(db,delivery){
  if(!delivery)return;
  delivery.claimed=true;
  await db.prepare('INSERT INTO '+HD_TABLE+' (admission_id,conversation_id,created_at) VALUES (?,?,?) ON CONFLICT(admission_id) DO NOTHING')
    .bind(delivery.id,delivery.conversationId,hdNow()).run();
}
export async function hdFinish(db,identity,result){
  // Only an admitted request can store a row, preventing unauthenticated
  // arbitrary writes through the result/ack/invalid-message endpoints.
  const admitted=await db.prepare('SELECT created_at FROM chat_admissions WHERE request_id=?').bind(identity.id).first();
  if(!admitted)return;
  let data;try{data=await result.clone().json();}catch{data={error:'server_invalid_response'};}
  if(!data||typeof data!=='object')data={error:'server_invalid_response'};
  // The original response contains only intended public chat data. Do not cache
  // raw provider diagnostics or unexpected error bodies.
  if(!result.ok){
    data={error:typeof data.error==='string'&&/^[a-z0-9_]{1,80}$/i.test(data.error)?data.error:'server_processing_failed',
      ...(typeof data.reply==='string'?{reply:data.reply.slice(0,800)}:{}),
      ...(Number.isFinite(data.retryAt)?{retryAt:data.retryAt}:{}),
      ...(typeof data.limitType==='string'?{limitType:data.limitType}:{})};
  }
  const payload=JSON.stringify(data);
  if(payload.length>100000)throw Error('delivery_payload_too_large');
  await db.prepare('INSERT INTO '+HD_TABLE+' (admission_id,conversation_id,created_at,finished_at,http_status,error_code,payload) VALUES (?,?,?,?,?,?,?) ON CONFLICT(admission_id) DO UPDATE SET finished_at=excluded.finished_at,http_status=excluded.http_status,error_code=excluded.error_code,payload=excluded.payload WHERE '+HD_TABLE+'.finished_at IS NULL')
    .bind(identity.id,identity.conversationId,Number(admitted.created_at),hdNow(),result.status,data.error||null,payload).run();
}
const HD_ISSUES=new Set(['timeout','network','invalid_response','interrupted']);
async function hdMark(db,identity,{ack=false,issue='',recovered=false}={}){
  if(ack){
    // Ack means browser explicitly reported displaying the response, not proof
    // of human reading. No new row is created by a bogus capability.
    await db.prepare('UPDATE '+HD_TABLE+' SET acknowledged_at=COALESCE(acknowledged_at,?) WHERE admission_id=? AND conversation_id=?')
      .bind(hdNow(),identity.id,identity.conversationId).run();
  }else if(HD_ISSUES.has(issue)||recovered){
    await db.prepare('UPDATE '+HD_TABLE+' SET client_issue=COALESCE(client_issue,?), recovered_at=CASE WHEN ?=1 THEN COALESCE(recovered_at,?) ELSE recovered_at END WHERE admission_id=? AND conversation_id=?')
      .bind(HD_ISSUES.has(issue)?issue:null,recovered?1:0,hdNow(),identity.id,identity.conversationId).run();
  }
}
export async function hdPrune(db){
  await hdSchema(db);
  await db.prepare('DELETE FROM '+HD_TABLE+' WHERE created_at<?').bind(hdNow()-HD_RETENTION_SECONDS).run();
  await hdAuditSchema(db);
  await db.prepare('DELETE FROM '+HD_AUDIT+' WHERE created_at<?').bind(hdNow()-HD_RETENTION_SECONDS).run();
}
// HTML contains only a form; data is fetched after owner token verification.
const HD_ADMIN_HTML='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Журнал доставки чата</title><link rel="stylesheet" href="/admin/delivery.css"><main><h1>Журнал доставки</h1><p><a href="/admin/chats">Вернуться к разговорам</a></p><p>Показываются последние 100 принятых запросов. Подтверждение — сообщение браузера, не факт прочтения. Старые запросы без нового протокола не отображаются.</p><form id="form"><label>Административный токен <input id="token" type="password" autocomplete="off" required></label> <button>Обновить</button></form><p id="status" role="status"></p><div id="rows"></div></main><script src="/admin/delivery.js"></script></html>';
const HD_ADMIN_CSS='body{background:#f0eadc;color:#243b3d;font:16px system-ui;margin:0}main{max-width:1100px;margin:auto;padding:24px}input,button{padding:10px;font:inherit}article{background:#fffaf0;margin:10px 0;padding:12px;border:1px solid #d5c6a9;border-radius:8px;overflow-wrap:anywhere}small{display:block;color:#52666b}';
const HD_ADMIN_JS="document.getElementById('form').onsubmit=async e=>{e.preventDefault();const out=document.getElementById('rows'),s=document.getElementById('status');s.textContent='Загрузка…';try{const r=await fetch('/admin/delivery/data',{method:'POST',headers:{Authorization:'Bearer '+document.getElementById('token').value,'Content-Type':'application/json'},body:'{}'});const d=await r.json();if(!r.ok)throw Error('HTTP '+r.status);out.replaceChildren();for(const x of d.rows){const a=document.createElement('article'),h=document.createElement('strong'),p=document.createElement('small');h.textContent=new Date(x.created_at*1000).toLocaleString('ru-RU')+' · '+(x.acknowledged_at?'Браузер подтвердил получение':x.finished_at?'Ответ готов, подтверждения нет':x.state==='unknown'?'Результат не подтверждён':'Обработка');p.textContent='Разговор '+x.conversation_id.slice(0,8)+' · HTTP '+(x.http_status??'—')+' · '+(x.error_code||'без серверной ошибки')+' · '+(x.client_issue||'нет сообщения о сбое браузера')+(x.recovered_at?' · восстановлен':'');a.append(h,p);out.append(a)}s.textContent='Запросов: '+d.rows.length}catch(e){s.textContent='Не удалось загрузить журнал: '+e.message}};";
const HD_ADMIN_HEADERS={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'"};
export async function hdAdmin(request,env,authorize){
  const path=new URL(request.url).pathname,origin=request.headers.get('Origin');
  if(origin&&origin!==new URL(request.url).origin)return hdJsonResponse({error:'forbidden_origin'},403);
  const pages={'/admin/delivery':[HD_ADMIN_HTML,'text/html'],'/admin/delivery.css':[HD_ADMIN_CSS,'text/css'],'/admin/delivery.js':[HD_ADMIN_JS,'application/javascript']};
  if(Object.hasOwn(pages,path)&&request.method==='GET'){
    const [body,type]=pages[path];return new Response(body,{headers:{...HD_ADMIN_HEADERS,'Content-Type':type+'; charset=utf-8'}});
  }
  if(path!=='/admin/delivery/data'||request.method!=='POST')return hdJsonResponse({error:'not_found'},404);
  if(!await authorize(request,env))return hdJsonResponse({error:'unauthorized'},401);
  try{
    await hdSchema(env.GUARD_DB);
    const r=await env.GUARD_DB.prepare('SELECT conversation_id,created_at,finished_at,acknowledged_at,recovered_at,client_issue,http_status,error_code FROM '+HD_TABLE+' ORDER BY created_at DESC LIMIT 100').all();
    return hdJsonResponse({rows:(r.results||[]).map(x=>({...x,state:x.finished_at?'complete':hdNow()-x.created_at>HD_PENDING_SECONDS?'unknown':'pending'}))});
  }catch{return hdJsonResponse({error:'delivery_database_unavailable'},503);}
}
// Authenticate gateway metadata without trusting client headers.
async function heroGatewayVerify(request,env,character,op,body){
  const h=request.headers,ts=h.get('X-Hero-Gateway-Time'),ip=h.get('X-Hero-Gateway-IP'),sig=h.get('X-Hero-Gateway-Signature');
  if(ts===null&&ip===null&&sig===null)return {present:false,ok:false};
  const secret=env.GATEWAY_SHARED_SECRET;
  if(typeof secret!=='string'||!/^[a-f0-9]{64}$/i.test(secret)||!/^\d{10}$/.test(ts||'')||Math.abs(Date.now()/1000-Number(ts))>60||!ip||ip.length>45||!/^[a-f0-9:.]+$/i.test(ip)||!/^[a-f0-9]{64}$/i.test(sig||''))return {present:true,ok:false};
  try{
    const encoder=new TextEncoder();const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
    const bytes=Uint8Array.from(sig.match(/../g),x=>parseInt(x,16));
    const ok=await crypto.subtle.verify('HMAC',key,bytes,encoder.encode(JSON.stringify(['heroes-gateway-v1',character,op,ts,ip,JSON.stringify(body)])));
    return {present:true,ok,ip:ok?ip:null};
  }catch{return {present:true,ok:false};}
}

export async function hdRoute(request,env,ctx,{character,next,authorize}){
  const url=new URL(request.url),wirePath=url.pathname,origin=request.headers.get('Origin')||'';
  const viaGateway=/^\/api\/chat\/gateway-(check|submit|result|ack)$/.test(wirePath);
  const path=viaGateway?wirePath.replace('/gateway-','/'):wirePath;
  if(path.startsWith('/admin/delivery'))return hdAdmin(request,env,authorize);
  if(!['/api/chat/submit','/api/chat/result','/api/chat/ack','/api/chat/check'].includes(path)||request.method==='OPTIONS')
    return next(request,env,ctx,null);
  if(request.method!=='POST')return hdJsonResponse({error:'method_not_allowed'},405,origin);
  if(character==='sanko'&&origin&&origin!=='https://socman2023.github.io'&&origin!==url.origin)
    return hdJsonResponse({error:'forbidden_origin'},403);
  let body;
  try{body=await hdJson(request,path.endsWith('/submit')?35000:2000);}catch{return hdJsonResponse({error:'invalid_body'},400,origin);}
  const gateway=await heroGatewayVerify(request,env,character,path.split('/').at(-1),body);
  if((viaGateway&&!gateway.ok)||(!viaGateway&&gateway.present)||(!viaGateway&&path.endsWith('/check')))return hdJsonResponse({error:'gateway_signature_invalid'},403,origin);
  if(path.endsWith('/check'))return hdJsonResponse({ok:true,gatewayProtocol:1},200,origin);
  const identity=await hdIdentity(character,body);
  if(!identity)return hdJsonResponse({error:'invalid_delivery_key'},400,origin);
  identity.country=gateway.ok?'XX':heroCountry(request);identity.colo=gateway.ok?'YC':String(request.cf?.colo||'').slice(0,8);if(gateway.ok)identity.gatewayIP=gateway.ip;
  const db=env.GUARD_DB;
  try{
    await hdSchema(db);
    if(path.endsWith('/ack')){
      const found=await hdLookup(db,identity);
      if(found.data.delivery==='complete')await hdMark(db,identity,{ack:true});
      return hdJsonResponse({ok:true},200,origin);
    }
    const existing=await hdLookup(db,identity);
    if(path.endsWith('/result')||existing.status!==404){
      await hdMark(db,identity,{issue:body.clientIssue,recovered:existing.status===200&&existing.data.delivery==='complete'&&path.endsWith('/result')});
      return hdJsonResponse(body.compact===true?hdCompact(existing.data):existing.data,existing.status,origin);
    }
    // Do not store or forward the bearer key to model or logs.
    const compact=body.compact===true;delete body.deliveryKey;delete body.clientIssue;delete body.compact;
    url.pathname='/api/chat';const headers=new Headers(request.headers);
    headers.delete('Content-Length');
    for(const k of ['X-Hero-Gateway-Time','X-Hero-Gateway-IP','X-Hero-Gateway-Signature'])headers.delete(k);
    const forwarded=new Request(url,{method:'POST',headers,body:JSON.stringify(body)});
    const task=(async()=>{
      try{await hdAuditStart(db,identity,body,env);}catch{console.warn('hero_audit_start_failed');}
      let result;
      try{result=await next(forwarded,env,ctx,identity);}
      catch{result=hdJsonResponse({error:'server_processing_failed'},503,origin);}
      // The concurrent loser must never overwrite the winning request's record.
      if(result.status===202){
        const found=await hdLookup(db,identity);return hdJsonResponse(found.data,found.status===404?202:found.status,origin);
      }
      try{await hdAuditFinish(db,identity,result);}catch{console.warn('hero_audit_finish_failed');}
      try{if(identity.claimed){await hdFinish(db,identity,result);
        const found=await hdLookup(db,identity);if(found.data.delivery==='complete')return hdJsonResponse(compact?hdCompact(found.data):found.data,found.status,origin);
      }}catch{console.warn('hero_delivery_persist_failed');}
      if(!identity.claimed&&!result.ok)console.info('hero_delivery_not_admitted',JSON.stringify({character,status:result.status}));
      return result;
    })();
    // Keeps persistence alive on a disconnect within the Workers execution
    // lifetime. It is not a guarantee of unbounded background generation.
    if(ctx?.waitUntil)ctx.waitUntil(task.then(()=>{},()=>{}));
    return await task;
  }catch{return hdJsonResponse({error:'delivery_database_unavailable'},503,origin);}
}
