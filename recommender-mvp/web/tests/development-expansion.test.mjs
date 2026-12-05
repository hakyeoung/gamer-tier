import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {CatalogReleases,DEFAULT_RELEASE_ID} from '../../catalog-releases.mjs';
import {cachedReleases,EXPANSION_ID,NEW_APPIDS,ExpansionReleases} from '../../development-expansion-stage1-2026-12-01/releases.mjs';
import {WebSessions} from '../service.mjs';
import {createPilot} from '../../user-test/session.mjs';
import {ReferenceExamples} from '../reference-examples.mjs';
import {normalizeSteamGames} from '../steam-import.mjs';
import {referenceInputFromDraft,setReferenceSelected} from '../public/reference-selection.mjs';
import {candidateAppids,CANDIDATE_POLICY} from '../../candidate-context.mjs';
import {questionMediaSnapshot} from '../question-media.mjs';
const {releases,base,expanded}=await cachedReleases(),oldIds=base.features.games.map(g=>g.appid),all=expanded.features.games.map(g=>g.appid);
const web=(options={})=>new WebSessions({root:mkdtempSync(join(tmpdir(),'expansion-policy-test-')),synthetic:true,releases,defaultReleaseId:EXPANSION_ID,...options});
const self=(appid,owned='unknown',played='yes')=>({appid,owned,played,source:{owned:{kind:'self_report',user_modified:false},played:{kind:'self_report',user_modified:false}}});
const manual=(anchors,library_snapshot=anchors.map(id=>self(id)))=>({reference_input:{version:2,anchor_selection:'enjoyed_played/1',anchors,library_snapshot}});
function imported(games,anchors){const observations=normalizeSteamGames({response:{games,game_count:games.length}},all,'2026-12-01T00:00:00Z').observations;
 const draft=new Map(observations.map(r=>[r.appid,structuredClone(r)]));for(const id of anchors)setReferenceSelected(draft,id,true);
 return {reference_input:referenceInputFromDraft(draft),steamImport:{schema_version:'steam-import-snapshot/1',import_id:randomUUID(),catalog_release:expanded.receipt,observed_at:'2026-12-01T00:00:00Z',observations},preparationReceipt:expanded.receipt};}
const current=s=>s.events.find(e=>e.type==='present'&&e.id===s.current);
async function answer(s,c,v,value){return s.mutate(c.credential,'answer',{revision:v.revision,question_id:v.question.id,value});}
async function finish(s,c,preferred='turncombat@1'){let v=await s.get(c.credential);for(let i=0;i<40&&v.phase==='questions';i++){
 const o=v.question.options.find(o=>!o.disabled&&o.value===preferred)??v.question.options.find(o=>!o.disabled&&o.value==='like')??v.question.options.find(o=>!o.disabled);v=await answer(s,c,v,o.value);
 }assert.equal(v.phase,'results');assert(v.questions_presented<=12);return v;}

test('expansion is opt-in: production index/default remain thirteen; only approved development games are added',async()=>{
 assert.equal(DEFAULT_RELEASE_ID,'reviewed-thirteen-v1');await assert.rejects(new CatalogReleases().load(EXPANSION_ID),{code:'catalog_release_unavailable'});
 assert.equal(expanded.features.games.length,18);assert.equal(expanded.registry.groups.length,11);
 const dev=JSON.parse(readFileSync(new URL('../../../roguelike-dataset/data-store/experiments/development_input.json',import.meta.url),'utf8')).games.map(g=>g.game_id);
 assert(NEW_APPIDS.every(id=>dev.includes(id)));assert.equal(new Set(all).size,18);
 assert.deepEqual(expanded.features.games.filter(g=>oldIds.includes(g.appid)),base.features.games);
});
for(const id of NEW_APPIDS)test('reviewed core and dedicated controls remain scoped, partial/unknown preserved: '+id,async()=>{
 const s=web(),c=await s.create(),p=await s.restore(s.read(c.credential)),game=p.features.games.find(g=>g.appid===id);
 assert.deepEqual(['D1','D2','D3'].map(d=>game.dimensions[d].status),['confirmed','confirmed','confirmed']);
 assert.equal(game.dimensions.D5.legacy_v09.status,'partial');assert.equal(game.dimensions.D6A.status,'unknown');assert.equal(game.dimensions.D6B.status,'unknown');
 const definition=p.planner.registry.questions.find(q=>q.id.startsWith('E_X18_')&&p.planner.resolve(q).bindings.some(b=>b.appid===id));assert(definition);
 const resolved=p.planner.resolve(definition);assert(resolved.bindings.every(b=>b.appid===id));
 assert.equal(questionMediaSnapshot({kind:'experience',question:resolved},0).gameplay_help,null);
 assert(p.planner.report().games.find(g=>g.appid===id).missing.some(m=>m.id==='core_preference'));
});
test('only three reviewed memberships added; broad base/score/window similarities do not force groups',()=>{
 const oldPairs=new Set(base.registry.groups.flatMap(g=>g.members.map(m=>m.appid+'/'+g.key))),fresh=expanded.registry.groups.flatMap(g=>g.members.map(m=>({appid:m.appid,key:g.key??g.id+'@'+g.version})));
 assert.equal(fresh.length,28);assert.equal(base.registry.groups.reduce((n,g)=>n+g.members.length,0),25);
 assert.deepEqual(fresh.filter(r=>NEW_APPIDS.includes(r.appid)).map(r=>r.appid+'/'+r.key).sort(),['2726450/realtime_combat@1','4314560/turncombat@1','4957110/waves@1'].sort());
 assert(!fresh.some(r=>[2062430,2607060].includes(r.appid)));
});
test('new owned/reference records are excluded from N; observations survive; B-Choice targets the new wave/turn games',async()=>{
 const s=web(),c=await s.create(null,null,imported([{appid:2726450,playtime_forever:12},{appid:2062430,playtime_forever:0},{appid:1942280,playtime_forever:10},{appid:262060,playtime_forever:30}],[2726450,1942280,262060]));
 const st=s.read(c.credential),allowed=st.candidate_context.candidate_appids;assert.deepEqual(st.steam_import.observations.map(r=>r.appid).sort((a,b)=>a-b),[2726450,2062430,1942280,262060].sort((a,b)=>a-b));
 assert(!allowed.includes(2726450));assert(!allowed.includes(2062430));assert.equal(st.activity_setup.anchor_selection,'enjoyed_played/1');
 assert(c.view.question.options.some(o=>o.value==='waves@1'&&o.target_appids.includes(4957110)));
 assert(c.view.question.options.some(o=>o.value==='turncombat@1'&&o.target_appids.includes(4314560)));
 const v=await finish(s,c),state=s.read(c.credential);assert(v.feedback_games.every(g=>allowed.includes(g.appid)));
 assert(state.events.filter(e=>e.type==='present'&&e.task.kind==='experience').every(e=>e.task.question.bindings.every(b=>allowed.includes(b.appid))));
 assert.deepEqual(state.steam_import,st.steam_import);
});
test('thirteen owned leave five new candidates; actual 12-question route recommends new games without threshold changes',async()=>{
 const s=web(),c=await s.create(null,null,manual([],oldIds.map(id=>self(id,'yes','unknown')))),v=await finish(s,c),state=s.read(c.credential);
 assert.deepEqual(state.candidate_context.candidate_appids,NEW_APPIDS);assert(v.feedback_games.length>0);assert(v.feedback_games.every(g=>NEW_APPIDS.includes(g.appid)));
 assert(state.events.filter(e=>e.type==='present').every(e=>!oldIds.includes(e.task.question.appid)));
 assert.equal(state.result_contract,'web-result-integrity/3');
});
test('old nine recall mappings work in eighteen, without adding any new reference examples',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060])),p=await s.restore(s.read(c.credential)),r=new ReferenceExamples();
 assert.equal(r.entries(r.currentContext()).length,9);
 const task=p.planner.plan().candidates.find(t=>t.question.id==='E_TURN');assert(task.question.bindings.some(b=>b.appid===4314560));
 assert.equal(r.exampleFor(r.currentContext(),p,task,0).appid,262060);assert(!task.question.bindings.some(b=>b.appid===262060));
 const n=await s.create(null,null,manual([4314560])),np=await s.restore(s.read(n.credential));assert.equal(r.exampleFor(r.currentContext(),np,np.planner.plan().candidates.find(t=>t.question.id==='E_TURN'),0),null);
});
test('eighteen-session restart/default rollback and result integrity stay pinned; tampering never writes',async()=>{
 const s=web(),c=await s.create(null,null,manual([],oldIds.map(id=>self(id,'yes','unknown'))));
 const reboot=web({root:s.root,defaultReleaseId:'reviewed-thirteen-v1'});assert.deepEqual(await reboot.get(c.credential),c.view);
 const v=await finish(reboot,c),state=s.read(c.credential),file=join(s.root,state.id,'web-state.json'),bytes=readFileSync(file,'utf8');
 assert.deepEqual(await web({root:s.root}).get(c.credential),v);assert.equal(readFileSync(file,'utf8'),bytes);
 for(const change of [s=>s.candidate_context.candidate_appids.push(262060),s=>s.catalog_release.fingerprints.features='0'.repeat(64),s=>s.result_integrity.sha256='0'.repeat(64)]){
  const altered=JSON.parse(bytes);change(altered);const serialized=JSON.stringify(altered);writeFileSync(file,serialized);await assert.rejects(s.get(c.credential));assert.equal(readFileSync(file,'utf8'),serialized);
 }writeFileSync(file,bytes);
});
test('existing v3 thirteen session and result recover unchanged through isolated registry',async()=>{
 const original=web({defaultReleaseId:'reviewed-thirteen-v1'}),c=await original.create(null,null,manual([262060])),file=join(original.root,original.read(c.credential).id,'web-state.json');
 let pending=readFileSync(file,'utf8');assert.deepEqual(await web({root:original.root}).get(c.credential),c.view);assert.equal(readFileSync(file,'utf8'),pending);
 const v=await finish(original,c),bytes=readFileSync(file,'utf8');assert.deepEqual(await web({root:original.root}).get(c.credential),v);assert.equal(readFileSync(file,'utf8'),bytes);
});
test('forced internal profiles preserve old raw judgments/reasons; budget paths retain genuine missing information',()=>{
 const comparison=JSON.parse(readFileSync(new URL('../../development-expansion-stage1-2026-12-01/evidence/comparison.json',import.meta.url),'utf8'));
 assert.equal(comparison.forced.length,3);assert(comparison.forced.every(r=>r.old_games_equal&&r.old_raw_and_reasons_sha256===r.expanded_old_projection_sha256));
 assert(comparison.adaptive.every(r=>r.runs.every(run=>run.exposures<=12)));
 assert(comparison.adaptive.find(r=>r.scenario==='plain-like').runs.find(r=>r.release===EXPANSION_ID).new_games.some(g=>g.blocking.length));
 assert(comparison.forced.find(r=>r.style==='unknown').new_games.every(g=>g.status==='insufficient'));
});
