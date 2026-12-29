"use strict";

// Render once. Preview, downloads, history and Studio all use the same WAV.
const sfxRender=(()=>{
  const rate=44100;

  function events(layer, length, seconds, seed) {
    // One random stream per layer keeps the other layers stable when editing.
    seed=Math.imul(seed,2654435761);
    const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
    const result=[], scatter=layer.play==="scatter", loop=layer.play==="loop";
    for(let start=layer.start;start<seconds;) {
      const end=loop?seconds:Math.min(start+length,seconds);
      const gain=layer.volume/100*(scatter ? .65+.35*random() : 1);
      const changes=[];
      if(loop) {
        for(let at=start+2;at<end-.5;at+=2+random()*5)
          changes.push([at,gain*(.72+.28*random())]);
      }
      result.push({start,end,gain,loop,changes});
      if(!scatter) break;
      start=end+2+random()*6;
    }
    return result;
  }

  function position(motion, fraction, turns) {
    // Web Audio's listener faces -Z. Move in metres relative to the listener.
    if(motion==="orbit") {
      const angle=2*Math.PI*fraction*turns;
      return [Math.sin(angle),.35*Math.sin(2*angle),-Math.cos(angle)];
    }
    if(motion==="approach") return [0,0,-6+5*fraction];
    if(motion==="recede") return [0,0,-1-5*fraction];
    return [(motion==="left"?-1:1)*(3*fraction-1.5),0,-.7];
  }

  function spatial(context, motion, event) {
    if(motion==="stereo") return context.destination;
    const node=context.createPanner();
    node.panningModel="HRTF";
    node.channelCountMode="explicit";
    node.channelCount=1;
    const duration=event.end-event.start;
    const turns=event.loop && motion==="orbit"?Math.max(1,Math.round(duration/12)):1;
    const points=Array.from({length:64*turns+1},(_,i)=>position(motion,i/(64*turns),turns));
    for(const [index,axis] of [node.positionX,node.positionY,node.positionZ].entries())
      axis.setValueCurveAtTime(Float32Array.from(points,p=>p[index]),event.start,duration);
    node.connect(context.destination);
    return node;
  }

  function schedule(context, buffer, seamless, layer, event) {
    const {start,end,gain,loop,changes}=event;
    const source=context.createBufferSource(), level=context.createGain();
    source.buffer=buffer;
    source.loop=loop;
    const fade=Math.min(.01,(end-start)/4);
    level.gain.setValueAtTime(0,start);
    level.gain.linearRampToValueAtTime(gain,start+fade);
    for(const [at,value] of changes) level.gain.linearRampToValueAtTime(value,at);
    level.gain.linearRampToValueAtTime(gain,end-fade);
    level.gain.linearRampToValueAtTime(0,end);
    // Effects generated with Loop already have a crossfade. For an ordinary
    // recording, soften both edges at each repeat to avoid a waveform jump.
    if(loop && !seamless && buffer.duration<end-start) {
      const edges=context.createGain();
      const width=Math.min(.005,buffer.duration/4);
      for(let at=start+buffer.duration;at<end;at+=buffer.duration) {
        edges.gain.setValueAtTime(1,at-width);
        edges.gain.linearRampToValueAtTime(0,at);
        edges.gain.linearRampToValueAtTime(1,at+width);
      }
      source.connect(edges);
      edges.connect(level);
    } else source.connect(level);
    level.connect(spatial(context,layer.motion,event));
    source.start(start);
    source.stop(end);
  }

  function wav(audio,header) {
    const left=audio.getChannelData(0), right=audio.getChannelData(1);
    // A single correction for both channels preserves distance and direction.
    let peak=.96;
    for(let i=0;i<audio.length;i++) peak=Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
    const gain=32767*.96/peak, data=new DataView(new ArrayBuffer(audio.length*4));
    for(let i=0;i<audio.length;i++) {
      data.setInt16(i*4,Math.round(left[i]*gain),true);
      data.setInt16(i*4+2,Math.round(right[i]*gain),true);
    }
    return new Blob([header(audio.length,rate),data],{type:"audio/wav"});
  }

  async function render(scene,clips) {
    const context=new OfflineAudioContext(2,Math.round(rate*scene.seconds),rate);
    const buffers=new Map();
    for(const [index,layer] of scene.layers.entries()) {
      if(!layer.volume) continue;
      const clip=clips.find(c=>c.id===layer.source);
      if(!clip) throw new Error(t("Recording missing"));
      if(!buffers.has(layer.source)) {
        const reply=await fetch(clip.url);
        if(!reply.ok) throw new Error(t("Cannot export the mix. Check the recordings."));
        buffers.set(layer.source,await context.decodeAudioData(await reply.arrayBuffer()));
      }
      const buffer=buffers.get(layer.source);
      for(const event of events(layer,buffer.duration,scene.seconds,scene.seed+index))
        schedule(context,buffer,clip.settings.loop,layer,event);
    }
    return wav(await context.startRendering(),mixAudio.header);
  }
  return {render,events,position,wav};
})();

if(typeof module!=="undefined") module.exports=sfxRender;
