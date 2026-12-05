import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CatalogReleases} from '../catalog-releases.mjs';
import {loadExperienceQuestions,resolveExperienceQuestion} from '../experience-questions.mjs';
import {forced} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
import {loadOld,loadNew,loader,newId,oldId} from './loader.mjs';
import {matcher} from './project.mjs';
import {here,read,json,bytes,hash,sourceCheck} from './common.mjs';
const old=await loadOld(),updated=await loadNew(),changes=read('changes.json').games,changed=new Set(changes.map(g=>g.appid)),before=read('comparison-before.json'),after=read('comparison-input.json');
test('same 30 approved IDs, question definitions and immutable 23 unaffected games',()=>{
 assert.deepEqual(updated.features.games.map(g=>g.appid),old.features.games.map(g=>g.appid));assert.equal(updated.features.games.length,30);
 assert.deepEqual(loadExperienceQuestions(updated.input.bank,{version:2}),loadExperienceQuestions(old.input.bank,{version:2}));
 for(const g of old.features.games.filter(g=>!changed.has(g.appid)))assert.deepEqual(updated.features.games.find(n=>n.appid===g.appid),g);
 for(const g of changes)for(const d of ['D1','D3','D6A','D6B'])assert.deepEqual(g.after.dimensions[d],g.before.dimensions[d]);
});
test('only two new runtime realtime bindings, no noncombat or VR coercion',()=>{
 const get=release=>resolveExperienceQuestion(loadExperienceQuestions(release.input.bank,{version:2}).questions.find(q=>q.id==='E_REALTIME'),release.input.bank,release.features).bindings.filter(b=>b.usable).map(b=>b.appid);
 const a=get(old),b=get(updated);assert.deepEqual(b.filter(id=>!a.includes(id)).sort((a,b)=>a-b),[337320,2097230]);
 for(const id of [2074480,4914600,615120,1125240])assert(!b.includes(id));
 const turn=resolveExperienceQuestion(loadExperienceQuestions(updated.input.bank,{version:2}).questions.find(q=>q.id==='E_TURN'),updated.input.bank,updated.features);assert(!turn.bindings.some(b=>[2074480,4914600].includes(b.appid)));
});
test('VR control/core/realtime-like never completes missing independent prerequisites',()=>{
 const {report,profile}=forced(updated,'like');assert.equal(profile.questions.Q02.Q02_a,'like');
 for(const id of [615120,1125240]){const g=report.games.find(g=>g.appid===id);assert.equal(profile.core_experiences[id].response,'like');assert.equal(g.status,'insufficient');assert(g.missing.some(m=>m.id==='catalog_mapping_D2'&&m.blocking_worth_trying));}
});
test('D2 facts corrected without supplying user preferences',()=>{
 for(const id of [337320,2097230]){assert.equal(old.features.games.find(g=>g.appid===id).dimensions.D2.status,'partial');assert.equal(updated.features.games.find(g=>g.appid===id).dimensions.D2.status,'confirmed');}
 const {report}=forced(updated,'unknown');assert(report.games.every(g=>g.status==='insufficient'));assert(report.games.every(g=>!g.positive.some(e=>e.kind==='direct_core_experience_preference')));
});
test('partial D4 parents and atom gaps retained; no phantom replacement or refinement',()=>{
 for(const g of changes){const d=g.after.dimensions;assert.equal(d.D4.legacy_v09.status,'partial');assert.equal(d.D5.legacy_v09.status,'partial');assert(d.D4.growth_operations.length>=1);assert(d.D4.unresolved_actions.some(a=>a.action==='remove_refine'));}
 assert.equal(updated.features.games.find(g=>g.appid===1102190).dimensions.D4.legacy_v09.status,'partial');
});
test('scoped MT deck predicate repaired, STS mechanics remain distinct, no full-dimension promotion',()=>{
 const oldMT=before.games.find(g=>g.appid===1102190),newMT=after.games.find(g=>g.appid===1102190);assert(oldMT.comparison_keys_partial.includes('activity.card_configuration'));assert(newMT.comparison_keys_confirmed.includes('activity.card_configuration'));
 assert.equal(matcher(before).pair(1102190,646570).length,1);assert.equal(matcher(after).pair(1102190,646570).length,2);
 assert.deepEqual(updated.registry.groups,old.registry.groups);
});
test('same union and root dedup, direct 15 edges unchanged, no transitive relation creation',()=>{
 assert.deepEqual(after.bridges,before.bridges);assert.equal(after.bridges.length,15);assert.equal(matcher(after).pair(262060,590380).length,2);assert.equal(matcher(after).pair(1942280,4957110).length,4);
 const doubled={...after,rows:[...after.rows,...after.rows],bridges:[...after.bridges,...after.bridges]};for(const r of [262060,250900,881100,1942280,590380,1102190])for(const c of after.games.map(g=>g.appid).filter(c=>c!==r))assert.deepEqual(matcher(after).pair(r,c),matcher(doubled).pair(r,c));
 assert(!matcher(after).pair(4957110,3103780).includes('growth.combat_preparation'));
});
test('separate release receipts and old release session pins retained; tampering rejected',async()=>{
 assert.equal(updated.receipt.id,newId);assert.equal(old.receipt.id,oldId);assert.notEqual(updated.receipt.fingerprints.web_input,old.receipt.fingerprints.web_input);
 assert.equal((await loader().forSession({catalog_release:old.receipt,input_fingerprint:old.receipt.fingerprints.web_input})).receipt.id,oldId);
 await assert.rejects(loader().forSession({catalog_release:old.receipt,input_fingerprint:updated.receipt.fingerprints.web_input}),/fingerprint/i);
 const path='recommender-mvp/feature-data-enrichment-2026-12-03/inputs/337320.features.json';
 const corrupt=new CatalogReleases({read:url=>url.pathname.endsWith('/catalog-releases/index.json')?readFileSync(new URL('release-index.json',here)):url.pathname.endsWith('/'+path)?Buffer.from('{}'):readFileSync(url)});
 await assert.rejects(corrupt.load(newId),/SHA-256 mismatch/);
});
test('frozen original answers unchanged; exactly 64 S0 routes and matching observed values',()=>{
 const profiles=json('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json').profiles,routes=readFileSync(new URL('s0-results.jsonl',here),'utf8').trim().split('\n').map(JSON.parse);assert.equal(routes.length,64);
 for(const route of routes){assert.equal(route.arm,'S0');assert(route.trace.length<=12);assert.equal(route.duplicate_slots,0);const p=profiles.find(p=>p.id===route.profile_id);for(const t of route.trace)for(const a of t.answers){if(a.slot==='activity')assert.equal(a.value,p.activity_answer);else if(a.slot.startsWith('core:'))assert.equal(a.value,p.core[a.slot.split(':')[1]]);else assert.equal(a.value,p.slots[a.slot]);}}
 assert.equal(read('execution-freeze.json').new_response_values,0);assert.equal(hash(bytes('recommender-mvp/feature-discovery-trial-2026-12-03/responses.json')),read('execution-freeze.json').original_response_sha256);
});
test('all original protected sources and sealed enrichment inputs are intact',()=>{
 sourceCheck();for(const file of ['evidence-freeze.json','execution-freeze.json'])for(const [p,h]of Object.entries(read(file).files))assert.equal(hash(readFileSync(new URL(p,here))),h,p);
});
