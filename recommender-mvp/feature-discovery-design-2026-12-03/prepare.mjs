import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {loadRelease,hash} from '../experience-value-trial-2026-12-03/common.mjs';
import {loadExperienceQuestions,resolveExperienceQuestion} from '../experience-questions.mjs';
import * as defs from './definitions.mjs';
const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
assert(!existsSync(new URL('freeze.json',here)),'Already frozen: use diagnose.mjs --check');
const read=p=>JSON.parse(readFileSync(new URL(p,root),'utf8').replace(/^\uFEFF/,''));
const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
const release=await loadRelease(),source=read('recommender-mvp/experience-link-study-2026-12-03/source-snapshot.json'),matrix=read('recommender-mvp/experience-link-study-2026-12-03/experience-matrix.json');
assert.deepEqual(new Set(source.games.map(g=>g.appid)),new Set(release.features.games.map(g=>g.appid)));
const byId=new Map(source.games.map(g=>[g.appid,g])),groups=read('recommender-mvp/development-expansion-stage3-2026-12-02/inputs/activity-registry.json').groups;
const registry=loadExperienceQuestions(release.input.bank,{version:2});
const norm=v=>v.legacy_v09??v,combine=ss=>ss.includes('unknown')?'unknown':ss.includes('partial')?'partial':'confirmed';
const rows=[];
function add(id,key,status,origin,locator,core=false,extra={}){rows.push({appid:id,key,status,origin,locator,core_certificate:core,...extra});}
for(const q of registry.questions){
 const key=defs.questionKeys[q.id];if(!key)continue;
 const resolved=resolveExperienceQuestion(q,release.input.bank,release.features);
 for(const b of resolved.bindings){
  const dims=b.dimensions.map(d=>d.status);const ss=[...dims,...(['confirmed','partial','unknown'].includes(b.source_status)?[b.source_status]:[])];
  const status=b.usable?combine(ss):'unknown';
  add(b.appid,key,status,'shared_binding',q.id+'@'+q.version,true,{scope:b.scope,source:b.source,dimensions:b.dimensions.map(d=>d.dimension??null)});
 }
}
for(const group of groups)for(const member of group.members){
 for(const [claim,key]of Object.entries(defs.groupClaims[group.id])){
  const evidence=member.evidence.filter(e=>e.claim_id===claim);assert(evidence.length,group.id+'/'+claim);
  const statuses=evidence.map(e=>norm(byId.get(member.appid).dimensions[e.dimension]).status);
  add(member.appid,key,combine(statuses),'group_claim',group.id+'@'+group.version+'/'+claim,
   evidence.some(e=>['D1','D2','D3'].includes(e.dimension)),{scope:group.scope,evidence});
 }
}
const inventories=[];
for(const g of source.games){
 const d=g.dimensions;
 for(const op of d.D4.growth_operations){
  const signature=[op.action,[...op.targets].sort().join(','),[...op.phases].sort().join(','),[...new Set(op.results.map(r=>r.type))].sort().join(',')].join('|');
  const key=defs.operationAliases[signature]??'native.growth.'+signature;
  add(g.appid,key,combine([op.status,...op.results.map(r=>r.status)]),'D4_operation','D4.growth_operations/'+op.id,false,{signature,value:op.value,results:op.results});
 }
 const units=new Map(d.D5.challenge_units.map(u=>[u.id,u]));
 for(const p of d.D5.progression){
  const unit=units.get(p.unit_id);const key='native.progression.'+[p.kind,[...p.targets].sort().join(','),unit?.kind??'unknown'].join('|');
  add(g.appid,key,combine([unit?.status??'unknown',p.condition.status,p.effect.status]),'D5_progression','D5.progression/'+p.id,false,{condition:p.condition,effect:p.effect});
 }
 for(const p of d.D5.persistent_state){
  const from=units.get(p.from_unit_id),to=units.get(p.to_unit_id);const key='native.persistence.'+p.kind+'|'+(from?.kind??'unknown')+'>'+(to?.kind??'unknown');
  add(g.appid,key,combine([from?.status??'unknown',to?.status??'unknown',p.state.status,p.condition.status]),'D5_persistent','D5.persistent_state/'+p.id,false,{state:p.state,condition:p.condition});
 }
 const countStates=v=>{const c={confirmed:0,partial:0,unknown:0};const walk=x=>{if(!x||typeof x!=='object')return;if(['confirmed','partial','unknown'].includes(x.status))c[x.status]++;for(const value of Object.values(x))if(value&&typeof value==='object')walk(value);};walk(v);return c;};
 inventories.push({appid:g.appid,name:g.name,dimension_statuses:Object.fromEntries(Object.entries(d).map(([k,v])=>[k,norm(v).status])),
  structured_status_records:countStates(d),D4_operations:d.D4.growth_operations.length,D5_progression:d.D5.progression.length,D5_persistent:d.D5.persistent_state.length,
  dedicated_control_questions:registry.questions.filter(q=>q.id.startsWith('E_X')&&resolveExperienceQuestion(q,release.input.bank,release.features).bindings.some(b=>b.appid===g.appid&&b.usable)).map(q=>q.id),
  dimension_documents:g.dimension_documents});
}
const bridges=matrix.rows.filter(r=>r.current.both_scoped_elements_reviewed&&['현재 질문 및 추천 계약으로 활용 가능','새로운 선호 질문 또는 응답 계약 필요'].includes(r.current.status)).map(r=>{
 assert(defs.bridgeUnits[r.id]);return {id:r.id,source:r.current.source,target:r.current.target,...defs.bridgeUnits[r.id],common:r.current.common,difference:r.current.difference,
  status:'confirmed_for_scoped_relation',evidence_refs:r.current.evidence_refs,type:r.current.type};
});assert.equal(bridges.length,15);
const allKeys=[...new Set(rows.map(r=>r.key))].sort();
for(const g of inventories){const rs=rows.filter(r=>r.appid===g.appid);g.comparison_keys_confirmed=[...new Set(rs.filter(r=>r.status==='confirmed').map(r=>r.key))].sort();g.comparison_keys_partial=[...new Set(rs.filter(r=>r.status==='partial'&&!g.comparison_keys_confirmed.includes(r.key)).map(r=>r.key))].sort();g.comparison_keys_unknown=[...new Set(rs.filter(r=>r.status==='unknown'&&!g.comparison_keys_confirmed.includes(r.key)&&!g.comparison_keys_partial.includes(r.key)).map(r=>r.key))].sort();g.comparison_keys_unassessed=allKeys.filter(k=>!rs.some(r=>r.key===k));g.raw_projection_rows=rs.length;g.edge_scoped_links=bridges.filter(b=>b.source===g.appid||b.target===g.appid).map(b=>b.id);}
save('comparison-input.json',{release:release.receipt,holdout_overlap:'not_checked',definitions:defs,rows,bridges,allKeys,games:inventories,
 note:'Analysis vocabulary and bounded native type comparison only. No runtime bank/features/response contract updates. Bridge keys remain edge-local.'});
const oldPins=read('recommender-mvp/fine-discovery-audit-2026-12-03/source-integrity.json').files;
const extra=['recommender-mvp/experience-link-study-2026-12-03/experience-matrix.json','recommender-mvp/fine-discovery-audit-2026-12-03/POLICY.md','recommender-mvp/fine-discovery-audit-2026-12-03/TRACES.md','recommender-mvp/fine-discovery-audit-2026-12-03/QUESTION-EFFECTS.md','recommender-mvp/fine-discovery-audit-2026-12-03/NEXT-EXPERIMENT.md','recommender-mvp/fine-discovery-audit-2026-12-03/verification.json'];
const pins=Object.fromEntries([...new Set([...Object.keys(oldPins),...extra])].map(p=>[p,hash(readFileSync(new URL(p,root)))]));
save('freeze.json',{at:new Date().toISOString(),stage:'definitions and atom projections fixed before candidate score/rank calculation',files:Object.fromEntries(['definitions.mjs','prepare.mjs','diagnose.mjs','comparison-input.json'].map(p=>[p,hash(readFileSync(new URL(p,here)))])),source_files:pins});
console.log(JSON.stringify({games:inventories.length,rows:rows.length,keys:allKeys.length,bridges:bridges.length,sources:Object.keys(pins).length}));
