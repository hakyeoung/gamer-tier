import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildRelease,verifyRelease,definition,packRelease,sha256,checkedRead} from '../lib.mjs';
const target=process.env.OPERATING_TEST_RELEASE,source=process.env.OPERATING_CLEAN_SOURCE,privateInputs=process.env.OPERATING_PRIVATE_INPUTS;
assert(target&&source&&privateInputs,'Run npm run test:recommend:production');
const fresh=()=>mkdtempSync(join(tmpdir(),'operating-build-test-'));
test('clean source output has exactly 175 runtime files, 89 pins and preserved media contracts',()=>{
  const result=verifyRelease(target);assert.equal(result.runtime_files,175);assert.equal(result.pinned_json,89);assert.equal(result.links,37);assert.deepEqual(result.budgets,[12,16,20]);
});
test('source mode succeeds without a local directory or immutable snapshot in its workspace',()=>{
  assert(!existsSync(join(source,'local')));assert(!existsSync(join(source,'recommender-mvp/operating-releases/20261204-reviewed-video-hls-v2/snapshot')));
});
test('missing private assets fail before an output directory is created',()=>{
  const base=fresh(),output=join(base,'out');assert.throws(()=>buildRelease({output,sourceRoot:source,privateInputs:join(base,'missing')}));assert(!existsSync(output));
});
test('source integrity mismatch fails before output; original sources remain read-only',()=>{
  const base=fresh(),copy=join(base,'source');cpSync(source,copy,{recursive:true});const entry=definition().m.source_inputs.find(x=>x.path.endsWith('/adaptive-supported-b.mjs'));
  writeFileSync(join(copy,entry.path),'// corrupted temporary test input');const output=join(base,'out');assert.throws(()=>buildRelease({output,sourceRoot:copy,privateInputs}),/SHA256 mismatch/);assert(!existsSync(output));
});
test('existing outputs and unlisted runtime files are rejected',()=>{
  assert.throws(()=>buildRelease({output:target,sourceRoot:source,privateInputs}),/already exists/);
  const base=fresh(),out=join(base,'out');cpSync(target,out,{recursive:true});writeFileSync(join(out,'UNLISTED'),'temporary test');assert.throws(()=>verifyRelease(out),/additional runtime files/);
});
test('changed runtime bytes and traversal input paths are rejected',()=>{
  const base=fresh(),out=join(base,'out');cpSync(target,out,{recursive:true});writeFileSync(join(out,'recommender-mvp/adaptive-supported-b.mjs'),'// temporary changed result');assert.throws(()=>verifyRelease(out),/SHA256 mismatch/);
  assert.throws(()=>checkedRead(source,'../.env'),/Unapproved input path/);assert.throws(()=>checkedRead(source,'roguelike-dataset/data-store/blocked.json'),/Unapproved input path/);
});
test('stable packaging preserves runtime content and is byte deterministic on the same toolchain',()=>{
  const base=fresh(),a=packRelease(target,join(base,'a.tar.gz')),b=packRelease(target,join(base,'b.tar.gz'));assert.equal(a.archive_sha256,b.archive_sha256);assert.equal(sha256(readFileSync(join(base,'a.tar.gz'))),a.archive_sha256);
});
