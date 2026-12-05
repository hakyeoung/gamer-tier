import assert from 'node:assert/strict';
import {readFileSync,renameSync} from 'node:fs';
import {here,read,save,hash} from './common.mjs';
const f=read('freeze.json');assert.equal(readFileSync(new URL('results.jsonl',here)).length,0,'No results may exist');
assert.equal(f.files['recommender-mvp/budget-avoid-trial-2026-12-04/POLICIES.md'],'db42aa03fe399086b2f1e1e65fa42203d80f85210a0ad52497f3a88cedf35646');
save('freeze-before-evaluator-adapter-fix.json',f);
f.files['recommender-mvp/budget-avoid-trial-2026-12-04/runner.mjs']=hash(readFileSync(new URL('runner.mjs',here)));f.technical_revision='Pass original public context, rather than transformed selector context, to the unchanged evaluator';save('freeze.json',f);
renameSync(new URL('results.jsonl',here),new URL('aborted-empty-results.jsonl',here));
save('execution-notes.json',{aborted_attempt:{persisted_comparison_routes:0,reason:'Evaluator adapter supplied transformed groups instead of original members-bearing groups'},policy_or_input_or_metric_definition_changed:false,technical_adapter_fixed_before_comparison_results:true,holdout_overlap:'not_checked'});
