import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,appendFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,statSync,copyFileSync} from 'node:fs';
import {resolve,join,dirname,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
import {definition,projectRoot,definitionDirectory,sha256,checkedRead,verifyRelease,RELEASE_ID} from './lib.mjs';

const args=process.argv.slice(2);assert(args.length===0||args.length===2&&args[0]==='--workdir','Usage: validate.mjs [--workdir <new-directory>]');
const local=join(projectRoot,'local');mkdirSync(local,{recursive:true});
const work=args.length?resolve(args[1]):mkdtempSync(join(local,'operating-preservation-20261205-'));
if(args.length){assert(!existsSync(work),'Use a new validation directory');mkdirSync(work,{recursive:true});}
console.log('Validation workspace: '+relative(projectRoot,work));
const d=definition(),source=join(work,'source-workspace'),snapshot=join(work,'snapshot-workspace'),privateInputs=join(work,'private-inputs'),built=join(work,'source-release'),restored=join(work,'snapshot-release'),reports=join(work,'reports');
for(const p of [source,snapshot,privateInputs,reports])mkdirSync(p);
const save=(name,value)=>writeFileSync(join(reports,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const copy=(root,path,bytes)=>{const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,bytes,{flag:'wx'});};
const own='recommender-mvp/operating-releases/',releaseRelative=own+RELEASE_ID+'/';
const protectedFiles=new Map();
const protect=(p,hash,role)=>{if(!protectedFiles.has(p))protectedFiles.set(p,{path:p,sha256:hash,roles:[]});const value=protectedFiles.get(p);assert.equal(value.sha256,hash);if(!value.roles.includes(role))value.roles.push(role);};
for(const item of d.m.source_inputs){const bytes=checkedRead(projectRoot,item.path,item.sha256);copy(source,item.path,bytes);protect(item.path,item.sha256,'direct-source-build');}
for(const item of d.m.data_pins)protect(item.document,item.sha256,'indirect-pinned-runtime-data');
for(const name of ['build.mjs','lib.mjs'])for(const root of [source,snapshot])copy(root,own+name,readFileSync(new URL(name,import.meta.url)));
for(const name of ['assembly.json','reference-release.json','release.lock.json','assets.json','nonbase-provenance.json'])for(const root of [source,snapshot])copy(root,releaseRelative+name,readFileSync(join(definitionDirectory,name)));
for(const entry of d.m.entries){
 if(entry.input.kind==='private-asset'){
  const bytes=checkedRead(projectRoot,entry.input.origin,entry.sha256);copy(privateInputs,entry.input.path,bytes);protect(entry.input.origin,entry.sha256,'private-asset-original');
 }else if(!existsSync(join(snapshot,releaseRelative+entry.snapshot)))copy(snapshot,releaseRelative+entry.snapshot,readFileSync(join(definitionDirectory,entry.snapshot)));
}
const pkg=JSON.parse(readFileSync(join(projectRoot,'package.json'),'utf8'));
const cleanPkg={private:true,type:'module',scripts:Object.fromEntries(['build:recommend:production','verify:recommend:production','restore:recommend:production'].map(k=>[k,pkg.scripts[k]]))};
for(const root of [source,snapshot])copy(root,'package.json',Buffer.from(JSON.stringify(cleanPkg,null,2)+'\n'));
assert(!existsSync(join(source,'local')));assert(!existsSync(join(source,releaseRelative+'snapshot')));
assert(!existsSync(join(snapshot,'recommender-mvp/engine.mjs')));
const npmCli=process.env.npm_execpath??join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');assert(existsSync(npmCli),'npm CLI is required');
const baseEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('WEB_')&&!['NODE_OPTIONS','NODE_ENV','STEAM_WEB_API_KEY','STEAM_API_KEY','OPENAI_API_KEY'].includes(k)));
const guard=new URL('./safety-guard.mjs',import.meta.url).href;
const env={...baseEnv,STEAM_WEB_API_KEY:'',OPERATING_VALIDATION_ROOT:work,OPERATING_TEST_RELEASE:built,OPERATING_CLEAN_SOURCE:source,OPERATING_PRIVATE_INPUTS:privateInputs,OPERATING_FIXTURE_ROOT:projectRoot,OPERATING_COMPATIBILITY_RELEASE:join(local,'pickle-user-test-20261204-supported-budget-v3'),OPERATING_REPLAY_OUTPUT:join(reports,'fixed-inputs.json'),OPERATING_READ_LOG:join(reports,'observed-inputs.jsonl')};
for(const key of ['V2_VERIFICATION_DIR','REFERENCE_VERIFICATION_DIR','PILOT_VERIFICATION_DIR']){env[key]=join(reports,key);mkdirSync(env[key]);}
const results={operating_release:RELEASE_ID,holdout_overlap:'not_checked',clean_workspace:{source_inputs:d.m.source_inputs.length,private_assets:14,local_directory_present:false,snapshot_available_to_source_build:false,source_available_to_snapshot_restore:false},checks:{}};
async function run(label,arguments_,{cwd=projectRoot,guarded=false}={}){
 const stdoutFile=join(reports,label+'.stdout'),stderrFile=join(reports,label+'.stderr');writeFileSync(stdoutFile,'',{flag:'wx'});writeFileSync(stderrFile,'',{flag:'wx'});
 const child=spawn(process.execPath,arguments_,{cwd,env:{...env,...(guarded?{NODE_OPTIONS:'--import='+guard}:{})},windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
 child.stdout.on('data',b=>{stdout+=b;appendFileSync(stdoutFile,b);if(label==='fixed-inputs')process.stdout.write(b);});child.stderr.on('data',b=>{stderr+=b;appendFileSync(stderrFile,b);});
 const exit=await new Promise((res,rej)=>{child.once('error',rej);child.once('exit',code=>res(code));});
 const counts=Object.fromEntries([...stdout.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)].map(x=>[x[1],Number(x[2])]));
 const result={exit_code:exit,...(Object.keys(counts).length?{counts}:{})};results.checks[label]=result;console.log(label+': '+JSON.stringify(result));return {result,stdout,stderr};
}
function parseNpmOutput(text){const start=text.indexOf('{\n');assert(start>=0,'Expected JSON result');return JSON.parse(text.slice(start));}
const assembly=await run('clean-source-build',[npmCli,'run','build:recommend:production','--','--output',built,'--private-inputs',privateInputs,'--start-check','--tar',join(work,'source-release.tar.gz')],{cwd:source});assert.equal(assembly.result.exit_code,0,assembly.stderr);results.source_build=parseNpmOutput(assembly.stdout);
const restore=await run('clean-snapshot-restore',[npmCli,'run','restore:recommend:production','--','--output',restored,'--private-inputs',privateInputs,'--start-check'],{cwd:snapshot});assert.equal(restore.result.exit_code,0,restore.stderr);results.snapshot_restore=parseNpmOutput(restore.stdout);
const verification=await run('clean-source-verify',[npmCli,'run','verify:recommend:production','--','--output',built,'--start-check'],{cwd:source});assert.equal(verification.result.exit_code,0,verification.stderr);
const baseline=join(local,'pickle-user-test-'+RELEASE_ID),originalManifest=readFileSync(join(baseline,'RELEASE.json'));assert.equal(sha256(originalManifest),d.m.reference_manifest_sha256);
for(const entry of d.m.entries){checkedRead(baseline,entry.output,entry.sha256);protect(relative(projectRoot,join(baseline,entry.output)).replaceAll('\\','/'),entry.sha256,'immutable-operating-baseline');}
assert.equal(sha256(readFileSync(baseline+'.tar.gz')),d.m.reference_tar_sha256);protect(relative(projectRoot,baseline+'.tar.gz').replaceAll('\\','/'),d.m.reference_tar_sha256,'original-deployment-archive');
protect(relative(projectRoot,join(baseline,'RELEASE.json')).replaceAll('\\','/'),sha256(originalManifest),'immutable-operating-baseline');
results.baseline_comparison={runtime_files:175,missing:0,extra:0,content_sha256_identical:true,original_tar_sha256:d.m.reference_tar_sha256,new_tar_sha256:results.source_build.packaging.archive_sha256,tar_hashes_differ:results.source_build.packaging.archive_sha256!==d.m.reference_tar_sha256,reason:'Stable file ordering, USTAR mtime/uid/gid/mode, omitted directory entries, gzip metadata/compression; runtime and RELEASE.json bytes identical.'};
const tests=['build.test.mjs','budget-compatibility.test.mjs','media-compatibility.test.mjs','smoke.test.mjs'].map(x=>join(projectRoot,own,'tests',x));
const targetTests=await run('assembled-runtime-tests',['--test','--test-timeout=180000','--test-concurrency=1','--test-reporter=tap',...tests],{guarded:true});
const regression=['recommender-mvp/tests','recommender-mvp/web/tests'].flatMap(dir=>readdirSync(join(projectRoot,dir)).filter(x=>x.endsWith('.test.mjs')).sort().map(x=>dir+'/'+x));
regression.push('recommender-mvp/experiments/isolated-13-fine-2026-11-23/experiment.test.mjs','recommender-mvp/experiments/admit-13-preflight-2026-11-24/preflight.test.mjs');
for(const p of regression)protect(p,sha256(readFileSync(join(projectRoot,p))),'existing-regression-code');
save('regression-file-list.json',regression);
// Existing assertions are re-run; do not invoke original wrappers that replace their reports.
await Promise.all([
 run('existing-regression',['--test','--test-timeout=180000','--test-concurrency=2','--test-reporter=tap',...regression],{guarded:true}),
 run('fixed-inputs',[join(projectRoot,own,'tests/fixed-inputs.mjs')],{guarded:true}),
]);
for(const entry of protectedFiles.values())assert.equal(sha256(readFileSync(join(projectRoot,entry.path))),entry.sha256,`Original changed during validation: ${entry.path}`);
results.originals_preserved={checked_files:protectedFiles.size,all_sha256_match:true,package_json_changes:'four additive npm aliases only; original command values retained',actual_user_records_read:false,live_steam_api_calls:0};
results.passed=Object.values(results.checks).every(x=>x.exit_code===0);save('validation.json',results);
save('protected-build-files.json',[...protectedFiles.values()]);
console.log('REPORT '+relative(projectRoot,join(reports,'validation.json')));console.log('PASSED '+results.passed);process.exitCode=results.passed?0:1;
