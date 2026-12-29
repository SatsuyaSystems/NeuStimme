"use strict";

// No DOM, GPU, external packages or recordings needed on either platform.
const assert = require("node:assert/strict");
const mix = require("../web/mix-audio.js");
const rate = 48000;
const frames = sec => Math.round(sec * rate);
const audio = (...channels) => ({
  length:channels[0].length, numberOfChannels:channels.length, sampleRate:rate,
  getChannelData:channel => channels[channel]
});
const level = (value,seconds=1) => new Float32Array(frames(seconds)).fill(value);
const clip = (source,opts={}) => ({source,start:0,offset:0,length:1,fadeIn:0,fadeOut:0,...opts});
const track = (kind,clips,opts={}) => ({kind,clips,volume:100,pan:0,mute:false,solo:false,...opts});
const near = (a,b) => assert.ok(Math.abs(a-b) < .00004, a+" != "+b);

async function sample(project,buffers) {
  const blob = await mix.wav(project,buffers);
  const size = frames(mix.duration(project))*4;
  assert.equal(blob.type,"audio/wav");
  assert.equal(blob.size,44+size);
  const wav = new DataView(await blob.arrayBuffer());
  const tag = (i,n) => String.fromCharCode(...new Uint8Array(wav.buffer,i,n));
  assert.equal(tag(0,4),"RIFF");
  assert.equal(tag(8,8),"WAVEfmt ");
  assert.equal(tag(36,4),"data");
  assert.equal(wav.getUint32(4,true),36+size);
  assert.equal(wav.getUint32(40,true),size);
  assert.equal(wav.getUint16(20,true),1);
  assert.equal(wav.getUint16(22,true),2);
  assert.equal(wav.getUint32(24,true),48000);
  assert.equal(wav.getUint16(34,true),16);
  return (time,channel=0) => wav.getInt16(44+frames(time)*4+2*channel,true)/32767;
}

// Simulate the AudioContext clock and inspect exactly what gets scheduled.
function context() {
  return {
    currentTime:10, sources:[], destination:{},
    createBuffer:(channels,n,sampleRate) => ({
      duration:n/sampleRate,
      copyToChannel(data,index) {this[index]=data;}
    }),
    createBufferSource() {
      const source = {
        start(at) {this.at=at;},
        connect(node) {this.target=node;}, disconnect() {},
        stop() {this.stopped=true;}
      };
      this.sources.push(source);
      return source;
    },
    finish(index) {
      const source = this.sources[index];
      this.currentTime = source.at + source.buffer.duration;
      source.onended();
    }
  };
}

async function main() {
  const speech = level(0,2);
  speech.fill(.2,frames(.9),frames(1.05));
  const buffers = new Map([
    ["speech",audio(speech)], ["music",audio(level(.4,4),level(-.2,4))],
    ["quiet",audio(level(.001))], ["loud",audio(level(.8),level(.4))]
  ]);
  const speaking = track("speech",[clip("speech",{offset:.6,length:.5,start:.1})],{volume:50,pan:-100});
  const bed = track("music",[clip("music",{length:3.2})]);
  const overlap = track("other",[clip("music",{fadeIn:.1,fadeOut:.4}),clip("music",{start:.25})]);
  const project = {tracks:[speaking,bed,overlap]};
  assert.equal(mix.duration(project),3.2);
  assert.equal(mix.duration({tracks:[]}),0);
  let at = await sample(project,buffers);
  near(at(.05),.6);
  near(at(.05,1),-.3);
  near(at(.95),.85);
  near(at(1.25),.4);
  near(at(2,1),-.2);
  speaking.solo = true;
  at = await sample(project,buffers);
  near(at(.39),0);
  near(at(.4),.1);
  near(at(.4,1),0);
  near(at(.55),0);
  speaking.mute = true;
  near((await sample(project,new Map()))(.45),0);
  await assert.rejects(mix.wav({tracks:[bed]},new Map()),/audio/);

  const peaked = track("other",[clip("loud"),clip("loud")],{volume:150});
  at = await sample({tracks:[peaked]},buffers);
  assert.ok(at(.5)>.9 && at(.5)<=1);
  near(at(.5,1),at(.5)/2);
  const eq = track("other",[clip("music")],{effect:"warm"});
  at = await sample({tracks:[eq]},buffers);
  near(at(.4),.4*1.4142);
  eq.effect = "bright";
  at = await sample({tracks:[eq]},buffers);
  assert.ok(at(0)>.4);
  near(at(.4),.4);

  const voice = track("speech",[clip("speech",{length:2}),clip("quiet",{start:1.6})]);
  const ducked = {tracks:[voice,bed],duck:true};
  at = await sample(ducked,buffers);
  near(at(.2),.4);
  near(at(.89),.22);
  near(at(1),.3);
  near(at(1,1),.15);
  near(at(1.1),.1);
  assert.ok(at(1.25)>.1 && at(1.25)<.4);
  near(at(2),.401);
  voice.mute = true;
  near((await sample(ducked,buffers))(1),.4);
  voice.mute = false;

  bed.effect = "warm";
  bed.clips[0].fadeIn = 1.5;
  bed.clips[0].fadeOut = 1.1;
  at = await sample(ducked,buffers);
  const ctx = context(), from = 1.123;
  let ended = 0;
  const monitor = {};
  const playback = mix.play(ctx,ducked,buffers,from,()=>ended++,monitor);
  assert.equal(ctx.sources.length,2);
  near(playback.position(),from);
  ctx.currentTime = ctx.sources[0].at + .15;
  near(playback.position(),from+.15);
  bed.mute = true; // Already playing a snapshot.
  ctx.finish(0);
  assert.equal(ctx.sources.length,3);
  for (const [i,source] of ctx.sources.entries()) {
    assert.equal(source.target,monitor);
    near(source.at,ctx.sources[0].at+i);
    for (let j=0; j<source.buffer[0].length; j+=233) {
      for (const ch of [0,1]) near(source.buffer[ch][j],at(from+i+j/rate,ch));
    }
  }
  ctx.finish(1);
  ctx.finish(2);
  assert.equal(ended,1);
  near(playback.position(),3.2);
  const next = mix.play(ctx,ducked,buffers,0,()=>ended++);
  assert.equal(ctx.sources[3].target,ctx.destination);
  ctx.currentTime = ctx.sources[3].at + .7;
  next.stop();
  next.stop();
  ctx.currentTime += 1;
  near(next.position(),.7);
  assert.ok(ctx.sources.slice(3).every(s=>s.stopped && !s.onended));
  assert.equal(ended,1);
  const controller = new AbortController();
  await assert.rejects(mix.wav(ducked,buffers,f=>{
    assert.ok(f>0 && f<1);
    controller.abort();
  },controller.signal),{name:"AbortError"});
  console.log("Studio preview and WAV mix checks passed");
}

main().catch(error=>{console.error(error); process.exitCode=1;});
