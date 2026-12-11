import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
export const here=new URL('./',import.meta.url),root=new URL('../../',here),pkg=new URL('local/pickle-user-test-20261204-steam-help-v1/',root),modules=new URL('recommender-mvp/',pkg);
export const hash=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
export const json=url=>JSON.parse(readFileSync(url,'utf8').replace(/^\uFEFF/,''));
export const read=p=>json(new URL(p,here));
export const save=(p,x)=>{mkdirSync(here,{recursive:true});writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');};
export const text=(p,s)=>writeFileSync(new URL(p,here),s);
export function locks(){for(const [p,h]of Object.entries(read('freeze.json').files))assert.equal(hash(readFileSync(new URL(p,root))),h,p);}
export const {runtimeReleases}=await import(new URL('web/runtime-releases.mjs',modules));
export const release=await runtimeReleases({userTestDeployment:true}).load('development-thirty-enriched-v1');
export const {createPilot}=await import(new URL('user-test/session.mjs',modules));
export const {CANDIDATE_POLICY,candidateAppids}=await import(new URL('candidate-context.mjs',modules));
export const {slotKey}=await import(new URL('experience-questions.mjs',modules));
export const {targetKey}=await import(new URL('user-test/questionnaire.mjs',modules));
export const {createDevelopmentSession}=await import(new URL('development-session.mjs',modules));
export const {recommendWithDDCampaignReview}=await import(new URL('dd-campaign-application.mjs',modules));
export const reference=(refs,owned=[])=>({version:2,anchor_selection:'enjoyed_played/1',anchors:refs,library_snapshot:[...new Set([...refs,...owned])].map(appid=>({appid,owned:owned.includes(appid)?'yes':'unknown',played:refs.includes(appid)?'yes':'unknown',source:{owned:{kind:'self_report',user_modified:false},played:{kind:'self_report',user_modified:false}}}))});
export async function pilot(config,budget,{memoize=true}={}){
 const p=await createPilot({synthetic:true,release,candidatePolicy:CANDIDATE_POLICY,...(config.refs.length||config.owned.length?{referenceInput:reference(config.refs,config.owned)}:{})});p.planner.maxQuestions=budget;
 if(memoize){const original=p.planner.report.bind(p.planner);let version=-1,cached;p.planner.report=()=>{if(version!==p.session.responseProfile.version){cached=original();version=p.session.responseProfile.version;}return cached;};}
 return p;
}
export function provide(p,t,values){p.planner.present(t);if(t.kind==='activity_group')p.planner.answerActivity(t,values[0].value);else if(t.kind==='core_experience')p.planner.answerCore(t.question,values[0].value);else p.planner.answerExperience(t.question,Object.fromEntries(t.question.targets.map(x=>[targetKey(t.question,x),values.find(v=>v.slot===slotKey(x)).value])));}
export function answers(t,profile){if(t.kind==='activity_group')return [{slot:'activity',value:profile.activity_answer}];if(t.kind==='core_experience')return [{slot:'core:'+t.question.appid+':'+t.question.evidence_ref,value:profile.core[t.question.appid]}];return t.question.targets.map(x=>({slot:slotKey(x),value:profile.slots[slotKey(x)]}));}
export const compactGame=g=>({appid:g.appid,name:g.name,status:g.status,positive:g.positive,concerns:g.concerns,missing:g.missing.filter(m=>m.blocking_worth_trying),core_experience_question:g.core_experience_question,objective_core:g.objective_core,sufficiency:g.sufficiency});
export const gapIds=g=>g.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id);
