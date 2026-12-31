"use strict";

// Local reference processing. Only A supplies speech frames. Other voices supply
// statistics so that different words, lengths and pauses need no alignment.
const rate = 44100, size = 2048, half = size/2, hop = size/4;
const limit = (x, low, high) => Math.min(high, Math.max(low, x));
const hann = Float64Array.from({length:size}, (_,i)=>.5-.5*Math.cos(2*Math.PI*i/size));
const cosine = hann.map((_,i)=>Math.cos(2*Math.PI*i/size));
const sine = hann.map((_,i)=>Math.sin(2*Math.PI*i/size));

function fft(real, imag, inverse=false) {
  for (let i=1,j=0; i<size; i++) {
    let bit = half;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j ^= bit;
    if (i<j) {
      [real[i],real[j]] = [real[j],real[i]];
      [imag[i],imag[j]] = [imag[j],imag[i]];
    }
  }
  for (let n=1; n<size; n*=2) {
    const stride = half/n;
    for (let start=0; start<size; start+=2*n) {
      for (let i=start,k=0; i<start+n; i++,k+=stride) {
        const c = cosine[k], s = inverse ? sine[k] : -sine[k];
        const j = i+n, x = real[j]*c-imag[j]*s, y = real[j]*s+imag[j]*c;
        real[j] = real[i]-x;
        imag[j] = imag[i]-y;
        real[i] += x;
        imag[i] += y;
      }
    }
  }
}

// Smooth magnitudes over several harmonics to separate the vocal tract
// envelope from pitch. Store one log amplitude per ~172 Hz.
const bins = half/8+1;
function spectrum(audio, pos, real, imag, envelope) {
  imag.fill(0);
  for (let i=0; i<size; i++) real[i] = (audio[pos+i] || 0)*hann[i];
  fft(real,imag);
  envelope.fill(0);
  for (let k=0; k<half; k++) {
    const magnitude = Math.sqrt(real[k]**2 + imag[k]**2);
    const i = k>>3, t = (k%8)/8;
    envelope[i] += magnitude*(1-t);
    envelope[i+1] += magnitude*t;
  }
  envelope[0] *= 2;
  envelope[bins-1] *= 2;
  let previous = envelope[0];
  for (let i=0; i<bins; i++) {
    const current = envelope[i];
    envelope[i] = Math.log(1e-6 + .25*(previous+2*current+(envelope[i+1]??current)));
    previous = current;
  }
}

// Normalized autocorrelation on a low-pass, decimated copy. Reject unvoiced
// frames and prefer the first strong peak over multiples of the period.
function fundamental(audio, pos) {
  const x = new Float64Array(220);
  let mean = 0;
  for (let i=0; i<x.length; i++) {
    for (let j=0; j<9; j++) x[i] += audio[pos+9*i+j];
    mean += x[i]/x.length;
  }
  for (let i=0; i<x.length; i++) x[i] -= mean;
  const scores = new Float64Array(79);
  for (let lag=10; lag<scores.length; lag++) {
    let xy = 0, power = 0;
    for (let i=lag; i<x.length; i++) {
      xy += x[i]*x[i-lag];
      power += x[i]**2+x[i-lag]**2;
    }
    scores[lag] = 2*xy/(power+1e-12);
  }
  let best = 0;
  for (let i=11; i<scores.length-1; i++) {
    if (scores[i]>=scores[i-1] && scores[i]>scores[i+1] && scores[i]>.57 &&
        scores[i]>scores[best]+.08) best = i;
  }
  if (!best) return 0;
  const a = scores[best-1], b = scores[best], c = scores[best+1];
  return rate/9/(best+.5*(a-c)/(a-2*b+c));
}

function profile(audio) {
  const real = new Float64Array(size), imag = new Float64Array(size);
  const mean = new Float64Array(bins), envelope = new Float64Array(bins);
  const pitches = [];
  let peak = 0, weight = 0;
  for (let i=0; i<audio.length; i++) peak = Math.max(peak,Math.abs(audio[i]));
  const stride = Math.max(half,Math.floor((audio.length-size)/400));
  for (let pos=0; pos+size<=audio.length; pos+=stride) {
    let power = 0;
    for (let i=0; i<size; i++) power += audio[pos+i]**2;
    const rms = Math.sqrt(power/size);
    if (!rms || rms < peak*.025) continue;
    const pitch = fundamental(audio,pos);
    if (pitch) pitches.push(pitch);
    spectrum(audio,pos,real,imag,envelope);
    const w = pitch ? 1 : .25, level = Math.log(rms);
    for (let i=0; i<bins; i++) mean[i] += (envelope[i]-level)*w;
    weight += w;
  }
  if (!weight) throw new Error("No usable speech");
  for (let i=0; i<bins; i++) mean[i] /= weight;
  pitches.sort((a,b)=>a-b);
  return {mean, pitch:pitches.length>=3 ? pitches[pitches.length>>1] : 0};
}

function at(values, x) {
  if (x>=values.length-1) return values[values.length-1];
  const i = Math.floor(x);
  return values[i]+(values[i+1]-values[i])*(x-i);
}

function shape(audio, a, target, opts, pitch) {
  const real = new Float64Array(size), imag = new Float64Array(size);
  const envelope = new Float64Array(bins), gain = new Float64Array(bins);
  const result = new Float32Array(audio.length);
  // Compensate for the resampling below. Shift the changing vowel envelope
  // separately from the long-term colour to avoid applying the target tilt twice.
  const warp = pitch/(1+opts.formant/100);
  const tract = limit(2**(.22*target.shift/12),.86,1.16);
  const offset = gain.map((_,i)=>{
    const x = i*warp;
    const tilt = opts.brightness*.01*limit(Math.log2((i+1)*pitch/7)*.32,-.8,.85);
    return limit(at(target.mean,x)-at(a.mean,x/tract),-1.25,1.25)+tilt;
  });
  for (let pos=hop-size; pos<audio.length; pos+=hop) {
    spectrum(audio,pos,real,imag,envelope);
    for (let i=0; i<bins; i++) {
      const x = i*warp/tract;
      const local = at(envelope,x);
      const contrast = local-(at(envelope,Math.max(0,x-3))+at(envelope,x+3))*.5;
      const change = local-envelope[i]+offset[i]+opts.resonance*.005*contrast;
      // Leave high-frequency noise and sibilants largely intact.
      const strength = limit((65-i*pitch)/28,0,1);
      gain[i] = Math.exp(limit(change,-1.7,1.7)*strength);
    }
    for (let k=0; k<size; k++) {
      const g = at(gain,Math.min(k,size-k)/8);
      real[k] *= g;
      imag[k] *= g;
    }
    fft(real,imag,true);
    // Four overlapping Hann windows sum to 1.5 after analysis and synthesis.
    for (let i=Math.max(0,-pos); i<Math.min(size,audio.length-pos); i++)
      result[pos+i] += real[i]*hann[i]/(size*1.5);
  }
  return result;
}

// Band-limited pitch shift with a small polyphase windowed-sinc filter.
function resample(audio, ratio) {
  if (ratio===1) return audio;
  const cutoff = Math.min(1,1/ratio);
  const filters = Array.from({length:256},(_,phase)=>{
    const taps = new Float64Array(24);
    let sum = 0;
    for (let j=0; j<taps.length; j++) {
      const x = (j-11-phase/256)*Math.PI;
      taps[j] = (x ? Math.sin(cutoff*x)/x : cutoff)*(.5+.5*Math.cos(x/12));
      sum += taps[j];
    }
    return taps.map(v=>v/sum);
  });
  const result = new Float32Array(Math.round(audio.length/ratio));
  for (let i=0; i<result.length; i++) {
    const pos = i*ratio, base = Math.floor(pos), taps = filters[Math.floor((pos-base)*256)];
    let sum = 0;
    for (let j=0; j<taps.length; j++) sum += taps[j]*(audio[base+j-11] || 0);
    result[i] = sum;
  }
  return result;
}

// Waveform-similarity overlap-add. Match each join near its absolute time
// position to preserve intonation without accumulating timing errors.
function stretch(audio, length) {
  if (length===audio.length) return audio;
  const step = 960, radius = 540;
  const output = new Float32Array(length);
  const fade = Float32Array.from({length:step},(_,i)=>.5-.5*Math.cos(Math.PI*i/step));
  output.set(audio.subarray(0,step*2));
  for (let pos=step; pos+step<length; pos+=step) {
    const count = Math.min(step*2,length-pos);
    const center = Math.min(audio.length-count,Math.round(pos*audio.length/length));
    let best = center, score = -Infinity;
    if (pos+count===length) best = audio.length-count;
    else {
      for (const stride of [6,1]) {
        const start = stride===1 ? best-6 : center-radius;
        const end = Math.min(audio.length-count,stride===1 ? best+6 : center+radius);
        for (let candidate=Math.max(0,start); candidate<=end; candidate+=stride) {
          let cross = 0, energy = 0;
          for (let j=0; j<step; j+=6) {
            const x = output[pos+j], y = audio[candidate+j];
            cross += x*y;
            energy += x*x+y*y;
          }
          const match = 2*cross/(energy+1e-12)-.12*((candidate-center)/radius)**2;
          if (match>score) { score=match; best=candidate; }
        }
      }
    }
    for (let j=0; j<count; j++) {
      const x = audio[best+j];
      if (j<step) output[pos+j] += fade[j]*(x-output[pos+j]);
      else output[pos+j] = x;
    }
  }
  return output;
}

// Interpolate log spectral envelopes and pitch in semitones. Missing
// fundamentals (e.g. whispers) still contribute to timbre, without detuning A.
function mixProfiles(profiles, weights) {
  const mean = new Float64Array(bins), a = profiles[0];
  let shift = 0, pitchMatched = true;
  profiles.forEach((p,index)=>{
    const w = weights[index]/100;
    if (!w) return;
    for (let i=0; i<bins; i++) mean[i] += w*p.mean[i];
    if (a.pitch && p.pitch) shift += w*limit(12*Math.log2(p.pitch/a.pitch),-8,8);
    else if (index) pitchMatched = false;
  });
  return {mean,shift,pitchMatched};
}

function render(audio, a, target, opts) {
  // Avoid resampling for tiny fluctuations in the F0 estimate.
  const shift = limit(target.shift+opts.pitch,-10,10);
  const pitch = Math.abs(shift)<.03 ? 1 : 2**(shift/12);
  const shaped = shape(audio,a,target,opts,pitch);
  const length = limit(Math.round(audio.length*100/opts.tempo),rate,60*rate);
  const output = stretch(resample(shaped,pitch),length);
  let peak = 0, original = 0, power = 0;
  for (let i=0; i<output.length; i++) {
    if (opts.roughness) {
      const t = 2*Math.PI*i/rate;
      output[i] *= 1+opts.roughness*.003*(Math.sin(37*t)+.6*Math.sin(61*t));
    }
    peak = Math.max(peak,Math.abs(output[i]));
    power += output[i]**2;
  }
  for (let i=0; i<audio.length; i++) original += audio[i]**2;
  if (!(peak>0)) throw new Error("Empty output");
  const gain = Math.min(.98/peak,Math.sqrt(original/audio.length*output.length/power));
  for (let i=0; i<output.length; i++) output[i] *= gain;
  return output;
}

if (typeof module!=="undefined") module.exports = {profile,mixProfiles,render};
else self.onmessage = ({data:{sources, weights, settings}})=>{
  const profiles = sources.map(audio=>audio && profile(audio));
  const target = mixProfiles(profiles,weights);
  for (const opts of settings) {
    const samples = render(sources[0],profiles[0],target,opts);
    self.postMessage({samples,pitchMatched:target.pitchMatched},[samples.buffer]);
  }
};
