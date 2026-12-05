import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,appendFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {here,root,read,json,save,hash,locks,release,pilot,candidateAppids,answers,provide,compactGame,gapIds} from './common.mjs';
import {optimistic} from './optimistic.mjs';
import {choose} from './selector.mjs';
import {makeContext} from '../feature-discovery-trial-2026-12-03/selector.mjs';
import {routeMetrics} from '../feature-discovery-trial-2026-12-03/evaluate.mjs';
export const configs=json(new URL('recommender-mvp/feature-discovery-trial-2026-12-03/public-inputs.json',root)).configs;
export const publicContext=json(new URL('recommender-mvp/fine-feature-hybrid-trial-2026-12-03/public-context.json',root));
const context=makeContext(publicContext.input,publicContext.groups,publicContext.bindings);
export function makeView(p,plan,report,arm){return {
 games:report.games.filter(g=>candidateAppids(p).includes(g.appid)).map(g=>({appid:g.appid,status:g.status,concerns:g.concerns})),
 tasks:plan.candidates.map(t=>({key:t.key,kind:t.kind,question_id:t.question.id??null,appid:t.question.appid??null,priority:t.priority,required_appids:t.kind==='core_experience'?[t.question.appid]:[...new Set((t.reason.blocking_targets??[]).map(b=>b.appid))]})),
 paths:plan.uncertainty_policy?.paths??[],remaining:p.planner.maxQuestions-p.planner.exposureCount(),potential:arm==='B'?optimistic(p,report):{games:[]},
 activity_key:plan.next_question?.kind==='activity_group'?plan.next_question.key:null,stopped:Boolean(plan.stop_reason)
};}
const state=(p,report,N)=>report.games.filter(g=>N.includes(g.appid)).map(g=>({appid:g.appid,status:g.status,positive:g.positive.map(e=>({kind:e.kind,slot:e.facet_id??e.semantic_id??e.question_id??'core',response:e.response})),concerns:g.concerns.map(e=>({kind:e.kind,slot:e.facet_id??e.semantic_id??e.question_id??'core',response:e.response})),blocking:gapIds(g),core_response:p.session.coreExperienceAnswers?.get(g.appid)?.response??null}));
export async function walk(config,profile,arm,budget,{audit=true,memoize=true,complete=false}={}){
 const p=await pilot(config,budget,{memoize});assert.deepEqual(candidateAppids(p),config.N);const N=config.N,initial=p.planner.report().games.filter(g=>N.includes(g.appid)).map(compactGame),trace=[],seen=new Set(),checkpoints=[];
 let permutation_checks=0,prefix_checks=0,shared_winner_checks=0;
 while(p.planner.exposureCount()<budget){
  const plan=p.planner.plan(),before=p.planner.report(),view=makeView(p,plan,before,arm),choice=choose(view,arm);
  if(arm==='A')assert.equal(choice.key,plan.next_question?.key??null,'A differs from original Fine');
  if(audit){
   const permuted={...view,games:[...view.games].reverse(),tasks:[...view.tasks].reverse(),paths:[...view.paths].reverse(),potential:{...view.potential,games:[...view.potential.games].reverse()}};assert.deepEqual(choose(permuted,arm),choice);permutation_checks++;
   const poisoned={...view};for(const name of ['hidden_oracle','profile','future_answers','full_S'])Object.defineProperty(poisoned,name,{get(){throw Error('Hidden data read '+name);}});assert.deepEqual(choose(poisoned,arm),choice);prefix_checks++;
   assert.deepEqual([...choice.ordered.map(t=>t.key)].sort(),[...plan.candidates.map(t=>t.key)].sort(),'Task set changed');
   if(plan.next_question?.kind==='experience'&&!plan.next_question.question.id.startsWith('E_X')){assert.equal(choice.key,plan.next_question.key,'Original shared winner changed');shared_winner_checks++;}
   for(const t of choice.ordered.filter(t=>t.demoted)){assert(t.private_id!==null);assert.equal(t.priority[0],1);assert(choice.negative_appids.includes(t.private_id));assert(choice.viable_supported_paths.length);}
  }
  if(!choice.key)break;const task=plan.next_question?.key===choice.key?plan.next_question:plan.candidates.find(t=>t.key===choice.key);assert(task);
  // The complete response table is used only here, after current-only selection.
  const values=answers(task,profile);for(const a of values){assert(a.value!==undefined);assert(!seen.has(a.slot),'Repeated slot '+a.slot);seen.add(a.slot);}
  const bindings=task.kind==='activity_group'?[]:task.kind==='core_experience'?[task.question.appid]:[...new Set(task.question.bindings.filter(b=>b.usable).map(b=>b.appid))].filter(id=>N.includes(id));
  const privateId=task.kind==='core_experience'?task.question.appid:task.question.id?.startsWith('E_X')?bindings[0]:null,specific_after_decision=Boolean(privateId&&before.games.find(g=>g.appid===privateId).status!=='insufficient');
  provide(p,task,values);const after=p.planner.report(),resolved=[],new_decisions=[],changes=[];
  for(const g of after.games.filter(g=>N.includes(g.appid))){const old=before.games.find(h=>h.appid===g.appid),newGaps=new Set(gapIds(g));for(const gap of gapIds(old))if(!newGaps.has(gap))resolved.push({appid:g.appid,gap});if(old.status!==g.status){changes.push({appid:g.appid,from:old.status,to:g.status});if(old.status==='insufficient'&&g.status!=='insufficient')new_decisions.push({appid:g.appid,status:g.status});}}
  trace.push({step:trace.length+1,key:task.key,kind:task.kind,question_id:task.question.id??null,core_appid:task.kind==='core_experience'?task.question.appid:null,answers:values,binding_appids:bindings,priority:task.priority??null,resolved,new_decisions,changes,specific_after_decision,
   fine_next:plan.next_question?.key??null,selection:{...choice,observed_hash:view.potential.observed_hash??null},after:state(p,after,N)});
  if([12,16,20].includes(trace.length))checkpoints.push({step:trace.length,states:state(p,after,N)});
 }
 const final=p.planner.report().games.filter(g=>N.includes(g.appid)).map(compactGame),static_counts={},static_pair_counts={};for(const id of N){const m=context.staticFor(config.refs,id);static_counts[id]=m.keys.length;static_pair_counts[id]=Object.fromEntries(m.pairs.map(pair=>[pair.reference,pair.keys.length]));}
 const route={id:profile.id+'/'+arm+budget,profile_id:profile.id,config_id:config.id,pattern:profile.pattern,knowledge:profile.knowledge,arm:arm+budget,policy:arm,budget,N,initial,trace,checkpoints,final,static_counts,static_pair_counts,duplicate_slots:0,
  stop_reason:p.planner.plan().stop_reason?.code??'no_selected_task',valid_questions_exhausted:trace.length<budget,
  canonical_trace_hash:hash(trace.map(t=>({key:t.key,answers:t.answers,changes:t.changes}))),final_hash:hash(final),audits:{permutation_checks,prefix_checks,shared_winner_checks},holdout_overlap:'not_checked'};
 if(complete)return {p,route};return route;
}
export async function runAll(replay=false){
 locks();const profiles=json(new URL('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json',root)).profiles,oracles=json(new URL('recommender-mvp/feature-data-enrichment-2026-12-03/s0-oracles.json',root)).oracles;
 const expected=read('baseline-manifest.json'),fingerprints=[],metrics=[];let baseline_matches=0,total=0;
 if(!replay){assert(!existsSync(new URL('results.jsonl',here)));writeFileSync(new URL('results.jsonl',here),'');}
 for(const profile of profiles){const config=configs.find(c=>c.id===profile.config_id),oracle=oracles.find(o=>o.profile_id===profile.id);
  for(const arm of ['A','B'])for(const budget of [12,16,20]){
   const r=await walk(config,profile,arm,budget),m=routeMetrics(r,oracle,config,publicContext);metrics.push(m);fingerprints.push({id:r.id,trace:r.canonical_trace_hash,final:r.final_hash});total+=r.trace.length;
   if(arm==='A'&&budget===12){const before=expected.routes.find(x=>x.id===profile.id+'/F0');assert.equal(r.canonical_trace_hash,before.trace);assert.equal(r.final_hash,before.final);baseline_matches++;}
   if(!replay)appendFileSync(new URL('results.jsonl',here),JSON.stringify(r)+'\n');
  }console.log((replay?'replay ':'run ')+fingerprints.length+'/384 '+profile.id);
 }
 locks();assert.equal(baseline_matches,64);assert.equal(fingerprints.length,384);
 if(replay){const old=read('run-manifest.json');assert.deepEqual(fingerprints,old.routes);assert.equal(hash(metrics),old.metrics_hash);save('replay-verification.json',{passed:true,independent_validation_runs:384,question_exposures:total,all_trace_final_metrics_exact:true,holdout_overlap:'not_checked'});}
 else {save('metrics.json',{metrics,holdout_overlap:'not_checked'});save('run-manifest.json',{routes:fingerprints,metrics_hash:hash(metrics),results_sha256:hash(readFileSync(new URL('results.jsonl',here))),independent_comparison_runs:384,checkpoint_reused_conditions:0,question_exposures:total,baseline_A12_matches:64,holdout_overlap:'not_checked'});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await runAll(process.argv.includes('--replay'));
