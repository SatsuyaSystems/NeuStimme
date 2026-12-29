"use strict";

const assert=require("node:assert/strict");
const mixer=require("../web/mix-audio.js");
const mastering=require("../web/master.js");
const songs=require("../web/song-audio.js");

function fixture(width,level) {
  const count=48000*2+311;
  const pcm=Buffer.alloc(count*2*width), header=Buffer.from(mixer.header(count));
  header.writeUInt32LE(pcm.length+36,4);
  header.writeUInt32LE(48000*width*2,28);
  header.writeUInt16LE(width*2,32);
  header.writeUInt16LE(width*8,34);
  header.writeUInt32LE(pcm.length,40);
  const max=2**(width*8-1)-1;
  for(let i=0;i<count;i++) {
    const value=level && Math.round(max*(i===48000?.999:level*Math.sin(i/15)));
    pcm.writeIntLE(value,2*i*width,width);
    pcm.writeIntLE(-value,(2*i+1)*width,width);
  }
  return new Blob([header,pcm]);
}

(async()=>{
  for(const width of [2,3]) {
    const silence=fixture(width,0);
    assert.deepEqual(await (await mastering.process(silence)).arrayBuffer(),await silence.arrayBuffer());
    const input=fixture(width,.03);
    let last=0;
    const output=await mastering.process(input,n=>{assert.ok(n>last && n<=1);last=n});
    assert.equal(last,1);
    assert.equal(output.size,input.size);
    const data=Buffer.from(await output.arrayBuffer());
    assert.deepEqual(data.subarray(0,44),Buffer.from(await input.slice(0,44).arrayBuffer()));
    const scale=2**(width*8-1);
    let peak=0;
    for(let i=44;i<data.length;i+=width*2) {
      const l=data.readIntLE(i,width), r=data.readIntLE(i+width,width);
      assert.ok(Math.abs(l+r)<=1);
      const level=Math.abs(l/scale);
      if(i<44+2*width*48000) peak=Math.max(peak,level);
      assert.ok(level<.891,"impulse exceeds ceiling");
    }
    assert.ok(peak>.07,"quiet signal was not boosted");
    const controller=new AbortController();
    await assert.rejects(mastering.process(input,()=>controller.abort(),controller.signal),{name:"AbortError"});
    await assert.rejects(mastering.process(input.slice(0,-1)),/Invalid/);
  }
  const opts={name:"ü".repeat(80),seed:4294967294,task:"hum",source:"a".repeat(32)};
  assert.deepEqual(songs.versions(opts,1),[opts]);
  const variants=songs.versions(opts,4);
  assert.deepEqual(variants.map(v=>v.seed),[4294967294,4294967295,0,1]);
  assert.ok(variants.every(v=>v.name.length<=80 && v.source===opts.source && v.task==="hum"));
  assert.equal(new Set(variants.map(v=>v.name)).size,4);

  global.t=s=>s;
  global.mixAudio=mixer;
  global.delay=async()=>{};
  global.OfflineAudioContext=class {
    constructor(channels,length,hz) {assert.equal(hz,48000)}
    async decodeAudioData() {return {length:4,numberOfChannels:1,getChannelData:()=>[2,0,-1,.5]}}
  };
  const decoded=await songs.decode(new Blob(["mic"]));
  assert.equal(decoded.size,44+16);
  assert.deepEqual([...new Int16Array(await decoded.slice(44).arrayBuffer())],
    [32767,32767,0,0,-32767,-32767,16384,16384]);
  // Simulate the microphone lifecycle, including leaving the workspace while
  // access is pending. No audio devices or network are used in CI.
  const record={querySelector:()=>({}),classList:{toggle(){}}}, pick={}, file={};
  global.$=id=>({songFile:file,songRecord:record,songImport:pick})[id];
  global.window={addEventListener(){}};
  global.stopAudio=()=>{};
  global.showMessage=(id,msg)=>{if(id==="songImportError" && msg) throw new Error(msg)};
  global.previewOnly=false;
  global.locale="de-DE";
  global.duration=()=> "0:00";
  let stops=0, uploads=0, busy;
  const stream={getTracks:()=>[{stop(){stops++}}]};
  Object.defineProperty(global,"navigator",{value:{mediaDevices:{getUserMedia:async()=>stream}},configurable:true});
  global.MediaRecorder=class {
    start(){this.state="recording"}
    stop(){
      this.state="inactive";
      this.ondataavailable({data:new Blob(["voice"])});
      this.onstop();
    }
  };
  global.refresh=async()=>{};
  global.fetch=async(path,{body,headers})=>{
    uploads++;
    assert.equal(path,"/api/music/import");
    assert.equal(headers["Content-Type"],"audio/wav");
    assert.equal(headers["X-Neustimme"],"1");
    assert.equal(body.size,60);
    return {ok:true,json:async()=>({id:"test"})};
  };
  let imported;
  const controls=songs.inputs(item=>{imported=item},flag=>{busy=flag});
  const pending=record.onclick();
  controls.cancel();
  await pending;
  assert.equal(stops,1);
  assert.equal(uploads,0);
  await record.onclick();
  assert.ok(busy && pick.disabled);
  await record.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(imported,{id:"test"});
  assert.equal(stops,2);
  assert.equal(uploads,1);
  assert.equal(busy,false);
  console.log("Mastering, stereo PCM, cancellation, microphone, import and variations passed.");
})().catch(error=>{console.error(error);process.exitCode=1});
