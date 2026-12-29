"use strict";

// One lightweight status request per tab, even for a long queue. Only the
// server owns the pending scripts. Reloading a tab never resubmits them.
const watching = new Map();
let queueTimer, queueReading = false, queueErrors = 0, submitting = 0;
let queueRows = [];

function drawQueue() {
  const box = $("queueList");
  $("queuePanel").hidden = !queueRows.length;
  $("queueCount").textContent = queueRows.length;
  const visible = new Set(queueRows.map(row=>row.id));
  for (const el of [...box.children]) if (!visible.has(el.dataset.id)) el.remove();
  for (const item of queueRows) {
    let row = box.querySelector('[data-id="'+item.id+'"]');
    if (!row) {
      row = $("queueRow").content.firstElementChild.cloneNode(true);
      row.dataset.id = item.id;
      row.querySelector("button").onclick = async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api("/api/cancel","POST",{id:item.id});
          if (livePreview?.id===item.id) stopLive();
          pollQueue();
        } catch(e) {
          showMessage("err",e.message);
          button.disabled = false;
        }
      };
      box.append(row);
    }
    const running = item.status==="running";
    const song = item.playback==="music", effect = item.playback==="sfx";
    const voiceTitle = effect ? item.name || t("Sound effects") : song ? item.name || t("Music") :
      state.voices.find(v=>v.id===item.voice_id)?.name || t("Random voice");
    row.classList.toggle("running",running);
    row.querySelector("strong").textContent = voiceTitle;
    row.querySelector(".excerpt").textContent = item.text;
    row.querySelector("button").hidden = previewOnly;
    const part = running && item.total>1 ? t("Part ")+item.part+"/"+item.total : "";
    const elapsed = running && duration(Math.max(0,(Date.now()-item.started*1000)/1000));
    row.querySelector(".meta").textContent = [
      effect ? sfxUI.modelName(item.model) : song ? musicUI.modelName(item.model) : playbackNames[item.playback],
      running ? (effect ? sfxUI.stage(item) : song ? musicUI.stage(item) : modeNames[item.mode] || t("Processing")) : t("Queued"),
      part, elapsed
    ].filter(Boolean).join(" · ");
  }
}

function updateQueue(snapshot) {
  queueRows = snapshot.items;
  state.busy = snapshot.busy;
  generating = !!(queueRows.length || watching.size || submitting);
  drawQueue();
  if (generating && !queueReading && !queueTimer) queueTimer = setTimeout(pollQueue,750);
}

async function settleJob(id) {
  const pending = watching.get(id);
  if (!pending) return;
  try {
    const reply = await jobRequest(id);
    if (reply.status!=="done") return;
    watching.delete(id);
    state.clips = [reply.result,...state.clips.filter(c=>c.id!==reply.result.id)];
    renderHistory();
    pending.resolve(reply.result);
  } catch(e) {
    if (e.transport) throw e;
    watching.delete(id);
    if (livePreview?.id===id) stopLive();
    pending.reject(e);
  }
}

async function pollQueue() {
  clearTimeout(queueTimer);
  queueTimer = null;
  if (queueReading) return;
  queueReading = true;
  try {
    const before = queueRows;
    const ids = [...watching.keys()];
    const snapshot = await api("/api/queue");
    const present = new Set(snapshot.items.map(row=>row.id));
    for (const id of ids) if (!present.has(id)) await settleJob(id);
    updateQueue(snapshot);
    if (queueErrors) showMessage("offline");
    queueErrors = 0;
    showState();
    if (before.some(row=>!present.has(row.id)) || !generating) await refresh();
  } catch (e) {
    showMessage("offline",e.message);
    if (++queueErrors>=6) {
      for (const pending of watching.values()) pending.reject(e);
      watching.clear();
      stopLive();
      updateQueue({items:[],busy:false});
      state.ready = false;
      showState();
    }
  } finally {
    queueReading = false;
    if (generating) queueTimer = setTimeout(pollQueue,queueErrors?2000:750);
  }
}

async function enqueueJob(payload) {
  if (previewOnly || (!state.ready && !["music","sfx"].includes(payload.kind))) throw new Error(t("Not ready"));
  const id = jobKey();
  const previewNow = payload.playback==="live" && !generating && !state.busy;
  if (previewNow) {
    stopAudio();
    prepareLive(id);
  }
  submitting++;
  generating = true;
  showState();
  try {
    const reply = await submitJob(id,payload);
    if (reply.status==="done") {
      if (livePreview?.id===id) stopLive();
      return reply.result;
    }
    if (livePreview?.id===id) {
      if (reply.status==="running") listenLive(id);
      else stopLive();
    }
    const result = new Promise((resolve,reject)=>watching.set(id,{resolve,reject}));
    pollQueue();
    return result;
  } catch (error) {
    if (livePreview?.id===id) stopLive();
    throw error;
  } finally {
    submitting--;
    generating = !!(queueRows.length || watching.size || submitting);
    showState();
  }
}
