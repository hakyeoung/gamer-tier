import assert from 'node:assert/strict';
import {writeFileSync,appendFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {read,save,hash,here,loadRelease,pilotFor,candidateAppids,compactGame,lockCheck} from './shared.mjs';
import {choose,makeContext} from './selector.mjs';
import {slotKey} from '../experience-questions.mjs';
import {targetKey} from '../user-test/questionnaire.mjs';
import {fullOracle,routeMetrics} from './evaluate.mjs';
export function makeView(p,config,plan,report){
 const observed={};for(const [q,v]of p.session.answers)if(typeof v==='string')observed[q]=v;else for(const [f,r]of Object.entries(v))observed[q+'/'+f]=r;
 for(const [id,v]of p.session.experienceAnswers??[])observed['experience:'+id]=v;
 const core=Object.fromEntries([...(p.session.coreExperienceAnswers??[])].map(([id,v])=>[id,v.response]));
 const active=p.activity?.snapshot();
 return {N:candidateAppids(p),refs:config.refs,observed,core,interested:active?.group_key?[active.group_key]:[],at_limit:p.planner.exposureCount()>=12,
  activity_key:plan.next_question?.kind==='activity_group'?plan.next_question.key:null,fine_key:plan.next_question?.key??null,
  games:report.games.filter(g=>config.N.includes(g.appid)).map(g=>({appid:g.appid,status:g.status,missing:g.missing.filter(m=>m.blocking_worth_trying).map(m=>({id:m.id,remediation:m.remediation}))})),
  tasks:plan.candidates.map(t=>({kind:t.kind,key:t.key,appid:t.question.appid??null,priority:t.priority,blocking:t.reason.blocking_targets??[]}))};
}
export function taskFor(plan,key){return plan.next_question?.key===key?plan.next_question:plan.candidates.find(t=>t.key===key);}
export function provide(p,task,answers){
 p.planner.present(task);
 if(task.kind==='activity_group')p.planner.answerActivity(task,answers[0].value);
 else if(task.kind==='core_experience')p.planner.answerCore(task.question,answers[0].value);
 else p.planner.answerExperience(task.question,Object.fromEntries(task.question.targets.map(t=>[targetKey(task.question,t),answers.find(a=>a.slot===slotKey(t)).value])));
}
// Broker obtains hidden answer only after selection and original-task validation.
function broker(task,profile){
 if(task.kind==='activity_group'){assert(task.question.options.some(o=>!o.disabled&&o.value===profile.activity_answer));return [{slot:'activity',value:profile.activity_answer}];}
 if(task.kind==='core_experience')return [{slot:'core:'+task.question.appid+':'+task.question.evidence_ref,value:profile.core[task.question.appid]}];
 return task.question.targets.map(t=>{const slot=slotKey(t);assert(Object.hasOwn(profile.slots,slot));return {slot,value:profile.slots[slot]};});
}
const gaps=g=>g.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id);
export async function walk(release,config,profile,arm,publicContext,{audit=true}={}){
 const p=await pilotFor(release,config),context=makeContext(publicContext.input,publicContext.groups,publicContext.bindings);
 assert.deepEqual(candidateAppids(p),config.N);
 const initial=p.planner.report().games.filter(g=>config.N.includes(g.appid)).map(compactGame),trace=[],observedSlots=new Set();
 let state={focus:null},duplicate_slots=0,permutationChecks=0,noninterferenceChecks=0;
 for(let i=0;i<12;i++){
  const plan=p.planner.plan(),before=p.planner.report(),view=makeView(p,config,plan,before),choice=choose(view,state,arm,context);
  if(!choice.task_key)break;
  if(audit){
   const reversed={...view,N:[...view.N].reverse(),games:[...view.games].reverse(),tasks:[...view.tasks].reverse(),refs:[...view.refs].reverse()};
   assert.deepEqual(choose(reversed,state,arm,context),choice);permutationChecks++;
   const poisoned={...view};Object.defineProperty(poisoned,'hidden_oracle',{get(){throw new Error('oracle leak');}});
   Object.defineProperty(poisoned,'profile_id',{get(){throw new Error('profile leak');}});
   assert.deepEqual(choose(poisoned,state,arm,context),choice);noninterferenceChecks++;
   if(arm!=='S0'){const twin=arm==='S1Q1'?'S1Q2':'S1Q1';if(arm!=='S3Q2')assert.equal(choose(view,state,twin,context).selected,choice.selected);}
  }
  const task=taskFor(plan,choice.task_key);assert(task,'selected task absent from current Fine');
  const answers=broker(task,profile);for(const a of answers){assert(a.value!==undefined);if(observedSlots.has(a.slot))duplicate_slots++;observedSlots.add(a.slot);}
  const binding_appids=task.kind==='activity_group'?[]:task.kind==='core_experience'?[task.question.appid]:[...new Set(task.question.bindings.filter(b=>b.usable).map(b=>b.appid))].filter(id=>config.N.includes(id));
  const privateId=task.kind==='core_experience'?task.question.appid:task.question.id?.startsWith('E_X')?binding_appids[0]:null;
  const specific_after_decision=Boolean(privateId&&before.games.find(g=>g.appid===privateId).status!=='insufficient');
  provide(p,task,answers);const after=p.planner.report();
  const resolved=[],new_decisions=[],changes=[];
  for(const g of after.games.filter(g=>config.N.includes(g.appid))){const old=before.games.find(o=>o.appid===g.appid),newGaps=new Set(gaps(g));for(const gap of gaps(old))if(!newGaps.has(gap))resolved.push({appid:g.appid,gap});if(old.status!==g.status){changes.push({appid:g.appid,from:old.status,to:g.status});if(old.status==='insufficient'&&g.status!=='insufficient')new_decisions.push({appid:g.appid,status:g.status});}}
  const nextState=choice.state,nextView=makeView(p,config,p.planner.plan(),after),counter=choose(nextView,nextState,arm,context);
  trace.push({step:trace.length+1,key:task.key,kind:task.kind,question_id:task.question.id??null,core_appid:task.kind==='core_experience'?task.question.appid:null,
   selected:choice.selected,reason:choice.reason,previous_focus:state.focus,selected_evidence:choice.ranked.find(c=>c.appid===choice.selected)??null,
   ranking:choice.ranked,answers,binding_appids,priority:task.priority??null,selected_task_blockers:task.reason.blocking_targets??[],
   resolved,new_decisions,changes,specific_after_decision,
   post_answer_next_selected:counter.selected,post_answer_next_task:counter.task_key,post_answer_ranking:counter.ranked,
   selector_view_sha256:hash(view),selector_state:state,selection_sha256:hash(choice)});
  state=nextState;
 }
 assert.equal(p.planner.exposureCount(),trace.length);assert(trace.length<=12);assert.equal(duplicate_slots,0);
 const final=p.planner.report().games.filter(g=>config.N.includes(g.appid)).map(compactGame);
 const static_counts={},static_pair_counts={};for(const id of config.N){const m=context.staticFor(config.refs,id);static_counts[id]=m.keys.length;static_pair_counts[id]=Object.fromEntries(m.pairs.map(p=>[p.reference,p.keys.length]));}
 return {id:profile.id+'/'+arm,profile_id:profile.id,config_id:config.id,pattern:profile.pattern,knowledge:profile.knowledge,arm,N:config.N,holdout_overlap:'not_checked',
  initial,trace,final,static_counts,static_pair_counts,duplicate_slots,stop_reason:trace.length===12?'question_limit':p.planner.plan().stop_reason?.code??'no_selected_task',
  audits:{permutationChecks,noninterferenceChecks},canonical_trace_hash:hash(trace.map(t=>({key:t.key,selected:t.selected,answers:t.answers,changes:t.changes,ranking:t.ranking}))),
  final_hash:hash(final)};
}
export async function runAll({replay=false}={}){
 lockCheck();const release=await loadRelease(),context=read('public-context.json'),configs=read('public-inputs.json').configs,profiles=read('responses.json').profiles,arms=read('protocol.json').arms;
 const routes=[],metrics=[],oracles=[];
 if(!replay){assert(!existsSync(new URL('results.jsonl',here)),'Results already exist; use --replay');writeFileSync(new URL('results.jsonl',here),'');}
 for(const profile of profiles){const config=configs.find(c=>c.id===profile.config_id),oracle=fullOracle(release,profile,context,config);oracles.push(oracle);
  for(const arm of arms){const route=await walk(release,config,profile,arm,context);routes.push(route);metrics.push(routeMetrics(route,oracle,config,context));if(!replay)appendFileSync(new URL('results.jsonl',here),JSON.stringify(route)+'\n');}
  console.log((replay?'replay ':'run ')+routes.length+'/256 '+profile.id);
 }
 assert.equal(routes.length,256);lockCheck();
 if(replay){const expected=read('run-manifest.json');assert.deepEqual(routes.map(r=>({id:r.id,trace:r.canonical_trace_hash,final:r.final_hash})),expected.routes);assert.equal(hash(metrics),expected.metrics_hash);return {routes,metrics,oracles};}
 save('oracles.json',{evaluation_only:true,not_selector_input:true,oracles});save('metrics.json',{holdout_overlap:'not_checked',metrics});
 save('run-manifest.json',{routes:routes.map(r=>({id:r.id,trace:r.canonical_trace_hash,final:r.final_hash})),metrics_hash:hash(metrics),results_sha256:hash(readFileForResults()),freeze_sha256:hash(readFileForFreeze()),routes_completed:256,holdout_overlap:'not_checked'});
 return {routes,metrics,oracles};
}
import {readFileSync} from 'node:fs';
function readFileForResults(){return readFileSync(new URL('results.jsonl',here));}function readFileForFreeze(){return readFileSync(new URL('freeze.json',here));}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await runAll({replay:process.argv.includes('--replay')});
