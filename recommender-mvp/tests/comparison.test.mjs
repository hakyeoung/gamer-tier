import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBank, Session } from '../engine.mjs';
import { compareGames, summarizeGame, summarizeCandidates, comparisonSnapshot } from '../comparison.mjs';
import { formatComparison, parseCompareCommand, runInteractive } from '../cli.mjs';
import { playScenario } from '../scenarios.mjs';
import { withStrategyCases } from '../strategy-cases.mjs';
import { runDevEvaluation } from '../evaluate-dev.mjs';

const bank = await loadBank();
const actual = () => { const s = new Session(bank); playScenario(s, 'actual'); return s; };
const row = (rows, id) => rows.find(e => e.facet_id === id);
async function interact(session, commands) {
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(session, Readable.from([commands]), sink);
  return { output, snapshot };
}

test('1 실제 5문항: 8개 positive_only를 유지하면서 일치·우려·미질문·특징 미확인을 구별', () => {
  const s = actual();
  const before = s.snapshot();
  const summaries = summarizeCandidates(s);
  assert.equal(s.coreCount, 5);
  assert.equal(summaries.length, 10);
  assert.equal(summaries.filter(g => g.group === 'positive_only').length, 8);
  assert.equal(s.nextQuestion(), null);
  assert.ok(summaries.every(g => g.rank === null));
  const dave = summaries.find(g => g.appid === 1868140);
  assert.deepEqual(dave.matches.map(e => e.facet_id), ['Q01_a', 'Q02_a']);
  assert.ok(dave.not_judged.known_feature_preference_not_asked.some(e => e.facet_id === 'Q09_b'));
  assert.ok(dave.not_judged.game_feature_or_scope_unconfirmed.some(e => e.facet_id === 'Q06_b'));
  compareGames(s, 250900, 646570);
  comparisonSnapshot(s, [1868140, 646570]);
  assert.deepEqual(s.snapshot(), before); // Comparisons cannot change recommendations or selection history.
});

test('2 Isaac vs StS: 공통 빌드 facet의 범위 차이를 보존하고 전체 적합도·성장 경험을 추론하지 않는다', () => {
  const c = compareGames(actual(), 250900, 646570);
  assert.deepEqual(c.common_matches.map(e => e.facet_id), ['Q06_b']);
  const build = c.common_matches[0];
  assert.equal(build.left.source_status, 'partial');
  assert.equal(build.right.source_status, 'confirmed');
  assert.match(build.left.scope_or_note, /런 중 아이템 변화/);
  assert.match(build.right.scope_or_note, /유물/);
  assert.equal(c.relative_fit.status, 'not_determined');
  assert.equal(c.relative_fit.winner_appid, null);
  assert.equal(c.actual_differences.status, 'insufficient_evidence');
  assert.deepEqual(c.actual_differences.items, []);
  assert.ok(c.left.additional_experiences.every(e => e.user_response === null));
  assert.ok(c.right.additional_experiences.every(e => e.user_response === null));
  assert.match(formatComparison(c), /같은 그룹도 실제 적합도·검증 수준이 같다는 뜻은 아닙니다/);
});

test('3 DAVE: 실시간 잠수 일치와 식당·자원 루프의 미평가를 분리한다', () => {
  const dave = summarizeGame(actual(), 1868140);
  const realTime = row(dave.matches, 'Q02_a');
  assert.equal(realTime.user_response, 'like');
  assert.equal(realTime.source_status, 'partial');
  assert.match(realTime.scope_or_note, /낮 잠수/);
  const loop = dave.additional_experiences[0];
  assert.match(loop.text, /식당 운영과 자원 활용/);
  assert.equal(loop.preference_knowledge, 'not_assessed_by_current_questions');
  assert.equal(loop.user_response, null);
  assert.equal(loop.question_id, null);
  assert.equal(loop.facet_id, null);
  assert.equal(loop.source_status, 'confirmed');
  assert.deepEqual(loop.source_dimensions, ['D3']);
  assert.ok(dave.no_preference.some(e => e.facet_id === 'Q08_b')); // Neutral persistence is not restaurant dislike.
  assert.match(formatComparison(compareGames(actual(), 1868140, 250900)), /이 경험 자체를 사용자가 좋아하는지는 아직 확인하지 않았습니다/);
});

test('4 한쪽 기록은 실제 차이·상대 부재가 아니며 원문의 매핑 보류 사유도 보존', () => {
  const c = compareGames(actual(), 250900, 646570);
  const attack = row(c.one_sided_records, 'Q01_a');
  assert.equal(attack.recorded_appid, 250900);
  assert.equal(attack.right.feature_knowledge, 'not_recorded');
  assert.equal(attack.actual_difference_status, 'not_established');
  const reset = row(c.one_sided_records, 'Q08_a');
  assert.equal(reset.recorded_appid, 646570);
  assert.equal(reset.left.feature_knowledge, 'mapping_deferred');
  assert.match(reset.left.feature_reason, /초기화 범위가 미확인/);
  assert.match(formatComparison(c), /기록이 없다는 것은 해당 특징이 없다는 뜻이 아닙니다/);
});

test('판본 보류는 선호 미질문과 다름: Noita 기록·Isaac 범위 미확인', () => {
  const c = compareGames(new Session(bank), 881100, 250900);
  const synergy = row(c.one_sided_records, 'Q07_a');
  assert.equal(synergy.left.feature_knowledge, 'recorded_for_scope');
  assert.equal(synergy.left.preference_knowledge, 'not_asked');
  assert.equal(synergy.right.feature_knowledge, 'scope_unconfirmed');
  assert.equal(synergy.right.source_status, 'partial');
  assert.ok(!c.right.not_judged.known_feature_preference_not_asked.some(e => e.facet_id === 'Q07_a'));
  assert.ok(c.right.not_judged.game_feature_or_scope_unconfirmed.some(e => e.facet_id === 'Q07_a'));
});

test('미질문·조건부 미노출·unknown·neutral을 별도로 보존한다', () => {
  const s = new Session(bank);
  playScenario(s, 'uncertain');
  const isaac = summarizeGame(s, 250900);
  assert.equal(row(isaac.not_judged.known_feature_user_unknown, 'Q04_a').user_response, 'unknown');
  assert.ok(!isaac.not_judged.known_feature_preference_not_asked.some(e => e.facet_id === 'Q04_a'));
  assert.equal(row(isaac.not_judged.known_feature_preference_not_asked, 'Q06_b').user_response, null);
  assert.ok(isaac.no_preference.some(e => e.facet_id === 'Q01_a'));
  const crypt = summarizeGame(s, 247080);
  assert.equal(row(crypt.not_judged.known_feature_preference_not_asked, 'Q02_c').preference_knowledge, 'not_presented');
  assert.ok(isaac.observations.every(e => !['Q03', 'Q11', 'A00'].includes(e.question_id)));
});

test('5 회피: Brotato 자동 공격 우려와 Crypt 기본 리듬 제한·별도 모드를 설명한다', () => {
  const c = compareGames(actual(), 1942280, 247080);
  assert.equal(c.left.group, 'mixed');
  assert.equal(row(c.left.concerns, 'Q01_b').user_response, 'avoid');
  assert.match(row(c.left.concerns, 'Q01_b').scope_or_note, /기본 자동 발사/);
  assert.equal(c.right.mode_assessment.standard_mode, 'not_recommended');
  assert.equal(c.right.mode_assessment.compatibility_evidence.facet_id, 'Q02_c');
  assert.equal(c.right.mode_assessment.appid, 247080);
  assert.deepEqual(c.right.mode_assessment.source_dimensions, ['D2']);
  assert.equal(c.right.mode_assessment.user_response, 'avoid');
  assert.equal(c.right.mode_assessment.alternative.recommended, false);
  assert.match(c.right.mode_assessment.alternative.alternative_scope, /v3.0.0/);
  assert.ok(!('matches' in c.right.mode_assessment.alternative));
  const output = formatComparison(c);
  assert.match(output, /회피 응답으로 기본 리듬 플레이 추천 제한/);
  assert.match(output, /Bard \/ No Beat/);
});

test('Q02-R에서 직접 회피한 경우도 별도 적합성 응답으로 추적한다', () => {
  const s = new Session(bank);
  playScenario(s, 'rhythm');
  const crypt = compareGames(s, 247080, 250900).left;
  assert.equal(crypt.mode_assessment.compatibility_evidence.question_id, 'Q02-R');
  assert.equal(crypt.mode_assessment.compatibility_evidence.response, 'avoid_beat_input');
  assert.equal(crypt.mode_assessment.standard_mode, 'not_recommended');
  assert.ok(crypt.matches.some(e => e.facet_id === 'Q02_c')); // Interest and compatibility are separate.
});

test('6 재응답: 비교 결과의 우려 제거·일치 추가·그룹 변경을 즉시 반영', () => {
  const s = actual();
  const before = compareGames(s, 1942280, 250900);
  assert.ok(row(before.left.concerns, 'Q01_b'));
  s.answer('Q01', { Q01_a: 'like', Q01_b: 'like' });
  const after = compareGames(s, 1942280, 250900);
  assert.equal(after.left.group, 'positive_only');
  assert.ok(!row(after.left.concerns, 'Q01_b'));
  assert.equal(row(after.left.matches, 'Q01_b').user_response, 'like');
  assert.equal(s.coreCount, 5);
});

test('비교 JSON은 App ID·질문/facet·원문 차원·상태·범위·응답을 보존한다', () => {
  const c = compareGames(actual(), 250900, 646570);
  for (const game of [c.left, c.right]) {
    for (const e of [...game.matches, ...game.concerns, ...game.not_judged.known_feature_preference_not_asked]) {
      assert.equal(e.appid, game.appid);
      assert.ok(e.question_id && e.facet_id && e.source_document && e.source_dimensions.length);
      assert.ok(['confirmed', 'partial'].includes(e.source_status));
      assert.ok(e.scope_or_note && e.mapping_reference && e.comparison_status);
      assert.ok(Object.hasOwn(e, 'user_response'));
    }
  }
});

test('반환된 비교 JSON 수정이 원본 질문 은행이나 다음 비교를 바꾸지 않는다', () => {
  const s = actual(), before = s.snapshot();
  const c = compareGames(s, 250900, 646570);
  c.left.matches[0].source_dimensions.push('changed');
  c.left.additional_experiences[0].source_dimensions.push('changed');
  c.left.matches[0].user_response = 'avoid';
  assert.deepEqual(s.snapshot(), before);
  const again = compareGames(s, 250900, 646570);
  assert.ok(!again.left.matches[0].source_dimensions.includes('changed'));
  assert.ok(!again.left.additional_experiences[0].source_dimensions.includes('changed'));
  assert.equal(again.left.matches[0].user_response, 'like');
});

test('설명 데이터의 인용·확인 상태·범위는 지정된 v0.9 원문과 일치', async () => {
  const notes = JSON.parse(await readFile(new URL('../experience-notes.json', import.meta.url), 'utf8'));
  const source = await readFile(new URL('../../questions/roguelike_10games_features_v09.md', import.meta.url), 'utf8');
  const sections = new Map([...source.matchAll(/^### \d+\. .+?App ID (\d+)\r?\n([\s\S]*?)(?=^### |^## |$(?![\s\S]))/gm)]
    .map(match => [Number(match[1]), match[2]]));
  assert.equal(notes.based_on, bank.metadata.based_on);
  for (const note of notes.experiences) {
    assert.ok(bank.metadata.games.some(g => g.appid === note.appid));
    const sourceRow = sections.get(note.appid).split('\n').find(line => line.startsWith(`| **${note.source_dimensions[0]} `));
    assert.ok(sourceRow.includes(note.source_excerpt));
    const rawStatus = sourceRow.match(/\| (확인|부분 확인|미확인) \|/)[1];
    assert.equal(note.source_status, { '확인': 'confirmed', '부분 확인': 'partial', '미확인': 'unknown' }[rawStatus]);
    assert.ok(sourceRow.includes(`| ${note.source_scope} |`));
  }
});

test('비교 순서를 바꿔도 공통 기록·한쪽 기록의 소유자와 우열 미정 상태 유지', () => {
  const s = actual();
  const a = compareGames(s, 250900, 646570), b = compareGames(s, 646570, 250900);
  assert.deepEqual(a.common_experiences.map(e => e.facet_id), b.common_experiences.map(e => e.facet_id));
  assert.deepEqual(a.one_sided_records.map(e => [e.facet_id, e.recorded_appid]),
    b.one_sided_records.map(e => [e.facet_id, e.recorded_appid]));
  assert.equal(a.relative_fit.winner_appid, null);
  assert.equal(b.relative_fit.winner_appid, null);
});

test('7 API 입력 검증: 미존재 ID·동일 게임·잘못된 정수·잘못된 비교 쌍', () => {
  const s = actual();
  assert.throws(() => compareGames(s, 250900, 999999), /대표 10개에 없는/);
  assert.throws(() => compareGames(s, 250900, 250900), /서로 다른/);
  for (const id of [0, -1, NaN, 250900.1, '250900', null]) {
    assert.throws(() => summarizeGame(s, id), /양의 정수/);
  }
  assert.throws(() => comparisonSnapshot(s, [250900]), /두 개/);
});

for (const command of [':compare', ':compare 250900', ':compare 250900 646570 extra',
  ':compare 0 646570', ':compare -1 646570', ':compare 250900.1 646570', ':compare 2e5 646570',
  ':compare nope 646570', ':comparex 250900 646570', ':compare 9007199254740992 646570']) {
  test(`비교 명령 검증: ${command}`, () => assert.throws(() => parseCompareCommand(command)));
}

test('CLI 질문 사이 비교는 질문 예산·다음 질문을 소비하지 않는다', async () => {
  const s = new Session(bank);
  const { output, snapshot } = await interact(s, '1\n1\n:compare 250900 646570\n\n1\n2\n:quit\n');
  assert.match(output, /근거 중심 비교: The Binding of Isaac: Rebirth ↔ Slay the Spire/);
  assert.equal(snapshot.core_question_count, 2);
  assert.deepEqual(snapshot.answers.Q01, { Q01_a: 'like', Q01_b: 'avoid' });
  assert.equal(s.nextQuestion().id, 'Q02');
});

test('CLI 5문항 종료 후 비교·재응답·JSON은 마지막 비교를 현재 응답으로 다시 계산', async () => {
  const s = actual();
  const { output, snapshot } = await interact(s, ':compare 1942280 247080\n:edit Q01\n1\n1\n:json\n:quit\n');
  const start = output.indexOf('{\n  "bank_version"');
  assert.ok(start >= 0);
  const end = output.indexOf('\n유의미한 추가 질문', start);
  const json = JSON.parse(output.slice(start, end));
  assert.equal(json.comparison.left.appid, 1942280);
  assert.equal(json.comparison.left.group, 'positive_only');
  assert.ok(!row(json.comparison.left.concerns, 'Q01_b'));
  assert.equal(json.evidence_summaries.length, 10);
  assert.equal(snapshot.core_question_count, 5);
});

test('CLI 잘못된 비교 명령은 복구 가능하며 세션과 기존 비교를 오염시키지 않는다', async () => {
  const s = actual(), before = s.snapshot();
  const { output } = await interact(s, ':compare 250900\n:compare 250900 999999\n:compare 250900 250900\n:compare 250900 646570 extra\n:compare 250900 646570\n:quit\n');
  assert.equal((output.match(/비교 오류:/g) ?? []).length, 4);
  assert.match(output, /근거 중심 비교: The Binding of Isaac: Rebirth ↔ Slay the Spire/);
  assert.deepEqual(s.snapshot(), before);
});

test('출력 회귀 1: Isaac / StS는 6구역에서 공통 빌드와 실제 기록된 실행 경험을 구별', () => {
  const s = actual(), before = s.snapshot();
  const c = compareGames(s, 250900, 646570);
  const output = formatComparison(c);
  assert.deepEqual([...output.matchAll(/^[①②③④⑤⑥] (.+)$/gm)].map(m => m[1]), [
    '비교 개요', '공통으로 확인된 선호 일치', '확인된 플레이 경험 비교',
    '확인된 우려', '아직 판단하지 못한 핵심 경험', '비교 한계',
  ]);
  assert.equal((output.match(/아이템·무기·스킬을 선택·조합해 빌드 발전/g) ?? []).length, 1);
  assert.match(output, /The Binding of Isaac: Rebirth: 실시간 직접 이동·공격/);
  assert.match(output, /Slay the Spire: 턴제 카드 전투/);
  assert.match(output, /현재 확인된 우려 없음/);
  assert.match(output, /각 국면에서 기록된 경험을 나란히 설명/);
  assert.doesNotMatch(output, /실제 차이 입증|긍정 사례 목록에 없어|게임 특징·적용 범위가 부족해 판단 보류/);
  assert.doesNotMatch(output, /더 적합|더 좋아|전혀 없|만 가지고|턴제 요소가 없|직접 조작 요소가 없/);
  assert.ok(output.trim().split('\n').length <= 45);
  assert.ok(output.length < 2000);
  assert.equal(c.play_experience_comparisons[0].comparison_status, 'parallel_scoped_records');
  assert.equal(c.play_experience_comparisons[0].left.source_status, 'partial');
  assert.equal(c.play_experience_comparisons[0].right.source_status, 'partial');
  assert.equal(c.relative_fit.winner_appid, null);
  assert.deepEqual(s.snapshot(), before);
});

test('출력 회귀 2: DAVE 잠수 조작과 StS 턴제 전투, 식당 운영 선호 미평가를 분리', () => {
  const c = compareGames(actual(), 1868140, 646570);
  const output = formatComparison(c);
  assert.match(output, /DAVE THE DIVER: 잠수 중 직접 포획·실시간 반응/);
  assert.match(output, /Slay the Spire: 턴제 카드 전투/);
  const unassessed = output.slice(output.indexOf('⑤ 아직 판단하지 못한 핵심 경험'));
  assert.match(unassessed, /DAVE THE DIVER:.*식당 운영과 자원 활용/);
  assert.match(unassessed, /이 경험 자체를 사용자가 좋아하는지는 아직 확인하지 않았습니다/);
  assert.doesNotMatch(output, /식당 운영을 좋아|운영에도 적합|식당 운영도 선호/);
  assert.deepEqual(c.left.matches.map(e => e.facet_id), ['Q01_a', 'Q02_a']);
  assert.equal(c.left.additional_experiences[0].user_response, null);
});

test('출력 회귀 3: 자동 공격 회피와 박자 입력 회피를 별도로 한 번씩 설명', () => {
  const c = compareGames(actual(), 1942280, 247080);
  const output = formatComparison(c);
  assert.match(output, /Brotato: 자동 공격 중심 방식 회피/);
  assert.equal((output.match(/Crypt of the NecroDancer: 박자 입력 회피 응답으로 기본 리듬 플레이 추천 제한/g) ?? []).length, 1);
  assert.match(output, /Bard \/ No Beat mode/);
  assert.match(output, /기본 모드의 긍정 근거를 대안 모드에 자동 적용하지 않습니다/);
  assert.equal(c.right.mode_assessment.alternative.recommended, false);
  assert.ok(!('matches' in c.right.mode_assessment.alternative));
});

test('출력 회귀 4: 한쪽 축 기록만 있으면 다른 facet을 짝짓지 않고 해당 축을 생략', () => {
  const s = actual();
  const c = compareGames(s, 250900, 2379780);
  assert.ok(c.one_sided_records.length > 0);
  assert.ok(c.right.matches.some(e => e.facet_id === 'Q06_a'));
  assert.deepEqual(c.play_experience_comparisons, []);
  assert.equal(c.omitted_play_experience_axes[0].comparison_status, 'insufficient_axis_alignment');
  const section = formatComparison(c).split('③ 확인된 플레이 경험 비교')[1].split('④ 확인된 우려')[0];
  assert.match(section, /대응 근거가 부족해 병렬 설명을 생략/);
  assert.doesNotMatch(section, /실시간 직접 이동·공격|턴제 카드|카드.*전투/);
  const neither = compareGames(s, 2379780, 266510);
  assert.deepEqual(neither.play_experience_comparisons, []);
});

test('출력 회귀 5: 재응답은 우려만 갱신하며 사실 비교·상대 우열 미정은 유지', () => {
  const s = actual();
  const before = compareGames(s, 250900, 646570);
  s.answer('Q01', { Q01_a: 'avoid', Q01_b: 'avoid' });
  const after = compareGames(s, 250900, 646570);
  assert.equal(after.left.group, 'mixed');
  assert.ok(after.left.concerns.some(e => e.facet_id === 'Q01_a'));
  assert.equal(after.right.concerns.length, 0);
  assert.match(formatComparison(after), /The Binding of Isaac: Rebirth: 직접 공격형.*회피/);
  assert.deepEqual(after.play_experience_comparisons, before.play_experience_comparisons);
  assert.equal(after.relative_fit.winner_appid, null);
  assert.deepEqual(compareGames(s, 250900, 646570), after);
  assert.equal(formatComparison(compareGames(s, 250900, 646570)), formatComparison(after));
});

test('비교 축 원문·상태·범위와 필수 조작/시간 차원의 추적성 검증', async () => {
  const axes = JSON.parse(await readFile(new URL('../comparison-axes.json', import.meta.url), 'utf8'));
  const source = await readFile(new URL('../../questions/roguelike_10games_features_v09.md', import.meta.url), 'utf8');
  const sections = new Map([...source.matchAll(/^### \d+\. .+?App ID (\d+)\r?\n([\s\S]*?)(?=^### |^## |$(?![\s\S]))/gm)]
    .map(match => [Number(match[1]), match[2]]));
  assert.equal(axes.based_on, bank.metadata.based_on);
  for (const axis of axes.axes) {
    assert.deepEqual(axis.required_dimensions, ['D1', 'D2']);
    assert.equal(new Set(axis.entries.map(e => e.appid)).size, axis.entries.length);
    for (const entry of axis.entries) {
      assert.ok(bank.metadata.games.some(g => g.appid === entry.appid));
      for (const dimension of axis.required_dimensions) assert.ok(entry.source_components.some(c => c.dimension === dimension));
      for (const component of entry.source_components) {
        const row = sections.get(entry.appid).split('\n').find(line => line.startsWith(`| **${component.dimension} `));
        assert.ok(row.includes(`| ${component.source_excerpt} |`));
        assert.ok(row.includes(`| ${component.source_scope} |`));
        const rawStatus = row.match(/\| (확인|부분 확인|미확인) \|/)[1];
        assert.equal(component.source_status, { '확인': 'confirmed', '부분 확인': 'partial', '미확인': 'unknown' }[rawStatus]);
      }
      const expected = entry.source_components.some(c => c.source_status === 'partial') ? 'partial' : 'confirmed';
      assert.equal(entry.source_status, expected);
    }
  }
});

test('새 축 필드는 추가형이며 비교 입력 순서와 반환 객체 격리를 유지', () => {
  const s = actual();
  const c = compareGames(s, 250900, 646570), reverse = compareGames(s, 646570, 250900);
  for (const key of ['common_experiences', 'common_matches', 'one_sided_records', 'unconfirmed_on_both_sides',
    'actual_differences', 'relative_fit', 'left', 'right']) assert.ok(Object.hasOwn(c, key));
  assert.equal(c.comparison_version, 1);
  assert.equal(c.actual_differences.status, 'insufficient_evidence'); // Legacy absence/exclusivity judgment remains conservative.
  assert.deepEqual(c.play_experience_comparisons[0].left, reverse.play_experience_comparisons[0].right);
  c.play_experience_comparisons[0].left.source_components[0].source_excerpt = 'changed';
  assert.notEqual(compareGames(s, 250900, 646570).play_experience_comparisons[0].left.source_components[0].source_excerpt, 'changed');
});

test('박자 어려움·미확인은 회피로 바꾸지 않고 핵심 경험 확인 구역에 표시', () => {
  const s = new Session(bank);
  playScenario(s, 'both');
  s.answer('Q02-R', 'interested_but_difficult');
  const difficult = formatComparison(compareGames(s, 247080, 250900));
  assert.match(difficult.split('⑤ 아직 판단하지 못한 핵심 경험')[1], /박자 조작이 어렵다는 응답/);
  assert.match(difficult, /Bard \/ No Beat/);
  assert.doesNotMatch(difficult, /회피 응답으로 기본 리듬 플레이 추천 제한/);
  s.answer('Q02-R', 'uncertain');
  const uncertain = formatComparison(compareGames(s, 247080, 250900));
  assert.match(uncertain, /기본 박자 조작 적합성은 아직 미확인/);
  assert.doesNotMatch(uncertain, /회피 응답으로 기본 리듬 플레이 추천 제한/);
});

const strategyData = JSON.parse(await readFile(new URL('../strategy-cases.json', import.meta.url), 'utf8'));
const strategyCase = id => strategyData.cases.find(record => record.id === id);
const sha = value => createHash('sha256').update(value).digest('hex');
const rootPath = fileURLToPath(new URL('../../', import.meta.url));
const cliArgs = ['recommender-mvp/cli.mjs'];
const cliOptions = { cwd: rootPath, encoding: 'utf8', windowsHide: true, maxBuffer: 2 * 1024 * 1024 };

test('공략 사례의 출처·확인 상태·범위는 분석 보고서에 연결되고 개발용 3게임만 담는다', async () => {
  const report = await readFile(new URL('../solution-shift-analysis.md', import.meta.url));
  assert.equal(sha(report), strategyData.based_on.sha256);
  assert.equal(strategyData.purpose, 'comparison_explanation_only');
  assert.equal(strategyData.recommendation_use, 'excluded');
  assert.deepEqual([...new Set(strategyData.cases.map(record => record.appid))].sort(), [250900, 262060, 646570]);
  assert.equal(new Set(strategyData.cases.map(record => record.id)).size, 6);
  assert.deepEqual(strategyData.cases.map(record => record.report_case_id), ['I-1', 'I-2', 'S-1', 'S-2', 'D-1', 'D-2']);
  const refs = new Set(strategyData.sources.map(source => source.id));
  assert.equal(refs.size, strategyData.sources.length);
  for (const source of strategyData.sources) {
    assert.ok(source.title && source.kind);
    assert.ok(report.toString('utf8').includes(source.url), source.url);
  }
  const fields = ['conditions', 'unlock_access', 'feature', 'parameter_change', 'capability_change',
    'possible_tactics', 'usage', 'player_use', 'external_player_use', 'strategy_shift', 'frequency', 'importance', 'necessity'];
  for (const record of strategyData.cases) {
    assert.ok(bank.metadata.games.some(game => game.appid === record.appid));
    assert.equal(record.recommendation_use, 'excluded');
    assert.equal(record.scope.baseline_kind, 'conditional_rule_comparison_not_observed');
    for (const key of ['edition', 'phase', 'unit', 'targets', 'goal']) assert.ok(record.scope[key]);
    assert.ok(record.before && record.limits.length);
    for (const key of fields) {
      const fact = record[key];
      assert.ok(['confirmed', 'partial', 'unknown'].includes(fact.status), `${record.id}/${key}`);
      assert.ok(Array.isArray(fact.evidence_refs));
      if (fact.status === 'unknown') {
        assert.equal(fact.text, null);
        assert.ok(fact.reason);
      } else {
        assert.ok(fact.text && fact.evidence_refs.length);
      }
      for (const ref of fact.evidence_refs) assert.ok(refs.has(ref), ref);
    }
    for (const ref of record.boundary_evidence_refs ?? []) assert.ok(refs.has(ref));
    for (const key of ['change', 'action', 'conditions']) {
      assert.ok(record.brief[key].text && record.brief[key].source_fields.length);
      for (const field of record.brief[key].source_fields) assert.ok(fields.includes(field));
    }
    for (const key of ['player_use', 'strategy_shift', 'frequency', 'importance', 'necessity']) {
      assert.equal(record[key].status, 'unknown');
    }
  }
});

test('능력·문서화된 전술·실행·실제 전환은 독립적으로 보존한다', () => {
  const c = withStrategyCases(compareGames(actual(), 250900, 646570));
  assert.equal(c.strategy_cases.left.cases.length, 2);
  assert.equal(c.strategy_cases.right.cases.length, 2);
  const epic = strategyCase('isaac_epic_fetus');
  assert.equal(epic.feature.status, 'confirmed');
  assert.equal(epic.usage.basis, 'rule_based_inference');
  assert.equal(epic.usage.status, 'partial');
  for (const record of c.strategy_cases.right.cases) {
    assert.equal(record.feature.status, 'confirmed');
    assert.equal(record.usage.status, 'confirmed');
    assert.equal(record.usage.basis, 'documented_strategy');
    assert.equal(record.player_use.status, 'unknown');
    assert.equal(record.strategy_shift.status, 'unknown');
  }
  const dd = withStrategyCases(compareGames(actual(), 262060, 250900)).strategy_cases.left;
  const holy = dd.cases.find(record => record.id === 'dd_holy_lance_party');
  assert.equal(holy.external_player_use.status, 'partial');
  assert.equal(holy.player_use.status, 'unknown');
  assert.equal(holy.strategy_shift.status, 'unknown');
  const gear = dd.cases.find(record => record.id === 'dd_existing_weapon_upgrade');
  assert.equal(gear.parameter_change.status, 'confirmed');
  assert.equal(gear.possible_tactics.status, 'unknown');
  assert.equal(gear.usage.status, 'unknown');
  assert.match(formatComparison({ ...c, strategy_cases: { ...c.strategy_cases, left: dd } }), /기존 무기 강화: 활용 자료 부족 \[미확인\]/);
});

test('공략 사례의 추가는 기존 비교 필드·텍스트를 보존하고 사례 없는 게임을 부재로 판정하지 않는다', () => {
  const s = actual(), base = compareGames(s, 250900, 646570);
  const enriched = withStrategyCases(base);
  const { strategy_cases, ...legacy } = enriched;
  assert.deepEqual(legacy, base);
  assert.ok(!Object.hasOwn(base, 'strategy_cases'));
  assert.equal(strategy_cases.purpose, 'comparison_explanation_only');
  const text = formatComparison(enriched);
  assert.equal(text.split('\n\n⑦ 공략 사례')[0], formatComparison(base));
  for (const name of ['Epic Fetus', 'Ouija Board', 'Corruption + Dead Branch', 'Barricade + Body Slam']) {
    assert.ok(text.includes(name), name);
  }
  assert.match(text, /The Family Man/);
  assert.match(text, /규칙에서 도출한 가능성/);
  assert.match(text, /문서화된 활용/);
  assert.match(text, /실제 사용·빈도·필수성·실제 전략 전환·중요도 미확인/);
  // Full scope exceptions and references remain in detailed JSON, not in the brief view.
  assert.ok(strategy_cases.left.cases.some(record => record.scope.edition.includes('Repentance')));
  assert.ok(strategy_cases.right.cases.some(record => record.limits.some(limit => limit.includes('Exhaust는 전투 한정'))));
  assert.ok(strategy_cases.right.sources.some(source => source.url.includes('Exhaust')));
  for (const game of bank.metadata.games.filter(game => ![250900, 262060, 646570].includes(game.appid))) {
    const comparison = withStrategyCases(compareGames(s, game.appid, 250900));
    assert.equal(comparison.strategy_cases.left.status, 'insufficient_case_information');
    assert.deepEqual(comparison.strategy_cases.left.cases, []);
    assert.match(formatComparison(comparison), /사례 정보 부족.*전략이 없다는 뜻은 아닙니다/);
  }
});

test('사용자 응답 변경과 무관한 사례는 추천 근거·예산을 바꾸지 않고 반환값 수정에도 격리된다', () => {
  const s = actual(), snapshot = s.snapshot(), results = s.results();
  const next = s.nextQuestion();
  const first = withStrategyCases(compareGames(s, 250900, 262060));
  assert.deepEqual(s.snapshot(), snapshot);
  assert.deepEqual(s.results(), results);
  assert.deepEqual(s.nextQuestion(), next);
  s.answer('Q06', { Q06_a: 'avoid', Q06_b: 'neutral', Q06_c: 'unknown' });
  const afterAnswer = s.snapshot();
  const changed = withStrategyCases(compareGames(s, 250900, 262060));
  assert.deepEqual(first.strategy_cases, changed.strategy_cases);
  assert.deepEqual(s.snapshot(), afterAnswer);
  assert.equal(s.coreCount, 5);
  changed.strategy_cases.left.cases[0].feature.status = 'unknown';
  changed.strategy_cases.left.sources[0].title = 'modified';
  assert.deepEqual(withStrategyCases(compareGames(s, 250900, 262060)).strategy_cases, first.strategy_cases);
  const reversed = withStrategyCases(compareGames(s, 262060, 250900));
  assert.deepEqual(reversed.strategy_cases.right, first.strategy_cases.left);
  assert.deepEqual(reversed.strategy_cases.left, first.strategy_cases.right);
});

test('명령행 --cases는 비교와 JSON에서 실행되고 기본 비교에는 추가되지 않는다', () => {
  assert.deepEqual(parseCompareCommand(':compare 250900 646570 --cases'), [250900, 646570]);
  for (const command of [':compare --cases 250900 646570', ':compare 250900 646570 --case',
    ':compare 250900 646570 --cases extra', ':compare 250900 646570 --cases --cases']) {
    assert.throws(() => parseCompareCommand(command));
  }
  const output = execFileSync(process.execPath, [...cliArgs, '--compare', '250900', '646570', '--cases'], cliOptions);
  assert.match(output, /⑦ 공략 사례/);
  assert.match(output, /Barricade \+ Body Slam/);
  const json = JSON.parse(execFileSync(process.execPath,
    [...cliArgs, '--scenario', 'actual', '--compare', '262060', '646570', '--cases', '--json'], cliOptions));
  assert.equal(json.comparison.strategy_cases.left.cases[0].id, 'dd_holy_lance_party');
  assert.equal(json.core_question_count, 5);
  const basic = JSON.parse(execFileSync(process.execPath, [...cliArgs, '--compare', '250900', '646570', '--json'], cliOptions));
  assert.ok(!Object.hasOwn(basic.comparison, 'strategy_cases'));
  const invalid = spawnSync(process.execPath, [...cliArgs, '--cases'], cliOptions);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--cases는 --compare와 함께/);
});

test('대화형 공략 비교·재응답·오류 후 JSON은 사례 옵션을 유지하고 질문을 소비하지 않는다', async () => {
  const s = actual();
  const { output, snapshot } = await interact(s,
    ':compare 250900 646570 --cases\n:edit Q01\n1\n1\n:compare 999999 250900 --cases\n:json\n:quit\n');
  assert.match(output, /⑦ 공략 사례/);
  assert.match(output, /비교 오류:/);
  const start = output.indexOf('{\n  "bank_version"');
  const end = output.indexOf('\n유의미한 추가 질문', start);
  const json = JSON.parse(output.slice(start, end));
  assert.equal(json.comparison.strategy_cases.left.appid, 250900);
  assert.equal(json.answers.Q01.Q01_b, 'like');
  assert.equal(json.comparison.left.observations.find(record => record.facet_id === 'Q01_b').user_response, 'like');
  assert.equal(snapshot.core_question_count, 5);
  const reset = await interact(actual(), ':compare 250900 646570 --cases\n:compare 262060 646570\n:json\n:quit\n');
  const resetStart = reset.output.indexOf('{\n  "bank_version"');
  const resetEnd = reset.output.indexOf('\n유의미한 추가 질문', resetStart);
  assert.ok(!Object.hasOwn(JSON.parse(reset.output.slice(resetStart, resetEnd)).comparison, 'strategy_cases'));
});

test('질문 사이 공략 비교도 다음 질문·응답·질문 예산을 소비하지 않는다', async () => {
  const s = new Session(bank);
  const { output, snapshot } = await interact(s, '1\n1\n:compare 250900 262060 --cases\n:quit\n');
  assert.match(output, /Holy Lance 편성/);
  assert.equal(snapshot.core_question_count, 1);
  assert.equal(s.nextQuestion().id, 'Q01');
  assert.deepEqual(snapshot.answers.Q04, { Q04_a: 'like', Q04_b: 'like' });
});

test('5상태 × 45게임쌍의 사례 추가가 기본 비교·선택 상태·현재 평가에 영향을 주지 않는다', async () => {
  // Historical fixed hashes stay in the fixture tests. Current behavior uses
  // a before/after transformation check, so a future intentional bank version
  // does not fail an unrelated pilot test through current-path fingerprints.
  const evaluationBefore = await runDevEvaluation();
  let comparisons = 0;
  for (const scenario of [null, 'actual', 'uncertain', 'rhythm', 'both']) {
    const s = new Session(bank);
    if (scenario) playScenario(s, scenario);
    for (let a = 0; a < bank.metadata.games.length; a++) {
      for (let b = a + 1; b < bank.metadata.games.length; b++) {
        const comparison = compareGames(s, bank.metadata.games[a].appid, bank.metadata.games[b].appid);
        const snapshot = s.snapshot(), legacy = structuredClone(comparison), text = formatComparison(comparison);
        const { strategy_cases, ...remaining } = withStrategyCases(comparison);
        assert.deepEqual(remaining, legacy);
        assert.equal(strategy_cases.recommendation_use, 'excluded');
        assert.equal(formatComparison(comparison), text);
        assert.deepEqual(s.snapshot(), snapshot);
        comparisons++;
      }
    }
  }
  assert.equal(comparisons, 225);
  assert.deepEqual(await runDevEvaluation(), evaluationBefore);
});

test('선호 비교 표시: 무응답·매핑 부족·공통 응답의 무방향·공통 선호와 우열 미정을 구분한다', () => {
  const empty = new Session(bank), before = empty.snapshot();
  const noAnswers = compareGames(empty, 250900, 646570);
  assert.equal(noAnswers.left.group, 'insufficient');
  assert.match(formatComparison(noAnswers), /선호 응답 없음 · 객관적 특징만 비교/);
  assert.match(formatComparison(noAnswers), /선호 응답이 없어 공통 선호 일치를 아직 확인하지 않았습니다/);
  assert.deepEqual(empty.snapshot(), before);

  empty.answer('Q01', { Q01_a: 'like', Q01_b: 'neutral' });
  const unmapped = compareGames(empty, 250900, 646570);
  assert.ok(unmapped.left.matches.some(record => record.facet_id === 'Q01_a'));
  assert.match(formatComparison(unmapped), /응답은 전달됐지만 양쪽에 함께 매핑되는 응답 근거가 없습니다/);
  assert.match(formatComparison(unmapped), /응답 있음 · 해당 범위의 매핑 근거 부족/);
  assert.doesNotMatch(formatComparison(unmapped), /선호 응답 없음/);

  const s = actual(), shared = compareGames(s, 250900, 646570);
  assert.deepEqual(shared.common_matches.map(record => record.facet_id), ['Q06_b']);
  assert.match(formatComparison(shared), /공통 선호 근거는 있으나 게임 간 선호 우열은 미판정/);
  for (const rating of ['neutral', 'unknown']) {
    s.answer('Q06', { Q06_a: rating, Q06_b: rating, Q06_c: rating });
    const comparison = compareGames(s, 250900, 646570);
    assert.deepEqual(comparison.common_matches, []);
    assert.match(formatComparison(comparison), /공통 특징에 응답은 있으나 선호 일치\(like\)는 없습니다/);
    assert.equal(comparison.common_experiences.find(record => record.facet_id === 'Q06_b').user_response, rating);
    assert.equal(comparison.relative_fit.winner_appid, null);
  }
});

test('단독 명령은 새 무응답 세션이며 대화형 실제 입력은 같은 비교와 JSON에 전달된다', async () => {
  const args = [...cliArgs, '--compare', '250900', '646570', '--cases'];
  const output = execFileSync(process.execPath, args, cliOptions);
  const detail = JSON.parse(execFileSync(process.execPath, [...args, '--json'], cliOptions));
  assert.match(output, /선호 응답 없음/);
  assert.deepEqual(detail.answers, {});
  assert.equal(detail.core_question_count, 0);
  assert.ok(!Object.hasOwn(detail.comparison, 'common_preference_winner'));

  const s = new Session(bank);
  // Explicit CLI inputs to Q04. These are test inputs, never saved user answers.
  const interactive = await interact(s, '1\n1\n:compare 250900 646570 --cases\n:json\n:quit\n');
  assert.equal(interactive.snapshot.core_question_count, 1);
  assert.doesNotMatch(interactive.output, /선호 응답 없음 · 객관적 특징만 비교/);
  const start = interactive.output.indexOf('{\n  "bank_version"');
  const end = interactive.output.indexOf('\n명령 / Enter:', start);
  const json = JSON.parse(interactive.output.slice(start, end));
  assert.deepEqual(json.answers.Q04, { Q04_a: 'like', Q04_b: 'like' });
  for (const game of [json.comparison.left, json.comparison.right]) {
    assert.equal(game.observations.find(record => record.facet_id === 'Q04_a').user_response, 'like');
  }
});

test('공략 기본 화면은 관점별로 짧게 표시하고 원본 사실·상태·예외·URL은 JSON에 남긴다', () => {
  const comparison = withStrategyCases(compareGames(actual(), 250900, 646570));
  const before = structuredClone(comparison);
  const output = formatComparison(comparison), section = output.slice(output.indexOf('⑦ 공략 사례'));
  const viewpoints = ['구성 요소·변화', '가능해진 행동', '필요 조건', '확인 수준'];
  const positions = viewpoints.map(title => section.indexOf(`\n${title}\n`));
  assert.ok(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])));
  assert.ok(section.trim().split('\n').length <= 24);
  assert.ok(section.length < 1900);
  assert.ok(output.length < 3000);
  assert.doesNotMatch(section, /https:\/\/|isaac_epic_fetus|실제 사용 \(현재 사용자\):/);
  assert.equal((section.match(/실제 사용·빈도·필수성·실제 전략 전환·중요도 미확인/g) ?? []).length, 2);
  for (const name of ['Epic Fetus', 'Ouija Board', 'Corruption + Dead Branch', 'Barricade + Body Slam']) assert.ok(section.includes(name));
  assert.match(section, /서로 같은 전략이거나 사례 수로 우열이 정해진다는 뜻은 아닙니다/);
  const record = comparison.strategy_cases.left.cases.find(record => record.id === 'isaac_ouija_board');
  assert.ok(record.before && record.conditions.text && record.scope.edition.includes('Repentance'));
  assert.ok(comparison.strategy_cases.left.sources.every(source => source.url.startsWith('https://')));
  assert.equal(record.strategy_shift.status, 'unknown');
  assert.deepEqual(comparison, before);
});

test('요약은 원 사실의 상태를 따르며 혼합된 실제 사용을 모두 unknown으로 숨기지 않는다', () => {
  const comparison = withStrategyCases(compareGames(actual(), 250900, 646570));
  const original = structuredClone(comparison.strategy_cases.left);
  // Exercise future mixed states with an isolated test copy; no recorded fact changes.
  const epic = comparison.strategy_cases.left.cases[0];
  epic.capability_change.status = 'unknown';
  epic.player_use = { status: 'confirmed', text: '테스트 복사본의 실행 확인', evidence_refs: [] };
  const output = formatComparison(comparison);
  assert.match(output, /Epic Fetus — 아이템: 일반 눈물 → 조준점 미사일 \[미확인\]/);
  assert.match(output, /실제 사용: Epic Fetus \[확인\].*Ouija Board \[미확인\]/);
  assert.match(output, /빈도·필수성·실제 전략 전환·중요도 미확인/);
  assert.deepEqual(withStrategyCases(compareGames(actual(), 250900, 646570)).strategy_cases.left, original);
});

test('모든 사례 미입력 개발 게임의 비교를 뒤집어도 게임별 요약·원본 근거·상태가 유지된다', () => {
  const s = actual();
  for (const game of bank.metadata.games.filter(game => ![250900, 262060, 646570].includes(game.appid))) {
    const forward = withStrategyCases(compareGames(s, 250900, game.appid));
    const reverse = withStrategyCases(compareGames(s, game.appid, 250900));
    assert.deepEqual(forward.strategy_cases.left, reverse.strategy_cases.right);
    assert.deepEqual(forward.strategy_cases.right, reverse.strategy_cases.left);
    const section = comparison => formatComparison(comparison).split('⑦ 공략 사례')[1];
    const lines = comparison => section(comparison).split('\n').filter(line => line.startsWith(`- ${game.name}:`) || line.startsWith('- The Binding of Isaac: Rebirth:')).sort();
    assert.deepEqual(lines(forward), lines(reverse));
    assert.match(section(forward), /사례 정보 부족 \(전략이 없다는 뜻은 아닙니다/);
    assert.equal(forward.relative_fit.winner_appid, null);
  }
  const neither = withStrategyCases(compareGames(s, 1942280, 247080));
  assert.match(formatComparison(neither), /사례 정보 부족/);
  assert.doesNotMatch(formatComparison(neither).split('⑦ 공략 사례')[1], /실제 사용·빈도·필수성.*미확인/);
});
