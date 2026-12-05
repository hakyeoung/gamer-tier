import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {baseLabels,labelsFor,extended,fineCompare,tupleCompare,ordering,choose} from './selector.mjs';
import {json,read,sourceCheck} from './common.mjs';
import {makeContext} from '../feature-discovery-trial-2026-12-03/selector.mjs';
import {loadNew} from '../feature-data-enrichment-2026-12-03/loader.mjs';
import {pilotFor} from '../feature-discovery-trial-2026-12-03/shared.mjs';
const context=read('public-context.json'),make=input=>makeContext(input,context.groups,context.bindings),real=make(context.input);
const task=(id,priority,kind='core_experience')=>({kind,key:kind+':'+id,appid:id,priority}),mock={staticFor:(refs,id)=>({keys:Array.from({length:id%5},(_,i)=>'root'+i),pairs:[]})};
const tasks=[task(1,[1,4,0,1,-1,0,1,1,-10]),task(2,[1,4,0,1,-1,0,1,1,-11]),task(3,[1,3,0,1,-1,0,1,1,-9],'experience'),task(4,[1,1,0,1,-2,0,1,1,-1])];
test('exact insertion points with G and legacy transform retained',()=>{
 for(const activity of [{},{group_key:'x'},{response:'not_now'}]){const labels=labelsFor(Object.keys(activity).length?10:9,activity),t=task(1,labels.map((_,i)=>i));for(const arm of ['F1','F2','F3']){const out=extended(t,labels,arm,17);assert.deepEqual(out.filter(x=>x!==17),t.priority);const at=arm==='F1'?labels.indexOf('-L'):arm==='F2'?labels.indexOf('-N')+1:labels.indexOf('F')+1;assert.equal(out[at],17);}}
});
test('core slots fixed; shared and private control never receive fake zero R',()=>{
 for(const arm of ['F0','F1','F2','F3']){const o=ordering(tasks,baseLabels,arm,mock,[]);for(let i=0;i<o.original.length;i++)if(!o.slots.includes(i))assert.equal(o.original[i],o.ordered[i]);assert.deepEqual(new Set(o.original),new Set(o.ordered));}
});
test('equal R preserves entire original order and stable key tie, every arm',()=>{
 const equal={staticFor:()=>({keys:['one'],pairs:[]})};for(const arm of ['F0','F1','F2','F3']){const o=ordering(tasks,baseLabels,arm,equal,[]);assert.deepEqual(o.ordered,o.original);}
});
test('upper P/G/T/F priorities cannot be invaded and ordering is transitive',()=>{
 for(const activity of [{},{group_key:'g'},{response:'not_now'}]){const labels=labelsFor(Object.keys(activity).length?10:9,activity),all=Array.from({length:18},(_,i)=>task(i,labels.map((l,j)=>l==='-L'?-i:(i*(j+3)+j)%3)));
  for(const arm of ['F1','F2','F3']){const o=ordering(all,labels,arm,mock,[]),map=new Map(o.cores.map(c=>[c.key,c])),n=labels.indexOf('F')+1;for(let i=0;i<o.original.length;i++)assert.deepEqual(map.get(o.original[i]).priority.slice(0,n),map.get(o.ordered[i]).priority.slice(0,n));
   const cs=o.cores;for(const a of cs)for(const b of cs)for(const c of cs)if(tupleCompare(a.extended,b.extended)<=0&&tupleCompare(b.extended,c.extended)<=0)assert(tupleCompare(a.extended,c.extended)<=0);
  }
 }
});
test('R=0 remains eligible and arbitrary candidate/reference permutations do not matter',()=>{
 for(const arm of ['F0','F1','F2','F3'])assert.deepEqual(ordering(tasks,baseLabels,arm,mock,[2,1]),ordering([...tasks].reverse(),baseLabels,arm,mock,[1,2,1]));
});
test('all approved game/reference pairs invariant to duplicated sources and direct edges',()=>{
 const input=context.input,doubled={...input,rows:[...input.rows,...input.rows],bridges:[...input.bridges,...input.bridges]},dupe=make(doubled);
 for(const g of input.games)for(const refs of [[],[262060],[250900,262060],[262060,250900,262060]])assert.deepEqual(real.staticFor([...new Set(refs)].sort((a,b)=>a-b),g.appid),dupe.staticFor([...new Set(refs)].sort((a,b)=>a-b),g.appid));
});
test('B-Choice and noncore winner are preserved regardless of R',()=>{
 for(const arm of ['F1','F2','F3'])for(const activity_key of ['activity:choice',null]){const t=task(99,[2,9,9,9,9,9,9,9,9],'experience'),view={tasks:[...tasks,t],labels:baseLabels,refs:[],fine_key:activity_key??t.key,activity_key,at_limit:false,stopped:false};assert.equal(choose(view,arm,mock).task_key,view.fine_key);}
});
test('hidden future profiles are inaccessible to selector at the same observed prefix',()=>{
 const view={tasks,labels:baseLabels,refs:[1],fine_key:tasks[0].key,activity_key:null,at_limit:false,stopped:false};
 for(const arm of ['F0','F1','F2','F3']){const other={...view,future_answers:{a:'avoid'},oracle:['unrelated']},poison={...view};for(const k of ['future_answers','oracle','profile'])Object.defineProperty(poison,k,{get(){throw Error('leak');}});assert.deepEqual(choose(view,arm,mock),choose(other,arm,mock));assert.deepEqual(choose(view,arm,mock),choose(poison,arm,mock));}
});
test('actual enriched initial planner vectors, N and blocking remain original',async()=>{
 const release=await loadNew(),configs=json('recommender-mvp/feature-discovery-trial-2026-12-03/public-inputs.json').configs;
 for(const config of configs){const p=await pilotFor(release,config),plan=p.planner.plan(),view={tasks:plan.candidates.map(t=>({kind:t.kind,key:t.key,appid:t.question.appid??null,priority:t.priority})),labels:labelsFor(plan.candidates[0]?.priority.length??9,p.activity?.snapshot()),refs:config.refs,fine_key:plan.next_question?.key??null,activity_key:plan.next_question?.kind==='activity_group'?plan.next_question.key:null,at_limit:false,stopped:Boolean(plan.stop_reason)};
  assert.equal(choose(view,'F0',real).task_key,view.fine_key);for(const t of plan.candidates.filter(t=>t.kind==='core_experience')){assert(config.N.includes(t.question.appid));assert(![2074480,4914600,615120,1125240].includes(t.question.appid));}
 }
});
test('original files and response table preserved, no supplementary values',()=>{sourceCheck();assert.deepEqual(read('protocol.json').response_additions,[]);});
