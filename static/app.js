(() => {
  "use strict";

  const byId = id => document.getElementById(id);
  const all = selector => document.querySelectorAll(selector);
  const editor = byId("textEditor");
  const preview = byId("previewImg");
  const drawer = byId("historyDrawer");
  const language = byId("languageSelect");
  const saveToggle = byId("saveToggle");
  const uploadLimit = Number(document.querySelector("main").dataset.uploadMb);
  const items = [];
  let active = null;
  let zoom = 1;
  let showLines = false;
  let scanQueue = Promise.resolve();
  let toastTimer, copyTimer, historyTimer;
  let historyRequest;

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function iconButton(icon, label, action) {
    const button = node("button", "icon quiet");
    button.title = label;
    button.setAttribute("aria-label", label);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#" + icon);
    svg.setAttribute("aria-hidden", "true");
    svg.append(use);
    button.append(svg);
    button.addEventListener("click", action);
    return button;
  }

  function toast(message) {
    clearTimeout(toastTimer);
    const el = byId("toast");
    (document.querySelector("dialog[open]") || document.body).append(el);
    el.textContent = message;
    el.classList.add("show");
    toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
  }

  function preference(key, value) {
    try {
      if (value !== undefined) localStorage.setItem("pictext_" + key, value);
      return localStorage.getItem("pictext_" + key);
    } catch {
      return null; // Storage can be disabled by the browser.
    }
  }

  function setTheme(dark) {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    byId("themeIcon").setAttribute("href", dark ? "#sun" : "#moon");
    byId("themeBtn").setAttribute("aria-pressed", dark);
  }

  function setSize(size) {
    document.documentElement.dataset.fontScale = size;
    all("[data-scale]").forEach(btn => btn.setAttribute("aria-pressed", btn.dataset.scale === size));
  }

  const theme = preference("theme");
  setTheme(theme ? theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
  setSize(preference("font_scale") || "normal");
  byId("contrastToggle").checked = preference("outdoor_contrast") === "1";
  document.documentElement.classList.toggle("contrast", byId("contrastToggle").checked);
  byId("themeBtn").onclick = () => {
    setTheme(document.documentElement.dataset.theme !== "dark");
    preference("theme", document.documentElement.dataset.theme);
  };
  all("[data-scale]").forEach(btn => btn.onclick = () => {
    setSize(btn.dataset.scale);
    preference("font_scale", btn.dataset.scale);
  });
  byId("contrastToggle").onchange = event => {
    const enabled = event.target.checked;
    document.documentElement.classList.toggle("contrast", enabled);
    preference("outdoor_contrast", enabled ? "1" : "0");
  };
  byId("helpBtn").onclick = () => byId("helpDialog").showModal();
  byId("settingsBtn").onclick = () => byId("settingsDialog").showModal();
  all("[data-close]").forEach(button => button.onclick = () => button.closest("dialog").close());
  all("dialog").forEach(dialog => dialog.onclick = event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });

  async function loadOptions() {
    try {
      const health = await PicTextOCR.request("/api/health");
      const browserOCR = health.ocr_backend === "tesseract.js";
      for (const select of [language, byId("scanLanguage")]) {
        select.replaceChildren();
        if (!browserOCR) select.add(new Option("System default", "auto"));
        for (const lang of health.languages) select.add(new Option(lang.name, lang.tag));
      }
      language.value = preference("language") || language.options[0].value;
      if (!language.value) language.selectedIndex = 0;
      if (!health.db_connected) {
        byId("serviceNotice").textContent = "History is unavailable. You can still scan, copy and download text.";
        saveToggle.checked = false;
        saveToggle.disabled = true;
        byId("serviceNotice").hidden = false;
      }
      if (active) render();
    } catch {
      byId("serviceNotice").textContent = "Could not connect to the scanner. Check your connection and try again.";
      byId("serviceNotice").hidden = false;
    }
  }
  saveToggle.checked = preference("save") !== "0";
  saveToggle.onchange = () => preference("save", saveToggle.checked ? "1" : "0");
  language.onchange = () => preference("language", language.value);
  if (/Mac|iPhone|iPad/.test(navigator.platform)) document.querySelector("kbd").textContent = "⌘ V";
  loadOptions();

  // Maintain independent write queues so a delayed edit cannot overwrite a later
  // one, cancel a save for another image, or race a rescan.
  function setSaveStatus(item) {
    if (item !== active) return;
    byId("saveStatus").textContent = item.busy ? item.progress :
      item.saveError ? "Not saved" : item.dirty ? "Saving…" :
      item.dbId ? "Saved" : item.result ? "Not in history" : "";
  }

  async function flushEdits(item) {
    clearTimeout(item.saveTimer);
    if (item.writing) return item.writing;
    if (!item.dbId || !item.dirty || item.saveError) return;
    item.writing = (async () => {
      while (item.dirty && !item.removed) {
        const text = item.edited;
        try {
          await PicTextOCR.request(`/api/history/${item.dbId}?compact=1`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ edited_text: text }),
            keepalive: text.length < 15000,
          });
          item.dirty = item.edited !== text;
        } catch {
          item.saveError = "Changes could not be saved. Retry or download a copy.";
          break;
        }
      }
    })();
    await item.writing;
    item.writing = null;
    if (item.saveError) renderQueue();
    if (item === active) {
      setSaveStatus(item);
      showWarning(item);
    }
  }

  function edit(text) {
    if (!active || active.busy || !active.result) return;
    active.edited = text;
    if (active.dbId && !active.resultUnsaved) {
      const item = active;
      item.dirty = true;
      item.saveError = "";
      clearTimeout(item.saveTimer);
      item.saveTimer = setTimeout(() => flushEdits(item), 400);
    }
    showWarning(active);
    updateStats();
    findMatches();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) items.forEach(flushEdits);
  });
  window.addEventListener("beforeunload", event => {
    if (items.some(item => item.dirty || item.resultUnsaved ||
        (!item.dbId && item.edited !== item.result?.text && item.edited))) {
      event.preventDefault();
      event.returnValue = true;
    }
  });

  function selectItem(item) {
    if (active && active !== item) flushEdits(active);
    active = item;
    zoom = 1;
    showLines = false;
    byId("searchInput").value = "";
    editor.scrollTop = 0;
    resetCopyLabel();
    render();
    byId("queueList").querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function dispose(item) {
    item.removed = true;
    clearTimeout(item.saveTimer);
    item.controller?.abort();
    if (item.url) URL.revokeObjectURL(item.url);
  }

  async function closeItems(closing) {
    const index = items.indexOf(active);
    await Promise.all(closing.map(flushEdits));
    if (closing.some(item => item.dirty || item.resultUnsaved ||
        (!item.dbId && item.edited && item.edited !== item.result?.text)) &&
        !confirm("Close without saving your changes? Download a copy first if you need it.")) return;
    for (const item of closing) {
      if (!items.includes(item)) continue;
      dispose(item);
      items.splice(items.indexOf(item), 1);
    }
    if (!items.length) PicTextOCR.release();
    if (closing.includes(active)) selectItem(items[Math.min(index, items.length - 1)] || null);
    else render();
  }

  function queueScan(item, changes = {}) {
    if (item.busy || item.removed) return;
    const options = {
      mode: item.mode, rotate: item.rotate, language: item.language, page: item.page, ...changes,
    };
    item.pendingOptions = options;
    item.busy = true;
    item.error = "";
    item.progress = "Waiting…";
    item.controller = new AbortController();
    const signal = item.controller.signal;
    const progress = message => {
      item.progress = message;
      if (item === active) {
        byId("progress").textContent = message;
        setSaveStatus(item);
      }
    };

    scanQueue = scanQueue.then(async () => {
      if (item.removed) return;
      try {
        await flushEdits(item);
        if (item.dirty || item.removed) return;
        const data = await PicTextOCR.scan(item, options, progress, signal);
        if (item.removed) return;
        item.result = data;
        item.dbId = data.id || item.dbId;
        item.resultUnsaved = item.save && data.saved === false;
        item.edited = data.edited_text ?? data.text ?? "";
        item.mode = data.mode;
        item.page = data.page;
        item.rotate = data.rotate;
        item.language = options.language;
        if (item.url) URL.revokeObjectURL(item.url);
        item.url = "";
        if (item.dbId && !item.resultUnsaved) item.file = null;
        if (item === active) zoom = 1;
        if (drawer.open) loadHistory();
      } catch (error) {
        if (!signal.aborted) item.error = error.message || "Scan failed. Please retry.";
      } finally {
        item.busy = false;
        if (!item.removed) render();
      }
    });
  }

  function rescan(changes) {
    if (!active || active.busy) return;
    if (active.result && active.edited !== active.result.text &&
        !confirm("Scanning again replaces your edits with newly extracted text. Continue?")) {
      render();
      return;
    }
    queueScan(active, changes);
    render();
  }

  function addFiles(fileList, sample = false) {
    const batch = [];
    const skipped = [];
    for (const file of fileList) {
      if (!file.size || file.size > uploadLimit * 1024 * 1024) {
        skipped.push(`Choose a nonempty picture up to ${uploadLimit} MB.`);
        continue;
      }
      if (!file.type.startsWith("image/") && !/\.(avif|heic|heif|webp|tiff?|png|jpe?g|bmp|gif|ico|tga|ppm|svg)$/i.test(file.name)) {
        skipped.push("Choose an image file, such as a JPG, PNG or HEIC.");
        continue;
      }
      const item = {
        file, name: file.name || "image.png", url: URL.createObjectURL(file),
        dbId: null, save: !sample && saveToggle.checked, result: null, edited: "",
        language: sample && language.querySelector('[value="eng"]') ? "eng" : language.value,
        page: 0, rotate: 0, mode: "auto",
      };
      items.push(item);
      batch.push(item);
      queueScan(item);
    }
    if (skipped.length) toast(skipped[0]);
    if (batch.length) {
      selectItem(batch[0]);
      window.scrollTo(0, 0);
    }
  }

  for (const id of ["fileInput", "cameraInput"]) {
    byId(id).onchange = event => {
      addFiles(event.target.files);
      event.target.value = "";
    };
  }
  all("[data-browse]").forEach(button => button.onclick = () => byId("fileInput").click());
  all("[data-camera]").forEach(button => button.onclick = () => byId("cameraInput").click());
  byId("dropzone").onclick = event => {
    if (!event.target.closest("button")) byId("fileInput").click();
  };
  all("[data-sample]").forEach(button => button.onclick = async () => {
    try {
      button.disabled = true;
      const response = await fetch(button.querySelector("img").src);
      if (!response.ok) throw new Error();
      const file = new File([await response.blob()], button.dataset.sample + ".svg", { type: "image/svg+xml" });
      addFiles([file], true);
    } catch {
      toast("Sample could not be opened. Check your connection.");
    } finally {
      button.disabled = false;
    }
  });

  all("[data-paste]").forEach(button => button.onclick = async () => {
    try {
      const files = [];
      for (const entry of await navigator.clipboard.read()) {
        const type = entry.types.find(type => type.startsWith("image/"));
        if (type) files.push(new File([await entry.getType(type)], "clipboard." + type.split("/")[1], { type }));
      }
      if (files.length) addFiles(files);
      else toast("Copy a picture to the clipboard first.");
    } catch {
      toast("Clipboard access is unavailable. Use your device’s paste shortcut or choose a picture.");
    }
  });
  window.addEventListener("paste", event => {
    if (document.querySelector("dialog[open]")) return;
    const files = [...event.clipboardData.files].filter(file => file.type.startsWith("image/"));
    if (files.length) {
      event.preventDefault();
      addFiles(files);
    }
  });
  let dragDepth = 0;
  const overlay = byId("globalDropOverlay");
  const isFileDrag = event => event.dataTransfer?.types.includes("Files");
  window.addEventListener("dragenter", event => {
    if (!isFileDrag(event) || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    dragDepth++;
    overlay.hidden = false;
  });
  window.addEventListener("dragover", event => {
    if (isFileDrag(event)) event.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) overlay.hidden = true;
  });
  window.addEventListener("drop", event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    if (!document.querySelector("dialog[open]")) addFiles(event.dataTransfer.files);
  });

  function imageSource(item) {
    return item.result?.preview_url || item.result?.preview_data_url || item.url;
  }

  function renderQueue() {
    const list = byId("queueList");
    list.replaceChildren();
    for (const item of items) {
      const card = node("div", "queue-item" + (item === active ? " active" : ""));
      const select = node("button");
      select.title = item.name;
      select.setAttribute("aria-pressed", item === active);
      select.onclick = () => selectItem(item);
      const thumb = node("img");
      thumb.alt = "";
      thumb.onerror = () => { thumb.onerror = null; thumb.src = document.querySelector(".brand img").src; };
      thumb.src = imageSource(item);
      const copy = node("span", "truncate", item.name);
      const count = item.result?.lines?.length || 0;
      copy.append(node("small", "", item.busy ? "Scanning…" : item.error ? "Scan failed" :
        item.saveError || item.resultUnsaved ? "Not saved" : `${count} line${count === 1 ? "" : "s"}`));
      select.append(thumb, copy);
      card.append(select, iconButton("close", "Close " + item.name, () => closeItems([item])));
      list.append(card);
    }
    byId("copyAllQueueBtn").hidden = items.length < 2;
    byId("copyAllQueueBtn").disabled = items.some(item => item.busy) || !items.some(item => item.edited);
  }

  function setZoom(value) {
    zoom = Math.min(4, Math.max(0.5, value));
    const stage = byId("imageStage");
    if (!preview.naturalWidth || !stage.clientWidth) return;
    const fit = Math.min((stage.clientWidth - 40) / preview.naturalWidth,
      (stage.clientHeight - 40) / preview.naturalHeight, 1);
    byId("canvasWrapper").style.width = Math.max(1, preview.naturalWidth * fit * zoom) + "px";
    byId("zoomOutBtn").disabled = zoom <= 0.5;
    byId("zoomInBtn").disabled = zoom >= 4;
  }
  new ResizeObserver(() => setZoom(zoom)).observe(byId("imageStage"));
  preview.onload = () => setZoom(zoom);
  preview.onerror = () => { preview.hidden = true; };
  byId("zoomOutBtn").onclick = () => setZoom(zoom - 0.25);
  byId("zoomInBtn").onclick = () => setZoom(zoom + 0.25);
  byId("zoomFitBtn").onclick = () => setZoom(1);

  function linkLine(el, index) {
    el.dataset.line = index;
    const highlight = enabled => all(`[data-line="${index}"]`).forEach(line => line.classList.toggle("highlighted", enabled));
    el.onmouseenter = () => highlight(true);
    el.onmouseleave = () => highlight(false);
  }

  function renderBoxes() {
    const container = byId("bboxOverlay");
    container.replaceChildren();
    const result = active?.result;
    if (!byId("overlayToggle").checked || !result || active.busy) return;
    result.lines.forEach(({ text, bbox }, i) => {
      if (!bbox?.w || !bbox.h) return;
      const box = node("button", "ocr-box");
      box.title = "Copy " + text;
      box.setAttribute("aria-label", box.title);
      box.onclick = () => copyText(text);
      linkLine(box, i);
      box.style.left = 100 * bbox.x / result.width + "%";
      box.style.top = 100 * bbox.y / result.height + "%";
      box.style.width = 100 * bbox.w / result.width + "%";
      box.style.height = 100 * bbox.h / result.height + "%";
      container.append(box);
    });
  }

  function renderLines(query) {
    const container = byId("linesContainer");
    container.replaceChildren();
    const original = active.result?.lines?.length && active.edited === active.result.text;
    const lines = original ? active.result.lines.map(line => line.text) : active.edited.split("\n");
    lines.forEach((line, i) => {
      if (!line.trim() || !line.toLowerCase().includes(query)) return;
      const card = node("div", "line-card");
      const span = node("span", "", line);
      span.dir = "auto";
      card.append(span, iconButton("copy", "Copy line " + (i + 1), () => copyText(line)));
      if (original) linkLine(card, i);
      container.append(card);
    });
    if (!container.childElementCount && query) container.textContent = "No lines match your search.";
  }

  function updateStats() {
    if (!active) return;
    const text = active.edited;
    const words = text.match(/\S+/g)?.length || 0;
    const lines = text ? text.split("\n").length : 0;
    byId("textStats").textContent = `${lines} line${lines === 1 ? "" : "s"} · ${words} word${words === 1 ? "" : "s"} · ${[...text].length} characters`;
    byId("copyAllBtn").disabled = byId("downloadTxtBtn").disabled = !text || active.busy;
    byId("copyAllQueueBtn").disabled = items.some(item => item.busy) || !items.some(item => item.edited);
    setSaveStatus(active);
  }

  function showWarning(item) {
    const empty = item.result && !item.busy && !item.result.text && !item.edited;
    const message = item.error || item.saveError ||
      (item.resultUnsaved ? "History could not save this scan. Copy or download the text before leaving." : "") ||
      (empty ? "No text found. Try Enhance, rotate the image or choose another language." : "");
    byId("scanWarning").hidden = !message;
    byId("warningText").textContent = message;
    byId("retryBtn").hidden = !item.error && !item.saveError;
  }

  function render() {
    byId("emptyState").hidden = Boolean(active);
    byId("workspace").hidden = !active;
    renderQueue();
    if (!active) {
      preview.removeAttribute("src");
      editor.value = "";
      byId("bboxOverlay").replaceChildren();
      byId("linesContainer").replaceChildren();
      return;
    }
    const item = active;
    const result = item.result;
    const src = imageSource(item);
    if (src && preview.getAttribute("src") !== src) {
      preview.hidden = false;
      preview.src = src;
    }
    byId("imageLoading").hidden = !item.busy;
    byId("progress").textContent = item.progress || "";
    byId("modeSelect").value = item.mode;
    const languageSelect = byId("scanLanguage");
    languageSelect.value = item.language;
    if (!languageSelect.value) languageSelect.selectedIndex = 0;
    const pages = result?.page_count || 1;
    byId("pageNav").hidden = pages === 1;
    byId("pageLabel").textContent = `${item.page + 1} / ${pages}`;
    byId("prevPageBtn").disabled = item.busy || !item.page;
    byId("nextPageBtn").disabled = item.busy || item.page + 1 >= pages;
    byId("imageMeta").textContent = result ?
      `${result.format} · ${result.width} × ${result.height} px · ${(result.duration_ms / 1000).toFixed(1)} s` : "";
    for (const id of ["rotateLeftBtn", "rotateRightBtn", "modeSelect", "scanLanguage"]) {
      byId(id).disabled = item.busy;
    }
    if (editor.value !== item.edited) editor.value = item.edited;
    editor.readOnly = item.busy || !result;
    byId("cleanup").disabled = editor.readOnly;
    byId("viewEditorBtn").setAttribute("aria-pressed", !showLines);
    byId("viewLinesBtn").setAttribute("aria-pressed", showLines);
    editor.hidden = showLines;
    byId("linesContainer").hidden = !showLines;
    showWarning(item);
    renderBoxes();
    setZoom(zoom);
    updateStats();
    findMatches();
  }

  let matchIndex = 0;
  function findMatches(step = 0) {
    if (!active) return;
    const query = byId("searchInput").value.trim().toLowerCase();
    const status = byId("matches");
    status.textContent = "";
    if (showLines) return renderLines(query);
    if (!query) return;
    const text = editor.value.toLowerCase();
    const matches = [];
    for (let i = text.indexOf(query); i !== -1; i = text.indexOf(query, i + query.length)) matches.push(i);
    if (!matches.length) {
      status.textContent = "No matches";
      return;
    }
    matchIndex = step ? (matchIndex + step + matches.length) % matches.length : 0;
    status.textContent = `${matchIndex + 1}/${matches.length}`;
    if (step) {
      const start = matches[matchIndex];
      editor.focus();
      editor.setSelectionRange(start, start + query.length);
      const lineHeight = parseFloat(getComputedStyle(editor).lineHeight);
      editor.scrollTop = (text.slice(0, start).split("\n").length - 1) * lineHeight - editor.clientHeight / 2;
    }
  }

  byId("searchInput").oninput = () => findMatches();
  byId("searchInput").onkeydown = event => {
    if (event.key === "Enter") {
      matchIndex = event.shiftKey ? 0 : -1;
      findMatches(event.shiftKey ? -1 : 1);
    }
  };
  editor.onkeydown = event => {
    if (event.key === "F3" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g")) {
      event.preventDefault();
      findMatches(event.shiftKey ? -1 : 1);
    }
  };
  editor.oninput = () => edit(editor.value);
  byId("viewEditorBtn").onclick = () => { showLines = false; render(); };
  byId("viewLinesBtn").onclick = () => { showLines = true; render(); };
  byId("monoToggle").onchange = event => {
    for (const el of [editor, byId("linesContainer")]) el.classList.toggle("mono", event.target.checked);
  };
  byId("cleanup").onchange = event => {
    const action = event.target.value;
    event.target.value = "";
    const text = active.edited;
    const clean = {
      join: () => text.trim().split(/\n\s*\n/).map(p => p.replace(/\s+/g, " ")).join("\n\n"),
      spaces: () => text.split("\n").map(line => line.trim().replace(/[ \t]+/g, " ")).join("\n"),
      blank: () => text.split("\n").filter(line => line.trim()).join("\n"),
      reset: () => active.result.text,
    };
    if (clean[action]) edit(clean[action]());
    render();
  };

  byId("overlayToggle").onchange = renderBoxes;
  byId("modeSelect").onchange = event => rescan({ mode: event.target.value });
  byId("scanLanguage").onchange = event => rescan({ language: event.target.value });
  byId("rotateLeftBtn").onclick = () => rescan({ rotate: (active.rotate + 270) % 360 });
  byId("rotateRightBtn").onclick = () => rescan({ rotate: (active.rotate + 90) % 360 });
  byId("prevPageBtn").onclick = () => rescan({ page: active.page - 1 });
  byId("nextPageBtn").onclick = () => rescan({ page: active.page + 1 });
  byId("retryBtn").onclick = async () => {
    if (active.saveError) {
      active.saveError = "";
      await flushEdits(active);
      render();
    } else rescan(active.pendingOptions);
  };
  byId("brandHomeBtn").onclick = byId("clearQueueBtn").onclick = () => closeItems([...items]);

  async function copyText(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const temp = node("textarea");
      const previous = document.activeElement;
      temp.value = text;
      temp.style.cssText = "position:fixed;opacity:0;inset:0";
      (document.querySelector("dialog[open]") || document.body).append(temp);
      temp.select();
      try {
        if (!document.execCommand("copy")) throw new Error();
      } catch {
        toast("Clipboard access is blocked. Select the text and use Copy.");
        return false;
      } finally {
        temp.remove();
        previous.focus();
      }
    }
    toast("Text copied");
    return true;
  }

  function resetCopyLabel() {
    clearTimeout(copyTimer);
    byId("copyAllLabel").textContent = "Copy text";
  }
  byId("copyAllBtn").onclick = async () => {
    if (await copyText(active.edited)) {
      resetCopyLabel();
      byId("copyAllLabel").textContent = "Copied!";
      copyTimer = setTimeout(resetCopyLabel, 1600);
    }
  };
  window.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "c" &&
        active && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      byId("copyAllBtn").click();
    }
  });
  byId("copyAllQueueBtn").onclick = () => copyText(items.filter(item => item.edited.trim())
    .map(item => `=== ${item.name} ===\n${item.edited.trim()}`).join("\n\n"));
  byId("downloadTxtBtn").onclick = () => {
    const link = node("a");
    link.href = URL.createObjectURL(new Blob([active.edited], { type: "text/plain;charset=utf-8" }));
    link.download = (active.name.replace(/\.[^.]+$/, "") || "extracted-text") + ".txt";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  async function openRecord(id, copyOnly) {
    try {
      let item = items.find(item => item.dbId === id);
      if (!item) {
        const result = await PicTextOCR.request("/api/history/" + id);
        if (!drawer.open) return;
        item = {
          dbId: result.id, result, name: result.filename, edited: result.edited_text,
          language: result.language, mode: result.mode, rotate: result.rotate, page: result.page, save: true,
        };
      }
      if (copyOnly) return copyText(item.edited);
      if (!items.includes(item)) items.unshift(item);
      drawer.close();
      selectItem(item);
    } catch (error) {
      toast(error.message);
    }
  }

  async function deleteRecord(record) {
    if (!confirm(`Delete “${record.filename}” and its saved text from history?`)) return;
    try {
      await PicTextOCR.request("/api/history/" + record.id, { method: "DELETE" });
      const item = items.find(item => item.dbId === record.id);
      if (item) {
        dispose(item);
        items.splice(items.indexOf(item), 1);
        if (item === active) selectItem(items[0] || null);
        else render();
      }
      loadHistory();
    } catch (error) {
      toast(error.message);
    }
  }

  async function loadHistory() {
    historyRequest?.abort();
    historyRequest = new AbortController();
    const query = byId("historySearchInput").value.trim();
    const list = byId("historyList");
    list.textContent = "Loading…";
    try {
      const data = await PicTextOCR.request("/api/history?compact=1&q=" + encodeURIComponent(query), {
        signal: historyRequest.signal,
      });
      list.replaceChildren();
      if (!data.items.length) list.textContent = query ? "No matching scans." : "No scans saved in this browser yet.";
      for (const record of data.items) {
        const card = node("div", "history-item");
        const open = node("button", "quiet truncate", record.filename);
        open.onclick = () => openRecord(record.id, false);
        const date = new Date(record.created_at).toLocaleDateString();
        open.append(node("small", "", date + " · " + (record.edited_text || "No text")));
        const copy = iconButton("copy", "Copy text from " + record.filename, () => openRecord(record.id, true));
        copy.disabled = !record.edited_text;
        const remove = node("button", "quiet", "Delete");
        remove.onclick = () => deleteRecord(record);
        card.append(open, copy, remove);
        list.append(card);
      }
    } catch (error) {
      if (error.name !== "AbortError") list.textContent = "History is unavailable. Try again later.";
    }
  }
  byId("historyBtn").onclick = async () => {
    drawer.showModal();
    await Promise.all(items.map(flushEdits));
    if (drawer.open) loadHistory();
  };
  byId("historySearchInput").oninput = () => {
    clearTimeout(historyTimer);
    historyRequest?.abort();
    historyTimer = setTimeout(loadHistory, 220);
  };
  drawer.onclose = () => {
    clearTimeout(historyTimer);
    historyRequest?.abort();
    byId("historySearchInput").value = "";
  };
})();
