import {readFileSync,writeFileSync} from 'node:fs';
import {hash} from '../experience-value-trial-2026-12-03/common.mjs';
const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
const j=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
const data=j('traces.json'),esc=s=>String(s??'').replace(/\|/g,' / ').replace(/\n/g,' ');
const summary={holdout_overlap:'not_checked',trace_count:data.traces.length,question_exposures:data.traces.reduce((n,t)=>n+t.steps.length,0),
 cases:data.traces.map(t=>({id:t.id,legacy:t.legacy,N:t.N.length,questions:t.steps.length,first_fine:t.steps.find(s=>s.kind!=='activity_group')?.key,
  status_counts:Object.fromEntries(['supported','caution','insufficient','conflict'].map(s=>[s,t.final.games.filter(g=>g.status===s).length])),
  core_order:t.steps.filter(s=>s.kind==='core_experience').map(s=>({position:s.position,appid:s.actual_judgment_targets[0]})),
  unknown_answers:t.steps.filter(s=>s.answers.some(a=>['unknown','uncertain'].includes(a))).length,
  exact_historical_replay:t.expected_replay_equal})),
 first_decisive_counts:{},selected_core_counts:{},question_utilities:[],tie_examples:[],unavailable_paths:[]};
for(const t of data.traces)for(const s of t.steps){
 if(s.decisive_vs_alternatives[0]){const label=s.decisive_vs_alternatives[0].label;summary.first_decisive_counts[label]=(summary.first_decisive_counts[label]??0)+1;}
 if(s.kind==='core_experience'){const id=s.actual_judgment_targets[0];summary.selected_core_counts[id]=(summary.selected_core_counts[id]??0)+1;}
 summary.question_utilities.push({case:t.id,position:s.position,key:s.key,kind:s.kind,answers:s.answers,judgment_targets:s.actual_judgment_targets.length,
  resolved_blocking:s.resolved.length,new_blocking:s.new_blockers.length,positive_delta:s.positive_delta,concern_delta:s.concern_delta,
  directly_completed:s.newly_completed,unresolved_after:s.after.games.reduce((n,g)=>n+g.blocking.length,0)});
 const candidates=s.ranked_candidates;
 for(let i=0;i<candidates.length;i++)for(let k=i+1;k<candidates.length;k++)if(hash(candidates[i].priority)===hash(candidates[k].priority)){
  if(summary.tie_examples.length<30)summary.tie_examples.push({case:t.id,position:s.position,left:candidates[i].key,right:candidates[k].key,vector:candidates[i].priority,locale_result:candidates[i].key.localeCompare(candidates[k].key,'en')});
 }
 if(s.stages.policy.deferred_paths.length)summary.unavailable_paths.push({case:t.id,position:s.position,paths:s.stages.policy.deferred_paths});
}
const sharedNoInformation=summary.question_utilities.filter(q=>q.kind==='experience'&&q.answers.includes('unknown')&&q.resolved_blocking===0);
summary.unknown_shared_no_blocking_resolved=sharedNoInformation.length;
summary.legacy_not_now_vs_unknown_same_keys=hash(data.traces.find(t=>t.id==='legacy-not_now').steps.map(s=>s.key))===hash(data.traces.find(t=>t.id==='legacy-unknown').steps.map(s=>s.key));
writeFileSync(new URL('summary.json',here),JSON.stringify(summary,null,2)+'\n');
let md='# 대표 경로와 실제 우선순위\n\n12개 현행/레거시 관찰 경로, 총 144노출이다. 새 후보 탐색 정책은 구현하지 않았다. 저장된 5경로를 정확히 재생했고 나머지는 명시된 기존 고정 응답 규칙의 진단이다. 모든 시점의 N·사용자 응답·후보별 긍정/우려·필수 공백·전체 질문 벡터·변환 전후 벡터는 [traces.json](traces.json)에 있다. 아래는 선택된 질문과 상위 대안 5개다. 배열은 가중합이 아니라 왼쪽부터 사전식으로 비교한다.\n\n';
md+='|경로|N|문항|supported/caution/insufficient/conflict|첫 Fine|근거|\n|---|---|---|---|---|\n';
for(const t of data.traces){const s=summary.cases.find(c=>c.id===t.id);md+=`|${t.id}|${t.N.length}|${t.steps.length}|${Object.values(s.status_counts).join('/')}|${s.first_fine}|${esc(t.provenance)}|\n`;}
for(const t of data.traces){md+=`\n## ${t.id}\n\nN=[${t.N.join(', ')}]。\n\n`;md=md.replace(']。','].');
 for(const s of t.steps){md+=`### ${s.position}. ${s.key}\n\n응답 ${s.answers.join(', ')}; 실제 판단 대상 ${s.actual_judgment_targets.length}개; 필수 공백 해소 ${s.resolved.length}, 새 공백 ${s.new_blockers.length}; 즉시 판정 완료 ${s.newly_completed.map(g=>g.appid+':'+g.status).join(', ')||'없음'}.\n\n`;
  if(s.activity_preemption)md+='첫 노출의 B-Choice가 Fine 벡터 비교보다 먼저 표시됐다. 선택지는 '+s.activity_options.map(o=>o.value+(o.disabled?'(disabled)':'')).join(', ')+'. 아래 벡터는 아직 표시하지 않은 Fine 대안이다.\n\n';
  md+='벡터 순서: '+s.vector_labels.join(', ')+'.\n\n|순위|질문|최종 벡터|선택 질문과 처음 다른 항목|실제 핵심 입력|\n|---|---|---|---|---|\n';
  for(const [i,c]of s.top_six.entries()){const d=s.decisive_vs_alternatives.find(d=>d.other_key===c.key);md+=`|${i+1}|${c.key}${c.key===s.key?' (선택)':''}|[${c.priority.join(', ')}]|${d?esc(d.label)+' '+d.winner_value+' vs '+d.other_value:c.key===s.key?'선택':'B-Choice가 선행'}|blocked ${c.reason.blocking_targets?.length??0}, usable ${c.reason.reusable_game_count??1}, ready ${c.reason.budget_context.ready_whole_activity}, min ${c.reason.budget_context.minimum_path_questions??'미완성 경로'}, bank_order ${c.reason.bank_order??'—'}|\n`;}
 }
}
writeFileSync(new URL('TRACES.md',here),md);
let utility='# 공유 질문과 직접 core의 관찰 효과\n\n같은 고정 경로의 질문 전후 변화다. 앞으로의 만족 확률이나 다른 질문을 골랐을 반사실 결과가 아니다. positive/concern 수는 근거 개수이며 중요도 가중합이 아니다.\n\n|경로·순번|질문|응답|실제 판단 게임 수|필수 공백 해소|새 긍정/우려|즉시 판정 완료|\n|---|---|---|---|---|---|---|\n';
for(const q of summary.question_utilities.filter(q=>!q.case.startsWith('legacy-')))utility+=`|${q.case} / ${q.position}|${q.key}|${q.answers.join(', ')}|${q.judgment_targets}|${q.resolved_blocking}|${q.positive_delta}/${q.concern_delta}|${q.directly_completed.map(g=>g.appid+':'+g.status).join(', ')||'없음'}|\n`;
writeFileSync(new URL('QUESTION-EFFECTS.md',here),utility);
const sourceFiles=['question-planner-v2.mjs','activity-discovery.mjs','candidate-context.mjs','recommendation.mjs','user-test/session.mjs','preplay-evaluations.mjs','reference-input.mjs','recommendation-list.mjs','experience-questions.mjs','dd-campaign-application.mjs'];
const locations={};for(const f of sourceFiles){const lines=readFileSync(new URL('recommender-mvp/'+f,root),'utf8').split(/\r?\n/);locations[f]=lines.flatMap((line,i)=>/\b(plan\(|prioritizeUncertainty\(|choosePrompt\(|chooseActivity\(|prioritize\(|setQuestionScope\(|present\(|answerCore\(|answerExperience\(|function createCandidateContext|function applyCandidateScope|function normalizeReferenceInput|function recommendGames|function createPilot|function loadPreplayEvaluations|function buildRecommendationList|function resolveExperienceQuestion|function recommendWithDDCampaignReview)/.test(line)?[{line:i+1,text:line.trim()}]:[]);}
writeFileSync(new URL('code-locations.json',here),JSON.stringify(locations,null,2)+'\n');
console.log(JSON.stringify({cases:summary.cases,decisive:summary.first_decisive_counts,not_now_same_keys:summary.legacy_not_now_vs_unknown_same_keys,ties:summary.tie_examples.slice(0,3),unknown_zero:summary.unknown_shared_no_blocking_resolved},null,2));
