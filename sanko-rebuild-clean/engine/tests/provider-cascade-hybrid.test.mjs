import test from 'node:test';
import assert from 'node:assert/strict';
import {HERO_MODELS,heroRunCascade,HeroCascadeAdapter,heroProviderStatus} from '../provider-cascade.mjs';
import {readHybridEvidence,QWEN_EMBEDDING} from '../../runtime/hybrid-knowledge.mjs';
const env={GEMINI_API_KEY:'synthetic',GROQ_API_KEY:'synthetic',GROQ_FREE_TIER:'true',OPENROUTER_API_KEY:'synthetic'};
const contents=[{role:'user',parts:[{text:'Кто твой отец?'}]}];
const geminiOK=()=>Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'Здрав будь!'}]}}],usageMetadata:{promptTokenCount:5000,candidatesTokenCount:5,totalTokenCount:5005}});
const compatibleOK=()=>Response.json({choices:[{finish_reason:'stop',message:{content:'Здрав будь!'}}],usage:{prompt_tokens:5000,completion_tokens:5,total_tokens:5005}});
const run=(transport,options={})=>heroRunCascade(env,'test system',contents,{transport,cooldown:new Map(),...options});
test('only primary called on success, real usage unchanged',async()=>{
 const calls=[];const r=await run(async(u,o)=>{calls.push(JSON.parse(o.body));return geminiOK();});
 assert.equal(r.model,HERO_MODELS[0].id);assert.equal(calls.length,1);assert.equal(r.attempts.length,1);
 assert.equal(r.usage.promptTokenCount,5000);assert.equal(r.fallbackUsed,false);
});
test('ordered four Gemini retries then Groq, no parallel calls, same prompt',async()=>{
 const calls=[];let active=0;
 const r=await run(async(u,o)=>{assert.equal(active++,0);const b=JSON.parse(o.body);calls.push({u,b});await Promise.resolve();active--;
 return u.includes('groq.com')?compatibleOK():Response.json({}, {status:429});});
 assert.equal(calls.length,5);assert.deepEqual(calls.slice(0,4).map(x=>x.u.split('/').pop().split(':')[0]),HERO_MODELS.slice(0,4).map(m=>m.id));
 assert.equal(calls[4].b.model,'qwen/qwen3.8-27b');assert.equal(calls[4].b.reasoning_effort,'none');
 assert.equal(calls[4].b.messages[0].content,'test system');
 assert.equal(r.attempts.length,5);assert.equal(r.usage.promptTokenCount,5000);assert(r.fallbackUsed);
});
test('OpenRouter only explicit free ID, zero-price cap and no implicit provider fallback',async()=>{
 const calls=[];const r=await run(async(u,o)=>{calls.push({u,b:JSON.parse(o.body)});return u.includes('openrouter.ai')?compatibleOK():Response.json({}, {status:503});});
 assert.equal(calls.length,6);const b=calls[5].b;assert(b.model.endsWith(':free'));
 assert.deepEqual(b.provider,{max_price:{prompt:0,completion:0},allow_fallbacks:false});assert.equal(r.provider,'openrouter');
});
test('missing keys or unconfirmed free Groq tier are skipped, not attempted',async()=>{
 const calls=[];const r=await heroRunCascade({GEMINI_API_KEY:'x',GROQ_API_KEY:'x'},'test',contents,
 {cooldown:new Map(),transport:async u=>{calls.push(u);return Response.json({}, {status:404});}});
 assert.equal(r.ok,false);assert.equal(calls.length,4);assert(!calls.some(u=>u.includes('groq.com')));
 assert.equal(heroProviderStatus({GROQ_API_KEY:'x'}).find(x=>x.provider==='groq').configured,false);
});
test('safety blocks and bad requests never bypassed by other providers',async()=>{
 for(const fixture of [()=>Response.json({promptFeedback:{blockReason:'SAFETY'}}),()=>Response.json({}, {status:400}),()=>Response.json({}, {status:401}),()=>Response.json({}, {status:403})]){
  let calls=0;const r=await run(async()=>{calls++;return fixture();});assert.equal(r.ok,false);assert.equal(calls,1);
 }
});
test('cooldown skips failed model then returns to primary after expiry',async()=>{
 const cooldown=new Map();let now=1000;let count=0;
 const transport=async()=>++count===1?Response.json({}, {status:429}):geminiOK();
 const options={transport,cooldown,clock:()=>now};
 assert.equal((await heroRunCascade(env,'s',contents,options)).model,HERO_MODELS[1].id);
 assert.equal((await heroRunCascade(env,'s',contents,options)).model,HERO_MODELS[1].id);
 now+=61000;assert.equal((await heroRunCascade(env,'s',contents,options)).model,HERO_MODELS[0].id);
});
test('truncated answer fallback records actual failed usage',async()=>{
 let n=0;const r=await run(async()=>++n===1?Response.json({candidates:[{finishReason:'MAX_TOKENS'}],usageMetadata:{promptTokenCount:4800,totalTokenCount:5500}}):geminiOK());
 assert.equal(r.attempts.length,2);assert.equal(r.attempts[0].usage.promptTokenCount,4800);assert.equal(r.attempts[0].result,'truncated_by_model');
});
test('overall time budget cannot trigger extra attempts after deadline',async()=>{
 let now=0,calls=0;const r=await run(async()=>{calls++;now+=56000;return Response.json({}, {status:503});},{clock:()=>now});assert.equal(calls,1);assert.equal(r.ok,false);
});
test('cascade adapter retains exact same history and reports all attempts',async()=>{
 const adapter=new HeroCascadeAdapter(env,{cooldown:new Map(),transport:async()=>geminiOK()});
 const r=await adapter.generate({system:'test',history:[{role:'model',text:'Hi'}],message:'hi'});
 assert.equal(r.attempts.length,1);assert.equal(r.text,'Здрав будь!');
});
const fakeDb={prepare:()=>({bind:()=>({all:async()=>({results:[]})})})};
test('Qwen vector retrieval respects character partition, dimensions and budget',async()=>{
 const seen=[];const env={GUARD_DB:fakeDb,AI:{run:async(model,args)=>{seen.push({model,args});return {data:[Array(1024).fill(0.1)]};}},
 KNOWLEDGE:{query:async(v,options)=>{seen.push({v,options});return {matches:[
  {id:'private',score:.99,metadata:{character:'oleshka',text:'private'}},
  {id:'a',score:.9,metadata:{character:'shared',text:'Сведения о мире',source:'book'}},
  {id:'b',score:.8,metadata:{character:'sanko',text:'Биография героя',source:'heroes'}},
  {id:'c',score:.7,metadata:{character:'shared',text:'Сведения о мире'}},
 ]};}}};
 const r=await readHybridEvidence(env,'Расскажи о царстве');
 assert.equal(seen[0].model,QWEN_EMBEDDING);assert.equal(seen[1].v.length,1024);
 assert.deepEqual(seen[1].options.filter,{character:{$in:['shared','sanko']}});
 assert.equal(r.vectorHits,2);assert(!r.hits.some(h=>h.id==='private'));assert(r.selectedCharacters<=8000);
});
test('greeting skips embedding; vector failure gracefully retains lexical lookup',async()=>{
 let calls=0;const env={GUARD_DB:fakeDb,AI:{run:async()=>{calls++;throw Error('down');}},KNOWLEDGE:{query:async()=>{throw Error('must not query');}}};
 assert.equal((await readHybridEvidence(env,'Привет!')).status,'not_needed');assert.equal(calls,0);
 const r=await readHybridEvidence(env,'Расскажи о царстве');assert.equal(r.vectorStatus,'unavailable');assert.equal(calls,1);
});
test('dated question excludes wrong dates even if service returns them',async()=>{
 const env={GUARD_DB:fakeDb,AI:{run:async()=>({data:[Array(1024).fill(.1)]})},
 KNOWLEDGE:{query:async(v,o)=>{assert.deepEqual(o.filter.date,{$gte:'2026-11-06',$lt:'2026-11-07'});return {matches:[
 {id:'wrong',score:.9,metadata:{character:'shared',date:'2026-11-05',text:'wrong'}},
 {id:'right',score:.8,metadata:{character:'sanko',date:'2026-11-06',text:'right'}}]};}}};
 const r=await readHybridEvidence(env,'Расскажи про 2026-11-06');assert.deepEqual(r.hits.map(x=>x.id),['right']);
});
