import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {buildUserTest} from '../deploy/pickle/build-user-test.mjs';
import {reference} from '../../development-expansion-stage2-2026-12-01/experiment.mjs';
const staged=join(mkdtempSync(join(tmpdir(),'presentation-bundle-test-')),'release');await buildUserTest(staged);
const load=name=>import(pathToFileURL(join(staged,'recommender-mvp/web',name)));
const {WebSessions}=await load('service.mjs'),{createWebServer}=await load('server.mjs'),{runtimeReleases}=await load('runtime-releases.mjs'),{OperationalIdentity}=await load('operational-identity.mjs'),{UserStudy}=await load('user-study.mjs'),{exportStudy}=await load('study-export.mjs'),{webConfig}=await load('config.mjs');
const releases=runtimeReleases({userTestDeployment:true}),release=await releases.load('development-thirty-enriched-v1');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
async function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'presentation-study-synthetic-')),sessions=new WebSessions({root:join(root,'sessions'),synthetic:true,analytics:new OperationalIdentity(),releases,defaultReleaseId:release.receipt.id}),study=new UserStudy({sessions,root:join(root,'study'),environment:'synthetic'}),server=createWebServer({sessions,study,rateLimit:10000,creationLimit:1000});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const origin='http://localhost:'+server.address().port;
 const client=()=>{const cookies=new Map();return async(path,body,method=body===undefined?'GET':'POST')=>{const res=await fetch(origin+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json',Origin:origin,'X-Recommend-Request':'1'}),Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; ')},body:body===undefined?undefined:JSON.stringify(body)});for(const raw of res.headers.getSetCookie()){const [k,v]=raw.split(';')[0].split('=');cookies.set(k,v);}return {status:res.status,value:await res.json(),headers:res.headers};};};
 return {root,sessions,study,client,origin};
}
async function recommend(c){let r=await c('/api/session');if(!r.value.game_intro_acknowledged)await c('/api/question-intro',{attempt_id:r.value.attempt_id});const v=r.value;if(v.question)await c('/api/answers',{revision:v.revision,question_id:v.question.id,value:v.question.options.find(o=>o.value==='like')?.value??v.question.options.find(o=>!o.disabled).value});r=await c('/api/session');return (await c('/api/recommendations',{revision:r.value.revision})).value;}
test('test deployment explicitly selects enriched, keeps ordinary defaults and fixed 30 IDs',()=>{assert.equal(webConfig({}).defaultReleaseId,'reviewed-thirteen-v1');assert.throws(()=>webConfig({WEB_USER_TEST:'1'}));assert.equal(webConfig({WEB_USER_TEST:'1',WEB_DEFAULT_RELEASE:release.receipt.id}).defaultReleaseId,release.receipt.id);assert.equal(release.features.games.length,30);assert.equal(release.receipt.fingerprints.question_registry,'020b4cd01129c81e31fec941f65031fefd43db12ea0f46c738f24100da29b6b9');});
test('no-consent recommendation works without study or visitor records',async t=>{const f=await fixture(t),c=f.client();assert.equal((await c('/api/session',{start_id:randomUUID(),study_consent:false})).status,201);const v=await recommend(c);assert.equal(v.phase,'results');assert.equal(v.study.consented,false);assert.deepEqual(readdirSync(join(f.root,'study')),['environment.json']);assert.equal((await c('/api/study/initial',{result_id:v.result_id,submission_id:randomUUID(),games:[],service:{}})).status,400);assert.equal((await c('/api/study/config')).value.enabled,true);});
test('initial and after-omission feedback are separate, optional, idempotent and never change recommendation',async t=>{
 const f=await fixture(t),c=f.client();await c('/api/session',{start_id:randomUUID(),study_consent:true});const v=await recommend(c),id=v.attempt_id,stateFile=join(f.root,'sessions',id,'web-state.json'),original=readFileSync(stateFile,'utf8'),first=v.feedback_games[0];
 const init={result_id:v.result_id,submission_id:randomUUID(),games:first?[{appid:first.appid,interest:'maybe',reason_fit:'partly'}]:[],service:{preferences_expressible:'yes',questions_clear:'yes'}};
 assert.equal((await c('/api/study/omitted',{result_id:v.result_id})).status,409);assert.equal((await c('/api/study/initial',init)).status,200);assert.equal((await c('/api/study/initial',init)).status,200);
 const aux=v.results.needs_review[0]?.appid;if(aux)assert.equal((await c('/api/study/exposed',{result_id:v.result_id,appids:[aux]})).status,200);
 const omitted=(await c('/api/study/omitted',{result_id:v.result_id})).value;assert(omitted.games.every(g=>!v.exposed_appids.includes(g.appid)&&g.appid!==aux));
 const after={result_id:v.result_id,submission_id:randomUUID(),games:first?[{appid:first.appid,interest:'yes'}]:[],service:{},omitted:omitted.games.slice(0,1).map(g=>({appid:g.appid,interest:'yes'}))};
 assert.equal((await c('/api/study/after',after)).status,200);assert.equal((await c('/api/study/after',after)).status,200);assert.equal(readFileSync(stateFile,'utf8'),original,'evaluation rewrote operational recommendation');
 const record=f.study.load(id);assert.equal(record.initial.games[0]?.interest,first?'maybe':undefined);assert(record.after&&record.test_completed);assert.equal(hash(record.original_result.games),hash(Object.fromEntries(Object.entries(v.results).map(([k,gs])=>[k,gs.map(g=>({appid:g.appid,name:g.name,status:g.status,positive:g.positive,concerns:g.concerns,missing:g.missing}))]))));
 const out=exportStudy({root:join(f.root,'study'),environment:'synthetic'});assert.equal(out.summary.started_sessions,1);assert.equal(out.summary.feedback_sessions,1);assert.equal(out.summary.phases.initial.positive,0);assert.equal(out.summary.phases.initial.interested_unsure,first?1:0);assert.equal(out.summary.phases.after.positive,first?1:0);
});
test('ownership, malformed evaluation, unregistered IDs, skipped input and CSRF cannot bypass the API',async t=>{
 const f=await fixture(t),a=f.client(),b=f.client();await a('/api/session',{study_consent:true});const v=await recommend(a);
 assert.equal((await b('/api/study/session')).status,401);await b('/api/session',{});assert.equal((await b('/api/study/session')).value.study.consented,false);
 assert.equal((await b('/api/study/session?session_id='+v.attempt_id)).status,400);
 assert.equal((await fetch(f.origin+'/api/study/initial',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://malicious.invalid','X-Recommend-Request':'1'},body:JSON.stringify({})})).status,403);
 for(const body of [{games:[{appid:999999999,interest:'yes'}],service:{}},{games:[],service:{hard_question_ids:['unknown-question']}},{games:[],service:{questions_clear:'injected'}}])assert.equal((await a('/api/study/initial',{result_id:v.result_id,submission_id:randomUUID(),...body})).status,400);
 assert.equal((await a('/api/study/initial',{result_id:'wrong',submission_id:randomUUID(),games:[],service:{}})).status,409);
 assert.equal((await a('/api/study/initial',{result_id:v.result_id,submission_id:randomUUID(),games:[],service:{}})).status,200);
 const out=exportStudy({root:join(f.root,'study'),environment:'synthetic'});assert.equal(out.summary.phases.initial.negative,0);assert.equal(out.summary.phases.initial.evaluated_recommended_game_records,0);
 const leaked=JSON.stringify(out);for(const forbidden of ['token_hash','steamid','api_key','visitor_id','remoteAddress'])assert(!leaked.includes(forbidden));
});
test('manual multiple references are excluded from omission candidates and fixed gaps remain',async t=>{
 const f=await fixture(t),c=f.client(),refs=[262060,250900],input=reference(refs,[],release.features.games.map(g=>g.appid));assert.equal((await c('/api/session',{study_consent:true,reference_input:input})).status,201);const v=await recommend(c);
 await c('/api/study/initial',{result_id:v.result_id,submission_id:randomUUID(),games:[],service:{}});const missed=(await c('/api/study/omitted',{result_id:v.result_id})).value.games;assert(missed.every(g=>!refs.includes(g.appid)));const id=v.attempt_id,record=f.study.load(id);assert.deepEqual([...record.references].sort((a,b)=>a-b),[...refs].sort((a,b)=>a-b));assert.equal(record.new_candidates.length,28);
 for(const appid of [2074480,4914600,615120,1125240]){const g=Object.values(v.results).flat().find(g=>g.appid===appid);assert.equal(g.status,'insufficient');assert(!record.questions.some(q=>q.kind==='core_experience'&&q.game===appid));}
});
test('restart restores isolated study records and environment mixing fails closed',async t=>{const f=await fixture(t),c=f.client();await c('/api/session',{study_consent:true});const v=await recommend(c);await c('/api/study/initial',{result_id:v.result_id,submission_id:randomUUID(),games:[],service:{}});const restored=new UserStudy({sessions:f.sessions,root:join(f.root,'study'),environment:'synthetic'});assert(restored.load(v.attempt_id).initial);assert.throws(()=>exportStudy({root:join(f.root,'study'),environment:'production'}));assert.throws(()=>new UserStudy({sessions:f.sessions,root:join(f.root,'other'),environment:'production'}));});
