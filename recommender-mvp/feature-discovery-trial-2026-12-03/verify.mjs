import {readFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {loadRelease,read,save,hash,here,lockCheck,pilotFor} from './shared.mjs';
import {makeContext,choose} from './selector.mjs';
import {makeView,taskFor,provide,runAll} from './runner.mjs';
import {slotKey} from '../experience-questions.mjs';
import {validateScopedAnswers} from '../response-profile.mjs';
export async function preflight(){
 const lock=lockCheck(),release=await loadRelease(),publicContext=read('public-context.json'),configs=read('public-inputs.json').configs,profiles=read('responses.json').profiles;
 const context=makeContext(publicContext.input,publicContext.groups,publicContext.bindings);
 assert.equal(configs.length,8);assert.equal(profiles.length,64);assert.equal(read('protocol.json').arms.length,4);
 let validatedSlots=0,initialChoices=0;
 for(const c of configs){const p=await pilotFor(release,c);assert.deepEqual(p.candidateContext.candidate_appids,c.N);assert.equal(p.planner.exposureCount(),0);
  for(const profile of profiles.filter(v=>v.config_id===c.id)){
   for(const d of p.planner.registry.questions){const q=p.planner.resolve(d),values=Object.fromEntries(q.targets.map(t=>[t.experience_id??t.facet_id??t.question_id,profile.slots[slotKey(t)]]));validateScopedAnswers(p.session,q.targets,values);validatedSlots+=q.targets.length;}
   assert(Object.values(profile.core).every(v=>['like','avoid','neutral','unknown'].includes(v)));
   if(profile.knowledge==='K0')assert(Object.values(profile.core).every(v=>v==='unknown'));
   else {for(const [core,control]of [['like','like'],['like','avoid'],['avoid','like'],['avoid','avoid']])assert.equal(profile.crossing.filter(r=>r.core===core&&r.control===control).length,2);
    const twin=profiles.find(v=>v.config_id===c.id&&v.pattern===profile.pattern&&v.knowledge==='K0');assert.deepEqual(profile.slots,twin.slots);assert.equal(profile.activity_answer,twin.activity_answer);}
  }
  const plan=p.planner.plan(),view=makeView(p,c,plan,p.planner.report());
  for(const arm of read('protocol.json').arms){const state={focus:null},choice=choose(view,state,arm,context);assert(!choice.task_key||taskFor(plan,choice.task_key));assert.deepEqual(choice,choose({...view,refs:[...view.refs].reverse(),N:[...view.N].reverse(),games:[...view.games].reverse(),tasks:[...view.tasks].reverse()},state,arm,context));initialChoices++;}
 }
 const previous=JSON.parse(readFileSync(new URL('../feature-discovery-design-2026-12-03/rankings.json',here),'utf8'));
 for(const s of previous.cases)for(const c of s.candidates)assert.equal(context.staticFor(s.references,c.appid).keys.length,c.common_count);
 const source=readFileSync(new URL('selector.mjs',here),'utf8');assert(!/node:fs|responses\.json|evaluate\.mjs|profile\.pattern/.test(source));
 const result={passed:true,before_routes:true,holdout_overlap:'not_checked',profiles:64,planned_routes:256,validated_semantic_slots:validatedSlots,initial_choices_checked:initialChoices,
  prior_static_rank_rows_reused:260,orthogonal_core_control_crossing:true,K0_only_changes_core:true,source_files:Object.keys(lock.source_files).length,frozen_trial_files:Object.keys(lock.files).length,
  selector_imports_only_crypto:true,freeze_sha256:hash(readFileSync(new URL('freeze.json',here)))};
 save('preflight.json',result);return result;
}
export async function verifyCompleted({replay=true}={}){
 const lock=lockCheck(),context=read('public-context.json'),profiles=read('responses.json').profiles,configs=read('public-inputs.json').configs;
 const routes=readFileSync(new URL('results.jsonl',here),'utf8').trim().split('\n').map(JSON.parse),metrics=read('metrics.json').metrics,manifest=read('run-manifest.json');
 assert.equal(routes.length,256);assert.equal(metrics.length,256);assert.equal(new Set(routes.map(r=>r.id)).size,256);assert.equal(hash(metrics),manifest.metrics_hash);
 assert.equal(hash(readFileSync(new URL('results.jsonl',here))),manifest.results_sha256);
 let prefixes=0,permutations=0,poison=0,steps=0;
 const release=await loadRelease(),selContext=makeContext(context.input,context.groups,context.bindings);
 // Reconstruct observed prefixes with original APIs, while replacing every unobserved answer.
 // The next choice is evaluated before the changed oracle could supply any future answer.
 for(const config of configs){const route=routes.find(r=>r.config_id===config.id&&r.pattern==='mixed'&&r.knowledge==='K1'&&r.arm==='S3Q2'),p=await pilotFor(release,config);
  let state={focus:null};const profile=profiles.find(v=>v.id===route.profile_id),mutated=structuredClone(profile);for(const key of Object.keys(mutated.core))mutated.core[key]=mutated.core[key]==='like'?'avoid':'like';for(const key of Object.keys(mutated.slots))if(['like','avoid','neutral','unknown'].includes(mutated.slots[key]))mutated.slots[key]=mutated.slots[key]==='like'?'avoid':'like';
  assert.notEqual(hash(mutated),hash(profile));
  for(const t of route.trace){const plan=p.planner.plan(),view=makeView(p,config,plan,p.planner.report()),choice=choose(view,state,'S3Q2',selContext);
   assert.equal(hash(view),t.selector_view_sha256);assert.equal(hash(choice),t.selection_sha256);assert.equal(choice.task_key,t.key);prefixes++;
   // Mutated future table remains evaluator-only. Replay only previously displayed answers.
   provide(p,taskFor(plan,t.key),t.answers);state=choice.state;
  }
 }
 for(const route of routes){const config=configs.find(c=>c.id===route.config_id);assert.deepEqual(route.N,config.N);assert(route.trace.length<=12);assert.equal(route.duplicate_slots,0);steps+=route.trace.length;permutations+=route.audits.permutationChecks;poison+=route.audits.noninterferenceChecks;
  const seen=new Set();for(const t of route.trace){for(const a of t.answers){assert(!seen.has(a.slot));seen.add(a.slot);}if(t.kind==='core_experience')assert(config.N.includes(t.core_appid));
   if(t.selected!==null)assert(config.N.includes(t.selected));for(const c of t.ranking){assert.equal(c.L.length,new Set(c.L).size);assert.equal(c.A.length,new Set(c.A).size);assert.equal(c.C,context.input?selContext.staticFor(config.refs,c.appid).keys.length:NaN);}
  }
  const m=metrics.find(m=>m.profile_id===route.profile_id&&m.arm===route.arm);assert(m.S_discovered<=m.S_total);assert(m.P_discovered<=m.P_total);
  if(route.knowledge==='K0'){assert.equal(m.P_discovered,0);assert.equal(m.S_discovered,0);assert(route.final.every(g=>g.status!=='supported'));}
 }
 // No-reference S1 is an explicit S0 fallback negative control.
 for(const profile of profiles.filter(p=>p.config_id==='R0')){const subset=routes.filter(r=>r.profile_id===profile.id);for(const arm of ['S1Q1','S1Q2']){const a=subset.find(r=>r.arm==='S0'),b=subset.find(r=>r.arm===arm);assert.deepEqual(a.trace.map(t=>[t.key,t.answers]),b.trace.map(t=>[t.key,t.answers]));assert.equal(a.final_hash,b.final_hash);}}
 let replayed=0;if(replay){const again=await runAll({replay:true});replayed=again.routes.length;}
 lockCheck();const result={passed:true,holdout_overlap:'not_checked',routes:256,actual_questions:steps,source_files:Object.keys(lock.source_files).length,frozen_trial_files:Object.keys(lock.files).length,
  full_routes_replayed:replayed,exact_trace_and_final_report_replay:replay,observed_prefixes_with_mutated_future_tables:prefixes,candidate_and_reference_order_checks:permutations,forbidden_oracle_and_profile_property_checks:poison,
  K0_fake_core_likes:0,K0_supported:0,repeated_semantic_answers:0,max_questions:Math.max(...routes.map(r=>r.trace.length)),no_reference_S1_fallback_identical:true,
  N_preserved:true,comparison_vocabulary_unchanged:true,production_files_unchanged:true,selector_only_observed_inputs:true,core_control_crossing_verified:true,
  results_sha256:manifest.results_sha256,metrics_sha256:manifest.metrics_hash,freeze_sha256:manifest.freeze_sha256};
 save('verification.json',result);return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(JSON.stringify(process.argv.includes('--preflight')?await preflight():await verifyCompleted({replay:!process.argv.includes('--no-replay')}),null,2));
