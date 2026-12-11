// Observation only. All questions and ordering come from the unchanged planner.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {loadRelease,hash} from '../experience-value-trial-2026-12-03/common.mjs';
import {createPilot,pilotSnapshot} from '../user-test/session.mjs';
import {questionTargets,answerTarget} from '../user-test/questionnaire.mjs';
import {CANDIDATE_POLICY,candidateAppids} from '../candidate-context.mjs';
import {reference,forced} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
const j=p=>JSON.parse(readFileSync(new URL(p,root),'utf8').replace(/^\uFEFF/,''));
const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
const release=await loadRelease(),ids=release.features.games.map(g=>g.appid);
const sources=[...Object.keys(j('recommender-mvp/experience-value-trial-2026-12-03/freeze.json').protected_sources),
 'recommender-mvp/experience-value-trial-2026-12-03/baseline.json','recommender-mvp/experience-value-trial-2026-12-03/summary.json',
 'recommender-mvp/experience-value-trial-2026-12-03/profiles.json','recommender-mvp/experience-value-trial-2026-12-03/REPORT.md',
 'recommender-mvp/experience-value-trial-2026-12-03/verification.json','recommender-mvp/development-expansion-stage3-2026-12-02/coverage-diagnostic.mjs',
 'recommender-mvp/development-expansion-stage3-2026-12-02/one-swap.mjs','recommender-mvp/preplay-evaluations.mjs',
 'recommender-mvp/engine.mjs','recommender-mvp/activity-groups.mjs','recommender-mvp/experience-questions.mjs',
 'recommender-mvp/development-catalog.mjs','recommender-mvp/development-expansion-stage2-2026-12-01/PATH-COMPARISON.md'];
const sourcePins=Object.fromEntries([...new Set(sources)].map(p=>[p,hash(readFileSync(new URL(p,root)))]));
const integrityURL=new URL('source-integrity.json',here);
if(existsSync(integrityURL))assert.equal(hash(j('recommender-mvp/fine-discovery-audit-2026-12-03/source-integrity.json').files),hash(sourcePins));
else save('source-integrity.json',{holdout_overlap:'not_checked',files:sourcePins,scope:'exact development inputs and modules; no tree traversal or real-user-session reads'});
const historical=j('recommender-mvp/anchor-reasons-study-2026-12-02/sessions.json').results;
const baseline=j('recommender-mvp/experience-value-trial-2026-12-03/baseline.json').routes;
const stage3=j('recommender-mvp/development-expansion-stage3-2026-12-02/study.json');
const profiles=new Map(['like','mixed','unknown'].map(s=>[s,forced(release,s).profile]));
const old=(name,person,strategy)=>historical.find(r=>r.name===name&&r.person===person&&r.strategy===strategy);
const cases=[
 {id:'plain-like',anchors:[],style:'like',provenance:'coverage-diagnostic.mjs fixed like oracle; alternative vectors were not previously stored'},
 {id:'dd-turn-like',anchors:[262060],activity:'turncombat@1',style:'like',expected:stage3.dd.trace.map(t=>({key:t.key,answers:t.values})),provenance:'stage3 study.json.dd exact existing trace'},
 {id:'dd-no-focus-K1',anchors:[262060],expected:baseline.find(r=>r.profile_id==='estate/LL/K1').steps,provenance:'value-trial frozen A baseline estate/LL/K1'},
 {id:'noita-no-focus-K1',anchors:[881100],expected:baseline.find(r=>r.profile_id==='environment/LL/K1').steps,provenance:'value-trial frozen A baseline environment/LL/K1'},
 {id:'brotato-waves',anchors:[1942280],expected:old('Brotato',0,'natural').steps,provenance:'anchor-reasons Brotato person 0 natural exact trace'},
 {id:'itb-positions',anchors:[590380],expected:old('Into the Breach',0,'natural').steps,provenance:'anchor-reasons ITB person 0 natural exact trace'},
 {id:'multiple-wave-dd',anchors:[1942280,262060],activity:'waves@1',style:'like',provenance:'stage2 old-wave-and-DD-focus fixed rule applied to current 30; new diagnostic, not historical 23-game result'},
 {id:'plain-mixed',anchors:[],style:'mixed',provenance:'coverage-diagnostic.mjs fixed mixed oracle; no policy intervention'},
 {id:'plain-unknown',anchors:[],style:'unknown',provenance:'existing forced unknown response convention; no policy intervention'},
 ...['more','not_now','unknown'].map(answer=>({id:'legacy-'+answer,legacy:true,activity:answer,style:'like',anchors:[262060],provenance:'existing activity-discovery/1 branch diagnostic; DD owned yes gives N=29. Not the current v2 B-Choice UI.'}))
];
save('cases.json',{release:release.receipt,holdout_overlap:'not_checked',cases});
function vectorLabels(mode){const b=['P:required','T:original_tier','F:required_matched_followup','H:complete_path_coverage','-N:min_path_questions','C:clarify_followup','B:blocked_game_count','U:usable_game_count','-L:text_length'];
 if(mode==='more')b.splice(1,0,'G:interested_required_peer');if(mode==='not_now')b.splice(b.length-1,0,'penalty:exclusive_group');return b;}
const compact=t=>({key:t.key,kind:t.kind,question_id:t.question.id??null,appid:t.question.appid??null,
 priority:[...t.priority],reason:structuredClone(t.reason),targets:t.kind==='core_experience'?[t.question.appid]:t.question.bindings?.filter(b=>b.usable).map(b=>b.appid)??[]});
function instrument(p){
 const originalU=p.planner.prioritizeUncertainty,originalA=p.activity?.prioritize;let last;
 function u(cs,gs){const before=cs.map(compact),out=originalU.call(this,cs,gs);last={base:before,uncertainty:cs.map(compact),policy:structuredClone(out)};return out;}
 function a(cs,ss,ags){originalA.call(this,cs,ss,ags);last.activity=cs.map(compact);}
 p.planner.prioritizeUncertainty=u;if(p.activity)p.activity.prioritize=a;
 return {capture:()=>structuredClone(last),plainPlan:()=>{
  p.planner.prioritizeUncertainty=originalU;if(p.activity)p.activity.prioritize=originalA;
  try{return p.planner.plan();}finally{p.planner.prioritizeUncertainty=u;if(p.activity)p.activity.prioritize=a;}
 }};
}
function decisive(a,b,labels){
 if(!a||!b)return null;for(let i=0;i<a.priority.length;i++)if(a.priority[i]!==b.priority[i])return {index:i,label:labels[i],winner_value:a.priority[i],other_value:b.priority[i],other_key:b.key};
 return {index:a.priority.length,label:'key.localeCompare(en)',winner_key:a.key,other_key:b.key};
}
function snapshot(p,N){const report=p.planner.report();return {candidate_appids:[...N],
 preferences:{bank:Object.fromEntries(p.session.answers),experience:Object.fromEntries(p.session.experienceAnswers??[]),core:Object.fromEntries([...(p.session.coreExperienceAnswers??[])].map(([id,r])=>[id,r.response]))},
 games:report.games.filter(g=>N.includes(g.appid)).map(g=>({appid:g.appid,name:g.name,status:g.status,
  positive:g.positive.map(e=>({kind:e.kind,question_id:e.question_id,facet_id:e.facet_id,response:e.response,text:e.text,scope:e.scope_or_note})),
  concerns:g.concerns.map(e=>({kind:e.kind,question_id:e.question_id,facet_id:e.facet_id,response:e.response,text:e.text,scope:e.scope_or_note})),
  blocking:g.missing.filter(m=>m.blocking_worth_trying).map(m=>({id:m.id,knowledge:m.knowledge,remediation:m.remediation})),
  objective_core:g.objective_core.map(d=>({dimension:d.dimension,status:d.status})),core_response:p.session.coreExperienceAnswers?.get(g.appid)?.response??null}))};}
const gaps=s=>new Set(s.games.flatMap(g=>g.blocking.map(m=>g.appid+'/'+m.id)));
const comparator=(a,b)=>{for(let i=0;i<a.priority.length;i++)if(a.priority[i]!==b.priority[i])return b.priority[i]-a.priority[i];return a.key.localeCompare(b.key,'en');};
const traces=[],permutations=[];let observationChecks=0;
for(const config of cases){
 const p=await createPilot({synthetic:true,release,candidatePolicy:CANDIDATE_POLICY,...(config.legacy?{anchors:[{appid:262060,owned:'yes',played:'yes',source:'self_report'}]}:config.anchors.length?{referenceInput:reference(config.anchors)}:{})});
 const N=candidateAppids(p),observer=instrument(p),steps=[];
 for(let guard=0;guard<20;guard++){
  const plan=p.planner.plan(),stages=observer.capture(),plain=observer.plainPlan();assert.equal(hash(plan),hash(plain),'observer changed plan');observationChecks++;
  if(!plan.next_question)break;
  const t=plan.next_question,pos=steps.length+1,expected=config.expected?.[pos-1];if(config.expected)assert.equal(t.key,expected?.key,config.id+' historic key');
  const activity=p.activity?.snapshot();
  const mode=activity?.setup.schema_version==='activity-discovery/2'?(activity.group_key?'more':null):['more','not_now'].includes(activity?.response)?activity.response:null;
  const labels=vectorLabels(mode),ranked=plan.candidates.map(compact);assert(ranked.every(c=>c.priority.length===labels.length));
  const before=snapshot(p,N),answers=[];
  p.planner.present(t);
  if(t.kind==='activity_group'){
   const value=expected?.answers[0]??config.activity??'no_focus';assert(t.question.options.some(o=>o.value===value&&!o.disabled));p.planner.answerActivity(t,value);answers.push(value);
  }else for(const [index,target] of questionTargets(t).entries()){
   const profile=profiles.get(config.style??'unknown');const value=expected?.answers[index]??(t.kind==='core_experience'?profile.core_experiences[t.question.appid].response:target.experience_id?profile.experience_answers[target.experience_id]:target.facet_id?profile.questions[target.question_id][target.facet_id]:profile.questions[target.question_id]);
   assert.equal(typeof value,'string');answerTarget(p,t,target,value);answers.push(value);
  }
  const after=snapshot(p,N),b=gaps(before),a=gaps(after),winner=ranked.find(c=>c.key===t.key);
  const qTargets=t.kind==='core_experience'?[t.question.appid]:t.question.bindings?.filter(b=>b.usable).map(b=>b.appid)??[];
  const rankSignature=ranked.map(r=>[r.key,r.priority]);
  for(const variant of ['reverse','rotate']){
   const perm=structuredClone(variant==='reverse'?[...ranked].reverse():[...ranked.slice(1),ranked[0]].filter(Boolean));
   perm.forEach((r,i)=>{r.reason={...r.reason,bank_order:ranked.length-i};});
   assert.equal(hash(perm.sort(comparator).map(r=>[r.key,r.priority])),hash(rankSignature));
  }
  permutations.push({case:config.id,position:pos,input_rank_order_invariant:true,bank_order_diagnostic_field_not_used:true});
  steps.push({position:pos,key:t.key,kind:t.kind,answers,actual_judgment_targets:qTargets,activity_options:t.kind==='activity_group'?t.question.options:undefined,
   vector_labels:labels,selected_priority:winner?.priority??null,activity_preemption:t.kind==='activity_group',
   current:before,after,ranked_candidates:ranked,top_six:ranked.slice(0,6),stages,
   decisive_vs_alternatives:winner?ranked.filter(c=>c.key!==winner.key).slice(0,5).map(c=>decisive(winner,c,labels)):[],
   deferred:plan.deferred,remaining_blockers:plan.remaining_blockers,resolved:[...b].filter(k=>!a.has(k)),new_blockers:[...a].filter(k=>!b.has(k)),
   positive_delta:after.games.reduce((n,g)=>n+g.positive.length,0)-before.games.reduce((n,g)=>n+g.positive.length,0),
   concern_delta:after.games.reduce((n,g)=>n+g.concerns.length,0)-before.games.reduce((n,g)=>n+g.concerns.length,0),
   newly_completed:after.games.filter(g=>g.status!=='insufficient'&&before.games.find(b=>b.appid===g.appid).status==='insufficient').map(g=>({appid:g.appid,status:g.status})),
   unknown_knowledge_after:answers.includes('unknown')?after.games.flatMap(g=>g.blocking.filter(m=>m.knowledge==='unknown').map(m=>({appid:g.appid,id:m.id}))):[]});
 }
 if(config.expected)assert.equal(steps.length,config.expected.length);
 assert(steps.length<=12);
 traces.push({id:config.id,provenance:config.provenance,anchors:config.anchors,N,legacy:config.legacy??false,expected_replay_equal:Boolean(config.expected),steps,
  final:snapshot(p,N),display:Object.fromEntries(['main','more_supported','conditional','needs_review','excluded'].map(k=>[k,pilotSnapshot(p).recommendation_list[k].map(g=>g.appid)])),stop:p.planner.plan().stop_reason});
 console.log(config.id,steps.length,traces.at(-1).display.main.length);
}
const output={release:release.receipt,holdout_overlap:'not_checked',new_policy_implemented:false,observation_checks:observationChecks,traces};
for(const [p,sha]of Object.entries(sourcePins))assert.equal(hash(readFileSync(new URL(p,root))),sha,p);
if(process.argv.includes('--check'))assert.equal(hash(output),hash(JSON.parse(readFileSync(new URL('traces.json',here)))));
else{save('traces.json',output);save('permutation-diagnostic.json',{scope:'Captured question input array reversal/rotation and reason.bank_order permutations; not a full mutated-release/catalogue experiment',results:permutations});}
save('verification.json',{source_files_unchanged:Object.keys(sourcePins).length,source_hashes_preserved:true,trace_count:traces.length,exact_historical_replays:traces.filter(t=>t.expected_replay_equal).length,
 observation_checks:observationChecks,observer_vs_original_identical:true,all_routes_within_12:true,no_new_policy:true,new_release_or_bank_written:false,
 primary_rerun_equal:process.argv.includes('--check')?true:null,holdout_overlap:'not_checked',traces_sha256:hash(output)});
console.log('trace_sha256',hash(output));
