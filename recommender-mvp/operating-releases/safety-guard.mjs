// Test process only: no live network, holdout/mixed data, production records or original writes.
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
const root=resolve(fileURLToPath(new URL('../../',import.meta.url))),work=resolve(process.env.OPERATING_VALIDATION_ROOT??tmpdir()),temp=resolve(tmpdir());
const normalize=p=>p.replaceAll('\\','/').toLowerCase();
const pathOf=p=>{try{return typeof p==='number'||p===undefined||p===null?null:resolve(p instanceof URL?fileURLToPath(p):Buffer.isBuffer(p)?p.toString():p);}catch{return null;}};
const under=(p,r)=>p===r||p.startsWith(r+sep);
const allocations=new Set(JSON.parse(process.env.OPERATING_TEST_ALLOCATIONS??'[]'));
const fixtureParents=[resolve(root,'recommender-mvp/game-catalog/verification'),resolve(root,'recommender-mvp/development-catalog/artifacts')];
const appendLog=fs.appendFileSync,observed=new Set();
function recordRead(p){const path=pathOf(p);if(path&&under(path,root)&&!under(path,work)&&!observed.has(path)&&process.env.OPERATING_READ_LOG){observed.add(path);appendLog(process.env.OPERATING_READ_LOG,JSON.stringify({path:path.slice(root.length+1).replaceAll('\\','/')})+'\n');}}
function check(p,write=false){
  const path=pathOf(p);if(!path)return;const n=normalize(path),project=normalize(root);
  const allocated=[...allocations].some(a=>under(path,a));
  if(under(path,temp)||under(path,work)||allocated)return;
  if(n.startsWith(project+'/roguelike-dataset/')&&/(?:\/data\/|\/data-store\/|\/snapshots\/)/.test(n)&&n!==project+'/roguelike-dataset/data-store/experiments/development_input.json')throw Error('Mixed/holdout data access denied');
  if(n.startsWith(project+'/feature-extraction-experiment/data/')||n.startsWith(project+'/review-inputs/'))throw Error('Mixed source data access denied');
  if(n.startsWith(project+'/local/')&&/(?:\/web-data\/|\/user-tests\/|\/production\/|\/steam-live-2026-12-01\/)/.test(n))throw Error('Private user data access denied');
  if(/\/(?:\.env|web\.env|[^/]+\.(?:pem|key|p12|pfx))$/.test(n))throw Error('Credential file access denied');
  if(write)throw Error('Original workspace writes denied: '+path);
}
const allocate=fs.mkdtempSync;
fs.mkdtempSync=function(p,...args){const path=pathOf(p),allowed=fixtureParents.some(parent=>path===resolve(parent,'synthetic-registration-')||path===resolve(parent,'recommender-development-'));if(!allowed)check(p,true);const out=allocate.call(this,p,...args);if(allowed){allocations.add(resolve(out));process.env.OPERATING_TEST_ALLOCATIONS=JSON.stringify([...allocations]);}return out;};
const mkdir=fs.mkdirSync;
fs.mkdirSync=function(p,...args){const path=pathOf(p);if(fixtureParents.includes(path)&&fs.existsSync(path))return mkdir.call(this,p,...args);check(p,true);return mkdir.call(this,p,...args);};
for(const name of ['readFileSync','readFile','readdirSync','readdir','statSync','stat','lstatSync','lstat','realpathSync','realpath','accessSync','access','createReadStream']){const original=fs[name];fs[name]=function(p,...args){check(p);if(['readFileSync','readFile','createReadStream'].includes(name))recordRead(p);return original.call(this,p,...args);};}
for(const name of ['writeFileSync','writeFile','appendFileSync','appendFile','mkdir','rmSync','rm','rmdirSync','rmdir','unlinkSync','unlink','truncateSync','truncate','utimesSync','utimes','createWriteStream']){const original=fs[name];fs[name]=function(p,...args){check(p,true);return original.call(this,p,...args);};}
for(const name of ['renameSync','rename','copyFileSync','copyFile','cpSync','cp']){const original=fs[name];fs[name]=function(a,b,...args){check(a,name.startsWith('rename'));check(b,true);return original.call(this,a,b,...args);};}
for(const name of ['openSync','open']){const original=fs[name];fs[name]=function(p,flags,...args){check(p,typeof flags==='string'?/[wa+]/.test(flags):flags!==0);return original.call(this,p,flags,...args);};}
for(const name of ['readFile','readdir','stat','lstat','realpath','access']){const original=fs.promises[name];fs.promises[name]=async function(p,...args){check(p);if(name==='readFile')recordRead(p);return original.call(this,p,...args);};}
for(const name of ['writeFile','appendFile','mkdir','rm','rmdir','unlink','truncate','utimes']){const original=fs.promises[name];fs.promises[name]=async function(p,...args){check(p,true);return original.call(this,p,...args);};}
for(const name of ['rename','copyFile','cp']){const original=fs.promises[name];fs.promises[name]=async function(a,b,...args){check(a,name==='rename');check(b,true);return original.call(this,a,b,...args);};}
syncBuiltinESMExports();
const fetchImpl=globalThis.fetch;
globalThis.fetch=async function(input,...args){const u=new URL(typeof input==='string'||input instanceof URL?input:input.url);if(!['127.0.0.1','localhost','[::1]'].includes(u.hostname))throw Error('External network denied in operating preservation tests');return fetchImpl.call(this,input,...args);};
