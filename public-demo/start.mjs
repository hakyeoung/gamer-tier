import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createPublicDemo} from './runtime.mjs';
const args=process.argv.slice(2),options={port:3310,steam:'mock'};
for(let i=0;i<args.length;i+=2){assert(['--port','--steam'].includes(args[i])&&args[i+1],'Usage: node public-demo/start.mjs [--port 3310] [--steam mock|disabled]');options[args[i].slice(2)]=args[i+1];}
const local=resolve('local');mkdirSync(local,{recursive:true});const work=mkdtempSync(join(local,'public-demo-'));
const demo=await createPublicDemo({output:join(work,'runtime'),dataRoot:join(work,'synthetic-data'),port:Number(options.port),steam:options.steam});
console.log(JSON.stringify({url:demo.origin,synthetic:true,steam:options.steam,live_steam_api:false,third_party_media:false,work}));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>demo.server.close());
