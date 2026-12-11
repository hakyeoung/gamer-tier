// Pure selector: no filesystem, session, oracle, fixture IDs, evaluator or future answers.
import {createHash} from 'node:crypto';
const sha=s=>createHash('sha256').update(s).digest('hex');
const compareTuple=(a,b)=>{for(let i=0;i<a.length;i++)if(a[i]!==b[i])return b[i]-a[i];return 0;};
export const fineCompare=(a,b)=>compareTuple(a.priority,b.priority)||a.key.localeCompare(b.key,'en');
export function makeContext(input,groups,bindings){
 const prune=keys=>{const set=new Set(keys);for(const [a,b]of input.definitions.dominance)if(set.has(a)&&set.has(b))set.delete(b);return [...set].sort();};
 const native=new Map(input.games.map(g=>[g.appid,new Set(input.rows.filter(r=>r.appid===g.appid&&r.status==='confirmed').map(r=>r.key))]));
 const pair=(r,c)=>prune([...native.get(r)].filter(k=>native.get(c).has(k)).concat(input.bridges.filter(e=>e.source===r&&e.target===c||e.source===c&&e.target===r).flatMap(e=>e.keys)));
 return {seed:input.definitions.seed,groups:groups.map(g=>({id:g.id,version:g.version,appids:g.members.map(m=>m.appid)})),bindings,
  staticFor(refs,c){const pairs=[...new Set(refs)].map(r=>({reference:r,keys:pair(r,c)}));return {keys:prune(pairs.flatMap(p=>p.keys)),pairs};}};
}
const covers=(task,id)=>task.kind==='core_experience'?task.appid===id:task.blocking.some(b=>b.appid===id);
export function choose(view,state,arm,context){
 if(view.at_limit)return {task_key:null,selected:null,ranked:[],state:{focus:null},reason:'budget_limit'};
 if(view.activity_key)return {task_key:view.activity_key,selected:null,ranked:[],state:{focus:null},reason:'common_initial_activity'};
 if(arm==='S0')return {task_key:view.fine_key,selected:null,ranked:[],state:{focus:null},reason:'existing_fine'};
 const tasks=[...view.tasks].sort(fineCompare),rset=[...new Set(view.refs)].sort((a,b)=>a-b);
 const ranked=[];
 for(const g of view.games){
  if(!view.N.includes(g.appid)||['supported','caution','conflict'].includes(g.status))continue;
  const core=view.core[g.appid];
  // Unknown/neutral core cannot be completed by more private control questions.
  // Shared answers for this game remain globally applicable when asked for others.
  if(core!==undefined&&core!=='like')continue;
  const askable=tasks.filter(t=>covers(t,g.appid));if(!askable.length)continue;
  const matched=context.staticFor(rset,g.appid),L=new Set(),A=new Set();
  for(const b of context.bindings.filter(b=>b.appid===g.appid&&b.confirmed&&b.scoreable)){
   const v=view.observed[b.slot];if(v==='like')L.add(b.slot);if(v==='avoid')A.add(b.slot);
  }
  const H=Number(core==='like'&&g.missing.some(m=>m.remediation?.category==='control_time_preference'&&m.remediation.question_resolvable));
  const B=Number(context.groups.some(group=>view.interested.includes(group.id+'@'+group.version)&&group.appids.includes(g.appid)));
  const C=matched.keys.length,tuple=arm==='S3Q2'?[H,L.size,-A.size,B,C]:[C];
  ranked.push({appid:g.appid,tuple,H,L:[...L].sort(),A:[...A].sort(),B,C,matched:matched.keys,reference_support:matched.pairs,
   askable_keys:askable.map(t=>t.key),tie:sha(context.seed+'/'+rset.join(',')+'/'+g.appid)});
 }
 ranked.sort((a,b)=>compareTuple(a.tuple,b.tuple)||a.tie.localeCompare(b.tie,'en'));
 const hasSignal=ranked.some(c=>c.H||c.L.length||c.A.length||c.B);
 if(!ranked.length||!rset.length&&(arm!=='S3Q2'||!hasSignal))return {task_key:view.fine_key,selected:null,ranked,state:{focus:null},reason:ranked.length?'no_reference_fine_fallback':'no_eligible_candidate_fine_fallback'};
 // S1 keeps its current candidate until completion/conflict/noninformative core/no askable requirement.
 // S3 recomputes at every observed answer; H protects finishing known positive cores.
 const selected=arm==='S3Q2'?ranked[0]:ranked.find(c=>c.appid===state.focus)??ranked[0];
 const relevant=tasks.filter(t=>selected.askable_keys.includes(t.key));
 const task=arm==='S1Q1'?relevant[0]:relevant.find(t=>t.kind==='core_experience')??relevant[0];
 return {task_key:task?.key??null,selected:selected.appid,ranked,state:{focus:selected.appid},reason:state.focus===selected.appid?'continue_focus':arm==='S3Q2'?'observed_adaptive_selection':'static_union_selection'};
}
