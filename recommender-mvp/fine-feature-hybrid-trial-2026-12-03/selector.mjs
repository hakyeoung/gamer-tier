// Pure question ordering. No files, hidden profiles, oracle, future answers or candidate lock.
export const baseLabels=['P','T','F','H','-N','C','B','U','-L'];
export function labelsFor(length,activity={}){
 if(length===9)return [...baseLabels];
 if(length!==10)throw new Error('Unreviewed Fine vector length '+length);
 return activity.response==='not_now'?[...baseLabels.slice(0,-1),'legacy_penalty','-L']:['P','G',...baseLabels.slice(1)];
}
export const tupleCompare=(a,b)=>{if(a.length!==b.length)throw new Error('Inconsistent vector lengths');for(let i=0;i<a.length;i++)if(a[i]!==b[i])return b[i]-a[i];return 0;};
export const fineCompare=(a,b)=>tupleCompare(a.priority,b.priority)||a.key.localeCompare(b.key,'en');
export function extended(task,labels,arm,R){
 if(arm==='F0')return [...task.priority];
 const index=arm==='F1'?labels.indexOf('-L'):arm==='F2'?labels.indexOf('-N')+1:arm==='F3'?labels.indexOf('F')+1:-1;
 if(index<0)throw new Error('Unknown policy '+arm);
 return [...task.priority.slice(0,index),R,...task.priority.slice(index)];
}
export function ordering(tasks,labels,arm,context,refs){
 refs=[...new Set(refs)].sort((a,b)=>a-b);
 const original=[...tasks].sort(fineCompare),slots=[];
 const cores=original.filter((t,i)=>{if(t.kind!=='core_experience')return false;slots.push(i);return true;}).map(t=>{
  const evidence=context.staticFor(refs,t.appid);return {...t,R:evidence.keys.length,roots:evidence.keys,reference_support:evidence.pairs,extended:extended(t,labels,arm,evidence.keys.length)};
 });
 const rearranged=[...cores].sort((a,b)=>tupleCompare(a.extended,b.extended)||a.key.localeCompare(b.key,'en'));
 const result=[...original];slots.forEach((slot,i)=>result[slot]=rearranged[i]);
 return {original:original.map(t=>t.key),ordered:result.map(t=>t.key),slots,cores,rearranged:rearranged.map(t=>t.key)};
}
export function choose(view,arm,context){
 const o=ordering(view.tasks,view.labels,arm,context,view.refs);
 const first=view.activity_key??(view.at_limit||view.stopped?null:o.ordered[0]??null);
 const differentR=o.cores.length>=2&&new Set(o.cores.map(t=>t.R)).size>1;
 const changed=o.original.some((key,i)=>key!==o.ordered[i]);
 return {task_key:first,original_task:view.fine_key,changed_selection:first!==view.fine_key,order_changed:changed,
  comparison_possible:o.cores.length>=2,R_varies:differentR,selection_opportunity:differentR&&!view.activity_key&&!view.at_limit&&!view.stopped&&view.tasks.some(t=>t.key===view.fine_key&&t.kind==='core_experience'),
  labels:view.labels,...o};
}
