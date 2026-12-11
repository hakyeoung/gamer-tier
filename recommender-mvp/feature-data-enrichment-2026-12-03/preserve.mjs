import {readFileSync,readdirSync,statSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {root,here,json,save,hash,sourceCheck} from './common.mjs';
assert(!existsSync(new URL('baseline-integrity.json',here)),'Preservation baseline already exists; do not replace.');
const previous=json('recommender-mvp/feature-discovery-trial-2026-12-03/freeze.json'),paths=new Set(Object.keys(previous.source_files));
for(const folder of ['feature-discovery-trial-2026-12-03','feature-discovery-design-2026-12-03','experience-link-study-2026-12-03']){
 const dir=new URL('recommender-mvp/'+folder+'/',root);for(const name of readdirSync(dir))if(statSync(new URL(name,dir)).isFile())paths.add('recommender-mvp/'+folder+'/'+name);
}
for(const p of ['package.json','recommender-mvp/v010-record-validation.mjs','questions/roguelike_features_v010.schema.json','recommender-mvp/catalog-releases/index.json'])paths.add(p);
save('baseline-integrity.json',{date:'2026-12-03',holdout_overlap:'not_checked',scope:'Exact known approved development/code/prior artifact paths only. No holdout enumeration.',files:Object.fromEntries([...paths].sort().map(p=>[p,hash(readFileSync(new URL(p,root)))]))});sourceCheck();console.log(JSON.stringify({preserved_files:paths.size,holdout_overlap:'not_checked'}));
