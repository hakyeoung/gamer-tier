import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {CatalogReleases,DEFAULT_RELEASE_ID} from '../../catalog-releases.mjs';
import {cachedReleases,EXPANSION_ID,STAGE_ONE_ID,NEW_APPIDS} from '../../development-expansion-stage2-2026-12-01/releases.mjs';
import {forced,reference} from '../../development-expansion-stage2-2026-12-01/experiment.mjs';
import {cachedReleases as previousReleases} from '../../development-expansion-stage1-2026-12-01/releases.mjs';
import {WebSessions} from '../service.mjs';
import {ReferenceExamples} from '../reference-examples.mjs';
import {normalizeSteamGames} from '../steam-import.mjs';
import {referenceInputFromDraft,setReferenceSelected} from '../public/reference-selection.mjs';
import {loadExperienceQuestions} from '../../experience-questions.mjs';
import {questionMediaSnapshot} from '../question-media.mjs';
const {releases,ten,thirteen,eighteen,expanded}=await cachedReleases();
const folder=new URL('../../development-expansion-stage2-2026-12-01/',import.meta.url),root=new URL('../../../',import.meta.url);
const read=p=>JSON.parse(readFileSync(new URL(p,folder),'utf8'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const ids=eighteen.features.games.map(g=>g.appid),all=expanded.features.games.map(g=>g.appid);
const web=(options={})=>new WebSessions({root:mkdtempSync(join(tmpdir(),'stage-two-test-')),synthetic:true,releases,defaultReleaseId:EXPANSION_ID,...options});
const manual=(anchors=[],owned=[])=>({reference_input:reference(anchors,owned)});
async function finish(s,c){let v=await s.get(c.credential);for(let i=0;i<40&&v.phase==='questions';i++){
 const o=v.question.options.find(o=>!o.disabled&&o.value==='turncombat@1')??v.question.options.find(o=>!o.disabled&&o.value==='like')??v.question.options.find(o=>!o.disabled);
 v=await s.mutate(c.credential,'answer',{revision:v.revision,question_id:v.question.id,value:o.value});
 }assert.equal(v.phase,'results');assert(v.questions_presented<=12);return v;}
test('stage two is explicit opt-in, with exactly five approved additions and unchanged ten/thirteen/eighteen pins',async()=>{
 assert.equal(DEFAULT_RELEASE_ID,'reviewed-thirteen-v1');await assert.rejects(new CatalogReleases().load(EXPANSION_ID),{code:'catalog_release_unavailable'});
 assert.equal(all.length,23);assert.equal(new Set(all).size,23);assert.deepEqual(all.slice(0,18),ids);
 const approved=JSON.parse(readFileSync(new URL('roguelike-dataset/data-store/experiments/development_input.json',root),'utf8')).games.map(g=>g.game_id);
 assert(NEW_APPIDS.every(id=>approved.includes(id)));const old=await previousReleases();
 assert.deepEqual(eighteen.receipt,old.expanded.receipt);assert.deepEqual(thirteen.receipt,old.base.receipt);
 assert.deepEqual(ten.receipt,(await new CatalogReleases().load('reviewed-ten-v1')).receipt);
});
test('all 98 protected production and stage-one source/evidence files retain original bytes',()=>{
 const before=read('evidence/before.json');for(const [file,digest] of Object.entries(before.files))assert.equal(sha(readFileSync(new URL(file,root))),digest,file);
});
test('old eighteen features and all previous question definitions remain exact',()=>{
 assert.deepEqual(expanded.features.games.slice(0,18),eighteen.features.games);
 const old=loadExperienceQuestions(eighteen.input.bank,{version:2}).questions,now=loadExperienceQuestions(expanded.input.bank,{version:2}).questions;
 assert.equal(now.length,28);assert.deepEqual(now.filter(q=>old.some(o=>o.id===q.id)),old);
});
for(const appid of NEW_APPIDS)test('new scoped core and dedicated D1, truthful partial/unknown, no new video: '+appid,async()=>{
 const s=web(),c=await s.create(),p=await s.restore(s.read(c.credential)),g=p.features.games.find(g=>g.appid===appid);
 assert.deepEqual(['D1','D2','D3'].map(d=>g.dimensions[d].status),['confirmed','confirmed','confirmed']);
 assert.equal(g.dimensions.D5.legacy_v09.status,'partial');for(const d of ['D6A','D6B'])assert.equal(g.dimensions[d].status,'unknown');
 const def=p.planner.registry.questions.find(q=>q.id.startsWith('E_X23_')&&p.planner.resolve(q).bindings.some(b=>b.appid===appid));assert(def);
 const resolved=p.planner.resolve(def);assert(resolved.bindings.every(b=>b.appid===appid));assert.equal(questionMediaSnapshot({kind:'experience',question:resolved},0).gameplay_help,null);
 assert(p.planner.report().games.find(g=>g.appid===appid).missing.some(m=>m.id==='core_preference'));
});
test('five exact shared bindings; noncombat trade and fixed-turret movement are never conflated',()=>{
 const mappings=NEW_APPIDS.flatMap(id=>read(`inputs/${id}.mapping.json`).reviews.filter(r=>r.disposition==='reuse_same_scope').map(r=>[id,r.target.facet_id]));
 assert.deepEqual(mappings,[[3444020,'Q02_b'],[3103780,'Q02_b'],[3832490,'Q02_a'],[3832490,'Q01_b'],[2849680,'Q02_a']]);
 const sunset=read('inputs/2074480.mapping.json');assert(sunset.reviews.some(r=>r.disposition==='not_expressible'));assert(!mappings.some(([id])=>id===2074480));
 const game=forced(expanded,'like').report.games.find(g=>g.appid===2074480);assert.equal(game.status,'insufficient');assert(game.missing.some(m=>m.id==='catalog_mapping_D2'));
});
test('growth operations distinguish character feeding, crew removal, Driver limits and persistent unlock access',()=>{
 const g=id=>read(`inputs/${id}.features.json`).games[0].dimensions;
 assert(g(3103780).D4.growth_operations.some(o=>o.action==='upgrade'&&o.targets.includes('character')));
 assert(g(2074480).D4.growth_operations.some(o=>o.action==='remove_refine'&&o.targets.includes('character')));
 assert(g(3832490).D4.growth_operations.some(o=>o.results.some(r=>r.status==='partial')));
 assert.deepEqual(g(2849680).D4.growth_operations.map(o=>o.action),['upgrade']);
 assert.equal(g(2849680).D5.persistent_state[0].kind,'content_access');
});
test('only two turncombat memberships, no new group, all old members preserved',()=>{
 assert.equal(expanded.registry.groups.length,11);assert.equal(expanded.registry.groups.reduce((n,g)=>n+g.members.length,0),30);
 for(const old of eighteen.registry.groups){const now=expanded.registry.groups.find(g=>g.id===old.id&&g.version===old.version);assert(now);assert.deepEqual(now.members.filter(m=>ids.includes(m.appid)),old.members);}
 assert.deepEqual(expanded.registry.groups.flatMap(g=>g.members.filter(m=>NEW_APPIDS.includes(m.appid)).map(m=>[m.appid,g.id+'@'+g.version])).sort((a,b)=>a[0]-b[0]),[[3103780,'turncombat@1'],[3444020,'turncombat@1']]);
});
test('same like/mixed/unknown internal profiles preserve every old game and reason; four new games can resolve',()=>{
 for(const style of ['like','mixed','unknown']){const a=forced(eighteen,style),b=forced(expanded,style);assert.deepEqual(b.report.games.filter(g=>ids.includes(g.appid)),a.report.games);
 if(style==='like')assert.equal(b.report.games.filter(g=>NEW_APPIDS.includes(g.appid)&&g.status==='supported').length,4);
 if(style==='unknown')assert(b.report.games.filter(g=>NEW_APPIDS.includes(g.appid)).every(g=>g.status==='insufficient'));}
});
test('actual Fine experiments reconcile N and exposure, preserve fourteen old paths and keep plain-like new games insufficient',()=>{
 const c=read('evidence/comparison.json');assert.equal(c.stage_one_paths_replayed,14);assert.equal(c.adaptive.length,12);
 for(const run of c.adaptive.flatMap(s=>s.runs).filter(r=>!r.not_applicable)){assert(run.exposures<=12);assert.equal(Object.values(run.counts_N).reduce((a,b)=>a+b,0),run.candidate_count);assert.equal(run.asked_game_count+run.unasked_game_count,run.candidate_count);}
 const plain=c.adaptive.find(r=>r.scenario==='plain-like').runs.at(-1);assert(plain.new_games.every(g=>g.status==='insufficient'));
 const owned=c.adaptive.find(r=>r.scenario==='owned-old-eighteen').runs.at(-1);assert.equal(owned.counts_N.supported,4);assert.equal(owned.counts_N.insufficient,1);
});
test('mock Steam O/R excludes new games, preserves zero/missing observations and selected source bytes',async()=>{
 const observations=normalizeSteamGames({response:{games:[{appid:3832490,playtime_forever:12},{appid:2849680,playtime_forever:0},{appid:2074480}],game_count:3}},all,'2026-12-01T00:00:00Z').observations;
 const draft=new Map(observations.map(r=>[r.appid,structuredClone(r)]));setReferenceSelected(draft,3832490,true);
 const s=web(),c=await s.create(null,null,{reference_input:referenceInputFromDraft(draft),steamImport:{schema_version:'steam-import-snapshot/1',import_id:randomUUID(),catalog_release:expanded.receipt,observed_at:'2026-12-01T00:00:00Z',observations},preparationReceipt:expanded.receipt});
 const state=s.read(c.credential);assert.deepEqual(state.steam_import.observations,observations);assert.equal(state.candidate_context.candidate_appids.length,20);
 assert(!state.candidate_context.candidate_appids.some(id=>[3832490,2849680,2074480].includes(id)));
});
test('new reference yields B-Choice turn target and old DD recall works without increasing nine entries',async()=>{
 const s=web(),c=await s.create(null,null,manual([3444020,1942280]));assert(c.view.question.options.some(o=>o.value==='turncombat@1'&&o.target_appids.includes(3103780)));
 const dd=await s.create(null,null,manual([262060])),p=await s.restore(s.read(dd.credential)),r=new ReferenceExamples();assert.equal(r.entries(r.currentContext()).length,9);
 const task=p.planner.plan().candidates.find(t=>t.question.id==='E_TURN');assert(task.question.bindings.some(b=>b.appid===3103780));assert(task.question.bindings.some(b=>b.appid===3444020));assert.equal(r.exampleFor(r.currentContext(),p,task,0).appid,262060);
});
test('23 session survives restart to default18; frozen cards, feedback targets and tamper rejection preserve bytes',async()=>{
 const s=web(),c=await s.create(null,null,manual([],ids));const reboot=web({root:s.root,defaultReleaseId:STAGE_ONE_ID});assert.deepEqual(await reboot.get(c.credential),c.view);
 const v=await finish(reboot,c),state=s.read(c.credential),file=join(s.root,state.id,'web-state.json'),bytes=readFileSync(file,'utf8');assert.equal(v.supported_count,4);
 assert(v.feedback_games.every(g=>NEW_APPIDS.includes(g.appid)));assert.equal(state.result_contract,'web-result-integrity/3');assert.equal(state.catalog_release.id,EXPANSION_ID);
 assert.deepEqual(await web({root:s.root,defaultReleaseId:STAGE_ONE_ID}).get(c.credential),v);assert.equal(readFileSync(file,'utf8'),bytes);
 for(const change of [s=>s.candidate_context.candidate_appids.push(262060),s=>s.catalog_release.fingerprints.features='0'.repeat(64),s=>s.result_integrity.sha256='0'.repeat(64)]){
  const altered=JSON.parse(bytes);change(altered);const serialized=JSON.stringify(altered);writeFileSync(file,serialized);await assert.rejects(reboot.get(c.credential));assert.equal(readFileSync(file,'utf8'),serialized);
 }writeFileSync(file,bytes);
});
for(const releaseId of ['reviewed-thirteen-v1',STAGE_ONE_ID])test('previous loader creates original pending/results; new default23 restores untouched: '+releaseId,async()=>{
 const previous=await previousReleases(),old=web({releases:previous.releases,defaultReleaseId:releaseId}),c=await old.create(null,null,manual([262060])),file=join(old.root,old.read(c.credential).id,'web-state.json');
 let bytes=readFileSync(file,'utf8');assert.deepEqual(await web({root:old.root}).get(c.credential),c.view);assert.equal(readFileSync(file,'utf8'),bytes);
 const v=await finish(old,c);bytes=readFileSync(file,'utf8');assert.deepEqual(await web({root:old.root}).get(c.credential),v);assert.equal(readFileSync(file,'utf8'),bytes);
});
test('cumulative matrix preserves original eighteen rows and all ten new-game pairs without runtime transfers',()=>{
 const previous=JSON.parse(readFileSync(new URL('../../development-expansion-stage1-2026-12-01/evidence/experience-matrix.json',import.meta.url),'utf8')),matrix=read('evidence/experience-matrix.json');
 assert.deepEqual(matrix.rows.slice(0,18).map(r=>r.original),previous.rows);assert.equal(matrix.screening_new_to_old.length,90);
 assert.equal(matrix.new_five_pair_count,10);assert.equal(matrix.positive_A,5);assert.equal(matrix.positive_B,8);assert.equal(matrix.runtime_preference_transfers_added,0);
});
test('official image bytes are pinned; horizontal fallback is labelled and trailers do not become runtime mappings',()=>{
 const images=read('media/game-images.json').images;assert.equal(images.length,5);
 for(const row of images){assert.equal(sha(readFileSync(new URL(`media/${row.appid}.jpg`,folder))),row.sha256);assert(row.trailers.length>0);assert(row.trailers.every(t=>t.scene_review==='not_checked'&&!t.runtime_mapped));}
 assert.equal(images.find(r=>r.appid===3832490).kind,'steam_store_header');
});
