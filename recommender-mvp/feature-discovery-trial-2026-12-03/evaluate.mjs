// Evaluator only. Hidden whole preference tables are never imported by selector.mjs.
import {createDevelopmentSession} from '../development-session.mjs';
import {importResponseProfile} from '../response-profile.mjs';
import {recommendWithDDCampaignReview} from '../dd-campaign-application.mjs';
import {compactGame} from './shared.mjs';
export function fullOracle(release,profile,context,config){
 const questions={},experience_answers={},core_experiences={};
 for(const q of context.questions)for(const t of q.targets){const key=t.experience_id?'experience:'+t.experience_id:t.facet_id?t.question_id+'/'+t.facet_id:t.question_id,v=profile.slots[key];
  if(t.experience_id)experience_answers[t.experience_id]=v;else if(t.facet_id)(questions[t.question_id]??={})[t.facet_id]=v;else questions[t.question_id]=v;
 }
 for(const g of release.features.games)core_experiences[g.appid]={response:profile.core[g.appid],evidence_ref:g.dimensions.D3.evidence_ref};
 const session=createDevelopmentSession(release.input);
 importResponseProfile(session,{schema_version:'response-profile/1',profile:{id:'frozen-evaluator:'+profile.id,version:1,kind:'synthetic',source:{kind:'synthetic_test',reference:'frozen-whole-table'}},questions,experience_answers,core_experiences},release.features);
 const games=recommendWithDDCampaignReview(session,release.features).games.filter(g=>config.N.includes(g.appid));
 return {profile_id:profile.id,N:config.N,P:config.N.filter(id=>profile.core[id]==='like'),
  ...Object.fromEntries(['supported','caution','conflict','insufficient'].map(status=>[status,games.filter(g=>g.status===status).map(g=>g.appid)])),games:games.map(compactGame)};
}
export function routeMetrics(route,oracle,config,context){
 const final=route.final,steps=route.trace,N=config.N,inside=id=>N.includes(id),getFinal=id=>final.find(g=>g.appid===id);
 const coreSteps=Object.fromEntries(steps.filter(t=>t.kind==='core_experience').map(t=>[t.core_appid,t.step]));
 const P_discovered=steps.filter(t=>t.kind==='core_experience'&&t.answers[0]?.value==='like').map(t=>t.core_appid).filter(inside);
 const S_discovered=oracle.supported.filter(id=>getFinal(id).status==='supported');
 const decisionSteps={};for(const t of steps)for(const change of t.new_decisions)decisionSteps[change.appid]??=t.step;
 const firstS=oracle.supported.map(id=>({appid:id,step:steps.find(t=>t.new_decisions.some(g=>g.appid===id&&g.status==='supported'))?.step??null}));
 const refGroups=new Set(context.groups.filter(g=>g.members.some(m=>config.refs.includes(m.appid))).map(g=>g.id));
 const unrelated=id=>config.refs.length>0&&!context.groups.some(g=>refGroups.has(g.id)&&g.members.some(m=>m.appid===id));
 const inventory=id=>context.input.games.find(g=>g.appid===id);
 const per_game=N.map(id=>{const g=getFinal(id),initial=route.initial.find(g=>g.appid===id),o=oracle.games.find(g=>g.appid===id),native=inventory(id).comparison_keys_confirmed.length;
  const common=route.static_counts[id],dataGap=initial.missing.some(m=>!m.remediation.question_resolvable),oracleData=o.missing.some(m=>!m.remediation.question_resolvable);
  const exposure=steps.filter(t=>t.binding_appids.includes(id)),specific=steps.filter(t=>t.core_appid===id||t.kind==='experience'&&t.question_id.startsWith('E_X')&&t.binding_appids.includes(id));
  return {appid:id,name:g.name,native_C:native,native_bin:native===0?'native_zero':native<=3?'native_low':'native_high',common_C:common,zero_common:common===0,initial_data_gap:dataGap,full_input_data_gap:oracleData,
   reference_links:config.refs.filter(r=>route.static_pair_counts[id][r]>0),unrelated_activity:unrelated(id),
   oracle:o.status,core_preference:oracle.P.includes(id)?'like':null,final_status:g.status,core_step:coreSteps[id]??null,decision_step:decisionSteps[id]??null,
   binding_exposures:exposure.length,specific_exposures:specific.length,resolved_requirements:steps.reduce((n,t)=>n+t.resolved.filter(x=>x.appid===id).length,0),
   initial_control_gaps:initial.missing.filter(m=>m.remediation.category==='control_time_preference').length,remaining_control_gaps:g.missing.filter(m=>m.remediation.category==='control_time_preference').length,
   remaining_control_ids:g.missing.filter(m=>m.remediation.category==='control_time_preference').map(m=>m.id),
   S_missed:oracle.supported.includes(id)&&g.status!=='supported',P_discovered:P_discovered.includes(id)};
 });
 const conflict=oracle.conflict.map(id=>({appid:id,step:steps.find(t=>t.new_decisions.some(g=>g.appid===id&&g.status==='conflict'))?.step??null}));
 return {profile_id:route.profile_id,arm:route.arm,config_id:route.config_id,pattern:route.pattern,knowledge:route.knowledge,N:N.length,questions:steps.length,
  P_total:oracle.P.length,P_discovered:P_discovered.length,P_discovered_ids:P_discovered,S_total:oracle.supported.length,S_discovered:S_discovered.length,S_discovered_ids:S_discovered,S_missed:oracle.supported.length-S_discovered.length,
  caution_total:oracle.caution.length,caution_discovered:oracle.caution.filter(id=>getFinal(id).status==='caution').length,conflict_total:oracle.conflict.length,conflict_discovered:conflict.filter(x=>x.step!==null).length,
  completed:final.filter(g=>g.status!=='insufficient').length,final_counts:Object.fromEntries(['supported','caution','insufficient','conflict'].map(s=>[s,final.filter(g=>g.status===s).length])),
  first_S_step:firstS.filter(x=>x.step!==null).length?Math.min(...firstS.filter(x=>x.step!==null).map(x=>x.step)):null,S_completion_steps:firstS,conflict_steps:conflict,
  unnecessary_questions:steps.filter(t=>t.specific_after_decision).length+route.duplicate_slots,
  no_blocking_progress_questions:steps.filter(t=>t.kind!=='activity_group'&&!t.resolved.length&&!t.new_decisions.length).length,
  unnecessary_private_after_decision:steps.filter(t=>t.specific_after_decision).length,
  duplicate_slot_exposures:route.duplicate_slots,
  new_activity_P:P_discovered.filter(unrelated).length,new_activity_S:S_discovered.filter(unrelated).length,
  zero_common_P:P_discovered.filter(id=>route.static_counts[id]===0).length,zero_common_S:S_discovered.filter(id=>route.static_counts[id]===0).length,
  supported_outside_full_S:final.filter(g=>g.status==='supported'&&!oracle.supported.includes(g.appid)).map(g=>({appid:g.appid,full_status:oracle.games.find(o=>o.appid===g.appid).status})),
  core_positive_controls_resolved:per_game.filter(g=>g.P_discovered).reduce((n,g)=>n+g.initial_control_gaps-g.remaining_control_gaps,0),
  core_positive_controls_remaining:per_game.filter(g=>g.P_discovered).reduce((n,g)=>n+g.remaining_control_gaps,0),
  per_game};
}
