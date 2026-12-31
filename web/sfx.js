"use strict";

const sfxUI=(()=>{
  const panel=$("sfx"), catalog=$("sfxCatalog"), make=$("makeSfx"), prompt=$("sfxPrompt");
  const name=$("sfxName"), length=$("sfxLength"), seed=$("sfxSeed"), loop=$("sfxLoop"), device=$("sfxDevice");
  const presets={
    rain:[10,true,"Steady gentle rainfall on broad leaves in a quiet garden, soft close droplets against a distant wash of rain, continuous natural stereo ambience."],
    thunder:[7,false,"A single sharp thunderclap in a mountain valley, followed by a deep rolling rumble that slowly fades into the distance."],
    fire:[12,true,"Close field recording of a small campfire, continuous warm crackle of dry branches and occasional tiny sparks, quiet forest at night."],
    steps:[5,false,"Slow even footsteps of one person in heavy boots walking across loose gravel, detailed crunch with every step, close dry recording."],
    door:[4,false,"An old wooden door swings open slowly, a long rising squeak from rusty hinges, then a soft knock against the wall, quiet interior."],
    whoosh:[2,false,"One fast airy cinematic whoosh sweeping from left to right, rising rush of air, crisp attack and a short clean tail."]
  };
  let model="", steps=8, timer, changing=false, signature, request=0;
  const profiles=()=>state.sfx?.profiles||[];
  const gib=new Intl.NumberFormat(locale,{maximumFractionDigits:2});
  const fits=p=>p.id==="small-q8" || (state.sfx.gpu?.total_mb??state.total_mb)>=p.target_gib*1024-256;
  const profile=()=>profiles().find(p=>p.id===model);
  const size=p=>decimal(p.size/1e9,2)+" GB";
  const modelName=id=>profiles().find(p=>p.id===id)?.name||id;
  const title=item=>item.name||t("Sound effect");
  const info=item=>item.model==="layers"?[t("Layer mix"),t("44.1 kHz · 16-bit · Stereo")]:
    [modelName(item.model),item.device==="vulkan"?"Vulkan":"CPU",
    item.settings.loop?t("Loop"):"",t("Seed")+" "+item.settings.seed];
  function stage(item) {
    return t(({loading:"Loading effect model …",cpu:"Generating effect · CPU …",
      vulkan:"Generating effect · Vulkan …",export:"Exporting WAV …"})[item.stage]||"Processing");
  }
  function settings() {
    const fields={name:name.value,duration:length.valueAsNumber,steps,device:device.value,loop:loop.checked};
    if(seed.value) fields.seed=seed.valueAsNumber;
    return fields;
  }
  function fill(draft) {
    model=draft.model||"";
    steps=[4,8,16].includes(draft.steps)?draft.steps:8;
    name.value=draft.name||"";
    prompt.value=draft.text||"";
    length.value=draft.duration??5;
    seed.value=draft.seed??"";
    device.value=["vulkan","cpu"].includes(draft.device)?draft.device:"auto";
    loop.checked=!!draft.loop;
  }
  function restore(item) {
    if(item.model==="layers") return sfxLayers.restore(item);
    if(sfxLayers.busy) return;
    if(prompt.value.trim() && prompt.value!==item.text && !confirm(t("Replace the current effect draft?"))) return;
    sfxLayers.close();
    fill({...item.settings,text:item.text,model:item.model});
    openWorkspace("sfx");
    changed();
    prompt.focus();
  }
  function changed() {
    showMessage("sfxError");
    update();
    try {
      localStorage.setItem(rememberedKey("sfx"),JSON.stringify({...settings(),model,text:prompt.value}));
      $("sfxSaved").textContent=t("Draft saved in this browser");
    } catch { $("sfxSaved").textContent=t("This browser cannot save the draft."); }
  }
  function update() {
    const data=state.sfx;
    if(!data) return;
    const suitable=profiles().filter(fits), recommended=suitable.at(-1);
    if(!profile()) model=(suitable.filter(p=>p.installed).at(-1)||recommended).id;
    const active=profile(), setup=data.setup, running=setup?.status==="installing";
    const busy=generating || state.busy, needsSetup=!active.installed;
    const stages={runtime:"Downloading audio.cpp …",model:"Downloading model …",verify:"Verifying files …"};
    const pct=setup?.total?Math.floor(setup.bytes*100/setup.total):0;
    const progress=running?[modelName(setup.id),t(stages[setup.stage]),pct+"%"].join(" · "):
      setup?.status==="paused"?t("Paused. You can resume the download."):"";
    const error=data.supported?t(setup?.error||""):t("Sound effects require Windows x64 or Linux x86-64.");
    $("sfxModel").querySelector("strong").textContent=active.name;
    const details=[t(needsSetup?"Not installed":"Installed"), size(active),
      state.free_mb==null || state.sfx.gpu && !state.sfx.gpu.name.includes(state.device)?"":
        memory.format(state.free_mb/1024)+t(" GiB VRAM free")].filter(Boolean).join(" · ");
    $("sfxHint").textContent=progress || (needsSetup && error) || details;
    $("sfxDeviceHint").textContent=device.value==="auto"
      ? t("Automatic uses a dedicated Vulkan GPU with at least {n} GiB free at job start. Otherwise it uses the CPU.")
        .replace("{n}",gib.format(active.min_free_mib/1024))
      : t(device.value==="cpu"?"Processing on the CPU.":"Vulkan is required. CPU fallback is disabled.");
    make.disabled=previewOnly || !!submitting || !data.supported || (changing && needsSetup) || $("sfxSingle").hidden;
    make.formNoValidate=needsSetup;
    make.querySelector("span").textContent=t(needsSetup?(running?"Models":"Install effect model"):
      busy?"Add to queue":"Generate effect");
    if(!panel.hidden && !previewOnly) {
      $("status").dataset.state=busy||running?"working":needsSetup?"preview":"ok";
      $("status").textContent=t(busy?"Working":running?"Installing …":needsSetup?"Setup needed":"Ready locally");
    }
    $("sfxCount").textContent=prompt.value.length+" / 600";
    prompt.setCustomValidity(!prompt.value.trim()?t("Please enter some text."):
      prompt.value.includes("|")?t("Remove the | character from the description."):"");
    for(const button of panel.querySelectorAll("[data-steps]"))
      button.setAttribute("aria-pressed",String(+button.dataset.steps===steps));
    $("sfxStepsHint").textContent=t("{n} steps · More steps take longer.").replace("{n}",steps);
    for(const button of $("sfxPresets").children)
      button.setAttribute("aria-pressed",String(prompt.value===presets[button.dataset.preset][2]));
    if(catalog.open) {
      const {name:card,total_mb}=data.gpu||{name:state.device,total_mb:state.total_mb};
      $("sfxVram").textContent=total_mb?card+" · "+memory.format(total_mb/1024)+" GiB VRAM":"";
      $("sfxProgress").textContent=progress;
      $("sfxProgressBar").hidden=!running;
      $("sfxProgressBar").value=pct;
      showMessage("sfxSetupError",error);
      drawCatalog(recommended.id);
    }
    if(running && !timer) timer=setTimeout(()=>fetchSetup(),1200);
    sfxLayers.update();
  }
  function drawCatalog(recommended) {
    const {setup,supported}=state.sfx, running=setup?.status==="installing";
    const key=JSON.stringify([profiles(),recommended,model,setup?.id,setup?.status,supported,previewOnly,changing]);
    if(key===signature) return;
    signature=key;
    $("sfxVariants").replaceChildren(...profiles().map(p=>{
      const row=document.createElement("div"), box=document.createElement("div"), label=document.createElement("strong");
      const detail=document.createElement("p"), button=document.createElement("button");
      const selected=p.id===model && p.installed, pending=setup?.id===p.id;
      row.className="variant"+(selected?" selected":"");
      label.textContent=p.name;
      detail.className="meta";
      detail.textContent=[size(p),"≈ "+p.target_gib+" GiB VRAM",p.id===recommended?t("Recommended"):""].filter(Boolean).join(" · ");
      box.append(label,detail);
      button.type="button";
      button.className=p.installed && !selected?"primary":"outline";
      button.disabled=selected || changing || (!p.installed && (!supported || previewOnly || (running && !pending)));
      button.textContent=t(selected?"Selected":p.installed?"Select":pending && running?"Pause download":pending?"Resume":"Install");
      button.onclick=()=>{
        if(running && pending) return fetchSetup({action:"pause"});
        if(!p.installed && !pending && !confirm(t("Install {name} ({size})? The first setup also downloads the required runtime.")
          .replace("{name}",p.name).replace("{size}",size(p)))) return;
        model=p.id;
        changed();
        if(p.installed) catalog.close();
        else fetchSetup({action:"install",id:model});
      };
      row.append(box,button);
      if(p.installed) addModelDelete(row,p.name,()=>fetchSetup({action:"delete",id:p.id}),running || changing);
      return row;
    }));
  }
  async function fetchSetup(payload) {
    clearTimeout(timer);
    timer=null;
    if(changing) return;
    const id=++request;
    changing=!!payload;
    if(payload) update();
    try {
      const result=await api("/api/sfx",payload?"POST":"GET",payload);
      if(id!==request) return;
      state.sfx=result;
      changing=false;
      if(payload?.action==="delete" && model===payload.id) {
        model=profiles().find(p=>p.installed)?.id || model;
        changed();
      } else {
        update();
      }
    } catch(error) {
      if(id!==request) return;
      changing=false;
      update();
      showMessage(catalog.open?"sfxSetupError":"sfxError",error.message);
    }
  }
  function showModels() {
    catalog.showModal();
    update();
    fetchSetup();
  }
  $("sfxModels").onclick=$("sfxModel").onclick=showModels;
  panel.oninput=event=>{
    if(event.target.closest(".composer,.controls")) {
      if(event.target===device) deviceInfo();
      changed();
    }
  };
  for(const button of panel.querySelectorAll("[data-steps]"))
    button.onclick=()=>{steps=+button.dataset.steps;changed()};
  for(const button of $("sfxPresets").children) button.onclick=()=>{
    if(prompt.value.trim() && !Object.values(presets).some(p=>p[2]===prompt.value) &&
        !confirm(t("Replace the description, length and loop setting?"))) return;
    [length.value,loop.checked,prompt.value]=presets[button.dataset.preset];
    if(!name.value || [...$("sfxPresets").children].some(b=>b.textContent===name.value))
      name.value=button.textContent;
    changed();
  };
  panel.onsubmit=async event=>{
    event.preventDefault();
    if(make.disabled) return;
    if(make.formNoValidate) return showModels();
    showMessage("sfxError");
    try {
      const item=await enqueueJob({kind:"sfx",model,text:prompt.value.trim(),settings:settings()});
      if(!panel.hidden && track.paused) {
        selectTrack(item);
        if(document.activeElement===make || !panel.contains(document.activeElement))
          $("player").scrollIntoView({block:"nearest"});
      }
    } catch(error) {showMessage("sfxError",error.message)}
  };
  try {fill(JSON.parse(recalled("sfx")||"{}"))} catch {}
  const generator=()=>({model,steps,device:device.value,installed:profile()?.installed});
  return {title,info,restore,stage,modelName,update,presets,generator,showModels};
})();
