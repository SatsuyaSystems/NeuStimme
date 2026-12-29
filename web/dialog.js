"use strict";

(() => {
  const panel = $("dialogEditor"), studio = $("studio"), tab = $("openDialog");
  const home = document.querySelector("nav span.active"), maxLines = 50;
  const key = rememberedKey("dialogue");
  let draft, rows = [], working = false, stopRequested = false, activeLine = null;

  function element(tag, classes = "", text = "") {
    const node = document.createElement(tag);
    node.className = classes;
    node.textContent = text;
    return node;
  }
  function icon(id) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns,"svg"), use = document.createElementNS(ns,"use");
    use.setAttribute("href","#i-"+id);
    svg.setAttribute("aria-hidden","true");
    svg.append(use);
    return svg;
  }
  function button(label, type, image, action, onlyIcon = false) {
    const node = element("button",type,onlyIcon ? "" : t(label));
    node.type = "button";
    node.prepend(icon(image));
    if (onlyIcon) {
      node.title = t(label);
      node.setAttribute("aria-label",node.title);
    }
    node.onclick = action;
    return node;
  }
  function blank(id = "") {
    return {text:"",voice:id,emotion:"",pause_ms:400,clip:""};
  }
  function fresh() {
    const first = voice.value || state.voices[0]?.id || "";
    const second = state.voices.find(v=>v.id!==first)?.id || first;
    return {name:t("New dialogue"),lines:[blank(first),blank(second)]};
  }
  function load() {
    try {
      const data = JSON.parse(recalled("dialogue"));
      if (typeof data?.name === "string" && Array.isArray(data.lines) &&
          data.lines.length && data.lines.length <= maxLines && data.lines.every(line=>
            typeof line?.text === "string" && line.text.length<=1200 && typeof line.voice === "string" &&
            Object.hasOwn(moods,line.emotion) && Number.isInteger(line.pause_ms) &&
            line.pause_ms>=0 && line.pause_ms<=5000)) return data;
    } catch {}
    return fresh();
  }
  function save() {
    try {
      localStorage.setItem(key,JSON.stringify(draft));
      saved.textContent = t("Draft saved in this browser");
    } catch {
      saved.textContent = t("This browser cannot save the draft.");
    }
  }

  const editor = element("div","panel");
  const head = element("div","row");
  const title = element("h1","",t("Dialogue editor"));
  title.prepend(icon("list"));
  const back = button("Back to studio","link","back",()=>open(false));
  head.append(title,back);
  const details = element("div","dlg-details");
  const name = element("input");
  name.maxLength = 80;
  name.placeholder = t("Dialogue name");
  name.setAttribute("aria-label",name.placeholder);
  name.oninput = () => { draft.name = name.value; changed(); };
  const saved = element("span","meta");
  const reset = button("New dialogue","link subtle","reset",()=>{
    if (!window.confirm(t("Start a new dialogue? This clears the draft. Recordings stay in history."))) return;
    draft = fresh();
    draw();
    changed();
    name.select();
  });
  details.append(name,saved,reset);
  const list = element("div","dlg-lines");
  const randomHint = element("p","meta",t("Each random voice is different. Choose a saved voice for a recurring speaker."));
  const add = button("Add line","outline","add",()=>{
    if (draft.lines.length>=maxLines) return;
    draft.lines.push(blank(draft.lines.at(-2)?.voice ?? draft.lines[0].voice));
    draw();
    changed();
    rows.at(-1).text.focus();
  });
  const footer = element("div","dlg-actions");
  const estimate = element("span","meta");
  const all = button("Generate dialogue","primary","voice",()=>generate());
  const stop = button("Stop after this line","link","pause",()=>{
    stopRequested = true;
    stop.disabled = true;
    status.textContent = t("Stopping after this line …");
  });
  const status = element("p","meta");
  status.setAttribute("role","status");
  const error = element("p","error");
  error.setAttribute("role","alert");
  error.hidden = true;
  footer.append(add,estimate,stop,all);
  editor.append(head,details,element("p","meta",t("Only new or edited lines use the current studio settings. Changing pauses keeps the recordings.")),
    randomHint,list,footer,status,error);
  panel.append(editor);

  function changed() {
    error.hidden = true;
    status.textContent = "";
    save();
    update();
  }
  function cached(line) {
    return state.clips.find(c=>c.id===line.clip && c.text===line.text.trim() &&
      c.voice_id===line.voice && c.emotion===line.emotion);
  }
  function missing(line) {
    return !!line.voice && !state.voices.some(v=>v.id===line.voice);
  }
  function move(i,delta) {
    const lines = draft.lines;
    [lines[i],lines[i+delta]] = [lines[i+delta],lines[i]];
    draw();
    changed();
    rows[i+delta].text.focus();
  }
  function rowFor(line,i) {
    const row = element("fieldset","dlg-line");
    const number = t("Line")+" "+(i+1);
    row.setAttribute("aria-label",number);
    const order = element("div","dlg-order");
    const up = button("Move up","icon dlg-up","down",()=>move(i,-1),true);
    const down = button("Move down","icon","down",()=>move(i,1),true);
    up.disabled = !i;
    down.disabled = i===draft.lines.length-1;
    const remove = button("Remove line","icon dlg-remove","trash",()=>{
      if (line.text && !window.confirm(t("Remove this line from the draft?"))) return;
      draft.lines.splice(i,1);
      draw();
      changed();
    },true);
    remove.disabled = draft.lines.length===1;
    order.append(element("b","",String(i+1).padStart(2,"0")),up,down,remove);
    const speaker = element("select");
    speaker.setAttribute("aria-label",t("Voice"));
    speaker.onchange = () => { line.voice = speaker.value; changed(); };
    const mood = element("select");
    mood.setAttribute("aria-label",t("Emotion"));
    for (const [value,label] of Object.entries(moods)) mood.add(makeOption(value,label));
    mood.value = line.emotion;
    mood.onchange = () => { line.emotion = mood.value; changed(); };
    const text = element("textarea");
    text.rows = 2;
    text.maxLength = 1200;
    text.placeholder = t("What should this voice say?");
    text.setAttribute("aria-label",number);
    text.value = line.text;
    text.oninput = () => { line.text = text.value; changed(); };
    const delay = element("label","dlg-delay",t("Pause after line"));
    const pause = element("input"), seconds = element("output");
    pause.type = "range";
    pause.min = 0;
    pause.max = 5000;
    pause.step = 50;
    pause.value = line.pause_ms;
    pause.setAttribute("aria-label",t("Pause after line"));
    function showPause() {
      seconds.textContent = decimal(line.pause_ms/1000,2)+" s";
      pause.setAttribute("aria-valuetext",seconds.textContent);
    }
    showPause();
    pause.oninput = () => { line.pause_ms = +pause.value; showPause(); changed(); };
    delay.append(pause,seconds);
    delay.hidden = down.disabled;
    const tools = element("div","dlg-tools");
    const run = button("Generate line","outline","voice",()=>generate(line));
    const listen = button("Play","round","play",()=>playItem(cached(line)),true);
    const length = element("span","meta");
    tools.append(length,listen,run);
    const options = element("div","dlg-options");
    options.append(speaker,mood,order);
    const bottom = element("div","dlg-bottom");
    bottom.append(delay,tools);
    row.append(options,text,bottom);
    list.append(row);
    return {line,row,speaker,text,run,listen,length};
  }
  function draw() {
    name.value = draft.name;
    list.replaceChildren();
    rows = draft.lines.map(rowFor);
    update();
  }
  function update() {
    if (!draft) return;
    const voices = JSON.stringify(state.voices.map(v=>[v.id,v.name]));
    let count = 0;
    for (const r of rows) {
      const {line,speaker} = r;
      const lost = missing(line);
      if (r.voices !== voices) {
        speaker.replaceChildren(makeOption("",t("Random voice")), ...state.voices.map(v=>makeOption(v.id,v.name)));
        if (lost) speaker.add(makeOption(line.voice,t("Voice removed")));
        speaker.value = line.voice;
        r.voices = voices;
      }
      speaker.classList.toggle("dlg-missing",lost);
      r.row.disabled = working;
      r.row.classList.toggle("dlg-current",line===activeLine);
      const clip = cached(line);
      if (clip) count++;
      r.run.disabled = !state.ready || previewOnly || lost || !line.text.trim();
      r.run.lastChild.textContent = line===activeLine ? t("Generating …") : clip ? t("Regenerate") : t("Generate line");
      r.listen.disabled = !clip;
      r.length.textContent = clip ? duration(Math.max(1,Math.round(clip.seconds))) : "";
      setPlaying(r.listen,!!clip && current?.id===clip.id && !track.paused);
    }
    randomHint.hidden = draft.lines.every(line=>line.voice);
    estimate.textContent = t("Lines ready")+" · "+count+" / "+rows.length;
    name.disabled = reset.disabled = working;
    add.disabled = working || rows.length===maxLines;
    all.disabled = working || previewOnly || (!state.ready && count<rows.length);
    all.lastChild.textContent = count===rows.length ? t("Combine as WAV") : t("Generate dialogue");
  }

  async function generate(single) {
    if (working || previewOnly) return;
    error.hidden = true;
    status.textContent = "";
    function fail(message,field) {
      error.textContent = message;
      error.hidden = false;
      field?.focus();
    }
    if (!single && !draft.name.trim()) return fail(t("Enter a dialogue name."),name);
    const pending = single ? [single] : draft.lines.filter(line=>!cached(line));
    for (const line of pending) {
      const r = rows.find(row=>row.line===line);
      if (!line.text.trim()) return fail(t("Please enter some text."),r.text);
      if (missing(line)) return fail(t("This voice is no longer available. Choose another voice."),r.speaker);
    }
    const options = {model:chosenModel,mode:mode.value,playback:playback==="live"?"turbo":playback,settings:{...settings}};
    working = true;
    stopRequested = false;
    stop.hidden = !!single || !pending.length;
    stop.disabled = false;
    update();
    try {
      let result;
      for (const line of pending) {
        activeLine = line;
        status.textContent = t("Line")+" "+(draft.lines.indexOf(line)+1)+" / "+draft.lines.length+" · "+t("Generating …");
        update();
        result = await enqueueSpeech({...options,text:line.text.trim(),voice:line.voice,emotion:line.emotion});
        line.clip = result.id;
        save();
        if (stopRequested) {
          status.textContent = t("Stopped. Finished lines are saved.");
          return;
        }
      }
      if (!single) {
        activeLine = null;
        stop.hidden = true;
        status.textContent = t("Combining lines …");
        update();
        result = await api("/api/dialog","POST",{
          name:draft.name.trim(),
          lines:draft.lines.map((line,i)=>({clip:line.clip,pause_ms:i===draft.lines.length-1?0:line.pause_ms}))
        });
      }
      await refresh();
      selectTrack(result);
      status.textContent = single ? "" : t("Dialogue ready");
      if (!single && !panel.hidden) $("player").scrollIntoView({block:"nearest"});
    } catch (e) {
      status.textContent = "";
      fail(e.message);
    } finally {
      working = false;
      activeLine = null;
      stop.hidden = true;
      update();
    }
  }

  function open(on) {
    if (on && !draft) {
      draft = load();
      draw();
      save();
    }
    studio.hidden = on;
    panel.hidden = !on;
    (on ? panel : studio).append($("player"));
    tab.setAttribute("aria-pressed",String(on));
    if (home) {
      home.tabIndex = on ? 0 : -1;
      home.setAttribute("role",on ? "button":"presentation");
    }
    try {sessionStorage.setItem(key,on?"open":"closed");} catch {}
    if (on) update();
  }
  tab.onclick = () => open(panel.hidden);
  tab.setAttribute("aria-controls",panel.id);
  tab.setAttribute("aria-pressed","false");
  if (home) {
    home.onclick = () => { if (!panel.hidden) open(false); };
    home.onkeydown = e => {
      if (!panel.hidden && ["Enter"," "].includes(e.key)) { e.preventDefault(); open(false); }
    };
  }
  stop.hidden = true;
  $("clips").addEventListener("click",event=>{
    if (!panel.hidden && event.target.closest(".restore")) open(false);
  },true);
  document.addEventListener("studio-state",update);
  for (const event of ["play","pause","ended"]) track.addEventListener(event,update);
  try { if (sessionStorage.getItem(key)==="open") open(true); } catch {}
})();
