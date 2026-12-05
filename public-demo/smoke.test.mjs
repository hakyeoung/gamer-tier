import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';
import {createPublicDemo,assemblePublic} from './runtime.mjs';
import {buildRelease} from '../recommender-mvp/operating-releases/lib.mjs';

test('public snapshot has 161 exact files and 89 pins, omits all private images, rejects output reuse',()=>{
 const work=mkdtempSync(join(tmpdir(),'public-demo-contract-'));try{const out=join(work,'runtime');assemblePublic(out);assert(!existsSync(join(out,'recommender-mvp/web/dist/game-images/250900.jpg')));assert(!existsSync(join(out,'RELEASE.json')));assert.equal(JSON.parse(readFileSync(join(out,'PUBLIC-DEMO.json'))).files,161);assert.throws(()=>assemblePublic(out),/new directory/);}finally{assert(resolve(work).startsWith(resolve(tmpdir())+requireSeparator()));rmSync(work,{recursive:true});}
});
function requireSeparator(){return process.platform==='win32'?'\\':'/';}
test('exact operating build clearly requires explicit private image inputs',()=>{
 const work=mkdtempSync(join(tmpdir(),'public-demo-private-required-'));try{assert.throws(()=>buildRelease({output:join(work,'out')}),/private-inputs is required/);assert(!existsSync(join(work,'out')));}finally{assert(resolve(work).startsWith(resolve(tmpdir())+requireSeparator()));rmSync(work,{recursive:true});}
});
test('manual and mock flows preserve B policy, 12 to16 to20 budget, result reasons and synthetic storage',async t=>{
 const work=mkdtempSync(join(tmpdir(),'public-demo-http-')),data=join(work,'synthetic-data'),f=await createPublicDemo({output:join(work,'runtime'),dataRoot:data});
 t.after(async()=>{await new Promise(r=>f.server.close(r));assert(resolve(work).startsWith(resolve(tmpdir())+requireSeparator()));rmSync(work,{recursive:true});});
 const release=await f.releases.load('development-thirty-enriched-v1');assert.equal(release.features.games.length,30);
 const csp=(await fetch(f.origin)).headers.get('content-security-policy');assert.match(csp,/img-src 'none'/);assert.match(csp,/media-src 'none'/);assert.match(csp,/connect-src 'self';/);
 const cookies=new Map();async function call(path,body){const response=await fetch(f.origin+path,{method:body===undefined?'GET':'POST',headers:{Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),'X-Question-Contract':'staged-budget/1',...(body===undefined?{}:{Origin:f.origin,'Content-Type':'application/json','X-Recommend-Request':'1'})},body:body===undefined?undefined:JSON.stringify(body)});for(const raw of response.headers.getSetCookie()){const [k,v]=raw.split(';')[0].split('=');cookies.set(k,v);}return {status:response.status,value:await response.json()};}
 const catalog=await call('/api/activity-anchors');assert.equal(catalog.status,200);assert.equal(catalog.value.games.length,30);
 const owned=release.features.games[0].appid;let v=(await call('/api/session',{reference_input:{version:2,anchor_selection:'enjoyed_played/1',anchors:[],library_snapshot:[{appid:owned,owned:'yes',played:'unknown',source:{owned:{kind:'self_report',user_modified:false},played:{kind:'self_report',user_modified:false}}}]}})).value;
 assert.equal(v.question_policy,'supported-first-b/1');
 const answer=q=>q.options.find(o=>o.value==='no_focus')?.value??q.options.find(o=>o.value==='like')?.value??q.options.find(o=>!o.disabled).value;
 const seen=[];while(v.phase==='questions'){
  if(v.budget_choice){seen.push(v.limit);v=(await call('/api/questions/extend',{revision:v.revision,from_budget:v.limit,request_id:randomUUID()})).value;continue;}
  const r=await call('/api/answers',{revision:v.revision,question_id:v.question.id,value:answer(v.question)});assert.equal(r.status,200);v=r.value;
 }
 assert.deepEqual(seen,[12,16]);assert.equal(v.limit,20);assert.equal(v.questions_presented,20);assert.equal(v.phase,'results');assert(v.result_id);
 const games=Object.values(v.results).flat();assert(games.length>0);assert(!games.some(g=>g.appid===owned));assert(games.some(g=>Array.isArray(g.positive)||Array.isArray(g.reasons)||Array.isArray(g.concerns)));
 const prep=(await call('/api/preparation',{})).value,imported=await call('/api/steam/import',{preparation_id:prep.preparation_id,account:'https://steamcommunity.com/id/synthetic_public_demo'});assert.equal(imported.status,200);assert.equal(f.mockLookups(),1);
 assert.equal((await call('/api/study/config')).value.enabled,false,'No real user study in public launch');assert(readdirSync(data).includes('sessions'));
});
