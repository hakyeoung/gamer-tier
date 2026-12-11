import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,existsSync,lstatSync,realpathSync,readdirSync,mkdtempSync} from 'node:fs';
import {resolve,dirname,join,relative,isAbsolute,parse} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {gunzipSync,gzipSync} from 'node:zlib';

export const RELEASE_ID='20261204-reviewed-video-hls-v2';
export const projectRoot=fileURLToPath(new URL('../../',import.meta.url));
export const definitionDirectory=fileURLToPath(new URL(`./${RELEASE_ID}/`,import.meta.url));
export const sha256=b=>createHash('sha256').update(b).digest('hex');
const json=b=>JSON.parse(b.toString('utf8'));
const safePath=p=>typeof p==='string'&&/^(questions|recommender-mvp)\/(?:[\w.-]+\/)*[\w.-]+$/.test(p)&&p.split('/').every(x=>x!=='.'&&x!=='..')&&!/(?:^|\/)(?:local|roguelike-dataset|data-store|holdout|validation)(?:\/|$)/i.test(p);
function noLinks(path){
  const full=resolve(path),root=parse(full).root;let current=root;
  for(const part of full.slice(root.length).split(/[\\/]/).filter(Boolean)){
    current=join(current,part);if(existsSync(current))assert(!lstatSync(current).isSymbolicLink(),`Symlink/junction is not an input/output: ${current}`);
  }
}
export function checkedRead(root,path,hash){
  assert(safePath(path),`Unapproved input path: ${path}`);const full=resolve(root,path);
  noLinks(full);assert(lstatSync(full).isFile(),`Not a regular input: ${path}`);
  assert.equal(realpathSync(full).toLowerCase(),full.toLowerCase(),`Indirect input: ${path}`);
  const bytes=readFileSync(full);if(hash)assert.equal(sha256(bytes),hash,`Input SHA256 mismatch: ${path}`);return bytes;
}
export function definition(directory=definitionDirectory){
  noLinks(directory);
  const read=name=>readFileSync(join(directory,name));
  const lock=json(read('release.lock.json')),assemblyBytes=read('assembly.json'),referenceBytes=read('reference-release.json');
  assert.equal(lock.operating_release,RELEASE_ID);
  assert.equal(sha256(assemblyBytes),lock.assembly_sha256,'Assembly lock changed');
  assert.equal(sha256(referenceBytes),lock.reference_manifest_sha256,'Reference manifest changed');
  assert.equal(sha256(read('assets.json')),lock.assets_sha256,'Asset policy changed');
  assert.equal(sha256(read('nonbase-provenance.json')),lock.provenance_sha256,'Provenance changed');
  const m=json(assemblyBytes),reference=json(referenceBytes),assets=json(read('assets.json'));
  assert.equal(m.format,'operating-assembly/1');assert.equal(m.operating_release,RELEASE_ID);assert.equal(m.holdout_overlap,'not_checked');
  assert.equal(m.entries.length,175);assert.equal(new Set(m.entries.map(x=>x.output)).size,175);
  assert.equal(Object.keys(reference.files).length,175);assert.equal(m.data_pins.length,89);
  assert.equal(m.question_policy,'supported-first-b/1');assert.deepEqual(m.budgets,[12,16,20]);
  const inputs=new Map(m.source_inputs.map(x=>[x.path,x.sha256]));assert.equal(inputs.size,m.source_inputs.length);
  for(const entry of m.entries){
    assert(safePath(entry.output));assert.equal(entry.sha256,reference.files[entry.output]);
    assert(safePath(entry.input.path));assert(/^[a-f0-9]{64}$/.test(entry.input.sha256));
    assert(['source','npm-tar-member','private-asset'].includes(entry.input.kind));
    if(entry.input.kind!=='private-asset')assert.equal(inputs.get(entry.input.path),entry.input.sha256);
    if(entry.snapshot!==null)assert.equal(entry.snapshot,'snapshot/sha256/'+entry.sha256);
  }
  assert.equal(assets.assets.length,14);assert(assets.assets.every(x=>x.public_approval===false));
  assert.equal(m.dependencies['hls.js'].version,'1.7.3');assert.equal(m.dependencies['hls.js'].license,'Apache-2.0');
  return {directory,m,reference,referenceBytes,assets,lock};
}

// Parse only the three allowlisted regular members in a hash-pinned npm tarball.
// Nothing is extracted to disk or executed, and archive paths cannot become paths.
export function hlsMembers(bytes,dependency){
  assert.equal(sha256(bytes),dependency.sha256,'HLS archive SHA256 changed');
  assert.equal('sha512-'+createHash('sha512').update(bytes).digest('base64'),dependency.integrity,'HLS npm integrity changed');
  const tar=gunzipSync(bytes,{maxOutputLength:128*1024*1024}),wanted=new Set(['package/dist/hls.mjs','package/dist/hls.light.mjs','package/LICENSE']),found=new Map();
  const field=(b,a,z)=>b.subarray(a,z).toString('utf8').replace(/\0.*$/s,'');
  for(let offset=0;offset+512<=tar.length;){
    const header=tar.subarray(offset,offset+512);if(header.every(x=>x===0))break;
    const recorded=parseInt(field(header,148,156).trim()||'0',8);let checksum=0;
    for(let i=0;i<512;i++)checksum+=i>=148&&i<156?32:header[i];assert.equal(recorded,checksum,'Invalid tar checksum');
    const name=[field(header,345,500),field(header,0,100)].filter(Boolean).join('/'),size=parseInt(field(header,124,136).trim()||'0',8),type=field(header,156,157);
    assert(Number.isSafeInteger(size)&&size>=0&&offset+512+size<=tar.length,'Invalid tar member size');
    assert(!isAbsolute(name)&&!name.split('/').includes('..'),'Unsafe tar member');
    if(wanted.has(name)){assert(type===''||type==='0');assert(!found.has(name));found.set(name,tar.subarray(offset+512,offset+512+size));}
    offset+=512+Math.ceil(size/512)*512;
  }
  assert.equal(found.size,3,'HLS package members missing');return found;
}

function transform(bytes,steps=[]){
  for(const step of steps){
    assert(['hls-full-static-route','hls-full-lazy-import'].includes(step.id),'Unapproved transform');
    const text=bytes.toString('utf8');assert.equal(text.split(step.find).length-1,step.occurrences,`Transform context changed: ${step.id}`);
    bytes=Buffer.from(text.split(step.find).join(step.replace));
  }return bytes;
}
export function validatePinned(m,read){
  const pins=new Map(m.data_pins.map(x=>[x.document,x.sha256])),seen=new Map();
  function visit(value){
    if(!value||typeof value!=='object')return;
    if(typeof value.document==='string'&&/^[a-f0-9]{64}$/.test(value.sha256??'')&&value.document.endsWith('.json')){
      const p=value.document;assert.equal(pins.get(p),value.sha256,'Undeclared or changed data reference');
      if(!seen.has(p)){const b=read(p);assert.equal(sha256(b),value.sha256,`Data pin mismatch: ${p}`);seen.set(p,value.sha256);visit(json(b));}
      else assert.equal(seen.get(p),value.sha256);
    }
    for(const child of Object.values(value))if(child&&typeof child==='object')visit(child);
  }
  visit(json(read(m.data_index)));assert.equal(seen.size,89,'Pinned dependency closure changed');assert.equal(seen.size,pins.size);
  return {pinned_json:seen.size,all_sha256_match:true,holdout_overlap:'not_checked'};
}
function inputsForBuild(d,{sourceRoot,privateInputs,mode}){
  assert(['source','snapshot'].includes(mode));assert(privateInputs,'--private-inputs is required; image redistribution is not approved');
  const buffers=new Map(),inputs=new Map(),members=mode==='source'?hlsMembers(checkedRead(sourceRoot,d.m.dependencies['hls.js'].archive,d.m.dependencies['hls.js'].sha256),d.m.dependencies['hls.js']):null;
  if(mode==='source')for(const item of d.m.source_inputs)inputs.set(item.path,checkedRead(sourceRoot,item.path,item.sha256));
  for(const entry of d.m.entries){
    const spec=entry.input;let bytes;
    if(spec.kind==='private-asset')bytes=checkedRead(privateInputs,spec.path,entry.sha256);
    else if(mode==='snapshot'){
      const path=join(d.directory,entry.snapshot);noLinks(path);assert(lstatSync(path).isFile());bytes=readFileSync(path);
    }else if(spec.kind==='npm-tar-member')bytes=members.get(spec.member);
    else bytes=transform(inputs.get(spec.path),spec.transforms);
    assert(Buffer.isBuffer(bytes),`Missing assembly input: ${entry.output}`);
    assert.equal(sha256(bytes),entry.sha256,`Generated file differs: ${entry.output}`);assert.equal(bytes.length,entry.bytes);buffers.set(entry.output,bytes);
  }
  validatePinned(d.m,p=>{assert(buffers.has(p),'Undeclared pinned file');return buffers.get(p);});return buffers;
}
export function buildRelease({output,privateInputs,sourceRoot=projectRoot,mode='source',releaseDirectory=definitionDirectory}){
  assert(output,'--output is required');const target=resolve(output);noLinks(target);assert(!existsSync(target),'Output already exists; immutable outputs are never replaced');
  const d=definition(releaseDirectory),buffers=inputsForBuild(d,{sourceRoot:resolve(sourceRoot),privateInputs:privateInputs&&resolve(privateInputs),mode});
  mkdirSync(dirname(target),{recursive:true});noLinks(dirname(target));mkdirSync(target);
  for(const [path,bytes]of buffers){const dest=join(target,path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,bytes,{flag:'wx'});}
  writeFileSync(join(target,'RELEASE.json'),d.referenceBytes,{flag:'wx'});
  const result=verifyRelease(target,{releaseDirectory});return {...result,build_mode:mode,source_input_files:mode==='source'?d.m.source_inputs.length:0,snapshot_used:mode==='snapshot',private_assets:14};
}
function filesIn(root){
  noLinks(root);const files=[];
  function walk(base,prefix=''){
    for(const entry of readdirSync(base,{withFileTypes:true})){
      const path=join(base,entry.name),rel=prefix+entry.name;assert(!entry.isSymbolicLink(),`Symlink in package: ${rel}`);
      if(entry.isDirectory())walk(path,rel+'/');else {assert(entry.isFile());files.push(rel);}
    }
  }walk(root);return files.sort();
}
export function verifyRelease(output,{releaseDirectory=definitionDirectory,startCheck=false}={}){
  const d=definition(releaseDirectory),target=resolve(output),expected=[...d.m.entries.map(x=>x.output),'RELEASE.json'].sort();
  assert.deepEqual(filesIn(target),expected,'Missing or additional runtime files');
  for(const entry of d.m.entries)checkedRead(target,entry.output,entry.sha256);
  assert.equal(sha256(readFileSync(join(target,'RELEASE.json'))),sha256(d.referenceBytes),'RELEASE.json differs');
  const pinned=validatePinned(d.m,p=>checkedRead(target,p));
  const media=json(checkedRead(target,'recommender-mvp/web/question-media-v1.json'));
  assert.equal(media.videos.length,27);assert.equal(media.links.length,37);assert.equal(new Set(media.videos.map(x=>x.appid)).size,26);
  const result={operating_release:RELEASE_ID,runtime_files:175,missing:0,extra:0,all_sha256_match:true,reference_manifest_identical:true,...pinned,question_policy:d.reference.question_policy,budgets:[d.reference.default_questions,16,d.reference.max_questions],videos:27,video_games:26,links:37,registry_and_all_start_times_identical:true};
  if(startCheck){
    const data=mkdtempSync(join(tmpdir(),'operating-synthetic-check-'));
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('WEB_')&&!['NODE_ENV','NODE_OPTIONS','STEAM_WEB_API_KEY','STEAM_API_KEY','OPENAI_API_KEY'].includes(k)));
    Object.assign(env,{NODE_ENV:'production',WEB_ANALYTICS_ENV:'synthetic',WEB_USER_TEST:'1',WEB_DEFAULT_RELEASE:d.m.data_release,WEB_DATA_ROOT:data,WEB_ORIGIN:'https://synthetic.invalid',WEB_SECURE_COOKIE:'1',WEB_HOST:'127.0.0.1',WEB_PORT:'3100'});
    const run=spawnSync(process.execPath,[join(target,'recommender-mvp/web/server.mjs'),'--check'],{cwd:target,env,encoding:'utf8',timeout:30000,windowsHide:true});
    assert.equal(run.status,0,`Start check failed: ${run.stderr||run.error?.message}`);assert.equal(readdirSync(data).length,0,'Start check wrote session files');
    result.start_check={passed:true,output:run.stdout.trim(),synthetic:true,network_listener:false,session_files_created:0};
  }return result;
}

// Stable USTAR+gzip metadata. Original tar metadata is retained separately.
export function packRelease(output,archive,{releaseDirectory=definitionDirectory}={}){
  verifyRelease(output,{releaseDirectory});const target=resolve(archive);noLinks(target);assert(!existsSync(target),'Archive already exists');const chunks=[];
  const octal=(buf,start,length,n)=>buf.write(n.toString(8).padStart(length-1,'0')+'\0',start,length,'ascii');
  for(const path of filesIn(output)){
    const bytes=readFileSync(join(output,path)),header=Buffer.alloc(512);let name=path,prefix='';
    if(Buffer.byteLength(name)>100){const cut=path.lastIndexOf('/');name=path.slice(cut+1);prefix=path.slice(0,cut);assert(Buffer.byteLength(name)<=100&&Buffer.byteLength(prefix)<=155);}
    header.write(name,0,100);header.write(prefix,345,155);octal(header,100,8,0o644);octal(header,108,8,0);octal(header,116,8,0);octal(header,124,12,bytes.length);octal(header,136,12,0);header.fill(32,148,156);header.write('0',156);header.write('ustar\0',257);header.write('00',263);octal(header,148,8,header.reduce((a,b)=>a+b,0));
    chunks.push(header,bytes,Buffer.alloc((512-bytes.length%512)%512));
  }chunks.push(Buffer.alloc(1024));const data=gzipSync(Buffer.concat(chunks),{level:9});mkdirSync(dirname(target),{recursive:true});noLinks(dirname(target));writeFileSync(target,data,{flag:'wx'});
  return {archive_bytes:data.length,archive_sha256:sha256(data),metadata:{format:'ustar',mtime:0,uid:0,gid:0,mode:'0644',sort:'lexical',compression:'gzip level 9'},runtime_content_identical:true};
}
