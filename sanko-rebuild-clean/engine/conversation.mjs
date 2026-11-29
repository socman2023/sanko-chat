/** New one-pass Sanko conversation. No dependency on legacy Worker. */
import {composePrompt} from './context.mjs';
import {checkSankoResponse} from './response-check.mjs';

export async function answerAsSanko({model,persona,context,knowledge=null,history=[],message,
  confirmedOleshka=false,allowUnapprovedForTest=false,
  sourceCharBudget=9_000,maxInputChars=15_000}={}) {
  if(!model || typeof model.generate!=='function')throw new TypeError('missing_model_adapter');
  if(!persona?.approved && !allowUnapprovedForTest)
    return {ok:false,error:'persona_not_approved',providerCalls:0};
  const prompt=composePrompt({persona,context,knowledge,history,message,
    confirmedOleshka,sourceCharBudget,maxInputChars});
  if(!prompt.ok)return {ok:false,error:prompt.reason,providerCalls:0,
    ...{approxInputChars:prompt.approxInputChars}};
  let result;
  try {result=await model.generate({system:prompt.system,history:prompt.messages,
      message:prompt.message,maxOutputTokens:768});}
  catch(err){return {ok:false,error:'provider_unavailable',
    attempts:Array.isArray(err?.attempts)?err.attempts:undefined,
    providerCalls:Array.isArray(err?.attempts)?err.attempts.length:1,
    diagnostic:String(err?.code||err?.message||err?.name||'error').replace(/AIza[A-Za-z0-9_-]+/g,'[redacted]').slice(0,120),usage:err?.usage||null};}
  const reply=typeof result?.text==='string'?result.text.trim():'';
  const check=checkSankoResponse(reply);
  if(!check.ok)return {ok:false,error:'response_quality_failed',
    attempts:Array.isArray(result?.attempts)?result.attempts.map((a,i,all)=>
      i===all.length-1?{...a,result:'response_quality_failed'}:a):undefined,
    providerCalls:Array.isArray(result?.attempts)?result.attempts.length:1,
    qualityReasons:check.reasons,usage:result?.usage||null};
  return {ok:true,reply,providerCalls:Array.isArray(result?.attempts)?result.attempts.length:1,
    attempts:result?.attempts,fallbackUsed:result?.fallbackUsed===true,model:result?.model||'unknown',
    usage:result?.usage||null,
    approxInputChars:prompt.approxInputChars,
    contextPostCount:prompt.system.match(/"sourceUrl"/gu)?.length||0,
    qualityCheck:'mechanical_checks_only_not_semantic_qa'};
}
