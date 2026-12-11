// Production supported-first policy. No experiment profiles or oracle imports.
import {AdaptiveQuestionsV2} from './question-planner-v2.mjs';
import {recommendWithDDCampaignReview} from './dd-campaign-application.mjs';
export const QUESTION_POLICY_B='supported-first-b/1';
const compare=(a,b)=>{for(let i=0;i<a.priority.length;i++)if(a.priority[i]!==b.priority[i])return b.priority[i]-a.priority[i];return a.key.localeCompare(b.key,'en');};
export class SupportedFirstQuestions extends AdaptiveQuestionsV2 {
 report(){const revision=this.session.responseProfile?.version??0;if(!this._reportCache||this._reportRevision!==revision){this._reportCache=super.report();this._reportRevision=revision;}return this._reportCache;}
 potential(report){
  const revision=this.session.responseProfile.version;if(this._potentialRevision===revision)return this._potentialCache;
  const s=this.session,copy=new s.constructor(s.bank,{budget:s.budget});copy.experienceSchema=2;copy.answers=structuredClone(s.answers);copy.experienceAnswers=structuredClone(s.experienceAnswers??new Map());copy.coreExperienceAnswers=structuredClone(s.coreExperienceAnswers??new Map());
  for(const g of report.games)for(const gap of g.missing.filter(m=>m.blocking_worth_trying&&m.remediation.question_resolvable)){
   const t=gap.remediation.target;if(!t)continue;
   if(t.kind==='core_experience'&&!copy.coreExperienceAnswers.has(g.appid))copy.coreExperienceAnswers.set(g.appid,{response:'like',evidence_ref:t.evidence_ref});
   else if(t.facet_id){const values=copy.answers.get(t.question_id)??{};if(!Object.hasOwn(values,t.facet_id))copy.answers.set(t.question_id,{...values,[t.facet_id]:'like'});}
   else if(t.kind==='bank_question'&&t.question_id==='Q02-R'&&!copy.answers.has('Q02-R'))copy.answers.set('Q02-R','comfortable_and_interested');
  }
  this._potentialCache=new Map(recommendWithDDCampaignReview(copy,this.features).games.map(g=>[g.appid,g.status]));this._potentialRevision=revision;return this._potentialCache;
 }
 plan(){
  const base=super.plan(),report=this.report(),potential=this.potential(report),remaining=Math.max(0,this.maxQuestions-this.exposureCount());
  const viable=(base.uncertainty_policy?.paths??[]).filter(p=>potential.get(p.appid)==='supported'&&p.required_question_count<=remaining&&p.question_keys.length>0).map(p=>p.appid);
  const visible=this.visibleAppids,negative=new Set(report.games.filter(g=>(!visible||visible.has(g.appid))&&g.status!=='conflict'&&g.concerns.some(e=>e.response==='avoid'&&['objective_feature_preference_link','scoped_information_preference'].includes(e.kind))&&potential.get(g.appid)!=='supported').map(g=>g.appid));
  for(const t of base.candidates){const required=[...new Set((t.reason.blocking_targets??[]).map(b=>b.appid))],id=t.kind==='core_experience'?t.question.appid:t.question.id?.startsWith('E_X')&&required.length===1?required[0]:null;
   const demoted=viable.length>0&&t.priority[0]===1&&id!==null&&negative.has(id);t.priority=[t.priority[0],demoted?-1:0,...t.priority.slice(1)];t.reason.supported_first={policy:QUESTION_POLICY_B,demoted,remaining_questions:remaining};
  }
  base.candidates.sort(compare);if(base.next_question?.kind!=='activity_group'&&!base.stop_reason)base.next_question=base.candidates[0]??null;
  return {...base,question_policy:QUESTION_POLICY_B,selection_rule:'original Fine with observed avoid private-required demotion after P; unchanged shared tasks and B-Choice'};
 }
}
