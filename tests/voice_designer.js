"use strict";

const assert = require("node:assert/strict");
const {voiceShares,variationValues,blendPlan,mixSeries,designSeries,nearbySettings,readChange,targetRanges} = require("../web/voice-designer.js");
const {profile,mixProfiles,render} = require("../web/voice-morph.js");

assert.deepEqual(voiceShares([0,0,0],[0],null),[100,0,0]);
assert.deepEqual(voiceShares([0,0,0],[0,2],null),[50,0,50]);
assert.deepEqual(voiceShares([100,0,0],[0,1,2],0,70),[70,15,15]);
assert.deepEqual(voiceShares([20,20,60],[0,1,2],0,60),[60,10,30]);
const refs = ["a","b","c"].map((id,i)=>({id,url:"/audio/"+(i===2?"clips":"voices")+"/"+id+".wav",transcript:id}));
for (let i=0;i<3;i++) {
  const plan=blendPlan(refs,voiceShares([25,25,50],[0,1,2],i,100));
  assert.equal(plan.original,refs[i]);
  assert.equal(plan.original.transcript,refs[i].id);
  assert.equal(plan.parts.length,1);
}
assert.deepEqual(blendPlan(refs,[0,45,55]).parts,[
  {id:"b",kind:"voices",weight:45},{id:"c",kind:"clips",weight:55}]);
assert.equal(blendPlan([refs[0],refs[1],undefined],[50,50,0]).original,undefined);
assert.throws(()=>blendPlan(refs,[25,0,50]));
assert.deepEqual(mixSeries([50,50,0],[15,15,15],4),[[35,65,0],[45,55,0],[55,45,0],[65,35,0]]);
assert.deepEqual(mixSeries([0,60,40],[5,0,10],2),[[0,60,40],[0,60,40]]);
for (const center of [[33,33,34],[1,99,0],[0,75,25],[20,45,35]]) {
  for (const widths of [[0,0,0],[3,12,8],[0,7,8],[10,10,10]]) {
    const rows = mixSeries(center,widths,8);
    assert.equal(rows.length,8);
    for (const row of rows) {
      assert.equal(row.reduce((x,y)=>x+y),100);
      assert.ok(row.every((x,i)=>center[i] ? x>0 && x<100 && Math.abs(x-center[i])<=widths[i] : x===0));
    }
  }
}
assert.deepEqual(designSeries("a\nb","calm\nbrisk",4).map(x=>x.voice+x.style),
  ["acalm","bbrisk","abrisk","bcalm"]);
assert.deepEqual(designSeries("a","slow\nfast",2).map(x=>x.style),["slow","fast"]);
assert.deepEqual(designSeries("a\nb","",2).map(x=>x.style),["",""]);
assert.equal(new Set(designSeries("a\nb\nc","1\n2",6).map(x=>x.voice+x.style)).size,6);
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
  assert.ok(edge.every(x=>x===6)); // 0.2 is smaller than the 0.5 step.
  assert.ok(variationValues(6,-6,6,.5,1,count).every(x=>x>=5 && x<=6));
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
const targets=(text,opts={})=>targetRanges({center:defaults,text,strength:35,overrides:{},
  count:4,seconds:5,refining:true,...opts});
assert.equal(readChange("Unbekannter Wunsch").unknown.length,1);
assert.deepEqual(readChange("Mehr Resonanz, Tonhöhe und Tempo unverändert").edits,
  {resonance:1,pitch:0,tempo:0});
assert.deepEqual(readChange("Mehr Resonanz und Tempo langsamer").edits,{resonance:1,tempo:-1});
assert.deepEqual(readChange("Weniger Resonanz, nicht höher").edits,{resonance:-1,pitch:0});
assert.deepEqual(readChange("More resonance, keep pitch").edits,{resonance:1,pitch:0});
assert.deepEqual(targets("Tonhöhe -0,5 bis 0,5").ranges.pitch,[-.5,.5]);
assert.deepEqual(targets("Resonanz zwischen 5 und 15 Prozent").ranges.resonance,[5,15]);
assert.deepEqual(targets("Resonanz auf 8 %").ranges.resonance,[8,8]);
assert.deepEqual(targets("Mehr Resonanz",{strength:0}).ranges.resonance,[0,0]);
assert.ok(targets("mehr Resonanz",{strength:80}).ranges.resonance[1]>
  targets("mehr Resonanz",{strength:20}).ranges.resonance[1]);
assert.deepEqual(targets("mehr Resonanz",{overrides:{resonance:[15,5]}}).errors,["Resonance"]);
assert.deepEqual(targets("Resonanz 5 bis 15",{ceiling:12}).errors,["Resonance"]);
assert.deepEqual(targets("Tonhöhe 0,15 bis 1").errors,["Pitch"]);
assert.deepEqual(targets("Tempo 110 bis 115",{seconds:1}).errors,["Speaking speed"]);
for (const refining of [false,true]) {
  const {ranges}=targets("Weniger Resonanz",{refining,overrides:{resonance:[5,15]}});
  const rows=nearbySettings(defaults,ranges,4,5);
  assert.deepEqual(rows.map(x=>x.resonance),[5,8,12,15]);
  for (const row of rows) assert.deepEqual({...row,resonance:0},defaults);
}
const first={...defaults,resonance:8,tempo:102};
const next=targets("Etwas wärmer, mehr Resonanz, Tempo gleich lassen.",{center:first,strength:25,ceiling:20});
assert.deepEqual(next.ranges.tempo,[102,102]);
assert.deepEqual(next.ranges.resonance,[14,20]);
assert.ok(next.ranges.brightness[1]<0);
for (const row of nearbySettings(first,next.ranges,4,5)) {
  assert.equal(row.tempo,102);
  assert.ok(row.resonance>first.resonance && row.resonance<=20);
}
assert.deepEqual(targets("Resonanz nur nach oben",{center:{resonance:20},ceiling:20}).ranges.resonance,[20,20]);
assert.deepEqual(nearbySettings({}, {}, 4, 5),[]);
assert.deepEqual(nearbySettings({}, {pitch:.1}, 8, 5).map(x=>x.pitch),[-.1,.1]);
assert.deepEqual(nearbySettings({pitch:6},{pitch:.1},4,5).map(x=>x.pitch),[5.9]);
assert.deepEqual(nearbySettings({}, {tempo:2}, 8, 60).map(x=>x.tempo).sort(),[101,102]);
assert.deepEqual(nearbySettings({}, {tempo:2}, 8, 1).map(x=>x.tempo).sort(),[98,99]);
let parent = {...defaults,pitch:.9,formant:-2,brightness:6,resonance:-1};
for (let round=0;round<20;round++) {
  const rows=nearbySettings(parent,{brightness:5,formant:2,resonance:3},8,5);
  assert.equal(new Set(rows.map(x=>JSON.stringify(x))).size,8);
  for (const child of rows) {
    assert.notDeepEqual(child,parent);
    assert.equal(child.pitch,.9);
    assert.equal(child.tempo,100);
    assert.equal(child.roughness,0);
    assert.ok(Math.abs(child.brightness-parent.brightness)<=5);
    assert.ok(Math.abs(child.formant-parent.formant)<=2);
    assert.ok(Math.abs(child.resonance-parent.resonance)<=3);
  }
  parent=rows[3];
}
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
