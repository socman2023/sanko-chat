import test from 'node:test';
import assert from 'node:assert/strict';
import {heroCountry,heroModelsForCountry,heroRunCascade} from '../provider-cascade.mjs';
const glm='@cf/zai-org/glm-4.7-flash',qwen='@cf/qwen/qwen3.8-27b';
test('RU only uses independent Workers AI route; country is trusted edge metadata',()=>{
 assert.deepEqual(heroModelsForCountry('RU').map(x=>x.id),[glm,qwen]);
 assert.equal(heroModelsForCountry('LT')[0].provider,'gemini');
 assert.equal(heroModelsForCountry('LT',{CHAT_MODEL_ROUTE:'workers-ai-first'})[0].id,glm);
 assert.equal(heroCountry({cf:{country:'RU'}}),'RU');
 assert.equal(heroCountry(new Request('https://example.com',{headers:{'CF-IPCountry':'RU'}})),'XX');
});
test('GLM capacity failure recovers with Qwen; no Gemini key required',async()=>{
 const calls=[];const env={AI:{run:async id=>{calls.push(id);if(id===glm)throw {code:3040};return {choices:[{finish_reason:'stop',message:{content:'Привет!'}}]}}}};
 const r=await heroRunCascade(env,'test',[],{models:heroModelsForCountry('RU'),cooldown:new Map(),invokeGemini:()=>assert.fail('Gemini in RU')});
 assert.equal(r.model,qwen);assert.deepEqual(calls,[glm,qwen]);assert.equal(r.fallbackUsed,true);
});
test('Explicit regional Gemini error skips same-provider models; safety rejection does not switch',async()=>{
 let n=0;
 const env={GEMINI_API_KEY:'fake',AI:{run:async()=>({response:'Привет!'})}};
 let r=await heroRunCascade(env,'test',[],{cooldown:new Map(),transport:async()=>{n++;return Response.json({error:{message:'User location is not supported for the API use.'}},{status:400})}});
 assert.equal(n,1);assert.equal(r.model,glm);assert.equal(r.attempts[0].result,'provider_region');
 n=0;r=await heroRunCascade({GEMINI_API_KEY:'fake',AI:{run:async()=>assert.fail('must not bypass safety')}},'test',[],{cooldown:new Map(),transport:async()=>{n++;return Response.json({promptFeedback:{blockReason:'SAFETY'}})}});
 assert.equal(n,1);assert.equal(r.reason,'blocked');
});
