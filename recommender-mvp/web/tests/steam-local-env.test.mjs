import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { steamSetting } from '../steam-local-env.mjs';

test('explicit local loader matches Python BOM and quoted values without loading unrelated secrets', t => {
  const root = mkdtempSync(join(tmpdir(), 'steam-local-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, '.env');
  writeFileSync(file, '\uFEFFSTEAM_API_KEY = "synthetic-key"\nSTEAM_ID=\'synthetic-account\'\nUNRELATED_SYNTHETIC_SECRET=do-not-load\n');
  const env = {};
  assert.equal(steamSetting('STEAM_API_KEY', { env, file }), 'synthetic-key');
  assert.equal(steamSetting('STEAM_ID', { env, file }), 'synthetic-account');
  assert.deepEqual(env, {});
  assert.throws(() => steamSetting('UNRELATED_SYNTHETIC_SECRET', { env, file }));
});
test('explicit environment takes precedence without reading a file', () => {
  assert.equal(steamSetting('STEAM_API_KEY', { env: { STEAM_API_KEY: '  synthetic-env  ' }, file: 'missing' }), 'synthetic-env');
});
test('missing local settings remain unavailable instead of supplying credentials', () => {
  assert.equal(steamSetting('STEAM_API_KEY', { env: {}, file: join(tmpdir(), 'nonexistent-steam-local-env-file') }), '');
});
