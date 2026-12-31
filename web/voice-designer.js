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

// Sample each enabled control across its available range. Constrain the
// interval before sampling so edge settings (such as zero rasp) still vary.
function variationValues(center, min, max, step, spread, count) {
  if (count===1 || !spread) return Array(count).fill(center);
  const reach = Math.max(Math.round(spread/step),1);
  // Use at least one discrete step per take, including at a slider's end.
  const width = Math.min(max-min,(count-1)*step);
  const start = Math.min(max-width,Math.max(min,center-Math.floor((count-1)/2)*step));
  const low = Math.min(start,Math.max(min,center-step*reach));
  const high = Math.max(start+width,Math.min(max,center+step*reach));
  const steps = Math.round((high-low)/step);
  return Array.from({length:count},(_,i)=>{
    const first = Math.floor(i*(steps+1)/count);
    const end = Math.floor((i+1)*(steps+1)/count);
    return low+step*(first+Math.floor(Math.random()*(end-first)));
  });
}

let openVoiceStudio;
if (typeof module!=="undefined") module.exports = {voiceShares,variationValues};
else (()=>{
  const panel = $("designer"), player = $("designPlayer"), name = $("designName");
  const controls = $("designControls"), count = $("designCount"), strength = $("designStrength");
  const choices = $("designChoices"), submit = $("designSubmit");
  const prompt = $("designPrompt"), sample = $("designSample"), baseVoice = $("designBase");
  const promptTab = $("designPromptTab"), mixTab = $("designMixTab"), transcript = $("designTranscript");
  const listen = $("designListen");
  let draft, mixPreview;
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
    select.onchange = ()=>updateSources();
    range.oninput = ()=>{
      clearResults();
      // Reusing rounded values on every input event would slowly push the
      // smaller of the remaining shares to zero during a drag.
      if (lastSlider!==i) proportions = weights();
      lastSlider = i;
      assignShares(voiceShares(proportions,active(),i,+range.value));
    };
    button.onclick = ()=>playSource(source(i),button);
    $("designSources").append(row);
    return {select,range,button};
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

  const specs = {
    pitch:["Pitch",-6,6,.5,0,4], formant:["Formants",-20,20,1,0,14],
    brightness:["Brightness",-100,100,1,0,70], resonance:["Resonance",-100,100,1,0,65],
    roughness:["Roughness",0,100,1,0,50], tempo:["Speaking speed",80,120,1,100,15]
  };
  const sliders = {}, vary = {};
  for (const [key,[label,min,max,step,initial]] of Object.entries(specs)) {
    const row = $("designSlider").content.firstElementChild.cloneNode(true);
    const field = row.querySelector("input");
    Object.assign(field,{id:"design-"+key,min,max,step,value:initial});
    row.querySelector("label").htmlFor = field.id;
    row.querySelector("label").textContent = t(label);
    row.querySelector("output").htmlFor.add(field.id);
    field.oninput = ()=>{ clearResults(); showValue(key); };
    $("designSliders").append(row);
    sliders[key] = field;
    const toggle = document.createElement("label");
    const box = vary[key] = document.createElement("input");
    box.type = "checkbox";
    box.onchange = batchControls;
    toggle.append(box,t(label));
    $("designVary").querySelector("div").append(toggle);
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
  function preset(values) { clearResults(); apply(values); }
  $("designYoung").onclick = ()=>preset({pitch:2,formant:9,brightness:22,tempo:105});
  $("designMature").onclick = ()=>preset({pitch:-2,formant:-7,brightness:-16,roughness:18,tempo:95});
  $("designReset").onclick = ()=>preset({});

  const weights = ()=>sources.map(s=>+s.range.value);
  const active = ()=>sources.map((s,i)=>i).filter(i=>sources[i].select.value);
  function assignShares(values) {
    sources.forEach(({range},i)=>{
      range.value = values[i];
      display(range,values[i]+" %");
    });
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
    if (reset) assignShares(voiceShares([0,0,0],enabled,null));
    // Keep the entire transcript within the library's 1–60 second limits.
    const seconds = source(0).seconds;
    sliders.tempo.min = Math.max(80,Math.ceil(seconds*100/60));
    sliders.tempo.max = Math.min(120,Math.floor(seconds*100));
    showValue("tempo");
  }

  function batchControls() {
    const single = +count.value===1;
    $("designVary").hidden = single;
    $("designRender").disabled = !single && !Object.values(vary).some(box=>box.checked);
    strength.disabled = single;
    $("designStrengthBox").hidden = single;
    display(strength,strength.value+" %");
    $("designRender").querySelector("span").textContent = t(single?"Create preview":"Create variations");
  }
  strength.oninput = count.onchange = batchControls;
  function variations() {
    const batch = Array.from({length:+count.value},()=>({}));
    for (const [key,field] of Object.entries(sliders)) {
      const spread = vary[key].checked ? specs[key][5]*strength.value/100 : 0;
      const values = variationValues(+field.value,+field.min,+field.max,+field.step,spread,batch.length);
      // Shuffle subsequent controls independently of pitch.
      if (key!=="pitch") for (let i=values.length-1;i>0;i--) {
        const j = Math.floor(Math.random()*(i+1));
        [values[i],values[j]] = [values[j],values[i]];
      }
      batch.forEach((v,i)=>v[key]=values[i]);
    }
    return batch;
  }

  function clearResults() {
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
      $("designRefine").hidden = !result.url;
      if (result.settings) apply(result.settings);
      transcript.value = result.transcript;
      name.value = result.name;
      submit.disabled = name.disabled = transcript.disabled = !!result.saved;
      showMessage("designSaved",result.saved ? t("Saved") + " · " + result.name : "");
      showMessage("designError");
      [...choices.children].forEach((button,j)=>button.setAttribute("aria-pressed",String(i===j)));
    }
    if (play) player.play().catch(error=>{
      if (error.name!=="AbortError") showMessage("designError",t("Cannot play the preview."));
    });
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
    $("designRender").hidden = false;
  }
  function lockControls(busy) {
    controls.disabled = $("designPromptFields").disabled = promptTab.disabled = mixTab.disabled = busy;
    $("designRefine").disabled = busy;
    $("designLibraryList").inert = busy;
  }
  $("designCancel").onclick = async ()=>{
    const current = job;
    if (current?.id) {
      try { await api("/api/cancel","POST",{id:current.id}); }
      catch (error) {
        if (job===current) showMessage("designError",error.message);
        return;
      }
    }
    if (job===current) { stopJob(); clearResults(); }
  };
  async function decode(item, signal) {
    const response = await fetch(item.url,{cache:"no-store",signal});
    if (!response.ok) throw new Error();
    const context = new OfflineAudioContext(1,1,44100);
    const buffer = await context.decodeAudioData(await response.arrayBuffer());
    return buffer.getChannelData(0).slice();
  }

  function suggestName(base) {
    let number = results.length+1, candidate;
    do {
      const suffix = " · "+t("Variation")+" "+number++;
      candidate = base.slice(0,60-suffix.length).replace(/[\uD800-\uDBFF]$/,"")+suffix;
    } while ([...state.voices,...results].some(v=>v.name.toLowerCase()===candidate.toLowerCase()));
    return candidate;
  }

  $("designRender").onclick = async ()=>{
    if (job || saving) return;
    listen.pause();
    clearResults();
    const settings = variations(), weightsNow = weights(), base = source(0);
    const current = job = {controller:new AbortController()};
    lockControls(true);
    $("designRender").hidden = true;
    $("designWorking").hidden = false;
    const progress = ()=>$("designProgress").textContent = t("Preparing audio …")+" "+results.length+" / "+settings.length;
    progress();
    const failed = ()=>{
      if (job!==current) return;
      stopJob();
      clearResults();
      showMessage("designError",t("Could not process the voices. Check the recordings and try again."));
    };
    try {
      const samples = await Promise.all(sources.map((_,i)=>i===0 || weightsNow[i]
        ? decode(source(i),current.controller.signal) : null));
      if (job!==current) return;
      const worker = current.worker = new Worker("/voice-morph.js");
      worker.onerror = failed;
      worker.onmessage = ({data})=>{
        if (job!==current) return;
        const i = results.length;
        results.push({clip:voiceWav(data.samples),settings:settings[i],transcript:base.transcript,
          name:suggestName(base.name)});
        progress();
        if (results.length!==settings.length) return;
        stopJob();
        showMixResults(0,data.pitchMatched);
        $("designResults").scrollIntoView({block:"nearest"});
      };
      worker.postMessage({sources:samples,weights:weightsNow,settings},samples.filter(Boolean).map(s=>s.buffer));
    } catch { failed(); }
  };

  function showMixResults(index,pitchMatched) {
    $("designResults").hidden = false;
    $("designWarning").hidden = pitchMatched;
    if (results.length>1) results.forEach((_,i)=>{
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = i+1;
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
      selected.name = name.value = item.name;
      state.voices = [item,...state.voices.filter(v=>v.id!==item.id)];
      renderVoices(item.id);
      syncLibrary();
      baseVoice.value = item.id;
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
    $("designPromptLength").textContent = prompt.value.length+" / 160";
    $("designSampleLength").textContent = sample.value.length+" / 160";
    $("designGenerate").querySelector("span").textContent = t(baseVoice.value?"Create variation":"Generate voice");
  }
  prompt.oninput = sample.oninput = baseVoice.onchange = updatePrompt;
  for (const [id,description] of [
    ["designNarrator","A warm, low voice with a gentle rasp, speaking slowly and clearly."],
    ["designHost","Bright, energetic radio host with crisp diction and a friendly smile."],
    ["designWhisper","Soft, breathy whisper, close to the microphone, with a calm rhythm."]
  ]) {
    $(id).onclick = ()=>{
      prompt.value = t(description);
      updatePrompt();
      prompt.focus();
    };
  }

  function showPage(mix) {
    listen.pause();
    if (!mix && selected?.clip) {
      mixPreview = {results,index:results.indexOf(selected),pitchMatched:$("designWarning").hidden};
    }
    clearResults();
    promptTab.setAttribute("aria-pressed",String(!mix));
    mixTab.setAttribute("aria-pressed",String(mix));
    $("designBody").hidden = !mix || !library.length;
    $("designEmpty").hidden = !mix || !!library.length;
    $("designPromptForm").hidden = mix;
    if (mix && mixPreview) {
      results = mixPreview.results;
      showMixResults(mixPreview.index,mixPreview.pitchMatched);
      mixPreview = null;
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
    mixPreview = null;
    $("designHint").hidden = library.length!==1;
    if (!library.length) return;
    fillSources([id]);
    updateSources();
    apply({});
    count.value = "1";
    strength.value = 50;
    for (const box of Object.values(vary)) box.checked = true;
    batchControls();
  }

  function asSource(take) {
    return {id:take.id,url:take.url,seconds:take.seconds,transcript:take.text,
      name:take.voice_prompt+" · "+t("Draft")+" "+dates.format(new Date(take.created))};
  }
  function loadDraft(take) {
    prompt.value = take.voice_prompt;
    sample.value = take.text;
    baseVoice.value = state.voices.some(v=>v.id===take.voice_id) ? take.voice_id : "";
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
        model:chosenModel,mode:mode.value,voice:baseVoice.value,playback:playback==="live"?"turbo":playback},current.id);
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
      if (i) select.prepend(makeOption("",t("None")));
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
    baseVoice.replaceChildren(makeOption("",t("New voice")),...state.voices.map(v=>makeOption(v.id,v.name)));
    baseVoice.value = state.voices.some(v=>v.id===base) ? base : "";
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
        showPage(true);
      } else {
        showPage(false);
        loadDraft(take);
      }
    }
    if (!take) window.scrollTo(0,0);
  };
})();
