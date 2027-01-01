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
const clipMood = clip => clip.emotion_ranges?.length ? t("Section emotions") : moods[clip.emotion] || "Neutral";
let state = {ready:false, busy:false, voices:[], clips:[]};
let generating = false;
let previewOnly = false;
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
const voiceName = item => item.voice_prompt ? t("Voice studio") : item.voice_id ? item.voice : t("Random voice");
const getVoice = () => state.voices.find(item => item.id === voice.value);
const modified = () => {
  speechEditor.modified();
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
  mixUI.pause();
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
  if(!$("sfx").hidden) {
    $("device").textContent=$("sfxDevice").selectedOptions[0].textContent;
    return;
  }
  const gpu = state.device || "";
  const music = !$("music").hidden;
  const available = state.free_mb != null ? memory.format(state.free_mb/1024) + t(" GiB VRAM free") : "";
  $("device").textContent = !music && (mode.value === "cpu" || state.cpu_only) ? t("Processing on the CPU.")
    : [gpu.replace(/^NVIDIA (GeForce )?/,"").replace(/ Laptop GPU$/," Laptop"),available].filter(Boolean).join(" · ");
}
function openWorkspace(id) {
  const music = id==="music", mix = id==="mix", effect=id==="sfx";
  if(mix || !$("mix").hidden || !$("designer").hidden || id==="designer") stopAudio();
  for (const panel of ["studio","designer","music","dialogEditor","mix","sfx"]) $(panel).hidden=panel!==id;
  if (!mix) $(id).append($("player"));
  $("openStudio").setAttribute("aria-pressed",String(id==="studio"));
  $("openDialog").setAttribute("aria-pressed",String(id==="dialogEditor"));
  $("openSpeech").setAttribute("aria-pressed",String(id==="studio" || id==="dialogEditor"));
  $("openVoiceStudio").setAttribute("aria-pressed",String(id==="designer"));
  $("openMusic").setAttribute("aria-pressed",String(music));
  $("openMix").setAttribute("aria-pressed",String(mix));
  $("openSfx").setAttribute("aria-pressed",String(effect));
  $("speechBadge").hidden=music || mix || effect;
  $("musicBadge").hidden=!music;
  $("audioFormat").textContent=music?t("48 kHz · 24-bit · Stereo"):effect?t("44.1 kHz · 16-bit · Stereo"):t("44.1 kHz · 16-bit · Mono");
  try {sessionStorage.setItem("neustimme.workspace",id)} catch {}
  document.dispatchEvent(new Event("workspace"));
  showState();
}
$("openStudio").onclick=()=>openWorkspace("studio");
$("openDialog").onclick=()=>openWorkspace("dialogEditor");
$("openMusic").onclick=()=>openWorkspace("music");
$("openMix").onclick=()=>openWorkspace("mix");
$("openSfx").onclick=()=>openWorkspace("sfx");
$("openSpeech").onclick=()=>openWorkspace("studio");

function showState() {
  const busy = generating || state.busy || releasing;
  drawModes();
  const status = $("status");
  const ready = state.ready || (!$("mix").hidden && !!state.models);
  status.dataset.state = previewOnly ? "preview" : busy ? "working" : ready ? "ok" : "error";
  status.textContent = previewOnly ? t("Read-only preview") : busy ? t("Working") : ready ? t("Ready locally") : t("Not ready");
  $("readOnly").hidden=!previewOnly;
  $("generate").hidden=previewOnly;
  $("copyText").hidden=!previewOnly;
  $("generate").disabled = previewOnly || !!submitting || releasing || !state.ready;
  $("generate").classList.toggle("busy",!!submitting);
  $("generate").querySelector("span").textContent = busy ? t("Add to queue") : t("Generate speech");
  $("language").disabled = generating;
  if (state.models) renderModels();
  for (const button of document.querySelectorAll("#add,#newVoice,#designAdd,#openDesigner,#libraryDesigner,.varyVoice,.remove:not(#mixDeleteTrack),.editVoice")) {
    button.disabled=previewOnly || (busy && (button.id==="deleteVoice" || button.closest(".voiceItem")!==null));
  }
  $("designGenerate").disabled = previewOnly || (!!$("designBase").value && !state.ready);
  $("designSave").inert = previewOnly;
  deviceInfo();
  if (!$("music").hidden) musicUI.update();
  if (!$("sfx").hidden) sfxUI.update();
  mixUI.updateAccess();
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
    const edit = node.querySelector(".editVoice");
    edit.setAttribute("aria-label",t("Edit {name}").replace("{name}",()=>item.name));
    edit.onclick = () => openVoiceEditor(item);
    node.querySelector(".varyVoice").onclick = () => openVoiceStudio({base:item});
    restore.onclick = () => {
      $("library").close();
      choose(item.id);
      input.focus();
    };
  } else {
    const isDialog = item.mode==="dialog", song=item.mode==="music", effect=item.mode==="sfx";
    restore.hidden = isDialog;
    title.textContent = effect ? sfxUI.title(item) : song ? musicUI.title(item) : isDialog ? item.name : [voiceName(item), clipMood(item)].join(" · ");
    const stamp = new Date(item.created);
    const sub = document.createElement("span");
    const info = effect ? sfxUI.info(item) : song ? musicUI.info(item) : isDialog ? [t("Dialogue")] : [item.model||"Q4_K_M",playbackNames[item.playback]||"Standard",modeNames[item.mode]];
    sub.textContent = [...info,length, Number.isNaN(stamp.getTime()) ? "" : dates.format(stamp)]
      .filter(Boolean).join(" · ");
    title.append(sub);
    description.textContent = item.voice_prompt ? item.voice_prompt+" · "+item.text : item.text;
    description.title=description.textContent;
    if (item.voice_prompt) {
      symbol(restore,"spark");
      restore.title = t("Voice studio");
      restore.setAttribute("aria-label",restore.title);
    }
    node.querySelector(".download").href = item.url+"?download=1";
    if(song) musicUI.tracks(node,item);
    node.querySelector(".listen").onclick = () => playItem(item);
    node.querySelector(".toMix").onclick = () => {
      openWorkspace("mix");
      mixUI.append(item.id);
      window.scrollTo(0,0);
    };
    restore.onclick = () => {
      if (item.voice_prompt) return openVoiceStudio({take:item});
      if(effect) return sfxUI.restore(item);
      if(song) return musicUI.restore(item);
      if (input.value.trim() && input.value !== item.text && !window.confirm(t("Replace the current text?"))) return;
      openWorkspace("studio");
      const match = state.voices.find(v => v.id === item.voice_id);
      choose(match?.id);
      input.value = item.text;
      speechEditor.restore(item.emotion_ranges);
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
    updateQueue(state.queue);
    for (const opt of mode.options) opt.disabled=!!state.cpu_only && ["cuda","hybrid"].includes(opt.value);
    if (mode.selectedOptions[0]?.disabled) mode.value="auto";
    if (changed) renderVoices(voice.value || recalled("voice"));
    renderHistory();
    document.dispatchEvent(new Event("studio-state"));
    showMessage("offline", state.ready ? "" : !state.models.some(m=>m.installed)
      ? t("No speech model installed. Download one via Voice studio → Speech model.")
      : t("The speech model is not ready yet. NeuStimme will check again automatically."));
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
    if(reply.id!==id || !(reply.status==="running" || reply.status==="queued" || (reply.status==="done" && reply.result?.id))) {
      throw Object.assign(new Error(t("Cannot read job status.")),{transport:true});
    }
    return reply;
  } finally {clearTimeout(timer)}
}
async function submitJob(id,payload) {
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
      showMessage("offline",t("Checking connection …"));
      await delay(Math.min(3000,errors*750));
      continue;
    }
    if (errors) showMessage("offline");
    return reply;
  }
}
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
  if ($("generate").disabled || !input.value.trim()) return;
  showMessage("err");
  const text = input.value.trim();
  if (!generating) stopAudio();
  try {
    const result = await enqueueJob({
      playback, text, model:chosenModel, voice:voice.value, emotion:emotion.value, emotion_ranges:speechEditor.ranges(),
      mode:mode.value, settings:{...settings}
    });
    if (track.paused && !$("studio").hidden) {
      selectTrack(result);
      if (input.value.trim()===text && document.activeElement!==input)
        $("player").scrollIntoView({block:"nearest"});
    }
  } catch (error) {
    showMessage("err",error.message);
  }
};

async function startStudio() {
  try {
    const workspace=sessionStorage.getItem("neustimme.workspace");
    if (["designer","music","dialogEditor","mix","sfx"].includes(workspace)) openWorkspace(workspace);
  } catch {}
  await Promise.all([refresh(),checkAccess()]);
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
$("add").onclick = $("newVoice").onclick = () => openVoiceEditor();

function confirmDelete(item, isVoice) {
  stopAudio();
  const kind = isVoice ? "voices" : "clips";
  $("question").textContent = isVoice ? t("Delete voice?") : t("Delete recording?");
  $("confirmText").textContent = isVoice
    ? t("Permanently delete the recording, transcript and voice profile for “") + item.name + t("”? Your generated recordings will remain in history.")
    : item.tracks?.length ? t("This deletes the song, its separate tracks and its history entry.") :
      t("This permanently deletes the WAV file and its history entry.");
  showMessage("deleteError");
  $("confirm").showModal();
  $("remove").onclick = async () => {
    if (!isVoice && mixUI.usesDraft(item.id)) {
      showMessage("deleteError",t("This recording is used in your Studio draft. Remove it from the timeline before deleting it."));
      return;
    }
    $("remove").disabled = true;
    if (!isVoice && item.id===current?.id) selectTrack(null);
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
      if (!isVoice && !current) selectTrack(item);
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
