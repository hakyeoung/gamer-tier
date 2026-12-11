// Analysis artifact checks only. No adaptive policy or preference route execution.
import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
const read=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
const hash=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
const freeze=read('freeze.json'),input=read('comparison-input.json'),ranks=read('rankings.json'),summary=read('summary.json');
for(const [p,h]of Object.entries(freeze.files))assert.equal(hash(readFileSync(new URL(p,here))),h,p);
for(const [p,h]of Object.entries(freeze.source_files))assert.equal(hash(readFileSync(new URL(p,root))),h,p);
assert.equal(Object.keys(freeze.files).length,4);assert.equal(Object.keys(freeze.source_files).length,113);
assert.equal(input.games.length,30);assert.equal(input.rows.length,185);assert.equal(input.allKeys.length,93);assert.equal(input.bridges.length,15);
assert.equal(ranks.cases.length,9);assert.equal(ranks.all_pair_count,435);
assert.equal(ranks.cases.reduce((s,c)=>s+c.candidates.length,0),260);
assert.equal(ranks.holdout_overlap,'not_checked');assert.equal(ranks.adaptive_question_routes_executed,0);assert.equal(ranks.official_policy_changes,0);
const ids=input.games.map(g=>g.appid),allowed=new Set(ids),defs=input.definitions;
const same=(a,b)=>assert.deepEqual([...a].sort(),[...b].sort());
function prune(keys){const out=new Set(keys);for(const [specific,broad]of defs.dominance)if(out.has(specific)&&out.has(broad))out.delete(broad);return out;}
function projection(id,rows=input.rows){return new Set(rows.filter(x=>x.appid===id&&x.status==='confirmed').map(x=>x.key));}
function pair(a,b,rows=input.rows){const ca=projection(a,rows),cb=projection(b,rows);return prune([...ca].filter(k=>cb.has(k)).concat(input.bridges.filter(e=>[e.source,e.target].includes(a)&&[e.source,e.target].includes(b)).flatMap(e=>e.keys)));}
function union(refs,c,rows=input.rows){return prune([...new Set(refs)].flatMap(r=>[...pair(r,c,rows)]));}
const duplicateRows=[...input.rows,...input.rows];let matchedRoots=0,pairLedgers=0;
for(const s of ranks.cases){
 same(s.N,ids.filter(id=>!s.references.includes(id)));assert.equal(s.S0.questions_executed,0);
 assert.equal(s.candidates.length,s.N.length);assert(s.candidates.every(c=>allowed.has(c.appid)&&!s.references.includes(c.appid)));
 for(const c of s.candidates){
  assert.equal(new Set(c.matched.map(m=>m.key)).size,c.common_count);matchedRoots+=c.common_count;
  const expected=union(s.references,c.appid);same(c.matched.map(m=>m.key),expected);
  same(expected,union([...s.references].reverse(),c.appid));same(expected,union([...s.references,...s.references],c.appid));same(expected,union(s.references,c.appid,duplicateRows));
  assert.equal(c.tie_hash,hash(defs.seed+'/'+s.references.slice().sort((a,b)=>a-b).join(',')+'/'+c.appid));
  for(const p of c.comparisons){pairLedgers++;same(p.matches.map(m=>m.key),pair(p.reference,c.appid));assert.equal(p.count,p.matches.length);
   for(const m of p.matches){
    const native=projection(p.reference).has(m.key)&&projection(c.appid).has(m.key);
    const bridge=input.bridges.filter(e=>[e.source,e.target].includes(p.reference)&&[e.source,e.target].includes(c.appid)&&e.keys.includes(m.key));
    assert(native||bridge.length,'unreviewed/transitive match');
    const coreNative=[p.reference,c.appid].every(id=>input.rows.some(x=>x.appid===id&&x.key===m.key&&x.status==='confirmed'&&x.core_certificate));
    assert.equal(m.core,coreNative||bridge.some(e=>e.core));
    for(const proof of m.sources.filter(x=>x.relation_id))assert(bridge.some(e=>e.id===proof.relation_id));
   }
   assert(p.partial.every(m=>!p.matches.some(x=>x.key===m.key)));
   assert(p.unknown.every(m=>!p.matches.some(x=>x.key===m.key)));
   assert(p.different.every(x=>x.penalty===0));
  }
 }
 const order=cs=>[...cs].sort((a,b)=>b.common_count-a.common_count||a.tie_hash.localeCompare(b.tie_hash)).map(c=>c.appid);
 same(new Set(order(s.candidates)),s.N);assert.deepEqual(order(s.candidates),order([...s.candidates].reverse()));
 assert.deepEqual(order(s.candidates),order(s.candidates.map(c=>({...c,name:c.name.repeat(4)}))));
 assert.deepEqual(order(s.candidates),[...s.candidates].sort((a,b)=>a.S1_order-b.S1_order).map(c=>c.appid));
}
// Direct edges remain pair-scoped even if they share a predicate label.
const dragon=input.games.find(g=>g.name==='DRAPLINE');assert(dragon);
assert(!pair(4957110,dragon.appid).has('growth.combat_preparation'));
assert(!input.rows.some(x=>x.key==='growth.combat_preparation'));
for(const c of summary.changes){assert.equal(c.strict_pair_order_inversions,0);assert.equal(c.family_cap_alone_changed,0);}
assert.equal(Math.max(...ranks.cases.find(s=>s.id==='DD+Isaac').candidates.map(c=>c.intersection_count)),0);
// Same arithmetic and unchanged S0 initial plans. No present()/answer() calls.
const replay=execFileSync(process.execPath,[fileURLToPath(new URL('diagnose.mjs',here)),'--check'],{cwd:fileURLToPath(root),encoding:'utf8',maxBuffer:2_000_000});
writeFileSync(new URL('replay.log',here),replay);
// All authored local document links, encoding and generated table row counts.
let links=0;for(const name of readdirSync(here).filter(n=>n.endsWith('.md'))){
 const content=readFileSync(new URL(name,here),'utf8');assert(!content.includes('\uFFFD'),name+' invalid encoding');assert(!/[\u3040-\u30ff]/u.test(content),name+' unexpected kana');
 for(const m of content.matchAll(/\]\(([^)]+)\)/g)){const target=m[1].split('#')[0];if(!target||/^https?:/.test(target))continue;links++;if(target==='verification.json')continue;assert(existsSync(new URL(target,here)),name+' broken link '+target);}
}
const tables=readFileSync(new URL('INITIAL-RANKINGS.md',here),'utf8').split('\n').filter(l=>l.startsWith('|'));
assert.equal(tables.length,260+9*2);
// Repeat the source check after all diagnostic reads/replay.
for(const [p,h]of Object.entries(freeze.source_files))assert.equal(hash(readFileSync(new URL(p,root))),h,p);
const result={date:'2026-12-03',passed:true,scope:'Static arithmetic and design artifact verification; not a policy comparison trial',holdout_overlap:'not_checked',
 protected_source_files:113,frozen_analysis_files:4,approved_games:30,projection_rows:185,native_keys:93,direct_bridges:15,all_pair_arithmetic:435,representative_cases:9,candidate_rows:260,
 pair_ledgers_checked:pairLedgers,matched_root_entries_checked:matchedRoots,document_links_checked:links,
 checks:{fixed_hashes:true,rank_replay_identical:true,N_unchanged:true,confirmed_or_direct_scoped_match:true,no_transitive_bridge:true,
 repeated_proof_invariant:true,duplicate_reference_invariant:true,reference_order_invariant:true,candidate_order_invariant:true,candidate_name_length_invariant:true,
 partial_and_unknown_not_C:true,parameter_difference_penalty_zero:true,document_links:true,UTF8:true},
 question_routes_executed:0,official_policy_changes:0,strict_S1_S2_order_inversions:0,family_cap_only_changes:0,rankings_sha256:hash(readFileSync(new URL('rankings.json',here))),freeze_sha256:hash(readFileSync(new URL('freeze.json',here)))};
writeFileSync(new URL('verification.json',here),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
