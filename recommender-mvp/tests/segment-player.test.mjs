import test from 'node:test';
import assert from 'node:assert/strict';
import { createSegmentPlayer } from '../web/public/segment-player.mjs';
class Video extends EventTarget {
 constructor(){super();this.attributes=new Map();this.readyState=1;this.duration=60;this.paused=true;this.seeking=false;this.position=0;this.playbackRate=1;this.loads=0;}
 set src(v){this.attributes.set('src',v);}get src(){return this.attributes.get('src');}
 getAttribute(k){return this.attributes.get(k)??null;}removeAttribute(k){this.attributes.delete(k);}
 get currentTime(){return this.position;}set currentTime(v){if(this.rejectSeek)throw Error('seek failed');this.position=v;this.seeking=true;this.emit('seeking');queueMicrotask(()=>{this.seeking=false;this.emit('seeked');});}
 emit(e){this.dispatchEvent(new Event(e));}load(){this.loads++;}
 pause(){const was=this.paused;this.paused=true;if(!was)this.emit('pause');}
 play(){if(this.block)return Promise.reject(Object.assign(Error('blocked'),{name:'NotAllowedError'}));this.paused=false;this.emit('play');return this.stall?new Promise(()=>{}):Promise.resolve();}
 advance(t){this.position=t;this.emit('timeupdate');}
}
const source={id:'a',playback_url:'https://cdn.akamai.steamstatic.com/a.mp4'},scene={id:'one',start:10,end:12,label:'one'};
const tick=()=>new Promise(r=>setImmediate(r));
test('first click seeks to the scene and continues past its reviewed end; native resume keeps position',async()=>{
 const v=new Video(),p=createSegmentPlayer(v);assert(v.paused);assert.equal(v.src,undefined);
 await p.select(source,scene);assert.equal(v.currentTime,10);assert(!v.paused);
 v.advance(12.02);assert(!v.paused);assert.equal(p.state().status,'playing');
 v.pause();await v.play();await tick();assert.equal(v.currentTime,12.02);assert(!v.paused);p.dispose();
});
test('rapid new selections cancel pending metadata/seek work and keep only the last scene',async()=>{
 const v=new Video();v.readyState=0;const p=createSegmentPlayer(v);
 const first=p.select(source,scene),second=p.select(source,{id:'two',start:20,end:24,label:'two'});
 v.readyState=1;v.emit('loadedmetadata');await Promise.all([first,second]);assert.equal(v.currentTime,20);
 v.advance(21);assert(!v.paused);v.advance(24.5);assert(!v.paused);assert.equal(p.state().scene.id,'two');p.dispose();
});
test('native scrub, pause/resume and restart use ordinary playback without separate modes',async()=>{
 const v=new Video(),p=createSegmentPlayer(v);await p.select(source,scene);
 v.advance(10.5);v.pause();await v.play();assert.equal(v.currentTime,10.5);
 v.currentTime=11;await tick();v.advance(13);assert(!v.paused);
 v.pause();v.currentTime=25;await tick();assert(v.paused);await v.play();assert.equal(v.currentTime,25);
 await p.restart();assert.equal(v.currentTime,0);assert.equal(p.state().scene,null);v.advance(14);assert(!v.paused);p.dispose();
});
test('blocked playback, metadata timeout and seek failure are finite errors independent of question answers',async()=>{
 for(const kind of ['blocked','timeout','seek','stall','seekTimeout','cdn']) {
  const v=new Video(),errors=[];
  if(kind==='blocked')v.block=true;if(kind==='timeout')v.readyState=0;if(kind==='seek')v.rejectSeek=true;if(kind==='stall')v.stall=true;
  if(kind==='seekTimeout')Object.defineProperty(v,'currentTime',{get:()=>0,set:()=>{v.seeking=true;queueMicrotask(()=>v.emit('seeked'));}});
  if(kind==='cdn'){v.readyState=0;queueMicrotask(()=>v.emit('error'));}
  const p=createSegmentPlayer(v,{timeoutMs:12,onError:e=>errors.push(e.message)});await p.select(source,scene);
  assert.equal(errors.length,1);assert(['blocked','error'].includes(p.state().status));assert(v.paused);p.dispose();
 }
});
test('rapid source changes ignore superseded playback rejection and restart the selected original',async()=>{
 const v=new Video(),errors=[];let rejectOld;
 const nativePlay=v.play.bind(v);v.play=()=>new Promise((resolve,reject)=>{rejectOld=reject;});
 const p=createSegmentPlayer(v,{onError:e=>errors.push(e)}),old=p.select(source,scene);await tick();
 v.play=nativePlay;const next={id:'b',playback_url:'https://cdn.akamai.steamstatic.com/b.mp4'};
 await p.select(next,{id:'two',start:22,end:23});rejectOld(Error('old playback failed'));await old;
 assert.equal(v.src,next.playback_url);assert.equal(v.currentTime,22);assert.deepEqual(errors,[]);
 v.advance(26);assert(!v.paused);await p.restart();assert.equal(v.src,next.playback_url);assert.equal(v.currentTime,0);p.dispose();
});
test('scene end is never read by the player and only the native original end ends playback',async()=>{
 const v=new Video(),p=createSegmentPlayer(v);
 await p.select(source,{id:'start-only',start:5,get end(){throw Error('reviewed end is not a playback boundary');}});
 v.advance(59);assert(!v.paused);v.pause();v.emit('ended');assert.equal(p.state().status,'ended');p.dispose();
});
test('dispose aborts pending loading and removes listeners so old questions cannot start playback',async()=>{
 const v=new Video();v.readyState=0;const p=createSegmentPlayer(v);const loading=p.select(source,scene);p.dispose();
 v.readyState=1;v.emit('loadedmetadata');await loading;await tick();assert(v.paused);assert.equal(v.getAttribute('src'),null);
 await p.select(source,scene);assert(v.paused);
});
