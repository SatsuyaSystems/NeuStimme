"use strict";

const rememberedKey = label => "neustimme." + label;
function remember(key, value) {
  try { localStorage.setItem(rememberedKey(key),value); } catch {}
}
function recalled(key) {
  try { return localStorage.getItem(rememberedKey(key)) || ""; } catch {return ""}
}
const clamp = (n,l,h) => Math.min(h,Math.max(l,n));
const symbol = (node,id) => node.querySelector("use").setAttribute("href","#i-"+id);
const light = () => document.documentElement.classList.contains("light");
function theme(on) {
  document.documentElement.classList.toggle("light",on);
  symbol($("theme"),on?"moon":"sun");
  $("theme").title=on?"Dunkles Design":"Helles Design";
  $("theme").setAttribute("aria-label",$("theme").title);
}
theme(recalled("theme")==="light");
$("theme").onclick=()=>{
  theme(!light());
  remember("theme",light()?"light":"dark");
  drawWave();
  drawCharts();
};

const fields=[...document.querySelectorAll("[data-setting]")];
const defaults=Object.fromEntries(fields.map(f=>[f.id,f.type==="checkbox"?f.defaultChecked:+f.defaultValue]));
let settings={...defaults};
const signed = n => (n>0?"+":"")+memory.format(n);
function showSlider(f) {
  const value=+f.value;
  const format = {
    speed:()=>value.toFixed(2).replace(".",",")+"×",
    pitch:()=>signed(value)+(Math.abs(value)===1?" Halbton":" Halbtöne"),
    sentence_ms:()=>value?(value/1000).toFixed(2).replace(".",",")+" s":"Natürlich",
    pause_ms:()=>value+" ms",
    top_k:()=>String(value)
  };
  $(f.id+"Value").textContent=format[f.id]?format[f.id]():value.toFixed(2).replace(".",",");
  if(f.id==="sentence_ms")$("pauseHint").textContent=value?"Zusätzliche Stille zwischen Sätzen. Die Berechnung dauert länger.":"Das Modell wählt die Pausen selbst.";
  f.setAttribute("aria-valuetext",$(f.id+"Value").textContent);
  f.style.setProperty("--fill",100*(value-f.min)/(f.max-f.min)+"%");
}
function applySettings(values) {
  for (const field of fields) {
    const n=values[field.id]??defaults[field.id];
    if (field.type==="checkbox") field.checked=!!n;
    else { field.value=n; showSlider(field); }
  }
  settings=readSettings();
}
function readSettings() {
  return Object.fromEntries(fields.map(f=>[f.id,f.type==="checkbox"?f.checked:+f.value]));
}
function saveSettings(){
  remember("preferences",JSON.stringify({settings,mode:mode.value,emotion:emotion.value}));
}
try {
  const saved=JSON.parse(recalled("preferences")||"{}");
  if (Object.hasOwn(moods,saved.emotion)) emotion.value=saved.emotion;
  if (["auto","cuda","hybrid","cpu"].includes(saved.mode)) mode.value=saved.mode;
  applySettings(saved.settings||{});
} catch {applySettings(defaults)}
for (const f of fields) {
  if(f.type==="range") f.oninput=()=>{
    showSlider(f);
    if(!f.closest("dialog")){settings[f.id]=+f.value;saveSettings()}
  };
}
$("reset").onclick=()=>{ applySettings(defaults); emotion.value=""; saveSettings() };
$("advanced").onclick=()=>{applySettings(settings);$("settings").showModal()};
$("defaults").onclick=()=>{
  const prior=settings;
  applySettings({...defaults,speed:prior.speed,pitch:prior.pitch,sentence_ms:prior.sentence_ms});
  settings=prior;
};
$("optForm").onsubmit=event=>{
  event.preventDefault();
  settings=readSettings();
  saveSettings();
  $("settings").close();
};
$("settings").onclose=()=>applySettings(settings);
$("deleteVoice").onclick=()=>{if(getVoice())confirmDelete(getVoice(),true)};
$("clear").onclick=()=>{input.value="";modified();input.focus()};
const tagLabels={
  pause:"Pause", "short pause":"Kurze Pause",whisper:"Flüstern",laughing:"Lachen",sigh:"Seufzen",
  angry:"Wütend",sad:"Traurig",excited:"Begeistert",screaming:"Schreien",
  emphasis:"Betonen",inhale:"Einatmen",exhale:"Ausatmen",chuckle:"Kichern",surprised:"Überrascht"
};
for(const [id,title] of Object.entries(tagLabels)){
  const b=document.createElement("button");
  b.type="button";b.dataset.tag=id;b.textContent=title;
  const t=document.createElement("span");t.textContent="["+id+"]";b.append(t);
  $("tagList").append(b);
}
$("moreTags").onclick=()=>$("tags").showModal();
for (const button of document.querySelectorAll("[data-tag]")) button.onclick=()=>{
  if(generating)return;
  const a=input.selectionStart,b=input.selectionEnd;
  const tag=(a&&!/\s/.test(input.value[a-1])?" ":"")+"["+button.dataset.tag+"] ";
  if($("tags").open)$("tags").close();
  if(input.value.length+tag.length>input.maxLength) return showMessage("err","Für diesen Tag reicht der Platz im Text nicht aus.");
  input.setRangeText(tag,a,a,"end");
  input.setSelectionRange(a+tag.length,b+tag.length);
  input.focus();modified();
};
input.onkeydown=e=>{
  if((e.ctrlKey||e.metaKey)&&e.key==="Enter"&&!$("generate").disabled){e.preventDefault();$("studio").requestSubmit()}
};

// One shared player. Read the actual PCM samples from the local 16-bit mono WAV.
let current=null, peaks=[], pendingWave=null;
const track=$("track");
function syncButtons(){
  for(const node of document.querySelectorAll(".clip")){
    const chosen=node.dataset.id===current?.id;
    node.classList.toggle("chosen",chosen);
    setPlaying(node.querySelector(".listen"),chosen&&!track.paused);
  }
  setPlaying($("play"),!track.paused);
}
function setPlaying(control,playing){
  control.classList.toggle("playing",playing);
  symbol(control,playing?"pause":"play");
  control.title=playing?"Pausieren":"Abspielen";
  control.setAttribute("aria-label",control.title);
}
function filterClips(){
  const q=$("search").value.trim().toLocaleLowerCase("de");
  let found=0;
  for (const row of $("clips").children){
    row.hidden=!row.textContent.toLocaleLowerCase("de").includes(q);
    if(!row.hidden) found++;
  }
  $("empty").hidden=!!found;
  $("empty").textContent=q?"Keine passenden Ausgaben.":"Noch keine Ausgaben.";
}
$("search").oninput=filterClips;
function selectTrack(clip) {
  track.pause();
  pendingWave?.abort();
  current=clip||null;
  $("transport").hidden=$("saveCurrent").hidden=!clip;
  $("noCurrent").hidden=!!clip;
  peaks=[];
  if (!clip) {
    track.removeAttribute("src");track.load();return;
  }
  track.src=clip.url;
  $("saveCurrent").href=clip.url+"?download=1";
  $("trackInfo").textContent=[clip.voice,moods[clip.emotion]||"Neutral",modeNames[clip.mode]].join(" · ");
  $("trackInfo").title=clip.text;
  $("seek").value=0;
  pendingWave=new AbortController();
  fetch(clip.url,{signal:pendingWave.signal}).then(r=>r.arrayBuffer()).then(buf=>{
    if(current!==clip||buf.byteLength<46) return;
    const samples=new Int16Array(buf,44);
    const bins=Math.min(750,samples.length);
    for(let i=0;i<bins;i++){
      let m=0;
      const end=Math.floor((i+1)*samples.length/bins);
      for(let j=Math.floor(i*samples.length/bins);j<end;j++)m=Math.max(m,Math.abs(samples[j]));
      peaks.push(m/32768);
    }
    drawWave();
  }).catch(()=>{});
  syncButtons();timeChanged();
}
function drawWave(){
  const c=$("wave"), g=c.getContext("2d");
  const w=c.width,h=c.height;
  g.clearRect(0,0,w,h);
  const pos=+$("seek").value/1000;
  const bars=Math.max(50,Math.round(c.clientWidth/3.5));
  const finished=light()?"#5326ad":"#e6deff";
  const fill=g.createLinearGradient(0,0,w,0);
  fill.addColorStop(0,light()?"#7045ce":"#b197ff");
  fill.addColorStop(.55,light()?"#5f6ade":"#818cff");
  fill.addColorStop(1,light()?"#2089ad":"#64cadb");
  for(let i=0;i<bars;i++){
    const start=Math.floor(i*peaks.length/bars);
    const end=Math.floor((i+1)*peaks.length/bars);
    const peak=Math.max(0,...peaks.slice(start,end));
    const height=4+Math.pow(peak,.7)*(h-9);
    g.fillStyle=(i/bars<pos)?finished:fill;
    g.beginPath();g.roundRect(i*w/bars,(h-height)/2,w/bars*.65,height,2);g.fill();
  }
  if(pos>0&&pos<1){g.fillStyle=finished;g.fillRect(w*pos,0,3,h)}
}
function timeChanged(){
  if(!current)return;
  const length=track.duration||current.seconds;
  $("seek").value=1000*track.currentTime/length;
  $("time").textContent=duration(track.currentTime)+" / "+duration(Math.max(1,Math.round(length)));
  $("seek").setAttribute("aria-valuetext",$("time").textContent);
  drawWave();
}
track.ontimeupdate=track.onloadedmetadata=timeChanged;
track.onplay=track.onpause=track.onended=syncButtons;
$("seek").oninput=()=>{if(current)track.currentTime=$("seek").value/1000*(track.duration||current.seconds);drawWave()};
new ResizeObserver(drawWave).observe($("wave"));
async function playItem(item){
  if (!item) return;
  if(current?.id!==item.id)selectTrack(item);
  if(!track.paused)return track.pause();
  stopAudio(track);
  try{await track.play()}catch{showMessage("err","Die WAV-Datei konnte nicht abgespielt werden.")}
}
$("play").onclick=()=>playItem(current);

// Last 60 seconds of real samples; inactive tabs disconnect from the local feed.
const series={cpu:[],gpu:[],ram:[],vram:[]};
let feed=null, live=recalled("stream")!=="off", lastStamp=0;
function drawCharts(){
  for (const [k,samples] of Object.entries(series)){
    const c=$(k).querySelector("canvas"),g=c.getContext("2d");
    const color=getComputedStyle($(k)).color,w=c.width,h=c.height;
    g.clearRect(0,0,w,h);
    g.strokeStyle=light()?"#dedee9":"#333543";g.lineWidth=1.5;
    for(const y of [10,45,80]){g.beginPath();g.moveTo(0,y);g.lineTo(w,y);g.stroke()}
    const path=new Path2D();
    let x,y;
    if(!samples.length)continue;
    const min=Math.min(...samples),max=Math.max(...samples);
    const span=Math.max(16,max-min+6);
    const low=clamp(min-(span-(max-min))/2,0,Math.max(0,100-span));
    const high=Math.min(100,low+span);
    const spacing=(w-10)/Math.max(4,samples.length-1);
    const startX=w-7-(samples.length-1)*spacing;
    samples.forEach((v,i)=>{
      x=startX+i*spacing;
      y=h-10-(v-low)/(high-low)*(h-20);
      if(i)path.lineTo(x,y);else path.moveTo(x,y);
    });
    g.lineWidth=3.5;g.strokeStyle=color;g.lineJoin="round";g.stroke(path);
    path.lineTo(x,h);path.lineTo(startX,h);path.closePath();
    const grad=g.createLinearGradient(0,0,0,h);
    grad.addColorStop(0,color);grad.addColorStop(1,"transparent");
    g.globalAlpha=.32;g.fillStyle=grad;g.fill(path);g.globalAlpha=1;
    g.fillStyle=color;g.beginPath();g.arc(x,y,5,0,Math.PI*2);g.fill();
  }
}
function metric(id,val,info){
  const node=$(id);
  node.querySelector("b").textContent=val==null?"–":Math.round(val)+" %";
  node.querySelector(".sub").textContent=info||"Nicht verfügbar";
  const history=series[id];
  if(val==null){history.length=0;return}
  history.push(val);
  if(history.length>60)history.shift();
  const avg=history.reduce((s,n)=>s+n,0)/history.length;
  node.title=history.length+" Messungen · Ø "+memory.format(avg)+" % · Spitze "+Math.round(Math.max(...history))+" %";
}
function labelFeed(text){
  $("streamText").textContent=text;
  $("stream").classList.toggle("off",text!=="Live");
  $("stream").setAttribute("aria-pressed",String(live));
  $("stream").title=live?"Live-Anzeige pausieren · letzte 60 Sekunden":"Live-Anzeige fortsetzen";
}
function connect(){
  feed?.close();feed=null;
  if(!live||document.hidden){labelFeed("Pausiert");return}
  labelFeed("Verbinde");
  const source=feed=new EventSource("/api/monitor");
  source.onmessage=event=>{
    if(source!==feed)return;
    const v=JSON.parse(event.data);
    if(v.t-lastStamp>3500)Object.values(series).forEach(s=>s.length=0);
    if(v.t===lastStamp)return;
    lastStamp=v.t;
    labelFeed("Live");
    const temp=x=>x==null?"":x+" °C";
    metric("cpu",v.cpu,temp(v.cpu_temp)||"Prozessor");
    metric("gpu",v.gpu,[temp(v.gpu_temp),v.watts==null?"":v.watts+" W"].filter(Boolean).join(" · "));
    for (const k of ["ram","vram"]){
      const total=v[k+"_total"],used=v[k+"_used"];
      const gb=x=>memory.format(x/1024);
      metric(k,total&&used!=null?100*used/total:null,total&&used!=null?gb(used)+" / "+gb(total)+" GiB":"");
    }
    state.free_mb=v.vram_free;
    deviceInfo();
    if(!generating&&state.busy!==!!v.job?.id&&!saving)refresh();
    drawCharts();
  };
  source.onerror=()=>{if(feed===source)labelFeed("Offline")};
}
$("stream").onclick=()=>{live=!live;remember("stream",live?"on":"off");connect()};
document.addEventListener("visibilitychange",connect);
window.addEventListener("pagehide",()=>feed?.close());
window.addEventListener("pageshow",e=>{if(e.persisted)connect()});
modified();
startStudio();
connect();
