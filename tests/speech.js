"use strict";

const assert = require("node:assert/strict");
const ranges = require("../web/speech.js");
const moods = {sad:"Sad", "":"Neutral", whisper:"Whispering"};

const original = "   🎙 Hallo Ada. Schön, dich zu sehen!   ";
const rows = [{start:8,end:11,emotion:"sad"},{start:13,end:18,emotion:""}];
const marks = ranges.decode(original,rows,moods);
const selected = (text,ranges) => ranges.map(({start,end}) => text.slice(start,end));
assert.deepEqual(selected(original,marks), ["Ada","Schön"]);
assert.deepEqual(ranges.encode(original,marks), rows);
assert.deepEqual(ranges.decode(original,null,moods), []);
assert.deepEqual(ranges.decode(original,[{start:-5,end:3,emotion:"sad"},...rows,{start:4,end:9,emotion:"bad"}],moods), marks);
assert.deepEqual(ranges.trim("  Hi  ",0,6),{start:2,end:4});

for (const [after,wanted] of [
  ["👋 "+original, ["Ada","Schön"]],
  [original.replace("Hallo ",""), ["Ada","Schön"]],
  [original.replace("Ada","Anna"), ["Anna","Schön"]],
  [original.replace("Ada","Ida"), ["Ida","Schön"]],
  [original.replace("Ada","Adas"), ["Adas","Schön"]],
  [original.replace("Schön","Schöne"), ["Ada","Schöne"]],
  [original.replace("Ada",""), ["Schön"]],
  [original.replace("Schön",""), ["Ada"]],
  [original.replace("Ada","[whisper] Ada"), ["Ada","Schön"]],
  ["", []]
]) assert.deepEqual(selected(after,ranges.rebase(original,after,marks)),wanted);

const text = "Hi [pause] Ada";
const first = {start:0,end:2,emotion:"sad"};
assert.equal(ranges.error(text,first,[]),"");
assert.ok(ranges.error("Hallo!",{start:5,end:6},[]));
for (const [start,end] of [[0,2],[0,1],[0,7],[3,10],[2,3]])
  assert.ok(ranges.error(text,{start,end},[first]));
assert.equal(ranges.error(text,{start:11,end:14},[first]),"");
assert.ok(ranges.error(text,{start:11,end:14},Array(24).fill(first)));
console.log("Speech editor range tests passed");
