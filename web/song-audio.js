"use strict";

const songAudio = (() => {
  function versions(settings, count, fallback) {
    if(count===1) return [settings];
    const start=settings.seed??crypto.getRandomValues(new Uint32Array(1))[0];
    const base=Array.from(settings.name||fallback).slice(0,74).join("");
    return Array.from({length:count},(_,i)=>({...settings,seed:(start+i)>>>0,name:base+" · "+(i+1)+"/"+count}));
  }

  // Decode locally. Turn mono microphones into two identical channels. Keep
  // only the canonical audio, not the original file, its path or its tags.
  async function decode(file) {
    if(!file.size || file.size>200*1024*1024) throw new Error(t("Select an audio file up to 200 MB."));
    const rate=48000;
    let audio;
    try {
      const context=new OfflineAudioContext(2,1,rate);
      audio=await context.decodeAudioData(await file.arrayBuffer());
    } catch {throw new Error(t("Cannot decode this audio. Try a WAV file."))}
    if(!audio.length || audio.length>600*rate) throw new Error(t("The complete song cannot exceed 600 seconds."));
    const parts=[mixAudio.header(audio.length)];
    const left=audio.getChannelData(0), right=audio.numberOfChannels>1?audio.getChannelData(1):left;
    const pcm=x=>Math.round(Math.max(-1,Math.min(1,x))*32767);
    for(let start=0;start<audio.length;start+=rate) {
      const frames=Math.min(rate,audio.length-start), view=new DataView(new ArrayBuffer(frames*4));
      for(let i=0;i<frames;i++) {
        view.setInt16(i*4,pcm(left[start+i]),true);
        view.setInt16(i*4+2,pcm(right[start+i]),true);
      }
      parts.push(new Blob([view]));
      if(start%(20*rate)===0) await delay(0);
    }
    return new Blob(parts,{type:"audio/wav"});
  }
  async function publish(path, audio, name) {
    if(previewOnly) throw restrictPreview();
    const response=await fetch("/api/music/"+path,{method:"POST",body:audio,headers:{
      "Content-Type":"audio/wav","X-Neustimme":"1","X-Neustimme-Name":encodeURIComponent(name)
    }});
    if(response.status===403) throw restrictPreview();
    const result=await response.json();
    if(!response.ok) throw new Error(t(result.error));
    await refresh();
    return result;
  }

  const masteringNow=new Map();
  function master(item, name) {
    if(!masteringNow.has(item.id)) {
      const job=(async()=>{
        const response=await fetch(item.url);
        if(!response.ok) throw new Error(t("Choose a valid music reference."));
        const result=await mastering.process(await response.blob());
        const letters=Array.from(name);
        const base=letters.length<=71?name:letters.slice(0,64).join("")+"…"+letters.slice(-6).join("");
        const label=base+" · Master";
        return publish("master/"+item.id,result,label);
      })().finally(()=>masteringNow.delete(item.id));
      masteringNow.set(item.id,job);
    }
    return masteringNow.get(item.id);
  }

  function inputs(onImport, onBusy) {
    const file=$("songFile"), record=$("songRecord"), pick=$("songImport");
    const status=msg=>showMessage("songImportStatus",msg);
    const error=msg=>showMessage("songImportError",msg);
    let capture, importing=false;
    function update() {
      record.disabled=previewOnly || importing;
      pick.disabled=record.disabled || !!capture;
      record.querySelector("span").textContent=t(capture?"Stop recording":"Record melody");
      record.classList.toggle("recording",!!capture);
      onBusy(importing || !!capture);
    }
    async function add(blob,title) {
      error();
      importing=true;
      update();
      status(t("Importing audio …"));
      try {
        const name=Array.from(title.trim()||t("Melody")).slice(0,80).join("");
        onImport(await publish("import",await decode(blob),name));
      } catch(e) {error(e.message)}
      finally {importing=false;status();update()}
    }
    pick.onclick=()=>file.click();
    file.onchange=()=>{
      const selected=file.files[0];
      file.value="";
      if(selected) add(selected,selected.name.replace(/\.[^.]*$/,""));
    };
    function cancel() {
      const c=capture;
      if(!c) return;
      capture=null;
      clearInterval(c.timer);
      if(c.recorder?.state==="recording") c.recorder.stop();
      c.stream?.getTracks().forEach(track=>track.stop());
      status();
      update();
    }
    record.onclick=async()=>{
      if(capture) {
        if(capture.recorder?.state==="recording") capture.recorder.stop();
        else cancel();
        return;
      }
      stopAudio();
      error();
      const c=capture={};
      update();
      status(t("Allow microphone access in your browser."));
      function failed() {
        if(capture!==c) return;
        cancel();
        error(t("Microphone unavailable. Check your device and browser permissions or choose a file."));
      }
      try {
        const stream=c.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,noiseSuppression:false}});
        if(capture!==c) {stream.getTracks().forEach(track=>track.stop());return}
        const chunks=[], recorder=c.recorder=new MediaRecorder(stream);
        recorder.ondataavailable=event=>{if(event.data.size) chunks.push(event.data)};
        recorder.onerror=failed;
        recorder.onstop=()=>{
          if(capture!==c) return;
          cancel();
          add(new Blob(chunks,{type:recorder.mimeType}),t("Melody")+" "+new Date().toLocaleTimeString(locale));
        };
        recorder.start();
        const started=performance.now();
        function tick() {
          const elapsed=(performance.now()-started)/1000;
          status(t("Recording")+" · "+duration(elapsed)+" / 1:00");
          if(elapsed>=60 && recorder.state==="recording") recorder.stop();
        }
        c.timer=setInterval(tick,250);
        tick();
      } catch {failed()}
    };
    window.addEventListener("pagehide",cancel);
    return {cancel,update};
  }
  return {versions,master,inputs,decode};
})();
if(typeof module!=="undefined") module.exports=songAudio;
