import {writeFileSync} from 'node:fs';
import {read,save,hash,checkLock,here} from './common.mjs';
checkLock();
const input=read('profiles.json'),routes=read('results.json').routes,sensitivity=read('sensitivity.json').routes;
const names=new Map(input.profiles[0].answers.games.map(g=>[g.appid,g.name]));
const mean=a=>a.length?+(a.reduce((x,y)=>x+y,0)/a.length).toFixed(2):null;
const known=v=>v!==null&&v!=='unknown'&&v!=='uncertain';
const evidenceKey=row=>{const v=structuredClone(row);if(v.response_provenance)delete v.response_provenance.revision;return hash(v);};
const complete=r=>r.coverage.decision_status!=='insufficient'&&r.coverage.decision_status!=='not_candidate';
function groups(rs){const out=[];for(const topic of ['estate','environment'])for(const condition of ['K0','K1'])for(const arm of ['A','B','C']){
 const g=rs.filter(r=>r.topic===topic&&r.condition===condition&&r.arm===arm);
 out.push({topic,condition,arm,n:g.length,recall_recorded:g.filter(r=>r.recall).length,recall_valence_known:g.filter(r=>['like','avoid','neutral'].includes(r.recall?.response)).length,
  target_question_exposed:g.filter(r=>r.coverage.first_target_question!==null).length,target_specific_exposed:g.filter(r=>r.coverage.first_target_specific_question!==null).length,
  target_first_positions:g.map(r=>r.coverage.first_target_question),target_specific_positions:g.map(r=>r.coverage.first_target_specific_question),
  target_core_positions:g.map(r=>r.coverage.core_position),target_control_positions:g.map(r=>r.coverage.control_position),
  core_exposed:g.filter(r=>r.coverage.core_exposed).length,core_known:g.filter(r=>r.coverage.core_known).length,
  control_exposed:g.filter(r=>r.coverage.control_exposed).length,control_known:g.filter(r=>known(r.coverage.control_response)).length,
  decisions_complete:g.filter(complete).length,complete_at:g.map(r=>r.coverage.decision_complete_at),all_requirements_at:g.map(r=>r.coverage.all_requirements_resolved_at),
  target_statuses:Object.fromEntries(['supported','caution','insufficient','conflict'].map(s=>[s,g.filter(r=>r.coverage.decision_status===s).length])),
  mean_questions:mean(g.map(r=>r.exposures)),mean_target_remaining_blockers:mean(g.map(r=>r.coverage.target_remaining_blockers.length)),
  mean_non_target_supported:mean(g.map(r=>r.coverage.non_target_supported.length)),
  mean_target_positive:mean(g.map(r=>r.coverage.target_positive_count)),mean_target_concerns:mean(g.map(r=>r.coverage.target_concern_count))});
 }return out;}
function compare(rs){const comparisons=[];for(const p of input.profiles){const set=rs.filter(r=>r.profile_id===p.id),a=set.find(r=>r.arm==='A');for(const arm of ['B','C']){
 const r=set.find(r=>r.arm===arm),asked=new Set(r.steps.map(s=>s.key)),askedA=new Set(a.steps.map(s=>s.key));
 const lost=a.steps.filter(s=>!asked.has(s.key)),added=r.steps.filter(s=>!askedA.has(s.key));
 const evidence=[];for(const old of a.games.filter(g=>g.appid!==p.topic.target)){const current=r.games.find(g=>g.appid===old.appid),now=new Set(current.positive.map(evidenceKey));
  const oldPositive=new Set(old.positive.map(evidenceKey));evidence.push({appid:old.appid,lost_positive:old.positive.filter(v=>!now.has(evidenceKey(v))),added_positive:current.positive.filter(v=>!oldPositive.has(evidenceKey(v))),
   before_status:old.status,after_status:current.status,before_blockers:old.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id),after_blockers:current.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id)});
 }
 comparisons.push({profile_id:p.id,topic:p.topic.id,condition:p.condition,persona:p.persona,arm,
  lost_question_keys:lost.map(s=>s.key),added_question_keys:added.map(s=>s.key),
  lost_non_target_direct_core:lost.filter(s=>s.kind==='core_experience'&&s.question.appid!==p.topic.target).map(s=>s.question.appid),
  lost_non_target_specific_controls:lost.filter(s=>s.kind==='experience'&&s.question.id.startsWith('E_X')&&s.question.id!==p.topic.control).map(s=>({key:s.key,appids:s.actual_judgment_targets})),
  non_target_evidence_changes:evidence.filter(g=>g.lost_positive.length||g.added_positive.length||hash(g.before_blockers)!==hash(g.after_blockers)||g.before_status!==g.after_status),
  lost_non_target_supported:a.coverage.non_target_supported.filter(id=>!r.coverage.non_target_supported.includes(id)),
  gained_non_target_supported:r.coverage.non_target_supported.filter(id=>!a.coverage.non_target_supported.includes(id)),
  target_delta:{before_status:a.coverage.decision_status,after_status:r.coverage.decision_status,before_core:a.coverage.core_response,after_core:r.coverage.core_response,
   before_control:a.coverage.control_response,after_control:r.coverage.control_response,before_positive:a.coverage.target_positive_count,after_positive:r.coverage.target_positive_count,
   before_first:a.coverage.first_target_specific_question,after_first:r.coverage.first_target_specific_question},
  policy_changed_questions:r.coverage.policy_changed_questions});
 }}return comparisons;}
const summary={holdout_overlap:'not_checked',primary_routes:routes.length,sensitivity_routes:sensitivity.length,
 primary_groups:groups(routes),matched_order_groups:groups(sensitivity),paired_comparisons:compare(routes),matched_order_comparisons:compare(sensitivity),
 recall_engine_changes:routes.filter(r=>!r.recall_engine_isolation).length,inferred_target_core:routes.filter(r=>!r.no_inferred_target_core).length,
 memory_states:routes.filter(r=>r.arm==='B').map(r=>({profile_id:r.profile_id,...r.recall})),
 judgment_complete_definition:'Final status supported/caution/conflict, reported separately from all mandatory blockers resolved; no actual satisfaction claim.'};
save('summary.json',summary);
let md='# A/B/C 실제 72경로 결과\n\n한 셀은 같은 주제·조건의 6프로필이다. 관련 후보 일반 질문(E_REALTIME 등)과 게임 전용 질문(core/전용 D1)을 구분한다. 판단 완료는 supported/caution/conflict이며, 필수 공백 전부 해소와는 별개다.\n\n';
md+='|주제|조건|방식|회상 기록/방향 확인|일반 포함 후보 질문|후보 전용 질문|core 노출/알려짐|D1 노출/알려짐|판단 완료|목표 S/C/I/X|평균 문항|평균 비목표 supported|\n|---|---|---|---|---|---|---|---|---|---|---|---|\n';
for(const g of summary.primary_groups)md+=`|${g.topic}|${g.condition}|${g.arm}|${g.recall_recorded}/${g.recall_valence_known}|${g.target_question_exposed}/6|${g.target_specific_exposed}/6|${g.core_exposed}/${g.core_known}|${g.control_exposed}/${g.control_known}|${g.decisions_complete}/6|${Object.values(g.target_statuses).join('/')}|${g.mean_questions}|${g.mean_non_target_supported}|\n`;
md+='\n## 각 프로필의 최초 순번·실제 판정·기회비용\n\n|프로필|방식|최초 관련/전용|core 순번·답|D1 순번·답|목표 상태·완료 순번|필수 공백 전부 해소|사용 문항|A 대비 잃은 다른 supported|\n|---|---|---|---|---|---|---|---|---|\n';
for(const r of routes){const c=summary.paired_comparisons.find(c=>c.profile_id===r.profile_id&&c.arm===r.arm),v=r.coverage;
 md+=`|${r.profile_id}|${r.arm}|${v.first_target_question??'—'}/${v.first_target_specific_question??'—'}|${v.core_position??'—'} · ${v.core_response??'미노출'}|${v.control_position??'—'} · ${v.control_response??'미노출'}|${v.decision_status} · ${v.decision_complete_at??'—'}|${v.all_requirements_resolved_at??'—'}|${r.exposures}|${c?.lost_non_target_supported.map(id=>names.get(id)).join(', ')||'없음'}|\n`;
}
md+='\n## 후속 순서 고정 민감도 비교(별도 72경로)\n\nB/C 모두 회상 값과 관계없이 같은 목표의 남은 필수 질문을 우선한다. 이 결과를 기본 72경로에 섞지 않는다.\n\n|주제|조건|방식|core 노출/알려짐|D1 노출|판단 완료|목표 S/C/I/X|평균 비목표 supported|\n|---|---|---|---|---|---|---|---|\n';
for(const g of summary.matched_order_groups)md+=`|${g.topic}|${g.condition}|${g.arm}|${g.core_exposed}/${g.core_known}|${g.control_exposed}|${g.decisions_complete}/6|${Object.values(g.target_statuses).join('/')}|${g.mean_non_target_supported}|\n`;
writeFileSync(new URL('RESULTS.md',here),md);
md='# 72경로의 실제 질문·답변·판단 대상\n\n본문은 질문 노출 순서다. 각 단계 전후의 모든 후보 공백·목표 판단·실제 프롬프트와 전체 추천 근거는 [results.json](results.json)에 있다. 회상 단서는 엔진 판단 대상이 없으며 별도 1문항으로 센다.\n\n';
for(const r of routes){md+=`## ${r.profile_id} / ${r.arm}\n\n개입 자리 ${r.intervention_position}, 목표 ${r.coverage.decision_status}, 최종 표시 ${JSON.stringify(r.display)}.\n\n|순서|질문 키|답변|실제 판단 대상|선택 규칙|해소/새 필수 공백 수|\n|---|---|---|---|---|---|\n`;
 for(const s of r.steps)md+=`|${s.position}|${s.key}|${s.answers.join(', ')}|${s.actual_judgment_targets.map(id=>names.get(id)).join(', ')||'없음'}|${s.selection_rule}${s.policy_changed_question?' · Fine와 다름':''}|${s.resolved.length}/${s.new_blockers.length}|\n`;
 md+='\n';
}
writeFileSync(new URL('PATHS.md',here),md);
console.log(JSON.stringify({groups:summary.primary_groups,matched:summary.matched_order_groups,opportunity:summary.paired_comparisons.map(c=>({profile:c.profile_id,arm:c.arm,lost:c.lost_non_target_supported,core:c.lost_non_target_direct_core}))},null,2));
