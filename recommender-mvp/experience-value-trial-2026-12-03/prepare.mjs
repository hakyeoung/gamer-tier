import {readFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {loadExperienceQuestions,resolveExperienceQuestion} from '../experience-questions.mjs';
import {topics,personas,commonAnswers,coreHypotheses,rules} from './definitions.mjs';
import {loadRelease,read,save,hash,fileHash,rootHash,here} from './common.mjs';
import {runRoute} from './runner.mjs';
assert(!existsSync(new URL('freeze.json',here)),'Frozen study already exists; use run.mjs --check, do not overwrite profiles.');
const release=await loadRelease(),registry=loadExperienceQuestions(release.input.bank,{version:2});
assert.deepEqual(new Set(Object.keys(coreHypotheses).map(Number)),new Set(release.features.games.map(g=>g.appid)));
const profiles=[];
for(const topic of topics)for(const person of personas)for(const condition of ['K0','K1']){
 const responseQuestions=registry.questions.map(q=>{
  const resolved=resolveExperienceQuestion(q,release.input.bank,release.features);
  const value=q.id===topic.control?person.target:(commonAnswers[q.id]??(resolved.mode==='single_choice'?'uncertain':'unknown'));
  return {id:q.id,version:q.version,response:value,mode:resolved.mode,prompt:q.prompt,targets:q.targets,
   rationale:q.id===topic.control?(person.target==='like'?topic.target_like:topic.target_avoid):Object.hasOwn(commonAnswers,q.id)?'사전 합성 일반/조작 가정. 회상 응답과 독립이며 인구 추정이 아님.':'구체 판단을 공급하지 않아 unknown/uncertain 유지.'};
 });
 const games=release.features.games.map(g=>{
  const hypothesis=g.appid===topic.target?person.target:coreHypotheses[g.appid][0];
  const rationale=g.appid===topic.target?(person.target==='like'?topic.target_like:topic.target_avoid):coreHypotheses[g.appid][1];
  return {appid:g.appid,name:g.name,core:{response:condition==='K0'?'unknown':hypothesis,independent_K1_hypothesis:hypothesis,
   rationale:condition==='K0'?'직접 core 전부 unknown 통제. K1 가정은 별도 보존.':rationale,evidence_ref:g.dimensions.D3.evidence_ref,
   reviewed_play_description:g.dimensions.D3.description,scope:g.edition_scope},
   question_responses:responseQuestions.filter(q=>resolveExperienceQuestion(registry.questions.find(x=>x.id===q.id),release.input.bank,release.features).bindings.some(b=>b.usable&&b.appid===g.appid)).map(q=>({id:q.id,response:q.response,targets:q.targets})),
   non_question_conditions:{HMD:'unknown',motion_ability:'unknown',VR_locomotion_comfort:'unknown',unmapped_or_unreviewed_facts:'not_inferred'}};
 });
 profiles.push({id:topic.id+'/'+person.id+'/'+condition,topic,persona:person.id,condition,rules,owned:[],anchors:[topic.anchor],
  recall:{response:person.recall,memory:person.memory,understanding:'understood',rationale:person.recall==='like'?topic.positive:person.recall==='avoid'?topic.negative:person.memory},
  answers:{questions:responseQuestions,games},author:'Codex-authored synthetic hypotheses; no independent human assessment or observed satisfaction',
  initial_engine_answers:'empty; offline oracle is NOT imported as known information'});
}
assert.equal(profiles.length,24);assert(profiles.every(p=>p.answers.games.length===30));
save('profiles.json',{release:release.receipt,holdout_overlap:'not_checked',profiles});
save('protocol.json',{topics,rules,primary_routes:72,sensitivity_routes:72,freeze_before_runs:true,
 interpretation:'Synthetic stress test. K1 expected preferences independently stipulated from recall, not independently measured by humans.',
 outcomes:['like','avoid','neutral','unknown','not_experienced','unclear'],non_target_hypotheses:'Balatro, Slay the Spire, Into the Breach, Dead Cells, Monster Train, Cartapli like; others unknown unless target. Same across all personas.'});
const oldIntegrity=read('../experience-link-study-2026-12-03/source-integrity.json');
const protectedPaths=[...oldIntegrity.files.map(p=>p.document),
 'recommender-mvp/question-planner-v2.mjs','recommender-mvp/question-planner.mjs','recommender-mvp/recommendation.mjs',
 'recommender-mvp/dd-campaign-application.mjs','recommender-mvp/response-profile.mjs','recommender-mvp/user-test/session.mjs',
 'recommender-mvp/user-test/questionnaire.mjs','recommender-mvp/recommendation-list.mjs','recommender-mvp/candidate-context.mjs',
 'recommender-mvp/activity-discovery.mjs','recommender-mvp/reference-input.mjs','recommender-mvp/web/service.mjs',
 ...['REPORT.md','EXPERIENCE-MATRIX.md','QUESTIONS.md','EXPERIMENT.md','source-snapshot.json'].map(p=>'recommender-mvp/experience-link-study-2026-12-03/'+p)];
const protectedSources=Object.fromEntries([...new Set(protectedPaths)].map(p=>[p,rootHash(p)]));
const codeFiles=['definitions.mjs','common.mjs','runner.mjs','prepare.mjs','run.mjs'];
save('preregistration.json',{at:new Date().toISOString(),phase:'before_any_baseline_or_treatment_route',profiles_sha256:fileHash('profiles.json'),protocol_sha256:fileHash('protocol.json'),code:Object.fromEntries(codeFiles.map(p=>[p,fileHash(p)])),protected_sources:protectedSources});
// Only after all 30-game oracles and rules are written, compute and freeze A routes.
const baseline=[];
for(const profile of profiles){baseline.push(await runRoute(release,profile,'A'));console.log('baseline',baseline.length,profile.id);}
save('baseline.json',{release:release.receipt.id,routes:baseline});
save('freeze.json',{at:new Date().toISOString(),files:Object.fromEntries(['profiles.json','protocol.json','preregistration.json','baseline.json',...codeFiles].map(p=>[p,fileHash(p)])),protected_sources:protectedSources,
 semantics:'Inputs/code frozen before 72 primary and 72 matched-order sensitivity routes; A baseline prepared after answer-table preregistration.'});
let md='# 실행 전 고정 응답표\n\n24개 프로필(2주제×6명×K0/K1), 각 30게임의 core·바인딩 질문 응답을 [profiles.json](profiles.json)에 완전 기록했다. 오프라인 응답표를 세션에 가져오지 않는다. 실제 노출된 질문만 응답한다. 독립성은 회상 응답에서 생성하지 않았다는 뜻이며 별도 인간 평가자가 측정했다는 뜻은 아니다.\n\n';
md+='|인물|회상|목표 core K1|목표 조작|K0 core|\n|---|---|---|---|---|\n';
for(const p of personas)md+=`|${p.id}|${p.recall} (${p.memory})|${p.target}|${p.target}|모든 후보 unknown|\n`;
md+='\n공유 응답: '+Object.entries(commonAnswers).map(([k,v])=>k+'='+v).join(', ')+'. 나머지는 unknown(호환성 single choice는 uncertain). 각 주제의 목표 전용 조작만 위 교차 조건을 따른다.\n\n|게임|비목표 K1 core|독립 가정/unknown 이유|\n|---|---|---|\n';
for(const g of release.features.games)md+=`|${g.name}|${coreHypotheses[g.appid][0]}|${coreHypotheses[g.appid][1]}|\n`;
md+='\n실제 경험 답, core 답, D1 답은 각각 별개다. 이번 합성 표는 목표 core와 목표 D1을 같은 방향으로 고정한 단순화가 있다. 실시간 일반 like만으로 전체 core like를 만들지 않는다. 실제 인구 비율이나 인지 부담의 측정이 아니다.\n';
await import('node:fs').then(fs=>fs.writeFileSync(new URL('ANSWERS.md',here),md));
console.log('frozen',fileHash('freeze.json'));
