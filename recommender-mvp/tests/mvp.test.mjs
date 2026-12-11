import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { loadBank, validateBank, Session, auditBank } from '../engine.mjs';
import { playScenario } from '../scenarios.mjs';
import { formatResults, runInteractive } from '../cli.mjs';

const bank = await loadBank();
const create = options => new Session(bank, options);
const game = (session, appid) => session.results().find(r => r.appid === appid);
const q = (data, id) => data.questions.find(question => question.id === id);
const run = (name, options) => { const session = create(options); playScenario(session, name); return session; };

test('1 뇌지컬 + 턴제: 전술 근거를 기록하고 카드 선호는 추론하지 않는다', () => {
  const session = run('brain');
  for (const appid of [590380, 262060, 646570]) {
    assert.deepEqual(game(session, appid).positive.map(e => e.facet_id).sort(), ['Q02_b', 'Q04_b']);
  }
  assert.equal(session.rating('Q06_a'), undefined);
  assert.ok(session.results().every(r => r.positive.every(e => e.facet_id !== 'Q06_a')));
});

test('2 직접 공격·자동 공격 동시 선호: 양쪽에 긍정, 추론된 회피 없음', () => {
  const session = run('both');
  assert.ok(game(session, 1942280).positive.some(e => e.facet_id === 'Q01_b'));
  assert.ok(game(session, 250900).positive.some(e => e.facet_id === 'Q01_a'));
  assert.ok(session.results().every(r => r.concerns.length === 0));
});

test('3 박자 회피: 기본 리듬 추천 제한, 모드 대안과 범위는 별도', () => {
  const session = run('rhythm', { budget: 3 });
  const crypt = game(session, 247080);
  assert.equal(crypt.standard_mode, 'not_recommended');
  assert.equal(crypt.group, 'alternative_only');
  assert.equal(crypt.compatibility_evidence.question_id, 'Q02-R');
  assert.match(crypt.alternative.alternative_mode, /Bard.*No Beat/);
  assert.equal(crypt.alternative.recommended, false);
  assert.ok(!session.candidates().some(r => r.appid === 247080));
  assert.equal(session.coreCount, 3);
  assert.equal(session.nextQuestion(), null);
});

test('4 불확실 응답: 10개 모두 정보 부족, 확신도·감점·임의 제외 없음', () => {
  const session = run('uncertain');
  assert.equal(session.results().length, 10);
  assert.ok(session.results().every(r => r.group === 'insufficient' && !('confidence' in r) &&
    r.positive.length === 0 && r.concerns.length === 0));
  assert.equal(session.answers.get('Q04').Q04_a, 'unknown');
  assert.equal(session.answers.get('Q04').Q04_b, 'neutral');
  assert.equal(session.nextQuestion().id, 'Q06'); // New: explore documented experiences with no positives.
  while (session.nextQuestion()) {
    const next = session.nextQuestion();
    assert.notEqual(next.id, 'Q02-R');
    session.answer(next.id, Object.fromEntries(next.facets.map(f => [f.id, 'unknown'])));
  }
  assert.ok(session.results().every(r => r.group === 'insufficient' && r.concerns.length === 0));
});

test('5 목록 누락은 부정이 아니다: Brotato의 직접 공격 부재를 추론하지 않는다', () => {
  const session = run('missing');
  const brotato = game(session, 1942280);
  assert.equal(brotato.concerns.length, 0);
  assert.equal(brotato.group, 'insufficient');
  assert.ok(brotato.unconfirmed.some(e => e.facet_id === 'Q01_a' && e.response === 'avoid'));
  assert.ok(game(session, 1868140).concerns.some(e => e.facet_id === 'Q01_a')); // Corrected DAVE mapping.
  assert.ok(game(session, 250900).concerns.some(e => e.facet_id === 'Q01_a'));
});

test('6 Q04·Q06 경험은 구별해 추적하되 범주 수를 추천 점수로 쓰지 않는다', () => {
  const before = run('brain');
  const after = run('duplicate');
  for (const appid of [646570, 590380, 262060]) {
    assert.ok(game(after, appid).positive_families.length > game(before, appid).positive_families.length);
    assert.equal(game(before, appid).group, game(after, appid).group);
    assert.equal(game(after, appid).rank, null);
    assert.ok(game(after, appid).positive.some(e => e.question_id === 'Q06'));
  }
  const repeated = after.results();
  after.answer('Q06', { Q06_a: 'like', Q06_b: 'neutral', Q06_c: 'like' });
  assert.deepEqual(after.results(), repeated);
});

test('7 질문 노출: 범용 순서, 비활성/A00 숨김, 박자 관문은 최종 후보에만', () => {
  const session = create({ budget: 3 });
  assert.equal(session.nextQuestion().id, 'Q04');
  for (const id of ['Q03', 'Q11', 'A00', 'Q02-R', 'Q06', 'Q13']) {
    assert.throws(() => session.question(id), /노출 조건/);
  }
  session.answer('Q04', { Q04_a: 'like', Q04_b: 'unknown' });
  assert.equal(session.nextQuestion().id, 'Q01');
  session.answer('Q01', { Q01_a: 'like', Q01_b: 'neutral' });
  assert.equal(session.nextQuestion().id, 'Q02');
  session.answer('Q02', { Q02_a: 'neutral', Q02_b: 'neutral', Q02_c: 'like' });
  assert.equal(session.nextQuestion().id, 'Q02-R'); // liking rhythm is not comfort.
  session.answer('Q02-R', 'uncertain');
  assert.equal(session.nextQuestion(), null);
  assert.equal(game(session, 247080).standard_mode, 'unconfirmed');
  assert.equal(run('brain', { budget: 3 }).nextQuestion(), null);
});

test('Q02-R의 comfortable/difficult 응답과 수정도 즉시 반영한다', () => {
  const session = run('both', { budget: 3 });
  assert.equal(session.nextQuestion().id, 'Q02-R');
  session.answer('Q02-R', 'comfortable_and_interested');
  assert.equal(game(session, 247080).standard_mode, 'compatible');
  session.answer('Q02-R', 'interested_but_difficult');
  assert.equal(game(session, 247080).group, 'compatibility_caution');
  assert.ok(game(session, 247080).alternative);
});

test('Q02_c 명시 회피는 충분한 회피 정보: 관문 생략, 기본 모드 제한', () => {
  const session = run('both', { budget: 3 });
  session.answer('Q02', { Q02_a: 'neutral', Q02_b: 'neutral', Q02_c: 'avoid' });
  assert.equal(session.nextQuestion(), null);
  assert.equal(game(session, 247080).standard_mode, 'not_recommended');
  assert.equal(game(session, 247080).compatibility_evidence.facet_id, 'Q02_c');
});

test('서로 다른 질문에서 편안함과 회피가 공존하면 회피 제한과 양쪽 원본 응답 유지', () => {
  const session = run('both', { budget: 3 });
  session.answer('Q02-R', 'comfortable_and_interested');
  session.answer('Q02', { Q02_a: 'neutral', Q02_b: 'neutral', Q02_c: 'avoid' });
  const crypt = game(session, 247080);
  assert.equal(crypt.standard_mode, 'not_recommended');
  assert.equal(crypt.compatibility_evidence.facet_id, 'Q02_c');
  assert.equal(crypt.compatibility_answers['Q02-R'], 'comfortable_and_interested');
});

test('새 기본 질문은 예산 초과 불가, 기존 응답 수정과 관문은 예산 밖', () => {
  const session = run('brain', { budget: 3 });
  assert.throws(() => session.answer('Q06', { Q06_a: 'like', Q06_b: 'neutral', Q06_c: 'like' }), /예산 초과/);
  session.answer('Q04', { Q04_a: 'neutral', Q04_b: 'unknown' });
  assert.equal(session.coreCount, 3);
});

test('Q09_c는 초기 숨김, 초기화 응답 + 계승 후보 비교 필요 시만 표시', () => {
  const session = run('brain');
  assert.ok(!session.question('Q09').facets.some(f => f.id === 'Q09_c'));
  assert.throws(() => session.answer('Q09', { Q09_a: 'like', Q09_b: 'like', Q09_c: 'like' }), /숨겨진/);
  session.answer('Q08', { Q08_a: 'like', Q08_b: 'neutral' });
  assert.ok(session.question('Q09').facets.some(f => f.id === 'Q09_c'));
  session.answer('Q09', { Q09_a: 'like', Q09_b: 'neutral', Q09_c: 'like' });
  assert.match(game(session, 590380).positive.find(e => e.facet_id === 'Q09_c').scope_or_note, /조건부.*1명/);
  assert.ok(!run('both').visibleFacets(q(bank, 'Q09')).some(f => f.id === 'Q09_c'));
});

test('응답 변경은 덮어쓰기이며 잘못된 변경은 기존 상태를 보존한다', () => {
  const session = run('both');
  session.answer('Q01', { Q01_a: 'avoid', Q01_b: 'unknown' });
  assert.ok(!game(session, 250900).positive.some(e => e.question_id === 'Q01'));
  assert.ok(game(session, 250900).concerns.some(e => e.question_id === 'Q01'));
  assert.equal(game(session, 1942280).positive.length, 0);
  assert.equal(session.coreCount, 3);
  const snapshot = session.snapshot();
  assert.throws(() => session.answer('Q01', { Q01_a: 'like' }), /모든 항목/);
  assert.deepEqual(session.snapshot(), snapshot);
  assert.throws(() => session.answer('Q03', { Q03_a: 'like' }), /비활성/);
});

test('판본 제한이 있는 Isaac 시너지는 기본판 긍정으로 계산하지 않는다', () => {
  const session = run('both');
  session.answer('Q06', { Q06_a: 'like', Q06_b: 'like', Q06_c: 'neutral' });
  session.answer('Q07', { Q07_a: 'like' });
  const isaac = game(session, 250900);
  assert.ok(!isaac.positive.some(e => e.facet_id === 'Q07_a'));
  assert.ok(isaac.unconfirmed.some(e => e.facet_id === 'Q07_a' && /판본/.test(e.reason)));
  assert.ok(game(session, 881100).positive.some(e => e.facet_id === 'Q07_a'));
});

test('기록 수가 다른 게임도 근거 상태가 같으면 같은 그룹이며 순위 없음', () => {
  const session = run('brain');
  assert.equal(game(session, 2379780).positive.length, 1);
  assert.equal(game(session, 590380).positive.length, 2);
  assert.equal(game(session, 2379780).group, game(session, 590380).group);
  assert.equal(game(session, 590380).rank, null);
  const audit = auditBank(bank);
  assert.equal(audit.find(g => g.appid === 1868140).recorded_mapping_count, 4);
  assert.equal(audit.find(g => g.appid === 262060).recorded_mapping_count, 9);
});

test('결정론: 동일 응답·다른 입력 순서에도 결과와 다음 질문이 동일', () => {
  const a = run('brain');
  const b = create();
  b.answer('Q02', { Q02_a: 'neutral', Q02_b: 'like' });
  b.answer('Q01', { Q01_b: 'unknown', Q01_a: 'unknown' });
  b.answer('Q04', { Q04_b: 'like', Q04_a: 'neutral' });
  assert.deepEqual(a.results(), b.results());
  assert.deepEqual(a.nextQuestion(), b.nextQuestion());
});

for (const budget of [3, 4, 5]) {
  test(`기본 질문 ${budget}개 예산 준수, 활성 조건에 따라 조기 종료 가능`, () => {
    const session = create({ budget });
    let count = 0;
    for (let next = session.nextQuestion(); next; next = session.nextQuestion()) {
      assert.ok(!['Q03', 'Q11', 'A00'].includes(next.id));
      assert.ok(++count <= budget + 1);
      if (next.mode === 'single_choice') session.answer(next.id, 'uncertain');
      else session.answer(next.id, Object.fromEntries(next.facets.map(f => [f.id,
        ['Q04_b', 'Q02_b', 'Q06_a', 'Q06_c', 'Q08_a'].includes(f.id) ? 'like' : 'neutral'])));
    }
    assert.equal(session.coreCount, budget);
  });
}

const invalidBanks = [
  ['중복 질문', data => data.questions.push(structuredClone(data.questions[1]))],
  ['중복 facet', data => q(data, 'Q01').facets[1].id = 'Q01_a'],
  ['미지원 응답 유형', data => q(data, 'Q01').mode = 'ranking'],
  ['미존재 사례 App ID', data => q(data, 'Q01').facets[0].supported_examples[0].appid = 123],
  ['Q03 활성화', data => q(data, 'Q03').enabled_in_10game_mvp = true],
  ['Q11 활성화', data => q(data, 'Q11').enabled_in_10game_mvp = true],
  ['필수 prompt 누락', data => delete q(data, 'Q01').prompt],
  ['facet text 누락', data => delete q(data, 'Q01').facets[0].text],
  ['적용 범위 누락', data => delete q(data, 'Q01').facets[0].supported_examples[0].scope_or_note],
  ['활성 여부 누락', data => delete q(data, 'Q01').enabled_in_10game_mvp],
  ['대표 10개 범위 위반', data => data.metadata.games[0].appid = 123],
  ['10개 외 게임 추가', data => data.metadata.games.push({ appid: 123, name: 'outside' })],
  ['facet 목록 누락', data => delete q(data, 'Q01').facets],
  ['노출 조건 오타', data => q(data, 'Q02').facets[2].display_when = 'always'],
  ['박자 예산 포함', data => q(data, 'Q02-R').counts_toward_core_question_budget = true],
  ['박자 후보 미존재', data => q(data, 'Q02-R').candidate_game_ids = [123]],
  ['대안 출처 누락', data => delete q(data, 'Q02-R').game_specific_modes[0].source],
];
for (const [name, mutate] of invalidBanks) {
  test(`질문 은행 검증: ${name} 거부`, () => {
    const copy = structuredClone(bank);
    mutate(copy);
    assert.throws(() => validateBank(copy));
  });
}

test('CLI 입력: 3문항, 전체 결과, 재응답, JSON 기록 후 종료', async () => {
  const input = Readable.from(['4\n3\n\n4\n4\n\n4\n3\n:edit Q04\n3\n1\n:json\n:quit\n']);
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(create({ budget: 3 }), input, sink);
  assert.equal(snapshot.core_question_count, 3);
  assert.equal(snapshot.answers.Q04.Q04_b, 'like');
  assert.match(output, /App ID 1868140/);
  assert.match(output, /"Q04_b": "like"/);
});

test('CLI EOF: 부분 응답은 저장하지 않고 완료 답변만 유지', async () => {
  const input = Readable.from(['1\n']);
  const sink = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const snapshot = await runInteractive(create(), input, sink);
  assert.equal(snapshot.core_question_count, 0);
  assert.equal(snapshot.results.length, 10);
});

test('리뷰 Q08: Noita·Brotato·Crypt의 국면별 긍정, Isaac 전체 초기화는 보류', () => {
  const session = run('both');
  session.answer('Q08', { Q08_a: 'like', Q08_b: 'neutral' });
  for (const [appid, status] of [[881100, 'confirmed'], [1942280, 'partial'], [247080, 'partial']]) {
    const match = game(session, appid).positive.find(e => e.facet_id === 'Q08_a');
    assert.ok(match);
    assert.equal(match.source_status, status);
    assert.deepEqual(match.source_dimensions, ['D5']);
  }
  const isaac = game(session, 250900);
  assert.ok(!isaac.positive.some(e => e.facet_id === 'Q08_a'));
  assert.match(isaac.unconfirmed.find(e => e.facet_id === 'Q08_a').reason, /초기화 범위가 미확인/);
  assert.match(game(session, 247080).positive.find(e => e.facet_id === 'Q08_a').scope_or_note, /Single Zone\/All Zones/);
});

test('리뷰 Brotato: 자동 공격과 이동·회피 선호를 구별하고 직접 공격은 추론하지 않는다', () => {
  const session = create();
  session.answer('Q04', { Q04_a: 'like', Q04_b: 'unknown' });
  session.answer('Q01', { Q01_a: 'avoid', Q01_b: 'like' });
  const brotato = game(session, 1942280);
  assert.deepEqual(brotato.positive.map(e => e.facet_id).sort(), ['Q01_b', 'Q04_a']);
  assert.equal(brotato.concerns.length, 0);
  assert.match(brotato.positive.find(e => e.facet_id === 'Q04_a').scope_or_note, /웨이브/);
});

test('리뷰 DAVE: 낮 잠수 직접·실시간만 연결, 피지컬 중심·조합 빌드는 추론하지 않는다', () => {
  const session = run('both');
  session.answer('Q02', { Q02_a: 'like', Q02_b: 'neutral', Q02_c: 'unknown' });
  session.answer('Q06', { Q06_a: 'neutral', Q06_b: 'like', Q06_c: 'neutral' });
  const dave = game(session, 1868140);
  assert.equal(dave.positive.find(e => e.facet_id === 'Q01_a').source_status, 'confirmed');
  assert.equal(dave.positive.find(e => e.facet_id === 'Q02_a').source_status, 'partial');
  assert.match(dave.positive.find(e => e.facet_id === 'Q02_a').scope_or_note, /메뉴·식당.*미확인/);
  assert.ok(!dave.positive.some(e => ['Q04_a', 'Q06_b'].includes(e.facet_id)));
  assert.match(dave.unconfirmed.find(e => e.facet_id === 'Q06_b').reason, /장기 장비/);
});

test('리뷰 Q06_b: 유물 조합·메카 무기 변경은 연결하고 단순 장비 영향은 보류', () => {
  const session = run('brain');
  session.answer('Q06', { Q06_a: 'neutral', Q06_b: 'like', Q06_c: 'neutral' });
  assert.equal(game(session, 646570).positive.find(e => e.facet_id === 'Q06_b').source_status, 'confirmed');
  assert.equal(game(session, 590380).positive.find(e => e.facet_id === 'Q06_b').source_status, 'partial');
  for (const appid of [266510, 1868140, 262060, 247080]) {
    assert.ok(!game(session, appid).positive.some(e => e.facet_id === 'Q06_b'));
    assert.ok(game(session, appid).unconfirmed.some(e => e.facet_id === 'Q06_b'));
  }
});

test('리뷰 Q12: Crypt 적 패턴 학습을 환경 발견과 구별한다', () => {
  const question = q(bank, 'Q12');
  assert.ok(question.facets.find(f => f.id === 'Q12_a').supported_examples.some(e => e.appid === 247080));
  assert.ok(!question.facets.find(f => f.id === 'Q12_b').supported_examples.some(e => e.appid === 247080));
});

test('모든 매핑 출처 상태는 지정된 10개 특징표의 기록 상태를 그대로 보존한다', async () => {
  const source = await readFile(new URL('../../questions/roguelike_10games_features_v09.md', import.meta.url), 'utf8');
  const sections = new Map([...source.matchAll(/^### \d+\. .+?App ID (\d+)\r?\n([\s\S]*?)(?=^### |^## |$(?![\s\S]))/gm)]
    .map(match => [Number(match[1]), match[2]]));
  assert.equal(sections.size, 10);
  for (const question of bank.questions) {
    for (const facet of question.facets) {
      for (const example of facet.supported_examples) {
        const statuses = example.source_dimensions.map(dimension => {
          const row = sections.get(example.appid).split('\n').find(line => line.startsWith(`| **${dimension} `));
          return row.match(/\| (확인|부분 확인|미확인) \|/)[1];
        });
        const expected = statuses.includes('미확인') ? 'unknown' : statuses.includes('부분 확인') ? 'partial' : 'confirmed';
        assert.equal(example.source_status, expected, `${facet.id}/${example.appid}`);
      }
    }
  }
  assert.deepEqual(bank.questions.map(question => question.id).sort(),
    ['A00', 'Q01', 'Q02', 'Q02-R', 'Q03', 'Q04', 'Q05', 'Q06', 'Q07', 'Q08', 'Q09', 'Q10', 'Q11', 'Q12', 'Q13'].sort());
});

test('실제 적응 선택: 유닛 선호 후 Q08 대신 Q13으로 DD·ITB 전술을 비교한다', () => {
  const session = run('brain');
  assert.equal(session.nextQuestion().id, 'Q06');
  session.answer('Q06', { Q06_a: 'avoid', Q06_b: 'neutral', Q06_c: 'like' });
  assert.deepEqual(session.candidates().map(r => r.appid), [262060, 590380]);
  assert.equal(session.nextQuestion().id, 'Q13');
  const diagnostics = session.selectionDiagnostics();
  const selected = diagnostics.alternatives.find(d => d.question_id === 'Q13');
  assert.ok(selected.all_like_preserves_groups);
  assert.ok(selected.can_separate_groups);
  assert.deepEqual(selected.comparison_pairs[0].witnesses,
    [{ appid: 262060, facet_id: 'Q13_a' }, { appid: 590380, facet_id: 'Q13_b' }]);
  const predicted = selected.split_example;
  session.answer('Q13', predicted.responses);
  for (const expected of predicted.groups) assert.equal(game(session, expected.appid).evidence_group, expected.group);
  assert.match(session.snapshot().selection_history.at(-1).reason, /유닛 구성 후 전술 세분/);
});

test('진단의 비교 양쪽에는 반드시 서로 다른 facet의 긍정 사례가 있다', () => {
  const session = run('uncertain');
  const diagnostics = session.selectionDiagnostics();
  assert.equal(diagnostics.pool_mode, 'insufficient_exploration');
  for (const alternative of diagnostics.alternatives) {
    for (const pair of alternative.comparison_pairs) {
      assert.equal(pair.absence_inferred, false);
      assert.notEqual(pair.witnesses[0].facet_id, pair.witnesses[1].facet_id);
      for (const witness of pair.witnesses) {
        const facet = q(bank, alternative.question_id).facets.find(f => f.id === witness.facet_id);
        assert.ok(facet.supported_examples.some(e => e.appid === witness.appid));
      }
    }
  }
  assert.throws(() => session.question('Q02-R'), /노출 조건/); // Exploration alone is not a final rhythm candidate.
});

for (const [facetId, expectedQuestion, pair] of [
  ['Q06_a', 'Q10', [266510, 646570]],
  ['Q06_b', 'Q12', [646570, 881100]],
]) {
  test(`추가 탐색에서 ${facetId} 선호 확인 후 ${expectedQuestion}의 알려진 양쪽 경험을 비교`, () => {
    const session = create();
    for (const id of ['Q04', 'Q01', 'Q02']) {
      session.answer(id, Object.fromEntries(session.question(id).facets.map(f => [f.id, 'neutral'])));
    }
    assert.equal(session.nextQuestion().id, 'Q06');
    session.answer('Q06', Object.fromEntries(q(bank, 'Q06').facets.map(f => [f.id, f.id === facetId ? 'like' : 'neutral'])));
    assert.equal(session.nextQuestion().id, expectedQuestion);
    const diagnostic = session.nextQuestion().selection_diagnostic;
    assert.ok(diagnostic.comparison_pairs.some(p => p.appids.every(appid => pair.includes(appid))));
    assert.ok(!session.selectionDiagnostics().alternatives.find(d => d.question_id === 'Q08').eligible);
  });
}

test('새 긍정이 추가돼도 같은 그룹일 수 있으며 응답 영향에 추가 근거를 기록한다', () => {
  const session = run('brain');
  session.answer('Q06', { Q06_a: 'like', Q06_b: 'neutral', Q06_c: 'like' });
  const change = session.snapshot().answer_effects.at(-1).changes.find(c => c.appid === 646570);
  assert.deepEqual(change.positive_added, ['Q06_a']);
  assert.equal(change.group_changed, false);
  assert.ok(change.experience_categories_after.includes('deck_building'));
  assert.ok(change.experience_categories_after.includes('cognitive_challenge'));
  session.answer('Q06', { Q06_a: 'avoid', Q06_b: 'neutral', Q06_c: 'like' });
  const edited = session.snapshot().answer_effects.at(-1).changes.find(c => c.appid === 646570);
  assert.deepEqual(edited.positive_removed, ['Q06_a']);
  assert.deepEqual(edited.concerns_added, ['Q06_a']);
  assert.equal(edited.group_after, 'mixed');
});

test('정보 부족과 명시적 우려는 다른 그룹으로 간결하게 표시하며 App ID 순위를 붙이지 않는다', () => {
  const session = run('missing');
  const output = formatResults(session.results());
  assert.match(output, /비교 가능한 선호 근거 부족/);
  assert.match(output, /명시적 회피와 일치하는 우려/);
  assert.match(output, /부적합 판정은 아닙니다/);
  assert.ok(!/^\d+[.)]/m.test(output));
  assert.ok(!/display_order|provisional_priority/.test(JSON.stringify(session.results())));
  assert.ok(session.results().every(r => r.rank === null));
  assert.ok(!output.includes('Q01_a')); // Details remain in the JSON.
  assert.ok(session.snapshot().results.some(r => r.concerns.some(e => e.facet_id === 'Q01_a')));
});

test('근거 상태 unknown을 부여해도 부정·우려나 긍정 사례로 승격하지 않는다', () => {
  const copy = structuredClone(bank);
  q(copy, 'Q01').facets[0].supported_examples.find(e => e.appid === 250900).source_status = 'unknown';
  const session = new Session(copy);
  session.answer('Q01', { Q01_a: 'avoid', Q01_b: 'neutral' });
  assert.equal(game(session, 250900).concerns.length, 0);
  assert.ok(game(session, 250900).unconfirmed.some(e => e.source_status === 'unknown'));
});

test('Q01 문구와 CLI 응답 순서: 질문 → 직접 공격 → 자동 공격, 응답을 반대로 저장하지 않는다', async () => {
  const question = q(bank, 'Q01');
  assert.equal(question.title, '공격 방식 선호');
  assert.equal(question.prompt, '전투에서 다음 두 가지 공격 방식을 각각 얼마나 좋아하나요? 두 방식 모두 좋아하거나 싫어해도 됩니다.');
  assert.deepEqual(question.facets.map(f => [f.id, f.text]), [
    ['Q01_a', '직접 공격형 — 이동과 공격 타이밍을 직접 조작하는 방식'],
    ['Q01_b', '뱀서라이크형 — 공격은 주로 자동으로 이루어지고, 이동·회피·위치 선정에 집중하는 방식'],
  ]);
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(create(), Readable.from(['3\n3\n\n1\n2\n:quit\n']), sink);
  assert.deepEqual(snapshot.answers.Q01, { Q01_a: 'like', Q01_b: 'avoid' });
  const heading = output.indexOf('Q01 · 공격 방식 선호');
  const prompt = output.indexOf(question.prompt, heading);
  const direct = output.indexOf(question.facets[0].text, prompt);
  const directOptions = output.indexOf('1=like', direct);
  const automatic = output.indexOf(question.facets[1].text, directOptions);
  const automaticOptions = output.indexOf('1=like', automatic);
  assert.ok(heading >= 0 && heading < prompt && prompt < direct && direct < directOptions &&
    directOptions < automatic && automatic < automaticOptions);
});

test('Q06_b CLI: 빌드 발전 항목과 즉석 교체 제외 설명 뒤 해당 항목의 응답을 받는다', async () => {
  const question = q(bank, 'Q06');
  const facet = question.facets.find(f => f.id === 'Q06_b');
  assert.equal(facet.text, '게임을 진행하며 획득한 아이템·무기·스킬을 선택하고 조합해 자신만의 빌드를 발전시키는 과정');
  assert.equal(facet.description, '전투 중 적의 상성에 맞춰 무기나 스킬을 즉석에서 교체하는 조작과는 별개입니다.');
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(create(), Readable.from(['3\n3\n\n3\n3\n\n3\n3\n\n3\n1\n2\n:quit\n']), sink);
  assert.deepEqual(snapshot.answers.Q06, { Q06_a: 'neutral', Q06_b: 'like', Q06_c: 'avoid' });
  const heading = output.indexOf('Q06 ·');
  const prompt = output.indexOf(question.prompt, heading);
  const card = output.indexOf(question.facets[0].text, prompt);
  const build = output.indexOf(facet.text, card);
  const explanation = output.indexOf(`부연 설명: ${facet.description}`, build);
  const options = output.indexOf('1=like', explanation);
  const units = output.indexOf(question.facets[2].text, options);
  assert.ok(heading >= 0 && heading < prompt && prompt < card && card < build && build < explanation &&
    explanation < options && options < units);
});

test('Q04 CLI 제목과 응답 순서: 피지컬 다음 뇌지컬, 응답 귀속 유지', async () => {
  const question = q(bank, 'Q04');
  assert.equal(question.title, '피지컬과 뇌지컬');
  assert.deepEqual(question.facets.map(f => f.id), ['Q04_a', 'Q04_b']);
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(create(), Readable.from(['1\n2\n:quit\n']), sink);
  assert.deepEqual(snapshot.answers.Q04, { Q04_a: 'like', Q04_b: 'avoid' });
  const heading = output.indexOf('Q04 · 피지컬과 뇌지컬');
  const prompt = output.indexOf(question.prompt, heading);
  const physical = output.indexOf(question.facets[0].text, prompt);
  const cognitive = output.indexOf(question.facets[1].text, physical);
  assert.ok(heading >= 0 && heading < prompt && prompt < physical && physical < cognitive);
});

for (const [id, expectedPrompt, expectedFacets] of [
  ['Q08', '게임에서 실패하거나 새로운 도전을 시작할 때, 다음 진행 방식들을 각각 얼마나 좋아하나요?', ['Q08_a', 'Q08_b']],
  ['Q10', '전투 중 적의 행동을 미리 파악하는 다음 방식들을 각각 얼마나 좋아하나요?', ['Q10_a', 'Q10_b']],
]) {
  test(`${id} CLI: 독립 평가 문구와 항목 순서 표시, 양쪽 like 응답 가능`, async () => {
    const question = q(bank, id);
    assert.equal(question.prompt, expectedPrompt);
    assert.deepEqual(question.facets.map(f => f.id), expectedFacets);
    const session = create({ budget: 4 });
    session.answer('Q04', { Q04_a: 'like', Q04_b: 'like' });
    session.answer('Q01', { Q01_a: 'neutral', Q01_b: 'neutral' });
    session.answer('Q02', { Q02_a: 'neutral', Q02_b: 'neutral', Q02_c: 'avoid' });
    session.answer(id, Object.fromEntries(expectedFacets.map(facet => [facet, 'neutral'])));
    let output = '';
    const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
    const snapshot = await runInteractive(session, Readable.from([`:edit ${id}\n1\n1\n:quit\n`]), sink);
    assert.deepEqual(snapshot.answers[id], Object.fromEntries(expectedFacets.map(facet => [facet, 'like'])));
    const heading = output.indexOf(`${id} · ${question.title}`);
    const prompt = output.indexOf(expectedPrompt, heading);
    const first = output.indexOf(question.facets[0].text, prompt);
    const firstOptions = output.indexOf('1=like', first);
    const second = output.indexOf(question.facets[1].text, firstOptions);
    const secondOptions = output.indexOf('1=like', second);
    assert.ok(heading >= 0 && heading < prompt && prompt < first && first < firstOptions &&
      firstOptions < second && second < secondOptions);
  });
}
