import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {pilotSnapshot} from '../user-test/session.mjs';
import {WebSessions} from '../web/service.mjs';
import {CatalogReleases} from '../catalog-releases.mjs';
import {reference} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
import {read,save,hash,checkLock,loadRelease,here} from './common.mjs';
import {runRoute} from './runner.mjs';
const lock=checkLock(),release=await loadRelease(),profiles=read('profiles.json').profiles,results=read('results.json').routes;
const sensitivity=read('sensitivity.json').routes,baseline=read('baseline.json').routes;
const checks=[];
const check=(name,fn)=>{fn();checks.push({name,passed:true});};
check('72 unique complete factorial routes',()=>{
 assert.equal(results.length,72);assert.equal(new Set(results.map(r=>r.id)).size,72);
 for(const p of profiles)for(const arm of ['A','B','C'])assert.equal(results.filter(r=>r.profile_id===p.id&&r.arm===arm).length,1);
});
check('30-game complete frozen answer tables and common initial information',()=>{
 for(const p of profiles){assert.equal(p.answers.games.length,30);assert.equal(new Set(p.answers.games.map(g=>g.appid)).size,30);
  const rs=results.filter(r=>r.profile_id===p.id);assert(rs.every(r=>hash(r.initial_information)===hash(rs[0].initial_information)));
  assert(rs.every(r=>Object.keys(r.initial_information.core_answers).length===0));
 }
});
check('12 exposures including recall and every candidate follow-up',()=>{
 for(const r of [...results,...sensitivity]){assert(r.exposures<=12);assert.equal(r.steps.length,r.exposures);assert.equal(new Set(r.steps.map(s=>s.key)).size,r.exposures);
  r.steps.forEach((s,i)=>assert.equal(s.actual_exposure_count,i+1));
 }
});
check('A serializes identically to frozen current-policy route',()=>{
 for(const r of results.filter(r=>r.arm==='A'))assert.equal(hash(r),hash(baseline.find(a=>a.profile_id===r.profile_id)));
});
check('No reference/owned leakage and every actual judgment target in N',()=>{
 for(const r of [...results,...sensitivity]){const p=profiles.find(p=>p.id===r.profile_id);assert.equal(r.candidate_appids.length,29);assert(!r.candidate_appids.includes(p.topic.anchor));
  assert(Object.values(r.display).flat().every(id=>r.candidate_appids.includes(id)));
  assert(r.steps.every(s=>s.actual_judgment_targets.every(id=>r.candidate_appids.includes(id))));
 }
});
check('Recall does not write ANY engine preference or judgment',()=>{
 for(const r of [...results,...sensitivity].filter(r=>r.arm==='B')){const s=r.steps.find(s=>s.kind==='study_recall');assert(s);assert.equal(hash(s.before),hash(s.after));assert.equal(s.actual_judgment_targets.length,0);}
});
check('All recorded core answers come from exactly exposed direct questions',()=>{
 for(const r of [...results,...sensitivity]){
  const p=profiles.find(p=>p.id===r.profile_id);
  for(const [id,v]of Object.entries(r.final.core_answers)){
   const s=r.steps.find(s=>s.kind==='core_experience'&&s.actual_judgment_targets.includes(Number(id)));assert(s);assert.equal(v,s.answers[0]);assert.equal(v,p.answers.games.find(g=>g.appid===Number(id)).core.response);
  }
 }
});
check('K0 all candidate core remain unknown, even in C',()=>{
 for(const r of results.filter(r=>r.condition==='K0'))assert(Object.values(r.final.core_answers).every(v=>v==='unknown'));
});
check('C intervention selection uses same public target across hidden/recall profiles',()=>{
 for(const topic of ['estate','environment']){
  const rs=results.filter(r=>r.topic===topic&&r.arm==='C');assert.equal(new Set(rs.map(r=>r.steps.find(s=>s.selection_rule==='public_relation_direct_core').key)).size,1);
 }
});
check('No permanent exclusion from negative/unknown/missing recall',()=>{
 for(const r of results.filter(r=>r.arm==='B')){const p=profiles.find(p=>p.id===r.profile_id);assert(r.final.candidate_appids.includes(p.topic.target));
  const s=r.steps.find(s=>s.kind==='study_recall');assert.equal(s.after.target.status,s.before.target.status);
 }
});
check('B like and C share target-followup rule; matched-order ignores recall',()=>{
 for(const r of results.filter(r=>r.arm==='B')){const p=profiles.find(p=>p.id===r.profile_id);const s=r.steps.find(s=>s.kind==='study_recall');assert.equal(s.priority_after,p.recall.response==='like');}
 for(const r of sensitivity.filter(r=>r.arm==='B'))assert(r.steps.find(s=>s.kind==='study_recall').priority_after);
});
// Separate runtime edge cases: never counted among primary 72 or sensitivity 72.
const edge=[];const sample=profiles.find(p=>p.id==='estate/LL/K1'),a=baseline.find(r=>r.profile_id===sample.id);
for(const response of ['neutral','unknown','not_experienced','unclear']){
 const r=await runRoute(release,sample,'B',{baseline:a,variant:'edge',recallOverride:{response,memory:response==='not_experienced'?'not_experienced':'uncertain',understanding:response==='unclear'?'unclear':'understood'}});
 const step=r.steps.find(s=>s.kind==='study_recall');assert(step);assert(!step.priority_after);assert.equal(hash(step.before),hash(step.after));edge.push(r);
}
for(const topic of ['estate','environment']){
 const p=profiles.find(p=>p.topic.id===topic&&p.persona==='LL'&&p.condition==='K1'),a=baseline.find(r=>r.profile_id===p.id);
 for(const mode of ['owned','extra_reference'])for(const arm of ['A','B','C']){
  const r=await runRoute(release,p,arm,{baseline:a,variant:'edge',...(mode==='owned'?{owned:[p.topic.target]}:{extraAnchors:[p.topic.target]})});
  assert(!r.candidate_appids.includes(p.topic.target));assert(!r.intervened);assert(r.steps.every(s=>!s.actual_judgment_targets.includes(p.topic.target)));
  edge.push({...r,edge_mode:mode});
 }
}
checks.push({name:'16 executed boundary paths: neutral/unknown/not-experienced/unclear and owned/reference target exclusion',passed:true});
save('edge-results.json',{not_part_of_primary_72:true,routes:edge});
// Cross-check all 24 A routes against actual service create/answer/results views.
class Cached extends CatalogReleases{cache=new Map();async load(id){if(!this.cache.has(id))this.cache.set(id,super.load(id));return this.cache.get(id);}}
const index=new URL('../development-expansion-stage3-2026-12-02/release-index.json',here);
const releases=new Cached({read:u=>readFileSync(u.pathname.endsWith('/catalog-releases/index.json')?index:u)});
const storage=mkdtempSync(fileURLToPath(new URL('.synthetic-service-',here)));
const service=new WebSessions({root:storage,synthetic:true,releases,defaultReleaseId:release.receipt.id});
const web=[];
for(const route of results.filter(r=>r.arm==='A')){
 const p=profiles.find(p=>p.id===route.profile_id),start=await service.create(null,null,{reference_input:reference([p.topic.anchor])});let view=start.view;
 for(const s of route.steps)for(const value of s.answers){
  const state=service.read(start.credential),shown=state.events.find(e=>e.type==='present'&&e.id===state.current);assert.equal(shown.task.key,s.key);
  view=await service.mutate(start.credential,'answer',{revision:view.revision,question_id:shown.id,value});
 }
 assert.equal(view.phase,'results');assert.equal(view.questions_presented,route.exposures);
 const snap=service.read(start.credential),restored=await service.restore(snap),actual=pilotSnapshot(restored);
 for(const section of ['main','more_supported','conditional','needs_review','excluded'])assert.equal(hash(actual.recommendation_list[section].map(g=>g.appid)),hash(route.display[section]));
 // The web result flow wraps evidence sources in the pinned release and drops
 // internal information_assessments. Compare raw engine to raw engine exactly;
 // compare actual flow's displayed sections independently, without hiding fields.
 const rawGames=restored.planner.report().games.filter(g=>route.candidate_appids.includes(g.appid));
 assert.equal(hash(rawGames),hash(route.games),'restored service raw engine report differs');
 assert.equal(view.supported_count,route.games.filter(g=>g.status==='supported').length);
 web.push({profile_id:p.id,questions:view.questions_presented,phase:view.phase,supported:view.supported_count,all_question_keys_equal:true,all_raw_engine_games_equal:true,all_actual_display_sections_equal:true,
  display_flow_note:'Web wraps source.document in release manifest while retaining engine_default_document and omits internal information_assessments; raw engine compared before this projection.'});
 console.log('web',web.length,p.id);
}
save('web-validation.json',web);checks.push({name:'24 A routes equal actual WebSessions question paths and supported counts',passed:true});
checkLock();
save('verification.json',{holdout_overlap:'not_checked',checks,passed:checks.length,primary_routes:72,sensitivity_routes:72,edge_routes:edge.length,
 A_web_service_routes:web.length,source_files_unchanged:Object.keys(lock.protected_sources).length,frozen_profiles_sha256:lock.files['profiles.json'],
 all_source_hashes_unchanged:true,full_regression_rerun:false,limitation:'Focused experiment integrity/service tests. Historical 919+6 regression results reused; no holdout or real Steam/user session access.'});
console.log('verified',checks.length);
