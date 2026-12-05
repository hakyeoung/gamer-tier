// Explicit development inputs only. No directory traversal or dataset discovery.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=new URL('../../',import.meta.url), here=new URL('./',import.meta.url);
const accessed=new Map(),sha=b=>createHash('sha256').update(b).digest('hex');
function read(p){const b=readFileSync(new URL(p,root));accessed.set(p,sha(b));return b;}
const json=p=>JSON.parse(read(p).toString('utf8').replace(/^\uFEFF/,''));
const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
const release=json('recommender-mvp/development-expansion-stage3-2026-12-02/release.json');
const approved=json('roguelike-dataset/data-store/experiments/development_input.json').games;
assert.equal(approved.length,30);assert.deepEqual(new Set(approved.map(g=>g.game_id)),new Set(release.appids));
const manifest=json(release.base.reviewed_features.document),base=json(manifest.base.document);
const games=new Map(base.games.filter(g=>release.appids.includes(g.appid)).map(g=>[g.appid,structuredClone(g)]));
const sources=new Map([...games.values()].map(g=>[g.appid,Object.fromEntries(Object.keys(g.dimensions).map(d=>[d,manifest.base.document]))]));
for(const r of manifest.reviews){
 assert(release.appids.includes(r.appid));
 const packet=json(r.packet.document),g=packet.games.find(g=>g.appid===r.appid);assert(g);
 for(const d of r.dimensions){games.get(r.appid).dimensions[d]=g.dimensions[d];sources.get(r.appid)[d]=r.packet.document;}
 read(r.review.document);
}
for(const a of release.expansion.additions){
 assert(release.appids.includes(a.appid));
 const bytes=read(a.features.document);assert.equal(sha(bytes),a.features.sha256);
 const g=JSON.parse(bytes).games.find(g=>g.appid===a.appid);assert(g);games.set(g.appid,g);
 sources.set(g.appid,Object.fromEntries(Object.keys(g.dimensions).map(d=>[d,a.features.document])));read(a.mapping.document);
}
assert.equal(games.size,30);assert.deepEqual(new Set(games.keys()),new Set(release.appids));
for(const p of [release.base.catalog.document,release.base.bank.document,release.groups.document,release.expansion.control_questions.document,...release.question_inputs.map(x=>x.document),
 'recommender-mvp/catalog-releases/index.json','recommender-mvp/catalog-releases.mjs',
 'recommender-mvp/development-expansion-stage1-2026-12-01/REPORT.md',
 'recommender-mvp/development-expansion-stage1-2026-12-01/EXPERIENCE-MATRIX.md',
 'recommender-mvp/development-expansion-stage2-2026-12-01/REPORT.md',
 'recommender-mvp/development-expansion-stage2-2026-12-01/EXPERIENCE-MATRIX.md',
 'recommender-mvp/development-expansion-stage2-2026-12-01/EXPERIENCE-QUESTIONS.md',
 'recommender-mvp/development-expansion-stage3-2026-12-02/REPORT.md',
 'recommender-mvp/development-expansion-stage3-2026-12-02/review.json',
 'recommender-mvp/anchor-reasons-study-2026-12-02/REPORT.md',
 'recommender-mvp/anchor-reasons-study-2026-12-02/PATHS.md'])read(p);
const history=json('recommender-mvp/development-expansion-stage2-2026-12-01/evidence/experience-matrix.json');
const profiles=json('recommender-mvp/anchor-reasons-study-2026-12-02/profiles.json');
const sessions=json('recommender-mvp/anchor-reasons-study-2026-12-02/sessions.json');
save('source-snapshot.json',{method:'local_reviewed_documents_only',date:'2026-12-03',release:release.id,holdout_overlap:'not_checked',
 games:release.appids.map(id=>({...games.get(id),dimension_documents:sources.get(id)}))});
save('baseline-matrix.json',history);
save('prior-session-audit.json',{profiles_read:profiles.length,session_count:sessions.results.length,holdout_overlap:'not_checked',
 sessions:sessions.results.map(s=>({name:s.name,anchor:s.anchor,person:s.person,strategy:s.strategy,candidate_count:s.candidates.length,
 question_count:s.steps.length,questions:s.steps.map((q,i)=>({position:i+1,key:q.key,answers:q.answers,bindings:q.bindings,core:q.core}))})),
 interpretation:'Historical observations, not newly executed recommendation experiments.'});
save('source-integrity.json',{holdout_overlap:'not_checked',approved_ids:release.appids,files:[...accessed].map(([document,sha256])=>({document,sha256})),
 limit:'Only exact development input references and named study files; no directory traversal, holdout comparison, or actual user-session access.'});
console.log(JSON.stringify({games:[...games.values()].map(g=>[g.appid,g.name]),source_files:accessed.size,prior_sessions:sessions.results.length}));
