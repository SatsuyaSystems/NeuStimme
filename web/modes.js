"use strict";

const modeHints = {
  standard: "Releases memory after each recording.",
  turbo: "Keeps the model loaded for faster follow-up recordings.",
  live: "Keeps the model loaded and plays a buffered preview. Speed and pitch apply to the saved WAV."
};
const playbackNames = {standard:"Standard", turbo:"Turbo", live:"Live"};
let playback = "standard";
let releasing = false;
let livePreview = null;

function drawModes() {
  const engine = state.engine || {};
  for (const button of document.querySelectorAll("[data-playback]")) {
    button.setAttribute("aria-pressed", String(button.dataset.playback === playback));
    button.disabled = generating || releasing;
  }
  const hint = t(modeHints[playback]);
  if ($("modeHint").textContent !== hint) $("modeHint").textContent = hint;
  $("trim").disabled = $("dynamic").disabled = playback === "live";
  $("liveSettings").hidden = playback !== "live";
  $("resident").hidden = !engine.loaded && !engine.restoring && !engine.whisper;
  $("residentInfo").textContent = engine.whisper ? t("Whisper active")
    : engine.restoring ? t("Waiting to reload") : [engine.model,modeNames[engine.device],t("Loaded")].join(" · ");
  $("unload").hidden = engine.whisper || previewOnly;
  $("unload").disabled = generating || releasing || state.busy;
}

async function releaseModel() {
  if (releasing || generating || previewOnly) return;
  releasing = true;
  drawModes();
  $("generate").disabled = true;
  try {
    state.engine = await api("/api/unload","POST",{});
    await refresh();
  } catch (error) {
    showMessage("err",error.message);
  } finally {
    releasing = false;
    showState();
  }
}

function choosePlayback(name, initial=false) {
  playback = Object.hasOwn(modeHints,name) ? name : "standard";
  remember("playback",playback);
  drawModes();
  if (!initial && playback === "standard" && !state.busy) releaseModel();
}
for (const button of document.querySelectorAll("[data-playback]"))
  button.onclick = () => choosePlayback(button.dataset.playback);
$("unload").onclick = releaseModel;

function stopLive() {
  if (!livePreview) return;
  const {controller,context,timer} = livePreview;
  livePreview = null;
  controller.abort();
  clearInterval(timer);
  context.close().catch(()=>{});
  $("liveLine").hidden = true;
}
$("stopLive").onclick = stopLive;
window.addEventListener("pagehide",stopLive);

function previewUnavailable() {
  stopLive();
  $("modeHint").textContent = t("Preview unavailable. The finished WAV will appear in history.");
}

// Create the context during the user gesture, before awaiting the job ID.
function prepareLive(id) {
  try {
    const context = new AudioContext();
    const session = livePreview = {id, context, controller:new AbortController()};
    context.resume().catch(()=>{ if (livePreview === session) previewUnavailable(); });
    $("liveStatus").textContent = t("Buffering …");
    $("bufferLevel").value = 0;
    $("liveLine").hidden = false;
  } catch {previewUnavailable();}
}

async function listenLive(id) {
  const session = livePreview;
  if (!session || session.id !== id || session.attached) return;
  session.attached = true;
  const {context,controller} = session;
  const rate = 44100;
  let queue = [], queued = 0, end = 0, target = 1.4, playing = false, carry = null;
  function showBuffer() {
    const seconds = queued + Math.max(0,end-context.currentTime);
    $("bufferLevel").value = seconds;
    $("liveStatus").textContent = (playing ? "Live" : t("Buffering …"))+" · "+decimal(seconds)+" s";
    if (session.done && seconds <= 0) stopLive();
  }
  function schedule(finish) {
    const now = context.currentTime;
    if (playing && end < now) {
      playing = false;
      target = Math.min(3,target + .6);
    }
    if (!playing && queued < target && !finish) return;
    playing = true;
    end = Math.max(end,now+.025);
    for (const buffer of queue) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start(end);
      end += buffer.duration;
    }
    queue = [];
    queued = 0;
  }
  try {
    const response = await fetch("/api/live/"+id,{signal:controller.signal,cache:"no-store"});
    if (!response.ok || !response.body) throw new Error();
    const reader = response.body.getReader();
    if (livePreview !== session) return;
    session.timer = setInterval(showBuffer,150);
    while (true) {
      const {value,done} = await reader.read();
      if (livePreview !== session) return;
      if (done) break;
      // HTTP chunks may split even a single 16-bit sample.
      let bytes = value;
      if (carry !== null) {
        bytes = new Uint8Array(value.length+1);
        bytes[0] = carry;
        bytes.set(value,1);
      }
      carry = bytes.length % 2 ? bytes[bytes.length-1] : null;
      const count = bytes.length >> 1;
      if (!count) continue;
      const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      const buffer = context.createBuffer(1,count,rate);
      const samples = buffer.getChannelData(0);
      for (let i=0;i<count;i++) samples[i] = view.getInt16(i*2,true)/32768;
      queue.push(buffer);
      queued += buffer.duration;
      schedule(false);
    }
    schedule(true);
    session.done = true;
  } catch {
    if (livePreview === session) previewUnavailable();
  }
}
