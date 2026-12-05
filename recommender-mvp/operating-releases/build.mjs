import {buildRelease,verifyRelease,packRelease} from './lib.mjs';
const [action,...args]=process.argv.slice(2),options={};
for(let i=0;i<args.length;i++){
  const key=args[i];
  if(key==='--start-check'){options.startCheck=true;continue;}
  if(!['--output','--private-inputs','--source-root','--tar'].includes(key)||!args[i+1]||args[i+1].startsWith('--'))throw Error('Unknown or missing option: '+key);
  const name={'--output':'output','--private-inputs':'privateInputs','--source-root':'sourceRoot','--tar':'tar'}[key];if(options[name])throw Error('Duplicate option: '+key);options[name]=args[++i];
}
if(!['build','restore','verify'].includes(action))throw Error('Usage: build.mjs build|restore|verify --output <new-directory> [--private-inputs <directory>] [--tar <new-file>] [--start-check]');
if(action==='verify'&&(options.privateInputs||options.sourceRoot||options.tar))throw Error('verify accepts only --output and --start-check');
let result=action==='verify'?verifyRelease(options.output,{startCheck:options.startCheck}):buildRelease({...options,mode:action==='restore'?'snapshot':'source'});
if(action!=='verify'&&options.startCheck)result={...result,...verifyRelease(options.output,{startCheck:true})};
if(options.tar)result.packaging=packRelease(options.output,options.tar);
console.log(JSON.stringify(result,null,2));
