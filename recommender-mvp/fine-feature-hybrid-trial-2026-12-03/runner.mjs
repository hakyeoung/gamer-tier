import {readFileSync,writeFileSync,appendFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {here,read,json,save,hash,locks} from './common.mjs';
import {loadNew} from '../feature-data-enrichment-2026-12-03/loader.mjs';
import {pilotFor,candidateAppids,compactGame} from '../feature-discovery-trial-2026-12-03/shared.mjs';
import {makeView,taskFor,provide} from '../feature-discovery-trial-2026-12-03/runner.mjs';
import {makeContext} from '../feature-discovery-trial-2026-12-03/selector.mjs';
import {routeMetrics} from '../feature-discovery-trial-2026-12-03/evaluate.mjs';
import {slotKey} from '../experience-questions.mjs';
import {choose,labelsFor} from './selector.mjs';
const gapIds=g=>g.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id);
function answersFor(task,profile){
 if(task.kind==='activity_group'){assert(task.question.options.some(o=>!o.disabled&&o.value===profile.activity_answer));return [{slot:'activity',value:profile.activity_answer}];}
 if(task.kind==='core_experience')return [{slot:'core:'+task.question.appid+':'+task.question.evidence_ref,value:profile.core[task.question.appid]}];
 return task.question.targets.map(t=>({slot:slotKey(t),value:profile.slots[slotKey(t)]}));
}
export async function walk(release,config,profile,arm,publicContext,{audit=true}={}){
 const pilot=await pilotFor(release,config),context=makeContext(publicContext.input,publicContext.groups,publicContext.bindings),p=pilot;
 assert.deepEqual(candidateAppids(p),config.N);const initial=p.planner.report().games.filter(g=>config.N.includes(g.appid)).map(compactGame),trace=[],seen=new Set();let permutations=0,prefixChecks=0;
 for(let i=0;i<12;i++){
  const plan=p.planner.plan(),before=p.planner.report(),base=makeView(p,config,plan,before),labels=labelsFor(plan.candidates[0]?.priority.length??9,p.activity?.snapshot()??{}),view={...base,labels,stopped:Boolean(plan.stop_reason)},choice=choose(view,arm,context);
  assert.equal(choice.original[0]??null,plan.candidates[0]?.key??null,'Original sort differs from planner');
  if(arm==='F0')assert.equal(choice.task_key,plan.next_question?.key??null,'F0 wrapper disagrees with planner');
  if(audit){
   const reverse={...view,N:[...view.N].reverse(),refs:[...view.refs].reverse(),games:[...view.games].reverse(),tasks:[...view.tasks].reverse()};assert.deepEqual(choose(reverse,arm,context),choice);permutations++;
   const poisoned={...view};for(const key of ['hidden_oracle','profile','future_answers'])Object.defineProperty(poisoned,key,{get(){throw new Error('Future information accessed: '+key);}});assert.deepEqual(choose(poisoned,arm,context),choice);prefixChecks++;
   for(let j=0;j<choice.original.length;j++)if(!choice.slots.includes(j))assert.equal(choice.ordered[j],choice.original[j],'Noncore slot changed');
   if(view.activity_key||plan.next_question?.kind!=='core_experience')assert.equal(choice.task_key,plan.next_question?.key??null,'R changed noncore winner');
   const equalContext={staticFor:()=>({keys:[],pairs:[]})};assert.deepEqual(choose(view,arm,equalContext).ordered,choice.original,'Equal R changed Fine order');
   const protectedLength=labels.indexOf('F')+1,byKey=new Map(choice.cores.map(c=>[c.key,c]));for(let j=0;j<choice.slots.length;j++)assert.deepEqual(byKey.get(choice.original[choice.slots[j]]).priority.slice(0,protectedLength),byKey.get(choice.ordered[choice.slots[j]]).priority.slice(0,protectedLength),'Protected P/G/T/F slot changed');
  }
  if(!choice.task_key)break;
  const task=taskFor(plan,choice.task_key);assert(task,'Question outside original valid candidates');
  // Only after selection, retrieve the response to the chosen original task.
  const answers=answersFor(task,profile);for(const a of answers){assert(a.value!==undefined);assert(!seen.has(a.slot),'Duplicate response slot');seen.add(a.slot);}
  const bindings=task.kind==='activity_group'?[]:task.kind==='core_experience'?[task.question.appid]:[...new Set(task.question.bindings.filter(b=>b.usable).map(b=>b.appid))].filter(id=>config.N.includes(id));
  const privateId=task.kind==='core_experience'?task.question.appid:task.question.id?.startsWith('E_X')?bindings[0]:null;
  const specific_after_decision=Boolean(privateId&&before.games.find(g=>g.appid===privateId).status!=='insufficient');
  provide(p,task,answers);const after=p.planner.report(),resolved=[],new_decisions=[],changes=[];
  for(const g of after.games.filter(g=>config.N.includes(g.appid))){const old=before.games.find(h=>h.appid===g.appid),next=new Set(gapIds(g));for(const gap of gapIds(old))if(!next.has(gap))resolved.push({appid:g.appid,gap});if(old.status!==g.status){changes.push({appid:g.appid,from:old.status,to:g.status});if(old.status==='insufficient'&&g.status!=='insufficient')new_decisions.push({appid:g.appid,status:g.status});}}
  const oldCore=choice.cores.find(c=>c.key===choice.original_task),newCore=choice.cores.find(c=>c.key===choice.task_key);let first_difference=null;
  if(oldCore&&newCore&&oldCore.key!==newCore.key){const at=oldCore.priority.findIndex((v,j)=>v!==newCore.priority[j]);first_difference=at<0?'stable_key':labels[at];}
  trace.push({step:i+1,key:task.key,kind:task.kind,question_id:task.question.id??null,core_appid:task.kind==='core_experience'?task.question.appid:null,
   selected:null,ranking:[],answers,binding_appids:bindings,priority:task.priority??null,selected_task_blockers:task.reason.blocking_targets??[],resolved,new_decisions,changes,specific_after_decision,
   hybrid:{...choice,first_original_deciding_label:first_difference},observed_view:hash(view)});
 }
 assert.equal(p.planner.exposureCount(),trace.length);const final=p.planner.report().games.filter(g=>config.N.includes(g.appid)).map(compactGame),static_counts={},static_pair_counts={};
 for(const id of config.N){const m=context.staticFor(config.refs,id);static_counts[id]=m.keys.length;static_pair_counts[id]=Object.fromEntries(m.pairs.map(pair=>[pair.reference,pair.keys.length]));}
 return {id:profile.id+'/'+arm,profile_id:profile.id,config_id:config.id,pattern:profile.pattern,knowledge:profile.knowledge,arm,N:config.N,holdout_overlap:'not_checked',initial,trace,final,static_counts,static_pair_counts,duplicate_slots:0,
  stop_reason:trace.length===12?'question_limit':p.planner.plan().stop_reason?.code??'no_selected_task',audits:{permutationChecks:permutations,observedPrefixChecks:prefixChecks},
  canonical_trace_hash:hash(trace.map(t=>({key:t.key,selected:t.selected,answers:t.answers,changes:t.changes,ranking:t.ranking}))),final_hash:hash(final)};
}
export async function runAll(replay=false){
 locks();const release=await loadNew(),context=read('public-context.json'),configs=json('recommender-mvp/feature-discovery-trial-2026-12-03/public-inputs.json').configs,profiles=json('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json').profiles,
 oracles=json('recommender-mvp/feature-data-enrichment-2026-12-03/s0-oracles.json').oracles,expected=json('recommender-mvp/feature-data-enrichment-2026-12-03/s0-manifest.json'),arms=read('protocol.json').arms;
 if(!replay){assert(!existsSync(new URL('results.jsonl',here)),'Results exist; use --replay');writeFileSync(new URL('results.jsonl',here),'');}
 const fingerprints=[],metrics=[];let f0Matches=0;
 for(const profile of profiles){const config=configs.find(c=>c.id===profile.config_id),oracle=oracles.find(o=>o.profile_id===profile.id);
  for(const arm of arms){const r=await walk(release,config,profile,arm,context);if(arm==='F0'){const old=expected.routes.find(x=>x.id===profile.id+'/S0');assert.equal(r.canonical_trace_hash,old.trace,'F0 does not reproduce enriched S0 trace');assert.equal(r.final_hash,old.final,'F0 raw final differs');f0Matches++;}
   fingerprints.push({id:r.id,trace:r.canonical_trace_hash,final:r.final_hash});metrics.push(routeMetrics(r,oracle,config,context));if(!replay)appendFileSync(new URL('results.jsonl',here),JSON.stringify(r)+'\n');
  }console.log((replay?'replay ':'run ')+fingerprints.length+'/256 '+profile.id);
 }
 locks();assert.equal(fingerprints.length,256);assert.equal(f0Matches,64);
 if(replay){const expected=read('run-manifest.json');assert.deepEqual(fingerprints,expected.routes);assert.equal(hash(metrics),expected.metrics_hash);save('replay.json',{passed:true,routes:256,F0_original_matches:64,trace_final_metrics_exact:true,holdout_overlap:'not_checked'});}
 else{save('metrics.json',{holdout_overlap:'not_checked',metrics});save('run-manifest.json',{routes:fingerprints,metrics_hash:hash(metrics),results_sha256:hash(readFileSync(new URL('results.jsonl',here))),new_routes:256,new_hybrid_routes:192,F0_original_matches:f0Matches,holdout_overlap:'not_checked'});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await runAll(process.argv.includes('--replay'));
