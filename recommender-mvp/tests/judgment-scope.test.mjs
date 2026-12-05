import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { loadBank, Session } from '../engine.mjs';
import { playScenario, SCENARIOS } from '../scenarios.mjs';
import { comparisonSnapshot } from '../comparison.mjs';
import { buildJudgmentScopes, judgmentSnapshot } from '../judgment-scope.mjs';
import { runInteractive } from '../cli.mjs';
import { runDevEvaluation } from '../evaluate-dev.mjs';

const bank = await loadBank();
const actual = () => { const session = new Session(bank); playScenario(session, 'actual'); return session; };
const game = (analysis, id) => analysis.games.find(record => record.appid === id);
const cliOptions = { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 };

test('판단 범위는 원래 40개 근거·그룹·질문 경로·후보 탐색·평가를 바꾸지 않는다', async () => {
  const session = actual(), before = comparisonSnapshot(session, [250900, 646570]);
  const candidates = session.candidates(), pool = session.comparisonPool(), next = session.nextQuestion();
  const evaluation = await runDevEvaluation();
  const output = judgmentSnapshot(session, [250900, 646570]);
  const { judgment_scopes, ...legacy } = output;
  assert.deepEqual(legacy, before);
  assert.deepEqual(session.candidates(), candidates);
  assert.deepEqual(session.comparisonPool(), pool);
  assert.deepEqual(session.nextQuestion(), next);
  assert.deepEqual(await runDevEvaluation(), evaluation);
  assert.equal(evaluation.evidence_audit.emitted_records, 40);
  assert.deepEqual(before.selection_history.map(record => record.question_id), ['Q04', 'Q01', 'Q02', 'Q06', 'Q08']);
  assert.equal(judgment_scopes.games.length, 10);
  for (const current of judgment_scopes.games) {
    const original = session.results().find(result => result.appid === current.appid);
    assert.equal(current.recommendation_group, original.group);
    const key = record => `${record.facet_id}/${record.user_response ?? record.response}`;
    assert.deepEqual(current.supported_claims.map(key).sort(), [...original.positive, ...original.concerns].map(key).sort());
    assert.ok(current.supported_claims.every(record => ['confirmed', 'partial'].includes(record.source_status)));
  }
  for (const scenario of [null, 'uncertain', 'rhythm', 'both']) {
    const current = new Session(bank);
    if (scenario) playScenario(current, scenario);
    const before = { snapshot: current.snapshot(), candidates: current.candidates(), pool: current.comparisonPool(), next: current.nextQuestion() };
    buildJudgmentScopes(current);
    assert.deepEqual({ snapshot: current.snapshot(), candidates: current.candidates(), pool: current.comparisonPool(), next: current.nextQuestion() }, before);
  }
});

test('모든 항목은 원 질문·범위·출처를 보존하고 충분성 등급·점수·경험을 생성하지 않는다', async () => {
  const scopes = buildJudgmentScopes(actual());
  const documents = new Map();
  for (const row of scopes.games) {
    for (const collection of ['supported_claims', 'unanswered_experiences', 'unknown_responses', 'neutral_responses', 'unresolved_mappings', 'documented_contexts', 'judgment_limits', 'mode_constraints']) {
      for (const record of row[collection]) {
        assert.ok(record.sources.length, `${row.appid}/${collection}`);
        for (const reference of record.sources) {
          assert.ok(reference.document || reference.url);
          if (reference.document) {
            if (!documents.has(reference.document)) documents.set(reference.document,
              await readFile(new URL(`../../${reference.document}`, import.meta.url), 'utf8'));
            assert.ok(documents.get(reference.document).length);
          }
        }
        if (record.question_id) {
          const question = bank.questions.find(q => q.id === record.question_id);
          assert.ok(question);
          if (record.facet_id) assert.ok(question.facets.some(facet => facet.id === record.facet_id));
        }
      }
    }
    for (const record of row.supported_claims) {
      const facet = bank.questions.find(q => q.id === record.question_id).facets.find(f => f.id === record.facet_id);
      const example = facet.supported_examples.find(e => e.appid === row.appid);
      assert.equal(record.claim_scope, example.scope_or_note);
      assert.equal(record.source_status, example.source_status);
      assert.match(record.interpretation, /실제 사용·만족·중요도의 확인이 아님/);
    }
    for (const record of row.unanswered_experiences) assert.equal(record.user_response, null);
    assert.ok(!Object.hasOwn(row, 'sufficiency'));
    assert.ok(!Object.hasOwn(row, 'overall_judgment'));
  }
  function check(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!['score', 'weight', 'rank', 'sufficiency_grade', 'overall_information_sufficiency'].includes(key), key);
      check(child);
    }
  }
  check(scopes);
});

test('DAVE·StS·DD·Isaac·Brotato는 같은 원칙으로 제한된 주장과 미질문·공존 범위를 보존한다', () => {
  const scopes = buildJudgmentScopes(actual());
  const dave = game(scopes, 1868140), sts = game(scopes, 646570), dd = game(scopes, 262060);
  assert.deepEqual(dave.supported_claims.map(record => record.facet_id), ['Q01_a', 'Q02_a']);
  assert.ok(dave.supported_claims.every(record => record.claim_scope.includes('낮 잠수')));
  assert.ok(dave.unanswered_experiences.some(record => record.id === 'dave_dive_restaurant_loop' && record.text.includes('식당')));
  assert.match(dave.judgment_limits.find(record => record.id === 'documented_context_not_fully_assessed').text, /초밥집/);
  assert.ok(sts.supported_claims.some(record => record.facet_id === 'Q06_a' && record.user_response === 'like'));
  assert.match(sts.judgment_limits[0].text, /반복 의향/);
  const removal = sts.unanswered_experiences.find(record => record.id === '646570_growth_removal');
  assert.equal(removal.preference_knowledge, 'not_directly_assessed');
  assert.equal(removal.user_response, null); // Do not import the corrected pilot's avoid.
  assert.ok(dd.supported_claims.some(record => record.facet_id === 'Q06_c'));
  for (const id of ['262060_growth_skill_upgrade', '262060_growth_gear_upgrade']) {
    const record = dd.unanswered_experiences.find(record => record.id === id);
    assert.equal(record.question_id, null);
    assert.equal(record.user_response, null);
    assert.equal(record.related_questions[0].question_id, 'Q06');
  }
  assert.equal(dd.unresolved_mappings.find(record => record.facet_id === 'Q06_b').feature_knowledge, 'mapping_deferred');
  const isaac = game(scopes, 250900);
  assert.ok(['Q01_a', 'Q02_a', 'Q04_a'].every(id => isaac.supported_claims.some(record => record.facet_id === id)));
  assert.match(isaac.judgment_limits.find(record => record.id === 'evidence_may_overlap').text, /독립적인 만족 보증/);
  const brotato = game(scopes, 1942280);
  assert.equal(brotato.recommendation_group, 'mixed');
  assert.ok(brotato.supported_claims.some(record => record.user_response === 'like'));
  assert.equal(brotato.supported_claims.find(record => record.facet_id === 'Q01_b').user_response, 'avoid');
  assert.ok(brotato.judgment_limits.some(record => record.id === 'coexisting_directions'));
});

test('무응답·부분 응답·unknown·neutral·조건부 미노출과 매핑 보류는 다른 상태다', () => {
  const session = new Session(bank), empty = buildJudgmentScopes(session);
  assert.equal(empty.session_context.response_state, 'no_answers');
  assert.ok(empty.games.every(record => !record.supported_claims.length));
  assert.ok(game(empty, 646570).unanswered_experiences.some(record => record.facet_id === 'Q06_a' && record.preference_knowledge === 'not_asked'));
  playScenario(session, 'uncertain');
  const partial = buildJudgmentScopes(session), isaac = game(partial, 250900);
  assert.equal(partial.session_context.response_state, 'answers_present');
  assert.deepEqual(partial.session_context.answered_question_ids, ['Q01', 'Q02', 'Q04']);
  assert.ok(isaac.unknown_responses.some(record => record.facet_id === 'Q04_a'));
  assert.ok(isaac.neutral_responses.some(record => record.facet_id === 'Q01_a'));
  assert.ok(isaac.unanswered_experiences.some(record => record.facet_id === 'Q06_b' && record.preference_knowledge === 'not_asked'));
  assert.ok(game(partial, 247080).unanswered_experiences.some(record => record.facet_id === 'Q02_c' && record.preference_knowledge === 'not_presented'));
  assert.equal(isaac.unresolved_mappings.find(record => record.facet_id === 'Q08_a').feature_knowledge, 'mapping_deferred');
  assert.equal(isaac.unresolved_mappings.find(record => record.facet_id === 'Q07_a').feature_knowledge, 'scope_unconfirmed');
  assert.ok(isaac.unresolved_mappings.some(record => record.feature_knowledge === 'not_recorded'));
});

test('원 특징 미확인과 범위 미확인은 직접 응답과 독립적으로 보류한다', () => {
  const modified = structuredClone(bank);
  modified.questions.find(q => q.id === 'Q02').facets.find(f => f.id === 'Q02_a')
    .supported_examples.find(e => e.appid === 250900).source_status = 'unknown';
  const session = new Session(modified);
  playScenario(session, 'actual');
  const isaac = game(buildJudgmentScopes(session), 250900);
  assert.ok(!isaac.supported_claims.some(record => record.facet_id === 'Q02_a'));
  const unknown = isaac.unresolved_mappings.find(record => record.facet_id === 'Q02_a');
  assert.equal(unknown.user_response, 'like');
  assert.equal(unknown.feature_knowledge, 'source_unconfirmed');
});

test('질문·facet·게임 배열 순서와 가능한 질문 응답 순서가 바뀌어도 의미·출처는 같다', () => {
  const reversed = structuredClone(bank);
  reversed.metadata.games.reverse();
  reversed.questions.reverse();
  for (const q of reversed.questions) {
    if (q.facets) {
      q.facets.reverse();
      for (const f of q.facets) f.supported_examples.reverse();
    }
  }
  const session = new Session(reversed);
  for (const id of ['Q01', 'Q04', 'Q02', 'Q06', 'Q08']) session.answer(id, SCENARIOS.actual.find(([question]) => question === id)[1]);
  assert.deepEqual(buildJudgmentScopes(session), buildJudgmentScopes(actual()));
});

test('반환 객체 수정과 개인 평가·시범 응답은 다음 판단 범위를 오염시키지 않는다', () => {
  const session = actual(), before = session.snapshot();
  const scopes = buildJudgmentScopes(session);
  scopes.games[0].supported_claims[0].user_response = 'avoid';
  scopes.games[0].documented_contexts[0].text = 'changed';
  assert.deepEqual(session.snapshot(), before);
  assert.notEqual(buildJudgmentScopes(session).games[0].documented_contexts[0].text, 'changed');
  const module = readFile(new URL('../judgment-scope.mjs', import.meta.url), 'utf8');
  return module.then(text => assert.doesNotMatch(text, /readFileSync\([^\n]*(manual-review|labels|q06-g-results|strategy-cases)/));
});

test('CLI 추천 설명과 상세 JSON은 현재 응답으로 범위를 출력하고 원 결과는 그대로 둔다', async () => {
  const output = execFileSync(process.execPath, ['recommender-mvp/cli.mjs', '--scenario', 'actual'], cliOptions);
  assert.match(output, /판단 범위 입력: 현재 세션의/);
  assert.match(output, /positive_only를 우선/);
  assert.match(output, /식당 운영과 자원 활용/);
  assert.match(output, /기술을 강화함/);
  assert.match(output, /독립적인 만족 보증|근거끼리 겹칠 수/);
  const json = JSON.parse(execFileSync(process.execPath, ['recommender-mvp/cli.mjs', '--scenario', 'actual', '--json'], cliOptions));
  assert.equal(json.judgment_scopes.games.length, 10);
  assert.deepEqual(json.results, actual().results());
  const empty = JSON.parse(execFileSync(process.execPath, ['recommender-mvp/cli.mjs', '--compare', '250900', '646570', '--json'], cliOptions));
  assert.equal(empty.judgment_scopes.session_context.response_state, 'no_answers');
  let text = '';
  const sink = new Writable({ write(chunk, encoding, callback) { text += chunk; callback(); } });
  const session = actual();
  await runInteractive(session, Readable.from([':edit Q01\n1\n1\n:results\n:json\n:quit\n']), sink);
  const start = text.indexOf('{\n  "bank_version"'), end = text.indexOf('\n유의미한 추가 질문', start);
  const current = JSON.parse(text.slice(start, end));
  assert.equal(game(current.judgment_scopes, 1942280).supported_claims.find(record => record.facet_id === 'Q01_b').user_response, 'like');
  assert.ok(!game(current.judgment_scopes, 1942280).judgment_limits.some(record => record.id === 'coexisting_directions'));
});
