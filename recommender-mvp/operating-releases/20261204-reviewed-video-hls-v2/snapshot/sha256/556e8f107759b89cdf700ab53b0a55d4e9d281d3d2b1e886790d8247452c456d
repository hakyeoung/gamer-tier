import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {slotKey} from '../experience-questions.mjs';
import {candidateAppids} from '../candidate-context.mjs';

export const REFERENCE_RESULT_CONTRACT='web-result-integrity/3';
const versions=new Map([[1,new URL('./reference-examples/v1.json',import.meta.url)]]);
const contextFor=(version,bytes)=>({schema_version:'reference-presentation/1',
 policy_id:'reviewed-reference-cues/1',mapping_version:version,
 mapping_sha256:createHash('sha256').update(bytes).digest('hex')});

// This module runs only after Fine selects a question. It neither adds bindings
// nor writes preferences. Keep archived versions immutable for session recovery.
export class ReferenceExamples {
 currentContext(){return this.context(1);}
 context(version){
  if(!versions.has(version))throw Error('Unsupported reference mapping');
  return contextFor(version,readFileSync(versions.get(version)));
 }
 entries(context){
  if(!context||!isDeepStrictEqual(context,this.context(context.mapping_version)))throw Error('Reference context changed');
  const data=JSON.parse(readFileSync(versions.get(context.mapping_version),'utf8'));
  if(data.schema_version!==context.policy_id||data.version!==context.mapping_version)throw Error('Reference mapping changed');
  return data.entries;
 }
 exampleFor(context,pilot,task,index){
  const entries=this.entries(context), setup=pilot.activity?.setup;
  if(task.kind!=='experience'||setup?.schema_version!=='activity-discovery/2'||setup.anchor_selection!=='enjoyed_played/1')return null;
  const semantic=slotKey(task.question.targets[index]), remaining=new Set(candidateAppids(pilot));
  if(!task.question.bindings.some(b=>b.usable&&b.target===semantic&&remaining.has(b.appid)))return null;
  const definition=pilot.planner.registry.questions.find(q=>q.id===task.question.id&&q.version===task.question.version);
  if(!definition)return null;
  const full=pilot.planner.resolve(definition), catalog=pilot.features.games;
  const suitable=entries.filter(e=>e.question_id===task.question.id&&e.question_version===task.question.version&&e.semantic_key===semantic&&
   setup.anchors.includes(e.appid)&&setup.library_snapshot.some(g=>g.appid===e.appid&&g.played==='yes')&&
   e.role==='general_expected_preference'&&e.source_status==='confirmed'&&
   catalog.some(g=>g.appid===e.appid&&g.name===e.name)&&
   full.bindings.some(b=>b.appid===e.appid&&b.target===semantic&&b.usable&&b.source_status==='confirmed'&&b.scope===e.scope&&
    isDeepStrictEqual(e.evidence,b.dimensions.map(d=>({dimension:d.dimension,evidence_ref:d.evidence_ref,status:d.status,description:d.description})))&&
    b.dimensions.every(d=>d.status==='confirmed')));
  suitable.sort((a,b)=>a.review_priority-b.review_priority||catalog.findIndex(g=>g.appid===a.appid)-catalog.findIndex(g=>g.appid===b.appid));
  return suitable.length?{...structuredClone(suitable[0]),mapping_version:context.mapping_version,mapping_sha256:context.mapping_sha256}:null;
 }
}
