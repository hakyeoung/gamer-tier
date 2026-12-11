import { realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadDiscoverInputs } from './discover-inputs.mjs';
import { loadIsolatedCandidateSet } from './isolated-candidate-inputs.mjs';
import { loadDDCampaignApplication } from './dd-campaign-application.mjs';
import { buildFeatureDiagnostics, compareFeatureDiagnostics, formatFeatureDiagnostics } from './feature-diagnostics.mjs';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const required = (ok, message) => { if (!ok) throw new Error(message); };
// Guard paths before reading. No scans, arbitrary catalog/holdout paths, or symlink escape.
function localInput(file) {
  const candidate = resolve(file), rel = relative(root, candidate).replaceAll('\\', '/');
  const allowed = value => !isAbsolute(value) && /^recommender-mvp\/(experiments|profiles|game-catalog\/prepared|game-catalog\/verification)\/.+\.json$/.test(value) &&
    !value.split('/').some(part => /^(holdout|validation)([._-]|$)/i.test(part));
  required(allowed(rel), 'Only explicit local development experiment/profile/prepared JSON inputs are allowed');
  const actual = realpathSync(candidate), actualRel = relative(root, actual).replaceAll('\\', '/');
  required(allowed(actualRel), 'Development input escapes the permitted local paths');
  return actual;
}

export async function loadFeatureDiagnosticInputs({ candidates = null, answersPath = null } = {}) {
  const answers = answersPath === null ? null : localInput(answersPath);
  return candidates === null ? loadDiscoverInputs(answers ? { answersPath: answers } : {})
    : loadIsolatedCandidateSet({ manifestPath: localInput(candidates), answersPath: answers });
}

export const HELP = `D3·D4·D5 read-only diagnostics (shadow executes the existing baseline without policy changes)
node recommender-mvp/cli-feature-diagnostics.mjs --games <ID,ID> [--compare|--shadow] [--json]
  [--candidates <isolated/prepared candidate-set.json>] [--answers <bound responses.json>] [--dd-context]
--games is mandatory. Only IDs in this input's visible set are allowed; no base/isolated mixing.
--compare requires exactly two IDs; descriptions keep each edition/mode/phase, no rank or inferred absence.
--dd-context explicitly reuses pinned existing DD direct-play preferences and scope reviews (base input only).
--shadow compares unchanged CandidateFlow baseline cards/official judgments with detailed direct-preference evidence.
Shadow never asks questions or changes recommendations; --compare and --shadow are separate modes.
Default output is text; --json includes complete record, evidence, scope, preference and mapping diagnostics.
Writes no files, answers or catalog state. Existing recommend:discover/recommendations are unchanged.`;

export async function runFeatureDiagnosticCLI(argv, { write = text => process.stdout.write(text + '\n') } = {}) {
  if (argv.length === 1 && argv[0] === '--help') { write(HELP); return null; }
  const options = {}, flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    required(!flags.has(arg), `Duplicate option: ${arg}`); flags.add(arg);
    if (['--json', '--compare', '--dd-context', '--shadow'].includes(arg)) { options[arg] = true; continue; }
    required(['--games', '--candidates', '--answers'].includes(arg), `Unsupported option: ${arg}`);
    const value = argv[++i]; required(value && !value.startsWith('--'), `Missing value: ${arg}`); options[arg] = value;
  }
  required(/^\d+(,\d+)*$/.test(options['--games'] ?? ''), 'Explicit --games ID,ID is required');
  const appids = options['--games'].split(',').map(Number);
  required(!options['--compare'] || appids.length === 2, '--compare requires exactly two game IDs');
  required(!options['--compare'] || !options['--shadow'], '--compare and --shadow are separate modes');
  required(!options['--dd-context'] || !options['--candidates'], 'DD context is only supported for the existing base input');
  const inputs = await loadFeatureDiagnosticInputs({ candidates: options['--candidates'] ?? null, answersPath: options['--answers'] ?? null });
  let mechanisms = null;
  if (options['--dd-context']) {
    required(appids.includes(262060), '--dd-context requires DD in the explicit diagnosed set');
    const pinned = loadDDCampaignApplication();
    mechanisms = { preferences: pinned.preferences, reviews: pinned.reviews,
      sourceProfile: pinned.profile.response_profile, documents: pinned.config.documents };
  }
  if (options['--shadow']) {
    const { buildFeaturePreferenceShadow, formatFeaturePreferenceShadow } = await import('./feature-preference-shadow.mjs');
    const result = buildFeaturePreferenceShadow(inputs, { appids, mechanisms });
    write(options['--json'] ? JSON.stringify(result, null, 2) : formatFeaturePreferenceShadow(result));
    return result;
  }
  const diagnostics = buildFeatureDiagnostics(inputs, { appids, mechanisms });
  const comparison = options['--compare'] ? compareFeatureDiagnostics(diagnostics, ...appids) : null;
  const result = { diagnostics, comparison };
  write(options['--json'] ? JSON.stringify(result, null, 2) : formatFeatureDiagnostics(diagnostics, comparison));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runFeatureDiagnosticCLI(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 2; });
