import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {hdRoute,hdStart,hdIdentity,hdSchema} from '../delivery.mjs';
import {admit,storeTurn} from '../guard-store.mjs';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const uuid='ad9f749f-5d1e-4e31-b076-f7dd03a25cc0',key='ab'.repeat(32);
const other='cd'.repeat(32);
function dbFixture(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('CREATE TABLE chat_admissions(request_id TEXT PRIMARY KEY, day TEXT, month TEXT, client_hash TEXT, created_at INTEGER); CREATE TABLE chat_turns(id INTEGER PRIMARY KEY,conversation_id TEXT,admission_id TEXT,asked_at INTEGER,question TEXT,reply TEXT,model TEXT,status TEXT);');
 const db={prepare(sql){const stmt=sqlite.prepare(sql);const b=(args=[])=>({first:async()=>stmt.get(...args)||null,all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}}),bind:(...next)=>b(next)});return b();}};
 return {db,sqlite};
}
const request=(path,body,headers={})=>new Request('https://worker.example/api/chat/'+path,{method:'POST',headers:{Origin:'https://socman2023.github.io','Content-Type':'application/json',...headers},body:JSON.stringify(body)});
const creds={conversationId:uuid,deliveryKey:key};
const json=(data,status=200)=>Response.json(data,{status});
function makeHarness(){
 const {db,sqlite}=dbFixture();let calls=0;
 const env={GUARD_DB:db};
 const next=async(r,e,c,delivery)=>{
  const body=await r.json();assert.equal(body.deliveryKey,undefined);
  const a=await admit({db,day:'2026-11-30',ip:'127.0.0.1',secret:'a-long-secret-for-test-only',deliveryId:delivery.id});
  if(!a.ok)return json({delivery:'pending'},202);
  await hdStart(db,delivery);calls++;
  await storeTurn({db,conversationId:body.conversationId,requestId:a.requestId,message:body.message,reply:'Ответ сохранён',model:'fixture'});
  return json({conversationId:body.conversationId,reply:'Ответ сохранён',model:'fixture',knowledge:{focusDate:'2026-11-30'}});
 };
 const route=(path,body)=>hdRoute(request(path,body),env,null,{character:'sanko',next,authorize:async()=>false});
 return {db,sqlite,route,env,next,calls:()=>calls};
}
test('real SQLite: duplicate submissions and recovery never generate twice; capability is not stored',async()=>{
 const h=makeHarness();
 const [a,b]=await Promise.all([h.route('submit',{...creds,message:'Привет'}),h.route('submit',{...creds,message:'Привет'})]);
 assert([200,202].includes(a.status));assert([200,202].includes(b.status));
 assert.equal(h.calls(),1);
 const result=await h.route('result',{...creds,clientIssue:'timeout'});
 assert.equal(result.status,200);assert.equal((await result.json()).reply,'Ответ сохранён');
 assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM chat_admissions').get().n,1);
 assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n,1);
 assert.equal(h.sqlite.prepare('SELECT admission_id FROM hero_chat_delivery_v1').get().admission_id.includes(key),false);
 assert.equal((await h.route('result',{...creds,deliveryKey:other})).status,404);
 assert.equal((await h.route('result',{...creds,conversationId:'9f9b9d07-cf21-4123-a16e-ecbacd415e82'})).status,404);
 const ack=await h.route('ack',creds);assert.equal(ack.status,200);
 const row=h.sqlite.prepare('SELECT * FROM hero_chat_delivery_v1').get();
 assert(row.acknowledged_at);assert(row.recovered_at);assert.equal(row.client_issue,'timeout');
});
test('recover saved transcript if final HTTP envelope was lost; never call generator on result',async()=>{
 const h=makeHarness(),id=await hdIdentity('sanko',creds);
 await hdSchema(h.db);
 await admit({db:h.db,day:'2026-11-30',ip:'test',secret:'a-long-secret-for-test-only',deliveryId:id.id});
 await hdStart(h.db,id);
 await storeTurn({db:h.db,conversationId:uuid,requestId:id.id,message:'Привет',reply:'Готовый ответ',model:'fixture'});
 const r=await h.route('result',creds);assert.equal(r.status,200);assert.equal((await r.json()).reply,'Готовый ответ');assert.equal(h.calls(),0);
});
test('a later HTTP exception cannot overwrite a successful transcript',async()=>{
 const h=makeHarness();const next=async(...args)=>{await h.next(...args);throw Error('response construction failure');};
 const r=await hdRoute(request('submit',{...creds,message:'Привет'}),h.env,null,{character:'sanko',next,authorize:async()=>false});
 assert.equal(r.status,200);assert.equal((await r.json()).reply,'Ответ сохранён');assert.equal(h.calls(),1);
});
test('invalid or unknown capability never runs generator and admin data needs token',async()=>{
 const h=makeHarness();
 assert.equal((await h.route('submit',{...creds,deliveryKey:'weak',message:'Hi'})).status,400);
 assert.equal((await h.route('result',{...creds,deliveryKey:other})).status,404);
 const r=await hdRoute(new Request('https://worker.example/admin/delivery/data',{method:'POST',body:'{}'}),h.env,null,{character:'sanko',next:h.next,authorize:async()=>false});
 assert.equal(r.status,401);assert.equal(h.calls(),0);
});
const clientCode=readFileSync(new URL('../../../assets/delivery.js',import.meta.url),'utf8');
test('browser after a lost response retrieves stored answer without another submit',async()=>{
 const calls=[];const ctx={AbortController,crypto,Response,setTimeout,clearTimeout,fetch:async(url)=>{calls.push(url);if(url.endsWith('/submit'))throw Error('lost network');return json({delivery:'complete',reply:'Recovered'});}};
 vm.createContext(ctx);vm.runInContext(clientCode,ctx);
 const p=ctx.HeroDelivery.newPending(uuid,'Hi');
 const r=await ctx.HeroDelivery.submit('https://worker.example/api/chat',p,{message:'Hi'},{attempts:1,wait:0});
 assert.equal(r.state,'ready');assert.equal(r.data.reply,'Recovered');
 assert.deepEqual(calls,['https://worker.example/api/chat/submit','https://worker.example/api/chat/result']);
});
test('browser legacy fallback only after explicit old-route 404; not after unknown failure',async()=>{
 const calls=[];const ctx={AbortController,crypto,Response,setTimeout,clearTimeout,fetch:async(url)=>{calls.push(url);return url.endsWith('/submit')?json({error:'Not found'},404):json({reply:'Old reply'});}};
 vm.createContext(ctx);vm.runInContext(clientCode,ctx);
 const r=await ctx.HeroDelivery.submit('https://worker.example/api/chat',ctx.HeroDelivery.newPending(uuid,'Hi'),{message:'Hi'},{allowLegacy:true,attempts:1,wait:0});
 assert.equal(r.state,'ready');assert.equal(r.legacy,true);assert.equal(calls.length,2);
});
