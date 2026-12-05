import {readFileSync,existsSync,writeFileSync,appendFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {walk} from '../feature-discovery-trial-2026-12-03/runner.mjs';
import {fullOracle,routeMetrics} from '../feature-discovery-trial-2026-12-03/evaluate.mjs';
import {here,read,json,save,hash,bytes,sourceCheck,prefix,pin} from './common.mjs';
import {loadNew} from './loader.mjs';
sourceCheck();const replay=process.argv.includes('--replay'),release=await loadNew(),profiles=json('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json').profiles,
 configs=json('recommender-mvp/feature-discovery-trial-2026-12-03/public-inputs.json').configs;
const context={...json('recommender-mvp/feature-discovery-trial-2026-12-03/public-context.json'),input:read('comparison-input.json')};
const originals=json('recommender-mvp/feature-discovery-trial-2026-12-03/oracles.json').oracles,oldMetrics=json('recommender-mvp/feature-discovery-trial-2026-12-03/metrics.json').metrics.filter(m=>m.arm==='S0');
const frozenFiles=['run-s0.mjs','project.mjs','diagnose.mjs','loader.mjs','common.mjs','comparison-input.json','comparison-before.json','initial-ranks.json','evidence-freeze.json','response-control.json'];
if(!replay){assert(!existsSync(new URL('s0-results.jsonl',here)),'Results exist; use --replay');save('execution-freeze.json',{date:'2026-12-03',stage:'before new 64 S0 question routes',holdout_overlap:'not_checked',files:Object.fromEntries(frozenFiles.map(p=>[p,pin(prefix+p).sha256])),original_response_sha256:hash(bytes('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json')),new_response_values:0,policy:'original S0 only; 64 profiles x 12 max; no S1/S3 walks'});writeFileSync(new URL('s0-results.jsonl',here),'');}
function locks(){sourceCheck();for(const file of ['evidence-freeze.json','execution-freeze.json'])for(const [p,h]of Object.entries(read(file).files))assert.equal(hash(bytes(prefix+p)),h,p);}
locks();const routes=[],metrics=[],oracles=[],deltas=[];
for(const profile of profiles){const config=configs.find(c=>c.id===profile.config_id),oracle=fullOracle(release,profile,context,config),oldOracle=originals.find(o=>o.profile_id===profile.id),old=oldMetrics.find(m=>m.profile_id===profile.id),route=await walk(release,config,profile,'S0',context),metric=routeMetrics(route,oracle,config,context);
 const supported=new Set(route.final.filter(g=>g.status==='supported').map(g=>g.appid));
 const retained=oldOracle.supported.filter(id=>oracle.supported.includes(id)),added=oracle.supported.filter(id=>!oldOracle.supported.includes(id)),removed=oldOracle.supported.filter(id=>!oracle.supported.includes(id));
 deltas.push({profile_id:profile.id,config_id:config.id,pattern:profile.pattern,knowledge:profile.knowledge,old_S:oldOracle.supported,new_S:oracle.supported,added_S:added,removed_S:removed,
  old_S_discovered_before:old.S_discovered_ids,old_S_discovered_after:oldOracle.supported.filter(id=>supported.has(id)),retained_S:retained,retained_S_discovered:retained.filter(id=>supported.has(id)),added_S_discovered:added.filter(id=>supported.has(id)),
  lost_old_discoveries:old.S_discovered_ids.filter(id=>!supported.has(id)),gained_old_discoveries:oldOracle.supported.filter(id=>supported.has(id)&&!old.S_discovered_ids.includes(id)),
  P_before:old.P_discovered,P_after:metric.P_discovered,conflict_before:old.conflict_discovered,conflict_after:metric.conflict_discovered,
  newly_questionable_games:[337320,2097230].map(id=>metric.per_game.find(g=>g.appid===id)).filter(Boolean)});
 routes.push(route);metrics.push(metric);oracles.push(oracle);if(!replay)appendFileSync(new URL('s0-results.jsonl',here),JSON.stringify(route)+'\n');console.log((replay?'replay ':'run ')+routes.length+'/64 '+profile.id);
}
locks();assert.equal(routes.length,64);const fingerprints=routes.map(r=>({id:r.id,trace:r.canonical_trace_hash,final:r.final_hash}));
if(replay){const expected=read('s0-manifest.json');assert.deepEqual(fingerprints,expected.routes);assert.equal(hash(metrics),expected.metrics_hash);assert.equal(hash(deltas),expected.deltas_hash);save('s0-replay.json',{passed:true,routes:64,questions:routes.reduce((n,r)=>n+r.trace.length,0),exact:true,holdout_overlap:'not_checked'});}
else {save('s0-metrics.json',{metrics});save('s0-oracles.json',{evaluation_only:true,oracles});save('s0-deltas.json',{deltas});save('s0-manifest.json',{holdout_overlap:'not_checked',routes:fingerprints,results_sha256:hash(readFileSync(new URL('s0-results.jsonl',here))),metrics_hash:hash(metrics),deltas_hash:hash(deltas),original_responses_unchanged:true,policy:'S0 unchanged',routes_executed:64});}
