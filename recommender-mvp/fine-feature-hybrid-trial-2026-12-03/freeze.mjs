import {existsSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {here,read,save,hash,sourceCheck} from './common.mjs';
sourceCheck();assert(!existsSync(new URL('freeze.json',here)),'Already frozen');assert(!existsSync(new URL('results.jsonl',here)),'Cannot freeze after results');
const names=['POLICIES.md','protocol.json','common.mjs','selector.mjs','runner.mjs','verify.test.mjs','public-context.json'];
save('freeze.json',{date:'2026-12-03',stage:'before F0-F3 route execution',holdout_overlap:'not_checked',files:Object.fromEntries(names.map(p=>[p,hash(readFileSync(new URL(p,here)))])),source_files_sha256:hash(readFileSync(new URL('baseline-integrity.json',here))),response_additions:[],future_preferences:'broker/evaluator only; never selector input'});
console.log('Policies, wrapper, metrics definitions and original sources frozen before execution.');
