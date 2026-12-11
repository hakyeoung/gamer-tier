// Additional post-run invariants; no policy/fixture/feature mutation and no new comparison arms.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {read,save,here,hash,loadRelease,pilotFor,lockCheck} from './shared.mjs';
import {choose,makeContext} from './selector.mjs';
import {makeView,taskFor,provide} from './runner.mjs';
lockCheck();
const routes=readFileSync(new URL('results.jsonl',here),'utf8').trim().split('\n').map(JSON.parse),context=read('public-context.json'),configs=read('public-inputs.json').configs;
let supportedWithObservedLike=0,cautionWithObservedLike=0,objectiveComparisons=0;
for(const r of routes)for(const g of r.final){assert.deepEqual(g.objective_core,r.initial.find(x=>x.appid===g.appid).objective_core);objectiveComparisons++;
 if(['supported','caution'].includes(g.status)){const t=r.trace.find(t=>t.core_appid===g.appid);assert(t&&t.answers[0].value==='like','unobserved core inferred');if(g.status==='supported')supportedWithObservedLike++;else cautionWithObservedLike++;}
}
const release=await loadRelease(),normal=makeContext(context.input,context.groups,context.bindings);
const repeated=makeContext({...context.input,rows:[...context.input.rows,...context.input.rows],bridges:[...context.input.bridges,...context.input.bridges]},[...context.groups,...context.groups],[...context.bindings,...context.bindings]);
let duplicateChecks=0,commonPrefixChecks=0,futurePerturbationChecks=0;
for(const config of configs){const r=routes.find(r=>r.config_id===config.id&&r.pattern==='novel'&&r.knowledge==='K1'&&r.arm==='S3Q2'),p=await pilotFor(release,config);let state={focus:null};
 for(const t of r.trace){const plan=p.planner.plan(),view=makeView(p,config,plan,p.planner.report());
  assert.deepEqual(choose(view,state,'S3Q2',normal),choose(view,state,'S3Q2',repeated));duplicateChecks++;
  const a=choose(view,state,'S1Q1',normal),b=choose(view,state,'S1Q2',normal);assert.equal(a.selected,b.selected);commonPrefixChecks++;
  const choice=choose(view,state,'S3Q2',normal);assert.equal(hash(choice),t.selection_sha256);
  provide(p,taskFor(plan,t.key),t.answers);state=choice.state;
 }
 for(const cutoff of [0,3,6].filter(n=>n<r.trace.length)){
  const original=read('responses.json').profiles.find(v=>v.id===r.profile_id),mutated=structuredClone(original);
  for(const key of Object.keys(mutated.core))mutated.core[key]=mutated.core[key]==='like'?'avoid':'like';
  for(const key of Object.keys(mutated.slots)){const v=mutated.slots[key];mutated.slots[key]=['like','avoid','neutral','unknown'].includes(v)?v==='like'?'avoid':'like':v==='comfortable_and_interested'?'avoid_beat_input':'comfortable_and_interested';}
  // Preserve only answers already observed at this fork; flip every other rating.
  for(const t of r.trace.slice(0,cutoff))for(const a of t.answers){if(a.slot.startsWith('core:'))mutated.core[a.slot.split(':')[1]]=a.value;else if(a.slot==='activity')mutated.activity_answer=a.value;else mutated.slots[a.slot]=a.value;}
  assert.notEqual(hash(mutated),hash(original));
  const fork=await pilotFor(release,config);let forkState={focus:null};
  for(let i=0;i<=cutoff;i++){const plan=fork.planner.plan(),view=makeView(fork,config,plan,fork.planner.report()),choice=choose(view,forkState,'S3Q2',normal);
   assert.equal(choice.task_key,r.trace[i].key);assert.equal(hash(choice),r.trace[i].selection_sha256);
   if(i===cutoff){futurePerturbationChecks++;break;}
   const task=taskFor(plan,choice.task_key),answers=r.trace[i].answers.map(a=>({slot:a.slot,value:a.slot.startsWith('core:')?mutated.core[a.slot.split(':')[1]]:a.slot==='activity'?mutated.activity_answer:mutated.slots[a.slot]}));
   assert.deepEqual(answers,r.trace[i].answers);provide(fork,task,answers);forkState=choice.state;
  }
 }
}
const result={passed:true,holdout_overlap:'not_checked',all_terminal_supported_have_actual_direct_core_like:supportedWithObservedLike,
 all_terminal_caution_have_actual_direct_core_like:cautionWithObservedLike,unobserved_core_like_created:0,
 objective_core_records_compared:objectiveComparisons,objective_core_changed:0,
 repeated_native_rows_bridges_bindings_and_groups_invariant:duplicateChecks,Q1_Q2_same_prefix_candidate_checks:commonPrefixChecks,
 future_response_tables_perturbed_at_same_observed_prefix:futurePerturbationChecks,scope:'Additional invariant checks and prefix forks, not extra independent policy-comparison routes'};
lockCheck();save('audit-extra.json',result);console.log(JSON.stringify(result,null,2));
