// Local synthetic preview only. It never loads .env or a live Steam client.
import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyRelease} from './lib.mjs';
const options={port:3310,steam:'disabled'};
const names={'--release':'release','--data-root':'dataRoot','--port':'port','--steam':'steam'};
for(let i=2;i<process.argv.length;i+=2){const key=names[process.argv[i]];assert(key&&process.argv[i+1],'Usage: preview.mjs --release <built-package> --data-root <NEW-directory> [--port 3310] [--steam mock|disabled]');options[key]=process.argv[i+1];}
assert(options.release&&options.dataRoot,'Explicit release and NEW synthetic data root are required');
assert(['mock','disabled'].includes(options.steam));const port=Number(options.port);assert(Number.isInteger(port)&&port>=0&&port<=65535);
const releasePath=resolve(options.release),data=resolve(options.dataRoot),inside=relative(releasePath,data);
assert(inside&&(!isAbsolute(inside)?inside==='..'||inside.startsWith('..\\')||inside.startsWith('../'):true),'Data root must be outside the release');
assert(!existsSync(data),'Preview requires a NEW synthetic data root; existing data is never read');
verifyRelease(releasePath);mkdirSync(data,{recursive:true});
const base=pathToFileURL(releasePath+'/recommender-mvp/'),load=p=>import(new URL(p,base));
const {WebSessions}=await load('web/service.mjs'),{createWebServer}=await load('web/server.mjs'),{runtimeReleases}=await load('web/runtime-releases.mjs'),{OperationalIdentity}=await load('web/operational-identity.mjs'),{UserStudy}=await load('web/user-study.mjs'),{SteamImports}=await load('web/steam-import.mjs');
const releases=runtimeReleases({userTestDeployment:true}),mock=options.steam==='mock';
const client={available:mock,lookup:async(_account,allowed)=>{assert(mock,'Live API is disabled');return {response:{game_count:3,games:allowed.slice(0,3).map(appid=>({appid,playtime_forever:120}))}};}};
const sessions=new WebSessions({root:join(data,'sessions'),synthetic:true,analytics:new OperationalIdentity(),releases,defaultReleaseId:'development-thirty-enriched-v1'}),study=new UserStudy({sessions,root:join(data,'study'),environment:'synthetic'});
const origin=new URL('http://127.0.0.1:'+port);
const server=createWebServer({sessions,study,origin,steamImports:new SteamImports({client}),assetDirectory:new URL('web/dist/',base),rateLimit:10000,creationLimit:1000});
server.listen(port,'127.0.0.1',()=>{origin.port=String(server.address().port);console.log(JSON.stringify({url:origin.origin,synthetic:true,steam:options.steam,live_steam_api:false,operating_release:'20261204-reviewed-video-hls-v2'}));});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
