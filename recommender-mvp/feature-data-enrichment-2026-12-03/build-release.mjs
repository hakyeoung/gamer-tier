import {existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {CatalogReleases} from '../catalog-releases.mjs';
import {loadIsolatedDevelopmentExperiment,combineIsolatedDevelopmentExperiments,admittedFeatures} from '../development-catalog.mjs';
import {loadExperienceQuestions} from '../experience-questions.mjs';
import {validateIsolatedActivityGroups} from '../activity-groups.mjs';
import {sources,reviews} from './review-spec.mjs';
import {here,prefix,bytes,json,save,hash,pin,sourceCheck} from './common.mjs';
sourceCheck();assert(!existsSync(new URL('release.json',here)),'Release already built; preserve it.');
const old=json('recommender-mvp/development-expansion-stage3-2026-12-02/release.json'),releaseId='development-thirty-enriched-v1',authorization='user-request:2026-12-03:D2-and-comparable-feature-enrichment';
save('evidence-ledger.json',{date:'2026-12-03',holdout_overlap:'not_checked',sources,scope:'Document review and reuse; no direct play/video observations; no Steam API.'});
const evidenceDoc=prefix+'evidence-ledger.json',ledgerPin=pin(evidenceDoc),sourceById=new Map(sources.map(s=>[s.id,s])),changes=[];
const additions=[];
const base=await new CatalogReleases().load('reviewed-ten-v1');
for(const entry of old.expansion.additions){const spec=reviews.find(r=>r.appid===entry.appid);if(!spec){additions.push(entry);continue;}
 const packet=json(entry.features.document),before=structuredClone(packet.games[0]),g=packet.games[0],d=g.dimensions,id=g.appid;
 const ref=s=>'enrich_'+id+'_'+s;
 const fact=f=>({status:f.status,value:f.value,evidence_refs:f.sources.map(ref),limits:f.limits});
 const allSources=new Set();const collect=x=>{if(!x||typeof x!=='object')return;for(const s of x.sources??[])allSources.add(s);for(const [k,v]of Object.entries(x))if(k!=='sources')if(Array.isArray(v))v.forEach(collect);else collect(v);};collect(spec);
 // Explicit recursion (objects such as D4/D5 are not arrays).
 function gather(x){if(!x||typeof x!=='object')return;if(Array.isArray(x)){x.forEach(gather);return;}for(const s of x.sources??[])allSources.add(s);Object.values(x).forEach(gather);}gather(spec);
 for(const sid of allSources){const s=sourceById.get(sid);assert(s,sid);packet.evidence.push({id:ref(sid),kind:'external_mechanic',document:evidenceDoc,document_sha256:ledgerPin.sha256,url:s.url,locator:s.locator,excerpt:s.summary,accessed_on:s.accessed_on,verification:'web_search_page_content',limits:s.limits});}
 if(spec.D2)d.D2={...d.D2,description:spec.D2.description,status:spec.D2.status,note:spec.D2.note+' 원래 기록은 이전 릴리스에 보존.',evidence_ref:ref(spec.D2.sources[0])};
 const grow=spec.D4;
 d.D4={legacy_v09:{...d.D4.legacy_v09,description:grow.description,status:'partial',evidence_ref:ref(grow.sources[0]),note:'확인된 원자만 추가. 나머지 성장 조작·모든 중첩/소비 규칙은 미확인.'},
  growth_operations:grow.ops.map((o,i)=>({id:'enrich_'+id+'_'+o.action+'_'+i,action:o.action,targets:o.targets,phases:o.phases,unit_id:'run',status:o.status,value:o.value,evidence_refs:o.sources.map(ref),limits:['보유·선택 변화이며 모든 장착·적용·효과 중첩을 확정하지 않음.'],
   results:(Array.isArray(o.result)?o.result:[o.result]).map((r,i)=>({type:Array.isArray(o.result)?['stat_change','available_actions_change'][i]:'composition_change',...fact(r)}))})),
  unresolved_actions:['acquire','replace','upgrade','remove_refine'].filter(a=>!grow.ops.some(o=>o.action===a)).map(action=>({action,status:'unknown',value:null,evidence_refs:[],limits:['이 행위의 적용·비용·결과를 독립적으로 확인하지 않음. 부재 주장이 아님.']})),configuration_context:(grow.context??[]).map(fact)};
 const prog=spec.D5,unknown={status:'unknown',value:null,evidence_refs:[],limits:['종료 원인별 소지품·재화·예외 전체는 미검수.']};
 d.D5={legacy_v09:{...d.D5.legacy_v09,description:prog.description,status:'partial',evidence_ref:ref(prog.sources[0]),note:'도전 단위, 진행과 보존을 분리. 조건별 손실표와 전체 영구 계승은 별도 미확인.'},
  challenge_units:[{id:'run',kind:'run',parent_unit_id:null,status:'confirmed',value:prog.unit,evidence_refs:prog.sources.map(ref),limits:['한 도전의 식별이며 모든 종료/저장/계승 규칙의 확인이 아님.']}],
  reset_events:[{id:'enrich_'+id+'_failure',trigger:'failure',unit_id:'run',lost_state:prog.death_loss?fact(prog.death_loss):unknown,retained_state:unknown},
   {id:'enrich_'+id+'_new_attempt',trigger:'new_attempt',unit_id:'run',lost_state:prog.new_layout?fact(prog.new_layout):unknown,retained_state:unknown}],
  persistent_state:prog.persistent.map((p,i)=>({id:'enrich_'+id+'_persist_'+i,kind:p.kind,from_unit_id:'run',to_unit_id:'run',state:fact(p.state),condition:fact(p.condition)})),
  progression:prog.progression.map((p,i)=>({id:'enrich_'+id+'_progress_'+i,kind:p.kind,unit_id:'run',targets:p.targets,condition:fact(p.condition),effect:fact(p.effect)})),unresolved:[unknown]};
 // D1/D3 and their core/preference evidence identity stay exactly the same.
 assert.deepEqual(d.D1,before.dimensions.D1);assert.deepEqual(d.D3,before.dimensions.D3);
 const fp='inputs/'+id+'.features.json',mp='inputs/'+id+'.mapping.json';save(fp,packet);
 const mapping=json(entry.mapping.document);mapping.feature_sha256=hash(bytes(prefix+fp));
 if(spec.D2){const row=mapping.reviews.find(r=>r.claims.some(c=>c.dimension==='D2'));assert(row);
  Object.assign(row,{scope:d.D2.scope,reviewer:{id:'codex',reference:authorization},claims:[{dimension:'D2',evidence_ref:d.D2.evidence_ref,scope:d.D2.scope,excerpt:d.D2.description}]});
  if(spec.activate_realtime)Object.assign(row,{id:'reuse_Q02_a',target:{kind:'bank_facet',question_id:'Q02',facet_id:'Q02_a'},disposition:'reuse_same_scope',semantic_text:base.input.bank.questions.find(q=>q.id==='Q02').facets.find(f=>f.id==='Q02_a').text,meaning_match:'same',scope_match:'same',basis:'documented_mechanic',reason:'기본 활성 전투·탐색에서 실시간 반응 범위만 연결. 조준·박자·전체 core·메뉴 정지로 확대하지 않음.'});
  else Object.assign(row,{id:[615120,1125240].includes(id)?'vr_prerequisite_contract_pending':'automatic_resolution_time_contract_pending',disposition:'not_expressible',meaning_match:'different',scope_match:'different',reason:[615120,1125240].includes(id)?'D2의 실시간 사실은 확인. 기존 E_X 조작 like와 E_REALTIME만으로 VR 장치/신체 수행/이동 편안함을 독립 확인할 수 없고 기존 엔진에 별도 관문을 표현할 계약이 없다. 안전한 새 계약 전까지 현행 시간 매핑 관문을 유지한다.':'준비·배치 선택과 자동 효과의 시간 구조를 E_TURN 전투 차례나 E_REALTIME 필수 반응으로 동일시할 수 없다.',semantic_text:d.D2.description});
 }
 save(mp,mapping);additions.push({appid:id,features:pin(prefix+fp),mapping:pin(prefix+mp)});
 changes.push({appid:id,name:g.name,before,after:g,old_features:entry.features,new_features:pin(prefix+fp),old_mapping:entry.mapping,new_mapping:pin(prefix+mp),D2_runtime_activated:Boolean(spec.activate_realtime),D2_comparison_only:Boolean(spec.comparison_realtime)});
}
save('changes.json',{holdout_overlap:'not_checked',games:changes});
const children=[];for(const a of additions)children.push(await loadIsolatedDevelopmentExperiment({experiment:{id:releaseId+'/'+a.appid,appid:a.appid,authorization_reference:authorization,dataset_role:'development_experiment_only',holdout_overlap:'not_checked'},featureBytes:bytes(a.features.document),mappingBytes:bytes(a.mapping.document),featureDocument:a.features.document,mappingDocument:a.mapping.document,baseFeatures:base.features,baseReviewedVersion:2}));
const input=combineIsolatedDevelopmentExperiments(children,{id:releaseId,authorizationReference:authorization,baseFeatures:base.features,controlQuestions:json(old.expansion.control_questions.document)}),features=admittedFeatures(input.bank),groups=json(old.groups.document);
groups.runtime_sha256=hash(features);groups.catalog_input_sha256=input.input.input_sha256;save('inputs/activity-registry.json',groups);
const registry=validateIsolatedActivityGroups(groups,{bank:input.bank,features,featureInput:{feature_set:'isolated_reviewed',version:2,runtime_sha256:hash(features)}});
save('release.json',{...old,id:releaseId,groups:pin(prefix+'inputs/activity-registry.json'),expansion:{...old.expansion,id:releaseId,authorization_reference:authorization,additions},fingerprints:{catalog:input.input.input_sha256,features:hash(features),groups:registry.fingerprint,group_schema:registry.schema_version,question_registry:hash(loadExperienceQuestions(input.bank,{version:2})),web_input:hash({input:input.input.input_sha256,features})}});
const index=json('recommender-mvp/development-expansion-stage3-2026-12-02/release-index.json');index.releases.push({id:releaseId,...pin(prefix+'release.json')});save('release-index.json',index);
sourceCheck();console.log(JSON.stringify({release:releaseId,changed_packets:changes.length,unchanged_question_contract:old.fingerprints.question_registry===hash(loadExperienceQuestions(input.bank,{version:2})),holdout_overlap:'not_checked'}));
