import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createPreviewServer } from '../question-media-preview/server.mjs';
import { buildQuestionPreviews } from '../cli-question-media.mjs';
import { loadBrowserPreviews } from '../question-media-preview/load-previews.mjs';
import { compileActivityLayout, attachActivityLayout } from '../question-media-preview/activity-layout.mjs';
import { sha256 } from '../question-media.mjs';
const root=new URL('../../',import.meta.url);
const expected=JSON.parse(JSON.stringify(await loadBrowserPreviews()));
async function serving(fn,options={}) {
 const server=createPreviewServer(options);server.listen(0,'127.0.0.1');await once(server,'listening');
 try {return await fn(`http://127.0.0.1:${server.address().port}`);}finally{await new Promise(resolve=>server.close(resolve));}
}

test('실제 HTTP에서 기본 페이지·스크립트·스타일과 읽기 전용 미리보기만 제공',async()=>serving(async url=>{
 for(const [path,type]of [['/','text/html'],['/app.js','text/javascript'],['/styles.css','text/css']]){
  const r=await fetch(url+path);assert.equal(r.status,200);assert.ok(r.headers.get('content-type').includes(type));
  assert.equal(r.headers.get('cache-control'),'no-store');assert.ok((await r.text()).length>100);
 }
 const head=await fetch(url+'/',{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
}));

test('같은 계약으로 TLBU 원래 질문·선택지·검수와 일반 턴제 두 예시를 그대로 반환',async()=>serving(async url=>{
 const core=await(await fetch(url+'/api/preview?mode=core')).json();assert.deepEqual(core,expected[1]);
 const general=await(await fetch(url+'/api/preview?mode=general')).json();assert.deepEqual(general,expected[0]);
 assert.equal(core.question.appid,2131010);assert.equal(general.question.id,'E_TURN');assert.equal(general.media.references.length,2);
}));

test('저장·추천 endpoint나 임의 게임/파일 조회를 추가하지 않고 쓰기 메서드를 거부',async()=>serving(async url=>{
 for(const method of ['POST','PUT','PATCH','DELETE'])assert.equal((await fetch(url+'/api/preview',{method})).status,405);
 for(const path of ['/api/answers','/api/recommend','/package.json','/api/preview?mode=other','/api/preview?mode=core&appid=999']){
  const r=await fetch(url+path);assert.ok([400,404].includes(r.status));
 }
}));

test('미디어 없는 질문도 HTTP 성공; 미디어 실패와 질문 실패를 구별',async()=>{
 const noMedia=structuredClone(expected[1]);noMedia.media.references=[];noMedia.media.media_status='unavailable';
 await serving(async url=>{const r=await fetch(url+'/api/preview');assert.equal(r.status,200);const p=await r.json();
  assert.deepEqual(p.question,expected[1].question);assert.equal(p.media.references.length,0);
 },{loadPreviews:async()=>[noMedia]});
 let calls=0;
 await serving(async url=>{assert.equal((await fetch(url+'/api/preview')).status,503);assert.equal((await fetch(url+'/api/preview')).status,200);},
 {loadPreviews:async()=>{if(calls++===0)throw new Error('synthetic load error');return[expected[1]];}});
});

test('서버에 저장 슬롯 없이 원본 미리보기를 읽고 동일 질문은 실행 안에서 재사용',async()=>{
 let calls=0;await serving(async url=>{await fetch(url+'/api/preview');await fetch(url+'/api/preview');assert.equal(calls,1);},
 {loadPreviews:async()=>{calls++;return[expected[1]];}});
});

test('기존 CLI·미디어 계약·검수·응답·격리 실험 포함 212개 파일을 바이트 그대로 보존',()=>{
 const baseline=JSON.parse(readFileSync(new URL('recommender-mvp/experiments/question-media-browser-preview-2026-11-15/preservation-baseline.json',root),'utf8')).files;
 assert.equal(Object.keys(baseline).length,212);
 for(const [document,expectedHash]of Object.entries(baseline))assert.equal(sha256(preservedInputBytes(document,expectedHash)),expectedHash,document);
});



test('추가 거점/진행 장면은 검수된 시점만 보완하고 질문·CLI 원본·기존 구간은 유지',async()=>{
 const original=JSON.parse(JSON.stringify(await buildQuestionPreviews()));
 assert.deepEqual(expected.map(p=>p.question),original.map(p=>p.question));
 const {activity_layout,...generalWithoutLayout}=expected[0];assert.deepEqual(generalWithoutLayout,original[0]);
 const before=original[1].media.references[0],after=expected[1].media.references[0];
 assert.deepEqual(after.segments.slice(0,before.segments.length),before.segments);
 assert.deepEqual(after.segments.slice(before.segments.length).map(s=>s.start_seconds),[75,80]);
 assert.equal(after.review_status,'partial');assert.ok(after.presentation_note.includes('전체'));
 assert.equal(before.presentation_note,undefined);
});


const layoutDocument=JSON.parse(readFileSync(new URL('recommender-mvp/question-media-preview/activity-links.json',root),'utf8'));
const coreLayout=()=>structuredClone(layoutDocument.layouts.find(l=>l.kind==='core'));

test('활동별 장면은 기존 다섯 구간에만 연결하고 평가 응답과 객관 특징은 그대로',()=>{
 const preview=expected[1],layout=preview.activity_layout;
 assert.deepEqual(layout.groups.flatMap(g=>g.scenes.map(s=>[g.id,s.start_seconds,s.end_seconds])),[
  ['directional-combat',24.5,30],['chip-patterns',56,60],['chip-patterns',63.5,66],['base-upgrades',75,75],['progression-choice',80,80]]);
 assert.ok(layout.groups.find(g=>g.id==='turn-and-controls').scenes.length===0);
 assert.equal(preview.media.references[0].review_status,'partial');
 assert.equal(layout.response,undefined);assert.deepEqual(preview.question,preview.media.original_question);
 for(const group of layout.groups)assert.ok(group.source_parts.length>0);
});

test('일반 턴제도 같은 활동 UI 모델: 영상 예시만 바뀌고 원래 질문과 선택지는 불변',()=>{
 const layout=expected[0].activity_layout;assert.equal(layout.groups.length,1);
 assert.equal(layout.groups[0].description,expected[0].question.prompt);
 assert.deepEqual(layout.groups[0].scenes.map(s=>[s.reference_id,s.start_seconds]),[['turn_sts',4],['turn_sts',9.5],['turn_dd',16]]);
 assert.deepEqual(expected[0].question.answer_options,['좋아요','피하고 싶어요','상관없어요','잘 모르겠어요']);
});

test('설명 분할은 원문 전체를 인용으로 포괄하고 누락·다른 설명의 인용을 거부',()=>{
 const missing=coreLayout();missing.groups=missing.groups.filter(g=>g.id!=='turn-and-controls');
 assert.throws(()=>compileActivityLayout(missing,expected[1]),/omitted question text/);
 const changed=coreLayout();changed.groups[0].source_parts[0].text='원문에 없는 합성 설명';
 assert.throws(()=>compileActivityLayout(changed,expected[1]),/outside original question/);
 const before=structuredClone(expected[1]);compileActivityLayout(coreLayout(),expected[1]);assert.deepEqual(expected[1],before);
});

test('검수되지 않은 시점·다른 참조·변경된 질문에는 예전 대응 관계를 적용하지 않음',()=>{
 const unreviewed=coreLayout();unreviewed.groups[0].scenes[0].start_seconds=25;
 assert.throws(()=>compileActivityLayout(unreviewed,expected[1]),/not a reviewed segment/);
 const unknown=coreLayout();unknown.groups[0].scenes[0].reference_id='not-a-registered-reference';
 assert.throws(()=>compileActivityLayout(unknown,expected[1]),/Unknown activity media/);
 const changed=structuredClone(expected[1]);changed.question.evidence_ref='synthetic-changed-source';delete changed.activity_layout;
 assert.equal(attachActivityLayout(changed,layoutDocument).activity_layout,undefined);
});

test('미디어 없음·재생 목록 변경 때에도 활동 텍스트와 원래 질문을 유지하고 링크만 보류',()=>{
 for(const status of ['metadata_unavailable','movie_changed']) {
  const unavailable=structuredClone(expected[1]);unavailable.media.references[0].matching_status=status;unavailable.media.references[0].segments=[];
  const layout=compileActivityLayout(coreLayout(),unavailable);assert.equal(layout.groups.length,6);assert.equal(layout.groups.flatMap(g=>g.scenes).length,0);
  assert.deepEqual(unavailable.question,expected[1].question);
 }
 const empty=structuredClone(expected[1]);empty.media.references=[];empty.media.media_status='unavailable';
 assert.equal(compileActivityLayout(coreLayout(),empty).groups.length,6);
});
