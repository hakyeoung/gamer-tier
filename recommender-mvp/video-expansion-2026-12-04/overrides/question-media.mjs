import {officialPlayback} from './official-steam-playback.mjs';
// Display-only, explicitly approved question bindings. Legacy result media is separate.
import { readFileSync } from 'node:fs';
const registry=JSON.parse(readFileSync(new URL('./question-media-v1.json',import.meta.url),'utf8'));
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const bounded=(s,d)=>Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.start>=0&&s.end>s.start&&s.end<=d;
export function validateQuestionMediaRegistry(data) {
 if(data?.schema_version!=='question-media-registry/1'||typeof data.version!=='string'||!Array.isArray(data.videos)||!Array.isArray(data.links))throw Error('Invalid question media registry');
 const videos=new Map();
 for(const v of data.videos) {
  if(!Number.isSafeInteger(v.appid)||videos.has(v.id)||!officialPlayback(v)||!Number.isFinite(v.duration)||v.duration<=0)throw Error('Invalid question media source');
  videos.set(v.id,v);
 }
 const keys=new Set();
 for(const l of data.links) {
  const key=l.question_id+'/'+(l.target_id??'');
  if(keys.has(key)||!['A','B'].includes(l.assessment)||!['core_experience','experience'].includes(l.kind)||!Array.isArray(l.required_evidence)||!l.required_evidence.length||!l.scenes?.length)throw Error('Invalid question media link');
  keys.add(key);
  for(const s of l.scenes) {
   const v=videos.get(s.video_id);
   if(!v||v.appid!==l.appid||!bounded(s,v.duration)||!bounded(s.evidence_range,v.duration)||s.start>s.evidence_range.start||s.end<s.evidence_range.end)throw Error('Invalid question media range');
  }
 }
 return true;
}
validateQuestionMediaRegistry(registry);
export const questionMediaRegistry=()=>structuredClone(registry);
export function questionMediaKey(task,index=0) {
 const q=task.question;
 if(task.kind==='activity_group')return `activity:${task.key??q.id??'choice'}`;
 if(task.kind==='core_experience')return `core:${q.appid}:${q.evidence_ref}/`;
 const t=q.targets?.[index];return `${q.id}@${q.version}/${t?.facet_id??t?.experience_id??t?.question_id??''}`;
}
export function questionMediaFor(task,index=0) {
 if(!['core_experience','experience'].includes(task.kind))return null;
 const q=task.question,key=questionMediaKey(task,index);
 const l=registry.links.find(l=>`${l.question_id}/${l.target_id??''}`===key&&l.kind===task.kind);
 if(!l)return null;
 if(task.kind==='core_experience'&&(q.appid!==l.appid||q.evidence_ref!==l.core_evidence_ref))return null;
 if(task.kind==='experience'&&q.appid!==undefined&&q.appid!==l.appid)return null;
 const facts=task.kind==='core_experience'?q.context:q.bindings?.filter(b=>b.usable&&b.appid===l.appid&&b.source_status==='confirmed').flatMap(b=>b.dimensions??[]);
 if(!l.required_evidence.every(required=>facts?.some(f=>f.dimension===required.dimension&&f.evidence_ref===required.evidence_ref&&f.status==='confirmed')))return null;
 const media=[];
 for(const s of l.scenes) {
  let m=media.find(m=>m.id===s.video_id);
  if(!m){const {registration,...source}=registry.videos.find(v=>v.id===s.video_id);m={...source,registration:{url:registration.url,streaming_id:registration.streaming_id},description:'',scenes:[]};media.push(m);}
  m.scenes.push(structuredClone(s));
 }
 return {schema_version:'question-media/1',mapping_version:registry.version,question_key:key,appid:l.appid,
  assessment:l.assessment,required_text_policy:l.required_text_policy,limitation:l.limitation,media};
}
export function questionMediaSnapshot(task,index=0) {
 return {schema_version:'question-media-snapshot/1',question_key:questionMediaKey(task,index),gameplay_help:questionMediaFor(task,index)};
}
// Validate stored shape and identity, not equality to today's mapping. A saved exposure owns its media.
export function validQuestionMediaSnapshot(snapshot,task,index=0) {
 if(!object(snapshot)||snapshot.schema_version!=='question-media-snapshot/1'||snapshot.question_key!==questionMediaKey(task,index))return false;
 const h=snapshot.gameplay_help;if(h===null)return true;
 if(!object(h)||h.schema_version!=='question-media/1'||h.question_key!==snapshot.question_key||!Array.isArray(h.media)||!h.media.length||typeof h.mapping_version!=='string')return false;
 const q=task.question,appid=task.kind==='core_experience'?q.appid:
   q.bindings?.some(b=>b.appid===h.appid&&b.usable&&b.source_status==='confirmed')?h.appid:null;
 if(h.appid!==appid)return false;
 return h.media.every(v=>v.appid===appid&&typeof v.id==='string'&&officialPlayback(v)&&Number.isFinite(v.duration)&&Array.isArray(v.scenes)&&v.scenes.length&&v.scenes.every(s=>bounded(s,v.duration)&&s.video_id===v.id));
}
