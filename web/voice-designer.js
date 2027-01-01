"use strict";

// Distribute the remainder proportionally. Keep the sum exactly 100 even
// when a previously soloed source is turned down.
function voiceShares(weights, active, moved, value) {
  const others = active.filter(i=>i!==moved);
  const sum = others.reduce((n,i)=>n+weights[i],0);
  const result = weights.map(()=>0);
  let remaining = 100;
  if (moved!==null) {
    result[moved] = others.length ? value : 100;
    remaining -= result[moved];
  }
  let allocated = 0;
  others.forEach((i,j)=>{
    result[i] = j===others.length-1 ? remaining-allocated :
      Math.round(remaining*(sum ? weights[i]/sum : 1/others.length));
    allocated += result[i];
  });
  return result;
}

// Never enlarge a range to get more distinct steps than it actually contains.
function variationValues(center, min, max, step, spread, count) {
  if (count===1 || !spread) return Array(count).fill(center);
  const left = Math.floor(Math.min(spread,center-min)/step);
  const right = Math.floor(Math.min(spread,max-center)/step);
  return Array.from({length:count},(_,i)=>center+step*(Math.round((left+right)*i/(count-1))-left));
}

// Move weight only between participating sources. A third voice can be
// locked, or varied independently within the feasible part of the simplex.
function mixSeries(center, limits, count) {
  const range = center.map((v,i)=>v ? limits[i] : 0);
  const candidates = [];
  for (let a=-range[0];a<=range[0];a++) for (let b=-range[1];b<=range[1];b++) {
    if (Math.abs(a+b)>range[2]) continue;
    const row = [center[0]+a,center[1]+b,center[2]-a-b];
    if (row.every((v,i)=>center[i] ? v>=1 && v<100 : v===0)) candidates.push(row);
  }
  if (count===1 || candidates.length===1) return Array(count).fill(center);
  if (range.filter(Boolean).length<=2) {
    return Array.from({length:count},(_,i)=>candidates[Math.round((candidates.length-1)*i/(count-1))]);
  }
  // Spread the samples across the allowed area, including its extremes.
  const distance = (x,y)=>x.reduce((sum,v,i)=>sum+(v-y[i])**2,0);
  const chosen = [];
  while (chosen.length<Math.min(count,candidates.length)) {
    let best,score=-1;
    for (const row of candidates) {
      const d = chosen.length ? Math.min(...chosen.map(other=>distance(row,other))) : distance(center,row);
      if (d>score) { best=row; score=d; }
    }
    chosen.push(best);
  }
  return Array.from({length:count},(_,i)=>chosen[i%chosen.length]);
}

function designSeries(tone,style,count) {
  const lines = text=>text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const voices = lines(tone), styles = lines(style);
  if (!styles.length) styles.push("");
  // Walk the diagonal until a pair would repeat, then offset the style.
  let cycle = Math.max(1,voices.length);
  while (cycle%styles.length) cycle += Math.max(1,voices.length);
  return Array.from({length:count},(_,i)=>({
    voice:voices[i%voices.length],
    style:styles[(i+Math.floor(i/cycle))%styles.length]
  }));
}

// A zero share must never supply audio, words, rhythm or a transcript.
function blendPlan(items, shares) {
  const parts = items.flatMap((item,i)=>item && shares[i]>0 ?
    [{id:item.id,kind:item.url.startsWith("/audio/clips/")?"clips":"voices",weight:shares[i]}] : []);
  if (parts.reduce((sum,p)=>sum+p.weight,0)!==100) throw new Error("Invalid shares");
  return {parts,original:items[shares.indexOf(100)]};
}

const soundControls = {
  pitch:["Pitch",-6,6,.5,0,4], formant:["Formants",-20,20,1,0,14],
  brightness:["Brightness",-100,100,1,0,70], resonance:["Resonance",-100,100,1,0,65],
  roughness:["Roughness",0,100,1,0,50], tempo:["Speaking speed",80,120,1,100,15]
};

// Local, inspectable descriptions of acoustic changes. Explicit control names
// take priority over indirect descriptions such as "warm" or "full".
const controlWords = {
  pitch:/\b(tonhoehe|stimmlage|tonlage|stimmhoehe|pitch|lage)\b/,
  formant:/\b(formant(?:en|s)?|vokaltrakt)\b/,
  brightness:/\b(helligkeit|brillanz|brightness|hoehen)\b/,
  resonance:/\b(resonanz(?:en)?|brustresonanz|resonance|klangfuelle|fuelle)\b/,
  roughness:/\b(rauheit|rauhigkeit|rauigkeit|roughness|rasp)\b/,
  tempo:/\b(tempo|sprechtempo|geschwindigkeit|sprechgeschwindigkeit|speed|pace)\b/
};
const toneWords = [
  [/\b(hoeher|hoch|higher|anheben)\w*\b/,{pitch:1}],
  [/\b(tief|tiefer|niedriger|lower|deeper|deep)\w*\b/,{pitch:-1}],
  [/\b(schnell|flott|zuegig|rascher|faster|quicker|brisk)\w*\b/,{tempo:1}],
  [/\b(langsam|bedaechtig|gemachlich|gemaechlich|slower|slow)\w*\b/,{tempo:-1}],
  [/\b(hell|strahlend|brillant|bright)\w*\b/,{brightness:1}],
  [/\b(dunkel|dunkler|dunkle|dumpf|dark)\w*\b/,{brightness:-1}],
  [/\b(warm|waerm)\w*\b/,{brightness:-.55,resonance:.55,formant:-.3}],
  [/\b(weich|sanft|mild|soft|gentl|smooth|geschmeidig)\w*\b/,{brightness:-.5,roughness:-.65,resonance:-.2}],
  [/\b(rau|rauher|rauer|heiser|kratzig|koernig|rauchig|raspy|raspier|rough|gravelly|husky|smoky)\w*\b/,{roughness:.9}],
  [/\b(glatt|clean|sauber)\w*\b/,{roughness:-1}],
  [/\b(klar|clear|praezis|deutlich|crisp)\w*\b/,{brightness:.55,roughness:-.45}],
  [/\b(resonant|resonanzreich|klangvoll|voll|satt|sonor|kraeftig|fuellig|vollmundig|full|rich)\w*\b/,{resonance:1}],
  [/\b(duenn|schlank|thin|lighter|leichtfuessig)\w*\b/,{resonance:-.7,formant:.3}],
  [/\b(nasal|naesel)\w*\b/,{resonance:.55,formant:.55}],
  [/\b(rund|weichzeichn|mellow)\w*\b/,{brightness:-.4,resonance:.4}],
  [/\b(ruhig|entspannt|gelassen|calm|relaxed)\w*\b/,{tempo:-.55,brightness:-.25}],
  [/\b(lebendig|dynamisch|energisch|lively|energetic)\w*\b/,{tempo:.6,brightness:.45}],
];
function readChange(text) {
  const clean = text.toLowerCase().replaceAll("ä","ae").replaceAll("ö","oe").replaceAll("ü","ue")
    .replaceAll("ß","ss").replace(/(\d),(\d)/g,"$1.$2");
  const edits = {}, explicit = {}, fixed = new Set(), unknown = [], targets={};
  const clauses = clean.replace(/\b(zwischen|between)\s*([+-]?\d+(?:\.\d+)?)\s*%?\s*(?:und|and)\b/g,"$2 bis ")
    .replace(/\b(ohne|without|mit mehr|mit weniger)\b/g,", $1")
    .replace(/\b(\w+)\s+(?:und|and)\s+(\w+)\b/g,(match,a,b,index,line)=>{
      const property = word=>Object.values(controlWords).some(pattern=>pattern.test(word));
      const before=line.slice(0,index).split(/[,;!\n.]/).at(-1).trim();
      const after=line.slice(index+match.length).split(/[,;!\n.]/)[0].trim();
      if (before && after && /\b(mehr|weniger|more|less|hoehere|niedrigere)\b/.test(before)) return match;
      return property(a) && property(b) ? a+" "+b : match;
    });
  for (const raw of clauses.split(/[,;!\n]|\.(?!\d)|\b(?:und|aber|jedoch|sowie|and|but|while|sondern|dafuer)\b/)) {
    const phrase = raw.trim();
    if (!phrase) continue;
    const keys = Object.keys(controlWords).filter(k=>controlWords[k].test(phrase));
    const interval=phrase.match(/([+-]?\d+(?:\.\d+)?)\s*%?\s*(?:bis|to|…|–|-)\s*([+-]?\d+(?:\.\d+)?)/);
    if (keys.length===1 && interval) {
      targets[keys[0]]=[+interval[1],+interval[2]];
      continue;
    }
    const exact=phrase.match(/(?:\bauf\s+|\bto\s+|^|\s)([+-]?\d+(?:\.\d+)?)\s*(?:%|halbtoene?|semitones?)?$/);
    if (keys.length===1 && exact && !/\b(nicht|kein|ohne|not|no|without|um|by)\b/.test(phrase)) {
      targets[keys[0]]=[+exact[1],+exact[1]];
      continue;
    }
    const lock = /\b(?:gleich|gleichbleibend|unveraendert|beibehalten|behalten|fest|fix|konstant|nicht aendern|nicht veraendern|keep|same|unchanged|fixed|preserve|lassen wie|so lassen)\b/.test(phrase);
    const negative = /\b(weniger|senken|absenken|reduzier\w*|verringern|runter|nach unten|niedriger\w*|schwaecher\w*|decrease|less|reduce|lower|down|langsamer|tiefer\w*|verlangsamen|flacher|zuruecknehmen)\b/.test(phrase);
    const positive = /\b(mehr|erhoeh\w*|verstaerk\w*|anheb\w*|steigern|hoch|nach oben|hoeher\w*|staerker\w*|increase|raise|more|up|higher|faster|schneller|beschleunigen)\b/.test(phrase);
    const negate = /\b(nicht|kein|keine|keinen|ohne|not|no|without)\b/.test(phrase);
    const scale = /\b(minimal|hauch|kaum|winzig|slightly|subtle)\b/.test(phrase) ? .3 :
      /\b(leicht|etwas|bisschen|wenig|dezent|little|bit|slight)\b/.test(phrase) ? .55 : 1;
    let matched = false;
    if (keys.length && (lock || negate || negative || positive)) {
      for (const key of keys) {
        if (lock || negate) fixed.add(key);
        else explicit[key]=(negative?-1:1)*scale;
      }
      matched = true;
    } else {
      for (const [pattern,changes] of toneWords) {
        if (!pattern.test(phrase)) continue;
        matched = true;
        for (const [k,v] of Object.entries(changes)) {
          if (negate || lock) fixed.add(k);
          else edits[k]=(edits[k] || 0)+v*scale*(/\b(less|weniger|zu|too)\b/.test(phrase)?-1:1);
        }
      }
    }
    if (!matched) unknown.push(phrase);
  }
  Object.assign(edits,explicit);
  for (const key of fixed) edits[key]=0;
  return {edits,unknown,targets};
}

function targetRanges({center, text, strength, overrides, count, seconds, refining, ceiling=100}) {
  const {edits,unknown,targets} = readChange(text);
  const ranges = {}, errors = [], limits = {};
  const automatic = refining ? {pitch:.4,formant:2,brightness:5,resonance:3} : {pitch:1,brightness:8,formant:3};
  for (const [key,[label,min,max,,initial,extent]] of Object.entries(soundControls)) {
    const step = key==="pitch" ? .1 : 1;
    const v = center[key] ?? initial;
    const snap = n=>Math.round(n/step)*step;
    const round = n=>Math.round(n*10)/10;
    let lo = min, hi = max;
    if (key==="tempo") {
      lo=Math.max(lo,Math.ceil(seconds*100/60));
      hi=Math.min(hi,Math.floor(seconds*100));
    }
    const distance = Math.floor((max-initial)*ceiling/(100*step)+1e-8)*step;
    lo=round(Math.max(lo,initial-distance));
    hi=round(Math.min(hi,initial+distance));
    limits[key]=[lo,hi];
    let a=v, b=v;
    if (text.trim()) {
      const direction=Math.max(-1,Math.min(1,edits[key] || 0));
      const shift=extent*direction*strength/100;
      const end=round(v+snap(shift));
      const start=count===1 ? end : round(v+Math.sign(shift)*Math.min(Math.abs(end-v),Math.max(step,snap(Math.abs(shift)*.35))));
      a=Math.min(start,end);
      b=Math.max(start,end);
    } else if (count>1) {
      a-=automatic[key] || 0;
      b+=automatic[key] || 0;
    }
    // Keep an out-of-bounds centre from quietly reversing a requested direction.
    const clip = n=>round(Math.min(hi,Math.max(lo,n)));
    if (overrides[key] || targets[key]) {
      [a,b]=overrides[key] || targets[key];
      if (![a,b].every(n=>Number.isFinite(n) && Math.abs(n-snap(n))<1e-7) || a>b || a<lo || b>hi)
        errors.push(label);
    } else {
      if ((v>hi && a>hi) || (v<lo && b<lo)) errors.push(label);
      a=clip(a);
      b=clip(b);
    }
    ranges[key]=[a,b];
  }
  return {ranges,errors,limits,unknown,recognized:!!(Object.keys(edits).length || Object.keys(targets).length),
    numeric:!!Object.keys(targets).length};
}

// Each generation uses absolute settings on one original recording. Keep
// the selected take out of the new set and never silently widen a range.
function nearbySettings(center, spreads, count, seconds) {
  const keys = Object.keys(soundControls);
  const axes = keys.map(key=>{
    const [,low,high,,initial] = soundControls[key];
    const origin = center[key] ?? initial, step = key==="pitch" ? .1 : 1;
    const amount = spreads[key] || 0;
    const [a,b] = Array.isArray(amount) ? amount : [origin-amount,origin+amount];
    if (!Number.isFinite(a) || !Number.isFinite(b) || a>b) return [];
    const values = [];
    for (let i=Math.ceil(Math.max(a,low)/step-1e-7);i<=Math.floor(Math.min(b,high)/step+1e-7);i++) {
      const v = Math.round(i*step*10)/10 || 0;
      if (v<low || v>high) continue;
      if (key==="tempo" && (seconds*100/v<1 || seconds*100/v>60)) continue;
      values.push(v);
    }
    return values;
  });
  if (axes.some(axis=>!axis.length)) return [];
  const rows = new Map();
  function add(values) {
    if (count>1 && values.every((v,i)=>v===(center[keys[i]] ?? soundControls[keys[i]][4]))) return;
    rows.set(values.join(","),Object.fromEntries(keys.map((k,i)=>[k,values[i]])));
  }
  // Cover both ends of each interval, varying the combinations per run.
  const primary=axes.findIndex(axis=>axis.length>1);
  const samples = axes.map((axis,k)=>{
    const picks = Array.from({length:count},(_,i)=>axis[Math.round((axis.length-1)*(count===1 ? .5 : i/(count-1)))]);
    if (k!==primary) for (let i=picks.length-1;i>0;i--) {
      const j = Math.floor(Math.random()*(i+1));
      [picks[i],picks[j]] = [picks[j],picks[i]];
    }
    return picks;
  });
  for (let i=0;i<count;i++) add(samples.map(axis=>axis[i]));
  // Small intervals can round several picks to the same value.
  const size = axes.reduce((n,axis)=>n*axis.length,1);
  for (let n=0;n<size && rows.size<count;n++) {
    let pos=n;
    add(axes.map(axis=>{
      const value=axis[pos%axis.length];
      pos=Math.floor(pos/axis.length);
      return value;
    }));
  }
  const result=[...rows.values()];
  if (primary>=0) result.sort((a,b)=>a[keys[primary]]-b[keys[primary]]);
  return result;
}

let openVoiceStudio;
if (typeof module!=="undefined") module.exports = {voiceShares,variationValues,blendPlan,mixSeries,designSeries,nearbySettings,readChange,targetRanges};
else (()=>{
  const panel = $("designer"), player = $("designPlayer"), name = $("designName");
  const controls = $("designControls"), style = $("designStyle");
  const choices = $("designChoices"), submit = $("designSubmit");
  const prompt = $("designPrompt"), sample = $("designSample"), baseVoice = $("designBase");
  const promptTab = $("designPromptTab"), mixTab = $("designMixTab"), transcript = $("designTranscript");
  const listen = $("designListen");
  const balance = $("blendBalance"), blendText = $("blendText"), third = $("designThird");
  let draft, mixPreview, promptPreview, history = [], compareUrl;
  $("designLang").value = lang==="de"?"German":"English";
  const labels = ["Voice A","Voice B","Voice C"];
  let library, job, results = [], selected, url, lastSlider, proportions;
  const source = i=>library.find(item=>item.id===sources[i].select.value);

  function display(field, text) {
    field.closest(".slider").querySelector("output").textContent = text;
    field.setAttribute("aria-valuetext",text);
    const span = field.max-field.min;
    field.style.setProperty("--fill",(span ? 100*(+field.value-field.min)/span : 0)+"%");
  }

  const sources = labels.map((label,i)=>{
    const row = $("designSource").content.firstElementChild.cloneNode(true);
    const select = row.querySelector("select"), range = row.querySelector("input");
    const button = row.querySelector("button");
    select.id = "designVoice"+i;
    row.querySelector("label").htmlFor = select.id;
    row.querySelector("label").textContent = t(label);
    range.id = "designShare"+i;
    range.setAttribute("aria-label",t(label)+" · "+t("Share"));
    row.querySelector("output").htmlFor.add(range.id);
    button.setAttribute("aria-label",t("Preview")+" · "+t(label));
    select.onchange = ()=>{
      if (i===1 && !select.value && sources[2].select.value) {
        select.value = sources[2].select.value;
        sources[2].select.value = "";
      }
      if (i && !sources[2].select.value) third.setAttribute("aria-expanded","false");
      updateSources();
    };
    range.oninput = ()=>{
      // Reusing rounded values on every input event would slowly push the
      // smaller of the remaining shares to zero during a drag.
      if (lastSlider!==i) proportions = weights();
      lastSlider = i;
      assignShares(voiceShares(proportions,active(),i,+range.value));
    };
    button.onclick = ()=>playSource(source(i),button);
    $("designSources").append(row);
    return {select,range,button,row};
  });
  let playing;
  async function playSource(item,button) {
    if (!listen.paused && playing===button) return listen.pause();
    stopAudio();
    playing = button;
    listen.src = item.url;
    try { await listen.play(); }
    catch (error) { if (error.name!=="AbortError") showMessage("designError",t("Cannot play the preview.")); }
  }
  listen.onplay = listen.onpause = ()=>{
    for (const button of panel.querySelectorAll(".designSource button, .designLibraryItem .round"))
      symbol(button,!listen.paused && playing===button ? "pause" : "play");
  };

  function renderLibrary() {
    $("designNoVoices").hidden = !!state.voices.length;
    $("designLibraryList").replaceChildren(...state.voices.map(item=>{
      const row = $("designLibraryItem").content.firstElementChild.cloneNode(true);
      const play = row.querySelector(".round");
      row.querySelector("strong").textContent = item.name;
      row.querySelector(".meta").textContent = duration(Math.round(item.seconds));
      play.setAttribute("aria-label",t("Preview {name}").replace("{name}",()=>item.name));
      play.onclick = ()=>playSource(item,play);
      row.querySelector(".link").onclick = ()=>openVoiceStudio({base:item});
      return row;
    }));
  }

  const specs = soundControls;
  const sliders = {};
  for (const [key,[label,min,max,step,initial]] of Object.entries(specs)) {
    const row = $("designSlider").content.firstElementChild.cloneNode(true);
    const field = row.querySelector("input");
    Object.assign(field,{id:"design-"+key,min,max,step,value:initial});
    row.querySelector("label").htmlFor = field.id;
    row.querySelector("label").textContent = t(label);
    row.querySelector("output").htmlFor.add(field.id);
    field.oninput = ()=>{ showValue(key); batchControls(); };
    $("designSliders").append(row);
    sliders[key] = field;
  }
  function showValue(key) {
    const field = sliders[key], value = +field.value;
    display(field,key==="pitch" ? signed(value)+t(Math.abs(value)===1?" semitone":" semitones")
      : (["tempo","roughness"].includes(key) ? value : signed(value))+" %");
  }
  function apply(values) {
    for (const [key,field] of Object.entries(sliders)) {
      field.value = values[key] ?? specs[key][4];
      showValue(key);
    }
  }
  function preset(values) { apply(values); batchControls(); }
  $("designYoung").onclick = ()=>preset({pitch:2,formant:9,brightness:22,tempo:105});
  $("designMature").onclick = ()=>preset({pitch:-2,formant:-7,brightness:-16,roughness:18,tempo:95});
  $("designReset").onclick = ()=>preset({});

  const weights = ()=>sources.map(s=>+s.range.value);
  const active = ()=>sources.map((s,i)=>i).filter(i=>sources[i].select.value);
  const blendLabel = i=>source(i).name+" · "+sources[i].range.value+" %";
  function quickMix(i) {
    lastSlider = null;
    assignShares(voiceShares([0,0,0],active(),i,100));
  }
  $("designEqual").onclick = ()=>quickMix(null);
  balance.oninput = ()=>{
    assignShares([100-Number(balance.value),Number(balance.value),0]);
  };
  third.onclick = ()=>{
    const show = third.getAttribute("aria-expanded")!=="true";
    third.setAttribute("aria-expanded",String(show));
    if (!show) sources[2].select.value = "";
    updateSources(!show);
    if (show) sources[2].select.focus();
  };
  function displayMix() {
    const enabled = active(), mix = enabled.length>1, pair = enabled.length===2;
    const solo = weights().indexOf(100);
    $("designBlend").hidden = !mix;
    $("designEffects").hidden = mix;
    $("designRender").hidden = !mix && !$("designEffects").open;
    $("designEqual").hidden = !mix;
    $("blendPair").hidden = !pair;
    $("blendBar").hidden = enabled.length!==3;
    $("blendTextBox").hidden = solo>=0;
    if (pair) {
      balance.value = weights()[1];
      balance.style.setProperty("--fill",balance.value+"%");
      balance.setAttribute("aria-valuetext",blendLabel(0)+", "+blendLabel(1));
      $("blendLeft").textContent = blendLabel(0);
      $("blendRight").textContent = blendLabel(1);
    }
    sources.forEach(({range},i)=>{
      range.parentElement.hidden = enabled.length!==3;
      $("blendBar").children[i].style.width = range.value+"%";
    });
    for (const [i,button] of [...$("blendPresets").children].entries())
      button.setAttribute("aria-pressed",String(i===solo));
    $("blendNote").textContent = solo>=0 ? t("Original recording and transcript")+" · "+source(solo).name :
      t("0% excludes a voice. At 100% you hear the unmodified original instead of the sample text.");
    batchControls();
  }
  $("designEffects").ontoggle = ()=>{ if (!job && library?.length) displayMix(); };
  function assignShares(values) {
    sources.forEach(({range},i)=>{
      range.value = values[i];
      display(range,values[i]+" %");
    });
    displayMix();
  }
  function updateSources(reset=true) {
    listen.pause();
    if (reset && $("designPromptForm").hidden) clearResults();
    lastSlider = null;
    const enabled = active();
    for (const {select,range,button} of sources) {
      for (const option of select.options)
        option.disabled = !!option.value && sources.some(s=>s.select!==select && s.select.value===option.value);
      range.disabled = !select.value || enabled.length===1;
      button.disabled = !select.value;
      select.disabled = !select.value && enabled.length===library.length;
      select.title = select.selectedOptions[0].textContent;
    }
    const showThird = enabled.length===3 || (enabled.length===2 && third.getAttribute("aria-expanded")==="true");
    third.hidden = library.length<3 || enabled.length<2;
    third.setAttribute("aria-expanded",String(showThird));
    third.textContent = t(showThird?"Remove third voice":"+ Third voice");
    sources[2].row.hidden = !showThird;
    $("designSources").classList.toggle("trio",showThird);
    $("blendPresets").replaceChildren(...enabled.map(i=>{
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "100 % "+source(i).name;
      button.title = button.textContent;
      button.onclick = ()=>quickMix(i);
      return button;
    }));
    for (const i of enabled) {
      const {button,range} = sources[i];
      button.setAttribute("aria-label",t("Original")+" · "+source(i).name);
      button.title = button.getAttribute("aria-label");
      range.setAttribute("aria-label",t("Share")+" · "+source(i).name);
    }
    if (reset) assignShares(voiceShares([0,0,0],enabled,null));
    else displayMix();
    // Keep the entire transcript within the library's 1–60 second limits.
    const seconds = source(0).seconds;
    sliders.tempo.min = Math.max(80,Math.ceil(seconds*100/60));
    sliders.tempo.max = Math.min(120,Math.floor(seconds*100));
    showValue("tempo");
  }

  function changeEditor(kind,batch,root) {
    const refining = kind==="refine";
    const box = $("changeEditor").content.firstElementChild.cloneNode(true);
    const input=box.querySelector("textarea"), feedback=box.querySelector(".changeFeedback");
    const details=box.querySelector("details"), grid=box.querySelector(".rangeTable");
    const overrides = {}, rows = {};
    const refresh = ()=>refining ? updateRound() : batchControls();
    input.id=kind+"Request";
    box.querySelector("label").htmlFor=input.id;
    function slider(className,label,value) {
      const row = $("designSlider").content.firstElementChild.cloneNode(true);
      const f = row.querySelector("input");
      Object.assign(f,{id:kind+className,min:0,max:100,step:1,value});
      row.querySelector("label").htmlFor=f.id;
      row.querySelector("label").textContent=t(label);
      row.querySelector("output").htmlFor.add(f.id);
      box.querySelector("."+className).append(row);
      f.oninput=()=>{display(f,f.value+" %");refresh();};
      display(f,value+" %");
      return f;
    }
    const strength=slider("Intent","Change strength",35);
    const ceiling=slider("Ceiling","Maximum deviation from original",100);
    input.oninput=refresh;
    const reset=()=>{
      for (const k of Object.keys(overrides)) delete overrides[k];
    };
    box.querySelector(".useAuto").onclick=()=>{reset();refresh();};
    let current={};
    box.querySelector(".holdAll").onclick=()=>{
      for (const [k,spec] of Object.entries(specs)) {
        const v=current[k] ?? spec[4];
        overrides[k]=[v,v];
      }
      refresh();
    };
    for (const [key,[label,min,max]] of Object.entries(specs)) {
      const row=document.createElement("div");
      row.className="rangeLine";
      const name=document.createElement("span"), actual=document.createElement("small");
      name.textContent=t(label)+(key==="pitch"?t(" st"):" %");
      name.append(actual);
      row.append(name);
      const pair=["Minimum","Maximum"].map(edge=>{
        const f=document.createElement("input");
        Object.assign(f,{type:"number",min,max,step:key==="pitch" ? .1 : 1,id:kind+edge+"-"+key});
        f.setAttribute("aria-label",t(label)+" · "+t(edge));
        f.oninput=()=>{
          overrides[key]=pair.map(x=>x.valueAsNumber);
          refresh();
        };
        row.append(f);
        return f;
      });
      const undo=document.createElement("button");
      undo.type="button";undo.className="link";undo.textContent="↺";
      undo.title=t(label)+" · "+t("Automatic");
      undo.setAttribute("aria-label",undo.title);
      undo.onclick=()=>{delete overrides[key];refresh();};
      row.append(undo);
      grid.append(row);
      rows[key]={row,actual,pair,undo};
    }
    root.append(box);
    function evaluate(center,seconds) {
      current=center;
      const text=input.value.trim(), count=batch.count;
      const {ranges,errors,limits,unknown,recognized,numeric}=targetRanges({
        center,text,overrides,seconds,count,refining,strength:+strength.value,ceiling:+ceiling.value
      });
      const changes=[];
      strength.disabled=!text;
      for (const [k,{row,actual,pair,undo}] of Object.entries(rows)) {
        const [label,,,,base]=specs[k], origin=center[k] ?? base;
        const invalid=errors.includes(label);
        row.classList.toggle("custom",!!overrides[k]);
        row.classList.toggle("invalid",invalid);
        undo.disabled=!overrides[k];
        actual.textContent=t("Current")+" "+origin.toLocaleString(lang);
        const [a,b]=ranges[k];
        pair.forEach((f,i)=>{
          if (document.activeElement!==f || !overrides[k]) f.value=Number.isFinite(ranges[k][i]) ? ranges[k][i] : "";
          f.min=limits[k][0]; f.max=limits[k][1];
          f.title=limits[k].join(" … ");
          f.setAttribute("aria-invalid",String(invalid));
        });
        if (!invalid && (a!==origin || b!==origin)) {
          const value=v=>k==="tempo"?v:signed(v);
          changes.push(t(label)+" "+value(a)+(a===b?"":" … "+value(b))+(k==="pitch"?t(" st"):" %"));
        }
      }
      const unreachable=text && !recognized && !Object.keys(overrides).length;
      const noop=!changes.length && (refining || text || count>1) && !(count===1 && Object.keys(center).some(k=>center[k]!==specs[k][4]));
      let note=changes.join(" · ");
      if (numeric) note+=" · "+t("Explicit targets are independent of prompt strength.");
      if (text && unknown.length) note+=(note?" — ":"")+t("Not recognized: ")+unknown.join(", ");
      if (Object.keys(overrides).length) note+=(note?" · ":"")+t("Manual ranges take priority.");
      if (errors.length) note=t("Check limits for ")+errors.map(k=>t(k)).join(", ")+".";
      else if (!unreachable && noop) note=t("No change within these limits. Adjust the ranges or strength.");
      feedback.textContent=note;
      feedback.hidden=!note;
      feedback.classList.toggle("error",!!(errors.length || unreachable || noop));
      if (errors.length || unreachable || noop) return [];
      return nearbySettings(center,ranges,count,seconds);
    }
    function state() {
      return {text:input.value,strength:+strength.value,ceiling:+ceiling.value,overrides:{...overrides}};
    }
    function restore(saved={}) {
      reset();
      Object.assign(overrides,saved.overrides || {});
      input.value=saved.text || "";
      strength.value=saved.strength ?? 35;
      ceiling.value=saved.ceiling ?? 100;
      display(strength,strength.value+" %");display(ceiling,ceiling.value+" %");
    }
    return {evaluate,state,restore};
  }

  function batchPanel(kind, initial) {
    const refining = kind==="refine";
    const local=refining || kind==="single";
    const root = $(kind+"Batch"), header = document.createElement("div");
    root.className = "takes";
    header.className = "row";
    const caption = document.createElement("strong");
    caption.textContent = t("Variations");
    const options = document.createElement("div");
    options.className = "takeCount";
    options.setAttribute("role","group");
    options.setAttribute("aria-label",t("Variations"));
    header.append(caption,options);
    const details = document.createElement("details");
    const title = document.createElement("summary");
    title.textContent = t("Variation per setting");
    const hint = document.createElement("p");
    hint.className = "meta";
    hint.textContent = t("Maximum deviation per setting. Zero leaves the control unchanged.");
    const grid = document.createElement("div");
    grid.className = "takeGrid";
    details.append(title,hint,grid);
    const help = document.createElement("p");
    help.className = "meta";
    root.append(header,details,help);
    const fields = {};
    function add(key,label,step,max,value,unit) {
      const row = $("designSlider").content.firstElementChild.cloneNode(true);
      const input = row.querySelector("input");
      Object.assign(input,{id:kind+"Spread-"+key,min:0,max,step,value});
      row.querySelector("label").htmlFor = input.id;
      row.querySelector("label").textContent = t(label);
      row.querySelector("output").htmlFor.add(input.id);
      grid.append(row);
      input.oninput = ()=>{
        display(input,+input.value ? (key==="roughness" && !refining?"+":"±")+input.value+unit : t("Fixed"));
        if (refining) updateRound();
        else if (kind!=="prompt") batchControls();
      };
      fields[key] = input;
      display(input,value ? (key==="roughness"?"+":"±")+value+unit : t("Fixed"));
    }
    if (kind==="blend") {
      add("balance","Voice balance",1,49,15,t(" pp"));
      for (let i=0;i<3;i++) add("weight"+i,labels[i],1,49,15,t(" pp"));
    }
    if (!local) for (const [k,[label,,,step,,max]] of Object.entries(specs))
      add(k,label,step,max,0,k==="pitch"?t(" st"):" %");
    const batch = {fields,help,count:initial,details};
    if (local) {
      details.remove();
      batch.editor=changeEditor(kind,batch,root);
    }
    function select(n) {
      batch.count = n;
      for (const btn of options.children) btn.setAttribute("aria-pressed",String(+btn.textContent===n));
      details.hidden = n===1;
      if (kind==="prompt") updatePrompt();
      else if (refining) updateRound();
      else batchControls();
    }
    for (const n of refining?[2,4,8]:[1,2,4,8]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = n;
      button.setAttribute("aria-pressed",String(initial===n));
      button.onclick = ()=>select(n);
      options.append(button);
    }
    batch.select = select;
    details.hidden = initial===1;
    return batch;
  }
  const promptBatch = batchPanel("prompt",4);
  const blendBatch = batchPanel("blend",1);
  const singleBatch = batchPanel("single",1);
  const refineBatch = batchPanel("refine",4);
  function batchControls() {
    const button = $("designRender");
    const mixed = active().length>1;
    const batch = mixed?blendBatch:singleBatch;
    const count = batch.count, solo = mixed && weights().includes(100);
    if (mixed && !solo) {
      const list = weights().map((w,i)=>w?i:-1).filter(i=>i>=0);
      const trio = list.length===3;
      const f = batch.fields;
      f.balance.closest(".slider").hidden = trio;
      for (let i=0;i<3;i++) {
        const row = f["weight"+i].closest(".slider");
        row.hidden = !trio;
        if (trio) row.querySelector("label").textContent = labels[i].slice(-1)+" · "+source(i).name;
      }
      const spread = +f.balance.value, a = weights()[list[0]];
      batch.help.textContent = trio ? t("Each mix totals 100%. At least two shares must be unlocked to change the ratio.") :
        t("Range for")+" "+source(list[0]).name+" · "+Math.max(1,a-spread)+"–"+Math.min(99,a+spread)+" %";
      batch.help.hidden = count===1;
    }
    const actual=!mixed && source(0) ? singleSettings().length : count;
    if (!mixed) {
      batch.help.hidden = !actual || actual===count;
      batch.help.textContent = t("Only {n} different settings fit this range.").replace("{n}",actual);
    }
    button.disabled = !actual;
    button.querySelector("span").textContent = solo?t("Use original"):(actual || count)>1?
      t("Generate {n} variations").replace("{n}",actual || count):t(mixed?"Create blended voice":"Create preview");
  }
  function singleSettings() {
    const center=Object.fromEntries(Object.entries(sliders).map(([k,f])=>[k,+f.value]));
    return singleBatch.editor.evaluate(center,source(0).seconds);
  }
  function variations(batch) {
    const rows = Array.from({length:batch.count},()=>({}));
    for (const [key,field] of Object.entries(sliders)) {
      const [,min,max,step,initial] = specs[key];
      const spread = +batch.fields[key].value;
      const values = variationValues(initial,min,max,step,spread,batch.count);
      if (key!=="pitch") for (let i=values.length-1;i>0;i--) {
        const j = Math.floor(Math.random()*(i+1));
        [values[i],values[j]] = [values[j],values[i]];
      }
      rows.forEach((v,i)=>v[key]=values[i]);
    }
    return rows;
  }
  function describe(settings) {
    return Object.entries(settings).filter(([k,v])=>v!==specs[k][4])
      .map(([k,v])=>t(specs[k][0])+" "+(k==="tempo"?v:signed(v))+(k==="pitch"?t(" st"):" %")).join(" · ");
  }

  function clearResults() {
    history = [];
    if (compareUrl) { listen.pause(); URL.revokeObjectURL(compareUrl); compareUrl=null; }
    if (selected) {
      player.pause();
      player.removeAttribute("src");
      player.load();
      if (url) URL.revokeObjectURL(url);
    }
    url = selected = null;
    results = [];
    choices.replaceChildren();
    $("designResults").hidden = true;
    showMessage("designError");
    showMessage("designSaved");
  }
  function chooseResult(i, play=false) {
    const result = results[i];
    if (selected!==result) {
      player.pause();
      if (url) URL.revokeObjectURL(url);
      selected = result;
      url = result.clip ? URL.createObjectURL(result.clip) : null;
      player.src = url || result.url;
      $("designRefine").hidden = result!==draft;
      $("variantInfo").textContent = result.info || (result.settings?describe(result.settings):"");
      transcript.value = result.transcript;
      name.value = result.name;
      submit.disabled = name.disabled = transcript.disabled = !!result.saved;
      showMessage("designSaved",result.saved ? t("Saved") + " · " + result.name : "");
      showMessage("designError");
      [...choices.children].forEach((button,j)=>button.setAttribute("aria-pressed",String(i===j)));
      updateRound();
    }
    if (play) {
      player.currentTime = 0;
      player.play().catch(error=>{
        if (error.name!=="AbortError") showMessage("designError",t("Cannot play the preview."));
      });
    }
  }
  transcript.oninput = ()=>{
    selected.transcript = transcript.value;
    if (selected===draft) library.find(v=>v.id===draft.id).transcript = transcript.value;
  };
  name.oninput = ()=>{ selected.name = name.value; };
  function stopJob() {
    job?.controller?.abort();
    job?.worker?.terminate();
    job = null;
    lockControls(false);
    $("designWorking").hidden = true;
    $("designRender").hidden = active().length<2 && !$("designEffects").open;
  }
  function lockControls(busy) {
    controls.disabled = $("designPromptFields").disabled = promptTab.disabled = mixTab.disabled = busy;
    $("designRefine").disabled = busy;
    $("designLibraryList").inert = busy;
    $("designResults").inert = busy;
  }
  $("designCancel").onclick = async ()=>{
    const current = job;
    if (current?.blendId) {
      current.controller.abort();
      stopJob();
      clearResults();
      await api("/api/voice-blend","POST",{action:"cancel",id:current.blendId}).catch(()=>{});
      return;
    }
    if (current?.id) {
      try { await api("/api/cancel","POST",{id:current.id}); }
      catch (error) {
        if (job===current) showMessage("designError",error.message);
        return;
      }
    }
    if (job===current) { stopJob(); if (!current?.refining) clearResults(); }
  };

  function suggestName(base, group=results) {
    const number = group.length+1;
    let copy = 1, candidate;
    do {
      const suffix = " · "+t("Variation")+" "+number+(copy===1?"":" ("+copy+")");
      candidate = base.slice(0,60-suffix.length).replace(/[\uD800-\uDBFF]$/,"")+suffix;
      copy++;
    } while ([...state.voices,...group].some(v=>v.name.toLowerCase()===candidate.toLowerCase()));
    return candidate;
  }

  async function variationAudio(clip, settings, current) {
    if (Object.entries(settings).every(([key,v])=>v===specs[key][4])) return clip;
    const data = await new OfflineAudioContext(1,1,44100).decodeAudioData(await clip.arrayBuffer());
    const sample = data.getChannelData(0).slice();
    current.controller.signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const worker = current.worker = new Worker("/voice-morph.js");
      const abort = ()=>{ worker.terminate(); reject(new DOMException("Cancelled","AbortError")); };
      current.controller.signal.addEventListener("abort",abort,{once:true});
      const finish = ()=>{
        current.controller.signal.removeEventListener("abort",abort);
        worker.terminate();
      };
      worker.onmessage = ({data})=>{ finish(); resolve(voiceWav(data.samples)); };
      worker.onerror = ()=>{ finish(); reject(new Error(t("Cannot play the preview."))); };
      worker.postMessage({sample,settings:[settings]},[sample.buffer]);
    });
  }

  async function runBatch(batch,payload,details) {
    const current = job = {controller:new AbortController(),blendId:jobKey()};
    lockControls(true);
    $("designRender").hidden = true;
    $("designWorking").hidden = false;
    const opts = variations(batch);
    const prefix = payload.designs?"VoiceDesign":"Qwen3-TTS";
    $("designProgress").textContent = prefix+" · "+batch.count+" × "+t("Generating voice …");
    try {
      const response = await fetch("/api/voice-variants",{method:"POST",cache:"no-store",
        headers:{"Content-Type":"application/json","X-Neustimme":"1"},
        body:JSON.stringify({id:current.blendId,...payload}),signal:current.controller.signal});
      if (!response.ok) throw new Error(t((await response.json()).error));
      const files = (await response.formData()).getAll("take");
      if (files.length!==batch.count || files.some(w=>w.type!=="audio/wav" || (w.size && w.size<44)))
        throw new Error(t("Cannot play the preview."));
      if (job!==current) return;
      for (let i=0;i<files.length;i++) {
        if (!files[i].size) continue;
        $("designProgress").textContent = t("Preparing audio …")+" "+(i+1)+" / "+files.length;
        const clip = await variationAudio(files[i],opts[i],current);
        if (job!==current) return;
        results.push({clip,root:files[i],settings:opts[i],transcript:payload.text,origin:details[i].title,
          name:suggestName(details[i].title),
          info:[details[i].info,describe(opts[i])].filter(Boolean).join(" · ")});
      }
      if (!results.length) throw new Error(t("Cannot play the preview."));
      stopJob();
      refineBatch.editor.restore();
      showMixResults(0,true);
      if (results.length<files.length) showMessage("designError",
        t("Some takes were too short or incomplete. The remaining takes are ready."));
      $("designResults").scrollIntoView({block:"nearest"});
      player.play().catch(()=>{});
    } catch (error) {
      if (job!==current) return;
      stopJob();
      clearResults();
      showMessage("designError",error.message || t("Cannot play the preview."));
    }
  }

  function renderBlend() {
    const items = sources.map((_,i)=>source(i));
    const center = weights(), {parts,original} = blendPlan(items,center);
    if (original) {
      results = [{url:original.url,seconds:original.seconds,transcript:original.transcript,name:suggestName(original.name),info:original.name+" · 100 %"}];
      refineBatch.editor.restore();
      showMixResults(0,true);
      $("designResults").scrollIntoView({block:"nearest"});
      player.play().catch(()=>{});
      return;
    }
    const text = blendText.value.trim();
    if (!/[\p{L}\p{N}]/u.test(text) || /[<>\[\]]/.test(text)) {
      showMessage("designError",t("Enter a short sentence without tags."));
      blendText.focus();
      return;
    }
    const f = blendBatch.fields;
    const rows = mixSeries(center,center.map((_,i)=>+(parts.length===2?f.balance:f["weight"+i]).value),blendBatch.count);
    const slots = center.map((v,i)=>v?i:-1).filter(i=>i>=0);
    const matrix = rows.map(row=>slots.map(i=>row[i]));
    const details = rows.map(row=>({
      title:slots.map(i=>items[i].name.slice(0,10)+" "+row[i]+"%").join(" + "),
      info:slots.map(i=>items[i].name+" "+row[i]+" %").join(" · ")
    }));
    return runBatch(blendBatch,{text,sources:parts,weights:matrix},details);
  }

  $("designRender").onclick = async ()=>{
    if (job || saving) return;
    listen.pause();
    clearResults();
    if (active().length>1) return renderBlend();
    const settings=singleSettings();
    if (settings.length) return renderLocal(source(0),settings,false);
  };

  function snapshot() {
    return {results,index:results.indexOf(selected),pitchMatched:$("designWarning").hidden,
      editor:refineBatch.editor.state(),count:refineBatch.count};
  }
  function roundSettings() {
    const seconds = selected.seconds ?? ((selected.root || selected.clip).size-44)/88200;
    return refineBatch.editor.evaluate(selected.settings || {},seconds);
  }
  const roundLabel = n=>t("Round {n}").replace("{n}",n);
  function updateRound() {
    if (!selected) return;
    const previous = history.at(-1);
    $("roundHistory").hidden = !previous;
    const currentLabel = roundLabel(selected.round || 1)+" · "+t("Variation")+" "+(results.indexOf(selected)+1);
    $("roundSource").textContent = previous ? currentLabel+" · "+
      t("From variation {n} in the previous round").replace("{n}",previous.index+1) : currentLabel;
    const n = roundSettings().length;
    $("roundNext").disabled = !n;
    $("roundNext").textContent = n===1 ? t("Refine selection") :
      t("Create {n} variations from selection").replace("{n}",n || refineBatch.count);
    $("roundStatus").textContent = !n ? "" :
      n<refineBatch.count ? t("Only {n} different settings fit this range.").replace("{n}",n) : "";
  }
  $("roundBack").onclick = ()=>{
    if (job || saving || !history.length) return;
    listen.pause();
    const earlier = history.slice(0,-1), parent=history.at(-1);
    clearResults();
    history = earlier;
    results = parent.results;
    refineBatch.editor.restore(parent.editor);
    refineBatch.select(parent.count);
    showMixResults(parent.index,parent.pitchMatched);
  };
  $("roundCompare").onclick = ()=>{
    const previous = history.at(-1);
    if (!previous || job || saving) return;
    const parent = previous.results[previous.index];
    if (!compareUrl && parent.clip) compareUrl=URL.createObjectURL(parent.clip);
    playSource({url:compareUrl || parent.url},$("roundCompare"));
  };
  $("roundNext").onclick = ()=>{
    if (job || saving || !selected) return;
    const settings = roundSettings();
    if (settings.length) renderLocal(selected,settings,true);
  };

  async function renderLocal(base,settings,refining) {
    const current = job = {controller:new AbortController(),refining};
    const next = [], round = refining ? (base.round || 1)+1 : 1;
    const origin = base.origin || base.name;
    const title = refining ? origin.slice(0,30).replace(/[\uD800-\uDBFF]$/,"")+" · "+roundLabel(round) : origin;
    stopAudio();
    showMessage("designError");
    lockControls(true);
    $("designRender").hidden = true;
    $("designWorking").hidden = false;
    const progress = ()=>$("designProgress").textContent = t("Preparing audio …")+" "+next.length+" / "+settings.length;
    progress();
    const failed = ()=>{
      if (job!==current) return;
      stopJob();
      showMessage("designError",t("Could not process the voices. Check the recordings and try again."));
    };
    try {
      let root = base.root || base.clip;
      if (!root) {
        const response = await fetch(base.url,{cache:"no-store",signal:current.controller.signal});
        if (!response.ok) throw new Error();
        root = await response.blob();
      }
      const buffer = await new OfflineAudioContext(1,1,44100).decodeAudioData(await root.arrayBuffer());
      const sample = buffer.getChannelData(0).slice();
      if (job!==current) return;
      const worker = current.worker = new Worker("/voice-morph.js");
      worker.onerror = failed;
      worker.onmessage = ({data})=>{
        if (job!==current) return;
        const i = next.length;
        next.push({clip:voiceWav(data.samples),settings:settings[i],transcript:base.transcript,
          name:suggestName(title,next),root,origin,round,seconds:buffer.duration,info:describe(settings[i])});
        progress();
        if (next.length!==settings.length) return;
        const earlier = refining ? [...history,snapshot()].slice(-8) : [];
        stopJob();
        clearResults();
        history = earlier;
        results = next;
        if (!refining) refineBatch.editor.restore({ceiling:singleBatch.editor.state().ceiling});
        showMixResults(0,data.pitchMatched);
        $("designResults").scrollIntoView({block:"nearest"});
        if (refining) player.play().catch(()=>{});
      };
      worker.postMessage({sample,settings},[sample.buffer]);
    } catch { failed(); }
  }

  function showMixResults(index,pitchMatched) {
    $("designResults").hidden = false;
    $("designWarning").hidden = pitchMatched;
    if (results.length>1) results.forEach((_,i)=>{
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = i+1;
      button.classList.toggle("kept",!!results[i].saved);
      button.title = results[i].info || results[i].name;
      button.setAttribute("aria-label",t("Variation")+" "+(i+1));
      button.onclick = ()=>chooseResult(i,true);
      choices.append(button);
    });
    chooseResult(index);
  }

  $("designSave").onsubmit = async event=>{
    event.preventDefault();
    if (!selected || selected.saved || saving || previewOnly) return;
    const body = new FormData();
    body.set("name",name.value.trim());
    body.set("transcript",selected.transcript);

    showMessage("designError");
    lockControls(true);
    saving = submit.disabled = name.disabled = transcript.disabled = true;
    choices.inert = true;
    try {
      let clip = selected.clip;
      if (!clip) {
        const response = await fetch(selected.url);
        if (!response.ok) throw new Error(t("Recording missing"));
        clip = await response.blob();
      }
      body.set("file",clip,"reference.wav");
      const item = await api("/api/voices","POST",body);
      selected.saved = item.id;
      const chip = choices.children[results.indexOf(selected)];
      if (chip) chip.classList.add("kept");
      selected.name = name.value = item.name;
      state.voices = [item,...state.voices.filter(v=>v.id!==item.id)];
      renderVoices(item.id);
      syncLibrary();
      if (selected===draft) baseVoice.value = item.id;
      updatePrompt();
      showMessage("designSaved",t("Saved and selected")+" · "+item.name);
      $("designSaved").scrollIntoView({block:"nearest"});
      await refresh();
    } catch (error) {
      showMessage("designError",error.message);
      $("designError").scrollIntoView({block:"nearest"});
    } finally {
      lockControls(false);
      saving = choices.inert = false;
      submit.disabled = name.disabled = transcript.disabled = !!selected?.saved;
    }
  };
  function updatePrompt() {
    const design = !baseVoice.value;
    $("designEditBase").hidden = design || baseVoice.value==="s2";
    const n = promptBatch.count;
    $("designLangBox").hidden = $("designStyleBox").hidden = $("promptBatch").hidden = !design;
    $("designPromptLabel").textContent = t(design?"Voice character":"Voice description");
    $("designPromptLength").textContent = prompt.value.length+" / "+(design?360:160);
    $("designStyleLength").textContent = style.value.length+" / 360";
    $("designSampleLength").textContent = sample.value.length+" / 160";
    $("designGenerate").disabled = previewOnly || (!design && !state.ready);
    $("designGenerate").querySelector("span").textContent = design?
      (n===1?t("Generate voice"):t("Generate {n} voices").replace("{n}",n)):t(baseVoice.value==="s2"?"Generate voice":"Create variation");
    $("designModeHint").textContent = t(design?
      "VoiceDesign creates new voices locally without a reference. Save the takes you like before generating again.":
      "S2 generates a local recording and adds it to history. Try a short description of the sound and delivery.");
    promptBatch.help.hidden = n===1;
    promptBatch.help.textContent = t("One description gives different interpretations. Add one alternative per line for specific voice or style changes.");
  }
  prompt.oninput = style.oninput = sample.oninput = baseVoice.onchange = updatePrompt;
  $("designEditBase").onclick = ()=>{
    const base=state.voices.find(v=>v.id===baseVoice.value);
    if (base) openVoiceStudio({base});
  };
  for (const [id,description,delivery] of [
    ["designNarrator","A mature male voice with a low register, warm resonance and a slightly grainy texture.","Calm and intimate, with gentle emphasis and short pauses."],
    ["designHost","A young adult female voice with a bright, clear tone and a full midrange.","Upbeat and welcoming, brisk but articulate, like a radio host."],
    ["designWhisper","An airy, soft adult female voice with a delicate, silvery tone.","Whisper quietly and slowly, as if sharing a secret."]
  ]) {
    $(id).onclick = ()=>{
      prompt.value = t(description);
      style.value = t(delivery);
      if (baseVoice.value) prompt.value += " "+style.value;
      updatePrompt();
      prompt.focus();
    };
  }

  function showPage(mix) {
    listen.pause();
    if (mix && !$("designPromptForm").hidden && selected && selected!==draft)
      promptPreview = {...snapshot(),history};
    if (!mix && $("designPromptForm").hidden && selected && selected!==draft) {
      mixPreview = {...snapshot(),history};
    }
    clearResults();
    promptTab.setAttribute("aria-pressed",String(!mix));
    mixTab.setAttribute("aria-pressed",String(mix));
    $("designBody").hidden = !mix || !library.length;
    $("designEmpty").hidden = !mix || !!library.length;
    $("designPromptForm").hidden = mix;
    if (mix && mixPreview) {
      refineBatch.editor.restore(mixPreview.editor);
      refineBatch.select(mixPreview.count);
      history = mixPreview.history;
      results = mixPreview.results;
      showMixResults(mixPreview.index,mixPreview.pitchMatched);
      mixPreview = null;
    } else if (!mix && promptPreview) {
      refineBatch.editor.restore(promptPreview.editor);
      refineBatch.select(promptPreview.count);
      history = promptPreview.history;
      results = promptPreview.results;
      showMixResults(promptPreview.index,true);
      promptPreview = null;
    } else if (!mix && draft) {
      results = [draft];
      $("designWarning").hidden = true;
      $("designResults").hidden = false;
      chooseResult(0);
    }
  }
  promptTab.onclick = ()=>{ if ($("designPromptForm").hidden) showPage(false); };
  mixTab.onclick = ()=>{ if (!$("designPromptForm").hidden) showPage(true); };
  $("designRefine").onclick = ()=>{
    resetMixer(library.some(v=>v.id===draft.saved) ? draft.saved : draft.id);
    showPage(true);
  };

  function resetMixer(id) {
    singleBatch.editor.restore();
    mixPreview = null;
    third.setAttribute("aria-expanded","false");
    $("designEffects").open = false;
    $("designHint").hidden = library.length!==1;
    if (!library.length) return;
    fillSources([id]);
    updateSources();
    apply({});
    singleBatch.select(1);
    batchControls();
  }

  function asSource(take) {
    return {id:take.id,url:take.url,seconds:take.seconds,transcript:take.text,
      name:take.voice_prompt+" · "+t("Draft")+" "+dates.format(new Date(take.created))};
  }
  function loadDraft(take) {
    refineBatch.editor.restore();
    promptPreview = null;
    prompt.value = take.voice_prompt;
    sample.value = take.text;
    baseVoice.value = state.voices.some(v=>v.id===take.voice_id) ? take.voice_id : "s2";
    updatePrompt();
    if (take.seconds<1 || take.seconds>60) {
      showMessage("designError",t("The preview must be 1–60 seconds. Adjust the sample text and try again."));
      return;
    }
    const source = asSource(take);
    draft = {...source,name:suggestName(take.voice_id ? take.voice : t("New voice"))};
    library = [source,...library.filter(v=>v.id!==take.id)];
    resetMixer(take.id);
    showPage(false);
    $("designResults").scrollIntoView({block:"nearest"});
  }

  $("designPromptForm").onsubmit = async event=>{
    event.preventDefault();
    if (job || saving || previewOnly) return;
    if (!baseVoice.value) {
      const text = sample.value.trim(), count = promptBatch.count;
      const lines = field=>field.value.split(/\r?\n/).filter(v=>v.trim()).length;
      if (lines(prompt)>count || lines(style)>count) {
        showMessage("designError",t("Choose at least as many variations as lines in either prompt."));
        return;
      }
      const designs = designSeries(prompt.value,style.value,count);
      if (!/[\p{L}\p{N}]/u.test(text) || /[<>\[\]]/.test(text+prompt.value+style.value) ||
          designs.some(x=>!x.voice || !/[\p{L}\p{N}]/u.test(x.voice))) {
        showMessage("designError",t("Use a short description and sample text without square brackets."));
        return;
      }
      listen.pause();
      clearResults();
      draft = promptPreview = null;
      return runBatch(promptBatch,{designs,text,language:$("designLang").value},
        designs.map(d=>({title:t("New voice"),info:[d.voice,d.style].filter(Boolean).join(" · ")})));
    }
    if (prompt.value.trim().length>160) {
      showMessage("designError",t("Voice description must be 1 to 160 characters long."));
      return;
    }
    for (const field of [prompt,sample]) {
      if (!/[\p{L}\p{N}]/u.test(field.value) || /[\[\]]/.test(field.value)) {
        showMessage("designError",t("Use a short description and sample text without square brackets."));
        field.focus();
        return;
      }
    }
    clearResults();
    const current = job = {id:jobKey()};
    lockControls(true);
    $("designWorking").hidden = false;
    $("designProgress").textContent = t("Generating voice …")+" · "+chosenModel;
    try {
      const take = await enqueueJob({voice_prompt:prompt.value.trim(),text:sample.value.trim(),
        model:chosenModel,mode:mode.value,voice:baseVoice.value==="s2"?"":baseVoice.value,playback:playback==="live"?"turbo":playback},current.id);
      if (job!==current) return;
      stopJob();
      loadDraft(take);
    } catch (error) {
      if (job!==current) return;
      stopJob();
      showMessage("designError",error.message);
    }
  };

  function fillSources(ids) {
    sources.forEach(({select},i)=>{
      select.replaceChildren(...library.map(v=>makeOption(v.id,v.name)));
      if (i) select.prepend(makeOption("",t("Choose a voice")));
      select.value = ids[i] || "";
    });
  }

  // Keep the open workspace in sync with uploads, edits and history deletions.
  // Refreshing an unrelated recording must not reset a mix or a typed prompt.
  let libraryKey;
  function syncLibrary() {
    if (job) return;
    const takes = state.clips.filter(c=>c.voice_prompt && c.seconds>=1 && c.seconds<=60);
    const key = JSON.stringify([state.voices,takes.map(take=>take.id)]);
    if (key===libraryKey) return;
    libraryKey = key;
    const ids = sources.map(s=>s.select.value);
    const base = baseVoice.value;
    library = [...state.voices,...takes.map(asSource)];
    renderLibrary();
    baseVoice.replaceChildren(makeOption("",t("New voice · VoiceDesign")),makeOption("s2",t("Random voice · S2")),...state.voices.map(v=>makeOption(v.id,v.name)));
    baseVoice.value = base==="s2" || state.voices.some(v=>v.id===base) ? base : "";
    updatePrompt();
    if (draft) {
      const current = library.find(v=>v.id===draft.id);
      if (current) current.transcript = draft.transcript;
      else {
        if (selected===draft) clearResults();
        draft = null;
      }
    }
    const mix = $("designPromptForm").hidden;
    $("designBody").hidden = !mix || !library.length;
    $("designEmpty").hidden = !mix || !!library.length;
    $("designHint").hidden = library.length!==1;
    if (!ids[0] || ids.some(id=>id && !library.some(v=>v.id===id))) {
      if (mix) clearResults();
      resetMixer((getVoice() || library[0])?.id);
    } else {
      fillSources(ids);
      updateSources(false);
    }
  }

  document.addEventListener("studio-state",()=>{ if (!panel.hidden) syncLibrary(); });
  document.addEventListener("workspace",()=>{ if (!panel.hidden) syncLibrary(); });
  $("designAdd").onclick = ()=>openVoiceEditor();
  $("openVoiceStudio").onclick = $("openDesigner").onclick = $("libraryDesigner").onclick = ()=>openVoiceStudio();
  openVoiceStudio = ({base,take}={})=>{
    $("library").close();
    openWorkspace("designer");
    if (!job && !saving && (base || take)) {
      if (base) {
        baseVoice.value = base.id;
        updatePrompt();
        resetMixer(base.id);
        $("designEffects").open = true;
        singleBatch.select(4);
        displayMix();
        showPage(true);
      } else {
        showPage(false);
        loadDraft(take);
      }
    }
    if (!take) window.scrollTo(0,0);
  };
})();
