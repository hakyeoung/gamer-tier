import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, copyFile, chmod, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDevEvaluation } from '../fixtures/v03-review1/recommender-mvp/evaluate-dev.mjs';
import { BANK_URL } from '../fixtures/v03-review1/recommender-mvp/engine.mjs';

// A reviewed, fixed fingerprint; never regenerated from current project files by tests.
const MANIFEST_SHA256 = 'b41ef7a2a6109d851daa71db18a875cbe5ffaf7d85f39cbe4f6549e769999edd';
const fixture = new URL('../fixtures/v03-review1/', import.meta.url);
const fixturePath = fileURLToPath(fixture);
const manifestBytes = await readFile(new URL('manifest.json', fixture));
const manifest = JSON.parse(manifestBytes);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const resultBytes = await readFile(new URL('evaluation-dev-result.json', fixture));
const frozenResult = JSON.parse(resultBytes);

test('역사 fixture의 manifest와 기존 SHA-256 31개 및 저장한 평가 지문을 고정값으로 검사한다', async () => {
  assert.equal(sha(manifestBytes), MANIFEST_SHA256);
  assert.equal(manifest.snapshot_id, 'v03-review1');
  assert.equal(Object.keys(manifest.protected_sha256).length, 31);
  assert.equal(manifest.evaluation_sha256, '01bb074e4d872b1e5c9312f93e3a14e5f77bff74cd02098c5c3a85005c2d7ab0');
  for (const [relative, expected] of Object.entries(manifest.protected_sha256)) {
    const resolved = new URL(relative, fixture);
    assert.ok(resolved.href.startsWith(fixture.href), relative);
    assert.equal(sha(await readFile(resolved)), expected, relative);
  }
  assert.equal(sha(resultBytes), manifest.evaluation_sha256);
});

test('현재 엔진 대신 fixture 런타임에서 40개 근거와 원 질문 경로·StS Q06_b를 재현한다', async () => {
  assert.equal(BANK_URL.href, new URL('questions/roguelike_question_bank_v03.json', fixture).href);
  const evaluation = await runDevEvaluation();
  assert.deepEqual(evaluation, frozenResult);
  assert.equal(sha(JSON.stringify(evaluation)), manifest.evaluation_sha256);
  assert.equal(evaluation.evidence_audit.emitted_records, manifest.emitted_evidence);
  assert.equal(evaluation.games.reduce((n, game) => n + game.recommendation.positive.length, 0), 38);
  assert.equal(evaluation.games.reduce((n, game) => n + game.recommendation.concerns.length, 0), 2);
  assert.deepEqual(evaluation.reproduction.selection_history.map(row => row.question_id), manifest.question_order);
  assert.equal(evaluation.reproduction.next_question_id, null);
  assert.ok(evaluation.games.find(game => game.appid === 646570).recommendation.positive.some(row => row.facet_id === 'Q06_b'));
});

test('fixture CLI는 fixture 작업 디렉터리에서 같은 평가 JSON을 출력한다', () => {
  const output = execFileSync(process.execPath, ['recommender-mvp/evaluate-dev.mjs'],
    { cwd: fixturePath, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  assert.deepEqual(JSON.parse(output), frozenResult);
});

test('프로젝트와 분리한 임시 디렉터리에서도 과거 실행에 필요한 파일만으로 재현된다', async () => {
  const temporaryBase = path.resolve(tmpdir());
  const isolated = await mkdtemp(path.join(temporaryBase, 'roguelike-v03-'));
  try {
    for (const relative of Object.keys(manifest.protected_sha256)) {
      const destination = path.resolve(isolated, relative);
      assert.ok(destination.startsWith(isolated + path.sep));
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(new URL(relative, fixture), destination);
      // Only the disposable copies are writable; the original fixture stays read-only.
      await chmod(destination, 0o600);
    }
    const output = execFileSync(process.execPath, ['recommender-mvp/evaluate-dev.mjs'],
      { cwd: isolated, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, windowsHide: true });
    assert.deepEqual(JSON.parse(output), frozenResult);
  } finally {
    // Verify the exact mkdtemp target before recursive cleanup, including on Windows.
    assert.equal(path.dirname(path.resolve(isolated)), temporaryBase);
    assert.ok(path.basename(isolated).startsWith('roguelike-v03-'));
    await rm(isolated, { recursive: true, force: true });
  }
});
