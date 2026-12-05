import {readFileSync,createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {here,read,json,save,textFile,sourceCheck} from './common.mjs';
sourceCheck();
const deltas=read('s0-deltas.json').deltas,selected=deltas.filter(d=>d.lost_old_discoveries.length||d.added_S_discovered.length),ids=new Set(selected.map(d=>d.profile_id));
const newer=readFileSync(new URL('s0-results.jsonl',here),'utf8').trim().split('\n').map(JSON.parse),older=[];
for await (const line of createInterface({input:createReadStream(new URL('../feature-discovery-trial-2026-12-03/results.jsonl',here)),crlfDelay:Infinity})){
 const r=JSON.parse(line);if(r.arm==='S0'&&ids.has(r.profile_id))older.push(r);
}
const before=read('comparison-before.json'),after=read('comparison-input.json'),names=new Map(after.games.map(g=>[g.appid,g.name])),name=id=>names.get(id),esc=s=>String(s??'없음').replaceAll('|',' / '),answers=t=>t.answers.map(a=>a.slot+'='+a.value).join('; ');
let md='# 발견 이득과 기회비용의 실제 경로\n\n같은 응답표와 S0를 유지한 다섯 입력이다. 질문 순서가 달라진 것은 두 게임의 기존 시간 질문 매핑이 열려 현재 Fine의 커버리지와 미완료 과제가 변했기 때문이다. 숨긴 선호로 다음 질문을 정하지 않았다. 각 질문의 정확한 priority·공유 대상·판정 변화는 두 원본 JSONL에 보존했다.\n';
const cases=[];
for(const d of selected){const a=older.find(r=>r.profile_id===d.profile_id),b=newer.find(r=>r.profile_id===d.profile_id),index=newer.indexOf(b),first=a.trace.findIndex((t,i)=>t.key!==b.trace[i]?.key),targets=[...new Set([...d.lost_old_discoveries,...d.added_S_discovered])];
 const detail=targets.map(id=>{const x=a.final.find(g=>g.appid===id),y=b.final.find(g=>g.appid===id);return {appid:id,name:name(id),before:{status:x.status,blocking:x.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id),core:a.trace.find(t=>t.core_appid===id)?.step??null},after:{status:y.status,blocking:y.missing.filter(m=>m.blocking_worth_trying).map(m=>m.id),core:b.trace.find(t=>t.core_appid===id)?.step??null}};});
 cases.push({profile_id:d.profile_id,first_different_question:first<0?null:first+1,lost:d.lost_old_discoveries,added:d.added_S_discovered,targets:detail});
 md+=`\n## ${d.profile_id}\n\n- 최초 다른 질문: ${first<0?'없음':first+1+'번'}. 기존 S* 발견 손실: ${d.lost_old_discoveries.map(name).join(', ')||'없음'}. 추가 S* 발견: ${d.added_S_discovered.map(name).join(', ')||'없음'}.\n- [새 전체 경로](S0-TRACES.md#r${index}); 이전 경로는 [기존 원장](../feature-discovery-trial-2026-12-03/results.jsonl)의 동일 profile_id / S0.\n\n|대상|이전 상태 / core 질문|보강 상태 / core 질문|보강 예산 종료 시 blocking|\n|---|---|---|---|\n`;
 for(const g of detail)md+=`|${g.name}|${g.before.status} / ${g.before.core??'미노출'}|${g.after.status} / ${g.after.core??'미노출'}|${g.after.blocking.join(', ')||'없음'}|\n`;
 md+='\n|순번|기존 질문 / 같은 표의 응답|보강 질문 / 같은 표의 응답|보강 신규 판정|\n|---|---|---|---|\n';
 for(let i=0;i<Math.max(a.trace.length,b.trace.length);i++){const x=a.trace[i],y=b.trace[i];md+=`|${i+1}|${esc(x?.key)} / ${esc(x?answers(x):'')}|${esc(y?.key)} / ${esc(y?answers(y):'')}|${esc(y?.new_decisions.map(g=>name(g.appid)+':'+g.status).join('; ')||'없음')}|\n`;}
}
save('cases.json',{cases,holdout_overlap:'not_checked'});textFile('CASES.md',md);
md='# 승인된 30게임의 비교 특징 인벤토리\n\nC=confirmed, P=partial, U=unknown. key 수는 source 행의 단순 합계와 다르다. native C=0은 불유사·비선호가 아니다. 전후 모두 같은 30게임이며 직접 관계 15개를 별도로 유지한다. D4/D5의 P 조건이 있는 레코드도 정형 목록 행 수에는 포함된다.\n\n|게임|native C 전→후|native P 전→후|native U 전→후|D4 연산 전→후|D5 진행 전→후|D5 유지 전→후|\n|---|---|---|---|---|---|---|\n';
for(const b of after.games){const a=before.games.find(g=>g.appid===b.appid),counts=(g,s)=>new Set((s==='confirmed'?g.comparison_keys_confirmed:s==='partial'?g.comparison_keys_partial:after.rows.filter(r=>r.appid===g.appid&&r.status===s).map(r=>r.key))??[]).size;
 const unknown=(input,id)=>new Set(input.rows.filter(r=>r.appid===id&&r.status==='unknown').map(r=>r.key)).size;
 md+=`|${b.name}|${counts(a,'confirmed')}→${counts(b,'confirmed')}|${counts(a,'partial')}→${counts(b,'partial')}|${unknown(before,a.appid)}→${unknown(after,b.appid)}|${a.D4_operations}→${b.D4_operations}|${a.D5_progression}→${b.D5_progression}|${a.D5_persistent}→${b.D5_persistent}|\n`;
}
textFile('INVENTORY.md',md);sourceCheck();console.log(JSON.stringify(cases,null,2));
