// Read-only diagnostic. Imports the current simulator; never changes its policy,
// bank, mappings, question budget or user responses. JSON is written to stdout.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadBank, Session } from './engine.mjs';

const bank = await loadBank();
const actualAnswers = [
  ['Q04', { Q04_a: 'like', Q04_b: 'like' }],
  ['Q01', { Q01_a: 'like', Q01_b: 'avoid' }],
  ['Q02', { Q02_a: 'like', Q02_b: 'like', Q02_c: 'avoid' }],
  ['Q06', { Q06_a: 'like', Q06_b: 'like', Q06_c: 'like' }],
  ['Q08', { Q08_a: 'like', Q08_b: 'neutral' }],
];
const comparisonQuestions = ['Q05', 'Q07', 'Q08', 'Q09', 'Q10', 'Q12', 'Q13'];
const expectedPositive = [250900, 262060, 266510, 590380, 646570, 881100, 1868140, 2379780].sort((a, b) => a - b);
const ids = results => results.filter(r => r.group === 'positive_only').map(r => r.appid).sort((a, b) => a - b);
const counts = results => Object.fromEntries([...new Set(results.map(r => r.group))].map(group =>
  [group, results.filter(r => r.group === group).length]));
const summarizeGame = game => ({
  appid: game.appid, name: game.name, group: game.group, evidence_group: game.evidence_group,
  positive_facets: game.positive.map(e => e.facet_id), concern_facets: game.concerns.map(e => e.facet_id),
  directional_unconfirmed_facets: game.unconfirmed.filter(e => ['like', 'avoid'].includes(e.response)).map(e => e.facet_id),
  standard_mode: game.standard_mode,
});
function replay(length = 4) {
  const session = new Session(bank, { budget: 5 });
  for (const [id, answer] of actualAnswers.slice(0, length)) session.answer(id, answer);
  return session;
}

const actual = new Session(bank, { budget: 5 });
const stages = [];
for (const [id, answer] of actualAnswers) {
  assert.equal(actual.nextQuestion()?.id, id, 'Actual next-question path changed; recheck the report');
  actual.answer(id, answer);
  stages.push({ answered: id, group_counts: counts(actual.results()),
    next_question_id: actual.nextQuestion()?.id ?? null, positive_only_ids: ids(actual.results()) });
}
assert.deepEqual(ids(actual.results()), expectedPositive);
assert.equal(actual.coreCount, 5);
assert.equal(actual.nextQuestion(), null);
assert.ok(!actual.answers.has('Q02-R'));
const base = replay();
assert.equal(base.nextQuestion()?.id, 'Q08');
assert.deepEqual(ids(base.results()), expectedPositive);
const baseDiagnostics = base.selectionDiagnostics();
const baseIds = new Set(base.candidates().map(g => g.appid));

const alternatives = comparisonQuestions.map(id => {
  const q = base.questions.get(id);
  const d = baseDiagnostics.alternatives.find(row => row.question_id === id);
  const visible = base.visibleFacets(q);
  const known = new Map(d.facet_evidence.map(f => [f.facet_id, new Set(f.supported_candidates.map(e => e.appid))]));
  const sharedPairs = d.comparison_pairs.filter(pair => [...known.values()].some(set => pair.appids.every(appid => set.has(appid))));
  for (const pair of d.comparison_pairs) {
    assert.equal(pair.absence_inferred, false);
    assert.equal(pair.witnesses.length, 2);
    assert.notEqual(pair.witnesses[0].facet_id, pair.witnesses[1].facet_id);
    for (const witness of pair.witnesses) assert.ok(known.get(witness.facet_id).has(witness.appid));
  }
  const patterns = [];
  if (d.eligible) {
    // Exhaustive finite sensitivity, NOT predictions of the actual user's reply.
    const codes = ['like', 'avoid', 'neutral', 'unknown'];
    for (let pattern = 0; pattern < codes.length ** visible.length; pattern++) {
      let remaining = pattern;
      const answers = Object.fromEntries(visible.map(f => {
        const code = codes[remaining % codes.length];
        remaining = Math.floor(remaining / codes.length);
        return [f.id, code];
      }));
      const session = replay();
      session.answer(id, answers); // Force this eligible alternative as question 5 only.
      const result = session.results();
      const changed = result.filter(r => baseIds.has(r.appid) && r.group !== 'positive_only').map(r => r.appid);
      if (!Object.values(answers).includes('avoid')) assert.equal(changed.length, 0);
      assert.equal(session.coreCount, 5);
      patterns.push({ answers, positive_only_count: ids(result).length, changed_from_base_candidates: changed });
    }
  }
  const histogram = Object.fromEntries([...new Set(patterns.map(p => p.positive_only_count))].sort((a, b) => a - b)
    .map(n => [n, patterns.filter(p => p.positive_only_count === n).length]));
  return {
    question_id: id, ...d,
    excluded_from_current_pool: visible.map(f => ({ facet_id: f.id,
      examples: f.supported_examples.filter(e => !baseIds.has(e.appid)).map(e => ({ appid: e.appid, scope_or_note: e.scope_or_note })) })),
    not_applied_in_current_pool: visible.map(f => ({ facet_id: f.id,
      examples: f.supported_examples.filter(e => baseIds.has(e.appid) && !known.get(f.id).has(e.appid)) })),
    uncovered_candidate_ids: [...baseIds].filter(appid => !d.covered_candidate_ids.includes(appid)),
    pairs_with_a_shared_positive_facet: sharedPairs,
    hypothetical_sensitivity: {
      warning: 'These are possible response combinations, not actual replies, probabilities or measured recommendation accuracy.',
      pattern_count: patterns.length, positive_only_count_histogram: histogram,
      nonavoid_pattern_count: patterns.filter(p => !Object.values(p.answers).includes('avoid')).length,
      unchanged_base_candidate_patterns: patterns.filter(p => p.changed_from_base_candidates.length === 0).length,
      all_like: patterns.find(p => Object.values(p.answers).every(value => value === 'like')),
      all_avoid: patterns.find(p => Object.values(p.answers).every(value => value === 'avoid')),
    },
  };
});

// Coarse SOURCE-CELL references only: a referenced row is not fully represented.
// This deliberately does not invent atomic feature counts or new game mappings.
const featureText = await readFile(new URL('../questions/roguelike_10games_features_v09.md', import.meta.url), 'utf8');
const featureCells = [];
for (const section of featureText.matchAll(/^### \d+\. .+?App ID (\d+)\r?\n([\s\S]*?)(?=^### |^## |$(?![\s\S]))/gm)) {
  const appid = Number(section[1]);
  for (const row of section[2].matchAll(/^\| \*\*(D\d[A-B]?) [^*]+\*\* \| (.*?) \| (확인|부분 확인|미확인) \| (.*?) \|/gm)) {
    featureCells.push({ appid, dimension: row[1], description: row[2], source_status: row[3], scope: row[4] });
  }
}
assert.equal(featureCells.length, 70);
const activeReferences = new Set(), metadataReferences = new Set();
let activeRecords = 0, appliedRecords = 0;
for (const q of bank.questions) {
  if (q.enabled_in_10game_mvp && q.mode === 'independent_ratings') {
    // Use the engine's own scope filtering, not an independent recommender.
    // Inspect conditional facets at real stages where their original display
    // conditions hold. No bank data or display conditions are changed.
    const auditSession = q.id === 'Q02' ? replay(1) : q.id === 'Q09' ? actual : base;
    const diagnostic = auditSession.followupDiagnostic(q, { mode: 'source_audit_all_ten', games: auditSession.results() });
    for (const f of q.facets) {
      const applied = new Set(diagnostic.facet_evidence.find(row => row.facet_id === f.id)?.supported_candidates.map(e => e.appid) ?? []);
      for (const e of f.supported_examples) {
        activeRecords++;
        if (applied.has(e.appid)) {
          appliedRecords++;
          for (const dimension of e.source_dimensions) activeReferences.add(`${e.appid}:${dimension}`);
        }
      }
    }
  } else if (q.mode === 'feature_metadata_only') {
    for (const f of q.facets) for (const e of f.supported_examples) {
      for (const dimension of e.source_dimensions) metadataReferences.add(`${e.appid}:${dimension}`);
    }
  }
}
const unreferenced = featureCells.filter(c => !activeReferences.has(`${c.appid}:${c.dimension}`));
const statusCounts = cells => Object.fromEntries(['확인', '부분 확인', '미확인'].map(status =>
  [status, cells.filter(c => c.source_status === status).length]));
const sourceCoverage = {
  warning: 'Dimension-row references are not a count of atomic facts, complete feature coverage or recommendation confidence.',
  total_source_cells: featureCells.length, source_status_counts: statusCounts(featureCells),
  active_example_records: activeRecords, scope_usable_example_records: appliedRecords,
  actively_referenced_cells: activeReferences.size, not_actively_referenced_cells: unreferenced.length,
  not_actively_referenced_status_counts: statusCounts(unreferenced),
  metadata_only_cells: unreferenced.filter(c => metadataReferences.has(`${c.appid}:${c.dimension}`)),
  not_actively_referenced_cells_detail: unreferenced,
  by_dimension: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B'].map(dimension => ({ dimension,
    total: featureCells.filter(c => c.dimension === dimension).length,
    actively_referenced: featureCells.filter(c => c.dimension === dimension && activeReferences.has(`${c.appid}:${dimension}`)).length })),
  existing_deferred_mappings: bank.metadata.mapping_review,
};

const inputs = ['engine.mjs', 'policy.mjs', 'cli.mjs', 'scenarios.mjs', 'tests/mvp.test.mjs',
  '../questions/roguelike_question_bank_v03.json', '../questions/roguelike_10games_features_v09.md',
  '../questions/roguelike_question_bank_v03.md'];
const hashes = Object.fromEntries(await Promise.all(inputs.map(async file =>
  [file, createHash('sha256').update(await readFile(new URL(file, import.meta.url))).digest('hex')])));

const output = {
  method: 'Read-only reproduction and explicitly hypothetical sensitivity using the current Session class.',
  bank_version: bank.metadata.version, mapping_revision: bank.metadata.mapping_revision,
  actual_answers: Object.fromEntries(actualAnswers), actual_stages: stages,
  after_four: { games: base.results().map(summarizeGame), selection_diagnostics: baseDiagnostics },
  actual_after_five: { games: actual.results().map(summarizeGame), group_counts: counts(actual.results()),
    core_question_count: actual.coreCount, next_question_id: actual.nextQuestion()?.id ?? null,
    last_answer_effect: actual.snapshot().answer_effects.at(-1) },
  alternatives, source_coverage: sourceCoverage, input_sha256: hashes,
};
console.log(JSON.stringify(output, null, 2));
