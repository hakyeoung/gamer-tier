import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {oldIds,decisions,newPairs,usage} from './decisions.mjs';
const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
const read=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
const snapshot=read('source-snapshot.json'),base=read('baseline-matrix.json'),games=new Map(snapshot.games.map(g=>[g.appid,g]));
const newIds=[337320,615120,1125240,1970030,2097230,3383040,4914600];
assert.deepEqual(new Set([...oldIds,...newIds]),new Set(games.keys()));
assert.equal(new Set([...oldIds,...newIds]).size,30);
const norm=v=>v.legacy_v09??v;
const key=(a,b)=>[a,b].sort((a,b)=>a-b).join('/');
const refs=id=>Object.entries(games.get(id).dimension_documents).map(([dimension,document])=>({document,locator:`games[appid=${id}].dimensions.${dimension}`,evidence_ref:norm(games.get(id).dimensions[dimension]).evidence_ref,dimension}));
const facts=id=>Object.fromEntries(Object.entries(games.get(id).dimensions).map(([d,v])=>[d,{...norm(v),document:games.get(id).dimension_documents[d]}]));
const labels={D:'구체 접점 미확립·차이 큼',U:'미확인·추가 특징 검수 필요',S:'기존 공유 질문의 좁은 범위만 활용',P:'B형 한정 경험 확정'};
function pair(a,b,decision,partition){
 const split=decision.indexOf('|'),code=decision.slice(0,split),reason=decision.slice(split+1);
 assert(labels[code]);
 return {pair_id:key(a,b),partition,source:a,source_name:games.get(a).name,target:b,target_name:games.get(b).name,
  status_code:code,status:labels[code],reason,source_facts:facts(a),target_facts:facts(b),
  evidence_refs:[...refs(a),...refs(b)],relation_ids:base.rows.filter(({current:r})=>r.target&&key(r.source,r.target)===key(a,b)).map(r=>r.id),
  method:'document_comparison',played_or_video_observed:false,automatic_preference_transfer:false,
  limit:'이 판정은 명시된 국면의 문서 선별이다. D는 공통점 부재의 증명이 아니며, U는 feature absence가 아니다. 넓은 실시간/성장/배치만으로 A/B를 추가하지 않는다.'};
}
const pairs=[];
for(const id of newIds){assert.equal(decisions[id].length,23);oldIds.forEach((old,i)=>pairs.push(pair(id,old,decisions[id][i],'new_to_old')));}
for(const [a,b,d] of newPairs)pairs.push(pair(a,b,d,'new_to_new'));
assert.equal(pairs.length,182);assert.equal(new Set(pairs.map(p=>p.pair_id)).size,182);
assert.equal(pairs.filter(p=>p.partition==='new_to_old').length,161);
assert.equal(pairs.filter(p=>p.partition==='new_to_new').length,21);
const rows=structuredClone(base.rows);
const reviewed={
 'prior-8':{
  element:'물질의 화재·감전 반응을 관찰하고 환경을 변형·활용해 생존한다',
  target_element:'가스에 불을 붙이거나 웅덩이를 감전시켜 적을 제거한다',
  common:'환경의 화재·감전 반응을 위험 또는 적 제거 수단으로 다루고 대응을 바꾸는 경험',
  difference:'Noita의 폭넓은 물질·지형 시뮬레이션과 Beatdown의 명시된 가스/웅덩이 반응은 범위가 다르다. 모든 물질 전파·직접 이동·자동 콤보 선호는 공유하지 않는다.'},
 'prior-16':{
  element:'횡스크롤 전투·탐험에서 무기/액티브를 장착·교체하여 사용할 공격 수단을 바꾼다',
  target_element:'횡스크롤 전투 중 감정을 바꾸어 방어막·근접 공격 등 사용할 능력을 바꾼다',
  common:'전투에 사용할 수단을 선택하고 그 선택이 실제 사용 가능한 공격/능력에 반영되는 경험',
  difference:'장비 획득·교체와 즉시 감정 전환은 선택 시점·제약이 다르다. 점프·구르기·플랫폼·감정 세트 수집은 공통으로 확정하지 않는다.'}
};
for(const r of rows){
 r.stage2_current=structuredClone(r.current);
 if(reviewed[r.id]){
  r.current={...r.current,...reviewed[r.id],status:'새로운 선호 질문 또는 응답 계약 필요',both_scoped_elements_reviewed:true,
   evidence_refs:[...refs(r.current.source),...refs(r.current.target)]};
  r.review_history.push({on:'2026-12-03',method:'local_document_comparison',previous_status:r.stage2_current.status,result:r.current.status,
   reason:'3차 확장 D1/D3의 명시된 행동·효과와 기존 게임의 검수된 차원/원자 기록 대조. 기존 보류 관계를 좁게 확정; 신규 관계 생성 아님.'});
 }
 r.analysis_2026_12_03=usage[r.id]??['보류·차이 또는 상대 부족','기존 검토 상태를 보존한다. 182쌍 원장의 해당 쌍이 있으면 함께 참조.','확정 수에 포함하지 않음.'];
 r.origin=reviewed[r.id]?'기존 보류 재검수':'기존 이력 보존';
}
const positive=r=>r.current.both_scoped_elements_reviewed&&['현재 질문 및 추천 계약으로 활용 가능','새로운 선호 질문 또는 응답 계약 필요'].includes(r.current.status);
const prior=base.rows.filter(positive),positives=rows.filter(positive);
assert.equal(prior.length,13);assert.equal(positives.length,15);
const logical=positives.map(r=>key(r.current.source,r.current.target)+'|'+r.current.type+'|'+r.id);
assert.equal(new Set(logical).size,positives.length);
assert.equal(new Set(positives.map(r=>key(r.current.source,r.current.target)+'|'+r.current.type)).size,positives.length);
const count=rs=>({A:rs.filter(r=>r.current.type==='A').length,B:rs.filter(r=>r.current.type==='B').length,element_links:rs.length,unique_game_pairs:new Set(rs.map(r=>key(r.current.source,r.current.target))).size});
const summary={date:'2026-12-03',release:snapshot.release,holdout_overlap:'not_checked',method:'document_comparison_only',old_23_reused:true,
 screening:{new_to_old:161,new_to_new:21,total:182,by_status:Object.fromEntries(Object.keys(labels).map(k=>[k,pairs.filter(p=>p.status_code===k).length]))},
 baseline:count(prior),revalidated:{A:0,B:2,ids:Object.keys(reviewed)},novel_confirmed_relations:{A:0,B:0},cumulative:count(positives),
 actual_policy_changes:0,new_recommendation_experiments:0,prior_sessions_read:20,
 limitations:['기존 23게임의 253쌍 전수를 재검수하지 않음; 기존 행·검수 결과 재사용.','공통 행동의 문서 타당성만 평가; 실제 재미·선호 전달·추천 효용 미측정.','과거 A형 분류를 보존; 조작/턴의 좁은 재사용이 상대 전체 core like를 뜻하지 않음.']};
save('pair-screening.json',{...summary,pairs});
save('experience-matrix.json',{...summary,rows});save('summary.json',summary);
const esc=s=>String(s??'').replace(/\|/g,' / ').replace(/\n/g,' ');
const link=(p,label=p)=>`[${label}](../../${p})`;
let md='# 누적 경험 연결 매트릭스 — 30게임\n\n2026-12-03 · 문서 기반 비교 · holdout_overlap=not_checked\n\n';
md+='기존 A 5 / B 8을 보존하고 보류 관계 2건을 B형으로 재검수했다. 누적 A 5 / B 10, 총 15개 요소 연결(14개 고유 게임 쌍)이다. 신규 고유 관계 확정은 0건이다. ITB–Cartapli의 A형 핵심 턴 전투와 B형 위치 개입은 서로 다른 요소이며 한 쌍을 두 쌍으로 집계하지 않는다.\n\n';
md+='A형은 과거의 핵심 플레이 유사 분류를 계승했다. B형은 핵심 전체가 다른 게임 사이에서 확인한 한정 행동·판단·결과의 접점이다. 어느 형도 전체 core 선호 전달을 허용하지 않는다. ready였던 행도 아래 활용 열에서 이동/시간과 구매/배치를 나눠 평가했다.\n\n';
md+='## 확정 연결\n\n|이력·형|게임 A|구체적인 경험 A|게임 B|구체적인 경험 B|공통점|중요한 차이|검수 근거|활용 가능성|\n|---|---|---|---|---|---|---|---|---|\n';
for(const r of positives){const c=r.current,u=r.analysis_2026_12_03;md+=`|${r.id} · ${c.type} · ${r.origin}|${esc(c.source_name)}|${esc(c.element)}|${esc(c.target_name)}|${esc(c.target_element)}|${esc(c.common)}|${esc(c.difference)}|${[...new Set([...Object.values(games.get(c.source).dimension_documents),...Object.values(games.get(c.target).dimension_documents)])].map(p=>link(p,p.split('/').slice(-1)[0])).join(' · ')}; ${r.id}|${u.map(esc).join(' / ')}|\n`;}
md+='\n## 보류·차이·미연결 이력\n\n';
md+='기존 31행의 원문·2차 시점 current·재검수 이력은 [JSON](experience-matrix.json)에 보존했다. 양성만 추려 보류 항목을 삭제하지 않았다.\n\n|ID|게임 쌍|상태|중요한 차이/남은 근거|\n|---|---|---|---|\n';
for(const r of rows.filter(r=>!positive(r))){const c=r.current;md+=`|${r.id}|${esc(c.source_name)} ↔ ${esc(c.target_name??'상대 미확인')}|${esc(c.status)}|${esc(c.difference)}|\n`;}
md+='\n[182쌍 원장](PAIR-SCREENING.md)과 [정확한 출처·차원·상태](source-snapshot.json)를 함께 본다. 기존 23게임 전체의 모든 새 연결을 재발견하는 전수 조사가 아니며, 마지막 7게임을 포함한 누적 보완이다.\n';
writeFileSync(new URL('EXPERIENCE-MATRIX.md',here),md);
md='# 마지막 7게임이 포함된 182쌍 비교 원장\n\n161쌍(7×23) + 21쌍(7C2). 모든 행에 양쪽 실제 D1~D6 문서와 상태를 [JSON](pair-screening.json)에 저장했다. 아래 판단은 해당 국면에서 입증한 접점의 범위이며 기능 부재나 실제 플레이 검증이 아니다. S는 기존 질문의 좁은 범위를 공유할 뿐 새로운 A/B 관계가 아니다.\n\n';
for(const id of newIds){md+=`## ${games.get(id).name}\n\n|상대|상태|비교 판단|기존 관계|\n|---|---|---|---|\n`;for(const p of pairs.filter(p=>p.source===id&&p.partition==='new_to_old'))md+=`|${esc(p.target_name)}|${p.status_code}|${esc(p.reason)}|${p.relation_ids.join(', ')}|\n`;md+='\n';}
md+='## 신규 7게임 상호 21쌍\n\n|게임 A|게임 B|상태|비교 판단|\n|---|---|---|---|\n';
for(const p of pairs.filter(p=>p.partition==='new_to_new'))md+=`|${esc(p.source_name)}|${esc(p.target_name)}|${p.status_code}|${esc(p.reason)}|\n`;
md+='\n기호: P=한정 B형 확정; U=미확인/추가 검수; D=구체 접점 미확립·차이 큼; S=기존 공유 질문만 활용.\n';
writeFileSync(new URL('PAIR-SCREENING.md',here),md);
// Final check is read-only against exact, previously read source files.
const integrity=read('source-integrity.json');
const checks=integrity.files.map(p=>({...p,unchanged:createHash('sha256').update(readFileSync(new URL(p.document,root))).digest('hex')===p.sha256}));
assert(checks.every(p=>p.unchanged));
save('verification.json',{date:'2026-12-03',checks:{approved_games:games.size,pair_count:182,new_to_old:161,new_to_new:21,unique_pairs:182,
 baseline_positive_preserved:prior.every(p=>positives.some(r=>r.id===p.id&&JSON.stringify(r.stage2_current)===JSON.stringify(p.current))),
 original_rows_preserved:rows.every((r,i)=>JSON.stringify(r.original)===JSON.stringify(base.rows[i].original)),all_source_hashes_unchanged:checks.every(p=>p.unchanged),
 no_foreign_game_ids:pairs.every(p=>games.has(p.source)&&games.has(p.target)),prior_session_count:read('prior-session-audit.json').session_count},
 source_files_checked:checks.length,source_checks:checks,holdout_overlap:'not_checked',new_policy_or_response_contract_implemented:false,
 recommendation_experiment_executed:false,limit:'Artifact integrity checks only; historical runtime/browser tests were not rerun.'});
console.log(JSON.stringify(summary,null,2));
