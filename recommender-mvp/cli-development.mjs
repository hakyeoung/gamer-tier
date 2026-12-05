import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadDevelopmentCatalog } from './development-catalog.mjs';
import { createDevelopmentSession, developmentReport, compareDevelopmentGames } from './development-session.mjs';
import { coreExperienceQuestion } from './recommendation.mjs';
import { loadGameMechanismPreferences } from './game-mechanism-preferences.mjs';
import { loadApplicabilityReviews } from './evidence-applicability.mjs';

export async function runDevelopmentCLI(argv) {
  const options = {}, seen = new Set();
  let answers = null, pair = null, core = null, mechanismFile = null, applicabilityFile = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (seen.has(arg)) throw new Error(`Duplicate option: ${arg}`);
    seen.add(arg);
    if (arg === '--json') continue;
    if (arg === '--compare') {
      pair = [Number(argv[++i]), Number(argv[++i])];
      if (!pair.every(id => Number.isSafeInteger(id) && id > 0)) throw new Error('Two positive game IDs required');
      continue;
    }
    if (arg === '--core-question') {
      core = Number(argv[++i]);
      if (!Number.isSafeInteger(core) || core <= 0) throw new Error('Positive game ID required');
      continue;
    }
    const fields = { '--catalog': 'catalogPath', '--approval-file': 'approvalPath', '--approval-sha256': 'approvalSha256' };
    if (arg === '--answers' || arg === '--mechanism-preferences' || arg === '--applicability-reviews' || fields[arg]) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`Missing value: ${arg}`);
      if (arg === '--answers') answers = value;
      else if (arg === '--mechanism-preferences') mechanismFile = value;
      else if (arg === '--applicability-reviews') applicabilityFile = value;
      else options[fields[arg]] = value;
      continue;
    }
    throw new Error(`Unsupported development batch option: ${arg}`);
  }
  if (applicabilityFile && !mechanismFile) throw new Error('Explicit --mechanism-preferences required with --applicability-reviews');
  const input = await loadDevelopmentCatalog(options);
  const envelope = answers ? JSON.parse(readFileSync(answers, 'utf8').replace(/^\uFEFF/, '')) : null;
  const session = createDevelopmentSession(input, envelope);
  const mechanismPreferences = mechanismFile ? loadGameMechanismPreferences(mechanismFile, session) : null;
  const applicabilityReviews = applicabilityFile ? loadApplicabilityReviews(applicabilityFile) : null;
  const report = developmentReport(session, input, { mechanismPreferences, applicabilityReviews });
  if (pair) {
    report.comparison = compareDevelopmentGames(report, ...pair);
    if (report.policy_recommendation) report.policy_comparison = compareDevelopmentGames({ ...report,
      recommendation: report.policy_recommendation, diagnostics: report.policy_diagnostics }, ...pair);
  }
  if (core !== null) report.core_question = coreExperienceQuestion(session, core);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runDevelopmentCLI(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
