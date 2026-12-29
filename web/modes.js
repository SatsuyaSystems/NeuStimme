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
let performanceRun = null;
let performanceResult = null;
let previewFailed = false;

function drawModes() {
  const engine = state.engine || {};
  for (const button of document.querySelectorAll("[data-playback]")) {
    button.setAttribute("aria-pressed", String(button.dataset.playback === playback));
    button.disabled = releasing;
  }
  const hint = previewFailed && playback==="live" ? t("Preview unavailable. The finished WAV will appear in history.") : t(modeHints[playback]);
  if ($("modeHint").textContent !== hint) $("modeHint").textContent = hint;
  $("queuedLiveHint").hidden = !(generating || state.busy || releasing) || playback!=="live";
  $("trim").disabled = $("dynamic").disabled = playback === "live";
  $("liveSettings").hidden = playback !== "live";
  $("resident").hidden = !engine.loaded && !engine.restoring && !engine.whisper;
  $("residentInfo").textContent = engine.whisper ? t("Whisper active")
    : engine.restoring ? t("Waiting to reload") : [engine.model,modeNames[engine.device],t("Loaded")].join(" · ");
  $("unload").hidden = engine.whisper || previewOnly;
  $("unload").disabled = generating || releasing || state.busy;
  $("performanceButton").disabled = previewOnly || generating || releasing || !state.ready;
  $("runBenchmark").disabled = !!(previewOnly || generating || releasing || state.busy || engine.restoring || engine.whisper || performanceRun);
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
  previewFailed = false;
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
  previewFailed = true;
  drawModes();
}

// Create the context during the user gesture, before awaiting the job ID.
function prepareLive(id) {
  previewFailed = false;
  try {
    const context = new AudioContext();
    const gain = context.createGain();
    gain.gain.value = track.volume;
    gain.connect(context.destination);
    const saved = Number(recalled("liveBuffer."+chosenModel));
    const target = saved>=.65 && saved<=4 ? saved : 1.4;
    const session = livePreview = {id, context, gain, target, controller:new AbortController()};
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
  let queue = [], queued = 0, end = 0, target = session.target, playing = false, carry = null;
  let lastArrival = 0, received = 0, ratio = 1, reserve = .65;
  // Measure throughput over bursts, not individual HTTP packets. After
  // underruns we retain extra headroom for the rest of the recording.
  function adapt(seconds) {
    const now = performance.now()/1000;
    if (!lastArrival) lastArrival = now;
    const elapsed = now-lastArrival;
    if (elapsed>=.35 && received>=.15) {
      ratio = .55*ratio + .45*clamp(elapsed/received,.2,4);
      const desired = .7 + Math.max(0,ratio-.8)*2.1;
      target = clamp(.6*target + .4*desired,reserve,4);
      received = 0;
      lastArrival = now;
    }
    received += seconds;
  }
  function checkUnderrun() {
    if (playing && !session.done && end < context.currentTime) {
      playing = false;
      reserve = target = Math.min(4,target+.45);
    }
  }
  function showBuffer() {
    if (livePreview !== session) return;
    checkUnderrun();
    const seconds = queued + Math.max(0,end-context.currentTime);
    $("bufferLevel").max = target;
    $("bufferLevel").value = seconds;
    $("liveStatus").textContent = (playing ? "Live" : t("Buffering …"))+" · "+decimal(seconds)+(playing ? "" : " / "+decimal(target))+" s";
    if (session.done && seconds <= 0) stopLive();
  }
  function schedule(finish) {
    const now = context.currentTime;
    checkUnderrun();
    if (!playing && queued < target && !finish) return;
    if (!playing) end = now+.025;
    playing = true;
    for (const buffer of queue) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(session.gain);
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
      adapt(buffer.duration);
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

function displayPerformance() {
  const result = performanceResult;
  const running = Boolean(performanceRun);
  $("perfWorking").hidden = $("cancelBenchmark").hidden = !running;
  $("closePerf").disabled = $("idleMinutes").disabled = running;
  $("runBenchmark").hidden = running;
  $("runBenchmark").className = result ? "outline" : "primary";
  $("perfResult").hidden = $("applyBenchmark").hidden = !result;
  if (!result) return;
  $("perfLoad").textContent = decimal(result.load_seconds,2)+" s";
  $("perfFirst").textContent = decimal(result.first_audio,2)+" s";
  $("perfTurbo").textContent = decimal(result.turbo_rtf,2);
  $("perfLive").textContent = decimal(result.live_rtf,2);
  $("perfChoice").textContent = [playbackNames[result.playback],modeNames[result.device],
    t("Audio buffer")+" "+decimal(result.buffer_seconds,2)+" s"].join(" · ");
}
$("performanceButton").onclick = () => {
  if (performanceResult?.model !== chosenModel) performanceResult = null;
  $("perfModel").textContent = chosenModel;
  $("idleMinutes").value = String(state.engine?.idle_minutes||0);
  showMessage("perfError");
  displayPerformance();
  $("performanceDialog").showModal();
};
$("idleMinutes").onchange = async () => {
  $("idleMinutes").disabled = true;
  showMessage("perfError");
  try {
    state.engine = await api("/api/benchmark","POST",{idle_minutes:Number($("idleMinutes").value)});
  } catch (error) {
    $("idleMinutes").value = String(state.engine?.idle_minutes||0);
    showMessage("perfError",error.message);
  } finally { $("idleMinutes").disabled = !!performanceRun; }
};
$("performanceDialog").oncancel = event => {
  if (performanceRun) event.preventDefault();
};
$("cancelBenchmark").onclick = async () => {
  if (!performanceRun) return;
  $("cancelBenchmark").disabled = true;
  try {
    const reply = await api("/api/benchmark","POST",{cancel:performanceRun});
    if (!reply.cancelled) $("cancelBenchmark").disabled = false;
  } catch (error) {
    showMessage("perfError",error.message);
    $("cancelBenchmark").disabled = false;
  }
};
$("runBenchmark").onclick = async () => {
  if (performanceRun || generating || state.busy || previewOnly) return;
  stopAudio();
  performanceResult = null;
  performanceRun = jobKey();
  showMessage("perfError");
  $("cancelBenchmark").disabled = false;
  $("perfTime").textContent = "0:00";
  displayPerformance();
  const start = Date.now();
  const timer = setInterval(()=>{ $("perfTime").textContent = duration((Date.now()-start)/1000); },500);
  try {
    performanceResult = await api("/api/benchmark","POST",{id:performanceRun,model:chosenModel});
  } catch (error) {
    showMessage("perfError",error.message);
  } finally {
    clearInterval(timer);
    performanceRun = null;
    displayPerformance();
    await refresh();
  }
};
$("applyBenchmark").onclick = () => {
  const result = performanceResult;
  if (!result || result.model !== chosenModel) return;
  remember("liveBuffer."+result.model,String(result.buffer_seconds));
  mode.value = "auto";
  saveSettings();
  choosePlayback(result.playback);
  deviceInfo();
  $("performanceDialog").close();
};
