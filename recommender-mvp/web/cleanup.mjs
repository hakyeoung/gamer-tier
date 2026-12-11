import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { webConfig } from './config.mjs';
import { Analytics } from './analytics.mjs';

// Restrict removal to expired web-owned UUID directories. CLI sessions are untouched.
export function cleanup({ root = webConfig().root, apply = false, now = Date.now() } = {}) {
  if (!existsSync(root)) return [];
  const base = realpathSync(root), removed = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[\da-f-]{36}$/.test(entry.name)) continue;
    const target = resolve(base, entry.name);
    // Check the final absolute and physical target before recursive removal.
    if (!target.startsWith(base + sep) || realpathSync(target) !== target) continue;
    let state;
    try { state = JSON.parse(readFileSync(join(target, 'web-state.json'), 'utf8')); } catch { continue; }
    if (state.schema_version !== 'pilot-web/1' || state.id !== entry.name ||
      !Number.isFinite(Date.parse(state.created_at)) || now - Date.parse(state.created_at) < 30 * 86400000) continue;
    if (apply) rmSync(target, { recursive: true });
    removed.push(entry.name);
  }
  return removed;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.slice(2).some(a => a !== '--apply')) throw new Error('사용법: npm.cmd run recommend:web:cleanup -- [--apply]');
  const apply = process.argv.includes('--apply');
  const config = webConfig();
  const analytics = existsSync(config.analyticsRoot) ? new Analytics({ root: config.analyticsRoot, environment: config.environment }) : null;
  console.log(JSON.stringify({ mode: apply ? 'deleted' : 'dry_run', environment: config.environment,
    sessions: cleanup({ apply }), analytics_files: analytics?.cleanup({ apply }) ?? [] }, null, 2));
}
