"use strict";

const assert = require("node:assert/strict");
const {voiceShares,variationValues} = require("../web/voice-designer.js");
const {profile,mixProfiles,render} = require("../web/voice-morph.js");

assert.deepEqual(voiceShares([0,0,0],[0],null),[100,0,0]);
assert.deepEqual(voiceShares([0,0,0],[0,2],null),[50,0,50]);
assert.deepEqual(voiceShares([100,0,0],[0,1,2],0,70),[70,15,15]);
assert.deepEqual(voiceShares([20,20,60],[0,1,2],0,60),[60,10,30]);
for (const active of [[0,1],[0,2],[0,1,2]]) {
  for (const i of active) for (let share=0; share<=100; share++) {
    const w = voiceShares([33,33,34],active,i,share);
    assert.equal(w.reduce((a,b)=>a+b),100);
    assert.equal(w[i],share);
    assert.ok(w.every((x,j)=>Number.isInteger(x) && x>=0 && (!x || active.includes(j))));
  }
}

assert.deepEqual(variationValues(-1.5,-6,6,.5,0,4),[-1.5,-1.5,-1.5,-1.5]);
assert.deepEqual(variationValues(103,80,120,1,15,1),[103]);
for (const count of [2,4,8]) {
  for (const center of [-6,-.5,0,6]) {
    const values = variationValues(center,-6,6,.5,4,count);
    assert.equal(new Set(values).size,count);
    assert.ok(values.every(x=>Number.isInteger(2*x) && x>=-6 && x<=6 && Math.abs(x-center)<=4));
  }
  const rasp = variationValues(0,0,100,1,25,count);
  assert.equal(new Set(rasp).size,count);
  assert.ok(rasp.every(x=>x>=0 && x<=25));
  const edge = variationValues(6,-6,6,.5,.2,count);
  assert.equal(new Set(edge).size,count);
  assert.ok(edge.every(x=>x>=6-.5*(count-1) && x<=6));
}

const rate = 44100;
function tone(hz, colour, seconds) {
  return Float32Array.from({length:rate*seconds},(_,i)=>{
    const phase = i*2*Math.PI*hz/rate;
    return .35*Math.sin(phase)+colour*Math.sin(phase*7)+.06*Math.sin(phase*15);
  });
}
const audio = tone(155,.08,2);
const a = profile(audio), b = profile(tone(220,.11,1)), c = profile(tone(120,.23,3));
const defaults = {pitch:0,tempo:100,brightness:0,formant:0,roughness:0,resonance:0};
function design(weights,options={},third=c) {
  return render(audio,a,mixProfiles([a,b,third],weights),{...defaults,...options});
}
const original = design([100,0,0],{},null);
assert.ok(original.every((s,i)=>Math.abs(s-audio[i])<1e-6));
const pair = design([50,50,0],{},null);
assert.ok(Math.abs(profile(pair).pitch-Math.sqrt(155*220))<1);
const mixed = design([20,30,50]);
assert.equal(mixed.length,audio.length);
assert.ok(Math.abs(profile(mixed).pitch-155**.2*220**.3*120**.5)<1);
assert.ok(Math.abs(profile(design([0,0,100])).pitch-120)<1);

// With the same F0, a brighter C must still change the seventh harmonic.
function ratio(samples) {
  const component = n=>Math.abs(samples.reduce((v,s,i)=>v+s*Math.sin(2*Math.PI*155*n*i/rate),0));
  return component(7)/component(1);
}
const bright = profile(tone(155,.29,1));
assert.ok(ratio(design([0,0,100],{},bright))>ratio(original)*1.5);
const whisper = {...c,pitch:0};
assert.equal(mixProfiles([a,null,whisper],[25,0,75]).pitchMatched,false);
assert.ok(design([25,0,75],{},whisper).every(Number.isFinite));
assert.throws(()=>profile(new Float32Array(rate)));
const variation = design([100,0,0],{pitch:3,tempo:115,formant:8,brightness:10});
assert.equal(variation.length,Math.round(audio.length/1.15));
assert.ok(Math.abs(profile(variation).pitch-155*2**.25)<1);
for (const key of ["brightness","resonance","roughness","formant"]) {
  const changed = design([100,0,0],{[key]:20});
  assert.ok(changed.some((s,i)=>Math.abs(s-original[i])>.005),key);
}
for (const sign of [-1,1]) {
  const extreme = design([0,sign>0?100:0,sign<0?100:0],{pitch:sign*6,tempo:100-sign*20,
    brightness:100*sign,formant:20*sign,resonance:100*sign,roughness:100});
  assert.ok(extreme.every(s=>Number.isFinite(s) && Math.abs(s)<=1));
}
console.log("Voice designer mixing, timbre, pitch and variation tests passed");
