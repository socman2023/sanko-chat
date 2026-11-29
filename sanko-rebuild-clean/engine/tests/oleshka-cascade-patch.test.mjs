import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {patchOleshka} from '../../tools/patch-oleshka.mjs';
const cascade=readFileSync(new URL('../provider-cascade.mjs',import.meta.url),'utf8');
// Synthetic call-site fixture only. No private Oleshka source stored in GitHub.
const fixture="const VERSION='3.9.4';\nconst GEMINI_MAX_OUTPUT_TOKENS = 4096;\n"+
"function normalizeOleshkaFaith(x){return x;}\n"+
"async function callOneGemini(){return null;}\n"+
"async function callGemini(env,system,contents){return null;}\n"+
"async function diary(env,instructions,contents){const r=await callGemini(env,instructions,contents);return r;}\n"+
"async function chat(env,system,contents){const response = await callGemini(env, system, contents);return normalizeOleshkaFaith(response.reply);}\n"+
"export default {fetch:chat};";
test('patch replaces only chat model call, keeps cron, faith and original source bytes elsewhere',()=>{
 const patched=patchOleshka(fixture,cascade);
 const expected=fixture.replace('const response = await callGemini(env, system, contents);','const response = await heroesCallChatCascade(env, system, contents);');
 assert(patched.startsWith(expected+'\n\n'));
 assert(patched.includes('const r=await callGemini(env,instructions,contents)'));
 assert(patched.includes("thinkingConfig:{thinkingLevel:'low'}"));
 assert(!patched.includes('export async function heroRunCascade'));
});
test('patch refuses stale version, ambiguous call site and second application',()=>{
 assert.throws(()=>patchOleshka(fixture.replace('3.9.4','3.9.3'),cascade));
 assert.throws(()=>patchOleshka(fixture+'\n'+fixture,cascade));
 assert.throws(()=>patchOleshka(patchOleshka(fixture,cascade),cascade));
});
