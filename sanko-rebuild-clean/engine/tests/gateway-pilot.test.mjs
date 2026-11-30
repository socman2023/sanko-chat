import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {hdRoute} from '../../runtime/delivery.mjs';
const secret='a'.repeat(64),env={GATEWAY_SHARED_SECRET:secret};
const ts=String(Math.floor(Date.now()/1000)),ip='203.0.113.12',body={};
function sign(character,op,body,tsValue=ts,ipValue=ip){return createHmac('sha256',secret).update(JSON.stringify(['heroes-gateway-v1',character,op,tsValue,ipValue,JSON.stringify(body)])).digest('hex')}
const hdr={'X-Hero-Gateway-Time':ts,'X-Hero-Gateway-IP':ip,'X-Hero-Gateway-Signature':sign('sanko','check',body)};
const call=(headers,body={},route='gateway-check',bindings=env)=>hdRoute(new Request('https://worker.example/api/chat/'+route,{method:'POST',headers,body:JSON.stringify(body)}),bindings,{}, {character:'sanko',next:()=>{throw Error('must not generate')},authorize:()=>false});
test('signed check succeeds; no DB or model needed',async()=>{const r=await call(hdr);assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,gatewayProtocol:1})});
test('unsigned, modified, expired or cross-character signatures fail closed',async()=>{for(const r of [await call({}),await call({...hdr,'X-Hero-Gateway-IP':'203.0.113.13'}),await call(hdr,{message:'tampered'}),await call({...hdr,'X-Hero-Gateway-Signature':sign('oleshka','check',body)}),await call({...hdr,'X-Hero-Gateway-Time':String(Number(ts)-120)}),await call(hdr,{},'gateway-check',{})])assert.equal(r.status,403)});
test('signed headers cannot be used on legacy endpoint or other operation',async()=>{assert.equal((await call(hdr,{},'submit')).status,403);assert.equal((await call(hdr,{},'gateway-result')).status,403)});
