// Static feature arithmetic only. No adaptive selector or question execution.
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {hash,loadRelease} from '../experience-value-trial-2026-12-03/common.mjs';
import {createPilot} from '../user-test/session.mjs';
import {reference} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
import {CANDIDATE_POLICY,candidateAppids} from '../candidate-context.mjs';
const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
const read=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
const lock=read('freeze.json');
function integrity(){for(const [p,s]of Object.entries(lock.files))assert.equal(hash(readFileSync(new URL(p,here))),s,p);for(const [p,s]of Object.entries(lock.source_files))assert.equal(hash(readFileSync(new URL(p,root))),s,p);}
integrity();const input=read('comparison-input.json'),defs=input.definitions,names=new Map(input.games.map(g=>[g.appid,g.name]));
const rowsById=new Map(input.games.map(g=>[g.appid,input.rows.filter(r=>r.appid===g.appid)]));
const mapById=new Map([...rowsById].map(([id,rows])=>[id,new Map([...new Set(rows.map(r=>r.key))].map(key=>{
 const same=rows.filter(r=>r.key===key),status=same.some(r=>r.status==='confirmed')?'confirmed':same.some(r=>r.status==='partial')?'partial':'unknown';
 return [key,{status,core:same.some(r=>r.status==='confirmed'&&r.core_certificate),sources:same}];
}))]));
const family=key=>key.startsWith('native.')?key.split('.').slice(0,2).join('.'):key;
function prune(matches){const m=new Map(matches.map(m=>[m.key,m])),suppressed=[];for(const [specific,broad]of defs.dominance)if(m.has(specific)&&m.has(broad)){suppressed.push({key:broad,replaced_by:specific});m.delete(broad);}return {matches:[...m.values()].sort((a,b)=>a.key.localeCompare(b.key,'en')),suppressed};}
function pair(a,b){const ma=mapById.get(a),mb=mapById.get(b),confirmed=[],partial=[],unknown=[],different=[];
 for(const [key,x]of ma){const y=mb.get(key);if(!y){unknown.push({key,state:'not_recorded_on_candidate'});continue;}
  if(x.status==='confirmed'&&y.status==='confirmed')confirmed.push({key,core:x.core&&y.core,sources:[...x.sources,...y.sources],origin:'native_projection'});
  else if(![x.status,y.status].includes('unknown'))partial.push({key,reference_status:x.status,candidate_status:y.status});
  else unknown.push({key,state:'explicit_unknown',reference_status:x.status,candidate_status:y.status});
 }
 for(const edge of input.bridges.filter(e=>(e.source===a&&e.target===b)||(e.source===b&&e.target===a)))for(const key of edge.keys){
  const existing=confirmed.find(m=>m.key===key);if(existing){existing.sources.push({relation_id:edge.id,common:edge.common,difference:edge.difference});existing.core||=edge.core;}
  else confirmed.push({key,core:edge.core,origin:'direct_reviewed_bridge',sources:[{relation_id:edge.id,common:edge.common,difference:edge.difference}]});
 }
 for(const x of rowsById.get(a).filter(r=>r.origin==='D4_operation'))for(const y of rowsById.get(b).filter(r=>r.origin==='D4_operation')){
  const sx=x.signature.split('|'),sy=y.signature.split('|');if(sx[0]===sy[0]&&sx[1]===sy[1]&&sx[2]!==sy[2])different.push({kind:'known_parameter_difference',action:sx[0],targets:sx[1],reference_phases:sx[2],candidate_phases:sy[2],penalty:0});
 }
 const clean=prune(confirmed),known=new Set(clean.matches.map(m=>m.key));return {reference:a,candidate:b,...clean,partial:partial.filter(p=>!known.has(p.key)),unknown:unknown.filter(p=>!known.has(p.key)),different,
 raw_common_evidence_rows:confirmed.reduce((n,m)=>n+m.sources.length,0),count:clean.matches.length};
}
const pairCache=new Map();const get=(a,b)=>{const k=a+'/'+b;if(!pairCache.has(k))pairCache.set(k,pair(a,b));return pairCache.get(k);};
const scenarios=[{id:'DD',refs:[262060]},{id:'Isaac',refs:[250900]},{id:'Noita',refs:[881100]},{id:'Brotato',refs:[1942280]},{id:'ITB',refs:[590380]},{id:'MonsterTrain',refs:[1102190]},
 {id:'DD+Isaac',refs:[262060,250900]},{id:'Isaac+Noita',refs:[250900,881100]},{id:'no-reference',refs:[]}];
function compareTuple(a,b){for(let i=0;i<a.length;i++)if(a[i]!==b[i])return b[i]-a[i];return 0;}
const cases=[],release=await loadRelease();
for(const scenario of scenarios){
 const pilot=await createPilot({synthetic:true,release,candidatePolicy:CANDIDATE_POLICY,...(scenario.refs.length?{referenceInput:reference(scenario.refs)}:{})});
 const plan=pilot.planner.plan();assert.equal(pilot.planner.exposureCount(),0);const N=candidateAppids(pilot);
 const candidates=N.map(c=>{
  const comparisons=scenario.refs.map(r=>get(r,c)),byKey=new Map();
  for(const p of comparisons)for(const m of p.matches){const old=byKey.get(m.key)??{key:m.key,core:false,references:[],sources:[]};old.references.push(p.reference);old.sources.push(...m.sources);old.core||=m.core;byKey.set(m.key,old);}
  const clean=prune([...byKey.values()]),matched=clean.matches;
  const allFamilies=[...new Set(matched.map(m=>family(m.key)))],coreFamilies=[...new Set(matched.filter(m=>m.core).map(m=>family(m.key)))];
  return {appid:c,name:names.get(c),matched,common_count:matched.length,sum_reference_counts:comparisons.reduce((s,p)=>s+p.count,0),max_reference_count:comparisons.length?Math.max(...comparisons.map(p=>p.count)):0,
   repeated_count:matched.filter(m=>new Set(m.references).size>=2).length,intersection_count:scenario.refs.length?matched.filter(m=>new Set(m.references).size===scenario.refs.length).length:0,
   S2_core_proxy:coreFamilies.length,S2_family_count:allFamilies.length,S2_tuple:[coreFamilies.length,allFamilies.length],
   cap_only_count:allFamilies.length,partial_matches:comparisons.flatMap(p=>p.partial),unassessed:comparisons.flatMap(p=>p.unknown),known_parameter_differences:comparisons.flatMap(p=>p.different),
   suppressed:[...comparisons.flatMap(p=>p.suppressed),...clean.suppressed],comparisons,tie_hash:hash(defs.seed+'/'+scenario.refs.slice().sort((a,b)=>a-b).join(',')+'/'+c)};
 });
 for(const [policy,tuple]of [['S1',c=>[c.common_count]],['S2',c=>c.S2_tuple],['cap_only',c=>[c.cap_only_count]],['sum',c=>[c.sum_reference_counts]],['max',c=>[c.max_reference_count]],['repeat',c=>[c.repeated_count]]]){
  const sorted=[...candidates].sort((a,b)=>compareTuple(tuple(a),tuple(b))||a.tie_hash.localeCompare(b.tie_hash));let rank=0,prev=null;
  sorted.forEach((c,i)=>{const k=JSON.stringify(tuple(c));if(k!==prev)rank++;c[policy+'_dense_rank']=rank;c[policy+'_order']=i+1;prev=k;});
 }
 cases.push({id:scenario.id,references:scenario.refs,N,S0:{first_displayed_question:plan.next_question?.key??null,first_fine_alternative:plan.candidates[0]?.key??null,candidate_order:'not provided by S0',questions_executed:0},
  S3_initial:'no observed answers; same feature evidence as S1, adaptive formula not executed',candidates});
}
// Vocabulary/duplicates are fixed; perturb source repetition, never the rules.
const allPairs=[];for(let i=0;i<input.games.length;i++)for(let k=i+1;k<input.games.length;k++)allPairs.push(get(input.games[i].appid,input.games[k].appid));
const numeric={holdout_overlap:'not_checked',initial_diagnostics_only:true,adaptive_question_routes_executed:0,official_policy_changes:0,
 freeze_sha256:hash(readFileSync(new URL('freeze.json',here))),cases,all_pair_count:allPairs.length,
 structural_native_new_shared_units:[...new Set(allPairs.flatMap(p=>p.matches.filter(m=>m.key.startsWith('native.')).map(m=>m.key)))],
 scope:'Exact existing semantic bindings/group claims/typed atoms plus direct scoped reviewed bridges. No text similarity or bridge transitive closure.'};
const duplication={DD_ITB:get(262060,590380),Brotato_Qunxia:get(1942280,4957110),native_shared_examples:allPairs.filter(p=>p.matches.some(m=>m.key.startsWith('native.'))).map(p=>({a:p.reference,b:p.candidate,keys:p.matches.filter(m=>m.key.startsWith('native.')).map(m=>m.key)}))};
integrity();
if(process.argv.includes('--check'))assert.equal(hash(numeric),hash(read('rankings.json')));else{save('rankings.json',numeric);save('duplication-analysis.json',duplication);}
console.log(JSON.stringify({cases:cases.map(s=>({id:s.id,topS1:s.candidates.filter(c=>c.S1_dense_rank<=2).map(c=>[c.name,c.common_count,c.S2_tuple]),topS2:s.candidates.filter(c=>c.S2_dense_rank<=2).map(c=>[c.name,c.common_count,c.S2_tuple])})),typed_shared:numeric.structural_native_new_shared_units},null,2));
