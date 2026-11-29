#!/usr/bin/env node
// Run locally with the actual Cloudflare-exported Oleshka 3.9.4 source.
// No private source, KV data, secrets, or uploads are included.
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const srcModule=new URL('../engine/provider-cascade.mjs',import.meta.url);
const sha=s=>createHash('sha256').update(s).digest('hex');
const ANCHOR='const response = await callGemini(env, system, contents);';
export function patchOleshka(source,cascade){
  if(typeof source!=='string'||!source.includes('3.9.4')||
      !source.includes('normalizeOleshkaFaith')||!source.includes('GEMINI_MAX_OUTPUT_TOKENS')||
      !source.includes('async function callOneGemini')||!source.includes('async function callGemini'))
    throw Error('Not the expected approved 3.9.4 source. No changes written.');
  if(source.includes('heroRunCascade')||source.includes('heroesCallChatCascade'))
    throw Error('Cascade is already installed. No changes written.');
  if(source.split(ANCHOR).length!==2)throw Error('Chat model call is missing or ambiguous.');
  if(!cascade.includes('export async function heroRunCascade')||!cascade.includes('qwen/qwen3.8-27b')||
      !cascade.includes('baidu/ernie-5.5-flash-preview:free'))
    throw Error('Shared cascade file missing or incompatible.');
  // The actual chat call is replaced, NOT the function used by diary extraction.
  // Leave ALL other original code intact, including v3.9.4 faith normalization.
  const embedded=cascade.replace(/^export\s+/gm,'');
  const wrapper="\n\nasync function heroesCallChatCascade(env, system, contents) {\n"+
    "  const result=await heroRunCascade(env,system,contents,{\n"+
    "    maxOutputTokens:GEMINI_MAX_OUTPUT_TOKENS,\n"+
    "    invokeGemini:(e,item,s,c,max,timeout,transport)=>heroCallGemini(e,item,s,c,max,timeout,transport,{thinkingConfig:{thinkingLevel:'low'}})\n"+
    "  });\n"+
    "  for(const a of result.attempts)console.info('hero_model_attempt',JSON.stringify({model:a.model,provider:a.provider,result:a.result,usage:a.usage}));\n"+
    "  return result;\n}\n";
  const updated=source.replace(ANCHOR,'const response = await heroesCallChatCascade(env, system, contents);')+
    '\n\n// Shared model cascade patch 2026-11-29 (chat only)\n'+embedded+wrapper;
  return updated;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [input,output]=process.argv.slice(2);
  if(!input||!output||resolve(input)===resolve(output))throw Error('Usage: node patch-oleshka.mjs current-3.9.4.js patched-worker.js (different files)');
  const original=readFileSync(input,'utf8'),cascade=readFileSync(srcModule,'utf8');
  const out=patchOleshka(original,cascade);
  const tmp=mkdtempSync(join(tmpdir(),'oleshka-patch-'));
  try{
    const path=join(tmp,'worker.mjs');writeFileSync(path,out);
    const check=spawnSync(process.execPath,['--check',path],{encoding:'utf8'});
    if(check.status!==0)throw Error('Syntax check failed; output not written: '+check.stderr.slice(0,800));
    writeFileSync(output,out,{flag:'wx'});
    console.log(JSON.stringify({inputSha256:sha(original),outputSha256:sha(out),sharedCascadeSha256:sha(cascade),bytes:Buffer.byteLength(out),output},null,2));
  }finally{rmSync(tmp,{recursive:true,force:true});}
}
