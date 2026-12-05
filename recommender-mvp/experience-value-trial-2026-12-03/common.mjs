import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {CatalogReleases} from '../catalog-releases.mjs';
export const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
export const read=p=>JSON.parse(readFileSync(new URL(p,here),'utf8').replace(/^\uFEFF/,''));
export const hash=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
export const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
export const fileHash=p=>hash(readFileSync(new URL(p,here)));
export const rootHash=p=>hash(readFileSync(new URL(p,root)));
export async function loadRelease(){
 const loader=new CatalogReleases({read:u=>readFileSync(u.pathname.endsWith('/catalog-releases/index.json')?new URL('../development-expansion-stage3-2026-12-02/release-index.json',here):u)});
 const release=await loader.load('development-thirty-stage-three-v1');
 const allowed=JSON.parse(readFileSync(new URL('roguelike-dataset/data-store/experiments/development_input.json',root),'utf8')).games.map(g=>g.game_id);
 assert.equal(allowed.length,30);assert.deepEqual(new Set(release.features.games.map(g=>g.appid)),new Set(allowed));return release;
}
export function checkLock(){
 const lock=read('freeze.json');
 for(const [p,sha]of Object.entries(lock.files))assert.equal(fileHash(p),sha,'frozen input/code changed: '+p);
 for(const [p,sha]of Object.entries(lock.protected_sources))assert.equal(rootHash(p),sha,'source changed: '+p);
 return lock;
}
