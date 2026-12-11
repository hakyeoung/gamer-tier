// Public synthetic entrypoint. Operating sources and preserved release bytes stay immutable.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,lstatSync} from 'node:fs';
import {resolve,dirname,join,parse} from 'node:path';
import {pathToFileURL} from 'node:url';
import {definition,sha256,validatePinned} from '../recommender-mvp/operating-releases/lib.mjs';

function noLinks(path){let cursor=parse(resolve(path)).root;for(const part of resolve(path).slice(cursor.length).split(/[\\/]/).filter(Boolean)){cursor=join(cursor,part);if(existsSync(cursor))assert(!lstatSync(cursor).isSymbolicLink(),'Indirect demo path is not allowed');}}
export function assemblePublic(output){
 const target=resolve(output);noLinks(target);assert(!existsSync(target),'Demo output must be a new directory');
 const d=definition(),entries=d.m.entries.filter(x=>x.input.kind!=='private-asset'),buffers=new Map();
 assert.equal(entries.length,161);
 for(const e of entries){const bytes=readFileSync(join(d.directory,e.snapshot));assert.equal(sha256(bytes),e.sha256,'Public snapshot hash mismatch');assert.equal(bytes.length,e.bytes);buffers.set(e.output,bytes);}
 validatePinned(d.m,p=>{assert(buffers.has(p));return buffers.get(p);});
 mkdirSync(target,{recursive:true});
 for(const [path,bytes]of buffers){const dest=join(target,path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,bytes,{flag:'wx'});}
 writeFileSync(join(target,'PUBLIC-DEMO.json'),JSON.stringify({public_demo:true,exact_operating_package:false,files:161,private_images_omitted:14,live_steam_api:false,holdout_overlap:'not_checked'},null,2)+'\n',{flag:'wx'});
 return target;
}
export async function createPublicDemo({output,dataRoot,port=0,steam='mock'}){
 assert(['mock','disabled'].includes(steam));assert(Number.isInteger(port)&&port>=0&&port<=65535);
 const data=resolve(dataRoot);noLinks(data);assert(!existsSync(data),'Synthetic data directory must be new; existing records are never opened');
 const target=assemblePublic(output);assert(!data.startsWith(target+'/')&&!data.startsWith(target+'\\')&&data!==target);
 const base=pathToFileURL(target+'/recommender-mvp/'),load=p=>import(new URL(p,base));
 const {WebSessions}=await load('web/service.mjs'),{createWebServer}=await load('web/server.mjs'),{runtimeReleases}=await load('web/runtime-releases.mjs'),{OperationalIdentity}=await load('web/operational-identity.mjs'),{SteamImports}=await load('web/steam-import.mjs');
 const releases=runtimeReleases({userTestDeployment:true}),mock=steam==='mock';let lookups=0;
 const client={available:mock,lookup:async(_account,allowed)=>{assert(mock,'Live Steam is disabled');lookups++;return {response:{game_count:3,games:allowed.slice(0,3).map(appid=>({appid,playtime_forever:120}))}};}};
 const sessions=new WebSessions({root:join(data,'sessions'),synthetic:true,analytics:new OperationalIdentity(),releases,defaultReleaseId:'development-thirty-enriched-v1'});
 const origin=new URL('http://127.0.0.1:'+port),server=createWebServer({sessions,origin,steamImports:new SteamImports({client}),assetDirectory:new URL('web/dist/',base),rateLimit:10000,creationLimit:1000});
 // Public launch configuration blocks third-party artwork/video requests. Existing
 // UI text and image-error fallbacks remain in use; no recommendation code changes.
 const handlers=server.listeners('request');server.removeAllListeners('request');
 server.on('request',(req,res)=>{
  const set=res.setHeader.bind(res);res.setHeader=(name,value)=>set(name,name.toLowerCase()==='content-security-policy'?String(value).replace(/img-src[^;]*/,"img-src 'none'").replace(/media-src[^;]*/,"media-src 'none'").replace(/connect-src[^;]*/,"connect-src 'self'"):value);
  for(const handler of handlers)handler.call(server,req,res);
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',ok);});origin.port=String(server.address().port);
 return {server,origin:origin.origin,releases,sessions,mockLookups:()=>lookups};
}
