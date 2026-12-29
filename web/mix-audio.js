"use strict";

// Preview and export share the same 48 kHz stereo renderer. Work a second at
// a time so long projects don't require a second, full-length float buffer.
const mixAudio = (() => {
  const rate = 48000;
  const frame = seconds => Math.round(seconds * rate);
  const duration = project => {
    let end = 0;
    for (const track of project.tracks) {
      for (const clip of track.clips) end = Math.max(end, clip.start + clip.length);
    }
    return frame(end) / rate;
  };

  function prepare(project, buffers) {
    const solo = project.tracks.some(track => track.solo);
    const clips = [];
    for (const track of project.tracks) {
      if (track.mute || (solo && !track.solo) || !track.volume) continue;
      const gain = track.volume / 100, pan = track.pan / 100;
      const bright = track.effect === "bright";
      const cutoff = bright ? 3000 : track.effect === "warm" ? 300 : 0;
      const alpha = 1 - Math.exp(-2 * Math.PI * cutoff / rate);
      for (const clip of track.clips) {
        const audio = buffers.get(clip.source);
        if (!audio || audio.sampleRate !== rate) throw new Error("Missing or incompatible audio.");
        const start = frame(clip.start), offset = frame(clip.offset);
        const end = Math.min(frame(clip.start + clip.length), start + audio.length - offset);
        clips.push({
          kind:track.kind, start, end, offset, alpha, bright,
          fadeIn:frame(clip.fadeIn), fadeOut:frame(clip.fadeOut),
          left:audio.getChannelData(0), right:audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0),
          gainL:gain * Math.min(1,1-pan), gainR:gain * Math.min(1,1+pan)
        });
      }
    }
    return clips;
  }

  function sum(clips, first, count) {
    const left = new Float32Array(count), right = new Float32Array(count);
    for (const c of clips) {
      const begin = Math.max(c.start, first), end = Math.min(c.end, first+count);
      if (begin >= end) continue;
      // Reconstruct the one-pole EQ state from the preceding source samples.
      // Starting mid-clip (seek, next block) must not restart its fades or EQ.
      let lowL = 0, lowR = 0;
      const preRoll = c.alpha ? Math.max(c.start, begin-frame(.015)) : begin;
      for (let i=preRoll; i<end; i++) {
        const source = c.offset + i-c.start;
        let l = c.left[source], r = c.right[source];
        if (c.alpha) {
          lowL += c.alpha * (l-lowL);
          lowR += c.alpha * (r-lowR);
          // A gentle shelf boost of about 3 dB.
          l += .4142 * (c.bright ? l-lowL : lowL);
          r += .4142 * (c.bright ? r-lowR : lowR);
        }
        if (i < begin) continue;
        let fade = 1;
        if (i-c.start < c.fadeIn) fade *= (i-c.start) / c.fadeIn;
        if (c.end-i <= c.fadeOut) fade *= (c.end-i-1) / c.fadeOut;
        left[i-first] += l * fade * c.gainL;
        right[i-first] += r * fade * c.gainR;
      }
    }
    return [left,right];
  }

  function duckMix(groups, first, count) {
    // Measure the actual speech bus in 5 ms windows aligned to the timeline.
    // Include the surrounding windows so even a seek into a pause reproduces
    // the same 25 ms attack, 100 ms hold and 250 ms release as the export.
    const step = frame(.005), attack = 5, hold = 20, release = 50;
    const start = (Math.floor(first/step) - hold - release) * step;
    const windows = Math.ceil((first+count-start)/step) + attack + 1;
    const [speechL,speechR] = sum(groups.speech,start,windows*step);
    const envelope = new Float32Array(windows);
    let last = -Infinity;
    for (let i=0; i<windows; i++) {
      let energy = 0;
      for (let j=i*step; j<(i+1)*step; j++) {
        energy += speechL[j] ** 2 + speechR[j] ** 2;
      }
      if (energy >= 2 * step * .01 ** 2) last = i;  // -40 dB RMS
      envelope[i] = Math.max(0, Math.min(1, 1-(i-last-hold)/release));
    }
    for (let i=windows-2; i>=0; i--) {
      envelope[i] = Math.max(envelope[i], envelope[i+1]-1/attack);
    }
    const [musicL,musicR] = sum(groups.music,first,count);
    const [left,right] = sum(groups.other,first,count);
    for (let i=0; i<count; i++) {
      const j = first-start+i, w = Math.floor(j/step);
      const duck = envelope[w] + (envelope[w+1]-envelope[w]) * (j%step)/step;
      const gain = 1 - .75 * duck;
      left[i] += speechL[j] + musicL[i]*gain;
      right[i] += speechR[j] + musicR[i]*gain;
    }
    return [left,right];
  }

  function renderer(project, buffers) {
    const clips = prepare(project,buffers);
    const groups = {speech:[], music:[], other:[]};
    for (const clip of clips) groups[clip.kind].push(clip);
    const duck = project.duck && groups.speech.length && groups.music.length;
    return (first,count) => {
      const [left,right] = duck ? duckMix(groups,first,count) : sum(clips,first,count);
      // A linked soft ceiling keeps stereo balance and leaves quiet mixes alone.
      for (let i=0; i<count; i++) {
        const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
        if (peak > .9) {
          const gain = (1 - .01/(peak-.8)) / peak;
          left[i] *= gain;
          right[i] *= gain;
        }
      }
      return [left,right];
    };
  }

  function play(context, project, buffers, fromSeconds=0, onEnded=()=>{}, destination=context.destination) {
    const render = renderer(project,buffers);
    const total = frame(duration(project));
    const from = Math.max(0, Math.min(total, frame(fromSeconds)));
    const scheduled = new Set();
    let cursor = from, origin = null, stopped = false, frozen = from/rate;
    function position() {
      if (stopped || origin === null) return frozen;
      return Math.max(from/rate, Math.min(cursor/rate, context.currentTime-origin));
    }
    function stop() {
      frozen = position();
      stopped = true;
      for (const source of scheduled) {
        source.onended = null;
        source.stop();
        source.disconnect();
      }
      scheduled.clear();
    }
    function schedule() {
      if (stopped) return;
      while (cursor < total && scheduled.size < 2) {
        const n = Math.min(rate,total-cursor);
        const [left,right] = render(cursor,n);
        const buffer = context.createBuffer(2,n,rate);
        buffer.copyToChannel(left,0);
        buffer.copyToChannel(right,1);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(destination);
        source.onended = () => {
          scheduled.delete(source);
          source.disconnect();
          schedule();
        };
        if (origin === null || origin + cursor/rate < context.currentTime) {
          origin = context.currentTime + .015 - cursor/rate;
        }
        source.start(origin + cursor/rate);
        scheduled.add(source);
        cursor += n;
      }
      if (!scheduled.size) {
        frozen = total/rate;
        stopped = true;
        onEnded();
      }
    }
    if (from === total) queueMicrotask(schedule);
    else schedule();
    return {stop,position};
  }

  function header(frames, sampleRate=rate) {
    const view = new DataView(new ArrayBuffer(44));
    const word = (offset,value) => view.setUint16(offset,value,true);
    const number = (offset,value) => view.setUint32(offset,value,true);
    const tag = (offset,text) => {
      for (let i=0; i<text.length; i++) view.setUint8(offset+i,text.charCodeAt(i));
    };
    tag(0,"RIFF"); number(4,36+frames*4); tag(8,"WAVEfmt "); number(16,16);
    word(20,1); word(22,2); number(24,sampleRate); number(28,sampleRate*4); word(32,4); word(34,16);
    tag(36,"data"); number(40,frames*4);
    return view.buffer;
  }

  async function wav(project, buffers, onProgress=()=>{}, signal) {
    signal?.throwIfAborted();
    const render = renderer(project,buffers);
    const total = frame(duration(project)), parts = [header(total)];
    let lastYield = performance.now();
    for (let first=0; first<total; first+=rate) {
      const count = Math.min(rate,total-first);
      const [left,right] = render(first,count);
      const view = new DataView(new ArrayBuffer(count*4));
      for (let i=0; i<count; i++) {
        view.setInt16(i*4, Math.round(left[i]*32767), true);
        view.setInt16(i*4+2, Math.round(right[i]*32767), true);
      }
      parts.push(new Blob([view.buffer]));
      onProgress((first+count)/total);
      if (performance.now()-lastYield > 25) {
        await new Promise(resolve=>setTimeout(resolve,0));
        lastYield = performance.now();
      }
      signal?.throwIfAborted();
    }
    return new Blob(parts,{type:"audio/wav"});
  }

  return {duration,play,wav,header};
})();

if (typeof module !== "undefined") module.exports = mixAudio;
