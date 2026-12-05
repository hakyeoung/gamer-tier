import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {CatalogReleases} from '../../catalog-releases.mjs';
import {WebSessions} from '../service.mjs';
import {ReferenceExamples,REFERENCE_RESULT_CONTRACT} from '../reference-examples.mjs';
import {questionPresentation} from '../question-presentation.mjs';
import {normalizeSteamGames} from '../steam-import.mjs';
import {setReferenceSelected,referenceInputFromDraft} from '../public/reference-selection.mjs';
import {pilotSnapshot} from '../../user-test/session.mjs';
const release=await new CatalogReleases().load('reviewed-thirteen-v1');
class Cached extends CatalogReleases {async load(id){return id===release.receipt.id?release:super.load(id);}}
const registry=new ReferenceExamples(),ctx=registry.currentContext(),all=release.features.games.map(g=>g.appid);
const comparisons=[],sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const web=options=>new WebSessions({root:mkdtempSync(join(tmpdir(),'reference-cues-')),synthetic:true,releases:new Cached(),...options});
const self=(appid,owned='unknown')=>({appid,owned,played:'yes',source:{owned:{kind:'self_report',user_modified:false},played:{kind:'self_report',user_modified:false}}});
const manual=(anchors,rows=anchors.map(id=>self(id)))=>({reference_input:{version:2,anchor_selection:'enjoyed_played/1',anchors,library_snapshot:rows}});
function imported(rows,anchors){
 const observations=normalizeSteamGames({response:{games:rows,game_count:rows.length}},all,'2026-12-01T00:00:00Z').observations;
 const draft=new Map(observations.map(r=>[r.appid,structuredClone(r)]));for(const id of anchors)setReferenceSelected(draft,id,true);
 return {reference_input:referenceInputFromDraft(draft),steamImport:{schema_version:'steam-import-snapshot/1',import_id:randomUUID(),catalog_release:release.receipt,
  observed_at:'2026-12-01T00:00:00Z',observations},preparationReceipt:release.receipt};
}
const shown=s=>s.events.find(e=>e.type==='present'&&e.id===s.current);
async function answer(s,c,view,value){return s.mutate(c.credential,'answer',{revision:view.revision,question_id:view.question.id,value});}
const option=v=>v.question.options.find(o=>!o.disabled&&o.value==='positions@1')??v.question.options.find(o=>!o.disabled&&o.value==='like')??v.question.options.find(o=>!o.disabled);
async function until(s,c,id){let v=await s.get(c.credential);for(let i=0;i<35;i++){
 if(v.phase!=='questions'||shown(s.read(c.credential)).task.question.id===id)return v;
 v=await answer(s,c,v,option(v).value);
}throw Error('question not reached');}
async function finish(s,c){let v=await s.get(c.credential);for(let i=0;i<35&&v.phase==='questions';i++)v=await answer(s,c,v,option(v).value);assert.equal(v.phase,'results');return v;}
async function taskFor(s,c,id){const p=await s.restore(s.read(c.credential));return {pilot:p,task:p.planner.plan().candidates.find(t=>t.question.id===id)};}

test('A/C: Steam and manual DD reference cue follows Fine; DD remains outside bindings and candidates',async()=>{
 for(const input of [manual([262060]),imported([{appid:262060,playtime_forever:500}],[262060])]){
  const s=web(),c=await s.create(null,null,input),v=await until(s,c,'E_TURN'),state=s.read(c.credential),e=shown(state);
  assert.equal(e.task.question.id,'E_TURN');assert.equal(v.question.presentation.reference_example.appid,262060);
  assert(!state.candidate_context.candidate_appids.includes(262060));assert(e.task.question.bindings.every(b=>b.appid!==262060));
  assert.equal(v.question.gameplay_help,null);assert.equal(v.question.question_scope.game_specific,false);
  assert.deepEqual(v.question.options.map(o=>o.value),['like','avoid','neutral','unknown']);
  const base=questionPresentation(e.task,e.index),copy=structuredClone(v.question.presentation);delete copy.reference_example;assert.deepEqual(copy,base);
  const p=await s.restore(state);assert.equal(p.session.coreExperienceAnswers?.size??0,0);
 }
});
test('B: ownership and positive, zero, missing playtime without R never produce a DD example',async()=>{
 for(const minutes of [500,0,undefined]){
  const s=web(),c=await s.create(null,null,imported([{appid:262060,...(minutes===undefined?{}:{playtime_forever:minutes})}],[]));
  const {pilot,task}=await taskFor(s,c,'E_TURN');assert(task);assert.equal(registry.exampleFor(ctx,pilot,task,0),null);
 }
});
test('legacy anchors without enjoyed_played marker never become display sources',async()=>{
 const s=web(),input=manual([262060]);delete input.reference_input.anchor_selection;
 const c=await s.create(null,null,input),{pilot,task}=await taskFor(s,c,'E_TURN');assert.equal(registry.exampleFor(ctx,pilot,task,0),null);
});
test('D: equally reviewed references choose catalog order independent of selection order and playtime',async()=>{
 const expected=all.find(id=>[262060,590380,1102190].includes(id));
 for(const refs of [[262060,590380,1102190],[1102190,262060,590380]]){
  const s=web(),c=await s.create(null,null,imported(refs.map((appid,i)=>({appid,playtime_forever:i===0?999999:1})),refs));
  const {pilot,task}=await taskFor(s,c,'E_TURN');assert(task);assert.equal(registry.exampleFor(ctx,pilot,task,0).appid,expected);
 }
});
test('E/F: partial bindings and different positional mechanisms receive no borrowed cue',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060,646570,881100,250900])),p=await s.restore(s.read(c.credential));
 for(const id of ['E_REDIRECT','E_LIMIT_ACTION','E_X13_MT_PLACEMENT','E_REALTIME','E_MANUAL','E_PATTERN_PREDICTION']){
  const definition=p.planner.registry.questions.find(q=>q.id===id),task={kind:'experience',question:p.planner.resolve(definition)};
  for(let i=0;i<task.question.targets.length;i++)assert.equal(registry.exampleFor(ctx,p,task,i),null,id);
 }
});
test('reviewed cases validate exact evidence, phase, question version and source contract',async()=>{
 const entries=registry.entries(ctx);assert.equal(entries.length,9);
 for(const entry of entries){
  const s=web(),c=await s.create(null,null,manual([entry.appid])),p=await s.restore(s.read(c.credential));
  const definition=p.planner.registry.questions.find(q=>q.id===entry.question_id),q=p.planner.resolve(definition),index=q.semantic_keys.indexOf(entry.semantic_key);
  const actual=registry.exampleFor(ctx,p,{kind:'experience',question:q},index);assert.equal(actual.appid,entry.appid);assert.equal(actual.source_status,'confirmed');
  assert(actual.evidence.every(e=>e.status==='confirmed'));assert.equal(actual.role,'general_expected_preference');
  assert.equal(registry.exampleFor(ctx,p,{kind:'experience',question:{...q,version:999}},index),null);
 }
});
test('G: actual multi-slot orientation has no cue on a, DD cue only on b; skip/edit preserve snapshot and exposure budget',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060],all.filter(id=>![250900,590380].includes(id)).map(id=>self(id,'yes'))));
 let v=await until(s,c,'E_ORIENTATION'),state=s.read(c.credential),e=shown(state);assert.equal(e.task.question.targets[e.index].facet_id,'Q04_a');
 assert.equal(v.question.presentation.reference_example,undefined);const first=v.question.id,count=v.questions_presented;
 v=await answer(s,c,v,'like');assert.equal(v.questions_presented,count);assert.equal(v.question.presentation.reference_example.semantic_key,'Q04/Q04_b');
 const second=structuredClone(shown(s.read(c.credential)));
 v=await answer(s,c,v,null);v=await s.mutate(c.credential,'edit',{revision:v.revision,question_id:second.id,value:'neutral'});
 state=s.read(c.credential);assert.deepEqual(state.events.find(e=>e.id===second.id).presentation,second.presentation);assert(v.questions_presented<=12);
 assert.deepEqual(await web({root:s.root}).get(c.credential),v);
 v=await s.mutate(c.credential,'edit',{revision:v.revision,question_id:first,value:'neutral'});assert(v.questions_presented<=12);
});
test('G: filtered orientation b uses its own slot at index zero, never the removed a',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060],all.filter(id=>id!==590380).map(id=>self(id,'yes'))));
 const {pilot,task}=await taskFor(s,c,'E_ORIENTATION');assert.deepEqual(task.question.targets.map(t=>t.facet_id),['Q04_b']);
 assert.equal(registry.exampleFor(ctx,pilot,task,0).semantic_key,'Q04/Q04_b');
});
test('H: a cue never creates a question when its remaining targets are empty; zero candidates finish immediately',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060],all.map(id=>self(id,'yes'))));
 assert.equal(c.view.phase,'results');assert.equal(c.view.questions_presented,0);assert.deepEqual(c.view.feedback_games,[]);
 assert(!s.read(c.credential).events.some(e=>e.type==='present'));
});
test('I: no-reference plain/manual routes preserve general presentation',async()=>{
 for(const input of [{},manual([])]){
  const s=web(),c=await s.create(null,null,input);await finish(s,c);
  assert(s.read(c.credential).events.filter(e=>e.type==='present').every(e=>!e.presentation?.reference_example));
 }
});

for(const [name,input,response]of [['manual-DD',manual([262060]),'like'],['manual-real-time',manual([1942280,266510]),'neutral'],
 ['plain',{},'avoid'],['Steam-multiple',imported([{appid:262060,playtime_forever:10},{appid:590380,playtime_forever:20}],[262060,590380]),'unknown']])
test('J: display on/off retains Fine priorities, order, profiles, raw decisions, cards and feedback: '+name,async()=>{
 const a=web(),b=web({referenceExamples:null}),x=await a.create(null,null,input),y=await b.create(null,null,input);let va=x.view,vb=y.view,steps=0;const trace=[];
 while(va.phase==='questions'){
  assert(++steps<35);const pa=await a.restore(a.read(x.credential)),pb=await b.restore(b.read(y.credential));
  assert.deepEqual(pa.planner.plan(),pb.planner.plan());assert.deepEqual(shown(a.read(x.credential)).task,shown(b.read(y.credential)).task);
  assert.equal(va.questions_presented,vb.questions_presented);assert.deepEqual(pa.planner.report(),pb.planner.report());
  trace.push({key:shown(a.read(x.credential)).task.key,slot:shown(a.read(x.credential)).task.question.targets?.[shown(a.read(x.credential)).index],
   priority:pa.planner.plan().next_question?.priority??null,example:va.question.presentation?.reference_example?.appid??null});
  const value=va.question.options.find(o=>!o.disabled&&o.value==='positions@1')?.value??va.question.options.find(o=>!o.disabled&&o.value===response)?.value??option(va).value;
  va=await answer(a,x,va,value);vb=await answer(b,y,vb,value);
 }
 const pa=await a.restore(a.read(x.credential)),pb=await b.restore(b.read(y.credential)),clean=p=>{const r=structuredClone(p.session.responseProfile);delete r.id;delete r.source;return r;};
 assert.deepEqual(clean(pa),clean(pb));assert.deepEqual(pa.planner.report(),pb.planner.report());
 assert.deepEqual(va.results,vb.results);assert.deepEqual(va.feedback_games,vb.feedback_games);assert.deepEqual(va.exposed_appids,vb.exposed_appids);
 assert.equal(va.supported_count,vb.supported_count);assert.equal(va.questions_presented,vb.questions_presented);
 assert.deepEqual(pilotSnapshot(pa).recommendation,pilotSnapshot(pb).recommendation);
 assert.notEqual(a.read(x.credential).result_integrity.sha256,b.read(y.credential).result_integrity.sha256);
 comparisons.push({name,trace,equal:{fine_plan:true,question_order:true,exposures:true,response_profile:true,raw_judgments:true,cards_and_order:true,supported_count:true,exposed_appids:true,feedback_targets:true},
  semantic_sha256:{response_profile:sha(clean(pa)),raw_judgments:sha(pa.planner.report()),cards:sha(va.results)},
  questions_presented:va.questions_presented,supported_count:va.supported_count,exposed_appids:va.exposed_appids,
  result_fingerprint_differs:true,actual_past_satisfaction_recorded:false});
 const directory=process.env.REFERENCE_VERIFICATION_DIR??join(process.cwd(),'local/reference-examples-2026-12-01');mkdirSync(directory,{recursive:true});
 writeFileSync(join(directory,'comparison.json'),JSON.stringify({cases:comparisons,real_steam_queries:0,holdout_overlap:'not_checked'},null,2)+'\n');
});
test('K: restart, provider rollback and changed current default recover saved v1 snapshot without resolving a new default',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060])),v=await until(s,c,'E_TURN');
 class FutureDefault extends ReferenceExamples {currentContext(){throw Error('new default must not be consulted on restore');}}
 for(const options of [{referenceExamples:null},{referenceExamples:new FutureDefault()},{candidatePolicy:null,referenceExamples:null}]){
  const reboot=web({root:s.root,...options});assert.deepEqual(await reboot.get(c.credential),v);
 }
});
test('K: mapping context and shown cue tampering fail closed without writing',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060]));await until(s,c,'E_TURN');const state=s.read(c.credential),file=join(s.root,state.id,'web-state.json'),bytes=readFileSync(file,'utf8');
 for(const change of [s=>delete s.reference_presentation,s=>s.reference_presentation.mapping_version=999,s=>s.reference_presentation.mapping_sha256='0'.repeat(64),
  s=>s.reference_presentation.policy_id='unknown',s=>shown(s).presentation.reference_example.appid=590380,s=>shown(s).presentation.reference_example.cue='changed',
  s=>shown(s).presentation.reference_example.semantic_key='Q13/Q13_b',s=>shown(s).presentation.reference_example.evidence=[],s=>delete shown(s).presentation.reference_example]){
  const changed=JSON.parse(bytes);change(changed);const altered=JSON.stringify(changed);writeFileSync(file,altered);
  await assert.rejects(s.get(c.credential),{code:'reference_presentation_changed'});assert.equal(readFileSync(file,'utf8'),altered);
 }writeFileSync(file,bytes);
});
test('K: v3 frozen result protects context, actual shown text, events and identity; restore is read-only',async()=>{
 const s=web(),c=await s.create(null,null,manual([262060])),v=await finish(s,c),state=s.read(c.credential),file=join(s.root,state.id,'web-state.json'),bytes=readFileSync(file,'utf8');
 assert.equal(state.result_contract,REFERENCE_RESULT_CONTRACT);
 for(const change of [s=>s.result_id=randomUUID(),s=>s.events.find(e=>e.presentation?.reference_example).presentation.prompt='changed base text',
  s=>s.result_integrity.sha256='0'.repeat(64)]){
  const changed=JSON.parse(bytes);change(changed);const altered=JSON.stringify(changed);writeFileSync(file,altered);
  await assert.rejects(s.get(c.credential),{code:'activity_result_changed'});assert.equal(readFileSync(file,'utf8'),altered);
 }writeFileSync(file,bytes);assert.deepEqual(await web({root:s.root}).get(c.credential),v);assert.equal(readFileSync(file,'utf8'),bytes);
});
test('K: pre-feature v2 pending displays and frozen results restore unchanged, with no retroactive cues',async()=>{
 for(const kind of ['reference','plain']){
  const fixture=JSON.parse(readFileSync(new URL(`../../reference-examples-2026-12-01/verification/before-${kind}.json`,import.meta.url),'utf8'));
  const root=mkdtempSync(join(tmpdir(),'pre-cue-v2-')),state=JSON.parse(fixture.state_bytes);mkdirSync(join(root,state.id));
  const file=join(root,state.id,'web-state.json');writeFileSync(file,fixture.state_bytes);const s=web({root});
  assert.deepEqual(await s.get(fixture.credential),fixture.final_view);assert.equal(readFileSync(file,'utf8'),fixture.state_bytes);
  const p=await s.restore(fixture.pending);assert.deepEqual(s.view(fixture.pending,p),fixture.pending_view);
  writeFileSync(file,JSON.stringify(fixture.pending));await finish(s,{credential:fixture.credential});
  assert(!s.read(fixture.credential).reference_presentation);assert.equal(s.read(fixture.credential).result_contract,'web-result-integrity/2');
  assert(s.read(fixture.credential).events.filter(e=>e.type==='present').every(e=>!e.presentation?.reference_example));
 }
});
