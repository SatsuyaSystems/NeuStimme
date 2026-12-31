"use strict";

const musicUI = (() => {
  const panel=$("music"), catalog=$("musicCatalog"), make=$("makeSong");
  const prompt=$("songPrompt"), words=$("songWords"), singer=$("singer"), stems=$("songStems");
  const length=$("songLength"), bpm=$("songTempo"), seed=$("songSeed"), staged=$("songStaged");
  const names={vocals:"Vocals", drums:"Drums", bass:"Bass", other:"Other instruments",
    converted:"Converted vocals", original:"Original mix"};
  const extras=[
    {id:"stems",name:"HTDemucs",size:"95 MB",hint:"Separate tracks"},
    {id:"singing",name:"HTDemucs + SoulX-Singer SVC",size:"1.69 GB",hint:"Separate tracks and convert vocals"}
  ];
  const modes={
    eco:{label:"Eco", depth:2, minutes:0},
    standard:{label:"Standard", depth:2, minutes:2},
    turbo:{label:"Turbo", depth:1, minutes:10}
  };
  const modeLabel=id=>Object.hasOwn(modes,id)?modes[id].label:"";
  const modeButtons=panel.querySelectorAll("[data-performance]");
  let songMode="standard", stagedPreference=true, residentTimer;
  let model="flash", vocals=true, automatic=false, voiceId="", lastVoices, lastCatalog, timer, changing=false;
  const profiles=()=>state.music?.profiles||[];
  const profile=()=>profiles().find(p=>p.id===model);
  const needsWriter=()=>automatic && !profiles().find(p=>p.id==="step-turbo")?.installed;
  const modelName=id=>id==="recording"?t("Imported audio"):id==="master"?t("Mastered audio"):profiles().find(p=>p.id===id)?.name||id;
  const title=item=>item.name||t(item.settings.lyrics?"Song":"Instrumental");
  const info=item=>[modelName(item.model),t(tasks[item.settings.task]),modeLabel(item.settings.performance),item.tracks?.includes("converted")?item.voice:"",
    item.settings.bpm?item.settings.bpm+" BPM":"", "48 kHz"];
  const source=$("songSource"), preview=$("songPreview");
  const tasks={generate:"New song",extend:"Extend",remix:"Remix",hum:"Hum a melody"};
  let task="generate", sourceId="", originalModel="flash", importing=false, lastSources;
  let newDuration="60", extraDuration="30";
  let compare=[], batch, lastCompare;
  const capture=songAudio.inputs(item=>{
    sourceId=item.id;
    changed();
  },busy=>{
    if(importing!==busy) {importing=busy;update()}
  });
  try {
    const ids=JSON.parse(recalled("songCompare")||"[]");
    if(Array.isArray(ids)) compare=ids.filter(id=>typeof id==="string").slice(0,4);
  } catch {}
  function setTask(next) {
    if(task===next) return;
    if(task==="generate") {originalModel=model;newDuration=length.value}
    if(task==="extend") extraDuration=length.value;
    task=next;
    model=task==="generate"?originalModel:"step-turbo";
    if(task==="generate" || task==="extend") length.value=task==="extend"?extraDuration:newDuration;
    if(task==="generate") capture.cancel();
  }
  for(const button of $("songTasks").querySelectorAll("button")) {
    button.onclick=()=>{setTask(button.dataset.task);changed()};
  }
  function drawSource() {
    const enabled=task!=="generate", extending=task==="extend";
    for(const button of $("songTasks").querySelectorAll("button"))
      button.setAttribute("aria-pressed",String(task===button.dataset.task));
    $("songSourcePanel").hidden=source.disabled=!enabled;
    $("songTrackOptions").hidden=extending;
    const songs=state.clips.filter(item=>item.mode==="music");
    const current=songs.find(item=>item.id===sourceId);
    const signature=JSON.stringify(songs.map(item=>item.id));
    if(lastSources!==signature) {
      source.replaceChildren(makeOption("",t("Choose a song or recording …")),...songs.map(item=>
        makeOption(item.id,title(item)+" · "+duration(Math.round(item.seconds))+" · "+new Date(item.created).toLocaleString(locale))));
      lastSources=signature;
    }
    source.value=current?sourceId:"";
    const url=enabled && current?.url;
    preview.hidden=!url;
    if((preview.getAttribute("src")||"")!==(url||"")) {
      preview.pause();
      if(url) preview.src=url;
      else {preview.removeAttribute("src");preview.load()}
    }
    const seconds=Math.ceil(current?.seconds||0);
    const hint=extending?"Describe the next section. ACE-Step continues the ending with a short crossfade. Track tools are off.":
      task==="hum"?"Hum a clear motif and describe the arrangement. ACE-Step uses it as a guide. Short motifs repeat to fill 10 seconds.":
      "Describe a new genre. ACE-Step uses the original as an audio guide. The melody and vocals may change.";
    $("songSourceHint").textContent=t(hint);
    $("songLengthLabel").textContent=t(extending?"Add (s)":"Length (s)");
    length.disabled=enabled && !extending;
    if(length.disabled) length.value=current?Math.max(10,seconds):"";
    length.min=model==="step-turbo"?10:1;
    length.max=extending?Math.max(10,600-seconds):profile()?.max_duration || 600;
    source.setCustomValidity(extending && seconds>590?t("The complete song cannot exceed 600 seconds."):"");
    if(enabled) capture.update();
  }

  function action(label,fn) {
    const button=document.createElement("button");
    button.type="button";
    button.className="link";
    button.textContent=t(label);
    button.onclick=()=>fn(button);
    return button;
  }
  function useReference(item) {
    if(task==="generate") setTask("remix");
    sourceId=item.id;
    openWorkspace("music");
    changed();
    source.focus();
  }
  function drawCompare() {
    const items=compare.map(id=>state.clips.find(c=>c.id===id && c.mode==="music")).filter(Boolean);
    $("songCompare").hidden=!items.length;
    const signature=JSON.stringify(items.map(item=>item.id));
    if(signature===lastCompare) return;
    lastCompare=signature;
    $("songVersions").replaceChildren(...items.map((item,i)=>{
      const row=document.createElement("div");
      const button=action(String.fromCharCode(65+i)+" · "+title(item),()=>{
        if(current?.id!==item.id && items.some(v=>v.id===current?.id)) {
          const position=track.currentTime;
          selectTrack(item);
          if(position<item.seconds) track.currentTime=position;
        }
        playItem(item);
      });
      button.title=item.settings.seed==null?title(item):"Seed "+item.settings.seed;
      button.dataset.id=item.id;
      row.append(button,action("Use as reference",()=>useReference(item)));
      return row;
    }));
    syncComparison();
  }
  function syncComparison() {
    for(const button of $("songVersions").querySelectorAll("[data-id]"))
      button.setAttribute("aria-pressed",String(current?.id===button.dataset.id && !track.paused));
  }
  track.addEventListener("play",syncComparison);
  track.addEventListener("pause",syncComparison);
  function setCompare(ids) {
    compare=ids.filter(Boolean).slice(-4);
    remember("songCompare",JSON.stringify(compare));
    drawCompare();
  }
  $("clearCompare").onclick=()=>{batch=null;setCompare([])};
  async function manualMaster(item,button) {
    if(button.disabled || previewOnly) return;
    button.disabled=true;
    button.textContent=t("Mastering …");
    showMessage("err");
    try {
      const result=await songAudio.master(item,title(item));
      batch=null;
      setCompare([item.id,result.id]);
      openWorkspace("music");
      selectTrack(result);
      $("songCompare").scrollIntoView({block:"nearest"});
    } catch(e) {showMessage("err",t(e.message))}
    finally {button.disabled=false;button.textContent=t("Master copy")}
  }
  function stage(item) {
    const labels={loading:"Loading music model …", lyrics:"Writing lyrics …", music:"Generating music …", audio:"Rendering audio …",
      separate:"Separating tracks …", convert:"Converting vocals …",export:"Exporting WAV …"};
    const label=t(labels[item.stage]||"Processing");
    return item.percent==null ? label : label+" "+item.percent+"%";
  }
  function tracks(node,item) {
    const text=node.querySelector(".clipText");
    if (item.warning) {
      const note=document.createElement("p");
      note.className="warning";
      note.textContent=t(item.warning);
      text.append(note);
    }

    const links=document.createElement("div");
    links.className="songTracks";
    links.append(action("Use as reference",()=>useReference(item)),action("Compare",()=>{
      batch=null;
      setCompare([...compare.filter(id=>id!==item.id),item.id]);
      openWorkspace("music");
      $("songCompare").scrollIntoView({block:"nearest"});
    }));
    if(item.model!=="master" && !previewOnly) links.append(action("Master copy",button=>manualMaster(item,button)));
    for (const name of item.tracks||[]) {
      if(!Object.hasOwn(names,name)) continue;
      const link=document.createElement("a");
      link.className="link";
      link.download="";
      link.href="/audio/clips/"+item.id+"."+name+".wav?download=1";
      link.title=t("Download WAV")+" · "+t(names[name]);
      link.textContent="↓ "+t(names[name]);
      links.append(link);
    }
    text.append(links);
  }

  function save() {
    const draft={model, task, originalModel, source:sourceId, versions:$("songVersionsCount").value, master:$("songMaster").checked,
      performance:songMode, depth:modes[songMode].depth,
      vocals, automatic, voiceId, name:$("songTitle").value, text:prompt.value,
      lyrics:words.value, duration:length.value, newDuration, extraDuration, bpm:bpm.value, seed:seed.value,
      staged:stagedPreference,stems:stems.checked};
    try {
      localStorage.setItem(rememberedKey("song"),JSON.stringify(draft));
      $("songSaved").textContent=t("Draft saved in this browser");
    } catch { $("songSaved").textContent=t("This browser cannot save the draft."); }
  }
  function fill(draft) {
    task=Object.hasOwn(tasks,draft.task)?draft.task:"generate";
    originalModel=draft.originalModel||"flash";
    model=task==="generate"?draft.model||"flash":"step-turbo";
    sourceId=draft.source||"";
    newDuration=draft.newDuration??"60";
    extraDuration=draft.extraDuration??"30";
    $("songVersionsCount").value=["1","2","3","4"].includes(draft.versions)?draft.versions:"1";
    $("songMaster").checked=!!draft.master;
    songMode=modeLabel(draft.performance)?draft.performance:"standard";
    if([1,2,3].includes(draft.depth)) modes[songMode].depth=draft.depth;
    vocals=draft.vocals!==false;
    automatic=vocals && draft.automatic===true;
    voiceId=draft.voiceId||"";
    $("songTitle").value=draft.name||"";
    prompt.value=draft.text||"";
    words.value=draft.lyrics||"";
    length.value=draft.duration??60;
    bpm.value=draft.bpm??"";
    seed.value=draft.seed??"";
    stagedPreference=draft.staged!==false;
    stems.checked=!!draft.stems;
    lastVoices=null;
  }
  function restore(item) {
    if(["recording","master"].includes(item.model)) return useReference(item);
    if ((prompt.value.trim()||words.value.trim()) && !confirm(t("Replace the current music draft?"))) return;
    fill({...item.settings,text:item.text,model:item.model,voiceId:item.voice_id,vocals:!!item.settings.lyrics});
    openWorkspace("music");
    save();
    prompt.focus();
  }

  function updateInputs() {
    const isFlash=model.startsWith("flash"), yue=model==="yue2";
    drawSource();
    drawCompare();
    const extend=task==="extend";
    const manual=vocals && !automatic;
    $("withVocals").setAttribute("aria-pressed",String(manual));
    $("autoWords").setAttribute("aria-pressed",String(automatic));
    $("instrumental").setAttribute("aria-pressed",String(!vocals));
    $("instrumentalHint").hidden=vocals;
    $("writerHint").hidden=!automatic;
    words.disabled=$("lyricBlock").hidden=!manual;
    $("singerLabel").hidden=singer.hidden=$("singerHint").hidden=!vocals;
    stems.disabled=extend || (vocals && !!voiceId);
    if(!extend && stems.disabled) stems.checked=true;
    const {depth,minutes}=modes[songMode];
    for (const button of modeButtons) {
      button.setAttribute("aria-pressed",String(button.dataset.performance===songMode));
    }
    let hint=t("Ends the session and releases memory after each song.");
    if(minutes) hint=automatic || (!extend && stems.checked)
      ? t("Auto lyrics and track separation each require a new session.")
      : t("Reuses the session for up to {n} minutes with the same model settings.").replace("{n}",minutes);
    if(isFlash && songMode==="turbo") hint+=" "+t("Flash skips the separate score and uses faster audio sampling. This can change the sound.");
    if ($("songModeHint").textContent!==hint) $("songModeHint").textContent=hint;
    $("depthBlock").hidden=!isFlash;
    for (const button of panel.querySelectorAll("[data-depth]")) {
      button.setAttribute("aria-pressed",String(+button.dataset.depth===depth));
    }
    $("depthHint").textContent=t(["","1 pass · shortest generation time.","2 passes · recommended for most songs.",
      "3 passes · slower, using the same weights."][depth]);
    staged.disabled=yue || songMode==="eco";
    staged.checked=staged.disabled || stagedPreference;
    $("stagedHint").textContent=t(task!=="generate" && staged.checked?
      "Loads reference analysis, text processing and audio generation in separate GPU stages.":
      yue?"YuE2 manages memory automatically.":
      songMode==="eco"?"Eco always loads the language and audio models one at a time.":
      staged.checked?"The language and audio models take turns on the GPU, even when reusing a session.":
      "Enable this option to reduce VRAM usage.");
    const lyricText=manual?words.value.trim():"";
    const caption=prompt.value.trim()+(yue && bpm.value?", "+bpm.value+" BPM":"");
    const count=Array.from(caption+lyricText).length;
    const max=4075-(manual?0:14)-(task==="hum"?66:0);
    $("songCount").textContent=count+" / "+max;
    $("songCount").classList.toggle("over",count>max);
    prompt.setCustomValidity(!prompt.value.trim()?t("Please enter some text."):count>max?t("Shorten the description or lyrics."):"");
    words.setCustomValidity(manual && !lyricText.replace(/\[[^\]]*\]/g,"").trim()?
      t("Enter lyrics with words or choose Instrumental."):"");
    const voices=JSON.stringify(state.voices.map(v=>[v.id,v.name]));
    const missing=voiceId && !state.voices.some(v=>v.id===voiceId);
    if(lastVoices!==voices) {
      singer.replaceChildren(makeOption("",t("Model voice")),...state.voices.map(v=>makeOption(v.id,v.name)));
      if(missing) singer.add(makeOption(voiceId,t("Voice removed")));
      singer.value=voiceId;
      lastVoices=voices;
    }
    singer.setCustomValidity(vocals && missing?t("This voice is no longer available. Choose another voice."):"");
    singer.disabled=extend || !vocals;
    $("singerHint").textContent=t(voiceId ? "Replaces the vocals after separation. Only use voices you have permission to use." :
      "Choose a saved voice to convert the vocals after generation.");
  }
  function drawResident() {
    // The usual studio refresh supplies the expiry time. Only tick the visible countdown.
    clearTimeout(residentTimer);
    const idle=state.music?.resident;
    const left=Math.ceil(idle?.expires-Date.now()/1000);
    $("songResident").hidden=panel.hidden || generating || state.busy || !(left>0);
    if ($("songResident").hidden) return;
    $("songResidentInfo").textContent=[modelName(idle.model),modeLabel(idle.performance),
      t("Unloads in {time}").replace("{time}",duration(left))].filter(Boolean).join(" · ");
    $("unloadMusic").hidden=previewOnly;
    $("unloadMusic").disabled=changing;
    if (!document.hidden) residentTimer=setTimeout(drawResident,1000);
  }
  function update() {
    const data=state.music;
    if (!data) return;
    drawResident();
    if (!profile()) model="flash";
    const active=profile(), setup=data.setup, installing=setup?.status==="installing";
    const required=task!=="extend" && stems.checked && !(vocals && voiceId ? data.singing : data.stems);
    const needsSetup=!active.installed || needsWriter() || required;
    const busy=generating || state.busy;
    const stages={cli:"Installing ACE Music …", runtime:"Preparing Python and GPU libraries …",
      weights:"Downloading and checking model files …"};
    const message=installing? [t(stages[setup.stage]||"Installing models and dependencies …"),
      duration(Math.max(0,Date.now()/1000-setup.started))].join(" · ") : setup?.error?t(setup.error):"";
    $("musicModel").querySelector("strong").textContent=$("musicBadge").textContent=active.name;
    $("musicHint").textContent=message || (!data.supported?t("Music setup requires Windows x64 or Linux x86-64.") :
      [t(active.installed?"Installed":"Not installed"), t("Up to {n} min").replace("{n}",active.max_duration/60)].join(" · "));
    $("trackSetup").hidden=data.singing;
    $("trackSetup").textContent=t(data.stems?"Install voice conversion":"Install track tools");
    make.disabled=previewOnly || importing || !!submitting || installing || changing || !data.supported;
    make.formNoValidate=!!needsSetup;
    make.querySelector("span").textContent=t(installing?"Installing …":!active.installed?"Install music model":
      needsWriter()?"Install ACE-Step Turbo":required?"Install track tools":busy?"Add to queue":"Generate music");
    if (!panel.hidden && !previewOnly) {
      $("status").dataset.state=busy||installing?"working":needsSetup?"preview":"ok";
      $("status").textContent=t(busy?"Working":installing?"Installing …":needsSetup?"Setup needed":"Ready locally");
    }
    if (catalog.open) {
      $("musicProgress").textContent=installing?message:"";
      showMessage("musicSetupError",setup?.error?message:"");
      drawCatalog();
    }
    if (installing && !timer) timer=setTimeout(()=>fetchMusic(),1500);
  }
  function changed() {
    updateInputs();
    update();
    save();
  }

  function drawCatalog() {
    const data=state.music, running=data.setup?.status==="installing";
    const blocking=queueRows.some(item=>item.playback==="music");
    const signature=JSON.stringify([data,model,task,previewOnly,changing,blocking]);
    if(lastCatalog===signature) return;
    lastCatalog=signature;
    function row(entry, tool=false) {
      const {id,name}=entry, installed=tool?data[id]:entry.installed;
      const selected=installed && !tool && id===model;
      const fetching=running && data.setup.id===id;
      const line=document.createElement("div"), box=document.createElement("div");
      const heading=document.createElement("strong"), detail=document.createElement("p");
      const size=entry.size||"≈ "+decimal(entry.gb)+" GB";
      line.className="variant"+(selected?" selected":"");
      heading.textContent=name;
      detail.className="meta";
      detail.textContent=[size,tool?t(entry.hint):t("Up to {n} min").replace("{n}",entry.max_duration/60)].join(" · ");
      box.append(heading,detail);
      const button=document.createElement("button");
      button.type="button";
      button.className=installed && !selected && !tool?"primary":"outline";
      button.disabled=(!tool && task!=="generate" && id!=="step-turbo" && !fetching) || changing || selected || (installed && tool) ||
        (!installed && (previewOnly || !data.supported || (!fetching && (running || blocking))));
      button.textContent=t(fetching?"Cancel":selected?"Selected":installed?tool?"Installed":"Select":"Install");
      button.onclick=()=>{
        if (fetching) return fetchMusic({action:"stop"});
        if (!installed && !confirm(t("Install {name} ({size})? The first setup also downloads the required runtime.")
          .replace("{name}",name).replace("{size}",size))) return;
        if(!tool && (installed || !automatic || id!=="step-turbo" || !profile().installed)) {model=id;changed()}
        if(installed) catalog.close();
        else fetchMusic({action:"install",id});
      };
      line.append(box,button);
      if(tool ? data.tool_weights?.[id] : installed) {
        const label=id==="singing"?"SoulX-Singer SVC":name;
        const note=id.startsWith("flash") ? t("Files used by other Flash variants will stay.") :
          id==="stems" && data.tool_weights.singing ? t("Voice conversion will need HTDemucs again. SoulX-Singer SVC will stay installed.") :
          id==="singing" && data.stems ? t("HTDemucs will stay installed.") : "";
        addModelDelete(line,label,()=>fetchMusic({action:"delete",id}),changing || running,note);
      }
      return line;
    }
    $("musicModelGuide").hidden=task!=="generate";
    $("musicReferenceGuide").hidden=task==="generate";
    $("musicVariants").replaceChildren(...profiles().map(p=>row(p)));
    $("musicExtras").replaceChildren(...extras.map(p=>row(p,true)));
  }
  async function fetchMusic(payload) {
    clearTimeout(timer);
    timer=null;
    if(changing) return;
    changing=true;
    if(payload) update();
    let error;
    try {
      state.music=await api("/api/music",payload?"POST":"GET",payload);
      if(payload?.action==="delete" && model===payload.id && task==="generate") {
        model=profiles().find(p=>p.installed)?.id || model;
        save();
      }
    } catch(e) {error=e.message}
    finally {
      changing=false;
      updateInputs();
      update();
      if(error) showMessage(catalog.open?"musicSetupError":"songError",error);
    }
  }
  function showModels(tools=false) {
    catalog.showModal();
    update();
    catalog.scrollTop=tools?catalog.scrollHeight:0;
    fetchMusic();
  }
  $("musicModel").onclick=$("musicModels").onclick=()=>showModels();
  $("unloadMusic").onclick=()=>{
    showMessage("songError");
    return fetchMusic({action:"unload"});
  };
  $("trackSetup").onclick=()=>showModels(true);
  $("withVocals").onclick=()=>{vocals=true;automatic=false;changed()};
  $("autoWords").onclick=()=>{vocals=true;automatic=true;changed()};
  $("instrumental").onclick=()=>{vocals=false;automatic=false;changed()};
  for (const button of modeButtons) {
    button.onclick=()=>{songMode=button.dataset.performance;changed()};
  }
  for (const button of panel.querySelectorAll("[data-depth]")) {
    button.onclick=()=>{modes[songMode].depth=+button.dataset.depth;changed()};
  }
  for(const button of panel.querySelectorAll("[data-section]")) button.onclick=()=>{
    const start=words.selectionStart;
    const tag=(start && words.value[start-1]!=="\n"?"\n":"")+"["+button.dataset.section+"]\n";
    words.setRangeText(tag,start,start,"end");
    words.focus();
    changed();
  };
  panel.oninput=event=>{
    if(event.target===source) sourceId=source.value;
    if(event.target===singer) {voiceId=singer.value;lastVoices=null}
    if(event.target===staged) stagedPreference=staged.checked;
    if(event.target.closest(".composer,.controls")) changed();
  };
  $("songExample").onclick=()=>{
    if(prompt.value.trim() && !confirm(t("Replace the sound description and tempo?")))return;
    prompt.value="Emotional melodic rap, dark piano, deep 808 bass, atmospheric synthesizers, powerful drums, "+
      (vocals?"melancholic male vocals in German":"melancholic instrumental")+", cinematic intro, explosive chorus, modern production";
    bpm.value=140;
    changed();
    (vocals && !automatic?words:prompt).focus();
  };
  panel.onsubmit=async event=>{
    event.preventDefault();
    if(make.disabled)return;
    if(make.formNoValidate)return showModels(profile().installed && !needsWriter());
    showMessage("songError");
    const settings={name:$("songTitle").value.trim(), lyrics:vocals && !automatic?words.value.trim():"",
      duration:length.valueAsNumber,performance:songMode,depth:modes[songMode].depth,staged:staged.checked,
      stems:task!=="extend" && stems.checked};
    if(task!=="generate") Object.assign(settings,{task,source:sourceId});
    if(automatic)settings.writer=lang;
    if(bpm.value)settings.bpm=bpm.valueAsNumber;
    if(seed.value)settings.seed=seed.valueAsNumber;
    const payload={kind:"music",text:prompt.value.trim(),model,voice:vocals && task!=="extend"?voiceId:""};
    const count=Number($("songVersionsCount").value), master=$("songMaster").checked;
    const versions=songAudio.versions(settings,count,t(vocals?"Song":"Instrumental"));
    const results=[];
    if(count>1 || master) batch=results;
    const outcomes=await Promise.allSettled(versions.map(async (options,i)=>{
      const item=await enqueueJob({...payload,settings:options});
      results[i]=item.id;
      if(batch===results && count>1) setCompare(results);
      if(item.warning) showMessage("songError",t(item.warning));
      const output=master?await songAudio.master(item,title(item)):item;
      if(master && batch===results) {
        results[i]=output.id;
        setCompare(count===1?[item.id,output.id]:results);
      }
      if(!panel.hidden && track.paused && (count===1 || batch===results)) {
        selectTrack(output);
        if (!panel.contains(document.activeElement) || document.activeElement===make)
          $(count>1 || master?"songCompare":"player").scrollIntoView({block:"nearest"});
      }
    }));
    const errors=outcomes.filter(o=>o.status==="rejected").map(o=>t(o.reason.message));
    if(errors.length) showMessage("songError",[...new Set(errors)].join(" "));
  };
  document.addEventListener("workspace",()=>{
    if(!panel.hidden){updateInputs();update()}
    else {capture.cancel();preview.pause()}
  });
  document.addEventListener("studio-state",()=>{updateInputs();update()});
  try {fill(JSON.parse(recalled("song")||"{}"))}catch{}
  return {title,info,tracks,restore,stage,modelName,update,trackNames:names};
})();
