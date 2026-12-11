import {existsSync,readdirSync,readFileSync,copyFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {here,root,read,json,save,hash,sourceCheck} from './common.mjs';
assert(!existsSync(new URL('baseline-integrity.json',here)),'Do not replace preservation baseline');
const prior='recommender-mvp/feature-data-enrichment-2026-12-03/',files={...json(prior+'baseline-integrity.json').files};
function collect(url,prefix){for(const e of readdirSync(url,{withFileTypes:true})){const path=prefix+e.name;if(e.isDirectory())collect(new URL(e.name+'/',url),path+'/');else files[path]=hash(readFileSync(new URL(e.name,url)));}}
collect(new URL(prior,root),prior);
for(const folder of ['fine-discovery-audit-2026-12-03'])for(const e of readdirSync(new URL('recommender-mvp/'+folder+'/',root),{withFileTypes:true}))if(e.isFile())files['recommender-mvp/'+folder+'/'+e.name]=hash(readFileSync(new URL('recommender-mvp/'+folder+'/'+e.name,root)));
save('baseline-integrity.json',{date:'2026-12-03',holdout_overlap:'not_checked',scope:'Only exact known approved source/prior development artifact paths; no holdout enumeration',files});
for(const name of ['fs-guard.mjs','regression.mjs'])copyFileSync(new URL(prior+name,root),new URL(name,here));
const publicContext=json('recommender-mvp/feature-discovery-trial-2026-12-03/public-context.json');
save('public-context.json',{...publicContext,input:json(prior+'comparison-input.json')});
save('protocol.json',{date:'2026-12-03',holdout_overlap:'not_checked',release:'development-thirty-enriched-v1',arms:['F0','F1','F2','F3'],profiles:64,new_routes:256,new_feature_arms:192,max_questions:12,response_additions:[],policy:'POLICIES.md',metrics:'POLICIES.md',fixed_before_execution:true});
sourceCheck();console.log(JSON.stringify({protected_files:Object.keys(files).length}));
