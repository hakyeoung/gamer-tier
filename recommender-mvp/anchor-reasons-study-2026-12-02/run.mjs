import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {CatalogReleases} from '../catalog-releases.mjs';
import {reference,forced} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
import {createPilot,pilotSnapshot} from '../user-test/session.mjs';
import {questionTargets,answerTarget} from '../user-test/questionnaire.mjs';
import {CANDIDATE_POLICY,candidateAppids} from '../candidate-context.mjs';
import {loadExperienceQuestions} from '../experience-questions.mjs';
import {createDevelopmentSession} from '../development-session.mjs';
import {importResponseProfile} from '../response-profile.mjs';
import {recommendGames} from '../recommendation.mjs';
const here=new URL('./',import.meta.url), data=p=>JSON.parse(readFileSync(new URL(p,here),'utf8').replace(/^\uFEFF/,''));
const stage='../development-expansion-stage3-2026-12-02/';
const loader=new CatalogReleases({read:url=>readFileSync(url.pathname.endsWith('/catalog-releases/index.json')?new URL(stage+'release-index.json',here):url)});
const release=await loader.load('development-thirty-stage-three-v1'), ids=release.features.games.map(g=>g.appid);
assert.equal(ids.length,30);assert.deepEqual(new Set(ids),new Set(data('../../roguelike-dataset/data-store/experiments/development_input.json').games.map(g=>g.game_id)));
const profiles=data('profiles.json'), registry=loadExperienceQuestions(release.input.bank,{version:2});
const template=forced(release,'unknown').profile;
const value=(prefs,id,mode)=>prefs[id]??(mode==='single_choice'?'uncertain':'unknown');
function complete(prefs,candidates){
 const profile=structuredClone(template);
 for(const q of registry.questions)for(const t of q.targets){
  const mode=t.experience_id||t.facet_id?'rating':'single_choice',v=value(prefs,q.id,mode);
  if(t.experience_id)profile.experience_answers[t.experience_id]=v;
  else if(t.facet_id)(profile.questions[t.question_id]??={})[t.facet_id]=v;
  else profile.questions[t.question_id]=v;
 }
 const session=createDevelopmentSession(release.input);
 importResponseProfile(session,profile,release.features);
 return recommendGames(session,release.features).games.filter(g=>candidates.includes(g.appid));
}
function gaps(games){return new Set(games.flatMap(g=>g.missing.filter(m=>m.blocking_worth_trying).map(m=>g.appid+'/'+m.id)));}
const results=[];
for(const [name,anchor,source,fixed,...people] of profiles)for(const [person,[story,natural,prefs]] of people.entries()){
 for(const strategy of ['fixed','natural']){
  const pilot=await createPilot({release,synthetic:true,referenceInput:reference([anchor]),candidatePolicy:CANDIDATE_POLICY});
  const candidates=candidateAppids(pilot);assert.deepEqual(new Set(candidates),new Set(ids.filter(id=>id!==anchor)));
  const visible=()=>pilot.planner.report().games.filter(g=>candidates.includes(g.appid));
  const steps=[];
  for(let t;(t=pilot.planner.plan().next_question);){
   const before=gaps(visible()),q=t.question,answers=[];
   pilot.planner.present(t);
   const step={key:t.key,kind:t.kind,title:q.title,prompt:q.prompt??q.text,targets:q.targets??[],bindings:q.bindings?.filter(b=>b.usable).map(b=>b.appid)??[],core:q.appid??null,reason:t.reason,answers};
   if(t.kind==='activity_group'){
    const requested=strategy==='fixed'?fixed:natural, options=q.options.filter(o=>!o.disabled);
    const available=options.some(o=>o.value===requested);
    const selected=available?requested:'no_focus';assert(options.some(o=>o.value===selected));
    Object.assign(step,{options,requested,available,selected});answers.push(selected);pilot.planner.answerActivity(t,selected);
   }else for(const target of questionTargets(t)){
    const v=t.kind==='core_experience'?'unknown':value(prefs,q.id,q.mode);
    answerTarget(pilot,t,target,v);answers.push(v);
   }
   const after=gaps(visible());step.resolved=[...before].filter(k=>!after.has(k));step.new_blockers=[...after].filter(k=>!before.has(k));steps.push(step);
  }
  assert(steps.length<=12);
  const list=pilotSnapshot(pilot).recommendation_list;
  results.push({name,anchor,source,person,story,strategy,candidates,steps,stop:pilot.planner.plan().stop_reason,games:visible(),display:Object.fromEntries(['main','more_supported','conditional','needs_review','excluded'].map(k=>[k,list[k].map(g=>g.appid)])),full:complete(prefs,candidates)});
 }
}
const output=JSON.stringify({release:release.receipt.id,holdout_overlap:'not_checked',profile_sha256:createHash('sha256').update(readFileSync(new URL('profiles.json',here))).digest('hex'),results});
if(process.argv.includes('--check'))assert.equal(output,readFileSync(new URL('sessions.json',here),'utf8'));else writeFileSync(new URL('sessions.json',here),output);
console.log('sessions',results.length,'sha256',createHash('sha256').update(output).digest('hex'));

