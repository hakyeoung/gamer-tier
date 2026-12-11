// Observer-only hypothetical engine query. No complete response table/oracle.
// It never writes to the real pilot, and never changes an observed response.
import assert from 'node:assert/strict';
import {release,createDevelopmentSession,recommendWithDDCampaignReview,hash} from './common.mjs';
const cache=new Map();
export function optimistic(p,report){
 const key=hash({questions:[...p.session.answers],information:[...(p.session.experienceAnswers??[])],core:[...(p.session.coreExperienceAnswers??[])]});if(cache.has(key))return cache.get(key);
 const copy=createDevelopmentSession(release.input);copy.experienceSchema=2;
 copy.answers=structuredClone(p.session.answers);copy.experienceAnswers=structuredClone(p.session.experienceAnswers??new Map());copy.coreExperienceAnswers=structuredClone(p.session.coreExperienceAnswers??new Map());
 const original={questions:structuredClone(copy.answers),information:structuredClone(copy.experienceAnswers),core:structuredClone(copy.coreExperienceAnswers)},filled=[];
 for(const game of report.games)for(const gap of game.missing.filter(m=>m.blocking_worth_trying&&m.remediation.question_resolvable)){
  const t=gap.remediation.target;if(!t)continue;
  if(t.kind==='core_experience') {if(!copy.coreExperienceAnswers.has(game.appid)){copy.coreExperienceAnswers.set(game.appid,{response:'like',evidence_ref:t.evidence_ref});filled.push('core:'+game.appid+':'+t.evidence_ref);}}
  else if(t.facet_id){const values=copy.answers.get(t.question_id)??{};if(!Object.hasOwn(values,t.facet_id)){copy.answers.set(t.question_id,{...values,[t.facet_id]:'like'});filled.push(t.question_id+'/'+t.facet_id);}}
  else if(t.kind==='bank_question'&&t.question_id==='Q02-R'&&!copy.answers.has('Q02-R')){copy.answers.set('Q02-R','comfortable_and_interested');filled.push('Q02-R');}
 }
 for(const [q,v]of original.questions)if(typeof v==='string')assert.equal(copy.answers.get(q),v);else for(const [f,r]of Object.entries(v))assert.equal(copy.answers.get(q)[f],r);
 for(const [id,v]of original.information)assert.equal(copy.experienceAnswers.get(id),v);for(const [id,v]of original.core)assert.deepEqual(copy.coreExperienceAnswers.get(id),v);
 const future=recommendWithDDCampaignReview(copy,release.features),result={observed_hash:key,filled:[...new Set(filled)].sort(),games:future.games.map(g=>({appid:g.appid,status:g.status,blocking:g.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id)})),observed_preserved:true};cache.set(key,result);return result;
}
