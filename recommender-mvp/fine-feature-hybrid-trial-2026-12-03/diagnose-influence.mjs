import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {here,read,save,text,hash,locks} from './common.mjs';
locks();const routes=readFileSync(new URL('results.jsonl',here),'utf8').trim().split('\n').map(JSON.parse),byId=new Map(routes.map(r=>[r.id,r])),arms=['F1','F2','F3'];
const equality={};for(const arm of ['F2','F3']){const rs=routes.filter(r=>r.arm===arm);equality[arm+'_vs_F1']={same_question_answer_change_traces:rs.filter(r=>r.canonical_trace_hash===byId.get(r.profile_id+'/F1').canonical_trace_hash).length,same_raw_finals:rs.filter(r=>r.final_hash===byId.get(r.profile_id+'/F1').final_hash).length,same_full_core_order_steps:rs.reduce((n,r)=>n+r.trace.filter((t,i)=>hash(t.hybrid.ordered)===hash(byId.get(r.profile_id+'/F1').trace[i].hybrid.ordered)).length,0)};}
const diagnostics={},controlTriples=new Set(),statesWithHNVariation=[],timing=[];
for(const arm of arms){const out={};for(const k of ['K1','K0']){const rs=routes.filter(r=>r.arm===arm&&r.knowledge===k);let sameProtectedPrefixHNVariation=0,headProtectedPrefixHNVariation=0,headComparable=0,headRVaries=0,headAlreadyBest=0,noncoreFirst=0,topRAllEqual=0;
 for(const r of rs)for(const t of r.trace){const h=t.hybrid,labels=h.labels,hIndex=labels.indexOf('H'),cost=labels.indexOf('-N'),core=h.cores,protectedLength=labels.indexOf('F')+1;
  for(const c of core)controlTriples.add([c.priority[labels.indexOf('C')],c.priority[labels.indexOf('B')],c.priority[labels.indexOf('U')]].join(','));
  const groups=new Map();for(const c of core){const key=JSON.stringify(c.priority.slice(0,protectedLength));if(!groups.has(key))groups.set(key,[]);groups.get(key).push(c);}
  if([...groups.values()].some(cs=>new Set(cs.map(c=>JSON.stringify([c.priority[hIndex],c.priority[cost]]))).size>1)){sameProtectedPrefixHNVariation++;statesWithHNVariation.push({route:r.id,step:t.step});}
  const first=core.find(c=>c.key===h.original_task);if(!first){noncoreFirst++;continue;}
  const headPrefix=core.filter(c=>JSON.stringify(c.priority.slice(0,protectedLength))===JSON.stringify(first.priority.slice(0,protectedLength)));
  if(new Set(headPrefix.map(c=>JSON.stringify([c.priority[hIndex],c.priority[cost]]))).size>1)headProtectedPrefixHNVariation++;
  const insert=arm==='F1'?labels.indexOf('-L'):arm==='F2'?cost+1:protectedLength,head=core.filter(c=>JSON.stringify(c.priority.slice(0,insert))===JSON.stringify(first.priority.slice(0,insert)));
  if(head.length>=2)headComparable++;if(new Set(head.map(c=>c.R)).size>1){headRVaries++;if(first.R===Math.max(...head.map(c=>c.R)))headAlreadyBest++;}else topRAllEqual++;
 }
 out[k]={steps:rs.reduce((n,r)=>n+r.trace.length,0),noncoreFirst,sameProtectedPrefixHNVariation,headProtectedPrefixHNVariation,headComparable,headRVaries,headAlreadyBest,topRAllEqual};
 }diagnostics[arm]=out;}
for(const r of routes.filter(r=>r.arm==='F1'&&r.knowledge==='K1')){const base=byId.get(r.profile_id+'/F0');for(const t of r.trace.filter(t=>t.new_decisions.some(g=>g.status==='supported'))){for(const d of t.new_decisions.filter(g=>g.status==='supported')){const before=base.trace.find(x=>x.new_decisions.some(g=>g.appid===d.appid&&g.status==='supported'));if(before&&before.step!==t.step)timing.push({profile_id:r.profile_id,appid:d.appid,F0:before.step,F1:t.step,delta:t.step-before.step});}}}
const result={holdout_overlap:'not_checked',equality,core_C_B_U_values:[...controlTriples],diagnostics,statesWithHNVariation:statesWithHNVariation.slice(0,30),paired_supported_timing_changes:timing};save('influence-diagnostics.json',result);
let md='# F2/F3가 추가 선택 효과를 보이지 않은 이유\n\n새 정책을 만들지 않은 사후 구조 진단이다. 원래 벡터와 관찰된 core 목록만 읽었다.\n\n|비교|동일 질문·응답·판정 변화 경로 /64|동일 raw 최종 결과 /64|동일 전체 core 순서 시점 /768|\n|---|---|---|---|\n';for(const [label,e]of Object.entries(equality))md+=`|${label}|${e.same_question_answer_change_traces}|${e.same_raw_finals}|${e.same_full_core_order_steps}|\n`;
md+=`\ncore C/B/U의 실제 값 조합은 ${[...controlTriples].join('; ')}뿐이었다. 따라서 이 v2 입력에서 F2가 R을 C/B/U 앞으로 이동해도 F1과 core 비교 결과가 같다. legacy penalty는 별도 단위 검증했지만 실제 64프로필은 v2여서 legacy not_now 경로를 실행하지 않았다.\n\n|정책/K|전체 시점|원래 첫 질문 비core|같은 P/G/T/F 안 H·비용이 다양한 시점|첫 core의 P/G/T/F 그룹 내 H·비용 다양|R 이전 기준이 같은 head≥2|head에서 R도 다름|그중 원래 core가 이미 최대 R|\n|---|---|---|---|---|---|---|---|\n`;
for(const arm of arms)for(const k of ['K1','K0']){const x=diagnostics[arm][k];md+=`|${arm}/${k}|${x.steps}|${x.noncoreFirst}|${x.sameProtectedPrefixHNVariation}|${x.headProtectedPrefixHNVariation}|${x.headComparable}|${x.headRVaries}|${x.headAlreadyBest}|\n`;}
md+='\nF3는 아래쪽 core 순서를 다르게 만들 가능성과 실제 첫 질문을 바꿀 가능성을 분리해서 읽어야 한다. 위 head 진단은 원래 첫 질문이 core인 시점의 R 앞 동률 집합만 본다. 상위 활동 G/준비 T가 다른 후보, 이미 원래 순서의 최대 R인 core, 원래 첫 자리가 비core인 시점은 추가 선택 변경으로 연결되지 않을 수 있다. 비교 기회 자체가 없었다는 주장과도 다르다.\n\n## 같은 후보의 supported 완료 순번이 달라진 원장\n\n이 원장은 raw supported 중 full-input caution인 경우도 포함할 수 있으므로 적합 후보 집계와 혼동하지 않는다. 실제 S*의 공통 발견 시점 비교는 METRICS.md에 있다.\n\n|입력|게임 ID|F0|F1|차이|\n|---|---|---|---|---|\n';for(const row of timing)md+=`|${row.profile_id}|${row.appid}|${row.F0}|${row.F1}|${row.delta}|\n`;
text('INFLUENCE-DIAGNOSTICS.md',md);locks();console.log(JSON.stringify(result,null,2));
