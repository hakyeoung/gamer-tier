import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {loadRelease,hash} from '../experience-value-trial-2026-12-03/common.mjs';
import {loadExperienceQuestions,resolveExperienceQuestion} from '../experience-questions.mjs';
const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
const read=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
const data=read('traces.json'),summary=read('summary.json'),verification=read('verification.json');
assert.equal(data.traces.length,12);assert.equal(summary.question_exposures,144);assert(verification.primary_rerun_equal);
assert.equal(new Set(data.traces.map(t=>t.id)).size,12);assert.equal(data.traces.filter(t=>t.expected_replay_equal).length,5);
for(const trace of data.traces){
 assert.equal(trace.steps.length,12);assert.equal(new Set(trace.steps.map(s=>s.key)).size,12);
 assert.equal(trace.N.length,trace.final.games.length);
 for(const step of trace.steps){
  assert.equal(hash(step.current.candidate_appids),hash(trace.N));assert.equal(hash(step.after.candidate_appids),hash(trace.N));
  assert.equal(step.ranked_candidates.length,step.stages.base.length);
  assert(step.ranked_candidates.every(t=>t.priority.length===step.vector_labels.length));
  if(!step.activity_preemption)assert.equal(step.key,step.ranked_candidates[0].key);
  const count=step.after.games.reduce((n,g)=>n+g.blocking.length,0)-step.current.games.reduce((n,g)=>n+g.blocking.length,0);
  assert.equal(count,step.new_blockers.length-step.resolved.length);
  for(const [id,value]of Object.entries(step.after.preferences.core)){
   const actual=trace.steps.slice(0,step.position).find(s=>s.kind==='core_experience'&&s.actual_judgment_targets.includes(Number(id)));
   assert(actual);assert.equal(actual.answers[0],value);
  }
 }
}
const release=await loadRelease(),registry=loadExperienceQuestions(release.input.bank,{version:2});
const qids=['E_ATTACK_LOCATION','E_REDIRECT','E_ACTION_DISCLOSURE'];
const bindingCheck=qids.map(id=>{const q=resolveExperienceQuestion(registry.questions.find(q=>q.id===id),release.input.bank,release.features);return {id,
 usable_appids:q.bindings.filter(b=>b.usable).map(b=>b.appid),after_ITB_reference_exclusion:q.bindings.filter(b=>b.usable&&b.appid!==590380).map(b=>b.appid)};});
save('runtime-binding-check.json',{holdout_overlap:'not_checked',E_FORECAST_active:registry.questions.some(q=>q.id==='E_FORECAST'),bindings:bindingCheck,
 groups:release.registry.groups??'See pinned inputs/activity-registry.json; no group changes.'});
const pins=read('source-integrity.json').files;for(const [p,sha]of Object.entries(pins))assert.equal(hash(readFileSync(new URL(p,root))),sha,p);
const raw=readFileSync(new URL('traces.json',here)),gz=gzipSync(raw,{level:9});writeFileSync(new URL('traces.json.gz',here),gz);assert.equal(hash(gunzipSync(gz)),hash(raw));
const docs=['README.md','REPORT.md','POLICY.md','TRACES.md','QUESTION-EFFECTS.md','NEXT-EXPERIMENT.md'];let linkCount=0;
for(const doc of docs){const s=readFileSync(new URL(doc,here),'utf8');assert(!s.includes('\uFFFD'));assert(!/[\u3040-\u30ff]/.test(s),'unexpected language in '+doc);
 for(const m of s.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)){
  if(/^https?:|^#/.test(m[1]))continue;const [target,fragment]=m[1].split('#'),url=new URL(target,here);linkCount++;
  if(url.href===new URL('artifact-validation.json',here).href)continue;assert(existsSync(url),doc+' missing '+target);
  if(fragment&&/^L\d+$/.test(fragment))assert(Number(fragment.slice(1))<=readFileSync(url,'utf8').split(/\r?\n/).length,doc+' invalid location '+target+'#'+fragment);
 }
}
save('artifact-validation.json',{holdout_overlap:'not_checked',route_count:12,question_exposures:144,original_plan_equal_checks:156,exact_old_traces:5,
 all_12_question_limit:true,no_duplicate_question_keys:true,no_inferred_core:true,all_reported_deltas_reconciled:true,source_files_preserved:Object.keys(pins).length,
 docs_links_checked:linkCount,all_links_valid:true,utf8_valid:true,trace_serialization_sha256:hash(data),trace_file_sha256:hash(raw),
 gzip_bytes:gz.length,gzip_roundtrip_equal:true,new_policy_implemented:false,postulated_followup_routes_executed:0,
 note:'Only diagnostic observation, current-policy replay and isolated comparator input permutations. No full catalogue reorder or regression/browser rerun.'});
console.log(JSON.stringify({routes:12,exposures:144,source_files:Object.keys(pins).length,links:linkCount,trace_sha256:hash(data),gzip_bytes:gz.length},null,2));
