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
  $("theme").title=on?t("Dark theme"):t("Light theme");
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
    speed:()=>value.toFixed(2).replace(".",lang==="de"?",":".")+"×",
    pitch:()=>signed(value)+(Math.abs(value)===1?t(" semitone"):t(" semitones")),
    sentence_ms:()=>value?(value/1000).toFixed(2).replace(".",lang==="de"?",":".")+" s":t("Natural"),
    pause_ms:()=>value+" ms",
    top_k:()=>String(value)
  };
  $(f.id+"Value").textContent=format[f.id]?format[f.id]():value.toFixed(2).replace(".",lang==="de"?",":".");
  if(f.id==="sentence_ms")$("pauseHint").textContent=value?t("Adds silence between sentences. Generation takes longer."):t("The model chooses how long to pause.");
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
  pause:"Pause", "short pause":t("Short pause"),whisper:t("Whisper"),laughing:t("Laugh"),sigh:t("Sigh"),
  angry:t("Angry"),sad:t("Sad"),excited:t("Excited"),screaming:t("Scream"),
  emphasis:t("Emphasis"),inhale:t("Inhale"),exhale:t("Exhale"),chuckle:t("Chuckle"),surprised:t("Surprised")
};
for(const [id,title] of Object.entries(tagLabels)){
  const b=document.createElement("button");
  b.type="button";b.dataset.tag=id;b.textContent=title;
  const code=document.createElement("span");code.textContent="["+id+"]";b.append(code);
  $("tagList").append(b);
}
$("moreTags").onclick=()=>$("tags").showModal();
for (const button of document.querySelectorAll("[data-tag]")) button.onclick=()=>{
  const a=input.selectionStart,b=input.selectionEnd;
  const tag=(a&&!/\s/.test(input.value[a-1])?" ":"")+"["+button.dataset.tag+"] ";
  if($("tags").open)$("tags").close();
  if(input.value.length+tag.length>input.maxLength) return showMessage("err",t("There is not enough space for this tag."));
  input.setRangeText(tag,a,a,"end");
  input.setSelectionRange(a+tag.length,b+tag.length);
  input.focus();modified();
};
input.onkeydown=e=>{
  if((e.ctrlKey||e.metaKey)&&e.key==="Enter"&&!$("generate").disabled){e.preventDefault();$("studio").requestSubmit()}
};

// One shared player. Speech uses 16-bit mono, ACE exports 24-bit stereo.
let current=null, peaks=[], pendingWave=null;
const track=$("track");
// Listening level stays separate from the settings sent to the speech engine.
const volume=$("volume"), mute=$("mute");
let lastVolume=clamp(Number(recalled("volume")) || 100,1,100);
function setPlaybackVolume(percent) {
  if (percent>0) lastVolume=percent;
  volume.value=percent;
  const label=percent+"%";
  volume.style.setProperty("--fill",label);
  volume.setAttribute("aria-valuetext",label);
  $("volumeValue").textContent=label;
  mute.title=percent ? t("Mute") : t("Unmute");
  mute.setAttribute("aria-label",mute.title);
  symbol(mute,percent ? "volume" : "muted");
  track.volume=preview.volume=percent/100;
  if (livePreview) {
    const {gain,context}=livePreview;
    gain.gain.setTargetAtTime(track.volume,context.currentTime,.01);
  }
  remember("volume",String(lastVolume));
  remember("muted",percent ? "no" : "yes");
}
volume.oninput=()=>setPlaybackVolume(volume.valueAsNumber);
mute.onclick=()=>setPlaybackVolume(volume.valueAsNumber ? 0 : lastVolume);
setPlaybackVolume(recalled("muted")==="yes" ? 0 : lastVolume);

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
  control.title=playing?t("Pause playback"):t("Play");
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
  $("empty").textContent=q?t("No matching recordings."):t("No recordings yet.");
}
$("search").oninput=filterClips;
function repeatEffect(on) {
  track.loop=on;
  $("repeatSfx").setAttribute("aria-pressed",String(on));
}
$("repeatSfx").onclick=()=>repeatEffect(!track.loop);
function selectTrack(clip) {
  track.pause();
  pendingWave?.abort();
  current=clip||null;
  $("repeatSfx").hidden=clip?.mode!=="sfx";
  repeatEffect(clip?.mode==="sfx" && !!clip.settings.loop);
  $("transport").hidden=$("saveCurrent").hidden=!clip;
  $("noCurrent").hidden=!!clip;
  peaks=[];
  if (!clip) {
    track.removeAttribute("src");track.load();return;
  }
  track.src=clip.url;
  $("saveCurrent").href=clip.url+"?download=1";
  $("trackInfo").textContent=clip.mode==="sfx"?sfxUI.title(clip):clip.mode==="music"?musicUI.title(clip):clip.mode==="dialog"?clip.name:[voiceName(clip),clipMood(clip),modeNames[clip.mode]].join(" · ");
  $("trackInfo").title=clip.text;
  $("seek").value=0;
  pendingWave=new AbortController();
  // Read PCM incrementally. A dialogue can be too large for one ArrayBuffer.
  fetch(clip.url,{signal:pendingWave.signal}).then(async response=>{
    const size = Number(response.headers.get("Content-Length"))-44;
    if (!response.ok || !response.body || size<2 || !Number.isFinite(size)) return;
    const bins = Math.min(750,Math.floor(size/2));
    const values = new Array(bins).fill(0);
    const reader = response.body.getReader();
    const bytes=clip.bits===24 ? 3 : 2;
    let offset = -44, low = 0;
    while(true) {
      const {value,done} = await reader.read();
      if (current!==clip) return;
      if (done) break;
      for(let i=0;i<value.length;i++,offset++){
        if (offset<0) continue;
        // Use the two most significant bytes of each signed little-endian sample.
        if (offset%bytes===bytes-2) low=value[i];
        if (offset%bytes!==bytes-1) continue;
        const bin = Math.floor((offset-1)*bins/size);
        const amplitude = Math.abs(((value[i]<<24)>>16)+low)/32768;
        if(amplitude>values[bin]) values[bin]=amplitude;
      }
    }
    peaks = values;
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
  if($("err").textContent===t("Cannot play the WAV file.")) showMessage("err");
  try {await track.play()}
  catch(error) {
    // Switching versions can interrupt play() while metadata is still loading.
    if(error.name!=="AbortError" && current?.id===item.id) showMessage("err",t("Cannot play the WAV file."));
  }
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
  node.querySelector(".sub").textContent=info||t("Unavailable");
  const history=series[id];
  if(val==null){history.length=0;return}
  history.push(val);
  if(history.length>60)history.shift();
  const avg=history.reduce((s,n)=>s+n,0)/history.length;
  node.title=history.length+t(" samples · avg. ")+memory.format(avg)+t(" % · peak ")+Math.round(Math.max(...history))+" %";
}
function labelFeed(text){
  $("streamText").textContent=text;
  $("stream").classList.toggle("off",text!=="Live");
  $("stream").setAttribute("aria-pressed",String(live));
  $("stream").title=live?t("Pause live monitoring · last 60 seconds"):t("Resume live monitoring");
}
function connect(){
  feed?.close();feed=null;
  if(!live||document.hidden){labelFeed(t("Paused"));return}
  labelFeed(t("Connecting"));
  const source=feed=new EventSource("/api/monitor");
  source.onmessage=event=>{
    if(source!==feed)return;
    const v=JSON.parse(event.data);
    if(v.t-lastStamp>3500)Object.values(series).forEach(s=>s.length=0);
    if(v.t===lastStamp)return;
    lastStamp=v.t;
    labelFeed("Live");
    const temp=x=>x==null?"":x+" °C";
    metric("cpu",v.cpu,temp(v.cpu_temp)||t("Processor"));
    metric("gpu",v.gpu,[temp(v.gpu_temp),v.watts==null?"":v.watts+" W"].filter(Boolean).join(" · "));
    for (const k of ["ram","vram"]){
      const total=v[k+"_total"],used=v[k+"_used"];
      const gb=x=>memory.format(x/1024);
      metric(k,total&&used!=null?100*used/total:null,total&&used!=null?gb(used)+" / "+gb(total)+" GiB":"");
    }
    state.free_mb=v.vram_free;
    if($("models").open)modelMemory();
    deviceInfo();
    state.engine=v.engine;
    drawModes();
    if(!generating&&state.busy!==v.busy&&!saving)refresh();
    drawCharts();
  };
  source.onerror=()=>{if(feed===source)labelFeed("Offline")};
}
$("stream").onclick=()=>{live=!live;remember("stream",live?"on":"off");connect()};
document.addEventListener("visibilitychange",connect);
window.addEventListener("pagehide",()=>feed?.close());
window.addEventListener("pageshow",e=>{if(e.persisted)connect()});
let chosenModel=recalled("model") || "Q4_K_M";
let monitorDownload, lastCatalog="";
const decimal=(n,digits=1)=>n.toLocaleString(locale,{minimumFractionDigits:digits,maximumFractionDigits:digits});
function addModelDelete(row,name,remove,disabled=false,note="") {
  if(previewOnly) return;
  const button=document.createElement("button");
  button.type="button";
  button.className="icon deleteModel";
  button.title=t("Delete model · {name}").replace("{name}",name);
  button.setAttribute("aria-label",button.title);
  button.innerHTML='<svg aria-hidden="true"><use href="#i-trash"/></svg>';
  button.disabled=disabled;
  button.onclick=async()=>{
    const message=t("Delete {name} from disk? Saved voices, recordings and projects will stay.").replace("{name}",name);
    if(!confirm([message,note].filter(Boolean).join("\n\n"))) return;
    button.disabled=true;
    try { await remove(); }
    finally { button.disabled=disabled; }
  };
  row.append(button);
}
function selectModel(name){
  if(!state.models?.some(m=>m.name===name && m.installed)) {
    showMessage("err",t("Model not installed."));
    return false;
  }
  chosenModel=name;
  remember("model",name);
  renderModels();
  return true;
}
function modelMemory(){
  $("modelMemory").textContent=state.cpu_only?t("CPU installation"):
    state.free_mb==null?"":t("Free VRAM")+" · "+decimal(state.free_mb/1024)+" GiB";
}
function renderModels(){
  const {models,download:dl={}}=state;
  if(!models)return;
  if(!models.some(m=>m.name===chosenModel && m.installed)) {
    chosenModel=models.find(m=>m.installed)?.name||"Q4_K_M";
    remember("model",chosenModel);
  }
  const running=["downloading","verifying"].includes(dl.state);
  const target=models.find(m=>m.name===dl.name);
  const progress=target && running ? decimal(100*(dl.bytes||0)/target.size)+" %":"";
  const activeName=models.some(m=>m.installed)?chosenModel:t("Not installed");
  $("activeModel").textContent=running?dl.name+" · "+(dl.state==="verifying"?t("Verifying …"):progress):activeName;
  $("modelBadge").textContent=activeName;
  const messages={
    paused:t("Paused. You can resume the download."),
    invalid:t("Checksum mismatch. Please download the model again."),
    failed:t("Download failed. Check your connection and free space, then try again."),
    done:t("Ready to select."),verifying:t("Verifying …"),downloading:progress
  };
  $("transfer").textContent=target?target.name+" · "+messages[dl.state]:"";
  modelMemory();
  clearTimeout(monitorDownload);
  if(running)monitorDownload=setTimeout(fetchModels,1200);
  const key=JSON.stringify([models,chosenModel,dl.state,dl.name,previewOnly,state.whisper_installed]);
  if(key===lastCatalog)return;
  lastCatalog=key;
  $("variants").replaceChildren(...models.map(m=>{
    const row=document.createElement("div");
    const selected=m.name===chosenModel && m.installed;
    row.className="variant"+(selected?" selected":"");
    const info=document.createElement("div"),title=document.createElement("strong"),sub=document.createElement("p");
    title.textContent=m.name+(m.name==="Q4_K_M"?" · "+t("Default"):"");
    sub.className="meta";
    sub.textContent=decimal(m.size/1e9,2)+" GB · "+t("Estimated VRAM")+" "+decimal(m.vram)+" GB";
    info.append(title,sub);
    const button=document.createElement("button");
    button.type="button";
    const active=target===m && running;
    button.className=m.installed && !selected?"primary":"outline";
    button.disabled=selected || (!m.installed && (previewOnly || (running && (!active || dl.state==="verifying"))));
    button.textContent=selected?t("Selected"):m.installed?t("Select"):active?
      (dl.state==="verifying"?t("Verifying …"):t("Pause download")):
      target===m && dl.state==="paused"?t("Resume"):t("Download");
    button.onclick=async()=>{
      if(m.installed){selectModel(m.name);$("models").close();return}
      if(!active && !window.confirm(t("Download {name} ({size} GB) from Hugging Face?")
        .replace("{name}",m.name).replace("{size}",decimal(m.size/1e9,2))))return;
      button.disabled=true;
      await fetchModels({action:active?"pause":"download",name:m.name});
      button.disabled=false;
    };
    row.append(info,button);
    if(m.installed) addModelDelete(row,"S2 Pro · "+m.name,()=>fetchModels({action:"delete",name:m.name}),active);
    return row;
  }));
  if(state.whisper_installed) {
    const row=document.createElement("div");
    row.className="variant";
    const title=document.createElement("strong");
    title.textContent="Whisper Base · Q5_1";
    row.append(title);
    addModelDelete(row,title.textContent,()=>fetchModels({action:"delete",name:"whisper"}),false,
      t("The next transcription will download Whisper again."));
    $("variants").append(row);
  }
}
async function fetchModels(payload){
  try{
    const reply=await api("/api/models",payload?"POST":"GET",payload);
    Object.assign(state,reply);
    showMessage("modelError");
    renderModels();
    if(payload?.action==="delete" || (reply.download.state==="done" && !state.ready)) await refresh();
  }catch(e){
    showMessage("modelError",e.message);
    if(!payload)monitorDownload=setTimeout(fetchModels,4000);
  }
}
$("openModels").onclick=$("designModels").onclick=()=>{$("models").showModal();fetchModels()};
choosePlayback(recalled("playback"),true);
modified();
document.addEventListener("DOMContentLoaded",()=>{
  startStudio();
  connect();
});
