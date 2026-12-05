// Pure total ordering over currently observed engine results and valid tasks.
// No hidden table, oracle, game title or target-game list is read here.
const compare=(a,b)=>{for(let i=0;i<a.extended.length;i++)if(a.extended[i]!==b.extended[i])return b.extended[i]-a.extended[i];return a.key.localeCompare(b.key,'en');};
export function choose(view,arm){
 const supported=new Set(view.potential.games.filter(g=>g.status==='supported').map(g=>g.appid));
 const viable=view.paths.filter(p=>supported.has(p.appid)&&p.required_question_count<=view.remaining&&p.question_keys.length>0).map(p=>p.appid).sort((a,b)=>a-b);
 const negative=new Set(view.games.filter(g=>g.status!=='conflict'&&g.concerns.some(e=>e.response==='avoid'&&['objective_feature_preference_link','scoped_information_preference'].includes(e.kind))&&!supported.has(g.appid)).map(g=>g.appid));
 const tasks=view.tasks.map(t=>{const privateId=t.kind==='core_experience'?t.appid:t.question_id?.startsWith('E_X')&&t.required_appids.length===1?t.required_appids[0]:null;
  const demote=arm==='B'&&viable.length>0&&t.priority[0]===1&&privateId!==null&&negative.has(privateId);
  return {...t,private_id:privateId,demoted:demote,extended:arm==='B'?[t.priority[0],demote?-1:0,...t.priority.slice(1)]:[...t.priority]};
 }).sort(compare);
 return {key:view.activity_key??(view.stopped?null:tasks[0]?.key??null),viable_supported_paths:viable,negative_appids:[...negative].sort((a,b)=>a-b),ordered:tasks.map(t=>({key:t.key,demoted:t.demoted,private_id:t.private_id,priority:t.priority,extended:t.extended})),demoted:tasks.filter(t=>t.demoted).map(t=>t.key)};
}
