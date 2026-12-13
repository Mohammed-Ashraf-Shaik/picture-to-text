(() => {
  "use strict";

  const state = {
    items: [],
    activeId: null,
    view: "editor", // "editor" | "lines"
    zoom: 1, // 1 = fit
    showOverlay: true,
    mono: false,
    language: "auto",
    search: "",
  };

  const els = {
    globalDropOverlay: document.getElementById("globalDropOverlay"),
    emptyState: document.getElementById("emptyState"),
    workspace: document.getElementById("workspace"),
    dropzone: document.getElementById("dropzone"),
    fileInput: document.getElementById("fileInput"),
    uploadBtn: document.getElementById("uploadBtn"),
    emptyUploadBtn: document.getElementById("emptyUploadBtn"),
    pasteBtn: document.getElementById("pasteBtn"),
    emptyPasteBtn: document.getElementById("emptyPasteBtn"),
    themeBtn: document.getElementById("themeBtn"),
    themeIconSun: document.getElementById("themeIconSun"),
    themeIconMoon: document.getElementById("themeIconMoon"),
    statusBadge: document.getElementById("statusBadge"),
    languageSelect: document.getElementById("languageSelect"),

    queueList: document.getElementById("queueList"),
    copyAllQueueBtn: document.getElementById("copyAllQueueBtn"),
    clearQueueBtn: document.getElementById("clearQueueBtn"),

    rotateLeftBtn: document.getElementById("rotateLeftBtn"),
    rotateRightBtn: document.getElementById("rotateRightBtn"),
    modeSelect: document.getElementById("modeSelect"),
    pageNav: document.getElementById("pageNav"),
    prevPageBtn: document.getElementById("prevPageBtn"),
    nextPageBtn: document.getElementById("nextPageBtn"),
    pageLabel: document.getElementById("pageLabel"),
    overlayToggle: document.getElementById("overlayToggle"),
    zoomOutBtn: document.getElementById("zoomOutBtn"),
    zoomFitBtn: document.getElementById("zoomFitBtn"),
    zoomInBtn: document.getElementById("zoomInBtn"),

    imageStage: document.getElementById("imageStage"),
    imageLoading: document.getElementById("imageLoading"),
    canvasWrapper: document.getElementById("canvasWrapper"),
    previewImg: document.getElementById("previewImg"),
    bboxOverlay: document.getElementById("bboxOverlay"),
    imageMeta: document.getElementById("imageMeta"),

    viewEditorBtn: document.getElementById("viewEditorBtn"),
    viewLinesBtn: document.getElementById("viewLinesBtn"),
    monoToggle: document.getElementById("monoToggle"),
    downloadTxtBtn: document.getElementById("downloadTxtBtn"),
    copyAllBtn: document.getElementById("copyAllBtn"),
    copyAllLabel: document.getElementById("copyAllLabel"),

    fmtJoinBtn: document.getElementById("fmtJoinBtn"),
    fmtCleanSpacesBtn: document.getElementById("fmtCleanSpacesBtn"),
    fmtStripEmptyBtn: document.getElementById("fmtStripEmptyBtn"),
    fmtResetBtn: document.getElementById("fmtResetBtn"),
    searchInput: document.getElementById("searchInput"),

    noTextBanner: document.getElementById("noTextBanner"),
    textEditor: document.getElementById("textEditor"),
    linesContainer: document.getElementById("linesContainer"),
    textStats: document.getElementById("textStats"),
    ocrTiming: document.getElementById("ocrTiming"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  let dragDepth = 0;

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.remove("show");
    }, 2100);
  }

  async function copyText(text, label = "Copied to clipboard!") {
    if (!text) {
      showToast("Nothing to copy yet.");
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    showToast(label);
    return true;
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("pictext_theme", theme);
    const isDark = theme === "dark";
    els.themeIconSun.classList.toggle("hidden", !isDark);
    els.themeIconMoon.classList.toggle("hidden", isDark);
  }

  function initTheme() {
    const saved = localStorage.getItem("pictext_theme");
    if (saved === "dark" || saved === "light") {
      applyTheme(saved);
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      applyTheme("dark");
    } else {
      applyTheme("light");
    }
  }

  async function loadHealth() {
    try {
      const res = await fetch("/api/health");
      const data = await res.json();
      if (data.ok && Array.isArray(data.languages)) {
        els.languageSelect.innerHTML = '<option value="auto">Auto</option>';
        for (const lang of data.languages) {
          const opt = document.createElement("option");
          opt.value = lang.tag;
          opt.textContent = lang.name || lang.tag;
          els.languageSelect.appendChild(opt);
        }
      }
    } catch {
      els.statusBadge.textContent = "Offline";
    }
  }

  function getActiveItem() {
    return state.items.find((it) => it.id === state.activeId) || null;
  }

  function setBusy(busyCount) {
    if (busyCount > 0) {
      els.statusBadge.textContent = busyCount > 1 ? `Scanning (${busyCount})...` : "Scanning...";
      els.statusBadge.classList.add("busy");
    } else {
      els.statusBadge.textContent = "Ready";
      els.statusBadge.classList.remove("busy");
    }
  }

  function updateGlobalBusy() {
    const busyCount = state.items.filter((it) => it.isProcessing).length;
    setBusy(busyCount);
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function rasterizeSvgIfNeeded(file, dataUrl) {
    const isSvg =
      file.type === "image/svg+xml" ||
      (file.name && file.name.toLowerCase().endsWith(".svg"));
    if (!isSvg) return dataUrl;

    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const w = Math.max(img.naturalWidth || 800, 800);
        const h = Math.max(img.naturalHeight || 600, 600);
        const scale = Math.min(2, 2200 / Math.max(w, h));
        const cw = Math.round(w * scale);
        const ch = Math.round(h * scale);
        const canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        resolve(canvas.toDataURL("image/png"));
      };
      img.onerror = () => reject(new Error("Could not render SVG image"));
      img.src = dataUrl;
    });
  }

  async function runOcrForItem(item) {
    item.isProcessing = true;
    item.error = null;
    updateGlobalBusy();
    render();

    try {
      const res = await fetch("/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image_base64: item.originalBase64,
          filename: item.filename,
          mode: item.mode,
          rotate: item.rotate,
          language: state.language,
          page: item.page,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to extract text");
      }
      item.result = data;
      item.editedText = data.text || "";
      item.pageCount = data.page_count || 1;
      item.page = data.page || 0;
    } catch (err) {
      item.error = err.message || "OCR error";
      showToast(item.error);
    } finally {
      item.isProcessing = false;
      updateGlobalBusy();
      render();
    }
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.size > 0);
    if (!files.length) return;

    const newItems = [];
    for (const file of files) {
      try {
        let dataUrl = await fileToDataUrl(file);
        dataUrl = await rasterizeSvgIfNeeded(file, dataUrl);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const item = {
          id,
          filename: file.name || `pasted-image-${state.items.length + 1}.png`,
          originalBase64: dataUrl,
          mode: "auto",
          rotate: 0,
          page: 0,
          pageCount: 1,
          result: null,
          editedText: "",
          isProcessing: true,
          error: null,
        };
        state.items.push(item);
        newItems.push(item);
      } catch (err) {
        showToast(err.message || "Unsupported file");
      }
    }

    if (newItems.length > 0) {
      state.activeId = newItems[0].id;
      state.zoom = 1;
      render();
      // Process sequentially to keep order smooth
      for (const item of newItems) {
        await runOcrForItem(item);
      }
    }
  }

  async function pasteFromClipboardButton() {
    if (!navigator.clipboard || !navigator.clipboard.read) {
      showToast("Press Ctrl + V anywhere to paste a copied picture.");
      return;
    }
    try {
      const clipItems = await navigator.clipboard.read();
      const imageFiles = [];
      for (const ci of clipItems) {
        const imgType = ci.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await ci.getType(imgType);
          const ext = imgType.split("/")[1] || "png";
          imageFiles.push(new File([blob], `clipboard-${Date.now()}.${ext}`, { type: imgType }));
        }
      }
      if (imageFiles.length) {
        await addFiles(imageFiles);
      } else {
        showToast("No image found in clipboard. Take a screenshot or copy an image first.");
      }
    } catch {
      showToast("Press Ctrl + V anywhere to paste a copied picture.");
    }
  }

  function applyZoom() {
    const img = els.previewImg;
    if (!img || !img.naturalWidth) return;

    if (state.zoom === 1) {
      els.canvasWrapper.classList.remove("zoomed");
      img.style.width = "";
      img.style.maxHeight = "calc(100vh - 285px)";
    } else {
      els.canvasWrapper.classList.add("zoomed");
      img.style.maxHeight = "none";
      const stageW = Math.max(300, els.imageStage.clientWidth - 40);
      const baseW = Math.min(img.naturalWidth, stageW);
      img.style.width = `${Math.round(baseW * state.zoom)}px`;
    }
  }

  function renderQueue() {
    els.queueList.innerHTML = "";
    for (const item of state.items) {
      const el = document.createElement("div");
      el.className = `queue-item${item.id === state.activeId ? " active" : ""}`;
      el.title = item.filename;

      const thumb = document.createElement("img");
      thumb.className = "queue-thumb";
      thumb.src = (item.result && item.result.preview_data_url) || item.originalBase64;
      thumb.alt = "";

      const info = document.createElement("div");
      info.className = "queue-info";

      const name = document.createElement("span");
      name.className = "queue-name";
      name.textContent = item.filename;

      const sub = document.createElement("span");
      sub.className = "queue-sub";
      if (item.isProcessing) {
        sub.textContent = "Scanning...";
      } else if (item.error) {
        sub.textContent = "Error";
      } else if (item.result) {
        const count = (item.result.lines || []).length;
        sub.textContent = `${count} line${count === 1 ? "" : "s"}`;
      } else {
        sub.textContent = "Pending";
      }

      info.append(name, sub);

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "queue-remove";
      rm.title = "Remove";
      rm.textContent = "×";
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = state.items.findIndex((x) => x.id === item.id);
        state.items.splice(idx, 1);
        if (state.activeId === item.id) {
          state.activeId = state.items[idx]?.id || state.items[idx - 1]?.id || null;
        }
        render();
      });

      el.append(thumb, info, rm);
      el.addEventListener("click", () => {
        state.activeId = item.id;
        state.zoom = 1;
        render();
      });
      els.queueList.appendChild(el);
    }

    els.copyAllQueueBtn.classList.toggle("hidden", state.items.length < 2);
  }

  function renderOverlay(item) {
    els.bboxOverlay.innerHTML = "";
    const res = item && item.result;
    if (!res || !state.showOverlay || !res.width || !res.height) {
      els.bboxOverlay.classList.remove("active");
      return;
    }
    els.bboxOverlay.classList.add("active");

    const lines = res.lines || [];
    lines.forEach((line, idx) => {
      const b = line.bbox;
      if (!b || b.w <= 0 || b.h <= 0) return;

      const box = document.createElement("div");
      box.className = "ocr-box";
      box.dataset.lineIdx = String(idx);
      box.style.left = `${(b.x / res.width) * 100}%`;
      box.style.top = `${(b.y / res.height) * 100}%`;
      box.style.width = `${(b.w / res.width) * 100}%`;
      box.style.height = `${(b.h / res.height) * 100}%`;
      box.title = `Click to copy: ${line.text}`;

      box.addEventListener("mouseenter", () => highlightLine(idx, true));
      box.addEventListener("mouseleave", () => highlightLine(idx, false));
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        copyText(line.text, `Copied line: "${line.text.slice(0, 40)}${line.text.length > 40 ? "..." : ""}"`);
      });

      els.bboxOverlay.appendChild(box);
    });
  }

  function highlightLine(idx, active) {
    const box = els.bboxOverlay.querySelector(`.ocr-box[data-line-idx="${idx}"]`);
    if (box) box.classList.toggle("highlighted", active);
    const card = els.linesContainer.querySelector(`.line-card[data-line-idx="${idx}"]`);
    if (card) card.classList.toggle("highlighted", active);
  }

  function renderLinesView(item) {
    els.linesContainer.innerHTML = "";
    const lines = (item && item.result && item.result.lines) || [];
    const query = state.search.trim().toLowerCase();

    let shown = 0;
    lines.forEach((line, idx) => {
      const txt = line.text || "";
      if (query && !txt.toLowerCase().includes(query)) return;
      shown += 1;

      const card = document.createElement("div");
      card.className = "line-card";
      card.dataset.lineIdx = String(idx);

      const left = document.createElement("div");
      left.style.display = "flex";
      left.style.alignItems = "flex-start";
      left.style.gap = "8px";
      left.style.minWidth = "0";

      const num = document.createElement("span");
      num.className = "line-card-num";
      num.textContent = String(idx + 1);

      const textEl = document.createElement("span");
      textEl.className = `line-card-text${state.mono ? " mono" : ""}`;
      textEl.textContent = txt;

      left.append(num, textEl);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-secondary btn-xs";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", () => {
        copyText(txt, "Line copied!");
      });

      card.addEventListener("mouseenter", () => highlightLine(idx, true));
      card.addEventListener("mouseleave", () => highlightLine(idx, false));

      card.append(left, copyBtn);
      els.linesContainer.appendChild(card);
    });

    if (lines.length > 0 && shown === 0) {
      const empty = document.createElement("div");
      empty.className = "meta-text";
      empty.style.padding = "12px";
      empty.textContent = `No lines match "${state.search}".`;
      els.linesContainer.appendChild(empty);
    }
  }

  function updateStats(text, item) {
    const clean = text || "";
    const chars = clean.length;
    const words = clean.trim() ? clean.trim().split(/\s+/).length : 0;
    const lines = clean ? clean.split(/\r?\n/).length : 0;
    els.textStats.textContent = `${lines} line${lines === 1 ? "" : "s"} · ${words} word${words === 1 ? "" : "s"} · ${chars} char${chars === 1 ? "" : "s"}`;

    if (item && item.result) {
      els.ocrTiming.textContent = `${item.result.language} · ${item.result.duration_ms} ms`;
    } else {
      els.ocrTiming.textContent = "";
    }
  }

  function render() {
    const hasItems = state.items.length > 0;
    els.emptyState.classList.toggle("hidden", hasItems);
    els.workspace.classList.toggle("hidden", !hasItems);
    if (!hasItems) return;

    renderQueue();
    const item = getActiveItem();
    if (!item) return;

    els.modeSelect.value = item.mode;
    els.imageLoading.classList.toggle("hidden", !item.isProcessing);

    const previewSrc = (item.result && item.result.preview_data_url) || item.originalBase64;
    if (els.previewImg.src !== previewSrc) {
      els.previewImg.src = previewSrc;
    }

    if (item.result) {
      const r = item.result;
      els.imageMeta.textContent = `${r.format} · ${r.width} × ${r.height}px${item.rotate ? ` · Rotated ${item.rotate}°` : ""}`;
      const multiPage = (r.page_count || 1) > 1;
      els.pageNav.classList.toggle("hidden", !multiPage);
      els.pageLabel.textContent = `${(r.page || 0) + 1} / ${r.page_count || 1}`;
    } else {
      els.imageMeta.textContent = item.filename;
      els.pageNav.classList.add("hidden");
    }

    renderOverlay(item);
    applyZoom();

    const text = item.editedText || "";
    if (els.textEditor.value !== text) {
      els.textEditor.value = text;
    }
    els.textEditor.classList.toggle("mono", state.mono);

    const noText = Boolean(item.result && !item.isProcessing && !text.trim());
    els.noTextBanner.classList.toggle("hidden", !noText);

    const isEditor = state.view === "editor";
    els.viewEditorBtn.classList.toggle("active", isEditor);
    els.viewLinesBtn.classList.toggle("active", !isEditor);
    els.textEditor.classList.toggle("hidden", !isEditor);
    els.linesContainer.classList.toggle("hidden", isEditor);

    if (!isEditor) {
      renderLinesView(item);
    }
    updateStats(text, item);
  }

  // Event wiring
  els.uploadBtn.addEventListener("click", () => els.fileInput.click());
  els.emptyUploadBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    els.fileInput.click();
  });
  els.emptyPasteBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    pasteFromClipboardButton();
  });
  els.pasteBtn.addEventListener("click", pasteFromClipboardButton);

  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      els.fileInput.click();
    }
  });

  els.fileInput.addEventListener("change", () => {
    if (els.fileInput.files && els.fileInput.files.length) {
      addFiles(els.fileInput.files);
      els.fileInput.value = "";
    }
  });

  // Global drag & drop
  window.addEventListener("dragenter", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      dragDepth += 1;
      els.globalDropOverlay.classList.remove("hidden");
      els.dropzone.classList.add("dragover");
    }
  });

  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
    }
  });

  window.addEventListener("dragleave", (e) => {
    if (dragDepth > 0) {
      dragDepth -= 1;
    }
    if (dragDepth === 0) {
      els.globalDropOverlay.classList.add("hidden");
      els.dropzone.classList.remove("dragover");
    }
  });

  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.globalDropOverlay.classList.add("hidden");
    els.dropzone.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      addFiles(e.dataTransfer.files);
    }
  });

  // Global Ctrl+V paste for images
  window.addEventListener("paste", (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const ci of items) {
      if (ci.type && ci.type.startsWith("image/")) {
        const f = ci.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      addFiles(files);
    }
  });

  // Keyboard shortcut Ctrl+Shift+C to copy all
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "c") {
      const item = getActiveItem();
      if (item) {
        e.preventDefault();
        triggerCopyAll();
      }
    }
  });

  els.themeBtn.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    applyTheme(cur === "dark" ? "light" : "dark");
  });

  els.languageSelect.addEventListener("change", () => {
    state.language = els.languageSelect.value;
    const item = getActiveItem();
    if (item) runOcrForItem(item);
  });

  els.modeSelect.addEventListener("change", () => {
    const item = getActiveItem();
    if (!item) return;
    item.mode = els.modeSelect.value;
    runOcrForItem(item);
  });

  els.rotateLeftBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.rotate = (item.rotate + 270) % 360;
    runOcrForItem(item);
  });

  els.rotateRightBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.rotate = (item.rotate + 90) % 360;
    runOcrForItem(item);
  });

  els.prevPageBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item || item.page <= 0) return;
    item.page -= 1;
    runOcrForItem(item);
  });

  els.nextPageBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item || item.page >= item.pageCount - 1) return;
    item.page += 1;
    runOcrForItem(item);
  });

  els.overlayToggle.addEventListener("change", () => {
    state.showOverlay = els.overlayToggle.checked;
    renderOverlay(getActiveItem());
  });

  els.zoomInBtn.addEventListener("click", () => {
    state.zoom = Math.min(3.5, +(state.zoom + 0.25).toFixed(2));
    applyZoom();
  });

  els.zoomOutBtn.addEventListener("click", () => {
    state.zoom = Math.max(0.5, +(state.zoom - 0.25).toFixed(2));
    applyZoom();
  });

  els.zoomFitBtn.addEventListener("click", () => {
    state.zoom = 1;
    applyZoom();
  });

  els.previewImg.addEventListener("load", applyZoom);

  els.viewEditorBtn.addEventListener("click", () => {
    state.view = "editor";
    render();
  });

  els.viewLinesBtn.addEventListener("click", () => {
    state.view = "lines";
    render();
  });

  els.monoToggle.addEventListener("change", () => {
    state.mono = els.monoToggle.checked;
    render();
  });

  els.textEditor.addEventListener("input", () => {
    const item = getActiveItem();
    if (!item) return;
    item.editedText = els.textEditor.value;
    updateStats(item.editedText, item);
  });

  async function triggerCopyAll() {
    const item = getActiveItem();
    if (!item) return;
    const ok = await copyText(item.editedText, "All text copied — ready to paste anywhere!");
    if (ok) {
      els.copyAllBtn.classList.add("copied");
      els.copyAllLabel.textContent = "Copied!";
      setTimeout(() => {
        els.copyAllBtn.classList.remove("copied");
        els.copyAllLabel.textContent = "Copy All Text";
      }, 1700);
    }
  }

  els.copyAllBtn.addEventListener("click", triggerCopyAll);

  els.copyAllQueueBtn.addEventListener("click", () => {
    const combined = state.items
      .filter((it) => (it.editedText || "").trim())
      .map((it) => `=== ${it.filename} ===\n${it.editedText.trim()}`)
      .join("\n\n");
    copyText(combined, `Copied text from ${state.items.length} pictures!`);
  });

  els.clearQueueBtn.addEventListener("click", () => {
    state.items = [];
    state.activeId = null;
    state.zoom = 1;
    render();
  });

  els.downloadTxtBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item || !item.editedText) {
      showToast("No text to download.");
      return;
    }
    const base = item.filename.replace(/\.[^.]+$/, "") || "extracted-text";
    const blob = new Blob([item.editedText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${base}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });

  // Text formatting helpers
  els.fmtJoinBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    const joined = (item.editedText || "")
      .replace(/\r\n/g, "\n")
      .replace(/([^\n])\n([^\n])/g, "$1 $2")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    item.editedText = joined;
    render();
  });

  els.fmtCleanSpacesBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.editedText = (item.editedText || "")
      .split(/\r?\n/)
      .map((l) => l.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .trim();
    render();
  });

  els.fmtStripEmptyBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.editedText = (item.editedText || "")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .join("\n");
    render();
  });

  els.fmtResetBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item || !item.result) return;
    item.editedText = item.result.text || "";
    render();
  });

  els.searchInput.addEventListener("input", () => {
    state.search = els.searchInput.value;
    if (state.view === "lines") {
      renderLinesView(getActiveItem());
    } else if (state.search.trim()) {
      const text = els.textEditor.value;
      const idx = text.toLowerCase().indexOf(state.search.trim().toLowerCase());
      if (idx !== -1) {
        els.textEditor.focus();
        els.textEditor.setSelectionRange(idx, idx + state.search.trim().length);
        els.searchInput.focus();
      }
    }
  });

  els.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && state.view === "editor" && state.search.trim()) {
      const text = els.textEditor.value;
      const q = state.search.trim().toLowerCase();
      const start = els.textEditor.selectionEnd || 0;
      let idx = text.toLowerCase().indexOf(q, start);
      if (idx === -1) idx = text.toLowerCase().indexOf(q, 0);
      if (idx !== -1) {
        els.textEditor.focus();
        els.textEditor.setSelectionRange(idx, idx + q.length);
      }
    }
  });

  initTheme();
  loadHealth();
})();
