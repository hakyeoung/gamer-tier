import assert from 'node:assert/strict';
import {root,read,json,save,locks,pilot,answers,provide,release,candidateAppids,compactGame} from './common.mjs';
import {walk,configs,makeView} from './runner.mjs';
import {choose} from './selector.mjs';
locks();
const profiles=json(new URL('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json',root)).profiles,profile=profiles.find(p=>p.id==='R0/uncertain/K0'),config=configs.find(c=>c.id==='R0'),branches=[];
for(const control of ['like','neutral','avoid','unknown'])for(const budget of [12,16,20])for(const arm of ['A','B']){
 const p=await pilot(config,budget),trace=[];let at_control=null;
 while(p.planner.exposureCount()<budget){const plan=p.planner.plan(),view=makeView(p,plan,p.planner.report(),arm),choice=choose(view,arm);if(!choice.key)break;const task=plan.next_question?.key===choice.key?plan.next_question:plan.candidates.find(t=>t.key===choice.key);assert(task);
  const values=answers(task,profile);if(task.question.id==='E_AUTO_MOVE'){for(const a of values)a.value=control;}
  provide(p,task,values);trace.push({step:trace.length+1,key:task.key,kind:task.kind,question_id:task.question.id??null,appid:task.question.appid??null,answers:values});
  if(task.question.id==='E_AUTO_MOVE'){assert.equal(trace.length,5);const after=p.planner.plan(),nextView=makeView(p,after,p.planner.report(),arm),rank=choose(nextView,arm),bro=rank.ordered.find(t=>t.private_id===1942280||t.key.startsWith('core:1942280:'));at_control={fine_next:after.next_question?.key??null,policy_next:rank.key,brotato_rank:rank.ordered.findIndex(t=>t.key.startsWith('core:1942280:'))+1,brotato_demoted:bro?.demoted??false,negative_appids:rank.negative_appids,viable_supported_paths:rank.viable_supported_paths,brotato_still_in_N:candidateAppids(p).includes(1942280),ordered:rank.ordered};if(control!=='avoid')assert(!at_control.brotato_demoted);}
 }
 branches.push({control,arm,budget,at_control,core_step:trace.find(t=>t.appid===1942280)?.step??null,final:compactGame(p.planner.report().games.find(g=>g.appid===1942280)),trace});
}
// With no alternative supported path, the known-avoid game remains askable.
const only={refs:[],owned:release.features.games.filter(g=>g.appid!==1942280).map(g=>g.appid)},p=await pilot(only,20),fallback=[];
while(p.planner.exposureCount()<20){const plan=p.planner.plan(),view=makeView(p,plan,p.planner.report(),'B'),choice=choose(view,'B');if(!choice.key)break;const t=plan.next_question?.key===choice.key?plan.next_question:plan.candidates.find(t=>t.key===choice.key);const fake={activity_answer:'no_focus',slots:Object.fromEntries(t.question.targets?.map(x=>[x.facet_id?x.question_id+'/'+x.facet_id:x.experience_id?'experience:'+x.experience_id:x.question_id,t.question.id==='E_AUTO_MOVE'?'avoid':'like'])??[]),core:{1942280:'like'}},a=answers(t,fake);provide(p,t,a);fallback.push({step:fallback.length+1,key:t.key,choice,answers:a});}
assert(fallback.some(t=>t.key.startsWith('core:1942280:')));assert.equal(p.planner.report().games.find(g=>g.appid===1942280).status,'caution');
const cacheChecks=[];for(const id of ['R0/uncertain/K0','R3/mixed/K1'])for(const arm of ['A','B']){const profile=profiles.find(p=>p.id===id),config=configs.find(c=>c.id===profile.config_id),cached=await walk(config,profile,arm,20),raw=await walk(config,profile,arm,20,{memoize:false});assert.equal(cached.canonical_trace_hash,raw.canonical_trace_hash);assert.equal(cached.final_hash,raw.final_hash);cacheChecks.push({id,arm,equal:true});}
save('diagnostics.json',{holdout_overlap:'not_checked',branches,branch_comparison_runs:24,fallback:{trace:fallback,final:compactGame(p.planner.report().games.find(g=>g.appid===1942280)),valid_questions_exhausted:p.planner.exposureCount()<20},cacheChecks,cache_validation_runs:8});locks();console.log(JSON.stringify({branches:24,fallback_core_exposed:true,cache_checks:cacheChecks.length,passed:true}));
