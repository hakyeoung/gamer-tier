// Execution adapter amendment: compare serialized artifacts, where undefined object
// properties are omitted by JSON. No profile, question choice, or answer change.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {read,save,hash,checkLock,loadRelease,here,fileHash} from './common.mjs';
import {runRoute} from './runner.mjs';
const lock=checkLock(),release=await loadRelease(),profiles=read('profiles.json').profiles,baseline=read('baseline.json').routes;
const amendment={reason:'Initial A comparison failed only because in-memory answer_codes:undefined is omitted by JSON serialization. Before treatment runs, use JSON-normalized comparisons. No input/runner/selection changes.',
 code_sha256:fileHash('execute.mjs'),frozen_profiles:lock.files['profiles.json'],frozen_baseline:lock.files['baseline.json']};
if(!existsSync(new URL('execution-amendment.json',here)))save('execution-amendment.json',amendment);
else assert.equal(hash(amendment),hash(read('execution-amendment.json')));
const canonical=x=>JSON.parse(JSON.stringify(x));
const routes=[];
for(const profile of profiles){
 const a=baseline.find(r=>r.profile_id===profile.id);assert(a);
 for(const arm of ['A','B','C']){
  const r=canonical(await runRoute(release,profile,arm,{baseline:a}));
  if(arm==='A')assert.equal(hash(r),hash(a),'A must reproduce frozen current-policy baseline');
  assert.equal(hash(r.candidate_appids),hash(a.candidate_appids));assert.equal(hash(r.initial_information),hash(a.initial_information));
  assert.equal(hash(r.steps.slice(0,a.intervention_position-1)),hash(a.steps.slice(0,a.intervention_position-1)));
  routes.push(r);console.log(routes.length,r.id);
 }
}
assert.equal(routes.length,72);assert.equal(new Set(routes.map(r=>r.id)).size,72);
const result={release:release.receipt,holdout_overlap:'not_checked',frozen_inputs:lock.files,routes};
const sensitivity=[];
for(const profile of profiles){const a=baseline.find(r=>r.profile_id===profile.id);for(const arm of ['A','B','C'])sensitivity.push(canonical(await runRoute(release,profile,arm,{baseline:a,variant:'matched_order'})));console.log('matched',sensitivity.length);}
const supplemental={holdout_overlap:'not_checked',not_part_of_primary_72:true,routes:sensitivity};
checkLock();
if(process.argv.includes('--check')){
 assert.equal(hash(result),hash(read('results.json')));assert.equal(hash(supplemental),hash(read('sensitivity.json')));
 console.log('identical replay',hash(result),hash(supplemental));
}else{save('results.json',result);save('sensitivity.json',supplemental);console.log('saved',hash(result),hash(supplemental));}
