import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const pkg=process.env.OPERATING_TEST_RELEASE;assert(pkg);
const base=pathToFileURL(pkg+'/recommender-mvp/'),load=p=>import(new URL(p,base));
const {WebSessions}=await load('web/service.mjs'),{createWebServer}=await load('web/server.mjs'),{runtimeReleases}=await load('web/runtime-releases.mjs'),{OperationalIdentity}=await load('web/operational-identity.mjs'),{SteamImports}=await load('web/steam-import.mjs');
test('assembled HTTP package serves help, lazy full HLS and MP4 registry; mock Steam and manual input work',async t=>{
 const releases=runtimeReleases({userTestDeployment:true}),release=await releases.load('development-thirty-enriched-v1');assert.equal(release.features.games.length,30);
 const root=mkdtempSync(join(tmpdir(),'operating-smoke-synthetic-')),sessions=new WebSessions({root,synthetic:true,analytics:new OperationalIdentity(),releases,defaultReleaseId:release.receipt.id});let lookups=0;
 const steamImports=new SteamImports({client:{available:true,lookup:async(account,allowed)=>{assert.equal(account,'https://steamcommunity.com/id/synthetic_preservation');assert.equal(allowed.length,30);lookups++;return {response:{games:[{appid:allowed[0],playtime_forever:120}],game_count:1}};}}});
 const originURL=new URL('http://127.0.0.1:0'),server=createWebServer({sessions,steamImports,origin:originURL,assetDirectory:new URL('web/dist/',base),rateLimit:10000,creationLimit:1000});await new Promise(r=>server.listen(0,'127.0.0.1',r));originURL.port=String(server.address().port);t.after(()=>new Promise(r=>server.close(r)));const origin=originURL.origin,cookies=new Map();
 async function call(path,body){const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),'X-Question-Contract':'staged-budget/1',...(body===undefined?{}:{Origin:origin,'Content-Type':'application/json','X-Recommend-Request':'1'})},body:body===undefined?undefined:JSON.stringify(body)});for(const raw of response.headers.getSetCookie()){const [k,v]=raw.split(';')[0].split('=');cookies.set(k,v);}return response;}
 const manifest=JSON.parse(readFileSync(join(pkg,'RELEASE.json'),'utf8'));
 for(const path of ['/','/app.js','/steam-profile-help.mjs','/steam-profile-help.css','/help/steam-profile-address-copy-redacted.png','/segment-player.mjs','/vendor/hls-1.7.3.mjs','/vendor/hls.light-1.7.3.mjs','/vendor/hls.js-LICENSE']){
  const response=await call(path);assert.equal(response.status,200,path);const bytes=Buffer.from(await response.arrayBuffer()),runtime='recommender-mvp/web/dist/'+(path==='/'?'index.html':path.slice(1));assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.files[runtime],path);
 }
 const player=readFileSync(join(pkg,'recommender-mvp/web/dist/segment-player.mjs'),'utf8');assert.match(player,/import\(['"]\.\/vendor\/hls-1\.7\.3\.mjs['"]\)/);
 const registry=JSON.parse(readFileSync(join(pkg,'recommender-mvp/web/question-media-v1.json'),'utf8'));assert.equal(registry.links.length,37);assert(registry.videos.some(v=>v.playback_url.includes('.mp4')));assert(registry.videos.some(v=>v.playback_url.includes('.m3u8')));
 const prepared=await call('/api/preparation',{});assert.equal(prepared.status,201);const preparation=await prepared.json();
 const imported=await call('/api/steam/import',{preparation_id:preparation.preparation_id,account:'https://steamcommunity.com/id/synthetic_preservation'});assert.equal(imported.status,200);const data=await imported.json();assert.equal(lookups,1);
 const begin=await call('/api/session',{preparation_id:data.preparation_id,import_id:data.import_id,reference_input:data.reference_input});assert.equal(begin.status,201);assert.equal((await begin.json()).question_policy,'supported-first-b/1');
 const manual=await call('/api/session',{reference_input:{version:2,anchor_selection:'enjoyed_played/1',anchors:[],library_snapshot:[]}});assert.equal(manual.status,201);assert.equal((await manual.json()).question_policy,'supported-first-b/1');assert.equal(lookups,1,'Manual flow must not invoke the mock or a real API');
 for(const path of ['/.env','/RELEASE.json','/api/study/export'])assert.equal((await call(path)).status,404);
});
test('documented preview entrypoint starts on loopback with a new synthetic store and no live Steam',async t=>{
 const parent=mkdtempSync(join(tmpdir(),'operating-preview-test-')),data=join(parent,'new-data');
 const child=spawn(process.execPath,[fileURLToPath(new URL('../preview.mjs',import.meta.url)),'--release',pkg,'--data-root',data,'--port','0','--steam','mock'],{env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 t.after(()=>child.exitCode!==null?undefined:new Promise(resolve=>{child.once('close',resolve);child.kill();}));let stderr='';child.stderr.on('data',b=>stderr+=b);
 const ready=await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(Error('Preview startup timeout: '+stderr)),15000);child.stdout.on('data',b=>{output+=b;const line=output.split(/\r?\n/).find(l=>l.startsWith('{'));if(line){clearTimeout(timer);try{resolve(JSON.parse(line));}catch(e){reject(e);}}});child.once('exit',code=>{clearTimeout(timer);reject(Error('Preview exited '+code+': '+stderr));});});
 assert.equal(ready.synthetic,true);assert.equal(ready.live_steam_api,false);assert.match(ready.url,/^http:\/\/127\.0\.0\.1:/);const home=await fetch(ready.url);assert.equal(home.status,200);await home.text();
 const response=await fetch(ready.url+'/api/session',{method:'POST',headers:{Origin:ready.url,'Content-Type':'application/json','X-Recommend-Request':'1','X-Question-Contract':'staged-budget/1'},body:'{}'});assert.equal(response.status,201);assert.equal((await response.json()).question_policy,'supported-first-b/1');
});
