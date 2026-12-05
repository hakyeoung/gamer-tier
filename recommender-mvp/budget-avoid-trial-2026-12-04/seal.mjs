import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const here=new URL('./',import.meta.url),files={};
for(const name of readdirSync(here).sort())if(name!=='artifact-manifest.json')files[name]=createHash('sha256').update(readFileSync(new URL(name,here))).digest('hex');
writeFileSync(new URL('artifact-manifest.json',here),JSON.stringify({analysis_only:true,holdout_overlap:'not_checked',files},null,2)+'\n');console.log(JSON.stringify({sealed_files:Object.keys(files).length}));
