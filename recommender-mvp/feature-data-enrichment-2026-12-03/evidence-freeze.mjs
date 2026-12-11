import {existsSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import {here,prefix,read,save,pin,sourceCheck,hash,bytes} from './common.mjs';
sourceCheck();assert(!existsSync(new URL('evidence-freeze.json',here)),'Evidence already sealed.');
const files=['review-spec.mjs','build-release.mjs','evidence-ledger.json','changes.json','release.json','release-index.json','comparison-reviews.json',...readdirSync(new URL('inputs/',here)).map(n=>'inputs/'+n)];
save('evidence-freeze.json',{date:'2026-12-03',stage:'after objective review, before raw judgments, S0 routes or new ranks',holdout_overlap:'not_checked',files:Object.fromEntries(files.map(p=>[p,pin(prefix+p).sha256])),original_responses_sha256:hash(bytes('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json')),response_additions:[],note:'No new slots are needed: E_REALTIME already has a value in every existing table. VR and noncombat new contracts are not implemented.'});
console.log(JSON.stringify({frozen_files:files.length,new_response_slots:0}));
