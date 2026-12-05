import {readFileSync,writeFileSync} from 'node:fs';
const {results}=JSON.parse(readFileSync(new URL('sessions.json',import.meta.url)));
const lines=['# 세션별 경로와 판정','', '고정/자연은 B-Choice 처리 조건이다. 질문이 생략된 세션은 선택 관측 없음으로 표시한다. 각 게임의 근거·우려·공백과 결과 화면의 구획별 표시 순서는 sessions.json의 games와 display에 있다.',''];
for(const r of results){
 const action=r.steps.find(s=>s.kind==='activity_group');
 const known=r.steps.filter(s=>s.kind!=='activity_group'&&s.answers.some(v=>!['unknown','uncertain'].includes(v)));
 const counts=games=>Object.entries(games.reduce((a,g)=>(a[g.status]=(a[g.status]??0)+1,a),{})).map(([k,v])=>k+' '+v).join(', ');
 lines.push('## '+r.name+' '+(r.person?'B':'A')+' / '+r.strategy,'',r.story,'','활동 선택 '+(action? action.requested+' → '+action.selected+' (선택지 '+action.options.map(o=>o.value).join(', ')+')':'질문 미노출')+'. 실제 '+counts(r.games)+'. 전체 '+counts(r.full)+'.','',
 '|순서|질문|응답|판단 후보 수|해소된 필수 공백 수|','|---:|---|---|---:|---:|');
 r.steps.forEach((s,i)=>lines.push('|'+[i+1,s.title+' ('+s.key+')',s.answers.join(', '),s.core?1:new Set(s.bindings).size,s.resolved.length].join('|')+'|'));
 lines.push('');console.log(r.name,r.person,r.strategy,action?.selected??'-',known.map(s=>s.key).join(','),counts(r.games),counts(r.full));
}
writeFileSync(new URL('PATHS.md',import.meta.url),lines.join('\n'));

