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

if (typeof module!=="undefined") module.exports = {voiceShares};
else (()=>{
  const dialog = $("designer"), player = $("designPlayer"), name = $("designName");
  const controls = $("designControls"), count = $("designCount"), strength = $("designStrength");
  const choices = $("designChoices"), submit = $("designSubmit");
  const listen = new Audio();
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
    button.onclick = async ()=>{
      if (!listen.paused && listen.dataset.index===String(i)) return listen.pause();
      stopAudio();
      listen.pause();
      listen.src = source(i).url;
      listen.dataset.index = i;
      try { await listen.play(); }
      catch (error) { if (error.name!=="AbortError") showMessage("designError",t("Cannot play the preview.")); }
    };
    $("designSources").append(row);
    return {select,range,button};
  });
  function listening() {
    sources.forEach(({button},i)=>symbol(button,!listen.paused && listen.dataset.index===String(i) ? "pause" : "play"));
  }
  listen.onplay = listening;
  listen.onpause = listening;
  player.onplay = ()=>listen.pause();

  const specs = {
    pitch:["Pitch",-6,6,.5,0,4], formant:["Formants",-20,20,1,0,14],
    brightness:["Brightness",-100,100,1,0,70], resonance:["Resonance",-100,100,1,0,65],
    roughness:["Roughness",0,100,1,0,50], tempo:["Speaking speed",80,120,1,100,15]
  };
  const sliders = {};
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
  function updateSources() {
    listen.pause();
    clearResults();
    lastSlider = null;
    const enabled = active();
    for (const {select,range,button} of sources) {
      for (const option of select.options)
        option.disabled = !!option.value && sources.some(s=>s.select!==select && s.select.value===option.value);
      range.disabled = !select.value || enabled.length===1;
      button.disabled = !select.value;
      select.disabled = !select.value && enabled.length===library.length;
    }
    assignShares(voiceShares([0,0,0],enabled,null));
    // Keep the entire transcript within the library's 1–60 second limits.
    const seconds = source(0).seconds;
    sliders.tempo.min = Math.max(80,Math.ceil(seconds*100/60));
    sliders.tempo.max = Math.min(120,Math.floor(seconds*100));
    showValue("tempo");
  }

  function batchControls() {
    const single = +count.value===1;
    strength.disabled = single;
    $("designStrengthBox").hidden = single;
    display(strength,strength.value+" %");
    $("designRender").querySelector("span").textContent = t(single?"Create preview":"Create variations");
  }
  strength.oninput = count.onchange = batchControls;
  function variations() {
    return Array.from({length:+count.value},(_,i)=>{
      const values = {};
      for (const [key,field] of Object.entries(sliders)) {
        const step = +field.step, scale = specs[key][5]*strength.value/100;
        // Stratify the pitch range so a batch spans clearly different takes.
        const delta = key==="pitch" ? 2*(i+.2+.6*Math.random())/count.value-1 : 2*Math.random()-1;
        const center = +field.value;
        const change = +count.value===1 ? 0 : delta*scale;
        values[key] = clamp(Math.round((center+change)/step)*step,+field.min,+field.max);
      }
      return values;
    });
  }

  function clearResults() {
    if (url) {
      player.pause();
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(url);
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
      player.src = url = URL.createObjectURL(result.clip);
      apply(result.settings);
      name.value = result.name;
      submit.disabled = name.disabled = !!result.saved;
      showMessage("designSaved",result.saved ? t("Saved") + " · " + result.name : "");
      showMessage("designError");
      [...choices.children].forEach((button,j)=>button.setAttribute("aria-pressed",String(i===j)));
    }
    if (play) player.play().catch(error=>{
      if (error.name!=="AbortError") showMessage("designError",t("Cannot play the preview."));
    });
  }
  name.oninput = ()=>{ selected.name = name.value; };
  function stopJob() {
    job?.controller.abort();
    job?.worker?.terminate();
    job = null;
    controls.disabled = saving;
    $("designWorking").hidden = true;
    $("designRender").hidden = false;
  }
  $("designCancel").onclick = ()=>{ stopJob(); clearResults(); };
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
    controls.disabled = true;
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
        $("designResults").hidden = false;
        $("designWarning").hidden = data.pitchMatched;
        if (results.length>1) results.forEach((_,index)=>{
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = index+1;
          button.setAttribute("aria-label",t("Variation")+" "+(index+1));
          button.onclick = ()=>chooseResult(index,true);
          choices.append(button);
        });
        chooseResult(0);
        $("designResults").scrollIntoView({block:"nearest"});
      };
      worker.postMessage({sources:samples,weights:weightsNow,settings},samples.filter(Boolean).map(s=>s.buffer));
    } catch { failed(); }
  };

  $("designSave").onsubmit = async event=>{
    event.preventDefault();
    if (!selected || selected.saved || saving || previewOnly) return;
    const body = new FormData();
    body.set("name",name.value.trim());
    body.set("transcript",selected.transcript);
    body.set("file",selected.clip,"reference.wav");
    showMessage("designError");
    saving = controls.disabled = submit.disabled = name.disabled = true;
    choices.inert = dialog.querySelector("[data-close]").disabled = true;
    try {
      const item = await api("/api/voices","POST",body);
      selected.saved = true;
      selected.name = name.value = item.name;
      state.voices = [item,...state.voices.filter(v=>v.id!==item.id)];
      renderVoices(item.id);
      showMessage("designSaved",t("Saved and selected")+" · "+item.name);
      $("designSaved").scrollIntoView({block:"nearest"});
      await refresh();
    } catch (error) {
      showMessage("designError",error.message);
      $("designError").scrollIntoView({block:"nearest"});
    } finally {
      saving = controls.disabled = choices.inert = dialog.querySelector("[data-close]").disabled = false;
      submit.disabled = name.disabled = !!selected.saved;
    }
  };
  dialog.oncancel = event=>{ if (saving) event.preventDefault(); };
  dialog.onclose = ()=>{
    listen.pause();
    listen.removeAttribute("src");
    listen.load();
    stopJob();
    clearResults();
    library = null;
  };
  $("designAdd").onclick = ()=>{ dialog.close(); openVoiceEditor(); };
  $("openDesigner").onclick = $("libraryDesigner").onclick = ()=>{
    if (saving || previewOnly) return;
    stopAudio();
    $("library").close();
    library = state.voices;
    $("designBody").hidden = !library.length;
    $("designEmpty").hidden = !!library.length;
    $("designHint").hidden = library.length!==1;
    if (library.length) {
      sources.forEach(({select},i)=>{
        select.replaceChildren(...library.map(v=>makeOption(v.id,v.name)));
        if (i) select.prepend(makeOption("",t("None")));
        select.value = i ? "" : (getVoice() || library[0]).id;
      });
      updateSources();
      apply({});
      count.value = "1";
      strength.value = 50;
      batchControls();
    }
    dialog.showModal();
    dialog.scrollTop = 0;
  };
})();
