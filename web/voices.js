"use strict";

// Keep the source in the browser. The preview, Whisper and the server get the same WAV.
const openVoiceEditor = (() => {
  const dialog = $("upload"), form = $("uploadForm"), mic = $("recordVoice");
  const sample = $("sample"), waveform = $("referenceWave"), transcript = $("transcript");
  const start = $("trimStart"), end = $("trimEnd");
  const rate = 44100, maxFrames = rate * 60;
  const idleHint = "Local transcription. First use may download about 60 MB.";
  const tooShort = "Record at least one second. A 10–30 second recording is ideal.";
  const micError = "Microphone unavailable. Check your device and browser permissions or choose a file.";
  const seconds = n => decimal(n / rate,2) + " s";
  let editor;
  const active = s => editor === s && dialog.open;

  function controls(s) {
    const busy = saving || !!s.request || s.loading;
    const locked = busy || !!s.mic;
    $("file").disabled = locked;
    mic.disabled = busy || (s.mic && !s.mic.recorder);
    $("saveVoice").disabled = locked;
    $("asr").disabled = locked || !s.audio;
    $("asrLang").disabled = locked;
    transcript.readOnly = !!s.request || saving;
    start.disabled = end.disabled = $("resetTrim").disabled = locked;
    $("voiceTrim").setAttribute("aria-disabled",String(locked));
    sample.hidden = !sampleUrl || !!s.mic;
    for (const button of form.querySelectorAll("[data-close]")) button.disabled = saving;
    $("name").readOnly = saving;
    $("saveVoice").textContent = saving ? t("Saving …") : s.item ? t("Save changes") : t("Save voice");
  }

  function clearSample() {
    sample.pause();
    sample.removeAttribute("src");
    sample.load();
    sample.hidden = true;
    if (sampleUrl) URL.revokeObjectURL(sampleUrl);
    sampleUrl = "";
  }

  function wavBlob(pcm) {
    const data = new ArrayBuffer(44 + pcm.length*2);
    const view = new DataView(data);
    const word = (offset, value) => view.setUint16(offset,value,true);
    const number = (offset, value) => view.setUint32(offset,value,true);
    const tag = (offset, text) => {
      for (let i=0;i<text.length;i++) view.setUint8(offset+i,text.charCodeAt(i));
    };
    tag(0,"RIFF"); number(4,data.byteLength-8); tag(8,"WAVEfmt "); number(16,16);
    word(20,1); word(22,1); number(24,rate); number(28,rate*2); word(32,2); word(34,16);
    tag(36,"data"); number(40,pcm.length*2);
    for (let i=0;i<pcm.length;i++) {
      const value = Math.max(-32768, Math.min(32767, Math.round(pcm[i]*32768)));
      view.setInt16(44+2*i,value,true);
    }
    return new Blob([data],{type:"audio/wav"});
  }

  function selection(s) {
    clearTimeout(s.timer);
    if (!s.clip) {
      // A metadata-only edit keeps the original WAV byte-for-byte, including its sample rate.
      s.clip = s.original && s.left===0 && s.right===s.audio.length
        ? s.original : wavBlob(s.audio.subarray(s.left,s.right));
      clearSample();
      sampleUrl = URL.createObjectURL(s.clip);
      sample.src = sampleUrl;
      sample.inert = false;
      sample.hidden = !!s.mic;
    }
    return s.clip;
  }

  function draw(s) {
    const ctx = waveform.getContext("2d");
    const width = waveform.width, height = waveform.height;
    const x = frame => Math.round(width * frame / s.audio.length);
    const a = x(s.left), b = x(s.right);
    const style = getComputedStyle(waveform);
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle = style.getPropertyValue("--accentbg");
    ctx.fillRect(a,0,b-a,height);
    s.peaks.forEach((value,i)=>{
      const h = Math.max(3, Math.round(value * (height-12)));
      ctx.fillStyle = style.getPropertyValue(i*6>=a && i*6<b ? "--accent" : "--dim2");
      ctx.fillRect(i*6,(height-h)/2,4,h);
    });
    ctx.fillStyle = style.getPropertyValue("--accent");
    for (const mark of [a,b]) {
      const pos = Math.min(width-6, Math.max(0,mark-3));
      ctx.fillRect(pos,0,6,height);
      ctx.fillRect(Math.min(width-16, Math.max(0,pos-5)),height/2-18,16,36);
    }
  }

  function bounds(s,left,right,changed=true) {
    s.left = left;
    s.right = right;
    start.value = Math.round(left/441);
    end.value = Math.ceil(right/441);
    $("startTime").textContent = seconds(left);
    $("endTime").textContent = seconds(right);
    $("trimDuration").textContent = seconds(right-left);
    start.setAttribute("aria-valuetext",seconds(left));
    end.setAttribute("aria-valuetext",seconds(right));
    draw(s);
    sample.pause();
    s.clip = null;
    clearTimeout(s.timer);
    if (changed && transcript.value.trim()) {
      $("asrHint").textContent = t("The audio has changed. Check the transcript or transcribe again.");
    }
    // Avoid allocating a new PCM file on every pointer event while dragging.
    if (changed) {
      sample.inert = true;
      s.timer = setTimeout(()=>{if(active(s)) selection(s);},125);
    } else selection(s);
  }

  function moveEdge(which,position) {
    const s = editor, frames = s.audio.length;
    const clamp = (n,low,high) => Math.min(high,Math.max(low,n));
    if (which===start) {
      const left = clamp(position,0,frames-rate);
      bounds(s,left,clamp(s.right,left+rate,Math.min(frames,left+maxFrames)));
    } else {
      const right = clamp(position,rate,frames);
      bounds(s,clamp(s.left,Math.max(0,right-maxFrames),right-rate),right);
    }
  }
  for (const edge of [start,end]) edge.oninput = () => moveEdge(edge,+edge.value*441);
  $("resetTrim").onclick = () => bounds(editor,0,Math.min(editor.audio.length,maxFrames));
  function frameAt(event) {
    const rect = waveform.getBoundingClientRect();
    return Math.round((event.clientX-rect.left)/rect.width * editor.audio.length);
  }
  waveform.onpointerdown = event => {
    if (!event.isPrimary || event.button!==0 || start.disabled) return;
    const frame = frameAt(event);
    editor.edge = Math.abs(frame-editor.left) < Math.abs(frame-editor.right) ? start : end;
    waveform.setPointerCapture(event.pointerId);
    moveEdge(editor.edge,frame);
  };
  waveform.onpointermove = event => {
    if (waveform.hasPointerCapture(event.pointerId) && !start.disabled) moveEdge(editor.edge,frameAt(event));
  };

  async function load(s,source,original=false) {
    if (!active(s)) return;
    s.loading = true;
    sample.pause();
    controls(s);
    showMessage("uploadError");
    showMessage("recordStatus",t("Preparing audio …"));
    try {
      if (original) {
        const response = await fetch(s.item.url,{cache:"no-store"});
        if (!response.ok) throw new Error();
        source = await response.blob();
      }
      const context = new OfflineAudioContext(1,1,rate);
      const audio = await context.decodeAudioData(await source.arrayBuffer());
      if (!active(s)) return;
      if (audio.length<rate) {
        $("file").value = "";
        showMessage("uploadError",t(tooShort));
        return;
      }
      const mono = audio.getChannelData(0);
      if (audio.numberOfChannels>1) {
        const right = audio.getChannelData(1);
        for (let i=0;i<mono.length;i++) mono[i]=(mono[i]+right[i])/2;
      }
      s.original = original ? source : null;
      s.audio = mono;
      const bins = waveform.width/6;
      s.peaks = Array.from({length:bins},(_,i)=>{
        let peak=0;
        const to = Math.floor((i+1)*mono.length/bins);
        for (let j=Math.floor(i*mono.length/bins);j<to;j++) peak=Math.max(peak,Math.abs(mono[j]));
        return Math.min(1,peak);
      });
      $("voiceTrim").hidden = false;
      start.max = end.max = Math.ceil(mono.length/441);
      bounds(s,0,Math.min(mono.length,maxFrames),false);
      $("asrHint").textContent = !original && transcript.value.trim()
        ? t("The audio has changed. Check the transcript or transcribe again.") : t(idleHint);
    } catch {
      if (active(s)) {
        $("file").value = "";
        showMessage("uploadError",t("Cannot read the audio file or it is empty. Please try again."));
      }
    } finally {
      if (active(s)) {
        s.loading = false;
        showMessage("recordStatus");
        controls(s);
      }
    }
  }

  $("file").onchange = () => {
    const file = $("file").files[0];
    if (!file) return;
    if (!/\.(wav|mp3)$/i.test(file.name) || !file.size || file.size>25*1024*1024) {
      $("file").value = "";
      showMessage("uploadError",t("Select a WAV or MP3 file up to 25 MiB."));
      return;
    }
    load(editor,file);
  };

  function endRecording(s) {
    const capture = s.mic;
    if (!capture) return;
    s.mic = null;
    clearInterval(capture.clock);
    if (capture.recorder?.state==="recording") capture.recorder.stop();
    capture.stream?.getTracks().forEach(track=>track.stop());
    mic.classList.remove("recording");
    mic.querySelector("span").textContent = t("Record");
    showMessage("recordStatus");
    controls(s);
  }
  mic.onclick = async () => {
    const s = editor;
    if (s.mic) {
      if (s.mic.recorder?.state==="recording") s.mic.recorder.stop();
      return;
    }
    stopAudio();
    const capture = s.mic = {};
    controls(s);
    showMessage("uploadError");
    showMessage("recordStatus",t("Allow microphone access in your browser."));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}});
      if (!active(s) || s.mic!==capture) {
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      capture.stream = stream;
      const recorder = capture.recorder = new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => {
        if (s.mic!==capture) return;
        endRecording(s);
        showMessage("uploadError",t(micError));
      };
      recorder.onstop = () => {
        if (s.mic!==capture) return;
        endRecording(s);
        $("file").value = "";
        load(s,new Blob(chunks,{type:recorder.mimeType}));
      };
      recorder.start();
      controls(s);
      mic.classList.add("recording");
      mic.querySelector("span").textContent = t("Stop recording");
      const stamp = performance.now();
      const tick = () => {
        const elapsed = (performance.now()-stamp)/1000;
        showMessage("recordStatus",t("Recording")+" · "+duration(elapsed)+" / 1:00");
        if (elapsed>=60 && recorder.state==="recording") recorder.stop();
      };
      capture.clock = setInterval(tick,250);
      tick();
    } catch {
      if (!active(s)) return;
      endRecording(s);
      showMessage("uploadError",t(micError));
    }
  };

  $("asr").onclick = async () => {
    const s = editor;
    if (!s.audio || s.request || saving) return;
    if (transcript.value.trim() && !window.confirm(t("Replace the current transcript?"))) return;
    s.request = new AbortController();
    controls(s);
    showMessage("uploadError");
    $("asrHint").textContent = t("Transcribing locally … The first run may take longer.");
    try {
      const reply = await api("/api/transcribe","POST",selection(s),s.request.signal);
      if (!active(s)) return;
      transcript.value = reply.transcript;
      $("asrHint").textContent = t("Check the transcript before saving.");
      if (transcript.value.length>transcript.maxLength)
        showMessage("uploadError",t("Transcript must be 1 to 1200 characters long."));
      transcript.focus();
    } catch (error) {
      if (!active(s)) return;
      showMessage("uploadError",error.message);
      $("asrHint").textContent = t("You can also type the transcript manually.");
    } finally {
      if (active(s)) {
        s.request = null;
        controls(s);
        refresh();
      }
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    const s = editor;
    if (saving || s.request || s.mic || s.loading) return;
    const name = $("name").value.trim(), words = transcript.value.trim();
    if (!name || !words) return showMessage("uploadError",t("Enter a voice name and the exact transcript."));
    if (!s.audio && !s.item) return showMessage("uploadError",t("Choose a file or record a voice first."));
    const clip = s.audio && selection(s);
    let body = {name,transcript:words};
    if (clip && clip!==s.original) {
      if (s.item && !window.confirm(t("Only the selected audio will replace the previous reference. Continue?"))) return;
      body = new FormData();
      body.set("name",name);
      body.set("transcript",words);
      body.set("file",clip,"reference.wav");
    }
    showMessage("uploadError");
    saving = true;
    controls(s);
    try {
      const item = await api("/api/voices"+(s.item ? "/"+s.item.id : ""),"POST",body);
      preview.removeAttribute("src");
      preview.load();
      state.voices = [item,...state.voices.filter(v=>v.id!==item.id)];
      renderVoices(item.id);
      dialog.close();
      input.focus();
      await refresh();
    } catch (error) {
      showMessage("uploadError",error.message);
    } finally {
      saving = false;
      if (active(s)) controls(s);
    }
  };

  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => {
    if (!editor) return;
    endRecording(editor);
    clearTimeout(editor.timer);
    editor.request?.abort();
    clearSample();
    form.reset();
    editor = null;
  };
  window.addEventListener("pagehide",()=>{ if (editor) endRecording(editor); });

  return item => {
    if (saving || (generating && item) || previewOnly) return;
    $("library").close();
    stopAudio();
    form.reset();
    showMessage("uploadError");
    showMessage("recordStatus");
    $("voiceTrim").hidden = true;
    $("upload-title").textContent = item ? t("Edit voice") : t("Add a voice");
    $("asrHint").textContent = t(idleHint);
    $("name").value = item?.name || "";
    transcript.value = item?.transcript || "";
    editor = {item};
    controls(editor);
    dialog.showModal();
    dialog.scrollTop = 0;
    if (item) load(editor,null,true);
  };
})();
