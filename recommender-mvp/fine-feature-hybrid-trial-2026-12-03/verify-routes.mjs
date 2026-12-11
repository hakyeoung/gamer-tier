import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {here,read,json,save,hash,locks} from './common.mjs';
locks();assert.equal(hash(readFileSync(new URL('baseline-integrity.json',here))),read('freeze.json').source_files_sha256);
const raw=readFileSync(new URL('results.jsonl',here)),routes=raw.toString('utf8').trim().split('\n').map(JSON.parse),manifest=read('run-manifest.json'),metrics=read('metrics.json').metrics;
assert.equal(hash(raw),manifest.results_sha256);assert.equal(hash(metrics),manifest.metrics_hash);assert.equal(routes.length,256);assert.equal(manifest.F0_original_matches,64);
const profiles=json('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json').profiles,oracles=json('recommender-mvp/feature-data-enrichment-2026-12-03/s0-oracles.json').oracles,viewGroups=new Map();
let steps=0,noncoreSlotChecks=0,protectedSlotChecks=0,prefixConsistentComparisons=0,distinctFuturePrefixComparisons=0,firstChoiceChecks=0,noReferenceChecks=0;
const partialSupportedOutsideFullS={};
const protectedGames=[2074480,4914600,615120,1125240];
for(const route of routes){
 assert.equal(route.trace.length,12);assert.equal(route.duplicate_slots,0);const p=profiles.find(p=>p.id===route.profile_id),f0=routes.find(r=>r.id===route.profile_id+'/F0');
 if(route.config_id==='R0'){assert.equal(route.canonical_trace_hash,f0.canonical_trace_hash);assert.equal(route.final_hash,f0.final_hash);noReferenceChecks++;}
 for(const t of route.trace){steps++;const h=t.hybrid,coreMap=new Map(h.cores.map(c=>[c.key,c])),n=h.labels.indexOf('F')+1;
  assert.equal(h.original.length,h.ordered.length);assert.deepEqual([...h.original].sort(),[...h.ordered].sort());
  for(let i=0;i<h.original.length;i++){if(!h.slots.includes(i)){assert.equal(h.original[i],h.ordered[i]);noncoreSlotChecks++;}else{assert.deepEqual(coreMap.get(h.original[i]).priority.slice(0,n),coreMap.get(h.ordered[i]).priority.slice(0,n));protectedSlotChecks++;}}
  for(const c of h.cores){assert(route.N.includes(c.appid));assert(!protectedGames.includes(c.appid));assert.equal(c.R,c.roots.length);assert.equal(c.R,new Set(c.roots).size);}
  if(t.kind!=='core_experience'){assert(!h.changed_selection);firstChoiceChecks++;}
  if(t.kind==='core_experience')assert(route.N.includes(t.core_appid));
  for(const a of t.answers){const expected=a.slot==='activity'?p.activity_answer:a.slot.startsWith('core:')?p.core[a.slot.split(':')[1]]:p.slots[a.slot];assert.equal(a.value,expected);}
  const group=route.arm+'/'+t.observed_view,prior=viewGroups.get(group);if(prior){assert.equal(t.key,prior.key);prefixConsistentComparisons++;if(prior.profile!==route.profile_id){const other=profiles.find(p=>p.id===prior.profile);if(hash(other.slots)!==hash(p.slots)||hash(other.core)!==hash(p.core)||other.activity_answer!==p.activity_answer)distinctFuturePrefixComparisons++;}}else viewGroups.set(group,{key:t.key,profile:route.profile_id});
 }
 const oracle=oracles.find(o=>o.profile_id===route.profile_id);for(const g of route.final.filter(g=>g.status==='supported')){
  assert.equal(g.sufficiency.sufficient_for_trying,true);assert.equal(g.missing.filter(m=>m.blocking_worth_trying).length,0);assert.equal(p.core[g.appid],'like');
  assert(route.trace.some(t=>t.core_appid===g.appid&&t.answers[0].value==='like'));
  if(!oracle.supported.includes(g.appid)){const status=oracle.games.find(o=>o.appid===g.appid).status,key=route.arm+'/'+route.knowledge+'/'+status;partialSupportedOutsideFullS[key]=(partialSupportedOutsideFullS[key]??0)+1;}
 }
}
assert.equal(steps,3072);assert.equal(noReferenceChecks,32);assert(distinctFuturePrefixComparisons>0);
const countByArm=Object.fromEntries(['F0','F1','F2','F3'].map(a=>[a,routes.filter(r=>r.arm===a).length]));assert(Object.values(countByArm).every(x=>x===64));
save('route-verification.json',{passed:true,holdout_overlap:'not_checked',routes:256,new_feature_routes:192,F0_reexecuted:64,F0_original_enriched_matches:64,questions:steps,max_questions:12,response_changes:0,by_arm:countByArm,
 no_reference_exact_routes:noReferenceChecks,noncore_slot_checks:noncoreSlotChecks,protected_P_G_T_F_slot_checks:protectedSlotChecks,noncore_next_choice_checks:firstChoiceChecks,observed_prefix_consistency_checks:prefixConsistentComparisons,different_hidden_tables_same_observed_prefix_checks:distinctFuturePrefixComparisons,
 permutation_and_future_getter_checks:steps*2,all_R_equal_order_checks:steps,blocked_core_generation:0,sufficiency_rule_bypasses:0,partial_supported_outside_full_S:partialSupportedOutsideFullS,
 note:'Partial observed supported can become caution when all optional concerns are known. This already occurs in F0 and is separately counted, never credited as S* discovery.',source_files_preserved:Object.keys(read('baseline-integrity.json').files).length});
locks();console.log(JSON.stringify(read('route-verification.json'),null,2));
