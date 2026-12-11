// Delivery checks over completed artifacts; never changes trial inputs/results.
import {readFileSync,writeFileSync,readdirSync,existsSync,statSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {here,read,save,hash,lockCheck} from './shared.mjs';
lockCheck();const verification=read('verification.json'),audit=read('audit-extra.json');
assert(verification.passed&&verification.full_routes_replayed===256&&verification.exact_trace_and_final_report_replay);
assert(audit.passed);assert.equal(audit.unobserved_core_like_created,0);
const raw=readFileSync(new URL('results.jsonl',here)),compressed=gzipSync(raw,{level:9});
assert.equal(hash(gunzipSync(compressed)),hash(raw));writeFileSync(new URL('results.jsonl.gz',here),compressed);
const report=readFileSync(new URL('REPORT.md',here),'utf8'),metrics=read('metrics.json').metrics;
assert(!report.includes('재생 검증은 진행 중'));
for(const arm of ['S0','S1Q1','S1Q2','S3Q2']){const ms=metrics.filter(m=>m.arm===arm&&m.knowledge==='K1'),label=arm==='S1Q1'?'S1/Q1':arm==='S1Q2'?'S1/Q2':arm==='S3Q2'?'S3/Q2':arm;
 const line=report.split('\n').find(l=>l.startsWith('|'+label+'|')&&l.includes('%'));assert(line,label);const cells=line.split('|');assert.equal(parseInt(cells[2]),ms.reduce((n,m)=>n+m.P_discovered,0));assert.equal(parseInt(cells[3]),ms.reduce((n,m)=>n+m.S_discovered,0));
}
let links=0,anchors=0,docs=0;
for(const name of readdirSync(here).filter(n=>n.endsWith('.md'))){const content=readFileSync(new URL(name,here),'utf8');docs++;assert(!content.includes('\uFFFD'),name);assert(!/[\u3040-\u30ff]/u.test(content),name);
 for(const m of content.matchAll(/\]\(([^)]+)\)/g)){const [file,anchor]=m[1].split('#');if(!file||/^https?:/.test(file))continue;links++;if(['artifact-check.json','artifact-manifest.json'].includes(file))continue;const url=new URL(file,here);assert(existsSync(url),name+' missing '+file);
  if(anchor&&file==='TRACES.md'){const dest=readFileSync(url,'utf8');assert(dest.includes('id="'+anchor+'"'),name+' missing anchor '+anchor);anchors++;}
 }
}
const traces=readFileSync(new URL('TRACES.md',here),'utf8');assert.equal((traces.match(/<a id="r\d+"><\/a>/g)??[]).length,256);
const pins=Object.fromEntries(readdirSync(here).filter(n=>!['artifact-check.json','artifact-manifest.json'].includes(n)&&statSync(new URL(n,here)).isFile()).sort().map(n=>[n,{bytes:statSync(new URL(n,here)).size,sha256:hash(readFileSync(new URL(n,here)))}]));
save('artifact-manifest.json',{holdout_overlap:'not_checked',files:pins});lockCheck();
const result={passed:true,holdout_overlap:'not_checked',documents:docs,local_links_checked:links,trace_anchor_links_checked:anchors,route_sections:256,headline_counts_match_metrics:true,UTF8:true,
 original_results_bytes:raw.length,compressed_results_bytes:compressed.length,compressed_roundtrip_identical:true,source_and_policy_hashes_unchanged:true,manifest_files:Object.keys(pins).length,
 results_sha256:hash(raw),compressed_sha256:hash(compressed),full_replay_verified:256};
save('artifact-check.json',result);console.log(JSON.stringify(result,null,2));
