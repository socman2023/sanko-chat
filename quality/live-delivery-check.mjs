// Production verification: exactly one generated response; all subsequent calls only recover/ack.
import assert from 'node:assert/strict';
const base='https://sanko-chat-api.boysinger2008.workers.dev';
let health;
for(let i=0;i<30;i++){
 try{const r=await fetch(base+'/health',{signal:AbortSignal.timeout(6000)}),d=await r.json();
 if(r.ok&&d.deliveryProtocol===1&&d.engine==='sanko-clean-3.0.0'){health=d;break;}}catch{}
 await new Promise(r=>setTimeout(r,3000));
}
assert(health,'new production delivery protocol not ready');
assert(health.modelCascade?.length===6&&health.modelCascade.every(m=>m.configured));
const creds={conversationId:crypto.randomUUID(),deliveryKey:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')};
async function post(path,data){
 const r=await fetch(base+'/api/chat/'+path,{method:'POST',headers:{Origin:'https://socman2023.github.io','Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(110000)});
 return {status:r.status,data:await r.json()};
}
const first=await post('submit',{...creds,message:'Привет! Как дела?',history:[]});
assert.equal(first.status,200,JSON.stringify({error:first.data?.error}));
assert(first.data.reply&&first.data.delivery==='complete');
const recovered=await post('result',{...creds,clientIssue:'interrupted'});
assert.equal(recovered.status,200);assert.equal(recovered.data.reply,first.data.reply);
const duplicate=await post('submit',{...creds,message:'Привет! Как дела?',history:[]});
assert.equal(duplicate.status,200);assert.equal(duplicate.data.reply,first.data.reply);
const wrong=await post('result',{...creds,deliveryKey:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')});
assert.equal(wrong.status,404);
assert.equal((await post('ack',creds)).status,200);
const admin=await fetch(base+'/admin/delivery/data',{method:'POST',body:'{}'});
assert.equal(admin.status,401);
console.log('liveDelivery',JSON.stringify({version:health.engine,protocol:health.deliveryProtocol,model:first.data.model,inputTokens:first.data.contextMetrics?.inputTokens,initial:first.status,recovery:recovered.status,duplicate:duplicate.status,sameReply:true,wrongCapability:wrong.status,ack:200,adminUnauthorized:admin.status}));
const page=await fetch('https://socman2023.github.io/sanko-chat/?delivery-check='+Date.now(),{signal:AbortSignal.timeout(10000)});
console.log('livePages',JSON.stringify({http:page.status,hasNewScript:(await page.text()).includes('delivery.js?v=20261130')}));
