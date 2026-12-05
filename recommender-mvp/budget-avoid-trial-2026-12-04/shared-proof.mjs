import assert from 'node:assert/strict';
import {save,locks,pilot,provide,slotKey} from './common.mjs';
import {makeView} from './runner.mjs';
import {choose} from './selector.mjs';
locks();const cases=[];
for(const qid of ['E_AUTO_MOVE','E_MANUAL']){const p=await pilot({refs:[],owned:[2379780]},12),q=p.planner.resolve(p.planner.registry.questions.find(q=>q.id===qid));provide(p,{kind:'experience',key:'experience:'+q.id+'@'+q.version,question:q},q.targets.map(t=>({slot:slotKey(t),value:'avoid'})));
 const plan=p.planner.plan(),view=makeView(p,plan,p.planner.report(),'B'),choice=choose(view,'B'),t=plan.candidates.find(t=>t.question.id==='E_REALTIME');assert(t);const bindings=t.question.bindings.filter(b=>b.usable).map(b=>b.appid),negative=bindings.filter(id=>choice.negative_appids.includes(id)),viable=bindings.filter(id=>choice.viable_supported_paths.includes(id));assert(negative.length&&viable.length);const ranked=choice.ordered.find(x=>x.key===t.key);assert(!ranked.demoted);assert.deepEqual(ranked.extended,[t.priority[0],0,...t.priority.slice(1)]);if(plan.next_question.key===t.key)assert.equal(choice.key,t.key);cases.push({explicit_initial_observation:qid+'=avoid',owned:[2379780],protected_shared_task:t.key,original_next:plan.next_question.key,policy_next:choice.key,mixed_negative:negative,mixed_supported_possible:viable,original_vector:t.priority,extended_vector:ranked.extended,unchanged:true,scope:'One explicit observation diagnostic, not a new primary user route'});
}
save('shared-protection.json',{passed:true,cases,holdout_overlap:'not_checked'});console.log(JSON.stringify({passed:true,cases:cases.length}));
