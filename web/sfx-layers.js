"use strict";

const sfxLayers=(()=>{
  const panel=$("sfxLayers"), editor=$("layerEditor"), rows=$("layerRows"), status=$("layerStatus");
  const name=$("layerName"), length=$("layerLength"), seed=$("layerSeed"), render=$("layerRender");
  const preview=$("layerPreview"), download=$("layerDownload"), save=$("layerSave");
  const sources={
    ...sfxUI.presets,
    wind:[12,true,"Long gusts of wind through tall trees, low soft rushing air and leaves rustling, continuous natural ambience."],
    crickets:[10,true,"A field of crickets chirping softly at night, distant insects, continuous quiet countryside ambience."],
    owl:[4,false,"A single owl hoots twice at night from a tall forest tree, a clear call with a natural fading echo."],
    waves:[12,true,"Soft ocean waves washing onto a sandy beach in a steady rhythm, gentle foamy surf, continuous field recording."],
    gulls:[4,false,"Two seagulls call to one another over a quiet beach, clear isolated cries trailing off into the distance."]
  };
  const labels={wind:t("Wind"),crickets:t("Crickets"),owl:t("Owl"),waves:t("Waves"),gulls:t("Seagulls")};
  for(const button of $("sfxPresets").children) labels[button.dataset.preset]=button.textContent;
  const scenes={
    storm:[["rain",75],["wind",45,"orbit"],["thunder",90,"right",2]],
    forest:[["fire",65],["crickets",40],["owl",70,"orbit",3]],
    shore:[["waves",85],["wind",35,"left"],["gulls",60,"right",1]]
  };
  const clips=()=>state.clips.filter(c=>c.mode==="sfx");
  const pending=id=>Object.hasOwn(sources,id);
  const title=()=>name.value.trim()||t("Layer mix");
  const filename=()=>title().replace(/[\\/:*?"<>|]/g,"_")+".wav";
  let busy=false, dirty=false, signature, blob, saved;
  const fields=row=>({
    source:row.querySelector(".layerSource"),start:row.querySelector(".layerStart"),
    play:row.querySelector(".layerPlay"),motion:row.querySelector(".layerMotion"),
    volume:row.querySelector(".layerVolume")
  });

  function recipe() {
    const layers=[...rows.children].map(row=>{
      const {source,start,play,motion,volume}=fields(row);
      return {source:source.value,start:start.valueAsNumber,play:play.value,motion:motion.value,volume:+volume.value};
    });
    return {name:name.value,seconds:length.valueAsNumber,seed:seed.value?seed.valueAsNumber:null,layers};
  }
  function stored(key) {
    try {
      const scene=JSON.parse(recalled(key));
      if(Array.isArray(scene.layers) && scene.layers.length && scene.layers.length<=6 &&
        scene.layers.every(l=>typeof l?.source==="string")) return scene;
    } catch {}
  }
  function options(select,id) {
    const group=document.createElement("optgroup");
    group.label=t("History");
    for(const clip of clips()) {
      const stamp=new Date(clip.created);
      const label=clip.name||clip.text?.slice(0,50)||sfxUI.title(clip);
      const text=[label,duration(clip.seconds),Number.isNaN(stamp.getTime())?"":dates.format(stamp)].join(" · ");
      group.append(makeOption(clip.id,text));
    }
    const add=document.createElement("optgroup");
    add.label=t("Generate effect");
    for(const [key,label] of Object.entries(labels))
      add.append(makeOption(key,t("New")+" · "+label));
    select.replaceChildren(group,add);
    select.value=id;
    select.setCustomValidity(select.value?"":t("Recording missing"));
    if(!select.value) {
      select.add(makeOption(id,t("Recording missing")));
      select.value=id;
    }
  }
  function addLayer(item={}) {
    const row=$("layerRow").content.firstElementChild.cloneNode(true);
    const {source,start,play,motion,volume}=fields(row);
    options(source,item.source);
    source.oninput=()=>{
      const available=pending(source.value)||clips().some(c=>c.id===source.value);
      source.setCustomValidity(available?"":t("Recording missing"));
    };
    start.value=item.start??0;
    play.value=item.play||"once";
    motion.value=item.motion||"stereo";
    const level=()=>{
      row.querySelector(".layerLevel").textContent=volume.value+"%";
      volume.setAttribute("aria-valuetext",volume.value+"%");
    };
    volume.value=item.volume??100;
    volume.oninput=level;
    level();
    row.querySelector("button").onclick=()=>{row.remove();changed()};
    rows.append(row);
  }
  function nextLayer() {
    const used=recipe().layers.map(l=>l.source);
    const clip=clips().find(c=>!used.includes(c.id));
    if(clip) return {source:clip.id,play:clip.settings.loop?"loop":"once"};
    const key=Object.keys(sources).find(k=>!used.includes(k));
    return {source:key,play:sources[key][1]?"loop":"once"};
  }
  function resetResult() {
    if(!blob) return;
    preview.pause();
    preview.removeAttribute("src");
    preview.load();
    URL.revokeObjectURL(download.href);
    download.removeAttribute("href");
    $("layerResult").hidden=true;
    blob=saved=null;
  }
  function changed(event) {
    dirty=true;
    if(blob && event?.target===name) {
      download.download=filename();
      saved=null;
    } else resetResult();
    showMessage("layerError");
    remember("layers",JSON.stringify(recipe()));
    update();
  }
  function load(scene) {
    rows.replaceChildren();
    name.value=scene.name||"";
    length.value=scene.seconds??30;
    seed.value=scene.seed??"";
    for(const layer of scene.layers) addLayer(layer);
    changed();
    dirty=false;
  }
  function update() {
    if(panel.hidden) return;
    const ids=clips().map(c=>c.id).join(",");
    if(!busy && signature!==ids) {
      signature=ids;
      for(const select of rows.querySelectorAll(".layerSource")) options(select,select.value);
      if(saved && !clips().some(c=>c.id===saved.id)) saved=null;
    }
    editor.disabled=$("sfxLayersClose").disabled=busy;
    $("sfx").querySelector(".controls").inert=busy;
    $("layerAdd").disabled=rows.childElementCount>=6;
    for(const [i,row] of [...rows.children].entries()) {
      row.querySelector("b").textContent=String(i+1).padStart(2,"0");
      row.querySelector("button").disabled=rows.childElementCount===1;
      const start=row.querySelector(".layerStart");
      start.max=Math.max(0,length.valueAsNumber-.1).toFixed(1);
    }
    const active=recipe().layers.filter(l=>l.volume>0);
    const count=active.filter(l=>pending(l.source)).length;
    const setup=count && !sfxUI.generator().installed;
    if(!busy) status.textContent=count?t("New effects to generate · {n}").replace("{n}",count):
      !active.length?t("Turn up at least one layer."):t("44.1 kHz · 16-bit · Stereo");
    render.textContent=t(setup?"Install effect model":count?"Generate & mix":"Render mix");
    render.disabled=busy || !active.length || (count>0 && (previewOnly || !state.sfx?.supported));
    save.disabled=busy || previewOnly || !!saved;
    save.textContent=t(saved?"Saved locally":"Save to history");
    $("layerToStudio").disabled=busy || previewOnly;
  }
  function visible(on) {
    if(busy) return;
    panel.hidden=$("layerModelHint").hidden=editor.disabled=!on;
    for(const id of ["sfxSingle","sfxTiming","sfxLoopSettings"]) $(id).hidden=on;
    for(const id of ["sfxPrompt","sfxLength","sfxSeed"]) $(id).disabled=on;
    if(!on) preview.pause();
    if(on && !rows.childElementCount) {
      const draft=stored("layers"), clip=current?.mode==="sfx"?current:clips()[0];
      load(draft || {seconds:clip?.seconds||30,layers:[clip?{source:clip.id,play:clip.settings.loop?"loop":"once"}:nextLayer()]});
      dirty=!!draft;
    }
    sfxUI.update();
  }
  function restore(item) {
    if(busy || (dirty && !confirm(t("Replace the current layer mix?")))) return;
    openWorkspace("sfx");
    visible(true);
    const data=stored("layers."+item.id);
    if(data?.layers.every(l=>pending(l.source)||clips().some(c=>c.id===l.source))) load(data);
    else load({name:sfxUI.title(item),seconds:item.seconds,layers:[{source:item.id}]});
    name.focus();
  }
  $("sfxLayersOpen").onclick=()=>visible(true);
  $("sfxLayersClose").onclick=()=>visible(false);
  $("layerAdd").onclick=()=>{
    addLayer(nextLayer());
    changed();
    rows.lastElementChild.querySelector("select").focus();
  };
  editor.oninput=changed;
  for(const button of panel.querySelectorAll("[data-scene]")) button.onclick=()=>{
    if(dirty && !confirm(t("Replace the current layer mix?"))) return;
    const layers=scenes[button.dataset.scene].map(([key,volume,motion,start])=>{
      const [duration,loop,text]=sources[key];
      const clip=clips().find(c=>c.text===text && c.seconds===duration && c.settings.loop===loop);
      return {source:clip?.id||key,volume,motion,start,play:loop?"loop":"scatter"};
    });
    load({name:button.textContent,seconds:30,seed:seed.value,layers});
  };

  render.onclick=async()=>{
    if(busy || ![...editor.elements].every(el=>el.reportValidity())) return;
    const scene=recipe(), available=clips(), {model,steps,device,installed}=sfxUI.generator();
    const generate=scene.layers.filter(l=>l.volume && pending(l.source));
    if(generate.length && !installed) return sfxUI.showModels();
    if(scene.seed===null) seed.value=scene.seed=Math.floor(Math.random()*2147483648);
    busy=true;
    changed();
    try {
      // Keep finished sources if a later job is cancelled or fails.
      for(const [index,l] of scene.layers.entries()) {
        if(!l.volume || !pending(l.source)) continue;
        const [duration,loop,text]=sources[l.source];
        const settings={duration,loop,name:labels[l.source],steps,device,seed:(scene.seed+index)&2147483647};
        status.textContent=t("Generating effect")+" · "+settings.name;
        const clip=await enqueueJob({kind:"sfx",model,text,settings});
        available.push(clip);
        l.source=clip.id;
        const select=fields(rows.children[index]).source;
        select.add(makeOption(clip.id,sfxUI.title(clip)));
        select.value=clip.id;
        remember("layers",JSON.stringify(scene));
      }
      status.textContent=t("Mixing …");
      blob=await sfxRender.render(scene,available);
      download.download=filename();
      preview.volume=track.volume;
      preview.src=download.href=URL.createObjectURL(blob);
      $("layerResult").hidden=false;
      if(!$("sfx").hidden) $("layerResult").scrollIntoView({block:"nearest"});
    } catch(error) {
      showMessage("layerError",error.message||t("Cannot export the mix. Check the recordings."));
    } finally {
      if(generate.length) await refresh();
      busy=false;
      update();
    }
  };
  async function storeMix(toStudio) {
    if(busy || !blob || previewOnly) return;
    busy=true;
    update();
    showMessage("layerError");
    try {
      if(!saved) {
        const response=await fetch("/api/layers",{
          method:"POST",body:blob,headers:{"X-Neustimme":"1","Content-Type":"audio/wav",
            "X-Neustimme-Name":encodeURIComponent(title())}
        });
        if(response.status===403) throw restrictPreview();
        const item=await response.json();
        if(!response.ok) throw new Error(t(item.error));
        saved=item;
        dirty=false;
        remember("layers."+saved.id,JSON.stringify(recipe()));
        await refresh();
      }
      if(toStudio) {
        openWorkspace("mix");
        mixUI.append(saved.id);
        window.scrollTo(0,0);
      } else if(!$("sfx").hidden) selectTrack(saved);
    } catch(error) { showMessage("layerError",error.message); }
    finally {busy=false;update()}
  }
  save.onclick=()=>storeMix(false);
  $("layerToStudio").onclick=()=>storeMix(true);
  document.addEventListener("workspace",()=>{if($("sfx").hidden) preview.pause()});
  return {update,restore,close:()=>visible(false),get busy(){return busy}};
})();
