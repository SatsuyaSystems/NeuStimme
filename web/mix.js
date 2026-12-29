"use strict";

const mixUI = (() => {
  const panel=$("mix"), scroll=$("mixScroll"), grid=$("mixGrid"), ruler=$("mixRuler");
  const rows=$("mixRows"), name=$("mixName"), files=$("mixFiles"), output=$("mixOutput");
  const template=id=>$(id).content.firstElementChild.cloneNode(true);
  const title={speech:"Speech",music:"Music",other:"Sound effects"};
  const icon={speech:"mic",music:"music",other:"voice"};
  const time=s=>duration(s)+"."+String(Math.floor(100*s+1e-5)%100).padStart(2,"0");
  const round=s=>Math.round(s*1000)/1000;
  const maxTime=1800, minClip=.01;
  const error=(message="")=>showMessage("mixError",t(message));
  const all=()=>project.tracks.flatMap(tr=>tr.clips);
  const end=()=>mixAudio.duration(project);
  const owner=c=>project.tracks.find(tr=>tr.clips.includes(c));
  const sourceURL=key=>"/audio/clips/"+key+".wav";
  const label=key=>sources.get(key)?.name || t("Missing recording");
  const sources=new Map(), buffers=new Map(), peaks=new Map(), pending=new Map();
  const undo=[], redo=[];
  const listen=new Audio();
  let project, dirty=false, writing=false, selected, filter="all", lastLibrary;
  let decoder, context, monitor, playback, frame, cursor=0, starting=0, listening="";
  let zoom=0, scale, strip, dragging, serial=Promise.resolve();

  function newTrack(kind) {
    return {name:t(title[kind]),kind,volume:100,mute:false,solo:false,pan:0,effect:"none",clips:[]};
  }
  function blank() {
    return {id:jobKey(),name:t("Untitled project"),revision:0,duck:true,
      tracks:[newTrack("speech"),newTrack("music"),newTrack("other")]};
  }
  function draft() {
    // The tab draft survives a refresh or language change. Named projects live on disk.
    try {
      sessionStorage.setItem("neustimme.mix",JSON.stringify({project,dirty}));
    } catch {
      if(dirty) error("This browser cannot save the draft.");
    }
    $("mixStatus").textContent=writing?t("Saving …"):dirty?t("Unsaved changes"):
      project.revision?t("Saved locally"):t("Multitrack studio");
    updateAccess();
  }
  function updateAccess() {
    $("mixSave").disabled=writing || previewOnly;
    $("mixProjects").disabled=writing;
  }
  function changeProject(next, modified=false) {
    stopAudio();
    project=next;
    dirty=modified;
    undo.length=redo.length=0;
    selected=null;
    cursor=zoom=scroll.scrollLeft=0;
    name.value=project.name;
    error();
    draft();
    draw();
  }
  function snapshot() {
    return JSON.stringify({tracks:project.tracks,duck:project.duck});
  }
  function commit(before, redraw=true) {
    if(before===snapshot()) return;
    undo.push(before);
    if(undo.length>60) undo.shift();
    redo.length=0;
    dirty=true;
    draft();
    const playing=!!playback;
    pause();
    if(redraw) draw();
    else controls();
    if(playing && cursor<end()) play();
  }
  function edit(fn) {
    const before=snapshot();
    fn();
    commit(before);
  }
  function restore(from,to) {
    if(!from.length) return;
    pause();
    to.push(snapshot());
    Object.assign(project,JSON.parse(from.pop()));
    dirty=true;
    selected=null;
    draft();
    draw();
  }
  $("mixUndo").onclick=()=>restore(undo,redo);
  $("mixRedo").onclick=()=>restore(redo,undo);
  name.oninput=()=>{project.name=name.value; dirty=true; draft()};
  name.onfocus=()=>name.select();
  const discard=()=>!dirty || confirm(t("Discard unsaved changes?"));
  async function save(copy=false) {
    if(writing || previewOnly) return;
    let value=name.value.trim();
    if(copy) {
      value=prompt(t("Project name"),value.slice(0,70)+" · "+t("Copy"))?.trim();
      if(!value) return;
    }
    const message=files.open?"mixFileError":"mixError";
    if(!value || value.length>80) {
      showMessage(message,t("Enter a project name of up to 80 characters."));
      if(!copy) name.focus();
      return;
    }
    const data={...project,name:value};
    if(copy) Object.assign(data,{id:jobKey(),revision:0});
    writing=true;
    draft();
    showMessage(message);
    panel.inert=files.inert=true;
    try {
      const result=await api("/api/projects","POST",data);
      files.close();
      Object.assign(project,{id:result.id,revision:result.revision,name:result.name});
      name.value=result.name;
      dirty=false;
    } catch(e) {showMessage(message,e.message)}
    finally {panel.inert=files.inert=writing=false; draft()}
  }
  $("mixSave").onclick=()=>save();
  $("mixSaveCopy").onclick=()=>save(true);
  $("mixNew").onclick=()=>{
    if(!discard()) return;
    files.close();
    changeProject(blank());
    name.focus();
  };
  async function projects() {
    stopAudio();
    const list=$("mixFileList");
    list.textContent=t("Loading …");
    showMessage("mixFileError");
    $("mixSaveCopy").disabled=previewOnly;
    if(!files.open) files.showModal();
    try {
      const result=await api("/api/projects");
      list.textContent=result.projects.length?"":t("No saved projects yet.");
      for(const entry of result.projects) {
        const row=document.createElement("div"), open=document.createElement("button");
        const stamp=document.createElement("span"), del=$("mixRemove").cloneNode(true);
        row.className="variant"+(entry.id===project.id?" selected":"");
        open.textContent=entry.name;
        stamp.textContent=dates.format(new Date(entry.updated));
        stamp.className="meta";
        open.append(stamp);
        del.removeAttribute("id");
        del.disabled=previewOnly;
        del.title=t("Delete project");
        del.setAttribute("aria-label",del.title);
        const path="/api/projects/"+entry.id;
        open.onclick=async()=>{
          if(!discard()) return;
          files.inert=true;
          try {
            const next=await api(path);
            files.close();
            changeProject(next);
          } catch(e) {showMessage("mixFileError",e.message)}
          finally {files.inert=false}
        };
        del.onclick=async()=>{
          if(!confirm(t("Delete project “{name}”? The recordings stay in history.").replace("{name}",()=>entry.name))) return;
          files.inert=true;
          try {
            await api(path,"DELETE");
            if(entry.id===project.id) {
              project.id=jobKey();
              project.revision=0;
              dirty=true;
              draft();
            }
            await projects();
          } catch(e) {showMessage("mixFileError",e.message)}
          finally {files.inert=false}
        };
        row.append(open,del);
        list.append(row);
      }
    } catch(e) {showMessage("mixFileError",e.message)}
  }
  $("mixProjects").onclick=projects;

  // Keep the source browser independent of the timeline selection and the speech player.
  function library() {
    const signature=state.clips.map(c=>c.id).join();
    if(signature===lastLibrary) return;
    lastLibrary=signature;
    sources.clear();
    for(const item of state.clips) {
      const song=item.mode==="music", effect=item.mode==="sfx";
      const kind=song?"music":effect?"other":"speech";
      const text=item.text.replace(/\s+/g," ").trim();
      const name=effect?sfxUI.title(item):item.name || text || (song?musicUI.title(item):voiceName(item));
      const tag=kind==="speech"?(item.mode==="dialog"?t("Dialogue"):voiceName(item)):t(title[kind]);
      const add=(key,name,detail)=>sources.set(key,{key,name,kind,detail,text,seconds:item.seconds});
      add(item.id,name,tag);
      for(const stem of item.tracks||[]) {
        const part=musicUI.trackNames[stem];
        if(part) add(item.id+"."+stem,t(part)+" · "+name,t("Isolated track"));
      }
    }
    drawBin();
    if(!dragging) draw();
  }
  function syncListen() {
    for(const el of $("mixBin").children)
      setPlaying(el.querySelector(".round"),el.dataset.source===listening && !listen.paused);
  }
  listen.onpause=listen.onplay=listen.onended=syncListen;
  async function audition(key) {
    if(listening===key && !listen.paused) return listen.pause();
    stopAudio();
    if(listening!==key) listen.src=sourceURL(key);
    listening=key;
    listen.volume=track.volume;
    try {await listen.play()} catch {error("Cannot play the WAV file.")}
  }
  function drawBin() {
    const query=$("mixSearch").value.trim().toLocaleLowerCase(locale);
    const list=document.createDocumentFragment();
    for(const item of sources.values()) {
      if(filter!=="all" && item.kind!==filter) continue;
      if(query && ![item.name,item.text,item.detail].join(" ").toLocaleLowerCase(locale).includes(query)) continue;
      const el=template("mixSource");
      el.dataset.source=item.key;
      el.dataset.kind=item.kind;
      el.querySelector("strong").textContent=item.name;
      el.title=item.name;
      el.querySelector("span").textContent=duration(Math.round(item.seconds))+" · "+item.detail;
      el.querySelector(".round").onclick=()=>audition(item.key);
      el.querySelector(".icon").onclick=()=>append(item.key);
      el.ondragstart=e=>{
        e.dataTransfer.effectAllowed="copy";
        e.dataTransfer.setData("application/x-neustimme",item.key);
      };
      list.append(el);
    }
    $("mixCount").textContent=list.childElementCount;
    $("mixEmpty").hidden=!!list.childElementCount;
    $("mixEmpty").textContent=sources.size?t("No matching recordings."):t("Generate speech, music or sound effects to get started.");
    $("mixBin").replaceChildren(list);
    syncListen();
  }
  $("mixSearch").oninput=drawBin;
  for(const btn of $("mixFilters").children) btn.onclick=()=>{
    filter=btn.dataset.kind;
    for(const choice of $("mixFilters").children) choice.setAttribute("aria-pressed",choice===btn);
    drawBin();
  };

  function append(key,tr,start) {
    const item=sources.get(key);
    if(!item) return;
    if(all().length>=120) return error("A project can contain up to 120 clips.");
    tr ??= project.tracks.find(line=>line.kind===item.kind);
    // Effects must not trigger ducking when an older project lacks a neutral track.
    const addTrack=!tr && item.kind==="other";
    if(addTrack && project.tracks.length>=12)
      return error("All 12 tracks are in use. Drag the sound effect onto an existing track.");
    tr ??= addTrack?newTrack("other"):project.tracks[0];
    start ??= tr.clips.reduce((end,c)=>Math.max(end,c.start+c.length),0);
    const length=round(buffers.get(key)?.duration || item.seconds);
    start=round(start);
    if(length<minClip || round(start+length)>maxTime) return error("The timeline can be up to 30 minutes long.");
    error();
    selected={source:key,start,offset:0,length,fadeIn:0,fadeOut:0};
    edit(()=>{
      if(addTrack) project.tracks.push(tr);
      tr.clips.push(selected);
    });
    reveal();
  }

  // Decode each used source once at the mix rate. Serialize reads to avoid large
  // temporary peaks in memory when opening a project with several long songs.
  function load(key) {
    if(buffers.has(key)) return Promise.resolve();
    if(pending.has(key)) return pending.get(key);
    const task=serial.then(async()=>{
      if(!all().some(c=>c.source===key)) return;
      const response=await fetch(sourceURL(key));
      if(!response.ok) throw new Error();
      decoder??=new OfflineAudioContext(2,1,48000);
      const buffer=await decoder.decodeAudioData(await response.arrayBuffer());
      if(!all().some(c=>c.source===key)) return;
      buffers.set(key,buffer);
      // Cache both channels' peak amplitude per 5 ms, independent of zoom.
      const bins=new Float32Array(Math.ceil(buffer.length/240));
      for(let ch=0;ch<buffer.numberOfChannels;ch++) {
        const data=buffer.getChannelData(ch);
        for(let i=0;i<bins.length;i++) {
          const last=Math.min((i+1)*240,data.length);
          let value=bins[i];
          for(let j=i*240;j<last;j++) value=Math.max(value,Math.abs(data[j]));
          bins[i]=value;
        }
      }
      peaks.set(key,bins);
      for(const node of rows.querySelectorAll(".mixClip"))
        if(node.clip.source===key) waveform(node);
    }).finally(()=>pending.delete(key));
    pending.set(key,task);
    serial=task.catch(()=>{if(all().some(c=>c.source===key)) error("A recording in this project is missing or unreadable.")});
    return task;
  }
  function loadAll() {
    const needed=new Set(all().map(c=>c.source));
    for(const key of buffers.keys()) {
      if(!needed.has(key)) {
        buffers.delete(key);
        peaks.delete(key);
      }
    }
    return Promise.all([...needed].map(load));
  }

  // The playhead is in seconds. Zoom and horizontal scrolling only affect its display.
  function updateTime(follow=false) {
    const total=end();
    $("mixTime").textContent=time(cursor);
    $("mixEnd").textContent="/ "+duration(total);
    $("mixCursor").style.left=(strip+cursor*scale)+"px";
    ruler.setAttribute("aria-valuemax",total);
    ruler.setAttribute("aria-valuenow",round(cursor));
    ruler.setAttribute("aria-valuetext",time(cursor));
    if(follow && (cursor*scale>scroll.scrollLeft+scroll.clientWidth-strip-8 || cursor*scale<scroll.scrollLeft))
      scroll.scrollLeft=Math.max(0,cursor*scale-36);
    $("mixSplit").disabled=!selected || cursor-selected.start<minClip || selected.start+selected.length-cursor<minClip;
  }
  function seek(seconds) {
    const playing=!!playback;
    pause();
    cursor=clamp(seconds,0,end());
    updateTime();
    if(playing && cursor<end()) play();
  }
  function pause() {
    starting++;
    listen.pause();
    if(playback) {
      cursor=clamp(playback.position(),0,end());
      playback.stop();
      playback=null;
    }
    cancelAnimationFrame(frame);
    setPlaying($("mixPlay"),false);
    if(project) updateTime();
  }
  function level() {
    listen.volume=track.volume;
    if(monitor) monitor.gain.value=track.volume;
  }
  track.addEventListener("volumechange",level);
  async function play() {
    stopAudio();
    if($("mixPlay").disabled) return;
    error();
    if(cursor>=end()) cursor=0;
    const token=starting;
    try {
      if(!context) {
        context=new AudioContext({sampleRate:48000});
        monitor=context.createGain();
        monitor.connect(context.destination);
      }
      level();
      setPlaying($("mixPlay"),true);
      await Promise.all([context.resume(),loadAll()]);
      if(token!==starting || panel.hidden) return;
      playback=mixAudio.play(context,project,buffers,cursor,()=>{
        pause();
        cursor=end();
        updateTime();
      },monitor);
      function tick() {
        cursor=playback.position();
        updateTime(true);
        frame=requestAnimationFrame(tick);
      }
      tick();
    } catch {
      if(token===starting) {pause(); error("Cannot play the mix. Check the recordings.")}
    }
  }
  $("mixPlay").onclick=()=>$("mixPlay").classList.contains("playing")?pause():play();
  $("mixStop").onclick=()=>{pause();seek(0);scroll.scrollLeft=0};
  $("mixStart").onclick=()=>{seek(0);scroll.scrollLeft=0};
  const at=x=>clamp(round((x-ruler.getBoundingClientRect().left)/scale),0,maxTime);
  ruler.onclick=e=>seek(at(e.clientX));
  ruler.onkeydown=e=>{
    if(["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) {
      e.preventDefault();
      seek(e.key==="Home"?0:e.key==="End"?end():cursor+(e.key==="ArrowLeft"?-.1:.1));
      updateTime(true);
    }
  };

  function controls() {
    const hasAudio=project.tracks.some(tr=>tr.clips.length && tr.volume && !tr.mute &&
      (tr.solo || !project.tracks.some(line=>line.solo)));
    $("mixPlay").disabled=$("mixExport").disabled=!hasAudio;
    $("mixUndo").disabled=!undo.length;
    $("mixRedo").disabled=!redo.length;
    $("mixRemove").disabled=$("mixCopy").disabled=!selected;
    $("mixAdd").disabled=project.tracks.length>=12;
    $("mixDuck").checked=project.duck;
    $("mixTotal").textContent=project.tracks.length+" "+t(project.tracks.length===1?"track":"tracks");
    updateTime();
  }
  function inspector() {
    controls();
    $("mixInspector").hidden=!selected;
    $("mixHelp").hidden=!!selected;
    if(!selected) {
      $("mixHelp").querySelector("p").textContent=t(all().length?
        "Select a clip to trim it or set fades. Click the ruler to seek.":
        "Drag a recording here to start your mix.");
      return;
    }
    const c=selected;
    $("mixClipName").textContent=label(c.source);
    $("mixDuration").textContent=time(c.length);
    $("mixTarget").replaceChildren(...project.tracks.map((tr,i)=>makeOption(i,tr.name)));
    $("mixTarget").selectedIndex=project.tracks.indexOf(owner(c));
    for(const [id,key] of Object.entries(fields)) $(id).value=c[key];
    for(const el of rows.querySelectorAll(".mixClip")) el.setAttribute("aria-pressed",el.clip===c);
  }

  function bounds(c) {
    return round(buffers.get(c.source)?.duration ?? sources.get(c.source)?.seconds ?? (c.offset+c.length));
  }
  function fades(c) {
    c.fadeIn=Math.min(c.fadeIn,c.length);
    c.fadeOut=Math.min(c.fadeOut,c.length);
  }
  const fields={mixPosition:"start",mixOffset:"offset",mixLength:"length",mixFadeIn:"fadeIn",mixFadeOut:"fadeOut"};
  for(const [id,key] of Object.entries(fields)) $(id).onchange=()=>{
    const c=selected, value=round($(id).valueAsNumber);
    if(!Number.isFinite(value)) return inspector();
    edit(()=>{
      if(key==="start") c.start=clamp(value,0,round(maxTime-c.length));
      else if(key==="offset") {
        const right=round(c.offset+c.length);
        c.offset=clamp(value,Math.max(0,round(right+c.start-maxTime)),round(right-minClip));
        c.length=round(right-c.offset);
      } else if(key==="length") c.length=clamp(value,minClip,round(Math.min(bounds(c)-c.offset,maxTime-c.start)));
      else c[key]=clamp(value,0,c.length);
      fades(c);
    });
    inspector();
    reveal();
  };
  function move(c,to) {
    const tr=owner(c);
    if(tr===to) return;
    tr.clips.splice(tr.clips.indexOf(c),1);
    to.clips.push(c);
  }
  $("mixTarget").onchange=()=>edit(()=>move(selected,project.tracks[$("mixTarget").selectedIndex]));
  $("mixRemove").onclick=()=>edit(()=>{
    const clips=owner(selected).clips;
    clips.splice(clips.indexOf(selected),1);
    selected=null;
  });
  function cloneClip(split) {
    if(all().length>=120) return error("A project can contain up to 120 clips.");
    const c=selected, copy={...c};
    copy.start=round(c.start+c.length);
    if(!split && round(copy.start+c.length)>maxTime) return error("The timeline can be up to 30 minutes long.");
    pause();
    edit(()=>{
      if(split) {
        const left=round(cursor-c.start);
        if(left<minClip || round(c.length-left)<minClip) return;
        Object.assign(copy,{start:round(cursor),offset:round(c.offset+left),length:round(c.length-left),fadeIn:0});
        c.length=left;
        c.fadeOut=0;
        fades(c); fades(copy);
      }
      owner(c).clips.push(copy);
      selected=copy;
    });
    reveal();
  }
  $("mixSplit").onclick=()=>cloneClip(true);
  $("mixCopy").onclick=()=>cloneClip(false);
  $("mixDuck").onchange=()=>edit(()=>{project.duck=$("mixDuck").checked});

  function trackSettings(tr, create=false) {
    const dialog=$("mixSettings"), pan=$("mixPan"), remove=$("mixDeleteTrack");
    $("mixLabel").value=tr.name;
    $("mixKind").value=tr.kind;
    $("mixTone").value=tr.effect || "none";
    pan.value=tr.pan;
    pan.oninput=()=>{
      pan.style.setProperty("--fill",(100+pan.valueAsNumber)/2+"%");
      $("mixPanValue").textContent=+pan.value?(+pan.value<0?"L ":"R ")+Math.abs(+pan.value)+"%":t("Center");
    };
    pan.oninput();
    $("mixSettingsTitle").lastChild.textContent=t(create?"Add track":"Track settings");
    remove.hidden=create || project.tracks.length<=1;
    remove.onclick=()=>{
      if(tr.clips.length && !confirm(t("Remove this track and its clips from the project?"))) return;
      edit(()=>{
        if(tr.clips.includes(selected)) selected=null;
        project.tracks.splice(project.tracks.indexOf(tr),1);
      });
      dialog.close();
    };
    $("mixStripForm").onsubmit=e=>{
      e.preventDefault();
      edit(()=>{
        Object.assign(tr,{name:$("mixLabel").value.trim(),kind:$("mixKind").value,
          effect:$("mixTone").value,pan:pan.valueAsNumber});
        if(create) project.tracks.push(tr);
      });
      dialog.close();
      if(create) scroll.scrollTop=scroll.scrollHeight;
    };
    dialog.showModal();
    $("mixLabel").select();
  }
  $("mixAdd").onclick=()=>trackSettings({...newTrack("other"),name:t("Track")+" "+(project.tracks.length+1)},true);

  function waveform(node) {
    const c=node.clip, bins=peaks.get(c.source);
    if(!bins) return;
    const canvas=node.querySelector("canvas");
    const width=canvas.width=clamp(Math.round(c.length*scale*1.5),4,8192);
    const height=canvas.height=100, ctx=canvas.getContext("2d");
    ctx.fillStyle=getComputedStyle(node).color;
    const columns=Math.max(2,Math.round(width/3));
    for(let i=0;i<columns;i++) {
      let value=0;
      const s=c.length*i/columns;
      const last=Math.ceil((c.offset+s+c.length/columns)*200);
      for(let j=Math.floor((c.offset+s)*200);j<last;j++) value=Math.max(value,bins[j]||0);
      if(c.fadeIn) value*=Math.min(1,s/c.fadeIn);
      if(c.fadeOut) value*=Math.min(1,(c.length-s)/c.fadeOut);
      const h=clamp(Math.pow(value,.75)*height,1,height);
      ctx.fillRect(i*width/columns,(height-h)/2,2,h);
    }
    node.classList.add("ready");
  }
  function place(node,c) {
    node.style.left=c.start*scale+"px";
    node.style.width=Math.max(5,c.length*scale)+"px";
    node.style.setProperty("--in",c.fadeIn/c.length*100+"%");
    node.style.setProperty("--out",c.fadeOut/c.length*100+"%");
  }
  function drawClip(lane,c,layer) {
    const node=document.createElement("button"), text=document.createElement("span");
    node.className="mixClip";
    node.clip=c;
    node.style.top=(6+layer*72)+"px";
    node.title=label(c.source);
    node.setAttribute("aria-pressed",c===selected);
    node.setAttribute("aria-label",node.title+" · "+time(c.start));
    text.textContent=node.title;
    node.append(text,document.createElement("canvas"));
    for(const edge of ["left","right"]) {
      const handle=document.createElement("i");
      handle.dataset.edge=edge;
      node.append(handle);
    }
    node.onpointerdown=e=>beginDrag(e,node);
    node.onclick=e=>{
      if(!e.detail) {selected=c; seek(c.start); inspector()}
    };
    place(node,c);
    lane.append(node);
    waveform(node);
  }
  function drawTrack(tr) {
    const row=template("mixTrack"), lane=row.querySelector(".mixLane");
    row.dataset.kind=tr.kind;
    row.classList.toggle("quiet",tr.mute || (!tr.solo && project.tracks.some(t=>t.solo)));
    symbol(row,icon[tr.kind]);
    const button=row.querySelector(".mixTrackName");
    button.textContent=button.title=tr.name;
    button.onclick=row.querySelector(".mixAdjust").onclick=()=>trackSettings(tr);
    for(const key of ["mute","solo"]) {
      const control=row.querySelector(key==="mute"?".mixMute":".mixSolo");
      control.setAttribute("aria-pressed",tr[key]);
      control.onclick=()=>edit(()=>{tr[key]=!tr[key]});
    }
    const level=row.querySelector("input"), out=row.querySelector("output");
    level.value=tr.volume;
    out.textContent=tr.volume+"%";
    let before;
    level.oninput=()=>{
      before??=snapshot();
      tr.volume=level.valueAsNumber;
      out.textContent=tr.volume+"%";
    };
    level.onchange=()=>{
      if(before) commit(before,false);
      before=null;
    };
    lane.track=tr;
    lane.onclick=e=>{if(e.target===lane) seek(at(e.clientX))};
    lane.ondragover=e=>{
      if(!e.dataTransfer.types.includes("application/x-neustimme")) return;
      e.preventDefault();
      lane.classList.add("drop");
      e.dataTransfer.dropEffect="copy";
    };
    lane.ondragleave=()=>lane.classList.remove("drop");
    lane.ondrop=e=>{
      e.preventDefault();
      lane.classList.remove("drop");
      append(e.dataTransfer.getData("application/x-neustimme"),tr,at(e.clientX));
    };
    rows.append(row);
    // Stagger overlapping regions so both remain selectable during crossfades.
    const ends=[];
    for(const c of [...tr.clips].sort((a,b)=>a.start-b.start)) {
      let layer=ends.findIndex(t=>t<=c.start+.0001);
      if(layer<0) layer=ends.length;
      ends[layer]=c.start+c.length;
      drawClip(lane,c,layer);
    }
    if(!ends.length) {
      const hint=document.createElement("span");
      hint.textContent=t("Drop recording here");
      lane.append(hint);
    }
    lane.style.height=12+72*Math.max(1,ends.length)+"px";
  }
  function draw() {
    if(panel.hidden || dragging || !project) return;
    cursor=clamp(cursor,0,end());
    strip=grid.querySelector(".mixStrip").offsetWidth;
    const width=Math.max(80,scroll.clientWidth-strip);
    const fit=width/Math.max(15,end()*1.08);
    scale=zoom || fit;
    const seconds=Math.min(maxTime,Math.max(end()+width/scale*.12,width/scale));
    grid.style.width=strip+Math.ceil(seconds*scale)+"px";
    const step=[.1,.2,.5,1,2,5,10,15,30,60,120,300,600,900,1800].find(s=>s*scale>=62)||1800;
    grid.style.setProperty("--beat",step*scale+"px");
    $("mixLess").disabled=scale<=Math.min(fit,width/1800);
    $("mixMore").disabled=scale>=400;
    ruler.replaceChildren();
    for(let i=0;i*step<seconds;i++) {
      const tick=document.createElement("span");
      tick.style.left=i*step*scale+"px";
      tick.textContent=step<1?time(i*step).slice(0,-1):duration(i*step);
      ruler.append(tick);
    }
    const top=scroll.scrollTop, left=scroll.scrollLeft;
    rows.replaceChildren();
    for(const tr of project.tracks) drawTrack(tr);
    scroll.scrollTop=top;
    scroll.scrollLeft=zoom?left:0;
    inspector();
    loadAll().catch(()=>{});
  }
  function reveal() {
    if(!selected) return;
    if(selected.start*scale<scroll.scrollLeft || selected.start*scale>scroll.scrollLeft+scroll.clientWidth-strip-10)
      scroll.scrollLeft=Math.max(0,selected.start*scale-36);
    const el=rows.querySelector('.mixClip[aria-pressed="true"]');
    if(el) {
      const delta=el.getBoundingClientRect().top-scroll.getBoundingClientRect().top;
      if(delta<32) scroll.scrollTop+=delta-38;
      if(delta+74>scroll.clientHeight) scroll.scrollTop+=delta+74-scroll.clientHeight;
    }
  }
  function magnify(factor) {
    const visible=scroll.clientWidth-strip;
    const position=clamp(cursor*scale-scroll.scrollLeft,0,visible*.75);
    zoom=factor?clamp(scale*factor,visible/maxTime,400):0;
    draw();
    scroll.scrollLeft=zoom?cursor*scale-position:0;
  }
  $("mixFit").onclick=()=>magnify(0);
  $("mixMore").onclick=()=>magnify(2);
  $("mixLess").onclick=()=>magnify(.5);
  new ResizeObserver(draw).observe(scroll);
  $("theme").addEventListener("click",draw);

  function beginDrag(e,node) {
    if(dragging || e.button!==0) return;
    pause();
    const c=selected=node.clip, initial={...c}, before=snapshot(), edge=e.target.dataset.edge;
    const x=e.clientX, y=e.clientY, left=scroll.scrollLeft;
    let lane=node.parentElement, moved=false;
    dragging=node;
    node.setPointerCapture(e.pointerId);
    inspector();
    node.onpointermove=event=>{
      if(!moved && Math.hypot(event.clientX-x,event.clientY-y)<3) return;
      moved=true;
      node.classList.add("dragging");
      const rect=scroll.getBoundingClientRect();
      if(event.clientX>rect.right-18) scroll.scrollLeft+=15;
      if(event.clientX<rect.left+strip+18) scroll.scrollLeft-=15;
      const dt=(event.clientX-x+scroll.scrollLeft-left)/scale;
      if(edge==="left") {
        const delta=round(clamp(dt,-Math.min(initial.start,initial.offset),initial.length-minClip));
        c.start=round(initial.start+delta);
        c.offset=round(initial.offset+delta);
        c.length=round(initial.length-delta);
      } else if(edge==="right") {
        c.length=round(clamp(initial.length+dt,minClip,Math.min(bounds(c)-c.offset,maxTime-c.start)));
      } else {
        c.start=round(clamp(initial.start+dt,0,maxTime-c.length));
        const target=document.elementFromPoint(event.clientX,event.clientY)?.closest(".mixLane");
        lane.classList.remove("drop");
        if(target) lane=target;
        lane.classList.add("drop");
        node.style.transform="translateY("+(event.clientY-y)+"px)";
      }
      c.fadeIn=initial.fadeIn; c.fadeOut=initial.fadeOut;
      fades(c);
      place(node,c);
      cursor=c.start+(edge==="right"?c.length:0);
      updateTime();
    };
    node.onlostpointercapture=event=>{
      dragging=null;
      node.classList.remove("dragging");
      node.onlostpointercapture=node.onpointermove=null;
      lane.classList.remove("drop");
      node.style.transform="";
      if(moved) {
        move(c,lane.track);
        if(before===snapshot()) draw();
        else commit(before);
      } else seek(at(event.clientX));
    };
    node.onpointercancel=()=>{
      Object.assign(c,initial);
      moved=false;
      place(node,c);
    };
  }

  let exporting;
  $("mixExport").onclick=()=>{
    stopAudio();
    $("mixSummary").textContent=project.name+" · "+time(end())+" · 48 kHz · Stereo";
    showMessage("mixOutputError");
    output.showModal();
  };
  $("mixCancel").onclick=$("mixClose").onclick=()=>output.close();
  output.onclose=()=>exporting?.abort();
  async function encode(wav, format, signal) {
    if(format==="wav") return wav;
    $("mixProgress").querySelector("label").textContent=t("Encoding …");
    $("mixFraction").removeAttribute("value");
    const result=await fetch("/api/mix/"+format,{
      method:"POST",body:wav,headers:{"X-Neustimme":"1","Content-Type":"audio/wav"},signal
    });
    if(!result.ok) throw new Error(t((await result.json()).error));
    return result.blob();
  }
  $("mixDownload").onclick=async()=>{
    if(exporting) return;
    exporting=new AbortController();
    const format=$("mixFormat").value, signal=exporting.signal;
    $("mixFraction").value=0;
    $("mixProgress").querySelector("label").textContent=t("Mixing …");
    $("mixProgress").hidden=false;
    $("mixMaster").disabled=$("mixFormat").disabled=$("mixDownload").disabled=true;
    showMessage("mixOutputError");
    try {
      await loadAll();
      signal.throwIfAborted();
      let wav=await mixAudio.wav(project,buffers,f=>$("mixFraction").value=f,signal);
      if($("mixMaster").checked) {
        $("mixProgress").querySelector("label").textContent=t("Mastering …");
        wav=await mastering.process(wav,f=>$("mixFraction").value=f,signal);
      }
      const blob=await encode(wav,format,signal);
      signal.throwIfAborted();
      const link=document.createElement("a");
      link.href=URL.createObjectURL(blob);
      link.download=(project.name.trim().replace(/[\\/:*?"<>|]/g,"_")||"NeuStimme")+"."+format;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      output.close();
    } catch(e) {
      if(!signal.aborted) showMessage("mixOutputError",e.message||t("Cannot export the mix. Check the recordings."));
    } finally {
      exporting=null;
      $("mixProgress").hidden=true;
      $("mixMaster").disabled=$("mixFormat").disabled=$("mixDownload").disabled=false;
    }
  };

  document.addEventListener("keydown",event=>{
    if(panel.hidden || dragging || writing || document.querySelector("dialog[open]")) return;
    const ctrl=event.ctrlKey || event.metaKey, key=event.key.toLowerCase();
    let action;
    if(ctrl && key==="s") action="mixSave";
    else if(event.target.matches("input,textarea,select")) return;
    else if(ctrl && key==="z") action=event.shiftKey?"mixRedo":"mixUndo";
    else if(ctrl && key==="y") action="mixRedo";
    else if(key==="delete") action="mixRemove";
    else if(key==="s" && !event.altKey) action="mixSplit";
    else if(event.code==="Space" && !event.target.matches("button:focus-visible")) action="mixPlay";
    if(action) {
      event.preventDefault();
      if(action==="mixSave") event.target.blur();
      if(!event.repeat) $(action).click();
    }
  });
  document.addEventListener("workspace",()=>{
    const volume=document.querySelector(".playbackVolume");
    if(panel.hidden) {
      $("saveCurrent").before(volume);
      return;
    }
    panel.querySelector(".mixFoot").append(volume);
    if(!project) {
      let saved;
      try {saved=JSON.parse(sessionStorage.getItem("neustimme.mix"))} catch {}
      changeProject(saved?.project || blank(),!!saved?.dirty);
    }
    library();
    draw();
  });
  document.addEventListener("studio-state",()=>{
    if(!panel.hidden) library();
  });
  const usesDraft=id=>dirty && all().some(c=>c.source.split(".")[0]===id);
  return {append,pause,usesDraft,updateAccess};
})();
