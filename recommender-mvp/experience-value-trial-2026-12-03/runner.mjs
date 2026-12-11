import assert from 'node:assert/strict';
import {createPilot,pilotSnapshot} from '../user-test/session.mjs';
import {questionTargets,answerTarget} from '../user-test/questionnaire.mjs';
import {reference} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
import {CANDIDATE_POLICY,candidateAppids} from '../candidate-context.mjs';
import {coreTask} from '../question-planner.mjs';
import {exportResponseProfile} from '../response-profile.mjs';
import {hash} from './common.mjs';

const blocking=g=>g.missing.filter(m=>m.blocking_worth_trying);
const gapSet=games=>new Set(games.flatMap(g=>blocking(g).map(m=>g.appid+'/'+m.id)));
function state(p,ids,target){
 const all=p.planner.report().games.filter(g=>ids.includes(g.appid));
 return {target:all.find(g=>g.appid===target)?structuredClone(all.find(g=>g.appid===target)):null,
  candidate_appids:candidateAppids(p),core_answers:Object.fromEntries([...(p.session.coreExperienceAnswers??new Map())].map(([id,v])=>[id,v.response])),
  games:all.map(g=>({appid:g.appid,status:g.status,blocking:blocking(g).map(m=>({id:m.id,category:m.remediation.category,owner:m.remediation.owner,question_resolvable:m.remediation.question_resolvable})),
   positive:g.positive,concerns:g.concerns})),gap_ids:[...gapSet(all)]};
}
const targets=t=>t.kind==='core_experience'?[t.question.appid]:t.kind==='experience'?[...new Set(t.question.bindings.filter(b=>b.usable).map(b=>b.appid))]:[];
export function followup(plan,target){
 return plan.candidates.find(t=>t.kind==='core_experience'?t.question.appid===target:t.reason.blocking_targets?.some(g=>g.appid===target))??null;
}
// Scheduler gets only public topic and already observed recall; oracle is used only to answer exposed questions.
export async function runRoute(release,profile,arm,{baseline=null,variant='main',owned=[],extraAnchors=[],recallOverride=null}={}){
 const topic=profile.topic,oracle=profile.answers;
 const p=await createPilot({synthetic:true,release,candidatePolicy:CANDIDATE_POLICY,referenceInput:reference([topic.anchor,...extraAnchors],owned)});
 const ids=candidateAppids(p),expected=release.features.games.map(g=>g.appid).filter(id=>![topic.anchor,...extraAnchors,...owned].includes(id));
 assert.deepEqual(ids,expected);const initial=state(p,ids,topic.target),steps=[];
 let intervened=false,priority=false,recall=null,firstFine=null,decisionCompleteAt=null,allRequirementsAt=null;
 const k=baseline?.intervention_position??null;
 for(let guard=0;guard<20;guard++){
  const plan=p.planner.plan();if(!plan.next_question)break;
  const original=plan.next_question,pos=steps.length+1;
  if(firstFine===null&&original.kind!=='activity_group')firstFine=pos;
  const eligible=ids.includes(topic.target);
  let task=original,selection='unchanged_fine',changed=false;
  if(arm!=='A'&&!intervened&&eligible&&pos===k){
   assert(original.kind!=='activity_group');intervened=true;
   if(arm==='B'){
    task={kind:'study_recall',key:'study:recall:'+topic.id+'@1',question:{id:'STUDY_'+topic.id,title:'구체적 과거 경험',prompt:topic.prompt,targets:[]},reason:{rule:'isolated_recall_slot'}};
    selection='recall_intervention';
   }else{
    // Topic mapping is public and frozen. This selection never reads oracle/recall.
    task=coreTask(planReportTarget(p,topic.target).core_experience_question);selection='public_relation_direct_core';priority=true;
   }
  }else if(arm!=='A'&&priority&&eligible){
   const focused=followup(plan,topic.target);if(focused){task=focused;selection='target_remaining_blocker_same_fine_order';}
  }
  changed=task.key!==original.key;
  const before=state(p,ids,topic.target),answers=[],engineBefore=hash(exportResponseProfile(p.session));
  const exposures=p.planner.exposureCount();p.planner.present(task);
  if(task.kind==='study_recall'){
   const supplied=recallOverride??profile.recall;recall={...supplied,position:pos};answers.push(supplied.response);
   priority=variant==='matched_order'||profile.rules.B_priority[supplied.response]===true;
   assert.equal(hash(exportResponseProfile(p.session)),engineBefore,'recall must not write preferences');
  }else if(task.kind==='activity_group'){
   const requested=profile.rules.activity_answer;assert(task.question.options.some(o=>o.value===requested&&!o.disabled));p.planner.answerActivity(task,requested);answers.push(requested);
  }else for(const target of questionTargets(task)){
   const v=task.kind==='core_experience'?oracle.games.find(g=>g.appid===task.question.appid).core.response:oracle.questions.find(q=>q.id===task.question.id).response;
   answerTarget(p,task,target,v);answers.push(v);
  }
  assert.equal(p.planner.exposureCount(),exposures+1,'each visible task consumes exactly one exposure');
  const after=state(p,ids,topic.target),b=new Set(before.gap_ids),a=new Set(after.gap_ids);
  if(task.kind==='study_recall')assert.deepEqual(after,before,'recall must not alter any engine judgment');
  if(after.target){
   if(decisionCompleteAt===null&&['supported','caution','conflict'].includes(after.target.status))decisionCompleteAt=pos;
   if(allRequirementsAt===null&&blocking(after.target).length===0)allRequirementsAt=pos;
  }
  steps.push({position:pos,key:task.key,kind:task.kind,question:structuredClone(task.question),answers,actual_judgment_targets:targets(task),
   natural_fine_key:original.key,selection_rule:selection,policy_changed_question:changed,priority_after:priority,
   before,after,resolved:[...b].filter(x=>!a.has(x)),new_blockers:[...a].filter(x=>!b.has(x)),
   actual_exposure_count:p.planner.exposureCount()});
 }
 assert(steps.length<=12);assert.equal(steps.length,p.planner.exposureCount());
 const final=state(p,ids,topic.target),snapshot=pilotSnapshot(p);
 const report=snapshot.recommendation.games.filter(g=>ids.includes(g.appid));
 const sections=['main','more_supported','conditional','needs_review','excluded'];
 const display=Object.fromEntries(sections.map(s=>[s,snapshot.recommendation_list[s].map(g=>g.appid)]));
 assert(Object.values(display).flat().every(id=>ids.includes(id)));
 const coreSteps=steps.filter(s=>s.kind==='core_experience'&&s.actual_judgment_targets.includes(topic.target));
 const controlSteps=steps.filter(s=>s.kind==='experience'&&s.question.id===topic.control);
 const actualCore=p.session.coreExperienceAnswers?.get(topic.target)?.response??null;
 assert.equal(actualCore,coreSteps.length?oracle.games.find(g=>g.appid===topic.target).core.response:null);
 const targetCore=coreSteps[0]?.answers[0]??null;
 return {id:[profile.id,arm,variant].join('/'),profile_id:profile.id,topic:topic.id,persona:profile.persona,condition:profile.condition,arm,variant,
  candidate_appids:ids,initial_information:initial,intervention_position:firstFine,intervened,recall,
  steps,exposures:steps.length,stop:p.planner.plan().stop_reason,final,games:report,display,
  coverage:{first_target_question:steps.find(s=>s.actual_judgment_targets.includes(topic.target))?.position??null,
   first_target_specific_question:steps.find(s=>(s.kind==='core_experience'||s.question.id===topic.control)&&s.actual_judgment_targets.includes(topic.target))?.position??null,
   core_exposed:coreSteps.length>0,core_response:targetCore,core_known:targetCore!==null&&targetCore!=='unknown',core_position:coreSteps[0]?.position??null,
   control_exposed:controlSteps.length>0,control_response:controlSteps[0]?.answers[0]??null,control_position:controlSteps[0]?.position??null,
   decision_status:final.target?.status??'not_candidate',decision_complete_at:decisionCompleteAt,all_requirements_resolved_at:allRequirementsAt,
   target_positive_count:final.target?.positive.length??0,target_concern_count:final.target?.concerns.length??0,
   target_remaining_blockers:final.target?blocking(final.target):[],non_target_supported:report.filter(g=>g.appid!==topic.target&&g.status==='supported').map(g=>g.appid),
   policy_changed_questions:steps.filter(s=>s.policy_changed_question).map(s=>s.position)},
  no_inferred_target_core:true,recall_engine_isolation:steps.filter(s=>s.kind==='study_recall').every(s=>hash(s.before)===hash(s.after))};
}
function planReportTarget(p,id){return p.planner.report().games.find(g=>g.appid===id);}
