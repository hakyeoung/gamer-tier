import assert from 'node:assert/strict';
import {forced} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
import {createPilot} from '../user-test/session.mjs';
import {CANDIDATE_POLICY} from '../candidate-context.mjs';
import {loadExperienceQuestions} from '../experience-questions.mjs';
import {json,save,read,sourceCheck} from './common.mjs';
import {loadOld,loadNew} from './loader.mjs';
const old=await loadOld(),updated=await loadNew(),changed=new Set(read('changes.json').games.map(g=>g.appid));sourceCheck();
assert.deepEqual(old.input.bank.metadata.games,updated.input.bank.metadata.games);
assert.deepEqual(loadExperienceQuestions(old.input.bank,{version:2}),loadExperienceQuestions(updated.input.bank,{version:2}));
const results=[];
for(const style of ['like','mixed','unknown']){const a=forced(old,style),b=forced(updated,style);assert.deepEqual(a.profile,b.profile,'Full diagnostic answer profiles differ');
 for(const g of a.report.games.filter(g=>!changed.has(g.appid)))assert.deepEqual(b.report.games.find(h=>h.appid===g.appid),g,'Unchanged game judgment/evidence changed '+g.appid);
 const compact=report=>report.games.map(g=>({appid:g.appid,name:g.name,status:g.status,positive:g.positive,concerns:g.concerns,missing:g.missing.filter(m=>m.blocking_worth_trying),objective_core:g.objective_core,core_question:g.core_experience_question}));
 results.push({style,input_profile:a.profile,before:compact(a.report),after:compact(b.report),before_counts:Object.fromEntries(['supported','caution','insufficient','conflict'].map(s=>[s,a.report.games.filter(g=>g.status===s).length])),after_counts:Object.fromEntries(['supported','caution','insufficient','conflict'].map(s=>[s,b.report.games.filter(g=>g.status===s).length]))});
}
const initial=[];for(const [label,release]of [['before',old],['after',updated]]){const p=await createPilot({synthetic:true,release,candidatePolicy:CANDIDATE_POLICY});const games=p.planner.report().games;initial.push({label,games:games.map(g=>({appid:g.appid,name:g.name,status:g.status,blocking:g.missing.filter(m=>m.blocking_worth_trying)})),
 data_blocked:games.filter(g=>g.missing.some(m=>m.blocking_worth_trying&&!m.remediation.question_resolvable)).map(g=>g.appid),
 D2_blocked:games.filter(g=>g.missing.some(m=>m.blocking_worth_trying&&['core_D2','catalog_mapping_D2'].includes(m.id))).map(g=>g.appid),
 core_D2:games.filter(g=>g.missing.some(m=>m.id==='core_D2')).map(g=>g.appid),mapping_D2:games.filter(g=>g.missing.some(m=>m.id==='catalog_mapping_D2')).map(g=>g.appid)});assert.equal(p.planner.exposureCount(),0);}
save('internal-diagnostics.json',{holdout_overlap:'not_checked',actual_question_paths:false,styles:results,initial,unchanged_games_exactly_preserved:23,same_profiles:true,question_definitions_identical:true});
save('response-control.json',{source:'recommender-mvp/feature-discovery-trial-2026-12-03/responses.json',profiles:64,changes:[],added_slots:[],supplemented_comparison_required:false,note:'The original registry already contains E_REALTIME/Q02_a. New mappings consume exactly its existing shared response; no core, VR or noncombat answers added.'});
sourceCheck();console.log(JSON.stringify({styles:results.map(r=>({style:r.style,before:r.before_counts,after:r.after_counts})),initial:initial.map(({label,data_blocked,D2_blocked,core_D2,mapping_D2})=>({label,data_blocked,D2_blocked,core_D2,mapping_D2}))}));
