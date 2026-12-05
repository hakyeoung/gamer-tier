import {readdirSync,mkdirSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {root,here,save,sourceCheck} from './common.mjs';
sourceCheck();const files=['recommender-mvp/tests','recommender-mvp/web/tests'].flatMap(dir=>readdirSync(new URL(dir+'/',root)).filter(f=>f.endsWith('.test.mjs')).sort().map(f=>dir+'/'+f));
files.push('recommender-mvp/experiments/isolated-13-fine-2026-11-23/experiment.test.mjs','recommender-mvp/experiments/admit-13-preflight-2026-11-24/preflight.test.mjs');
const env={...process.env,STEAM_WEB_API_KEY:'',NODE_OPTIONS:(process.env.NODE_OPTIONS??'')+' --import='+new URL('fs-guard.mjs',here).href};
for(const [k,dir]of Object.entries({V2_VERIFICATION_DIR:'regression/v2',REFERENCE_VERIFICATION_DIR:'regression/reference',PILOT_VERIFICATION_DIR:'regression/pilot'})){mkdirSync(new URL(dir+'/',here),{recursive:true});env[k]=fileURLToPath(new URL(dir,here));}
const child=spawn(process.execPath,['--test','--test-reporter=tap',...files],{cwd:fileURLToPath(root),env,windowsHide:true});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});writeFileSync(new URL('regression.tap',here),output);
const counts=output.split(/\r?\n/).filter(l=>/^# (?:tests|pass|fail|cancelled|skipped|todo|duration_ms)\b/.test(l));
sourceCheck();save('regression.json',{command:['node','--test','--test-reporter=tap',...files],files:files.length,exit_code:code,counts,holdout_overlap:'not_checked',source_preserved:true,output_redirected:true,dataset_guard:true});console.log(counts.join('\n'));process.exitCode=code??1;
