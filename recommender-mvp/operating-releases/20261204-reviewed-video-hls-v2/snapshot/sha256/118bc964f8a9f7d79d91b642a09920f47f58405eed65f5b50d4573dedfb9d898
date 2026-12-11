import {mkdirSync,readFileSync,existsSync,readdirSync,lstatSync,unlinkSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {atomicJSON} from '../user-test/storage.mjs';
import {WebError,fields,requireInput} from './service.mjs';
export const STUDY_VERSION='presentation-user-test/1';
export const CONSENT_NOTICE='선택 동의: 익명 세션 번호, 선택한 참고 게임·신규 후보, 질문 순서·응답, 최종 추천 근거, 선택적 평가·오류 코드·소요 시간을 발표 및 문제 분석에 사용하며 30일 보관합니다. Steam 주소·인증 정보·전체 라이브러리·IP는 평가 기록에 저장하지 않습니다. 동의하지 않아도 추천을 이용할 수 있습니다. 추천 복구에 필요한 기본 세션은 별도로 저장됩니다. 의견에는 개인정보를 적지 말아 주세요.';
const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const recordVersion='anonymous-user-study/1';
const codes={interest:['yes','maybe','no','known','unknown'],familiarity:['new','known_unplayed','played','unknown'],reason_fit:['yes','partly','no','unknown']};
const cleanText=x=>{requireInput(x===undefined||typeof x==='string'&&x.length<=2000);return x||null;};
const choice=(x,allowed)=>{requireInput(x===undefined||allowed.includes(x));return x??null;};
function evaluateGames(rows,allowed){
 requireInput(Array.isArray(rows)&&rows.length<=30);const seen=new Set();
 return rows.map(g=>{fields(g,['appid','interest','familiarity','reason_fit','comment']);requireInput(allowed.includes(g.appid)&&!seen.has(g.appid),'이번 평가 화면에서 제공된 신규 후보만 평가할 수 있습니다.');seen.add(g.appid);
  return {appid:g.appid,...Object.fromEntries(Object.entries(codes).map(([key,allowed])=>[key,choice(g[key],allowed)])),comment:cleanText(g.comment)};});
}
function evaluateProcess(service,questionIds){
 fields(service,['questions_clear','preferences_expressible','too_many_questions','reasons_convincing','hard_question_ids','difficulties','improvements']);
 const hard=service.hard_question_ids??[];requireInput(Array.isArray(hard)&&hard.length<=30&&new Set(hard).size===hard.length&&hard.every(id=>questionIds.includes(id)));
 return {...Object.fromEntries(['questions_clear','preferences_expressible','too_many_questions','reasons_convincing'].map(k=>[k,choice(service[k],['yes','no','unknown'])])),hard_question_ids:hard,difficulties:cleanText(service.difficulties),improvements:cleanText(service.improvements)};
}
export class UserStudy {
 constructor({sessions,root,environment,now=()=>Date.now()}){
  this.sessions=sessions;this.root=resolve(root);this.environment=environment;this.now=now;
  requireInput(sessions.synthetic===(environment==='synthetic'),'합성 평가와 실제 평가 저장 환경을 구분해 주세요.');
  requireInput(['synthetic','development','production'].includes(environment));mkdirSync(this.root,{recursive:true,mode:0o700});
  requireInput(realpathSync(this.root)===this.root,'평가 저장 경로를 확인해 주세요.');
  const marker=join(this.root,'environment.json');if(existsSync(marker)){requireInput(JSON.parse(readFileSync(marker,'utf8')).environment===environment,'평가 저장 환경이 일치하지 않습니다.');}
  else atomicJSON(this.root,'environment.json',{schema_version:STUDY_VERSION,environment});
 }
 file(id){requireInput(uuid.test(id));return join(this.root,id+'.json');}
 load(id){const file=this.file(id);if(!existsSync(file))return null;requireInput(!lstatSync(file).isSymbolicLink());const r=JSON.parse(readFileSync(file,'utf8'));requireInput(r.schema_version===recordVersion&&r.environment===this.environment&&r.session_id===id);return r;}
 save(r){atomicJSON(this.root,r.session_id+'.json',r);}
 summary(state){const r=this.load(state.id);return {enabled:true,consented:Boolean(r),version:STUDY_VERSION,notice:CONSENT_NOTICE,initial_saved:Boolean(r?.initial),omitted_opened:Boolean(r?.omitted_opened_at),after_saved:Boolean(r?.after),completed:Boolean(r?.test_completed),receipt:r?.receipt??null};}
 consent(state,view){
  let r=this.load(state.id);if(!r){r={schema_version:recordVersion,environment:this.environment,synthetic:this.environment==='synthetic',session_id:state.id,created_at:state.created_at,consent:{accepted:true,version:STUDY_VERSION,at:new Date(this.now()).toISOString()},errors:[],initial:null,after:null,omitted_opened_at:null,auxiliary_exposed:[],test_completed:false};this.save(r);}
  this.capture(state,view);return this.summary(state);
 }
 capture(state,view){
  const r=this.load(state.id);if(!r)return;
  r.release=state.catalog_release;r.policy=state.question_policy?{id:state.question_policy,arm:'B',initial_question_limit:12,question_limit:state.question_budget.current,maximum_question_limit:20}:{id:'fine',arm:'F0',question_limit:12};r.entry_mode=state.steam_import?'steam':'manual';r.references=[...(state.activity_setup?.anchors??[])].map(a=>typeof a==='number'?a:a.appid);
  if(state.question_policy){
    const shown=new Map(state.events.filter(e=>e.type==='present').map(e=>[e.id,e])),answered=new Set(state.events.filter(e=>['answer','edit','group_response'].includes(e.type)&&e.value!==null).map(e=>shown.get(e.id)?.task.key).filter(Boolean));
    const extensions=(state.budget_audit??state.events).filter(e=>e.type==='budget_extended'),checkpoints=state.events.filter(e=>e.type==='budget_checkpoint');
    r.question_budget={initial:12,final:state.question_budget.current,maximum:20,answered_questions:answered.size,exposures:view.questions_presented,
      completed_12:(state.budget_audit??checkpoints).some(e=>e.limit===12||e.from===12)||Boolean((state.question_end?.completed_questions??state.question_end?.count)>=12),extended_12:extensions.some(e=>e.from===12),completed_16:(state.budget_audit??checkpoints).some(e=>e.limit===16||e.from===16)||Boolean((state.question_end?.completed_questions??state.question_end?.count)>=16),extended_16:extensions.some(e=>e.from===16),completed_20:Boolean((state.question_end?.completed_questions??state.question_end?.count)>=20),
      mid_question_stop:state.question_end?.trigger==='requested'&&(state.question_end.completed_questions??state.question_end.count)<state.question_budget.current,stopped_at_checkpoint:state.question_end?.trigger==='requested'&&(state.question_end.completed_questions??state.question_end.count)===state.question_budget.current&&state.question_budget.current<20,questions_exhausted:state.question_end?.trigger==='questions_exhausted',finalized:view.phase!=='questions',stage:view.budget_choice?'budget_choice':view.phase,
      extension_events:extensions.map(({from,to,at})=>({from,to,at}))};
    r.server_processing_ms=structuredClone(state.processing??{});
    const start=Date.parse(state.attempt_created_at??state.created_at),ends=[...checkpoints.map(e=>({limit:e.limit,at:e.at})),...(state.question_end?[{limit:state.question_end.count,at:state.question_end.at}]:[])];
    r.stage_elapsed_ms=ends.map((e,index)=>({through:e.limit,elapsed_ms:Math.max(0,Date.parse(e.at)-(index?Date.parse(ends[index-1].at):start))}));
  }
  r.new_candidates=[...(state.candidate_context?.candidate_appids??[])];
  r.questions=state.events.filter(e=>e.type==='present').map(e=>({exposure_id:e.id,key:e.task.key,kind:e.task.kind,game:e.task.question.appid??null,prompt:e.task.question.prompt??e.task.question.text??e.task.question.title,at:e.at??e.presented_at??null,
   ...(state.question_policy?{display_prompt:e.presentation?.reference_example?.prompt??e.presentation?.prompt??e.task.question.prompt??e.task.question.text,response_elapsed_ms:(()=>{const a=state.events.find(a=>['answer','group_response'].includes(a.type)&&a.id===e.id);return a&&e.at?Math.max(0,Date.parse(a.received_at??a.at)-Date.parse(e.at)):null;})()}:{}),
   responses:state.events.filter(a=>['answer','edit','group_response'].includes(a.type)&&a.id===e.id).map(a=>({type:a.type,value:a.value,at:a.at??a.answered_at??null}))}));
  r.question_count=view.questions_presented;r.recommendation_completed=view.phase!=='questions';r.last_updated=new Date(this.now()).toISOString();
  if(view.phase!=='questions'&&!r.original_result){r.original_result={result_id:view.result_id,at:state.results_delivered_at,exposed_appids:[...state.exposed_appids],games:Object.fromEntries(Object.entries(view.results).map(([key,gs])=>[key,gs.map(g=>({appid:g.appid,name:g.name,status:g.status,positive:g.positive,concerns:g.concerns,missing:g.missing}))]))};r.duration_ms=Math.max(0,Date.parse(state.results_delivered_at)-Date.parse(state.created_at));}
  this.save(r);
 }
 async handle(action,credential,body){
  const view=await this.sessions.get(credential),state=this.sessions.read(credential);
  return this.sessions.serialized('study:'+state.id,async()=>{
   if(action==='consent'){fields(body,['accepted']);requireInput(body.accepted===true,'동의한 경우에만 평가를 저장합니다.');this.consent(state,view);}
   let r=this.load(state.id);
   if(action==='session')return {study:this.summary(state),initial:r?.initial??null,after:r?.after??null};
   if(action==='consent')return {study:this.summary(state)};
   requireInput(Boolean(r),'익명 평가 저장에 선택 동의한 뒤 진행해 주세요.');
   if(view.phase==='questions')throw new WebError(409,'추천을 종료하고 최초 결과를 확인한 뒤 평가할 수 있습니다.');
   if(body?.result_id!==view.result_id)throw new WebError(409,'현재 확정된 추천 결과만 평가할 수 있습니다.');
   this.capture(state,view);r=this.load(state.id);const exposed=state.exposed_appids;
   if(action==='exposed'){
    fields(body,['result_id','appids']);const aux=[...(view.results.needs_review??[]),...(view.results.excluded??[])].map(g=>g.appid);requireInput(Array.isArray(body.appids)&&body.appids.every(id=>aux.includes(id)));r.auxiliary_exposed=[...new Set([...r.auxiliary_exposed,...body.appids])];this.save(r);return {recorded:true};
   }
   if(action==='omitted'){
    fields(body,['result_id']);if(!r.initial)throw new WebError(409,'최초 결과 평가를 먼저 저장해 주세요. 비워서 제출해도 됩니다.');
    const all=Object.values(view.results).flat(),byId=new Map(all.map(g=>[g.appid,g]));
    if(!r.omitted_opened_at){r.omitted_ids=r.new_candidates.filter(id=>!exposed.includes(id)&&!r.auxiliary_exposed.includes(id)&&byId.has(id));r.omitted_opened_at=new Date(this.now()).toISOString();this.save(r);}
    return {study:this.summary(state),games:r.omitted_ids.map(id=>{const g=byId.get(id);return {appid:id,name:g.name,steam_url:g.steam_url,activities:g.activities,introduction:g.presentation?.introduction??null};})};
   }
   if(action==='finish'){fields(body,['result_id']);requireInput(Boolean(r.initial));r.test_completed=true;r.completed_at=new Date(this.now()).toISOString();this.save(r);return {study:this.summary(state)};}
   if(!['initial','after'].includes(action))throw new WebError(404,'없는 평가 경로입니다.');
   fields(body,['result_id','submission_id','games','service',...(action==='after'?['omitted']:[])]);requireInput(uuid.test(body.submission_id??''));
   if(action==='after'&&!r.omitted_opened_at)throw new WebError(409,'누락 후보 화면을 먼저 확인해 주세요.');
   const payload={games:evaluateGames(body.games,exposed),service:evaluateProcess(body.service??{},(view.history??[]).map(q=>q.id)),...(action==='after'?{omitted:evaluateGames(body.omitted??[],r.omitted_ids)}:{})};
   const fingerprint=digest(payload);
   if(r[action]){if(r[action].submission_id===body.submission_id&&r[action].fingerprint===fingerprint)return {study:this.summary(state)};throw new WebError(409,'이미 저장한 평가입니다. 최초 평가와 확인 후 평가는 별도로 보존됩니다.');}
   r[action]={...payload,submission_id:body.submission_id,fingerprint,at:new Date(this.now()).toISOString()};
   r.receipt??={id:randomUUID(),saved_at:r[action].at};if(action==='after'){r.test_completed=true;r.completed_at=r[action].at;}
   this.save(r);return {study:this.summary(state)};
  });
 }
 error(credential,code,status){try{const s=this.sessions.read(credential),r=this.load(s.id);if(r){r.errors.push({code:String(code??'request_error').replace(/[^a-z0-9_-]/gi,'').slice(0,60),status,at:new Date(this.now()).toISOString()});r.errors=r.errors.slice(-50);this.save(r);}}catch{/* Never block recovery or expose owner data. */}}
 cleanup(){for(const e of readdirSync(this.root,{withFileTypes:true})){if(!e.isFile()||!uuid.test(e.name.replace(/\.json$/,'')))continue;const id=e.name.slice(0,-5),r=this.load(id);if(this.now()-Date.parse(r.created_at)>=30*86400000)unlinkSync(this.file(id));}}
}
