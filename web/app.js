"use strict";

const $ = id => document.getElementById(id);
const input = $("text");
const voice = $("voice");
const mode = $("mode");
const emotion = $("emotion");
const memory = new Intl.NumberFormat(locale, {maximumFractionDigits: 1});
const dates = new Intl.DateTimeFormat(locale, {day:"2-digit", month:"2-digit", year:"numeric", hour:"2-digit", minute:"2-digit"});
const modeNames = {audio:t("Processing audio"), profile:t("Creating voice profile · CPU"), cuda:"CUDA", hybrid:"Hybrid", cpu:"CPU"};
const moods = Object.fromEntries([...emotion.options].map(opt => [opt.value, opt.text]));
let state = {ready:false, busy:false, voices:[], clips:[]};
let generating = false;
let previewOnly = false;
let job = {};
let saving = false;
let requestNumber = 0;
let sampleUrl = "";
const preview = new Audio();
const showMessage = (id, message = "") => {
  $(id).hidden = !message;
  $(id).textContent = message;
};
const duration = s => Math.floor(s/60) + ":" + String(Math.floor(s%60)).padStart(2,"0");
const makeOption = (v, name) => new Option(name, v);
const voiceName = item => item.voice_id ? item.voice : t("Random voice");
const getVoice = () => state.voices.find(item => item.id === voice.value);
const modified = () => {
  $("counter").textContent = input.value.length + " / 1200";
  input.setCustomValidity(input.value && !input.value.trim() ? t("Please enter some text.") : "");
  $("example").hidden = !!input.value;
  $("clear").hidden = !input.value;
  $("copyText").disabled = !input.value.trim();
  $("copyText").textContent = t("Copy text");
};

function restrictPreview() {
  previewOnly=true;
  showState();
  const message=t("This connection blocks changes (HTTP 403). Open the studio in a browser on the host computer.");
  return Object.assign(new Error(message), {status:403});
}

async function checkAccess() {
  $("recheck").disabled=true;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),6000);
  try {
    const reply=await api("/api/jobs","POST",{check:"access"},controller.signal);
    if(reply.access==="ok") {
      previewOnly=false;
      showState();
    }
  } catch (e) {
    if(e.status!==403 && previewOnly) showMessage("offline",e.message);
  } finally {
    clearTimeout(timer);
    $("recheck").disabled=false;
  }
}
$("recheck").onclick=checkAccess;
$("copyText").onclick=async()=>{
  try {
    await navigator.clipboard.writeText(input.value);
    $("copyText").textContent=t("Text copied");
  } catch {
    input.focus();
    input.select();
    $("copyText").textContent=t("Text selected");
  }
};

async function api(url, method="GET", body, signal) {
  const headers = {};
  if (method !== "GET") headers["X-Neustimme"] = "1";
  if (body instanceof Blob) {
    headers["Content-Type"]="application/octet-stream";
    headers["X-Whisper-Language"]=$("asrLang").value;
  } else if (body && !(body instanceof FormData)) {
    body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let response, result;
  try {
    response = await fetch(url, {method, headers, body, signal, cache:"no-store"});
    result = await response.json();
    if (!result || typeof result!=="object") throw new Error();
  } catch {
    const status=response?.status;
    if (method!=="GET" && status===403) throw restrictPreview();
    const message = status ? t("Unexpected response (HTTP ")+status+t("). Check the connection to the local studio.")
      : t("Cannot reach NeuStimme. Check that the local server is running.");
    throw Object.assign(new Error(message), {transport:true,status});
  }
  if (method!=="GET" && response.status===403) throw restrictPreview();
  if (!response.ok || result.error) {
    throw Object.assign(new Error(t(result.error) || t("Request failed (HTTP ")+response.status+")."),{status:response.status});
  }
  return result;
}

function stopAudio(except) {
  stopLive();
  for (const player of [preview, ...document.querySelectorAll("audio")]) {
    if (player !== except && !player.paused) player.pause();
  }
}
document.addEventListener("play", event => stopAudio(event.target), true);
preview.onplay = () => {
  stopAudio(preview);
  $("preview").textContent = "Pause";
};
preview.onpause = preview.onended = () => { $("preview").textContent = t("Preview"); };
$("preview").onclick = async () => {
  if (!preview.paused) return preview.pause();
  const item = getVoice();
  if (!item) return;
  if (preview.getAttribute("src") !== item.url) preview.src = item.url;
  try { await preview.play(); }
  catch { showMessage("err",t("Cannot play the preview.")); }
};
function voiceInfo() {
  preview.pause();
  const item = getVoice();
  $("preview").hidden = !item;
  $("deleteVoice").hidden = !item;
  $("deleteVoice").title = item ? t("Delete {name}").replace("{name}",()=>item.name) : "";
  if (state.ready) remember("voice",voice.value);
  $("voiceIcon").setAttribute("href", item ? "#i-person" : "#i-shuffle");
  $("voiceInfo").textContent = item ? t("Reference · ") + duration(Math.round(item.seconds))
    : t("The voice changes with each generation.");
}
function deviceInfo() {
  const gpu = state.device || "";
  const available = state.free_mb != null ? memory.format(state.free_mb/1024) + t(" GiB VRAM free") : "";
  $("device").textContent = mode.value === "cpu" || state.cpu_only ? t("Processing on the CPU.")
    : [gpu.replace(/^NVIDIA (GeForce )?/,"").replace(/ Laptop GPU$/," Laptop"),available].filter(Boolean).join(" · ");
}
function showState() {
  const busy = generating || state.busy || releasing;
  drawModes();
  const status = $("status");
  status.dataset.state = previewOnly ? "preview" : busy ? "working" : state.ready ? "ok" : "error";
  status.textContent = previewOnly ? t("Read-only preview") : busy ? t("Working") : state.ready ? t("Ready locally") : t("Not ready");
  $("readOnly").hidden=!previewOnly;
  $("generate").hidden=previewOnly;
  $("copyText").hidden=!previewOnly;
  $("generate").disabled = previewOnly || busy || !state.ready;
  $("generate").classList.toggle("busy", busy);
  $("generate").querySelector("span").textContent = generating ? t("Generating …")
    : state.busy ? t("Working …") : t("Generate speech");
  for (const element of [voice,mode,emotion,$("example"),$("manage"),$("add"),$("reset"),$("advanced"),$("clear"),...document.querySelectorAll(".controls input,.inline-tags button")]) {
    element.disabled = generating;
  }
  input.readOnly = generating;
  $("language").disabled = generating;
  $("openModels").disabled = generating;
  if (state.models) renderModels();
  for (const button of document.querySelectorAll(".restore")) button.disabled = generating;
  for (const button of document.querySelectorAll("#add,#newVoice,.remove")) {
    button.disabled=previewOnly || generating || (button.id==="deleteVoice" && busy);
  }
  if (!generating) $("progress").textContent = state.busy ? t("Another job is running.") : "";
  deviceInfo();
}
function choose(id) {
  voice.value = state.voices.some(item => item.id === id) ? id : "";
  voiceInfo();
}

function card(item, isVoice) {
  const node = $(isVoice ? "card":"clip").content.firstElementChild.cloneNode(true);
  node.dataset.id = item.id;
  const title = node.querySelector("h3");
  const description = node.querySelector(".body");
  const restore = node.querySelector(".restore");
  const length = duration(Math.max(1,Math.round(item.seconds)));
  if (isVoice) {
    title.textContent = item.name;
    description.textContent = item.transcript;
    node.querySelector(".meta").textContent = t("Reference · ")+length;
    const player=node.querySelector("audio");
    player.src=item.url;
    player.setAttribute("aria-label",t("Preview {name}").replace("{name}",()=>item.name));
    restore.onclick = () => {
      $("library").close();
      choose(item.id);
      input.focus();
    };
  } else {
    title.textContent = [voiceName(item), moods[item.emotion] || "Neutral"].join(" · ");
    const stamp = new Date(item.created);
    const sub = document.createElement("span");
    sub.textContent = [item.model||"Q4_K_M",playbackNames[item.playback]||"Standard",modeNames[item.mode],length, Number.isNaN(stamp.getTime()) ? "" : dates.format(stamp)]
      .filter(Boolean).join(" · ");
    title.append(sub);
    description.textContent = item.text;
    description.title=item.text;
    node.querySelector(".download").href = item.url+"?download=1";
    node.querySelector(".listen").onclick = () => playItem(item);
    restore.onclick = () => {
      if (input.value.trim() && input.value !== item.text && !window.confirm(t("Replace the current text?"))) return;
      const match = state.voices.find(v => v.id === item.voice_id);
      choose(match?.id);
      input.value = item.text;
      emotion.value = item.emotion in moods ? item.emotion : "";
      mode.value = state.cpu_only ? "cpu" : item.requested_mode || "auto";
      choosePlayback(item.playback);
      const restored=selectModel(item.model||"Q4_K_M");
      applySettings(item.settings || {});
      saveSettings();
      modified();
      deviceInfo();
      input.focus();
      if(restored) showMessage("err", !match && item.voice_id
        ? t("This voice is no longer available. Choose another voice.") : "");
    };
  }
  node.querySelector(".remove").onclick = () => confirmDelete(item, isVoice);
  return node;
}
function renderVoices(selected) {
  voice.replaceChildren(makeOption("",t("Random voice")), ...state.voices.map(v => makeOption(v.id, v.name)));
  choose(selected);
  $("voiceCount").textContent = state.voices.length;
  $("noVoices").hidden = state.voices.length > 0;
  $("voices").replaceChildren(...state.voices.map(v => card(v, true)));
}
function renderHistory() {
  $("clipCount").textContent = state.clips.length;
  $("empty").hidden = state.clips.length > 0;
  const existing = new Map([...$("clips").children].map(el => [el.dataset.id, el]));
  const ids = new Set(state.clips.map(c => c.id));
  for (const [id, el] of existing) {
    if (!ids.has(id)) {

      el.remove();
    }
  }
  let next = $("clips").firstElementChild;
  for (const clip of state.clips) {
    const el = existing.get(clip.id) || card(clip, false);
    if (next !== el) $("clips").insertBefore(el, next);
    next = el.nextElementSibling;
  }
  filterClips();
  if (!state.clips.some(item=>item.id===current?.id)) selectTrack(state.clips[0]);
  syncButtons();
}
async function refresh() {
  const n = ++requestNumber;
  try {
    const fresh = await api("/api/state");
    if (n !== requestNumber) return;
    const changed = JSON.stringify(state.voices) !== JSON.stringify(fresh.voices);
    state = fresh;
    for (const opt of mode.options) opt.disabled=!!state.cpu_only && ["cuda","hybrid"].includes(opt.value);
    if (mode.selectedOptions[0]?.disabled) mode.value="auto";
    if (changed) renderVoices(voice.value || recalled("voice"));
    renderHistory();
    showMessage("offline", state.ready ? "" : t("The speech model is not ready yet. NeuStimme will check again automatically."));
  } catch (error) {
    if (n !== requestNumber) return;
    state.ready = false;
    state.busy = false;
    showMessage("offline",error.message);
  }
  showState();
}
$("reload").onclick = refresh;
// A short request starts the job. The same ID recovers an interrupted acknowledgement.
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
function jobKey() {
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}
async function jobRequest(id, payload) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),8000);
  try {
    const reply=payload
      ? await api("/api/jobs","POST",{...payload,id},controller.signal)
      : await api("/api/jobs/"+id,"GET",undefined,controller.signal);
    if(reply.id!==id || !(reply.status==="running" || (reply.status==="done" && reply.result?.id))) {
      throw Object.assign(new Error(t("Cannot read job status.")),{transport:true});
    }
    return reply;
  } finally {clearTimeout(timer)}
}
async function waitForResult(id,payload) {
  let errors=0, firstError=null, retry=false, send=!!payload;
  while (true) {
    let reply;
    try {
      reply=await jobRequest(id,send?payload:null);
    } catch (e) {
      // After a lost POST, ask for the result first. Only retry if the job is unknown.
      if (!send && firstError && e.status===404 && !e.transport) {
        if (retry) throw firstError;
        retry=true;
        send=true;
      } else {
        if (!e.transport) throw e;
        if (send) firstError=e;
        send=false;
        if (++errors>5) throw new Error(e.message+t(" Check your history before trying again."));
      }
      $("progress").textContent=t("Checking connection …");
      await delay(Math.min(3000,errors*750));
      continue;
    }
    if(reply.status==="done")return reply.result;
    send=false;
    firstError=null;
    errors=0;
    job=reply;
    if (reply.playback==="live") listenLive(id);
    $("cancel").hidden=false;
    await delay(800);
  }
}
$("cancel").onclick = async () => {
  if (!job.id || !generating) return;
  stopLive();
  $("cancel").disabled = true;
  try { await api("/api/cancel","POST",{id:job.id}); }
  catch (error) { showMessage("err",error.message); }
  finally { $("cancel").disabled = false; }
};
voice.onchange = voiceInfo;
mode.onchange = () => {deviceInfo();saveSettings()};
emotion.onchange = () => saveSettings();
input.oninput = modified;
$("example").onclick = () => {
  input.value = t("There was still mist over the lake this morning. Then, all of a sudden, the sun came out.");
  modified();
  input.focus();
};
$("studio").onsubmit = async event => {
  event.preventDefault();
  if (previewOnly || !state.ready || generating || releasing || state.busy || !input.value.trim()) return;
  stopAudio();
  const id=jobKey();
  if (playback==="live") prepareLive(id);
  try {sessionStorage.setItem("neustimme.job",id)} catch {}
  await followJob(id,{
    playback, text:input.value.trim(), model:chosenModel, voice:voice.value, emotion:emotion.value, mode:mode.value, settings:settings
  });
};
async function followJob(id,payload) {
  generating = true;
  showMessage("err");
  showState();
  const start = Date.now();
  function elapsed() {
    const part = job.total>1 ? t("Part ") + job.part + "/" + job.total + " · " : "";
    $("progress").textContent = part + (modeNames[job.mode] || t("Processing")) + " · " + duration((Date.now() - start)/1000);
  }
  elapsed();
  const timer = setInterval(elapsed, 1000);
  try {
    const result = await waitForResult(id,payload);
    state.clips = [result, ...state.clips.filter(item => item.id !== result.id)];
    renderHistory();
    selectTrack(result);
    $("play").focus({preventScroll:true});
    $("player").scrollIntoView({block:"nearest"});
  } catch (error) {
    stopLive();
    showMessage("err",error.message);
  } finally {
    clearInterval(timer);
    try {sessionStorage.removeItem("neustimme.job")} catch {}
    job = {};
    $("cancel").hidden = true;
    generating = false;
    showState();
    await refresh();
  }
}

async function startStudio() {
  let id;
  try {id=sessionStorage.getItem("neustimme.job")} catch {}
  await Promise.all([refresh(),checkAccess()]);
  if (!generating && /^[a-f0-9]{32}$/.test(id)) await followJob(id);
}

for (const button of document.querySelectorAll("[data-close]")) {
  button.onclick = () => button.closest("dialog").close();
}
$("manage").onclick = () => {
  stopAudio();
  $("library").showModal();
};
$("library").onclose = () => {
  for (const audio of $("library").querySelectorAll("audio")) audio.pause();
};
$("add").onclick = $("newVoice").onclick = () => {
  $("library").close();
  stopAudio();
  $("uploadForm").reset();
  resetWhisper();
  showMessage("uploadError");
  $("upload").showModal();
};
function clearSample() {
  $("sample").pause();
  $("sample").removeAttribute("src");
  $("sample").load();
  $("sample").hidden = true;
  if (sampleUrl) URL.revokeObjectURL(sampleUrl);
  sampleUrl = "";
}
let recognition=null;
let suggestedText="";
function resetWhisper(){
  recognition?.abort();
  recognition=null;
  $("asr").disabled=true;
  $("asrLang").disabled=false;
  $("transcript").readOnly=false;
  if($("transcript").value===suggestedText) $("transcript").value="";
  suggestedText="";
  $("saveVoice").disabled=saving;
  $("asrHint").textContent=t("Local transcription. First use may download about 60 MB.");
}
$("asr").onclick=async()=>{
  const file=$("file").files[0], field=$("transcript");
  if(!file || recognition || saving)return;
  if(field.value.trim() && !window.confirm(t("Replace the current transcript?")))return;
  const controller=recognition=new AbortController();
  field.readOnly=true;
  $("asr").disabled=$("asrLang").disabled=$("saveVoice").disabled=true;
  showMessage("uploadError");
  $("asrHint").textContent=t("Transcribing locally … The first run may take longer.");
  try {
    const reply=await api("/api/transcribe","POST",file,controller.signal);
    if(recognition!==controller)return;
    suggestedText=field.value=reply.transcript;
    $("asrHint").textContent=t("Check the transcript before saving.");
    if(field.value.length>field.maxLength)
      showMessage("uploadError",t("Transcript must be 1 to 1200 characters long."));
    field.focus();
  } catch(error) {
    if(recognition!==controller)return;
    showMessage("uploadError",error.message);
    $("asrHint").textContent=t("You can also type the transcript manually.");
  } finally {
    if(recognition===controller){
      recognition=null;
      refresh();
      field.readOnly=false;
      $("asr").disabled=$("asrLang").disabled=$("saveVoice").disabled=false;
    }
  }
};
$("upload").onclose = ()=>{resetWhisper();clearSample()};
$("upload").oncancel = event => { if (saving) event.preventDefault(); };
$("file").onchange = () => {
  resetWhisper();
  clearSample();
  showMessage("uploadError");
  const file = $("file").files[0];
  if (!file) return;
  if (!/\.(wav|mp3)$/i.test(file.name) || file.size > 25*1024*1024 || !file.size) {
    showMessage("uploadError",t("Select a WAV or MP3 file up to 25 MiB."));
    $("file").value = "";
    return;
  }
  $("asr").disabled=false;
  sampleUrl = URL.createObjectURL(file);
  $("sample").src = sampleUrl;
  $("sample").hidden = false;
};
$("uploadForm").onsubmit = async event => {
  event.preventDefault();
  if (saving || recognition) return;
  const body = new FormData(event.currentTarget);
  for (const field of ["name","transcript"]) {
    if (!body.get(field).trim()) {
      $(field).focus();
      return showMessage("uploadError",t("Enter a voice name and the exact transcript."));
    }
    body.set(field,body.get(field).trim());
  }
  showMessage("uploadError");
  saving = true;
  for (const el of $("uploadForm").elements) el.disabled = true;
  $("saveVoice").textContent = t("Saving …");
  try {
    const item = await api("/api/voices","POST",body);
    state.voices = [item,...state.voices.filter(v => v.id !== item.id)];
    renderVoices(item.id);
    $("upload").close();
    input.focus();
    await refresh();
  } catch (error) {
    showMessage("uploadError",error.message);
  } finally {
    saving = false;
    for (const el of $("uploadForm").elements) el.disabled = false;
    $("saveVoice").textContent = t("Save voice");
  }
};

function confirmDelete(item, isVoice) {
  stopAudio();
  const kind = isVoice ? "voices" : "clips";
  $("question").textContent = isVoice ? t("Delete voice?") : t("Delete recording?");
  $("confirmText").textContent = isVoice
    ? t("Permanently delete the recording, transcript and voice profile for “") + item.name + t("”? Your generated recordings will remain in history.")
    : t("This permanently deletes the WAV file and its history entry.");
  showMessage("deleteError");
  $("confirm").showModal();
  $("remove").onclick = async () => {
    $("remove").disabled = true;
    try {
      await api("/api/" + kind + "/" + encodeURIComponent(item.id),"DELETE");
      state[kind] = state[kind].filter(v => v.id !== item.id);
      if (isVoice) {
        preview.removeAttribute("src");
        preview.load();
        renderVoices(voice.value);
      }
      else renderHistory();
      $("confirm").close();
      await refresh();
    } catch (error) {
      showMessage("deleteError",error.message);
    } finally {
      $("remove").disabled = false;
    }
  };
}

setInterval(() => {
  if (!generating && !saving && !document.hidden && !document.querySelector("dialog[open]")) refresh();
}, 12000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !generating && !saving) refresh();
});
