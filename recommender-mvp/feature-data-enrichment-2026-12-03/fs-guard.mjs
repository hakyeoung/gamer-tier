// Regression-only guard. Never used by the product or judgment engine.
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
const base=resolve(fileURLToPath(new URL('../../',import.meta.url))),own=resolve(fileURLToPath(new URL('./',import.meta.url))),temp=resolve(tmpdir());
const clean=p=>{if(typeof p==='number'||p===null||p===undefined)return null;try{return resolve(p instanceof URL?fileURLToPath(p):Buffer.isBuffer(p)?p.toString():p);}catch{return null;}};
const normalized=p=>p.replaceAll('\\','/').toLowerCase();
const fixtureParents=[resolve(base,'recommender-mvp/game-catalog/verification'),resolve(base,'recommender-mvp/development-catalog/artifacts')];
const allocations=new Set(JSON.parse(process.env.ENRICHMENT_REGRESSION_ALLOCATIONS??'[]'));
function check(p,write=false){const path=clean(p);if(!path)return;const n=normalized(path);
 if(n.startsWith(normalized(base)+'/roguelike-dataset/data-store/')&&!n.endsWith('/experiments/development_input.json'))throw new Error('Protected dataset path access prohibited by isolated regression guard');
 if(write&&!(path.startsWith(own+sep)||path.startsWith(temp+sep)||[...allocations].some(p=>path===p||path.startsWith(p+sep))))throw new Error('Existing workspace write prohibited by isolated regression guard: '+path);
}
const allocate=fs.mkdtempSync;fs.mkdtempSync=function(p,...args){const value=clean(p),allowed=fixtureParents.some(parent=>value===resolve(parent,'synthetic-registration-')||value===resolve(parent,'recommender-development-'));if(!allowed)check(p,true);const result=allocate.call(this,p,...args);if(allowed){allocations.add(resolve(result));process.env.ENRICHMENT_REGRESSION_ALLOCATIONS=JSON.stringify([...allocations]);}return result;};
const mkdirExisting=fs.mkdirSync;fs.mkdirSync=function(p,...args){const path=clean(p);if(fixtureParents.includes(path)&&fs.existsSync(path))return mkdirExisting.call(this,p,...args);check(p,true);return mkdirExisting.call(this,p,...args);};
for(const key of ['readFileSync','readFile','readdirSync','readdir','statSync','stat','lstatSync','lstat','realpathSync','realpath','accessSync','access']){const original=fs[key];fs[key]=function(p,...args){check(p);return original.call(this,p,...args);};}
for(const key of ['writeFileSync','writeFile','appendFileSync','appendFile','mkdir','rmSync','rm','rmdirSync','rmdir','unlinkSync','unlink','truncateSync','truncate','utimesSync','utimes']){const original=fs[key];fs[key]=function(p,...args){check(p,true);return original.call(this,p,...args);};}
for(const key of ['renameSync','rename','copyFileSync','copyFile','cpSync','cp']){const original=fs[key];fs[key]=function(a,b,...args){check(a,key.startsWith('rename'));check(b,true);return original.call(this,a,b,...args);};}
for(const key of ['openSync','open']){const original=fs[key];fs[key]=function(p,flags,...args){check(p,typeof flags==='string'?/[wa+]/.test(flags):flags!==0);return original.call(this,p,flags,...args);};}
for(const key of ['readFile','readdir','stat','lstat','realpath','access']){const original=fs.promises[key];fs.promises[key]=async function(p,...args){check(p);return original.call(this,p,...args);};}
for(const key of ['writeFile','appendFile','mkdir','rm','rmdir','unlink','truncate','utimes']){const original=fs.promises[key];fs.promises[key]=async function(p,...args){check(p,true);return original.call(this,p,...args);};}
for(const key of ['rename','copyFile','cp']){const original=fs.promises[key];fs.promises[key]=async function(a,b,...args){check(a,key==='rename');check(b,true);return original.call(this,a,b,...args);};}
syncBuiltinESMExports();
