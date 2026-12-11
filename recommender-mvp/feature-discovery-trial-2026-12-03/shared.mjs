import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {loadRelease} from '../experience-value-trial-2026-12-03/common.mjs';
import {createPilot} from '../user-test/session.mjs';
import {reference} from '../development-expansion-stage2-2026-12-01/experiment.mjs';
import {CANDIDATE_POLICY,candidateAppids} from '../candidate-context.mjs';
export {loadRelease,candidateAppids};
export const here=new URL('./',import.meta.url),root=new URL('../../',import.meta.url);
export const read=p=>JSON.parse(readFileSync(new URL(p,here),'utf8'));
export const save=(p,x)=>writeFileSync(new URL(p,here),JSON.stringify(x,null,2)+'\n');
export const hash=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
export function lockCheck(){const lock=read('freeze.json');for(const [p,h]of Object.entries(lock.files))assert.equal(hash(readFileSync(new URL(p,here))),h,p);for(const [p,h]of Object.entries(lock.source_files))assert.equal(hash(readFileSync(new URL(p,root))),h,p);return lock;}
export async function pilotFor(release,config){return createPilot({synthetic:true,release,candidatePolicy:CANDIDATE_POLICY,...(config.refs.length||config.owned.length?{referenceInput:reference(config.refs,config.owned,release.features.games.map(g=>g.appid))}:{})});}
export const compactGame=g=>({appid:g.appid,name:g.name,status:g.status,positive:g.positive,concerns:g.concerns,
 missing:g.missing.filter(m=>m.blocking_worth_trying),core_experience_question:g.core_experience_question,
 objective_core:g.objective_core,sufficiency:g.sufficiency});
