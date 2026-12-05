// Explicit executable archives preserve historical hash checks across authorized code changes.
// Original data/response/expected-result documents are never redirected or rewritten.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const root = new URL('../', import.meta.url);
const manifests = ['recommender-mvp/reviewed-features/history/manifest.json',
  'recommender-mvp/experiments/vagante-discovery-2026-11-15/history/manifest.json',
  'recommender-mvp/experiments/adaptive-v2-reuse-2026-11-15/history/manifest.json',
  'recommender-mvp/experiments/dd-campaign-application-2026-11-15/history/manifest.json',
  'recommender-mvp/experiments/new-candidate-flow-2026-11-15/history/manifest.json',
  'recommender-mvp/experiments/candidate-d1-mapping-review-2026-11-15/history/manifest.json',
  'recommender-mvp/experiments/q08-concern-explanation-2026-11-16/history/manifest.json',
  'recommender-mvp/experiments/independent-discovery-2026-11-16/history/manifest.json',
  'recommender-mvp/game-catalog/history/manifest.json',
  'recommender-mvp/multiple-recommendations/history/manifest.json',
  'recommender-mvp/feature-preference-shadow/history/manifest.json',
  'recommender-mvp/reviewed-features/pilot-v2/history/manifest.json',
  'recommender-mvp/catalog-releases/history/manifest.json'];
export function preservedInputBytes(document, expectedSha256) {
  const bytes = readFileSync(new URL(document, root));
  const hash = b => createHash('sha256').update(b).digest('hex');
  const actualSha256 = hash(bytes);
  if (actualSha256 === expectedSha256) return bytes;
  for (const path of manifests) {
    const entry = JSON.parse(readFileSync(new URL(path, root), 'utf8')).files[document];
    if (entry?.sha256 !== expectedSha256) continue;
    const archivedBytes = readFileSync(new URL(entry.document, root));
    const archivedSha256 = hash(archivedBytes);
    if (archivedSha256 !== expectedSha256) {
      throw new Error(`Preserved input SHA-256 mismatch for ${entry.document}: expected ${expectedSha256}, got ${archivedSha256}`);
    }
    return archivedBytes;
  }
  throw new Error(`No preserved input for ${document} with SHA-256 ${expectedSha256}; current SHA-256 is ${actualSha256}`);
}
