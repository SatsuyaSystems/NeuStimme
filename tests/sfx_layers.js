"use strict";

// Run with node on Linux or Windows, without models, sound hardware or a DOM.
const assert=require("node:assert/strict");
const effects=require("../web/sfx-render.js");
global.mixAudio=require("../web/mix-audio.js");
global.t=text=>text;

const layer={source:"rain",volume:80,start:.5,play:"once",motion:"stereo"};
const events=(play,seed=12)=>effects.events({...layer,play},3,60,seed);
const once=events("once");
assert.equal(once.length,1);
assert.deepEqual([once[0].start,once[0].end,once[0].gain],[.5,3.5,.8]);
const loop=events("loop");
assert.equal(loop.length,1);
assert.equal(loop[0].end,60);
assert.ok(loop[0].loop);
assert.ok(loop[0].changes.length>4);
assert.ok(loop[0].changes.every(([time,gain])=>time>.5 && time<60 && gain>.5 && gain<=.8));
const scatter=events("scatter");
assert.deepEqual(scatter,events("scatter"));
assert.notDeepEqual(scatter,events("scatter",13));
assert.ok(scatter.length>4);
scatter.forEach((event,index)=>{
  assert.ok(event.end<=60 && event.start<event.end);
  assert.ok(!event.loop && event.gain>=.5 && event.gain<=.8);
  if(index) {
    const gap=event.start-scatter[index-1].end;
    assert.ok(gap>=2 && gap<8);
  }
});
for(const [direction,sign] of [["left",-1],["right",1]]) {
  assert.ok(effects.position(direction,0)[0]*sign<0);
  assert.ok(effects.position(direction,1)[0]*sign>0);
}
assert.ok(effects.position("approach",0)[2]<effects.position("approach",1)[2]);
assert.ok(effects.position("recede",0)[2]>effects.position("recede",1)[2]);

// Capture calls to the browser's offline Web Audio graph. The returned samples
// let us verify that the final stereo WAV uses one common gain on both channels.
let graph;
const node=()=>({connect(to){this.output=to}});
const axis=()=>({setValueCurveAtTime(curve,start,length){Object.assign(this,{curve,start,length})}});
global.OfflineAudioContext=class {
  constructor(channels,frames,rate) {
    assert.equal(channels,2);
    assert.equal(rate,44100);
    this.frames=frames;
    this.sources=[];
    this.destination=node();
    graph=this;
  }
  async decodeAudioData(data) { return {duration:3,data} }
  createBufferSource() {
    const source={...node(),start(at){this.from=at},stop(at){this.until=at}};
    this.sources.push(source);
    return source;
  }
  createGain() {
    const points=[];
    const set=(gain,time)=>points.push([gain,time]);
    return {...node(),points,gain:{setValueAtTime:set,linearRampToValueAtTime:set}};
  }
  createPanner() {
    return {...node(),positionX:axis(),positionY:axis(),positionZ:axis()};
  }
  async startRendering() {
    return {length:this.frames,getChannelData:index=>
      new Float32Array(this.frames).fill(index===0?2:-1)};
  }
};
let loads=0;
global.fetch=async url=>{
  assert.equal(url,"/rain.wav");
  loads++;
  return {ok:true,arrayBuffer:async()=>new ArrayBuffer(16)};
};
async function check() {
  const scene={seconds:4,seed:0,layers:[
    layer,{...layer,motion:"orbit",play:"loop",start:1},
    {...layer,play:"loop",start:0},{...layer,source:"missing",volume:0}
  ]};
  const blob=await effects.render(scene,[{id:"rain",url:"/rain.wav",settings:{loop:false}}]);
  assert.equal(loads,1);
  assert.equal(graph.sources.length,3);
  const [dry,spatial,repeated]=graph.sources;
  assert.deepEqual(repeated.output.points,[[1,2.995],[0,3],[1,3.005]]);
  assert.equal(dry.output.output,graph.destination);
  assert.deepEqual(dry.output.points,[[0,.5],[.8,.51],[.8,3.49],[0,3.5]]);
  assert.ok(spatial.loop);
  assert.equal(spatial.from,1);
  assert.equal(spatial.until,4);
  const panner=spatial.output.output;
  assert.equal(panner.output,graph.destination);
  assert.equal(panner.panningModel,"HRTF");
  assert.equal(panner.positionX.start,1);
  assert.equal(panner.positionX.length,3);
  assert.ok(Math.max(...panner.positionX.curve)>.9);
  assert.ok(Math.min(...panner.positionX.curve)<-.9);
  assert.ok(Math.max(...panner.positionZ.curve)>.9);
  assert.ok(Math.min(...panner.positionZ.curve)<-.9);
  assert.equal(blob.type,"audio/wav");
  assert.equal(blob.size,44+44100*4*4);
  const wav=new DataView(await blob.arrayBuffer());
  assert.equal(wav.getUint32(24,true),44100);
  assert.equal(wav.getUint32(28,true),44100*4);
  assert.equal(wav.getUint16(22,true),2);
  assert.equal(wav.getUint16(34,true),16);
  assert.equal(wav.getUint32(40,true),blob.size-44);
  assert.equal(wav.getInt16(44,true),Math.round(32767*.96));
  assert.equal(wav.getInt16(46,true),Math.round(-32767*.48));
  await assert.rejects(effects.render(scene,[]),/Recording missing/);
  console.log("Layer timing, 3D motion, offline graph and stereo PCM export passed.");
}
check().catch(error=>{console.error(error);process.exitCode=1});
