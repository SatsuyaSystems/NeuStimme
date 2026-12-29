"use strict";

// The textarea uses UTF-16 indices, while the queue counts Unicode code points
// in the trimmed script. Keep the conversions at the history and API boundaries.
const SpeechRanges = (() => {
  function trim(text, start, end) {
    const selection = text.slice(start, end);
    const left = start + selection.length - selection.trimStart().length;
    return {start:left, end:left + selection.trim().length};
  }

  function insideWord(text, edge) {
    return /[\p{L}\p{N}_]$/u.test(text.slice(0,edge)) && /^[\p{L}\p{N}_]/u.test(text.slice(edge));
  }

  function error(text, {start,end}, others) {
    if (!/[\p{L}\p{N}]/u.test(text.slice(start,end).replace(/\[[^\]\n]*\]/g, "")))
      return "Select a passage of spoken text.";
    for (const edge of [start,end]) {
      const inTag = [...text.matchAll(/\[[^\]\n]*\]/g)].some(m => m.index < edge && edge < m.index+m[0].length);
      if (insideWord(text,edge) || inTag) return "Select whole words and keep voice tags together.";
    }
    if (others.some(row => row.start < end && row.end > start))
      return "Sections cannot overlap. Click an existing section to edit it.";
    if (others.length >= 24) return "Use up to 24 emotion sections.";
    return "";
  }

  // Preserve ranges before and after the edit, and stretch a range edited
  // inside its boundaries. A complete replacement clears its old emotion.
  function rebase(before, after, rows) {
    if (before === after || !rows.length) return rows;
    let left = 0, right = before.length;
    const shift = after.length - before.length;
    while (left < Math.min(before.length,after.length) && before[left] === after[left]) left++;
    while (right > left && right+shift > left && before[right-1] === after[right+shift-1]) right--;
    const result = [];
    for (let {start,end,emotion} of rows) {
      if (start >= right) {
        start += shift;
        end += shift;
        if (start === right+shift && insideWord(after,start)) start = left;
      } else if (end > left) {
        if (start >= left && end <= right) continue;
        if (start > left) start = right + shift;
        end = end >= right ? end+shift : left;
      } else if (end === left && insideWord(after,end)) {
        end = right + shift;
      }
      const range = trim(after,start,end);
      if (!error(after,range,result)) result.push({...range,emotion});
    }
    return result;
  }

  function encode(text, rows) {
    const offset = text.length - text.trimStart().length;
    const index = pos => Array.from(text.slice(offset,pos)).length;
    return rows.map(({start,end,emotion}) => ({start:index(start), end:index(end), emotion}));
  }

  function decode(text, rows, moods) {
    if (!Array.isArray(rows)) return [];
    const letters = Array.from(text.trim()), offset = text.length - text.trimStart().length;
    const index = pos => offset + letters.slice(0,pos).join("").length;
    const result = [];
    for (const row of rows) {
      if (!Number.isInteger(row?.start) || !Number.isInteger(row.end) || row.start < 0 ||
          row.start >= row.end || row.end > letters.length || !Object.hasOwn(moods,row.emotion)) continue;
      const range = trim(text,index(row.start),index(row.end));
      if (!error(text,range,result)) result.push({...range,emotion:row.emotion});
    }
    return result.sort((a,b) => a.start-b.start);
  }
  return {trim,error,rebase,encode,decode};
})();
if (typeof module !== "undefined") module.exports = SpeechRanges;

const speechEditor = typeof document === "undefined" ? null : (() => {
  const section = $("sectionEditor"), script = $("sectionScript"), mood = $("sectionMood");
  const list = $("speechSections");
  let previous = input.value, rows = [], edited;
  for (const [id,label] of Object.entries(moods)) mood.add(makeOption(id,label));

  function draw() {
    $("editSections").disabled = !input.value.trim();
    list.replaceChildren();
    list.hidden = !rows.length;
    rows.forEach((range,index) => {
      const button = document.createElement("button"), sample = document.createElement("span");
      button.type = "button";
      button.title = input.value.slice(range.start,range.end);
      sample.textContent = button.title;
      button.append((index+1)+" · "+moods[range.emotion],sample);
      button.onclick = () => open(range);
      list.append(button);
    });
  }

  function open(range) {
    const {start,end} = range || SpeechRanges.trim(input.value,input.selectionStart,input.selectionEnd);
    edited = range || rows.find(row => row.start === start && row.end === end);
    script.value = input.value;
    mood.value = edited?.emotion ?? emotion.value;
    $("removeSection").hidden = !edited;
    showMessage("sectionError");
    section.showModal();
    script.focus();
    script.setSelectionRange(start,end);
    script.scrollTop = input.scrollTop;
  }

  $("editSections").onclick = () => open();
  $("removeSection").onclick = () => {
    rows = rows.filter(row => row !== edited);
    draw();
    section.close();
  };
  $("sectionForm").onsubmit = event => {
    event.preventDefault();
    const range = SpeechRanges.trim(script.value,script.selectionStart,script.selectionEnd);
    const others = rows.filter(row => row !== edited);
    const error = SpeechRanges.error(script.value,range,others);
    if (error) return showMessage("sectionError",t(error));
    rows = [...others,{...range,emotion:mood.value}].sort((a,b) => a.start-b.start);
    draw();
    section.close();
    input.focus();
    input.setSelectionRange(range.end,range.end);
  };

  function restore(ranges) {
    previous = input.value;
    rows = SpeechRanges.decode(previous,ranges,moods);
    draw();
  }
  function modified() {
    rows = SpeechRanges.rebase(previous,input.value,rows);
    previous = input.value;
    draw();
  }
  function ranges() {
    return SpeechRanges.encode(input.value,rows);
  }
  try {
    const saved = sessionStorage.getItem("neustimme.switchMoods");
    sessionStorage.removeItem("neustimme.switchMoods");
    if (saved) restore(JSON.parse(saved));
  } catch {}

  const dictionary = $("speechDictionary"), word = $("dictionaryWord"), say = $("dictionarySay");
  const save = $("dictionarySave"), cancel = $("dictionaryCancel"), status = $("dictionaryStatus");
  const path = "/api/pronunciations";
  let data, editing = -1, busy = false;

  function editEntry(index) {
    editing = index;
    word.value = data?.entries[index]?.word ?? "";
    say.value = data?.entries[index]?.say ?? "";
    cancel.hidden = index < 0;
    save.textContent = t(index < 0 ? "Save" : "Save changes");
    showMessage("dictionaryError");
  }

  function drawDictionary() {
    const entries = $("dictionaryEntries");
    entries.replaceChildren();
    word.disabled = say.disabled = save.disabled = cancel.disabled = busy || previewOnly || !data;
    if (!data) return;
    data.entries.forEach((entry,index) => {
      const row = document.createElement("div"), text = document.createElement("span");
      const edit = document.createElement("button"), remove = document.createElement("button");
      text.textContent = entry.word+" → "+entry.say;
      edit.className = "link";
      remove.className = "link remove";
      edit.type = remove.type = "button";
      edit.disabled = remove.disabled = busy || previewOnly;
      edit.textContent = t("Edit");
      remove.textContent = t("Delete");
      edit.setAttribute("aria-label",t("Edit {name}").replace("{name}",entry.word));
      remove.setAttribute("aria-label",t("Delete {name}").replace("{name}",entry.word));
      edit.onclick = () => { editEntry(index); word.focus(); };
      remove.onclick = () => {
        if (window.confirm(t("Delete the pronunciation for “{word}”?").replace("{word}",entry.word)))
          update(data.entries.filter((_,i) => i !== index));
      };
      row.append(text,edit,remove);
      entries.append(row);
    });
  }

  async function update(entries) {
    if (busy) return;
    busy = true;
    showMessage("dictionaryError");
    status.textContent = t(entries ? "Saving …" : "Loading …");
    drawDictionary();
    try {
      data = entries ? await api(path,"POST",{revision:data.revision,entries}) : await api(path);
      editEntry(-1);
      status.textContent = (entries ? t("Saved locally")+" · " : "")+data.entries.length+" / 200";
    } catch (error) {
      status.textContent = "";
      showMessage("dictionaryError",error.message);
    } finally {
      busy = false;
      drawDictionary();
      if (dictionary.open && data) word.focus();
    }
  }

  function openDictionary() {
    dictionary.showModal();
    if (busy) return;
    data = null;
    editEntry(-1);
    update();
  }
  $("openDictionary").onclick = openDictionary;
  cancel.onclick = () => { editEntry(-1); word.focus(); };
  $("dictionaryForm").onsubmit = event => {
    event.preventDefault();
    if (!data || busy || previewOnly) return;
    const entries = [...data.entries];
    entries[editing < 0 ? entries.length : editing] = {word:word.value.trim(),say:say.value.trim()};
    update(entries);
  };
  return {restore,modified,ranges,openDictionary};
})();
