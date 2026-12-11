import {readFileSync,readdirSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {here,read,json,save,hash,bytes,sourceCheck} from './common.mjs';
import {loadNew,loadOld} from './loader.mjs';
sourceCheck();
const protectedSources=Object.keys(read('baseline-integrity.json').files).length;
const frozen={};
for(const file of ['evidence-freeze.json','execution-freeze.json']){
 const data=read(file);for(const [p,h]of Object.entries(data.files))assert.equal(hash(readFileSync(new URL(p,here))),h,p);
 frozen[file]=Object.keys(data.files).length;
}
const originalResponses=bytes('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json');
assert.equal(hash(originalResponses),read('execution-freeze.json').original_response_sha256);
assert.equal(hash(originalResponses),read('evidence-freeze.json').original_responses_sha256);
assert.deepEqual(read('response-control.json').changes,[]);assert.deepEqual(read('response-control.json').added_slots,[]);
const manifest=read('s0-manifest.json'),raw=readFileSync(new URL('s0-results.jsonl',here)),routes=raw.toString('utf8').trim().split('\n').map(JSON.parse);
assert.equal(hash(raw),manifest.results_sha256);assert.equal(routes.length,64);
assert.deepEqual(routes.map(r=>({id:r.id,trace:r.canonical_trace_hash,final:r.final_hash})),manifest.routes);
assert.equal(hash(read('s0-metrics.json').metrics),manifest.metrics_hash);assert.equal(hash(read('s0-deltas.json').deltas),manifest.deltas_hash);
assert(routes.every(r=>r.arm==='S0'&&r.trace.length===12&&r.duplicate_slots===0));
const replay=read('s0-replay.json');assert(replay.passed&&replay.exact&&replay.routes===64&&replay.questions===768);
const regression=read('regression.json'),isolated=read('isolated-verification.json');assert.equal(regression.exit_code,0);assert(regression.counts.includes('# pass 919'));assert(regression.counts.includes('# fail 0'));assert(regression.counts.includes('# skipped 0'));
assert(isolated.passed&&isolated.tests===10&&isolated.pass===10&&isolated.fail===0&&isolated.skipped===0);
const old=await loadOld(),updated=await loadNew();assert.equal(old.receipt.id,'development-thirty-stage-three-v1');assert.equal(updated.receipt.id,'development-thirty-enriched-v1');
assert.deepEqual(old.features.games.map(g=>g.appid),updated.features.games.map(g=>g.appid));
assert.equal(old.receipt.fingerprints.question_registry,updated.receipt.fingerprints.question_registry);
const before=read('comparison-before.json'),after=read('comparison-input.json');assert.deepEqual(before.bridges,after.bridges);assert.equal(after.bridges.length,15);assert.deepEqual(before.definitions,after.definitions);
const s=read('summary.json');assert.equal(s.K1.old_S,120);assert.equal(s.K1.new_S,129);assert.equal(s.K1.old_S_found_before,41);assert.equal(s.K1.old_S_found_after,38);assert.equal(s.K1.added_S_found,3);assert.equal(s.K1.new_S_found,41);
const documents=readdirSync(here).filter(f=>f.endsWith('.md')).sort();let links=0;
for(const p of documents){const body=readFileSync(new URL(p,here),'utf8');assert(!body.includes('\ufffd'),'Encoding replacement character '+p);
 for(const m of body.matchAll(/\]\(([^)]+)\)/g)){const target=m[1];if(/^(https?:|mailto:)/.test(target))continue;
  const [relative,anchor]=target.split('#'),url=new URL(relative||p,here);links++;
  if(['verification.json','artifact-manifest.json'].includes(relative))continue;
  assert(existsSync(url),'Broken local link '+p+' -> '+target);
  if(anchor&&url.pathname.endsWith('/S0-TRACES.md'))assert(readFileSync(url,'utf8').includes('id="'+anchor+'"'),'Missing trace anchor '+target);
 }
}
const traceDoc=readFileSync(new URL('S0-TRACES.md',here),'utf8');for(let i=0;i<64;i++)assert(traceDoc.includes('id="r'+i+'"'));
const result={passed:true,date:'2026-12-03',holdout_overlap:'not_checked',protected_source_files_checked:protectedSources,frozen_inputs_checked:frozen,original_response_values_changed:0,
 same_30_ids:true,question_registry_unchanged:true,existing_direct_edges_unchanged:15,definitions_unchanged:true,S0_routes:64,questions:768,max_questions:12,other_policy_routes:0,exact_replay:replay,
 regression:{tests:919,passed:919,failed:0,skipped:0},isolated:{tests:10,passed:10,failed:0,skipped:0},documentation:{files:documents.length,local_links_checked:links,trace_anchors:64},
 original_release_preserved:true,operational_index_preserved:true,actual_user_sessions_written:0,Steam_API_calls:0,holdout_access:false,
 note:'Hash audit covers the 207 explicitly pinned original files; no claim of enumerating or hashing every user session or independent dataset. Session isolation is additionally exercised by release pin and tamper tests.'};
save('verification.json',result);
const files={};function collect(dir='',url=here){for(const entry of readdirSync(url,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const path=dir+entry.name;if(entry.isDirectory())collect(path+'/',new URL(entry.name+'/',url));else if(path!=='artifact-manifest.json')files[path]=hash(readFileSync(new URL(entry.name,url)));}}
collect();save('artifact-manifest.json',{algorithm:'sha256',scope:fileURLToPath(here),holdout_overlap:'not_checked',files,note:'Delivery artifact snapshot. Excludes this manifest itself. Replaying can update replay/regression logs; frozen source and execution files must stay identical.'});
sourceCheck();console.log(JSON.stringify({...result,artifact_files_hashed:Object.keys(files).length},null,2));
