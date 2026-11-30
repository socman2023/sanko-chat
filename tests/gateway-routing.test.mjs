import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
const source=readFileSync(new URL('../assets/delivery.js',import.meta.url),'utf8');
const gateway='https://test.apigw.yandexcloud.net/chat';
const api=hero=>'https://'+hero+'-chat-api.boysinger2008.workers.dev/api/chat';
const id='d3537173-7bbd-48cf-b8d2-ac1c31a47ddf';
const complete={delivery:'complete',reply:'test reply',model:'test'};
const json=(data,status=200)=>Response.json(data,{status});
function setup(fetcher,{enabled=true}={}){
 const calls=[],storage=new Map();
 const sandbox={URL,AbortController,crypto:webcrypto,setTimeout:(fn,ms)=>setTimeout(fn,ms<=2500?0:ms),clearTimeout,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},fetch:async(url,opts)=>{const body=JSON.parse(opts.body);const via=url===gateway;const op=via?body.op:url.split('/').at(-1);calls.push({via,op,body:via?body.payload:body,hero:via?body.hero:null,url});return fetcher(calls.at(-1),opts);}};
 vm.runInNewContext(source.replace(/const GATEWAY_URL='[^']*'/,"const GATEWAY_URL='"+(enabled?gateway:'')+"'"),sandbox);
 return {delivery:sandbox.HeroDelivery,calls};
}
for(const hero of ['oleshka','sanko']){
 test(hero+': direct path succeeds without gateway',async()=>{
   const {delivery,calls}=setup(c=>json(c.op==='ack'?{ok:true}:complete));
   const p=delivery.newPending(id,'hello');const r=await delivery.submit(api(hero),p,{message:'hello'},{attempts:4,wait:1});assert.equal(r.state,'ready');await delivery.ack(api(hero),p);assert.equal(calls.some(c=>c.via),false);
 });
 test(hero+': lost direct response, one failover submit, same identity, recover and acknowledge',async()=>{
   let accepted=false;
   const {delivery,calls}=setup(c=>{
     if(!c.via){if(c.op==='submit')accepted=true;throw new TypeError('simulated lost connection')}
     assert.equal(c.hero,hero);
     if(c.op==='submit'){assert(accepted);return json({delivery:'pending'},202)}
     if(c.op==='result')return json(complete);
     return json({ok:true});
   });
   const p=delivery.newPending(id,'hello');const r=await delivery.submit(api(hero),p,{message:'hello'},{attempts:8,wait:1});assert.equal(r.state,'ready');await delivery.ack(api(hero),p);
   const submissions=calls.filter(c=>c.op==='submit');assert.equal(submissions.length,2);assert.equal(submissions.filter(c=>c.via).length,1);assert(calls.some(c=>c.via&&c.op==='result'));assert(calls.some(c=>c.via&&c.op==='ack'));
   for(const c of calls){assert.equal(c.body.conversationId,id);assert.equal(c.body.deliveryKey,p.deliveryKey);assert.equal(Object.hasOwn(c.body,'pilotToken'),false)}
 });
 test(hero+': quota denial is not bypassed',async()=>{
   const {delivery,calls}=setup(()=>json({error:'quota_exhausted'},429));
   const p=delivery.newPending(id,'hello');const r=await delivery.submit(api(hero),p,{message:'hello'},{attempts:4,wait:1});assert.equal(r.state,'failed');assert.equal(r.data.error,'quota_exhausted');assert.equal(calls.some(c=>c.via),false);
 });
 test(hero+': saved pending recovery only polls and can return to direct route',async()=>{
   const {delivery,calls}=setup(c=>{if(c.via)throw new TypeError('network');return json(complete)});
   const p=delivery.newPending(id,'hello');p.route='gateway';const r=await delivery.recover(api(hero),p,{attempts:4,wait:1});assert.equal(r.state,'ready');assert(calls.every(c=>c.op==='result'));assert.equal(calls[0].via,true);assert.equal(calls[1].via,false);
 });
}
test('disabled release makes no gateway calls',async()=>{
 const {delivery,calls}=setup(()=>json(complete),{enabled:false});const p=delivery.newPending(id,'hello');const r=await delivery.submit(api('oleshka'),p,{message:'hello'},{attempts:3,wait:1});assert.equal(r.state,'ready');assert(calls.every(c=>!c.via));
});
