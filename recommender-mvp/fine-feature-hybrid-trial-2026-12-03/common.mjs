import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
export const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
export const bytes=p=>readFileSync(new URL(p,root));
export const json=p=>JSON.parse(bytes(p).toString('utf8').replace(/^\uFEFF/,''));
export const read=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
export const hash=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
export const save=(p,x)=>{const url=new URL(p,here);mkdirSync(new URL('./',url),{recursive:true});writeFileSync(url,JSON.stringify(x,null,2)+'\n');};
export const text=(p,s)=>writeFileSync(new URL(p,here),s);
export function sourceCheck(){for(const [p,h]of Object.entries(read('baseline-integrity.json').files))assert.equal(hash(bytes(p)),h,p);}
export function locks(){sourceCheck();for(const [p,h]of Object.entries(read('freeze.json').files))assert.equal(hash(readFileSync(new URL(p,here))),h,p);}
