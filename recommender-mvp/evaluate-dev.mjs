import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadBank, Session } from './engine.mjs';
import { SCENARIOS } from './scenarios.mjs';
import { summarizeCandidates } from './comparison.mjs';
import { evaluateSnapshot } from './evaluation.mjs';

export function replayActual(bank) {
  const session = new Session(bank, { budget: 5 });
  for (const [id, answer] of SCENARIOS.actual) {
    if (session.nextQuestion()?.id !== id) throw new Error(`actual 질문 경로 변경: ${id}; 보고서 재검토 필요`);
    session.answer(id, answer);
  }
  if (session.nextQuestion() !== null) throw new Error('actual 재현이 종료되지 않음');
  return { snapshot: session.snapshot(), summaries: summarizeCandidates(session) };
}

export async function runDevEvaluation() {
  const bank = await loadBank();
  const { snapshot, summaries } = replayActual(bank);
  // Game-level feedback is first read AFTER the complete recommendation and
  // explanation snapshots have been captured. It never enters Session.
  const feedback = JSON.parse(await readFile(new URL('./evaluation-dev-labels.json', import.meta.url), 'utf8'));
  const evaluation = evaluateSnapshot(bank, snapshot, summaries, feedback);
  const files = ['engine.mjs', 'policy.mjs', 'scenarios.mjs', 'comparison.mjs',
    'experience-notes.json', 'comparison-axes.json', 'evaluation.mjs', 'evaluate-dev.mjs',
    'evaluation-dev-labels.json', '../questions/roguelike_question_bank_v03.json',
    '../questions/roguelike_10games_features_v09.md'];
  const hashes = Object.fromEntries(await Promise.all(files.map(async file => [file,
    createHash('sha256').update(await readFile(new URL(file, import.meta.url))).digest('hex')])));
  return { ...evaluation, reproduction: snapshot, input_sha256: hashes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) {
    console.error('사용법: node recommender-mvp/evaluate-dev.mjs (개발용 actual 고정; JSON stdout)');
    process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(await runDevEvaluation(), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
