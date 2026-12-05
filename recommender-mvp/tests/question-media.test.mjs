import { preservedInputBytes } from '../preserved-inputs.mjs';
﻿import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256, normalizeSteamMovies, fetchSteamMovies, validateQuestionMediaCatalog, loadQuestionMediaCatalog,
  loadReviewedMovieSnapshots, buildQuestionMediaView, formatQuestionMedia, questionFingerprint } from '../question-media.mjs';
import { buildQuestionPreviews, runMediaCLI } from '../cli-question-media.mjs';
import { loadDiscoverInputs } from '../discover-inputs.mjs';
import { loadExperienceQuestions, resolveExperienceQuestion } from '../experience-questions.mjs';
import { recommendGames, formatCoreExperienceQuestion } from '../recommendation.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { exportResponseProfile } from '../response-profile.mjs';
const root = new URL('../../', import.meta.url), experiment = new URL('../experiments/steam-question-media-2026-11-15/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, experiment), 'utf8'));
const catalogState = loadQuestionMediaCatalog(), catalog = catalogState.catalog;
const snapshots = loadReviewedMovieSnapshots(catalog), previews = await buildQuestionPreviews();
const general = previews[0].question, core = previews[1].question;
const view = (question = general, options = {}) => buildQuestionMediaView({ question, kind: question.appid ? 'core' : 'general', catalogState, ...options });
const payload = appid => ({ [appid]: { success: true, data: read(`${appid}.store-movies.json`) } });
const copy = value => structuredClone(value);

test('미디어 계약은 질문 은행 밖의 선택적 참조이며 질문 ID·버전·의미 지문에 결합', () => {
  assert.equal(catalogState.status, 'available'); validateQuestionMediaCatalog(catalog);
  assert.equal(catalog.references.length, 3);
  assert.equal(catalog.references.filter(r => r.target.question_id === 'E_TURN').length, 2);
  assert.equal(catalog.references.find(r => r.target.kind === 'core').appid, 2131010);
  assert.equal(catalog.references[0].target.question_fingerprint, questionFingerprint(general, 'general'));
  assert.equal(catalog.references[2].target.question_fingerprint, questionFingerprint(core, 'core'));
});

test('상점 영상 ID·제목·재생 주소만 정규화하며 highlight와 이름을 의미 검수로 변환하지 않음', () => {
  const data = normalizeSteamMovies(2131010, payload(2131010));
  assert.equal(data.movies.length, 4);
  assert.equal(data.movies.find(m => m.id === 257019825).name, 'Gameplay 101');
  assert.equal(data.movies[0].category, null);
  assert.equal(data.movies[0].highlight, true);
  assert.equal(data.movies[0].review_status, undefined);
  assert.equal(data.movies[0].streams.mp4, undefined);
});

test('외부 영상·외부 사이트·다른 게임 CDN 주소·사용자 응답 필드를 계약에서 거부', () => {
  for (const url of ['https://www.youtube.com/watch?v=example', 'https://video.akamai.steamstatic.com.evil.test/store_trailers/646570/x',
    'javascript:alert(1)', 'https://video.akamai.steamstatic.com/store_trailers/262060/x']) {
    const bad = copy(catalog); bad.references[0].movie.streams.hls_h264 = url;
    assert.throws(() => validateQuestionMediaCatalog(bad), /official Steam/);
  }
  const bad = copy(catalog); bad.references[0].expected_preference = 'like';
  assert.throws(() => validateQuestionMediaCatalog(bad), /preferences are forbidden/);
  const injected = payload(646570); injected[646570].data.movies[0].hls_h264 = 'https://example.com/trailer.m3u8';
  assert.equal(normalizeSteamMovies(646570, injected).movies[0].streams.hls_h264, undefined);
});

test('미검수 타임스탬프·범위 밖 시점·음수·질문 대상 혼용을 거부', () => {
  const bad = copy(catalog); bad.references[0].review.status = 'unreviewed';
  assert.throws(() => validateQuestionMediaCatalog(bad), /Unreviewed/);
  for (const end of [-1, 9999]) {
    const bad = copy(catalog); bad.references[0].review.segments[0].end_seconds = end;
    assert.throws(() => validateQuestionMediaCatalog(bad), /segment/);
  }
  const mixed = copy(catalog); mixed.references[0].target.appid = 646570;
  assert.throws(() => validateQuestionMediaCatalog(mixed), /scope mismatch/);
});

test('실제 샘플 검수 시점과 의미적 한계: 턴 인과관계와 제한 이동 퍼즐을 확정하지 않음', () => {
  for (const ref of catalog.references) {
    assert.equal(ref.review.status, 'partial');
    assert.ok(ref.review.segments.every(s => s.method === 'sampled_frames' && s.sample_seconds.length > 1));
    assert.ok(ref.review.claims.some(c => c.status === 'observed'));
    assert.ok(ref.review.claims.some(c => c.status === 'partial'));
  }
  const tlbu = catalog.references.find(r => r.appid === 2131010);
  assert.deepEqual(tlbu.review.segments.map(s => [s.start_seconds,s.end_seconds]), [[24.5,30],[56,60],[63.5,66]]);
  assert.ok(tlbu.review.claims.some(c => c.feature.includes('총 이동 횟수') && c.status === 'not_established'));
});

test('기존 질문 내용·대상·응답 구조와 주요 활동 formatter를 그대로 사용', async () => {
  const base = await loadDiscoverInputs();
  const def = loadExperienceQuestions(base.input.bank, { version: 2 }).questions.find(q => q.id === 'E_TURN');
  assert.deepEqual(general, resolveExperienceQuestion(def,base.input.bank,base.features));
  assert.deepEqual(previews[0].media.original_question, general);
  assert.equal(previews[1].text, formatCoreExperienceQuestion(core) + '\n1=like, 2=avoid, 3=neutral, 4=unknown');
  const original = copy(general); const result = view(); result.original_question.prompt = 'synthetic mutation';
  assert.deepEqual(general, original);
});

test('연결되지 않은 기존 질문과 기존 게임도 정상 표시; 임의 예시를 자동 선택하지 않음', async () => {
  const noMedia = await buildQuestionPreviews({questionId:'E_MANUAL'});
  assert.equal(noMedia[0].media.media_status,'unlinked'); assert.deepEqual(noMedia[0].media.references,[]);
  assert.match(noMedia[0].text,/직접/); assert.match(formatQuestionMedia(noMedia[0].media),/위 질문만으로/);
  const game = await buildQuestionPreviews({appid:646570}); assert.equal(game[0].media.media_status,'unlinked');
});

test('미디어 파일 없음·문법 오류도 원래 질문을 유지하는 선택적 실패', () => {
  const dir = mkdtempSync(join(tmpdir(),'question-media-invalid-')), path = join(dir,'catalog.json');
  for (const bytes of [null,'{invalid',JSON.stringify({schema_version:'wrong'})]) {
    if(bytes !== null) writeFileSync(path,bytes);
    const state=loadQuestionMediaCatalog(path); assert.equal(state.status,'unavailable');
    const out=view(general,{catalogState:state}); assert.deepEqual(out.original_question,general);
    assert.equal(out.media_status,'unavailable'); assert.match(formatQuestionMedia(out),/불러오지 못/);
  }
});

test('Steam 목록을 읽지 못하거나 영상이 삭제되면 상점 링크 유지·기존 검수 시점 보류', () => {
  for (const [status,metadata] of [['metadata_unavailable',{status:'unavailable',movies:[]}],['movie_removed',{status:'available',movies:[]}]]) {
    const out=view(general,{moviesByAppid:{...snapshots,646570:metadata}}).references[0];
    assert.equal(out.matching_status,status); assert.equal(out.review_status,'unreviewed'); assert.deepEqual(out.segments,[]);
    assert.match(out.store_url,/store.steampowered.com\/app\/646570/);
  }
});

test('같은 영화 ID의 주소·이름 변경도 자동 재검수하지 않으며 새 첫 영상을 대신 연결하지 않음', () => {
  for(const field of ['name','url','id']) {
    const movies=copy(snapshots);
    if(field==='name')movies[646570].movies[0].name+=' changed';
    else if(field==='id')movies[646570].movies[0].id++;
    else movies[646570].movies[0].streams.hls_h264+='&updated=1';
    const out=view(general,{moviesByAppid:movies}).references[0];
    assert.equal(out.matching_status,field==='id'?'movie_removed':'movie_changed');
    assert.deepEqual(out.segments,[]);assert.deepEqual(out.stream_urls,{});assert.equal(out.review_status,'unreviewed');
  }
});

test('질문 문구·버전·핵심 근거 참조가 바뀌면 과거 영상 검수의 범위를 확장하지 않음', () => {
  for(const changed of [{...general,prompt:general.prompt+' changed'},{...general,version:general.version+1},
    {...core,evidence_ref:'different-feature'}]) {
    const out=view(changed); assert.ok(out.references.every(r=>r.matching_status==='question_changed' && !r.segments.length));
    assert.deepEqual(out.original_question,changed);
  }
});

test('재생 실패·미시청 상태는 표시만 하며 선호·객관 특징을 생성하지 않음', () => {
  const out=view(general,{playbackByReference:{turn_sts:'unavailable'}});
  assert.equal(out.references[0].playback_status,'unavailable'); assert.match(formatQuestionMedia(out),/재생 불가/);
  assert.equal(out.answers_or_features_modified,false); assert.equal(out.watching_is_optional,true);
  assert.equal(out.response,undefined); assert.equal(out.references[0].preference,undefined);
});

test('실제 확인한 endpoint 형태로 요청하되 HTTP 실패·형식 오류·타임아웃을 질문 실패로 전파하지 않음', async () => {
  const result=await fetchSteamMovies(646570,{fetchImpl:async(url,options)=>{assert.match(url,/store.steampowered.com\/api\/appdetails\?appids=646570&filters=basic,movies/);assert.ok(options.signal);return{ok:true,json:async()=>payload(646570)};}});
  assert.equal(result.status,'available');assert.equal(result.mode,'live_metadata_only');
  for(const fetchImpl of [async()=>({ok:false,status:503}),async()=>({ok:true,json:async()=>({646570:{success:false}})}),
    async(_,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('timeout')),{once:true}))]) {
    const result=await fetchSteamMovies(646570,{fetchImpl,timeoutMs:5}); assert.equal(result.status,'unavailable');
  }
  await assert.rejects(fetchSteamMovies(-1),/Invalid Steam/);
});

test('기본 CLI는 네트워크 없이 동작하고 refresh 실패도 기존 질문과 상점 링크를 출력', async () => {
  const fetchImpl=async()=>{throw new Error('synthetic network unavailable');};
  const noNetwork=await buildQuestionPreviews({questionId:'E_TURN',fetchImpl});
  assert.ok(noNetwork[0].media.references.every(r=>r.matching_status==='matched'));
  let output='';await runMediaCLI(['--question','E_TURN','--refresh'],{fetchImpl,stdout:{write:s=>output+=s}});
  assert.ok(output.includes(general.prompt)); assert.match(output,/metadata_unavailable/);assert.match(output,/Steam 상점/);
  await assert.rejects(runMediaCLI(['--game','0']),/Invalid App ID/);
  await assert.rejects(runMediaCLI(['--question','E_TURN','--game','2131010']),/Choose/);
});

test('JSON 표시는 재사용 가능한 선택적 도움말이며 추천 전체 결과·실제 프로필은 불변', async () => {
  const base=await loadDiscoverInputs(), session=createDevelopmentSession(base.input,base.envelope);
  const profile=exportResponseProfile(session), recommendation=recommendGames(session);
  let output='';await runMediaCLI(['--json'],{stdout:{write:s=>output+=s}});
  const rendered=JSON.parse(output);assert.equal(rendered.length,2);assert.ok(rendered.every(p=>p.media.original_question));
  assert.deepEqual(exportResponseProfile(session),profile);assert.deepEqual(recommendGames(session),recommendation);
});

test('기존 입력·사용자 사후 관심·격리 후보·고정 결과를 포함한 보존 바이트는 동일', () => {
  const baseline=read('preservation-baseline.json').files; assert.ok(Object.keys(baseline).length>=186);
  for(const [document,expected] of Object.entries(baseline))assert.equal(sha256(preservedInputBytes(document,expected)),expected,document);
  const transport=read('browser-observations.json');
  assert.ok(transport.videos.filter(v=>v.kind==='hls_h264').every(v=>v.loaded_data && v.seek_verified));
  assert.ok(transport.videos.filter(v=>v.kind==='dash_h264').every(v=>v.state==='media_error'));
});
