// Generate and seal inputs before any oracle report or question route runs.
import {readFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {loadRelease,here,root,read,save,hash,pilotFor} from './shared.mjs';
import {createPilot} from '../user-test/session.mjs';
import {loadExperienceQuestions,slotKey} from '../experience-questions.mjs';
const already=existsSync(new URL('freeze.json',here));assert(!already,'Already frozen. Do not refreeze after outcomes.');
const release=await loadRelease(),input=JSON.parse(readFileSync(new URL('../feature-discovery-design-2026-12-03/comparison-input.json',here),'utf8'));
const groups=JSON.parse(readFileSync(new URL('../development-expansion-stage3-2026-12-02/inputs/activity-registry.json',here),'utf8')).groups;
const p=await createPilot({synthetic:true,release}),defs=loadExperienceQuestions(release.input.bank,{version:2}).questions;
const questions=defs.map(d=>p.planner.resolve(d)),ids=input.games.map(g=>g.appid),protocol=read('protocol.json');
const bindings=questions.flatMap(q=>q.bindings.map(b=>({question:q.id,slot:b.target,appid:b.appid,
 confirmed:b.usable&&b.dimensions.every(d=>d.status==='confirmed')&&(!b.source_status||b.source_status==='confirmed'),
 scoreable:Boolean(input.definitions.questionKeys[q.id]||q.id.startsWith('E_X')),
 control:b.dimensions.some(d=>['D1','D2'].includes(d.dimension)),usable:b.usable})));
const configs=[
 {id:'R0',refs:[],owned:[],primary:'realtime_combat',novel:'turncombat'},
 {id:'R1',refs:[262060],owned:[],primary:'expedition',novel:'waves'},
 {id:'R2',refs:[881100],owned:[],primary:'physical_environment',novel:'turncombat'},
 {id:'R3',refs:[1942280],owned:[],primary:'waves',novel:'positions'},
 {id:'R4',refs:[590380],owned:[],primary:'positions',novel:'realtime_combat'},
 {id:'R5',refs:[250900,881100],owned:[],primary:'realtime_dungeon',novel:'turncombat'},
 {id:'R6',refs:[262060,250900],owned:[],primary:'expedition',novel:'waves'},
 {id:'R7',refs:[262060,250900],owned:ids.slice(0,18),primary:'expedition',novel:'waves'}
].map(c=>({...c,N:ids.filter(id=>!c.refs.includes(id)&&!c.owned.includes(id))}));
for(const c of configs){const trial=await pilotFor(release,c),task=trial.planner.plan().next_question;c.activity_options=task?.kind==='activity_group'?task.question.options.filter(o=>!o.disabled).map(o=>o.value):[];assert.equal(trial.planner.exposureCount(),0);}
save('public-inputs.json',{holdout_overlap:'not_checked',release:release.receipt,configs});
save('public-context.json',{input,groups,bindings,questions:questions.map(q=>({id:q.id,version:q.version,mode:q.mode,targets:q.targets,answer_codes:q.answer_codes}))});
const u=key=>parseInt(hash(protocol.fixture_seed+'/'+key).slice(0,8),16)/0x100000000;
const rating=(v,cuts)=>v<cuts[0]?'like':v<cuts[1]?'avoid':v<cuts[2]?'neutral':'unknown';
const members=id=>groups.filter(g=>g.members.some(m=>m.appid===id)).map(g=>g.id);
const dedicated=questions.filter(q=>q.id.startsWith('E_X')).map(q=>({q,appid:q.bindings[0].appid,slot:slotKey(q.targets[0])}));
const profiles=[];
for(const config of configs)for(const pattern of protocol.patterns){
 const base=config.id+'/'+pattern,focus=pattern==='novel'?config.novel:pattern==='mixed'?'no_focus':pattern==='uncertain'?'unknown':config.primary;
 const slots={},core={};
 for(const q of questions)for(const t of q.targets){
  const slot=slotKey(t),key=base+'/slot/'+slot;
  if(q.mode==='single_choice')continue;
  const linked=q.bindings.filter(b=>b.target===slot&&b.usable),related=linked.some(b=>members(b.appid).includes(pattern==='novel'?config.novel:config.primary));
  const cuts=pattern==='uncertain'?[.15,.25,.35]:pattern==='mixed'?[.44,.82,.94]:pattern==='novel'?[.75,.86,.95]:related?[.85,.91,.97]:[.55,.78,.93];
  slots[slot]=rating(u(key),cuts);
 }
 for(const g of input.games){const related=members(g.appid).includes(pattern==='novel'?config.novel:config.primary);
  const cuts=pattern==='uncertain'?[.12,.22,.30]:pattern==='mixed'?[.45,.83,.93]:pattern==='novel'?related?[.90,.96,.98]:[.58,.80,.93]:related?[.90,.95,.98]:[.32,.76,.91];
  core[g.appid]=config.refs.includes(g.appid)?'like':rating(u(base+'/core/'+g.appid),cuts);
 }
 // Orthogonal crossing, not selected targets: hash-order all dedicated controls;
 // two full 2x2 core/control blocks per 30-game K1 profile. Independent of feature ranks.
 const order=[...dedicated].sort((a,b)=>hash(base+'/cross/'+a.appid).localeCompare(hash(base+'/cross/'+b.appid)));
 const pairs=[['like','like'],['like','avoid'],['avoid','like'],['avoid','avoid']];
 const crossing=order.slice(0,8).map((d,i)=>{const [c,v]=pairs[i%4];core[d.appid]=c;slots[d.slot]=v;return {appid:d.appid,slot:d.slot,core:c,control:v};});
 for(const q of questions.filter(q=>q.mode==='single_choice'))for(const t of q.targets){
  const beat=slots['Q02/Q02_c'];slots[slotKey(t)]=beat==='avoid'?'avoid_beat_input':beat==='unknown'?'uncertain':pattern==='mixed'?'interested_but_difficult':'comfortable_and_interested';
 }
 const desired=focus==='no_focus'||focus==='unknown'?focus:focus+'@'+groups.find(g=>g.id===focus).version;
 const activity=config.activity_options.includes(desired)?desired:'no_focus';
 for(const knowledge of protocol.knowledge){
  const id=base+'/'+knowledge,answers=knowledge==='K0'?Object.fromEntries(ids.map(id=>[id,'unknown'])):core;
  const profile={id,config_id:config.id,pattern,knowledge,activity_answer:activity,slots:structuredClone(slots),core:structuredClone(answers),crossing:knowledge==='K1'?crossing:[],
   synthetic:true,note:'Hypothetical expected preferences, not real user observations or satisfaction. ID/pattern/whole table never passed to selector.'};
  assert.equal(Object.keys(profile.core).length,30);assert.equal(Object.keys(profile.slots).length,new Set(questions.flatMap(q=>q.targets.map(slotKey))).size);
  profiles.push(profile);
 }
}
assert.equal(profiles.length,64);save('responses.json',{schema:'frozen-synthetic-response-tables/1',generator:'prepare.mjs',seed:protocol.fixture_seed,profiles});
save('response-generation.json',{rules:{related:'primary reviewed group core-like probability .90, otherwise .32; relevant shared slots .85 otherwise .55',novel:'different declared group core .90 otherwise .58; shared slots .75',mixed:'core like .45 avoid .38 neutral .10 unknown .07; shared slots .44/.38/.12/.06',uncertain:'core .12/.10/.08/.70; slots .15/.10/.10/.65',crossing:'two hash-ordered 2x2 core/dedicated-control blocks override 8 games per K1 table; independent of rank and never passed to selector',K0:'same slots and activity, all core unknown',choice:'existing beat compatibility codes consistent with shared beat avoid/unknown',scope:'no answers for retired legacy information facets; full table covers all current registry semantic targets and 30 core records'},configs:configs.map(c=>({id:c.id,primary:c.primary,novel:c.novel,N:c.N.length})),profiles:profiles.map(p=>({id:p.id,core_counts:Object.fromEntries(['like','avoid','neutral','unknown'].map(v=>[v,Object.values(p.core).filter(x=>x===v).length])),slot_counts:Object.fromEntries(['like','avoid','neutral','unknown'].map(v=>[v,Object.values(p.slots).filter(x=>x===v).length])),crossing:p.crossing}))});
// Preserve existing pins, and all code dependencies reached by static local imports.
const previous=JSON.parse(readFileSync(new URL('../feature-discovery-design-2026-12-03/freeze.json',here),'utf8'));
const pins=new Set(Object.keys(previous.source_files));
for(const n of ['definitions.mjs','prepare.mjs','diagnose.mjs','comparison-input.json','freeze.json','POLICIES.md','FOLLOWUP-EXPERIMENT.md','REPORT.md'])pins.add('recommender-mvp/feature-discovery-design-2026-12-03/'+n);
const files=['shared.mjs','selector.mjs','protocol.json','IMPLEMENTATION.md','prepare.mjs','runner.mjs','evaluate.mjs','verify.mjs','public-inputs.json','public-context.json','responses.json','response-generation.json'];
const visited=new Set();function imports(url){const path=fileURL(url);if(visited.has(path))return;visited.add(path);assert(!/holdout|validation.?20/i.test(path));const source=readFileSync(url,'utf8');for(const m of source.matchAll(/(?:from\s*|import\s*)['"]([^'"]+\.mjs)['"]/g)){if(!m[1].startsWith('.'))continue;const next=new URL(m[1],url),rel=fileURL(next).replace(fileURL(root),'').replaceAll('\\','/');if(!rel.startsWith('recommender-mvp/feature-discovery-trial-2026-12-03/'))pins.add(rel);imports(next);}}
function fileURL(u){return decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/,'$1');}
for(const file of files.filter(n=>n.endsWith('.mjs')))imports(new URL(file,here));
const source_files=Object.fromEntries([...pins].sort().map(p=>[p,hash(readFileSync(new URL(p,root)))]));
save('freeze.json',{schema:'sealed-trial/1',at:new Date().toISOString(),before:'any oracle report or 256-route execution',holdout_overlap:'not_checked',files:Object.fromEntries(files.map(p=>[p,hash(readFileSync(new URL(p,here)))])),source_files});
console.log(JSON.stringify({profiles:profiles.length,configs:configs.length,arms:4,planned_routes:256,pinned_sources:pins.size,slots_per_profile:Object.keys(profiles[0].slots).length,freeze_sha256:hash(readFileSync(new URL('freeze.json',here)))}));
