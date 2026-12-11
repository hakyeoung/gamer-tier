import {readFileSync,writeFileSync} from 'node:fs';
const here=new URL('./',import.meta.url),j=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
const data=j('comparison-input.json'),rankings=j('rankings.json'),labels=data.definitions.labels;
const esc=s=>String(s??'').replace(/\|/g,' / ').replace(/\n/g,' '),label=k=>labels[k]??k;
let md='# 30게임의 데이터 세밀함과 비교 범위\n\nC/P/U는 이 설계용 사전으로 투영한 native 비교 key의 confirmed/partial/unknown이다. 관계 전용 bridge는 노드 특징에 합치지 않고 별도 열로 표시한다. 전체 구조화 상태 수는 하위 result·condition 등의 상태 레코드 수이며 독립 경험 개수가 아니다. 미등록은 기능 부재가 아니다.\n\n';
md+='|게임|D1/D2/D3/D4/D5/D6A/D6B|상태 레코드 C/P/U|D4 연산|D5 진행/유지|전용 D1|raw 투영행|비교 key C/P/U|native 사전 미등록|직접 검수 관계|\n|---|---|---|---|---|---|---|---|---|---|\n';
for(const g of data.games)md+=`|${esc(g.name)}|${Object.values(g.dimension_statuses).join('/')}|${Object.values(g.structured_status_records).join('/')}|${g.D4_operations}|${g.D5_progression}/${g.D5_persistent}|${g.dedicated_control_questions.length}|${g.raw_projection_rows}|${g.comparison_keys_confirmed.length}/${g.comparison_keys_partial.length}/${g.comparison_keys_unknown.length}|${g.comparison_keys_unassessed.length}|${g.edge_scoped_links.join(', ')||'없음'}|\n`;
md+='\n## 정확히 센 native key\n\n';for(const g of data.games)md+=`### ${g.name}\n\n- confirmed: ${g.comparison_keys_confirmed.map(esc).join('; ')||'없음'}\n- partial: ${g.comparison_keys_partial.map(esc).join('; ')||'없음'}\n- explicit unknown: ${g.comparison_keys_unknown.map(esc).join('; ')||'없음'}\n- 전용 조작(게임 간 자동 공통화 안 함): ${g.dedicated_control_questions.join(', ')||'없음'}\n\n`;
writeFileSync(new URL('INVENTORY.md',here),md);
md='# 대표 참고 게임의 초기 특징 비교 예시\n\n각 조건의 N에서 보유는 없음, 참고 R은 제외했다. 숫자는 설계용 공통 특징 산술 진단이며 추천 충분 판정/사용자 만족의 측정이 아니다. 실제 질문 경로 실행은 0회다. S1과 S2의 dense rank는 동점에 같은 순위를 주며, order는 고정 seed 해시로만 동점을 풀어 읽기 위한 순서다. S2의 D1~D3/core certificate는 중요도 가설의 proxy이며 보조 국면이 실제로 덜 재미있다는 의미가 아니다.\n\n표에는 partial key와 미등록/unknown 비교 건수를 표시한다. 각 후보의 미확인 key 이름·상태·기록된 parameter 차이는 [rankings.json](rankings.json)의 cases[].candidates[].comparisons에 모두 보존했다. 여러 참고에서 반복된 미확인 key는 비교 건수에 각각 포함되며 고유 특징 누락률이 아니다. 전용 조작과 30게임의 전체 비교 상태는 [INVENTORY](INVENTORY.md)에 있다.\n\n';
for(const s of rankings.cases){md+=`## ${s.id}\n\n참고 R=[${s.references.join(', ')}], N=${s.N.length}. S0 최초 표시: ${s.S0.first_displayed_question}; 아직 답하지 않은 초기 Fine 대안: ${s.S0.first_fine_alternative}. S0는 게임 순위를 제공하지 않는다.\n\n|신규 후보|일치 특징|S1 공통 수·동률 순위|S2 중요도/범위 proxy (K,F)·동률 순위|partial 지원 key|미등록/unknown 비교 건수|순위 이유|\n|---|---|---|---|---|---|---|\n`;
 for(const c of [...s.candidates].sort((a,b)=>a.S1_order-b.S1_order))md+=`|${esc(c.name)}|${c.matched.map(m=>esc(label(m.key))).join('; ')||'확인된 공통 단위 없음'}|${c.common_count} · ${c.S1_dense_rank}|(${c.S2_tuple.join(',')}) · ${c.S2_dense_rank}|${[...new Set(c.partial_matches.map(m=>m.key))].map(esc).join('; ')||'없음'}|${c.unassessed.length}|${c.common_count?'중복 제거한 C '+c.common_count+'개. '+(c.S1_dense_rank!==c.S2_dense_rank?'S2의 core/기록 계열 가설로 순위 분리.':'S1/S2 순위 유지.'):'현재 사전에서 공통 근거 미확인. 제외하지 않음.'}|\n`;
 md+='\n';
}
writeFileSync(new URL('INITIAL-RANKINGS.md',here),md);
const changed=rankings.cases.map(s=>{let inversions=0,tieSplits=0;for(let i=0;i<s.candidates.length;i++)for(let k=i+1;k<s.candidates.length;k++){const a=s.candidates[i],b=s.candidates[k],d1=Math.sign(a.common_count-b.common_count),d2=Math.sign((a.S2_tuple[0]-b.S2_tuple[0])||(a.S2_tuple[1]-b.S2_tuple[1]));if(d1&&d2&&d1!==d2)inversions++;if(!d1&&d2)tieSplits++;}return {case:s.id,candidates:s.candidates.length,dense_rank_changed:s.candidates.filter(c=>c.S1_dense_rank!==c.S2_dense_rank).length,strict_pair_order_inversions:inversions,S1_tied_pairs_split:tieSplits,
 family_cap_alone_changed:s.candidates.filter(c=>c.common_count!==c.cap_only_count).length,
 zero_count:s.candidates.filter(c=>c.common_count===0).length,partial_positive:s.candidates.filter(c=>c.partial_matches.length).length};});
md='# 중복·세밀함·복수 참고 민감도\n\n## 대표 범위의 S1/S2 차이\n\n|조건|N|엄격한 쌍 순서 역전|S1 동률 쌍 분리|dense 순위 숫자 변화|family cap만으로 공통 수 변화|S1 0개 후보|partial 지원 일치 있는 후보|\n|---|---|---|---|---|---|---|---|\n';
for(const r of changed)md+=`|${r.case}|${r.candidates}|${r.strict_pair_order_inversions}|${r.S1_tied_pairs_split}|${r.dense_rank_changed}|${r.family_cap_alone_changed}|${r.zero_count}|${r.partial_positive}|\n`;
md+='\n대표 9조건에서 엄격한 쌍 순서 역전은 전부 0이다. S2는 일부 S1 동률만 나눴다. dense rank 숫자 변화에는 앞 동률이 나뉘어 뒤의 0점 후보 순위 숫자까지 밀린 것이 포함된다. 예를 들어 DD의 27행 변화가 27개 후보의 실질적 재정렬을 뜻하지 않는다. 중요도 가설의 영향이며 효용 개선이 아니다. cap-only로 수가 바뀐 후보도 전부 0이다. 이 보정을 기본에 넣을 실증 근거가 부족하다.\n\n';
const dup=j('duplication-analysis.json');
for(const [name,p]of [['DD–ITB',dup.DD_ITB],['Brotato–群侠传',dup.Brotato_Qunxia]]){
 md+=`## ${name} 중복 근거\n\n최종 공통 key ${p.count}개. 아래 proof row 수는 양쪽 출처 행의 합이며 공통 특징 수와 단위가 다르다.\n\n|특징|proof rows|출처|\n|---|---|---|\n`;
 for(const m of p.matches)md+=`|${esc(label(m.key))}|${m.sources.length}|${m.sources.map(r=>esc(r.locator??r.relation_id??r.origin)).join('; ')}|\n`;
}
md+='\n## 15개 관계 밖에서도 비교된 정형 타입\n\n이는 동일한 정형 분류라는 좁은 사실이며 새 B형 경험 연결의 확정이 아니다. 재화·내용·규칙·재미의 동일성을 뜻하지 않는다.\n\n|게임 A|게임 B|정확히 같은 정형 key|\n|---|---|---|\n';
const name=id=>data.games.find(g=>g.appid===id).name;
for(const e of dup.native_shared_examples)md+=`|${name(e.a)}|${name(e.b)}|${e.keys.map(esc).join('; ')}|\n`;
for(const s of rankings.cases.filter(s=>s.references.length>1)){
 md+=`\n## 복수 참고 ${s.id}\n\n|후보|합산|최대 한 참고|2개 이상 반복|전 참고 교집합|중복 제거 union(기본 S1)|\n|---|---|---|---|---|---|\n`;
 for(const c of [...s.candidates].sort((a,b)=>a.S1_order-b.S1_order))md+=`|${c.name}|${c.sum_reference_counts}|${c.max_reference_count}|${c.repeated_count}|${c.intersection_count}|${c.common_count}|\n`;
}
writeFileSync(new URL('SENSITIVITY.md',here),md);
const totals={native_keys:data.allKeys.length,projected_rows:data.rows.length,scoped_bridges:data.bridges.length,rank_cases:rankings.cases.length,
 total_candidate_rows:rankings.cases.reduce((n,s)=>n+s.candidates.length,0),all_pair_count:rankings.all_pair_count,changes:changed,
 max_confirmed_records:Math.max(...data.games.map(g=>g.structured_status_records.confirmed)),max_confirmed_comparison_keys:Math.max(...data.games.map(g=>g.comparison_keys_confirmed.length)),
 complete_counting_unit_definitions_frozen_before_rank:true,adaptive_trials_executed:0};
writeFileSync(new URL('summary.json',here),JSON.stringify(totals,null,2)+'\n');
console.log(JSON.stringify(totals,null,2));
