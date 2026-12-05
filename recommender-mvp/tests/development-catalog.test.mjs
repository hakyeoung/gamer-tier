import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadBank, Session, validateBank } from '../engine.mjs';
import { recommendGames, loadRecommendationFeatures, answerCoreExperience } from '../recommendation.mjs';
import { loadDevelopmentCatalog, DEVELOPMENT_ROOT, admissionSummary, reviewDevelopmentArtifacts } from '../development-catalog.mjs';
import { createDevelopmentSession, developmentReport, compareDevelopmentGames } from '../development-session.mjs';
import { importResponseProfile } from '../response-profile.mjs';
import { loadExperienceQuestions } from '../experience-questions.mjs';
import { SCENARIOS, playScenario } from '../scenarios.mjs';
import { runDevelopmentCLI } from '../cli-development.mjs';
import { runPreparedPair } from '../development-candidates/real-pair-2026-11-14/run-pair.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, value) => { writeFileSync(file, JSON.stringify(value, null, 2) + '\n'); return sha(readFileSync(file)); };
const base = await loadBank();
const bankHash = sha(readFileSync(new URL('../../questions/roguelike_question_bank_v03.json', import.meta.url)));
const registry = loadExperienceQuestions(base, { version: 2 }).questions;
const ID = 990000001; // Entirely invented test-only game; never a catalog lookup.

function syntheticGame(appid = ID) {
  const legacy = (dim, description, status = 'confirmed') => ({ description, status, scope: `synthetic ${dim}`, note: 'synthetic-only mechanism', evidence_ref: `test_${appid}_${dim}` });
  const unknown = () => ({ status: 'unknown', value: null, evidence_refs: [], limits: ['not assessed in synthetic case'] });
  const dimensions = {
    D1: legacy('D1', 'Move and choose when to attack.'), D2: legacy('D2', 'Real-time encounters.'),
    D3: legacy('D3', 'Choose tools and respond to encounters.'),
    D4: { legacy_v09: legacy('D4', 'Unassessed growth.', 'unknown'), growth_operations: [],
      unresolved_actions: ['acquire', 'replace', 'upgrade', 'remove_refine'].map(action => ({ action, ...unknown() })), configuration_context: [] },
    D5: { legacy_v09: legacy('D5', 'Unassessed persistence.', 'unknown'),
      challenge_units: [{ id: 'run', kind: 'run', parent_unit_id: null, status: 'unknown', value: null, evidence_refs: [], limits: ['synthetic'] }],
      reset_events: ['failure', 'abandonment'].map(trigger => ({ id: trigger, trigger, unit_id: 'run', lost_state: unknown(), retained_state: unknown() })),
      persistent_state: [], progression: [], unresolved: [unknown()] },
    D6A: legacy('D6A', 'A visible wind-up before an attack.'), D6B: legacy('D6B', 'Unassessed patterns.', 'unknown'),
  };
  return { appid, name: `Synthetic ${appid}`, edition_scope: 'invented test fixture, not a real game', dimensions };
}

function packet(game) {
  return { document_type: 'development_feature_packet', schema_version: 'development-feature-packet/1', feature_definition_version: '0.10',
    dataset_role: 'development_only', games: [game], evidence: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B'].map(dim => ({
      id: `test_${game.appid}_${dim}`, kind: 'external_mechanic', document: null, document_sha256: null,
      locator: `synthetic/${dim}`, excerpt: `Synthetic ${dim} test statement`, url: `https://example.invalid/synthetic/${game.appid}/${dim}`,
      accessed_on: '2026-11-14', verification: 'web_search_page_content', limits: ['Synthetic test-only provenance; no real web request'] })) };
}

function review(game, qid, fid, dim) {
  const f = base.questions.find(q => q.id === qid).facets.find(f => f.id === fid), source = game.dimensions[dim];
  return { id: `${fid}_review`, target: { kind: 'bank_facet', question_id: qid, facet_id: fid }, disposition: 'reuse_same_scope',
    semantic_text: f.text, scope: source.scope, reason: 'Explicit synthetic mechanism/scope review; never a genre match',
    reviewer: { id: 'synthetic-reviewer', reference: 'synthetic-test-only' }, meaning_match: 'same', scope_match: 'same', basis: 'documented_mechanic',
    claims: [{ dimension: dim, evidence_ref: source.evidence_ref, excerpt: source.description, scope: source.scope }] };
}

function fixture(t, { game = syntheticGame(), rows = null, cli = false } = {}) {
  const directory = mkdtempSync(path.join(cli ? path.join(DEVELOPMENT_ROOT, 'artifacts') : tmpdir(), 'recommender-development-'));
  const approvedRoot = cli ? DEVELOPMENT_ROOT : directory;
  const storage = cli ? directory : path.join(directory, 'artifacts');
  mkdirSync(storage, { recursive: true });
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(cli ? path.join(DEVELOPMENT_ROOT, 'artifacts') : tmpdir()));
    assert.ok(path.basename(directory).startsWith('recommender-development-'));
    rmSync(directory, { recursive: true, force: true });
  });
  const featureFile = path.join(storage, 'feature.json'), mappingFile = path.join(storage, 'mapping.json');
  const feature = packet(game), featureHash = save(featureFile, feature);
  const mapping = { document_type: 'development_question_mapping_review', schema_version: 'development-mapping-review/1', appid: game.appid,
    feature_sha256: featureHash, bank_sha256: bankHash, reviews: rows ?? [review(game, 'Q01', 'Q01_a', 'D1'), review(game, 'Q02', 'Q02_a', 'D2')] };
  const mappingHash = save(mappingFile, mapping);
  const entry = { appid: game.appid, feature_file: path.relative(approvedRoot, featureFile).replaceAll('\\', '/'), feature_sha256: featureHash,
    mapping_file: path.relative(approvedRoot, mappingFile).replaceAll('\\', '/'), mapping_sha256: mappingHash, approval_id: 'synthetic-admission' };
  const catalog = { schema_version: 'approved-development-catalog/1', catalog_id: 'synthetic-catalog', version: 1, games: [entry] };
  const catalogPath = path.join(directory, 'catalog.json'), approvalPath = path.join(directory, 'external-approval.json');
  save(catalogPath, catalog);
  const approval = { schema_version: 'external-development-approval/1', issuer: { id: 'synthetic-external-authority', reference: 'test-only' },
    issued_at: '2026-11-14', decisions: [{ approval_id: entry.approval_id, appid: game.appid, decision: 'approved', dataset_role: 'development_only',
      feature_sha256: featureHash, mapping_sha256: mappingHash, isolation: { status: 'cleared', overlap: 'no_overlap', assessment_ref: 'synthetic-no-protected-data-used' } }] };
  const options = { catalogPath, approvalPath, approvalSha256: save(approvalPath, approval), root: approvedRoot };
  return { directory, options, game, feature, mapping, catalog, approval, featureFile, mappingFile,
    rewriteApproval() { options.approvalSha256 = save(approvalPath, approval); },
    rewriteMapping() { entry.mapping_sha256 = save(mappingFile, mapping); approval.decisions[0].mapping_sha256 = entry.mapping_sha256;
      save(catalogPath, catalog); this.rewriteApproval(); },
    rewriteFeature() { entry.feature_sha256 = save(featureFile, feature); mapping.feature_sha256 = entry.feature_sha256;
      approval.decisions[0].feature_sha256 = entry.feature_sha256; this.rewriteMapping(); },
  };
}

function responses(input, core = 'like', questions = { Q01: { Q01_a: 'like' }, Q02: { Q02_a: 'like' } }, appid = ID) {
  return { schema_version: 'development-response/1', input_sha256: input.input.input_sha256,
    response_profile: { schema_version: 'response-profile/1',
      profile: { id: 'synthetic-development', version: 1, kind: 'synthetic', source: { kind: 'synthetic_test' } },
      questions, core_experiences: core ? { [appid]: { response: core, evidence_ref: `test_${appid}_D3` } } : {} } };
}
const status = (session, appid = ID) => recommendGames(session).games.find(g => g.appid === appid);

test('기존 9개 기준점의 질문·추천 결과와 보존 데이터 지문이 변경되지 않는다', async () => {
  const before = json(new URL('../development-catalog/baseline-before.json', import.meta.url));
  const bank = await loadBank();
  for (const name of Object.keys(SCENARIOS)) {
    const s = new Session(bank); playScenario(s, name);
    assert.equal(sha(JSON.stringify({ snapshot: s.snapshot(), recommendation: recommendGames(s) })), before.cases[name].sha256);
  }
  const s = new Session(bank);
  importResponseProfile(s, json(new URL('../profiles/current-user-adaptive-v2.json', import.meta.url))); s.experienceSchema = 2;
  assert.equal(sha(JSON.stringify({ results: s.results(), recommendation: recommendGames(s) })), before.cases.current_user.sha256);
  for (const [file, expected] of Object.entries(before.protected_sha256)) assert.equal(sha(preservedInputBytes(file, expected)), expected, file);
});

test('기본 실행과 빈 명시 카탈로그는 네 격리 후보를 읽거나 포함하지 않는다', async () => {
  const input = await loadDevelopmentCatalog();
  assert.equal(input.bank.metadata.games.length, 10);
  assert.deepEqual(recommendGames(new Session(input.bank)), recommendGames(new Session(await loadBank())));
  for (const id of [3405340, 1966900, 2218750, 1282730]) assert.ok(!input.bank.metadata.games.some(g => g.appid === id));
  assert.deepEqual(input.input.approved_appids, []);
  const output = await runDevelopmentCLI([]);
  assert.equal(output.recommendation.games.length, 10);
  assert.equal(output.response_source, null);
  assert.throws(() => compareDevelopmentGames(output, 3405340, 1282730), /not in/);
});

test('외부 승인 지문·명시적 승인·격리 해소가 없으면 아티팩트를 읽기 전에 거절한다', async t => {
  for (const kind of ['missing', 'pin', 'pending', 'unknown', 'overlap', 'rejected']) {
    const f = fixture(t);
    rmSync(f.featureFile); rmSync(f.mappingFile); // An artifact read would produce ENOENT instead.
    if (kind === 'missing') f.options.approvalPath = null;
    if (kind === 'pin') f.options.approvalSha256 = '0'.repeat(64);
    if (kind === 'pending' || kind === 'rejected') f.approval.decisions[0].decision = kind;
    if (kind === 'unknown') f.approval.decisions[0].isolation.status = 'unknown';
    if (kind === 'overlap') f.approval.decisions[0].isolation.overlap = 'overlap';
    if (!['missing', 'pin'].includes(kind)) f.rewriteApproval();
    await assert.rejects(loadDevelopmentCatalog(f.options), /approval|admission/i);
  }
});

test('승인은 한 항목이라도 부족하면 전체 로드를 원자적으로 중단한다', async t => {
  const f = fixture(t);
  f.catalog.games.push({ ...f.catalog.games[0], appid: ID + 1, approval_id: 'not-issued' });
  save(f.options.catalogPath, f.catalog); rmSync(f.featureFile);
  await assert.rejects(loadDevelopmentCatalog(f.options), /admission/);
  assert.equal((await loadBank()).metadata.games.length, 10);
});

test('승인된 임의 게임은 기존 규칙으로 supported/caution/conflict/insufficient를 판단한다', async t => {
  const input = await loadDevelopmentCatalog(fixture(t).options);
  for (const [core, questions, expected] of [
    ['like', { Q01: { Q01_a: 'like' }, Q02: { Q02_a: 'like' } }, 'supported'],
    ['like', { Q01: { Q01_a: 'avoid' }, Q02: { Q02_a: 'like' } }, 'caution'],
    ['avoid', {}, 'conflict'], [null, {}, 'insufficient'],
    ['like', { Q01: { Q01_a: 'unknown' }, Q02: { Q02_a: 'like' } }, 'insufficient'],
  ]) {
    const result = status(createDevelopmentSession(input, responses(input, core, questions)));
    assert.equal(result.status, expected);
    assert.equal(result.worth_replaying.result, 'unknown');
  }
  assert.equal((await loadBank()).metadata.games.length, 10);
});

test('확장 세션에서도 기존 10개 게임의 근거·판단이 동일하다', async t => {
  const input = await loadDevelopmentCatalog(fixture(t).options);
  for (const name of Object.keys(SCENARIOS)) {
    const old = new Session(base), extended = new Session(input.bank);
    playScenario(old, name); playScenario(extended, name);
    const oldIds = new Set(base.metadata.games.map(g => g.appid));
    assert.deepEqual(extended.results().filter(g => oldIds.has(g.appid)), old.results());
    assert.deepEqual(recommendGames(extended).games.filter(g => oldIds.has(g.appid)), recommendGames(old).games);
  }
  const old = new Session(base), extended = new Session(input.bank);
  const payload = json(new URL('../profiles/current-user-adaptive-v2.json', import.meta.url));
  importResponseProfile(old, payload); importResponseProfile(extended, payload);
  assert.deepEqual(recommendGames(extended).games.filter(g => g.appid !== ID), recommendGames(old).games);
});

test('승인된 복수 합성 게임도 같은 엔진에서 비교하고 각 출처를 분리한다', async t => {
  const first = fixture(t), second = fixture(t, { game: syntheticGame(ID + 1) });
  const featureFile = path.join(first.directory, 'artifacts', 'second-feature.json');
  const mappingFile = path.join(first.directory, 'artifacts', 'second-mapping.json');
  writeFileSync(featureFile, readFileSync(second.featureFile)); writeFileSync(mappingFile, readFileSync(second.mappingFile));
  const entry = { ...second.catalog.games[0], feature_file: 'artifacts/second-feature.json', mapping_file: 'artifacts/second-mapping.json', approval_id: 'synthetic-admission-2' };
  first.catalog.games.push(entry); save(first.options.catalogPath, first.catalog);
  first.approval.decisions.push({ ...second.approval.decisions[0], approval_id: entry.approval_id }); first.rewriteApproval();
  const input = await loadDevelopmentCatalog(first.options), envelope = responses(input);
  envelope.response_profile.core_experiences[ID + 1] = { response: 'avoid', evidence_ref: `test_${ID + 1}_D3` };
  const report = developmentReport(createDevelopmentSession(input, envelope), input);
  const pair = compareDevelopmentGames(report, ID, ID + 1);
  assert.equal(report.recommendation.games.length, 12);
  assert.equal(pair.left.status, 'supported'); assert.equal(pair.right.status, 'conflict');
  assert.ok(pair.left.positive[0].source.includes('mapping.json'));
  assert.ok(pair.right.positive[0].source.includes('second-mapping.json'));
  assert.equal(pair.relative_fit.winner_appid, null);
  assert.equal(admissionSummary(input.bank).approved_appids.length, 2);
});

test('D1~D3 partial은 직접 like가 있어도 정보 부족이며 매핑을 자동 생성하지 않는다', async t => {
  for (const dim of ['D1', 'D2', 'D3']) {
    const game = syntheticGame(); game.dimensions[dim].status = 'partial';
    const rows = dim === 'D3' ? [review(game, 'Q01', 'Q01_a', 'D1'), review(game, 'Q02', 'Q02_a', 'D2')] : [];
    const input = await loadDevelopmentCatalog(fixture(t, { game, rows }).options);
    const result = status(createDevelopmentSession(input, responses(input)));
    assert.equal(result.status, 'insufficient');
    assert.ok(result.missing.some(row => row.id === `core_${dim}` && row.blocking_worth_trying));
  }
});

test('매핑 부재는 조작·시간 확인을 건너뛰어 supported가 되지 않는다', async t => {
  const input = await loadDevelopmentCatalog(fixture(t, { rows: [] }).options);
  const session = createDevelopmentSession(input, responses(input));
  const report = developmentReport(session, input), row = report.diagnostics.find(g => g.appid === ID);
  assert.equal(row.status, 'insufficient');
  assert.deepEqual(row.question_mapping_gaps.filter(g => g.id.startsWith('catalog_')).map(g => g.dimension), ['D1', 'D2']);
  assert.equal(status(session).positive.filter(e => e.kind !== 'direct_core_experience_preference').length, 0);
  assert.ok(row.blocking_reasons.length >= 2);
});

test('같은 의미 재사용·개별 검토·표현 불가·partial 보류를 별도로 보존한다', async t => {
  const game = syntheticGame(); game.dimensions.D6A.status = 'partial';
  const pending = review(game, 'Q05', 'Q05_b', 'D3'); pending.disposition = 'game_review_required'; pending.scope_match = 'unconfirmed';
  const notExpressible = { ...pending, id: 'unexpressed', target: { kind: 'unexpressed_experience', experience_id: 'synthetic-choice-pacing' },
    disposition: 'not_expressible', semantic_text: 'unexpressed synthetic experience', claims: [] };
  const deferred = { ...pending, id: 'partial', target: { kind: 'scoped_experience', experience_id: 'combat.attack_cue/1' },
    semantic_text: registry.find(q => q.id === 'E_ATTACK_CUE').targets[0].text, disposition: 'deferred_objective_partial', basis: 'documented_cue',
    claims: [{ dimension: 'D6A', evidence_ref: game.dimensions.D6A.evidence_ref, excerpt: game.dimensions.D6A.description, scope: game.dimensions.D6A.scope }] };
  const input = await loadDevelopmentCatalog(fixture(t, { game, rows: [review(game, 'Q01', 'Q01_a', 'D1'), pending, notExpressible, deferred] }).options);
  const report = developmentReport(createDevelopmentSession(input), input), row = report.diagnostics.find(g => g.appid === ID);
  assert.equal(row.mapping_reviews.length, 4);
  assert.equal(row.experiences_not_expressible.length, 1);
  assert.equal(status(createDevelopmentSession(input)).positive.length, 0);
  assert.ok(!input.bank.questions.find(q => q.id === 'Q05').facets.find(f => f.id === 'Q05_b').supported_examples.some(e => e.appid === ID));
});

test('검토된 독립 정보 경험은 기존 의미 ID로만 연결하고 다른 경험에 복사하지 않는다', async t => {
  const game = syntheticGame(), source = game.dimensions.D6A;
  const row = { ...review(game, 'Q01', 'Q01_a', 'D1'), id: 'cue', target: { kind: 'scoped_experience', experience_id: 'combat.attack_cue/1' },
    semantic_text: registry.find(q => q.id === 'E_ATTACK_CUE').targets[0].text, scope: source.scope, basis: 'documented_cue',
    claims: [{ dimension: 'D6A', evidence_ref: source.evidence_ref, excerpt: source.description, scope: source.scope }] };
  const input = await loadDevelopmentCatalog(fixture(t, { game, rows: [review(game, 'Q01', 'Q01_a', 'D1'), review(game, 'Q02', 'Q02_a', 'D2'), row] }).options);
  const envelope = responses(input); envelope.response_profile.experience_answers = { 'combat.attack_cue/1': 'avoid' };
  const result = status(createDevelopmentSession(input, envelope));
  assert.equal(result.status, 'caution');
  assert.ok(result.concerns.some(e => e.semantic_id === 'combat.attack_cue/1' && e.source.includes('mapping.json')));
  assert.ok(!result.positive.some(e => e.semantic_id === 'combat.pattern_prediction/1'));
});

test('장르·잘못된 의미·범위·근거·부분 확인을 활성 매핑으로 승인할 수 없다', async t => {
  const mutations = [
    f => { f.mapping.reviews[0].semantic_text = 'same genre'; },
    f => { f.mapping.reviews[0].scope_match = 'unconfirmed'; },
    f => { f.mapping.reviews[0].claims[0].excerpt = 'not present'; },
    f => { f.mapping.reviews[0].claims[0].scope = 'different scope'; },
    f => { f.mapping.reviews[0].claims[0].evidence_ref = 'user_likes_it'; },
    f => { f.mapping.reviews[0].target.facet_id = 'Q01_b'; },
  ];
  for (const mutate of mutations) {
    const f = fixture(t); mutate(f); f.rewriteMapping();
    await assert.rejects(loadDevelopmentCatalog(f.options), /Mapping|mapping|semantic/);
  }
  const game = syntheticGame(); game.dimensions.D1.status = 'partial';
  const f = fixture(t, { game });
  await assert.rejects(loadDevelopmentCatalog(f.options), /Partial/);
});

test('잘못된 승인·파일·은행 지문과 승인 뒤 변조를 거절한다', async t => {
  for (const kind of ['feature', 'mapping', 'bank', 'approval-appid', 'feature-pin']) {
    const f = fixture(t);
    if (kind === 'feature') writeFileSync(f.featureFile, '{}');
    if (kind === 'mapping') writeFileSync(f.mappingFile, '{}');
    if (kind === 'bank') { f.mapping.bank_sha256 = '0'.repeat(64); f.rewriteMapping(); }
    if (kind === 'approval-appid') { f.approval.decisions[0].appid++; f.rewriteApproval(); }
    if (kind === 'feature-pin') { f.approval.decisions[0].feature_sha256 = '0'.repeat(64); f.rewriteApproval(); }
    await assert.rejects(loadDevelopmentCatalog(f.options), /SHA-256|mismatch|admission/);
  }
  const f = fixture(t), input = await loadDevelopmentCatalog(f.options);
  input.bank.metadata.games[0].name = 'tampered';
  assert.throws(() => new Session(input.bank), /mutated/);
});

test('격리 문서·사용자 평가·임의 확장 은행은 승인 입력으로 위장할 수 없다', async t => {
  for (const kind of ['quarantine', 'user_label', 'extra_fact', 'prototype_key']) {
    const f = fixture(t);
    if (kind === 'quarantine') f.feature.dataset_role = 'development_candidate_quarantine';
    if (kind === 'user_label') f.feature.worth_trying = 'positive';
    if (kind === 'extra_fact') f.feature.games[0].dimensions.D1.user_intention = 'negative';
    if (kind === 'prototype_key') f.feature.games[0].dimensions.D1.toString = 'unexpected property';
    f.rewriteFeature();
    await assert.rejects(loadDevelopmentCatalog(f.options), /packet|schema|fields/);
  }
  const forged = structuredClone(base); forged.metadata.games.push({ appid: ID, name: 'not admitted' });
  assert.throws(() => validateBank(forged));
  const injected = new Session(base), injectedFeatures = loadRecommendationFeatures(base), extra = packet(syntheticGame());
  injected.bank.metadata.games.push({ appid: ID, name: extra.games[0].name });
  injectedFeatures.games.push(...extra.games); injectedFeatures.evidence.push(...extra.evidence);
  assert.throws(() => recommendGames(injected, injectedFeatures)); // No mutation-after-construction bypass.
  const input = await loadDevelopmentCatalog(fixture(t).options);
  assert.throws(() => new Session(structuredClone(input.bank))); // JSON cannot clone the admission capability.
  const s = new Session(input.bank), feature = loadRecommendationFeatures(s.bank);
  feature.games.find(g => g.appid === ID).dimensions.D1.status = 'unknown';
  assert.throws(() => recommendGames(s, feature), /mutated/);
});

test('경로 순회·전용 루트 밖·기존 ID 중복을 읽기 전에 거절한다', async t => {
  for (const badPath of ['../outside.json', 'artifacts/../../outside.json', 'artifacts\\outside.json', '/absolute.json']) {
    const f = fixture(t); f.catalog.games[0].feature_file = badPath; save(f.options.catalogPath, f.catalog);
    await assert.rejects(loadDevelopmentCatalog(f.options), /path/);
  }
  const f = fixture(t); f.catalog.games[0].appid = 250900; save(f.options.catalogPath, f.catalog);
  await assert.rejects(loadDevelopmentCatalog(f.options), /base/);
});

test('외부 승인에 검증 ID 목록 등 알 수 없는 필드가 있으면 거절한다', async t => {
  const f = fixture(t); f.approval.validation_game_ids = [];
  f.rewriteApproval();
  await assert.rejects(loadDevelopmentCatalog(f.options), /invalid fields/);
});

test('새 필수 박자 모드를 일반 질문 연결로 우회해 승인하지 않는다', async t => {
  const game = syntheticGame();
  const f = fixture(t, { game, rows: [review(game, 'Q01', 'Q01_a', 'D1'), review(game, 'Q02', 'Q02_c', 'D2')] });
  await assert.rejects(loadDevelopmentCatalog(f.options), /required-mode/);
});

test('아티팩트 디렉터리 자체의 외부 junction도 읽기 전에 거절한다', async t => {
  const f = fixture(t), outside = mkdtempSync(path.join(tmpdir(), 'recommender-external-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(outside)), path.resolve(tmpdir()));
    assert.ok(path.basename(outside).startsWith('recommender-external-'));
    rmSync(outside, { recursive: true, force: true });
  });
  writeFileSync(path.join(outside, 'feature.json'), readFileSync(f.featureFile));
  writeFileSync(path.join(outside, 'mapping.json'), readFileSync(f.mappingFile));
  const artifacts = path.resolve(f.directory, 'artifacts');
  assert.equal(path.dirname(artifacts), path.resolve(f.directory));
  assert.equal(path.basename(artifacts), 'artifacts');
  rmSync(artifacts, { recursive: true });
  symlinkSync(outside, artifacts, 'junction');
  await assert.rejects(loadDevelopmentCatalog(f.options), /escapes/);
});

test('응답은 입력 지문에 묶인 직접 프로필만 받으며 예상 의향은 변환하지 않는다', async t => {
  const input = await loadDevelopmentCatalog(fixture(t).options);
  const envelope = responses(input); envelope.input_sha256 = '0'.repeat(64);
  assert.throws(() => createDevelopmentSession(input, envelope), /bound/);
  assert.throws(() => createDevelopmentSession(input, { worth_trying: 'positive' }), /bound/);
  const extra = responses(input); extra.response_profile.worth_trying = 'positive';
  assert.throws(() => createDevelopmentSession(input, extra));
  const noAnswers = createDevelopmentSession(input);
  assert.equal(noAnswers.answers.size, 0);
  assert.equal(noAnswers.coreExperienceAnswers?.size ?? 0, 0);
  assert.equal(status(noAnswers).status, 'insufficient');
});

test('개발용 CLI는 승인된 카탈로그 비교·출처·부족 사유를 실제 JSON으로 출력한다', async t => {
  const f = fixture(t, { cli: true });
  const args = ['--catalog', f.options.catalogPath, '--approval-file', f.options.approvalPath,
    '--approval-sha256', f.options.approvalSha256, '--compare', String(ID), '250900', '--core-question', String(ID), '--json'];
  const cli = JSON.parse(execFileSync(process.execPath, ['recommender-mvp/cli-development.mjs', ...args],
    { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 }));
  assert.equal(cli.recommendation.games.length, 11);
  assert.equal(cli.comparison.left.status, 'insufficient');
  assert.ok(cli.comparison.left.diagnostics.user_response_gaps.length);
  assert.equal(cli.comparison.left.worth_replaying.result, 'unknown');
  assert.ok(cli.core_question.context[0].source.document.endsWith('feature.json'));
  assert.equal(cli.input.issuer.id, 'synthetic-external-authority');
  await assert.rejects(runDevelopmentCLI(['--adaptive-v2']), /Unsupported/);
});

test('승인 없는 정적 사전 검토는 실제 검증을 재사용하되 런타임을 등록하지 않는다', async t => {
  const f = fixture(t);
  const result = await reviewDevelopmentArtifacts({ featureBytes: readFileSync(f.featureFile), mappingBytes: readFileSync(f.mappingFile) });
  assert.equal(result.admission, 'not_granted');
  assert.equal(result.runtime_registered, false);
  assert.equal(result.recommendation_executed, false);
  assert.equal(result.feature_sha256, f.catalog.games[0].feature_sha256);
  assert.equal(result.mappings.length, 2);
  assert.throws(() => new Session({ ...base, metadata: { ...base.metadata, games: [...base.metadata.games, { appid: ID, name: 'Unadmitted' }] } }));
  await assert.rejects(loadDevelopmentCatalog({ ...f.options, approvalPath: null, approvalSha256: null }), /Explicit external approval/);
  assert.equal((await loadDevelopmentCatalog()).bank.metadata.games.length, 10);
});

test('정적 사전 검토도 partial의 활성 매핑과 지문·의미 오류를 거부한다', async t => {
  const f = fixture(t);
  f.feature.games[0].dimensions.D1.status = 'partial'; f.rewriteFeature();
  const check = () => reviewDevelopmentArtifacts({ featureBytes: readFileSync(f.featureFile), mappingBytes: readFileSync(f.mappingFile) });
  await assert.rejects(check(), /Partial\/unreviewed/);
  f.mapping.reviews[0].disposition = 'deferred_objective_partial'; f.rewriteMapping();
  const result = await check();
  assert.equal(result.objective_core.D1, 'partial');
  assert.equal(result.mappings[0].disposition, 'deferred_objective_partial');
  f.mapping.feature_sha256 = '0'.repeat(64); f.rewriteMapping();
  await assert.rejects(check(), /input\/version mismatch/);
  f.mapping.feature_sha256 = f.catalog.games[0].feature_sha256;
  f.mapping.reviews[0].semantic_text = 'A different question meaning'; f.rewriteMapping();
  await assert.rejects(check(), /semantic text/);
});

test('정적 사전 검토는 사용자 평가가 섞인 패킷을 허용하지 않는다', async t => {
  const f = fixture(t); f.feature.worth_trying = 'avoid'; f.rewriteFeature();
  await assert.rejects(reviewDevelopmentArtifacts({ featureBytes: readFileSync(f.featureFile), mappingBytes: readFileSync(f.mappingFile) }), /invalid fields/);
});

test('실제 쌍 실행 도구는 승인 없이 응답 파일이나 비교 결과를 만들지 않는다', async () => {
  const files = ['approved-run.responses.json', 'approved-run.report.json'].map(name =>
    new URL(`../development-candidates/real-pair-2026-11-14/${name}`, import.meta.url));
  const before = files.map(file => existsSync(file) ? readFileSync(file) : null);
  await assert.rejects(runPreparedPair([]), /Explicit external approval/);
  for (const [index, file] of files.entries()) assert.deepEqual(existsSync(file) ? readFileSync(file) : null, before[index]);
  await assert.rejects(runPreparedPair(['--answers', 'user-labels.json']), /Unsupported/);
});
