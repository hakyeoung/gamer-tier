// Targeted rechecks keep the original failed evidence and never replace reports.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {sha256,projectRoot} from './lib.mjs';
const [workArg,label,...requested]=process.argv.slice(2);assert(workArg&&/^[a-z0-9-]+$/.test(label)&&requested.length);
const concurrencyArg=requested.find(x=>x.startsWith('--concurrency=')),concurrency=concurrencyArg?Number(concurrencyArg.split('=')[1]):1;assert(Number.isInteger(concurrency)&&concurrency>=1&&concurrency<=4);
const files=requested.filter(x=>!x.startsWith('--concurrency=')).flatMap(x=>x.startsWith('@')?JSON.parse(readFileSync(resolve(x.slice(1)),'utf8')):[x]);
assert(files.every(p=>/^recommender-mvp\/(?:operating-releases\/tests|web\/tests|tests)\/[\w.-]+\.test\.mjs$/.test(p)||['recommender-mvp/experiments/isolated-13-fine-2026-11-23/experiment.test.mjs','recommender-mvp/experiments/admit-13-preflight-2026-11-24/preflight.test.mjs'].includes(p)));
const work=resolve(workArg),reports=join(work,'reports');assert(existsSync(reports));
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('WEB_')&&!['NODE_OPTIONS','NODE_ENV','STEAM_WEB_API_KEY','STEAM_API_KEY','OPENAI_API_KEY'].includes(k)));
Object.assign(env,{STEAM_WEB_API_KEY:'',OPERATING_VALIDATION_ROOT:work,OPERATING_TEST_RELEASE:join(work,'source-release'),OPERATING_CLEAN_SOURCE:join(work,'source-workspace'),OPERATING_PRIVATE_INPUTS:join(work,'private-inputs'),OPERATING_FIXTURE_ROOT:projectRoot,OPERATING_COMPATIBILITY_RELEASE:join(projectRoot,'local/pickle-user-test-20261204-supported-budget-v3'),OPERATING_READ_LOG:join(reports,'observed-inputs.jsonl'),NODE_OPTIONS:'--import='+new URL('./safety-guard.mjs',import.meta.url).href});
for(const key of ['V2_VERIFICATION_DIR','REFERENCE_VERIFICATION_DIR','PILOT_VERIFICATION_DIR']){env[key]=join(reports,label+'-'+key);mkdirSync(env[key]);}
const stdoutPath=join(reports,label+'.stdout'),stderrPath=join(reports,label+'.stderr');writeFileSync(stdoutPath,'',{flag:'wx'});writeFileSync(stderrPath,'',{flag:'wx'});
const child=spawn(process.execPath,['--test','--test-timeout=180000','--test-concurrency='+concurrency,'--test-reporter=tap',...files],{cwd:projectRoot,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='';child.stdout.on('data',b=>{stdout+=b;appendFileSync(stdoutPath,b);});child.stderr.on('data',b=>appendFileSync(stderrPath,b));
const exit=await new Promise((res,rej)=>{child.once('error',rej);child.once('exit',res);});
const counts=Object.fromEntries([...stdout.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)].map(x=>[x[1],Number(x[2])]));
const result={exit_code:exit,counts,files:files.map(path=>({path,sha256:sha256(readFileSync(join(projectRoot,path)))})),guard:true,force_exit:false,holdout_overlap:'not_checked'};
writeFileSync(join(reports,label+'.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result,null,2));process.exitCode=exit??1;
