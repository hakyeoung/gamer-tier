import assert from 'node:assert/strict';
import {read,save,hash,checkLock,loadRelease} from './common.mjs';
import {runRoute} from './runner.mjs';
const lock=checkLock(),release=await loadRelease(),profiles=read('profiles.json').profiles,baseline=read('baseline.json').routes;
const routes=[];
for(const profile of profiles){
 const a=baseline.find(r=>r.profile_id===profile.id);assert(a);
 for(const arm of ['A','B','C']){
  const r=await runRoute(release,profile,arm,{baseline:a});
  if(arm==='A')assert.deepEqual(r,a,'A must reproduce frozen current-policy baseline');
  assert.deepEqual(r.candidate_appids,a.candidate_appids);assert.deepEqual(r.initial_information,a.initial_information);
  assert.deepEqual(r.steps.slice(0,a.intervention_position-1),a.steps.slice(0,a.intervention_position-1));
  routes.push(r);console.log(routes.length,r.id);
 }
}
assert.equal(routes.length,72);assert.equal(new Set(routes.map(r=>r.id)).size,72);
const result={release:release.receipt,holdout_overlap:'not_checked',frozen_inputs:lock.files,routes};
const sensitivity=[];
for(const profile of profiles){const a=baseline.find(r=>r.profile_id===profile.id);for(const arm of ['A','B','C'])sensitivity.push(await runRoute(release,profile,arm,{baseline:a,variant:'matched_order'}));}
const supplemental={holdout_overlap:'not_checked',not_part_of_primary_72:true,routes:sensitivity};
checkLock();
if(process.argv.includes('--check')){
 assert.deepEqual(result,read('results.json'));assert.deepEqual(supplemental,read('sensitivity.json'));
 console.log('identical replay',hash(result),hash(supplemental));
}else{save('results.json',result);save('sensitivity.json',supplemental);console.log('saved',hash(result),hash(supplemental));}
