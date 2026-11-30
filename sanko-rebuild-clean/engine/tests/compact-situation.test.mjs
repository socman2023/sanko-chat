import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCompactSankoSituation,compactSankoSituation,isCompactConversation} from '../../chronicle/compact-situation.mjs';
import {composePrompt} from '../context.mjs';
const date='2026-11-29';
const original='Вечером Санко вместе с нами дошёл до горных ворот. Мы устроились у входа до утра. '+('На дороге разговаривали о припасах. '.repeat(60))+'Санко остался у ворот. Мы сидели в каменной нише.';
const posts=[{postId:1,publishedDay:date,textSha256:'test-source-1',fullSourceText:original,sourceUrl:'https://example.com/post'}];
test('bounded excerpts only where Sanko is named; no invented state',()=>{
 const state=buildCompactSankoSituation(posts);assert.equal(state.date,date);assert(state.text.length<=900);
 assert(state.text.includes('Санко'));assert(state.text.includes('ворот'));assert.equal(buildCompactSankoSituation([{...posts[0],fullSourceText:'Олешка ушёл один.'}]),null);
});
test('cache updates only when source fingerprint changes',async()=>{
 const map=new Map();let writes=0;const env={CURRENT_CONTEXT:{get:async k=>map.get(k),put:async(k,v)=>{writes++;map.set(k,v)}}};
 const a=await compactSankoSituation(env,posts);assert.equal(writes,1);
 assert.deepEqual(await compactSankoSituation(env,posts),a);assert.equal(writes,1);
 await compactSankoSituation(env,[{...posts[0],textSha256:'test-source-2',fullSourceText:'Санко теперь у других ворот.'}]);assert.equal(writes,2);
});
test('small talk contains compact situation but no full post or vector corpus',()=>{
 const context={today:'2026-11-30',lastKnownPublicationDay:date,sourceStatus:'read_complete',verifiedPersonalClaims:[],sourcePosts:posts,unselectedSourceCount:0,hasVerifiedTodayEvents:false};
 const result=composePrompt({persona:{instructions:'Ты Санко.'},context,message:'Привет! Как дела?',knowledge:{hits:[{text:'НЕ НУЖНО ЭТОТ АРХИВ'}]}});
 assert(result.ok);assert(result.system.includes('ворот'));assert(!result.system.includes(original));assert(!result.system.includes('НЕ НУЖНО ЭТОТ АРХИВ'));assert.equal(result.sourceTextChars,0);
 assert(isCompactConversation('Что нового?'));assert(!isCompactConversation('Что случилось 29 ноября?'));
});
