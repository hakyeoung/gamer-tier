// Optional evaluation UI. Does not answer recommendation questions or alter results.
export const studyUI={enabled:false,checked:false,notice:'',async initialize(api){try{const c=await api('/api/study/config');this.enabled=c.enabled;this.notice=c.notice;}catch{/* Existing deployments keep the original UI. */}},
 panel(){if(!this.enabled)return null;const section=node('section',null,'panel'),label=node('label'),input=node('input');input.type='checkbox';input.id='study-consent';input.checked=this.checked;input.addEventListener('change',()=>{this.checked=input.checked;});label.append(input,document.createTextNode(' 익명 사용자 평가 기록 수집에 동의합니다 (선택)'));const details=node('details');details.append(node('summary','수집·보관 항목 자세히'),node('p',this.notice));section.append(node('h2','사용자 테스트 참여'),label,node('p','동의하지 않아도 추천을 이용할 수 있습니다. 동의한 익명 평가 기록만 발표·문제 분석에 사용하며 30일 보관합니다.'),details);return section;},
 markExposed(state,appids,api){if(!this.enabled)return;const key='study-seen:'+state.attempt_id;let ids=[];try{ids=JSON.parse(sessionStorage.getItem(key)??'[]');}catch{}ids=[...new Set([...ids,...appids])];try{sessionStorage.setItem(key,JSON.stringify(ids));}catch{}if(state.study?.consented)api('/api/study/exposed',{result_id:state.result_id,appids:ids}).catch(()=>{});},
 reset(){this.checked=false;}
};
const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
function button(text,action){const b=node('button',text,'button secondary');b.type='button';b.addEventListener('click',action);return b;}
const interests=[['yes','해보고 싶음'],['maybe','관심은 있지만 확신하기 어려움'],['no','해보고 싶지 않음'],['known','이미 알고 있거나 플레이한 게임'],['unknown','판단하기 어려움']];
const yesNo=[['yes','예'],['no','아니요'],['unknown','판단하기 어려움']];
export function renderStudyFeedback({main,state,api,work,setError,back}){
 const root=node('section',null,'study-feedback');main.append(root);
 root.append(node('h1','사용자 평가 — 추천 결과와 별도'),node('p','평가는 선택 사항이며 기존 추천 결과와 선호 응답을 바꾸지 않습니다. 누락 후보를 보기 전 최초 평가와 확인 후 평가를 나누어 저장합니다.'));
 const loading=node('p','평가 상태를 확인하는 중입니다.');root.append(loading);
 const active=()=>root.isConnected&&main.contains(root);
 const call=(action,body)=>api('/api/study/'+action,body);
 const resultBody={result_id:state.result_id};
 const clear=()=>{root.replaceChildren(node('h1','사용자 평가 — 추천 결과와 별도'));};
 const fail=error=>{if(active())setError(error);};
 const finish=async()=>{await call('finish',resultBody);complete();};
 function complete(){clear();root.append(node('h2','평가가 저장됐습니다'),node('p','추천 결과는 그대로입니다. 추가 평가는 언제든 생략할 수 있습니다.'),button('추천 결과 다시 보기',back));call('session').then(r=>{if(active()&&r.study.receipt)root.append(node('p','접수 번호: '+r.study.receipt.id));}).catch(fail);}
 async function flushSeen(){let appids=[];try{appids=JSON.parse(sessionStorage.getItem('study-seen:'+state.attempt_id)??'[]');}catch{}if(appids.length)await call('exposed',{...resultBody,appids});}
 function saved(){clear();root.append(node('h2','최초 결과 평가를 저장했습니다'),node('p','지금까지의 평가는 고정됩니다. 아래의 추가 확인은 추천을 다시 실행하지 않습니다.'),button('누락 후보 선택 평가하기',()=>work(async()=>{await flushSeen();const r=await call('omitted',resultBody);after(r.games);},fail)),button('추가 확인 없이 평가 마치기',()=>work(finish,fail)),button('추천 결과 다시 보기',back));}
 function formFor(phase,omitted=[]){
  clear();root.append(node('h2',phase==='initial'?'최초 결과를 본 직후 평가':'누락 후보 확인 후의 추가 평가'),node('p',phase==='initial'?'관심 있는 게임이나 답할 수 있는 항목만 골라 주세요. 비워서 저장해도 됩니다.':'이 목록은 추가 추천이 아닙니다. 이미 보유하거나 참고로 선택한 게임, 이전에 제공된 추천 카드, 추가 확인·제외 목록에서 열어 본 게임은 대상에서 제외합니다.'));
  const key='study-draft:'+state.attempt_id+':'+phase;let d;try{d=JSON.parse(sessionStorage.getItem(key));}catch{}d??={submission_id:crypto.randomUUID(),games:{},service:{},omitted:{}};
  const save=()=>{try{sessionStorage.setItem(key,JSON.stringify(d));}catch{}};
  const form=node('form');
  function select(parent,label,values,value,update){const wrap=node('label',label),s=node('select'),empty=node('option','선택하지 않음');empty.value='';s.append(empty);for(const [code,title]of values){const o=node('option',title);o.value=code;s.append(o);}s.value=value??'';s.addEventListener('change',()=>{update(s.value||undefined);save();});wrap.append(s);parent.append(wrap);}
  function area(parent,label,value,update){const wrap=node('label',label),a=node('textarea');a.rows=3;a.maxLength=2000;a.value=value??'';a.addEventListener('input',()=>{update(a.value);save();});wrap.append(a);parent.append(wrap);}
  const recommendation=node('section');recommendation.append(node('h3',phase==='initial'?'제공된 추천 게임 평가':'추천 게임 재평가 (선택)'));
  if(!state.feedback_games.length)recommendation.append(node('p','제공된 추천·조건부 대안이 없습니다. 과정 평가 또는 추가 후보 확인을 이용할 수 있습니다.'));
  for(const g of state.feedback_games){const value=d.games[g.appid]??={appid:g.appid},details=node('details',null,'panel');details.append(node('summary',g.name+' — 선택 평가'));
   select(details,'플레이 관심',interests,value.interest,v=>value.interest=v);select(details,'기존 인지·경험',[['new','이번에 처음 알게 됨'],['known_unplayed','알고 있지만 플레이하지 않음'],['played','이미 플레이함'],['unknown','잘 모르겠음']],value.familiarity,v=>value.familiarity=v);
   select(details,'추천 이유가 내 취향과 맞나요?',[['yes','맞음'],['partly','일부 맞음'],['no','맞지 않음'],['unknown','판단하기 어려움']],value.reason_fit,v=>value.reason_fit=v);area(details,'구체적인 이유 (선택, 개인정보 제외)',value.comment,v=>value.comment=v);recommendation.append(details);
  }if(phase==='initial')form.append(recommendation);
  if(phase==='after'){
   const missing=node('section');missing.append(node('h3','추천되지 않았지만 관심 있는 신규 후보'),node('p','관심 있는 게임만 체크해 주세요. 체크하지 않은 게임은 부정 평가로 처리하지 않습니다.'));
   if(!omitted.length)missing.append(node('p','현재 조건에서 처음 확인할 누락 후보가 없습니다.'));
   for(const g of omitted){const card=node('fieldset',null,'panel');card.append(node('legend',g.name));const image=node('img');image.src='https://cdn.akamai.steamstatic.com/steam/apps/'+g.appid+'/header.jpg';image.alt=g.name;image.loading='lazy';image.style.maxWidth='100%';image.addEventListener('error',()=>image.hidden=true);card.append(image);
    const label=node('label'),c=node('input');c.type='checkbox';c.checked=Boolean(d.omitted[g.appid]);c.addEventListener('change',()=>{if(c.checked)d.omitted[g.appid]={appid:g.appid,interest:'yes'};else delete d.omitted[g.appid];save();});label.append(c,document.createTextNode(' 추천되지 않았지만 해보고 싶음'));card.append(label);
    if(g.introduction)card.append(node('p',g.introduction));else for(const a of g.activities??[])card.append(node('p',a.description));const link=node('a','Steam에서 확인');link.href=g.steam_url;link.target='_blank';link.rel='noopener noreferrer';card.append(link);missing.append(card);
   }form.append(missing);const repeat=node('details');repeat.append(node('summary','기존 추천 게임 다시 평가하기 (선택)'),recommendation);form.append(repeat);
  }
  const service=node('fieldset',null,'panel');service.append(node('legend','질문 과정 평가 (모두 선택)'));
  for(const [id,label]of [['questions_clear','질문 의미를 이해하기 쉬웠나요?'],['preferences_expressible','내 선호를 적절하게 표현할 수 있었나요?'],['too_many_questions','질문 수·과정이 부담스러웠나요?'],['reasons_convincing','추천 이유가 납득됐나요?']])select(service,label,yesNo,d.service[id],v=>d.service[id]=v);
  const hard=node('details');hard.append(node('summary','답하기 어려웠던 질문 선택 (선택)'));for(const q of state.history??[]){const label=node('label'),c=node('input');c.type='checkbox';c.checked=(d.service.hard_question_ids??[]).includes(q.id);c.addEventListener('change',()=>{const ids=new Set(d.service.hard_question_ids??[]);if(c.checked)ids.add(q.id);else ids.delete(q.id);d.service.hard_question_ids=[...ids];save();});label.append(c,document.createTextNode(' '+q.title+' · '+q.target));hard.append(label);}service.append(hard);
  area(service,'이해하기 어렵거나 답하기 어려웠던 이유 (선택)',d.service.difficulties,v=>d.service.difficulties=v);area(service,'기타 의견 (선택)',d.service.improvements,v=>d.service.improvements=v);form.append(service,node('p','미선택 항목은 미응답으로 남습니다. 개인정보를 적지 말아 주세요.'));
  const submit=node('button',phase==='initial'?'최초 평가 저장':'추가 평가 저장','button');submit.type='submit';form.append(submit,button('추천 결과 다시 보기',()=>{save();back();}));
  form.addEventListener('submit',event=>{event.preventDefault();save();work(async()=>{const games=Object.values(d.games).filter(g=>Object.keys(g).some(k=>k!=='appid'&&g[k]!==undefined&&g[k]!==''));await call(phase,{...resultBody,submission_id:d.submission_id,games,service:d.service,...(phase==='after'?{omitted:Object.values(d.omitted)}:{})});try{sessionStorage.removeItem(key);}catch{}if(phase==='initial')saved();else complete();},fail);});root.append(form);
 }
 function after(games){formFor('after',games);}
 call('session').then(r=>{if(!active())return;loading.remove();
  if(!r.study.consented){root.append(node('p',r.study.notice),button('익명 평가 저장에 동의하고 진행',()=>work(async()=>{await call('consent',{accepted:true});await flushSeen();formFor('initial');},fail)),button('평가 없이 추천 결과로 돌아가기',back));return;}
  if(r.study.completed){complete();return;}if(r.study.omitted_opened){call('omitted',resultBody).then(x=>{if(active())after(x.games);}).catch(fail);}else if(r.study.initial_saved)saved();else formFor('initial');
 }).catch(fail);
}
