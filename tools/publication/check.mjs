// No directory discovery: inspect the reviewed paths, Git index, and referenced blobs only.
import assert from 'node:assert/strict';
import {readFileSync,lstatSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const list=readFileSync(new URL('../../publication/allowlist.txt',import.meta.url),'utf8').trim().split(/\r?\n/);
const banned=p=>/(?:^|\/)(?:\.git|\.env|local|private|backups|node_modules|\.venv|__pycache__)(?:\/|$)/.test(p)||/^(?:roguelike-dataset|review-inputs)\//.test(p)||/^feature-extraction-experiment\/(?:data|manual|runs)\//.test(p)||/\.(?:png|jpe?g|webp|mp4|pem|key|p12|pfx)$/i.test(p);
assert.equal(list.length,new Set(list).size,'Duplicate allowlist path');
let bytes=0;for(const p of list){assert(p&&!p.startsWith('/')&&!p.includes('\\')&&!p.split('/').includes('..')&&!banned(p),'Disallowed public path');const f=lstatSync(resolve(root,p));assert(f.isFile()&&!f.isSymbolicLink());assert(f.size<50*1024*1024,'Unexpected large public file');bytes+=f.size;}
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
const tracked=git('ls-files','-z');assert(tracked.every(p=>list.includes(p)),'Index has a path outside allowlist');
const ignored=spawnSync('git',['check-ignore','--no-index','--stdin','-z'],{cwd:root,input:list.join('\0')+'\0',encoding:'utf8'});assert([0,1].includes(ignored.status),'Ignore query failed');assert.equal(ignored.stdout.length,0,'Reviewed path is ignored');
console.log(JSON.stringify({passed:true,allowlisted_files:list.length,bytes,index_files:tracked.length,holdout_overlap:'not_checked'}));
