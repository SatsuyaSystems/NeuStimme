"use strict";

// Offline mastering for the editor's canonical 48 kHz stereo WAVs.
// Read one second at a time, keeping filters and envelopes across boundaries.
const mastering = (() => {
  const rate=48000, limit=.89;
  const gain=db=>10**(db/20);
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  const coefficient=frequency=>1-Math.exp(-2*Math.PI*frequency/rate);
  const low=coefficient(150), air=coefficient(3600), sub=coefficient(22);

  async function process(blob, progress=()=>{}, signal) {
    signal?.throwIfAborted();
    const header=await blob.slice(0,44).arrayBuffer(), h=new DataView(header);
    if(header.byteLength!==44) throw new Error("Invalid mix audio.");
    const width=h.getUint16(34,true)/8, frames=(blob.size-44)/(2*width);
    if(![2,3].includes(width) || !Number.isInteger(frames) || frames<1 || frames>rate*1800 ||
       h.getUint32(0)!==0x52494646 || h.getUint32(4,true)!==blob.size-8 ||
       h.getUint32(8)!==0x57415645 || h.getUint32(12)!==0x666d7420 ||
       h.getUint32(16,true)!==16 || h.getUint16(20,true)!==1 || h.getUint16(22,true)!==2 ||
       h.getUint32(24,true)!==rate || h.getUint32(28,true)!==rate*width*2 || h.getUint16(32,true)!==width*2 ||
       h.getUint32(36)!==0x64617461 || h.getUint32(40,true)!==blob.size-44) throw new Error("Invalid mix audio.");
    const scale=2**(width*8-1), buffer=new Float32Array(rate*2);
    const parts=[header];
    async function pass(index, visit) {
      let last=performance.now();
      for(let start=0; start<frames; start+=rate) {
        signal?.throwIfAborted();
        const count=Math.min(rate,frames-start)*2, offset=44+start*2*width;
        const view=new DataView(await blob.slice(offset,offset+count*width).arrayBuffer());
        for(let i=0,p=0;i<count;i++,p+=width) {
          const value=width===2?view.getInt16(p,true):view.getUint16(p,true)+65536*view.getInt8(p+2);
          buffer[i]=value/scale;
        }
        visit(count);
        if(index===1) {
          for(let i=0,p=0;i<count;i++,p+=width) {
            const sample=Math.round(buffer[i]*scale);
            view.setUint16(p,sample,true);
            if(width===3) view.setInt8(p+2,sample>>16);
          }
          parts.push(new Blob([view]));
        }
        progress((index+(start+count/2)/frames)/2);
        if(performance.now()-last>25) {
          await new Promise(resolve=>setTimeout(resolve,0));
          last=performance.now();
        }
      }
      signal?.throwIfAborted();
    }

    // Ignore pauses and very quiet tails when choosing the reference level.
    const windows=[], bass=[0,0], top=[0,0], dc=[0,0];
    let bassPower=0, airPower=0, power=0, loudest=0;
    await pass(0,count=>{
      for(let first=0; first<count; first+=rate/2) {
        const end=Math.min(first+rate/2,count);
        let sum=0;
        for(let i=first;i<end;i++) {
          const c=i&1, x=buffer[i];
          bass[c]+=(x-bass[c])*low;
          top[c]+=(x-top[c])*air;
          bassPower+=bass[c]*bass[c];
          airPower+=(x-top[c])**2;
          sum+=x*x;
        }
        power+=sum;
        const mean=sum/(end-first);
        loudest=Math.max(loudest,mean);
        windows.push(mean);
      }
    });
    const active=windows.filter(v=>v>Math.max(1e-7,loudest*.01));
    const rms=Math.sqrt(active.reduce((sum,v)=>sum+v,0)/(active.length||1));
    const normalize=rms?clamp(.16/rms,.15,4):1;
    const shelf=(energy,target)=>!power?0:gain(clamp(4*Math.log10(target*power/Math.max(energy,1e-9)),-3,3))-1;
    const lowGain=shelf(bassPower,.25), highGain=shelf(airPower,.085);
    bass.fill(0); top.fill(0);
    // Link left and right gain. Compress sustained passages, then catch peaks
    // with an immediate ceiling and a slower release to prevent hard clipping.
    const attack=1-Math.exp(-1/(.012*rate)), release=1-Math.exp(-1/(.16*rate));
    let envelope=0, limiter=1;
    await pass(1,count=>{
      for(let i=0;i<count;i+=2) {
        for(let c=0;c<2;c++) {
          dc[c]+=(buffer[i+c]-dc[c])*sub;
          const x=buffer[i+c]-dc[c];
          bass[c]+=(x-bass[c])*low;
          top[c]+=(x-top[c])*air;
          buffer[i+c]=(x+bass[c]*lowGain+(x-top[c])*highGain)*normalize;
        }
        const peak=Math.max(Math.abs(buffer[i]),Math.abs(buffer[i+1]));
        envelope+=(peak-envelope)*(peak>envelope?attack:release);
        const compression=envelope>.35?Math.sqrt(.35/envelope):1;
        limiter=Math.min(limiter+(1-limiter)*release,limit/Math.max(1e-8,peak*compression));
        const level=limiter*compression;
        buffer[i]*=level;
        buffer[i+1]*=level;
      }
    });
    return new Blob(parts,{type:"audio/wav"});
  }
  return {process};
})();
if(typeof module!=="undefined") module.exports=mastering;
