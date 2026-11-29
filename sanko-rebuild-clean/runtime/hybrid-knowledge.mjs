/** Hybrid lexical + Qwen vector retrieval. Read-only; no new embeddings of documents. */
import {readCanonicalEvidence,searchTerms} from './knowledge-search.mjs';
export const QWEN_EMBEDDING='@cf/qwen/qwen3-embedding-0.6b';
const quick=/^(?:ну[ ,]+|а[ ,]+|расскажи[ ,]+)*(?:привет|здрав будь|здравствуй|как (?:у тебя )?дела|(?:что|шо) (?:у (?:вас|тебя) )?нового|(?:что|шо) (?:было|произошло) сегодня)[!?.… ]*$/iu;
function exactDay(q){
  const found=q.match(/(?:^|[^\d])(20\d\d-\d\d-\d\d)(?!\d)/u);
  if(!found)return '';
  const d=new Date(found[1]+'T00:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===found[1]?found[1]:'';
}
function nextDay(day){return new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);}
async function vectorSearch(env,question){
  if(!env.AI?.run||!env.KNOWLEDGE?.query)return {status:'binding_missing',hits:[]};
  const day=exactDay(question);
  const filter={character:{$in:['shared','sanko']}};
  if(day)filter.date={$gte:day,$lt:nextDay(day)};
  try{
    const embedded=await env.AI.run(QWEN_EMBEDDING,{text:[question.slice(0,1200)]});
    const v=embedded?.data?.[0];
    if(!Array.isArray(v)||v.length!==1024||!v.every(Number.isFinite))throw Error('invalid_embedding');
    const result=await env.KNOWLEDGE.query(v,{topK:10,returnMetadata:'all',returnValues:false,filter});
    const hits=[];
    for(const h of result?.matches||[]){
      const m=h?.metadata||{};
      // Defense in depth: never trust Vectorize filtering alone.
      if(!['shared','sanko'].includes(m.character)||typeof m.text!=='string'||
        !m.text.trim()||m.text.length>3000||typeof h.id!=='string'||
        !Number.isFinite(h.score)||h.score<0.25)continue;
      if(day&&!(typeof m.date==='string'&&m.date.startsWith(day)))continue;
      hits.push({id:h.id,source:String(m.source||'vectorize').slice(0,200),
        scope:String(m.layer||'').slice(0,100),priority:Number.isFinite(m.priority)?m.priority:99,
        publishedDay:String(m.date||'').slice(0,10),title:String(m.title||'').slice(0,150),
        text:m.text,character:m.character,score:h.score});
    }
    return {status:hits.length?'found':'no_match',hits};
  }catch{return {status:'unavailable',hits:[]};}
}
export async function readHybridEvidence(env,question,{maxHits=5,maxChars=8000}={}){
  if(!Number.isInteger(maxHits)||maxHits<1||maxHits>5||!Number.isInteger(maxChars)||maxChars<100||maxChars>8000)
    throw TypeError('invalid_hybrid_budget');
  if(quick.test(question)||!searchTerms(question).length)
    return {status:'not_needed',hits:[],vectorStatus:'not_needed',vectorHits:0};
  const lexical=await readCanonicalEvidence({db:env.GUARD_DB,question,maxHits,maxCharacters:maxChars});
  const vector=await vectorSearch(env,question);
  // Interleave channels, so the vector path can supply semantic hits even when
  // lexical lookup succeeds. Keep the same total evidence cap as the old path.
  const combined=[],seenIds=new Set(),seenText=new Set();let chars=0,vectorHits=0;
  const day=exactDay(question);
  const append=(row,channel)=>{
    if(!row||combined.length>=maxHits||seenIds.has(row.id)||seenText.has(row.text)||
      typeof row.text!=='string'||chars+row.text.length>maxChars)return;
    if(day&&!String(row.publishedDay||'').startsWith(day))return;
    seenIds.add(row.id);seenText.add(row.text);chars+=row.text.length;
    const {score,character,...safe}=row;
    combined.push({...safe,retrieval:channel,knowledgeScope:'historical_evidence_not_automatic_personal_memory'});
    if(channel==='vector')vectorHits++;
  };
  for(let i=0;i<Math.max(lexical.hits.length,vector.hits.length);i++){
    append(lexical.hits[i],'lexical');
    append(vector.hits[i],'vector');
  }
  return {status:combined.length?'found':lexical.status==='unavailable'&&vector.status==='unavailable'?'unavailable':'no_match',
    hits:combined,vectorStatus:vector.status,vectorHits,selectedCharacters:chars};
}
