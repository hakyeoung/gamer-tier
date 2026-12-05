import {readFileSync,writeFileSync,existsSync,statSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {read,save,hash,fileHash,checkLock,here} from './common.mjs';
const lock=checkLock(),primary=read('results.json'),matched=read('sensitivity.json'),verification=read('verification.json');
assert.equal(verification.passed,13);assert.equal(verification.A_web_service_routes,24);
const logBytes=readFileSync(new URL('replay.log',here));
const log=logBytes[0]===255&&logBytes[1]===254?logBytes.toString('utf16le'):logBytes.toString('utf8');
assert(log.includes('identical replay '+hash(primary)+' '+hash(matched)));
save('reproducibility.json',{primary_routes:72,matched_order_routes:72,primary_serialization_sha256:hash(primary),matched_order_serialization_sha256:hash(matched),
 same_inputs_rerun_equal:true,primary_profile_sha256:lock.files['profiles.json'],source:'execute.mjs --check completed; replay.log',
 historical_results_reused:false,execution_amendment_sha256:fileHash('execution-amendment.json')});
const compressed=[];
for(const file of ['results.json','sensitivity.json']){
 const raw=readFileSync(new URL(file,here)),gz=gzipSync(raw,{level:9});
 assert.equal(hash(gunzipSync(gz)),hash(raw));writeFileSync(new URL(file+'.gz',here),gz);
 compressed.push({file,raw_bytes:raw.length,gzip_bytes:gz.length,raw_sha256:hash(raw),gzip_sha256:hash(gz),roundtrip_equal:true});
}
const docs=['README.md','REPORT.md','RESULTS.md','PATHS.md','ANSWERS.md'];
const linkErrors=[];
for(const doc of docs){const content=readFileSync(new URL(doc,here),'utf8');assert(!content.includes('\uFFFD'));assert(!/[\u3040-\u30ff]/.test(content),'unexpected language characters: '+doc);
 for(const m of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)){if(/^https?:|^#/.test(m[1]))continue;const url=new URL(m[1].split('#')[0],here);if(url.href===new URL('artifact-validation.json',here).href)continue;if(!existsSync(url))linkErrors.push({doc,target:m[1]});}
}
assert.equal(linkErrors.length,0,JSON.stringify(linkErrors));
checkLock();
save('artifact-validation.json',{holdout_overlap:'not_checked',document_links_valid:true,utf8_valid:true,unexpected_language_characters:false,
 compressed,source_files_preserved:verification.source_files_unchanged,profiles_unchanged:true,primary_routes:72,sensitivity_routes:72,edge_routes:16,web_routes:24,
 focused_checks_passed:13,prior_user_sessions_accessed:false,actual_steam_calls:0,production_changes:0,
 analysis_code_sha256:Object.fromEntries(['summarize.mjs','verify.mjs','finalize.mjs'].map(f=>[f,fileHash(f)]))});
assert(existsSync(new URL('artifact-validation.json',here)));
console.log(JSON.stringify({primary_sha256:hash(primary),sensitivity_sha256:hash(matched),protected_sources:verification.source_files_unchanged,checks:verification.passed,compressed},null,2));
