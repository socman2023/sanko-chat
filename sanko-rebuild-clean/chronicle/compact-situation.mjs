/** Compact current situation is a bounded excerpt from approved source text,
 * not a new claim and not a transfer of Oleshka's memories. No LLM calls.
 */
export const SITUATION_KEY='sanko:current-situation:v1';
export const SITUATION_MAX=900;
const clean=raw=>String(raw||'').replace(/\[(?:id|club)\d+\|([^\]]+)\]/gu,'$1').split(/\r?\n/u).map(x=>x.trim()).filter(x=>x&&!/^#|^https?:\/\/|^Если вам нравится|^Канал Олешки|^Подписывайтесь/iu.test(x)).join('\n');
const sanko=/(?:Санко|Санка|Санке|Санку|Санком|Сань Ко)/iu;
const location=/(?:сейчас|теперь|вместе|у ворот|укры|ноч|пришли|остал|в пути|в горах|добрал|дошл|верну|решил|отправ)/iu;
export function isCompactConversation(message){
  const q=String(message||'').toLowerCase().replaceAll('ё','е').trim();
  if(q.length>150||!q)return false;
  const clauses=q.split(/[!?.;,]+/u).map(x=>x.trim()).filter(Boolean);
  return !!clauses.length&&clauses.every(x=>/^(?:(?:ну|а|и|санко|привет|здрав будь)\s+)*(?:привет(?:ик)?|здрав будь|здравы будьте|здравствуй(?:те)?|доброе утро|добрый день|добрый вечер|спасибо|как (?:у тебя |там )?дела|как ты|как сам|как настроение|как жизнь|как поживаешь|как живешь|что (?:у тебя )?нового|чего новенького|что слышно|чем занят|что делаешь|пока|до свидания)$/u.test(x));
}
function sourceFingerprint(posts){return JSON.stringify(posts.map(p=>[p.postId,p.textSha256||'',p.publishedDay]));}
export function buildCompactSankoSituation(posts=[]){
  const ordered=[...posts].sort((a,b)=>String(b.publishedDay||'').localeCompare(String(a.publishedDay||'')));
  const usable=ordered.map(p=>({p,text:clean(p.fullSourceText)})).filter(x=>sanko.test(x.text));
  if(!usable.length)return null;
  const date=usable[0].p.publishedDay;
  const candidates=[];
  for(const {p,text} of usable.filter(x=>x.p.publishedDay===date)){
    const sentences=text.split(/(?<=[.!?…])\s+|\n+/u).map(x=>x.trim()).filter(Boolean);
    for(let i=0;i<sentences.length;i++){
      if(!sanko.test(sentences[i]))continue;
      // Neighbouring sentences give the reader a location or consequence;
      // they are not automatically personal eyewitness claims.
      const window=sentences.slice(Math.max(0,i-1),i+2).join(' ');
      const phrase=window.length<=SITUATION_MAX?window:sentences[i];
      if(phrase.length>SITUATION_MAX)continue;
      candidates.push({text:phrase,postId:p.postId,i,score:(location.test(phrase)?10:0)+i/Math.max(1,sentences.length)});
    }
  }
  candidates.sort((a,b)=>b.score-a.score);const chosen=[];let n=0;
  for(const x of candidates){if(chosen.some(y=>y.text.includes(x.text)||x.text.includes(y.text))||n+x.text.length+(chosen.length?1:0)>SITUATION_MAX)continue;chosen.push(x);n+=x.text.length+(chosen.length>1?1:0);}
  if(!chosen.length)return null;
  return {date,text:chosen.map(x=>x.text).join('\n'),postIds:[...new Set(chosen.map(x=>x.postId))],scope:'source_mentions_sanko_not_automatically_eyewitness'};
}
export async function compactSankoSituation(env,posts){
  const fingerprint=sourceFingerprint(posts||[]);
  try{const raw=await env?.CURRENT_CONTEXT?.get?.(SITUATION_KEY);const cached=raw&&JSON.parse(raw);
    if(cached?.fingerprint===fingerprint&&(cached.state===null||(typeof cached.state?.text==='string'&&cached.state.text.length<=SITUATION_MAX)))return cached.state;
  }catch{}
  const state=buildCompactSankoSituation(posts);
  try{await env?.CURRENT_CONTEXT?.put?.(SITUATION_KEY,JSON.stringify({fingerprint,state}));}catch{}
  return state;
}
