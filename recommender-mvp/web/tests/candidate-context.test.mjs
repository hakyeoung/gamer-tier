import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { CatalogReleases } from '../../catalog-releases.mjs';
import { WebSessions } from '../service.mjs';
import { normalizeSteamGames } from '../steam-import.mjs';
import { setReferenceSelected, referenceInputFromDraft } from '../public/reference-selection.mjs';
import { CANDIDATE_POLICY, candidateAppids } from '../../candidate-context.mjs';
import { createWebServer } from '../server.mjs';
import { createPilot, pilotSnapshot } from '../../user-test/session.mjs';
import { answerTarget } from '../../user-test/questionnaire.mjs';
const releases = new Map();
for (const id of ['reviewed-ten-v1','reviewed-thirteen-v1']) releases.set(id, await new CatalogReleases().load(id));
class Cached extends CatalogReleases { async load(id) { return releases.get(id) ?? super.load(id); } }
const catalog = releases.get('reviewed-thirteen-v1'), all = catalog.features.games.map(g=>g.appid);
const self = (appid, owned='unknown', played='yes') => ({appid,owned,played,source:{owned:{kind:'self_report',user_modified:false},played:{kind:'self_report',user_modified:false}}});
const web = options => new WebSessions({root:mkdtempSync(join(tmpdir(),'new-candidate-test-')),synthetic:true,releases:new Cached(),...options});
function imported(games, anchors=[], change) {
 const observations=normalizeSteamGames({response:{game_count:games.length,games}},all,'2026-12-01T00:00:00Z').observations;
 const draft=new Map(observations.map(row=>[row.appid,structuredClone(row)]));
 for(const appid of anchors)setReferenceSelected(draft,appid,true);
 change?.(draft);
 return {reference_input:referenceInputFromDraft(draft),steamImport:{schema_version:'steam-import-snapshot/1',import_id:randomUUID(),
  catalog_release:catalog.receipt,observed_at:'2026-12-01T00:00:00Z',observations},preparationReceipt:catalog.receipt};
}
const manual = (anchors, rows=anchors.map(id=>self(id))) => ({reference_input:{version:2,anchor_selection:'enjoyed_played/1',anchors,library_snapshot:rows}});
async function finish(s, created, value='like') {
 let view=created.view;let guard=0;
 while(view.phase==='questions'&&!view.question_pause) {
  assert(++guard<40);
  const option=view.question.options.find(o=>!o.disabled&&o.value==='positions@1')??view.question.options.find(o=>!o.disabled&&o.value===value)??view.question.options.find(o=>!o.disabled);
  view=await s.mutate(created.credential,'answer',{revision:view.revision,question_id:view.question.id,value:option.value});
 }
 assert(view.questions_presented<=12);return view;
}
const presents = state => state.events.filter(e=>e.type==='present');
const excludedCards = view => Object.values(view.results).flat().map(g=>g.appid);

test('A: DD is reference source only; owned+enjoyed reasons fixed; shared turn retained and DD-only questions absent',async()=>{
 const s=web(),created=await s.create(null,null,imported([{appid:262060,playtime_forever:600}],[262060]));
 const state=s.read(created.credential),ctx=state.candidate_context;
 assert.equal(ctx.policy_id,CANDIDATE_POLICY);assert.deepEqual(ctx.excluded[0].reasons.map(r=>r.kind),['owned_confirmed','enjoyed_reference']);
 assert.equal(created.view.question.kind,'activity_group');
 assert(!created.view.question.options.some(o=>o.value==='expedition@1'));
 const positions=created.view.question.options.find(o=>o.value==='positions@1');
 assert.deepEqual(positions.source_appids,[262060]);assert.deepEqual(positions.target_appids,[590380,1102190]);
 const pilot=await s.restore(state);assert(pilot.planner.plan().candidates.some(t=>t.key==='experience:E_TURN@1'));
 assert(!pilot.planner.plan().candidates.some(t=>t.key==='experience:E_PREPARE@2'));
 assert.equal(pilot.session.coreExperienceAnswers?.size??0,0);
 const view=await finish(s,created);assert(!excludedCards(view).includes(262060));
 assert(!presents(s.read(created.credential)).some(e=>e.task.question.appid===262060));
 assert(!presents(s.read(created.credential)).some(e=>e.task.key==='experience:E_PREPARE@2'));
});
test('B: six owned leave seven candidates; every selected binding belongs to N; no promise of seven supported',async()=>{
 const owned=[262060,250900,881100,247080,266510,1868140],s=web();
 const c=await s.create(null,null,imported(owned.map(appid=>({appid,playtime_forever:appid===262060?600:0})),[262060]));
 const view=await finish(s,c),state=s.read(c.credential),allowed=new Set(state.candidate_context.candidate_appids);
 assert.equal(allowed.size,7);
 for(const e of presents(state)) {
  if(e.task.kind==='core_experience')assert(allowed.has(e.task.question.appid));
  if(e.task.kind==='experience')assert(e.task.question.bindings.every(b=>allowed.has(b.appid)));
 }
 assert.equal(view.supported_count,6);assert(view.results.needs_review.some(g=>g.appid===1942280));
});
for(const [label,minutes]of [['positive',20],['zero',0],['missing',undefined]])test('C/D: unselected owned '+label+' excluded without pleasure or extra play inference',async()=>{
 const s=web(),c=await s.create(null,null,imported([{appid:262060,...(minutes===undefined?{}:{playtime_forever:minutes})}]));
 const state=s.read(c.credential);assert.deepEqual(state.candidate_context.excluded_appids,[262060]);
 assert.deepEqual(state.candidate_context.excluded[0].reasons.map(r=>r.kind),['owned_confirmed']);
 assert.deepEqual(state.activity_setup.anchors,[]);
 assert.equal(state.activity_setup.library_snapshot[0].played,minutes>0?'yes':'unknown');
 assert.equal((await s.restore(state)).session.coreExperienceAnswers?.size??0,0);
});
test('E: manual enjoyed reference excluded while ownership remains unknown; played-only unselected remains',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060],[self(262060),self(881100)]));
 const state=s.read(c.credential);assert.equal(state.activity_setup.library_snapshot.find(r=>r.appid===262060).owned,'unknown');
 assert.deepEqual(state.candidate_context.excluded_appids,[262060]);assert(state.candidate_context.candidate_appids.includes(881100));
 assert.deepEqual(state.candidate_context.excluded[0].reasons.map(r=>r.kind),['enjoyed_reference']);
});
test('old v1/v2 reference meanings never acquire enjoyed exclusion retroactively',async()=>{
 for(const input of [{anchors:[{appid:262060,owned:'unknown',played:'yes',source:'self_report'}]},
  {reference_input:{version:2,anchors:[262060],library_snapshot:[self(262060)]}}]) {
  const s=web(),c=await s.create(null,null,input);assert.deepEqual(s.read(c.credential).candidate_context.excluded_appids,[]);
 }
});
test('F: valid owned correction preserves original Steam observation; enjoyed reason survives correction',async()=>{
 for(const anchors of [[],[262060]]) {
  const s=web(),c=await s.create(null,null,imported([{appid:262060,playtime_forever:10}],anchors,draft=>{
   const row=draft.get(262060);row.owned='no';row.source.owned={kind:'self_report',user_modified:true};
  }));
  const state=s.read(c.credential),row=state.activity_setup.library_snapshot[0];assert(row.steam_observation.owned_listed);
  assert.equal(row.owned,'no');assert.deepEqual(state.candidate_context.excluded_appids,anchors);
 }
});
test('valid owned=yes self-report excludes without requiring Steam and without assuming played',async()=>{
 const s=web(),c=await s.create(null,null,manual([],[self(262060,'yes','unknown')]));
 assert.deepEqual(s.read(c.credential).candidate_context.excluded_appids,[262060]);
 assert.equal(s.read(c.credential).activity_setup.library_snapshot[0].played,'unknown');
});
test('G/H: multiple sources remain; empty activity groups hidden; all empty groups omit B-Choice',async()=>{
 const s=web(),c=await s.create(null,null,imported([{appid:262060,playtime_forever:1},{appid:250900,playtime_forever:1}],[262060,250900]));
 assert(c.view.question.options.some(o=>o.source_appids?.includes(250900)));assert(c.view.question.options.some(o=>o.source_appids?.includes(262060)));
 const d=await s.create(null,null,imported([262060,590380,1102190].map(appid=>({appid,playtime_forever:1})),[262060]));
 assert(!d.view.question.options.some(o=>['positions@1','expedition@1'].includes(o.value)));
 assert.deepEqual(d.view.question.options.find(o=>o.value==='turncombat@1').target_appids,[646570]);
 const e=await s.create(null,null,imported([262060,590380,1102190,646570].map(appid=>({appid,playtime_forever:1})),[262060]));
 assert.notEqual(e.view.question.kind,'activity_group');
});
for(const [value,count]of [['like',6],['avoid',2],['unknown',6]])test('I: one ITB candidate '+value+' preserves Fine optional exploration and termination',async()=>{
 const s=web(),c=await s.create(null,null,imported(all.filter(id=>id!==590380).map(appid=>({appid,playtime_forever:0}))));
 const view=await finish(s,c,value);assert.equal(view.questions_presented,count);assert.equal(view.phase,'results');
 assert.equal(s.read(c.credential).candidate_context.candidate_appids.length,1);
});
test('J: zero candidates finish with zero questions, zero cards and service-only feedback',async()=>{
 const s=web(),c=await s.create(null,null,imported(all.map(appid=>({appid,playtime_forever:0}))));
 assert.equal(c.view.phase,'results');assert.equal(c.view.questions_presented,0);assert.equal(c.view.supported_count,0);
 assert.deepEqual(c.view.feedback_games,[]);assert.deepEqual(excludedCards(c.view),[]);
 const done=await s.mutate(c.credential,'feedback',{revision:c.view.revision,result_id:c.view.result_id,submission_id:'candidate-zero-feedback',games:[],service:{}});
 assert.equal(done.phase,'complete');assert.equal(done.result_id,c.view.result_id);
});
test('K: no exclusions preserve full-catalog planner with no setter, same questions/raw judgments/results as legacy',async()=>{
 const a=web(),b=web({candidatePolicy:null}),x=await a.create(),y=await b.create();let left=x.view,right=y.view;
 while(left.phase==='questions') {
  const pa=await a.restore(a.read(x.credential)),pb=await b.restore(b.read(y.credential));
  assert.equal(pa.planner.visibleAppids,null);assert.deepEqual(pa.planner.plan().next_question,pb.planner.plan().next_question);
  assert.deepEqual(pa.planner.report().games,pb.planner.report().games);
  const option=left.question.options.find(o=>o.value==='like')??left.question.options.find(o=>!o.disabled);
  left=await a.mutate(x.credential,'answer',{revision:left.revision,question_id:left.question.id,value:option.value});
  right=await b.mutate(y.credential,'answer',{revision:right.revision,question_id:right.question.id,value:option.value});
 }
 assert.deepEqual(left.results,right.results);assert.deepEqual(left.feedback_games,right.feedback_games);
});
test('L: restricted multi-slot orientation continues without extra exposure; edits/skips and restart preserve budget',async()=>{
 const s=web(),c=await s.create(null,null,imported(all.filter(id=>![250900,590380].includes(id)).map(appid=>({appid,playtime_forever:0}))));
 let view=c.view;let guard=0;
 while(s.read(c.credential).events.find(e=>e.id===s.read(c.credential).current)?.task.key!=='experience:E_ORIENTATION@1') {
  assert(++guard<15);const option=view.question.options.find(o=>o.value==='like')??view.question.options.find(o=>!o.disabled);
  view=await s.mutate(c.credential,'answer',{revision:view.revision,question_id:view.question.id,value:option.value});
 }
 const first=view.question.id,count=view.questions_presented;
 view=await s.mutate(c.credential,'answer',{revision:view.revision,question_id:first,value:'like'});
 assert.equal(view.questions_presented,count);assert.notEqual(view.question.id,first);
 view=await s.mutate(c.credential,'answer',{revision:view.revision,question_id:view.question.id,value:null});
 view=await s.mutate(c.credential,'edit',{revision:view.revision,question_id:first,value:'neutral'});
 assert(view.questions_presented<=12);assert.deepEqual(await web({root:s.root}).get(c.credential),view);
 const only=web(),one=await only.create(null,null,imported(all.filter(id=>id!==590380).map(appid=>({appid,playtime_forever:0}))));
 const plan=(await only.restore(only.read(one.credential))).planner.plan();
 assert.deepEqual(plan.candidates.find(t=>t.question.id==='E_ORIENTATION').question.targets.map(t=>t.facet_id),['Q04_b']);
});
test('M: explicit activity scope intersects N, and restore_game cannot restore owned/reference exclusions',async()=>{
 const s=web({activityScopeTesting:true}),c=await s.create(null,null,imported([{appid:262060,playtime_forever:1}],[262060]));
 const mutate=async(action,extra)=>{
  const state=s.read(c.credential),body={attempt_id:state.attempt_id,revision:state.revision,registry_fingerprint:state.activity_setup.registry_fingerprint,action,...extra};
  const preview=await s.previewActivityScope(c.credential,body);return s.applyActivityScope(c.credential,{...body,preview_id:preview.preview_id});
 };
 await mutate('apply',{group_key:'positions@1'});await mutate('restore_game',{appid:262060});
 const state=s.read(c.credential),pilot=await s.restore(state);assert(!pilot.planner.visibleAppids.has(262060));
 const view=await s.mutate(c.credential,'recommend',{revision:state.revision});assert(!excludedCards(view).includes(262060));
 assert(!view.exposed_appids.includes(262060));assert.deepEqual(await web({root:s.root,activityScopeTesting:true}).get(c.credential),view);
});
test('N: displayed supported/exposed/feedback are fixed to N and reject excluded feedback',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060]));const view=await finish(s,c),state=s.read(c.credential);
 assert.equal(view.supported_count,view.results.main.length+view.results.more_supported.length);
 assert.deepEqual(view.exposed_appids,[...view.results.main,...view.results.more_supported,...view.results.conditional].map(g=>g.appid));
 assert.deepEqual(view.feedback_games.map(g=>g.appid),view.exposed_appids);
 await assert.rejects(s.mutate(c.credential,'feedback',{revision:view.revision,result_id:view.result_id,submission_id:'excluded-feedback-test',games:[{appid:262060}],service:{}}),{status:400});
 assert.equal(s.read(c.credential).result_id,state.result_id);
});
test('O: restart/default rollback preserves fixed candidate context and result; tampering never rewrites a result',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060]));let state=s.read(c.credential);
 const file=join(s.root,state.id,'web-state.json'),initialBytes=readFileSync(file,'utf8');
 const reboot=web({root:s.root,defaultReleaseId:'reviewed-ten-v1',candidatePolicy:null});
 assert.deepEqual(await reboot.get(c.credential),c.view);assert.equal(readFileSync(file,'utf8'),initialBytes);
 const view=await finish(reboot,c),bytes=readFileSync(file,'utf8'),original=JSON.parse(bytes);
 for(const change of [s=>s.candidate_context.candidate_appids.push(262060),s=>s.candidate_context.excluded[0].reasons=[],
   s=>delete s.candidate_context,s=>s.candidate_policy='unknown-policy/1',s=>s.candidate_context.reference_input_sha256='0'.repeat(64)]) {
  const changed=structuredClone(original);change(changed);writeFileSync(file,JSON.stringify(changed));
  await assert.rejects(reboot.get(c.credential),{code:'candidate_context_changed'});
 }
 for(const change of [s=>s.exposed_appids.push(262060),s=>s.result_id=randomUUID(),s=>s.result_integrity.card_appids.main.reverse()]) {
  const changed=structuredClone(original);change(changed);writeFileSync(file,JSON.stringify(changed));
  await assert.rejects(reboot.get(c.credential),{code:'activity_result_changed'});
 }
 writeFileSync(file,bytes);assert.deepEqual(await web({root:s.root}).get(c.credential),view);assert.equal(readFileSync(file,'utf8'),bytes);
});
test('P: pre-change ten/thirteen v1/v2 ongoing snapshots and frozen results replay byte-for-byte',async()=>{
 for(const release of ['reviewed-ten-v1','reviewed-thirteen-v1'])for(const version of [1,2]) {
  const fixture=JSON.parse(readFileSync(new URL(`../../candidate-policy-2026-12-01/verification/legacy-${release}-${version}.json`,import.meta.url),'utf8'));
  const root=mkdtempSync(join(tmpdir(),'candidate-portable-legacy-'));mkdirSync(join(root,fixture.initial.id));
  writeFileSync(join(root,fixture.initial.id,'web-state.json'),fixture.state_bytes);
  const s=web({root});assert.deepEqual(await s.get(fixture.credential),fixture.view);
  const state=s.read(fixture.credential);assert.equal(createHash('sha256').update(readFileSync(join(s.root,state.id,'web-state.json'))).digest('hex'),fixture.state_sha256);
  const pilot=await s.restore(fixture.initial);assert.equal(pilot.candidateContext,undefined);assert.equal(pilot.planner.visibleAppids,null);
  assert.deepEqual(s.view(fixture.initial,pilot),fixture.initial_view);
 }
});
test('Q: scope does not change raw engine judgments for identical internal responses',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060])),pilot=await s.restore(s.read(c.credential));
 const before=pilot.planner.report();pilot.planner.setQuestionScope([]);assert.deepEqual(pilot.planner.report(),before);
 assert(candidateAppids(pilot).includes(590380));assert(!candidateAppids(pilot).includes(262060));
 assert(!pilotSnapshot(pilot,{visibleAppids:all}).recommendation_list.visible_appids.includes(262060));
 const old=await createPilot({synthetic:true,release:catalog,referenceInput:manual([262060]).reference_input});
 for(const p of [pilot,old]) {
  const q=p.planner.resolve(p.planner.registry.questions.find(q=>q.id==='E_TURN'));
  answerTarget(p,{kind:'experience',key:'experience:E_TURN@1',question:q},q.targets[0],'like');
  p.planner.answerCore(p.planner.report().games.find(g=>g.appid===590380).core_experience_question,'like');
 }
 assert.deepEqual(pilot.planner.report().games,old.planner.report().games);
});
test('HTTP clients cannot supply policy, candidate membership or exclusion reasons',async t=>{
 const server=createWebServer({sessions:web()});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const origin=`http://localhost:${server.address().port}`;
 for(const body of [{candidate_context:{candidate_appids:all}},{candidate_policy:null},{candidate_appids:[262060]},{excluded:[]},
  {reference_input:{...manual([262060]).reference_input,candidate_appids:all}}]) {
  const response=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Recommend-Request':'1'},body:JSON.stringify(body)});
  assert.equal(response.status,400);
 }
});
