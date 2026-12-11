import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogReleases } from '../../catalog-releases.mjs';
import { createPilot } from '../../user-test/session.mjs';
import { WebSessions } from '../service.mjs';
import { questionMediaFor, questionMediaRegistry, validateQuestionMediaRegistry, validQuestionMediaSnapshot } from '../question-media.mjs';
import { questionPresentation } from '../question-presentation.mjs';
const release=await new CatalogReleases().load('reviewed-thirteen-v1');
const pilot=()=>createPilot({release,synthetic:true});
test('explicitly approved twelve cores and three controls resolve without changing the question or required text',async()=>{
 const p=await pilot(),registry=questionMediaRegistry();assert.equal(registry.links.length,15);assert.equal(registry.videos.length,13);
 const tasks=p.planner.plan().candidates.filter(t=>['core_experience','experience'].includes(t.kind));let connected=0;
 for(const task of tasks) {
  const before=structuredClone(task),copy=questionPresentation(task),h=questionMediaFor(task);
  if(h){connected++;assert.equal(h.schema_version,'question-media/1');assert(h.media[0].scenes[0].start>0);assert(['A','B'].includes(h.assessment));}
  else if(task.kind==='core_experience')assert.equal(task.question.appid,250900);
  else assert(!task.question.id.startsWith('E_X13_'));
  assert.deepEqual(task,before);assert.deepEqual(questionPresentation(task),copy);
 }
 assert.equal(connected,15);assert.equal(questionMediaFor({kind:'activity_group',question:{}}),null);
});
test('wrong question version, target, AppID, core evidence or unconfirmed facts never inherit another media binding',async()=>{
 const p=await pilot(),tasks=p.planner.plan().candidates;
 const control=tasks.find(t=>t.question.id==='E_X13_RQ_AIM');
 for(const mutate of [q=>q.version++,q=>q.appid=588650,q=>q.targets[0].facet_id='other',q=>q.bindings[0].dimensions[0].evidence_ref='other',q=>q.bindings[0].source_status='unknown',q=>q.bindings[0].usable=false]) {
  const t=structuredClone(control);mutate(t.question);assert.equal(questionMediaFor(t),null);
 }
 const core=tasks.find(t=>t.kind==='core_experience'&&t.question.appid===881100);
 for(const mutate of [q=>q.appid=250900,q=>q.evidence_ref='other',q=>q.context[0].status='partial']) {
  const t=structuredClone(core);mutate(t.question);assert.equal(questionMediaFor(t),null);
 }
});
test('runtime packet contains only approved source/scene links, bounded observed playback ranges and separate control lists',()=>{
 const r=questionMediaRegistry(),review=JSON.parse(readFileSync(new URL('../../video-review-2026-11-30/video-candidates.json',import.meta.url)));
 for(const l of r.links) {
  const allowed=review.question_links.find(q=>q.question_id===l.question_id);
  assert(l.scenes.every(s=>allowed.scene_ids.includes(s.id)));
  assert(l.scenes.every(s=>!['noita-slots-65','noita-slots-70','noita-slots-80','hof-trap'].includes(s.id)));
 }
 assert(!r.videos.some(v=>[257068272,256826357,256805947,256792970].includes(v.legacy_movie_id)));
 assert(r.links.filter(l=>l.appid===646570).every(l=>l.scenes.every(s=>s.end<45)));
 const dc=r.links.filter(l=>l.appid===588650);assert.equal(dc.length,2);assert.notDeepEqual(dc[0].scenes,dc[1].scenes);
 for(const change of [r=>r.links[0].scenes[0].end=9999,r=>r.videos[0].appid=250900,r=>r.links.push(r.links[0])]){
  const bad=structuredClone(r);change(bad);assert.throws(()=>validateQuestionMediaRegistry(bad));
 }
});
test('new exposure freezes its media mapping and restart/history reuse the stored scenes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'question-media-saved-')),web=new WebSessions({root,synthetic:true});
 const {credential,view}=await web.create(),state=web.read(credential),event=state.events.find(e=>e.id===view.question.id);
 assert(event.question_media);assert(validQuestionMediaSnapshot(event.question_media,event.task,event.index));
 assert.deepEqual(event.question_media.gameplay_help,view.question.gameplay_help);
 event.question_media.gameplay_help.media[0].scenes[0].label='노출 당시 장면 이름';
 event.question_media.gameplay_help.mapping_version='previous-presentation-release/1';
 web.save(join(root,state.id),'web-state.json',state);
 const restarted=new WebSessions({root,synthetic:true}),same=await restarted.get(credential);
 assert.equal(same.question.gameplay_help.media[0].scenes[0].label,'노출 당시 장면 이름');assert.equal(same.questions_presented,view.questions_presented);
 const next=await restarted.mutate(credential,'answer',{revision:same.revision,question_id:same.question.id,value:'like'});
 assert.deepEqual(next.history[0].gameplay_help,same.question.gameplay_help);
});
test('legacy exposure remains on historical media, unknown stored versions fail and frozen results detect media tampering',async()=>{
 const root=mkdtempSync(join(tmpdir(),'question-media-legacy-')),web=new WebSessions({root,synthetic:true});
 const {credential,view}=await web.create(),state=web.read(credential),event=state.events.find(e=>e.id===view.question.id);
 const legacy={...structuredClone(state),events:[],current:null};
 const legacyPilot=await web.restore(legacy);
 const noitaTask=legacyPilot.planner.plan().candidates.find(t=>t.kind==='core_experience'&&t.question.appid===881100);
 web.present(legacy,legacyPilot,noitaTask,0);delete legacy.events[0].question_media;
 const restored=web.view(legacy,await web.restore(legacy));
 assert.deepEqual(restored.question.gameplay_help.media[0].scenes.map(s=>s.start),[0,1,35.5,65,70,80]);
 const invalid=structuredClone(state);invalid.events[0].question_media.schema_version='unknown/2';await assert.rejects(web.restore(invalid),{code:'question_media_changed'});
 const result=await web.mutate(credential,'recommend',{revision:view.revision});assert(result.result_id);
 const file=join(root,state.id,'web-state.json'),saved=JSON.parse(readFileSync(file,'utf8'));
 saved.events[0].question_media.gameplay_help.media[0].scenes[0].label='tampered';writeFileSync(file,JSON.stringify(saved));
 await assert.rejects(web.get(credential),{code:'activity_result_changed'});
});
