(() => {
  "use strict";

  const state = {
    items: [],
    activeId: null,
    history: [],
    view: "editor",
    showBoxes: true,
    lang: "eng",
    search: "",
    settings: {
      serverUrl: "",
      useServerOcr: false,
    },
  };

  const els = {
    dropOverlay: document.getElementById("dropOverlay"),
    settingsModal: document.getElementById("settingsModal"),
    serverUrlInput: document.getElementById("serverUrlInput"),
    useServerOcrCheck: document.getElementById("useServerOcrCheck"),
    closeSettingsBtn: document.getElementById("closeSettingsBtn"),
    saveSettingsBtn: document.getElementById("saveSettingsBtn"),

    historyBackdrop: document.getElementById("historyBackdrop"),
    historyDrawer: document.getElementById("historyDrawer"),
    historyList: document.getElementById("historyList"),
    historyCount: document.getElementById("historyCount"),
    historySearchInput: document.getElementById("historySearchInput"),
    closeHistoryBtn: document.getElementById("closeHistoryBtn"),
    clearHistoryBtn: document.getElementById("clearHistoryBtn"),

    statusBadge: document.getElementById("statusBadge"),
    snipBtn: document.getElementById("snipBtn"),
    captureTabBtn: document.getElementById("captureTabBtn"),
    uploadBtn: document.getElementById("uploadBtn"),
    historyBtn: document.getElementById("historyBtn"),
    popoutBtn: document.getElementById("popoutBtn"),
    settingsBtn: document.getElementById("settingsBtn"),
    themeBtn: document.getElementById("themeBtn"),
    fileInput: document.getElementById("fileInput"),

    emptyState: document.getElementById("emptyState"),
    dropzone: document.getElementById("dropzone"),
    emptySnipBtn: document.getElementById("emptySnipBtn"),
    emptyUploadBtn: document.getElementById("emptyUploadBtn"),
    emptyPasteBtn: document.getElementById("emptyPasteBtn"),

    workspace: document.getElementById("workspace"),
    queueBar: document.getElementById("queueBar"),
    queueList: document.getElementById("queueList"),
    copyAllQueueBtn: document.getElementById("copyAllQueueBtn"),

    rotateLeftBtn: document.getElementById("rotateLeftBtn"),
    rotateRightBtn: document.getElementById("rotateRightBtn"),
    modeSelect: document.getElementById("modeSelect"),
    langSelect: document.getElementById("langSelect"),
    overlayToggle: document.getElementById("overlayToggle"),

    loadingOverlay: document.getElementById("loadingOverlay"),
    loadingText: document.getElementById("loadingText"),
    previewImg: document.getElementById("previewImg"),
    bboxOverlay: document.getElementById("bboxOverlay"),
    imageMeta: document.getElementById("imageMeta"),

    viewEditorBtn: document.getElementById("viewEditorBtn"),
    viewLinesBtn: document.getElementById("viewLinesBtn"),
    downloadTxtBtn: document.getElementById("downloadTxtBtn"),
    copyAllBtn: document.getElementById("copyAllBtn"),
    copyAllLabel: document.getElementById("copyAllLabel"),

    fmtJoinBtn: document.getElementById("fmtJoinBtn"),
    fmtCleanBtn: document.getElementById("fmtCleanBtn"),
    fmtStripBtn: document.getElementById("fmtStripBtn"),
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
  let cachedWorker = null;
  let cachedWorkerLang = null;

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2000);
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
    chrome.storage.local.set({ pictextTheme: theme });
  }

  async function initSettingsAndTheme() {
    const stored = await chrome.storage.local.get(["pictextTheme", "pictextSettings", "pictextHistory"]);
    const theme =
      stored.pictextTheme ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", theme);

    if (stored.pictextSettings) {
      state.settings = { ...state.settings, ...stored.pictextSettings };
    }
    els.serverUrlInput.value = state.settings.serverUrl || "";
    els.useServerOcrCheck.checked = Boolean(state.settings.useServerOcr);

    if (Array.isArray(stored.pictextHistory)) {
      state.history = stored.pictextHistory;
      els.historyCount.textContent = String(state.history.length);
    }
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode this image format locally."));
      img.src = src;
    });
  }

  async function cropDataUrl(dataUrl, rect, dpr) {
    const img = await loadImageElement(dataUrl);
    const sx = Math.max(0, Math.round(rect.x * dpr));
    const sy = Math.max(0, Math.round(rect.y * dpr));
    const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(rect.width * dpr)));
    const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(rect.height * dpr)));

    const canvas = document.createElement("canvas");
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL("image/png");
  }

  async function preprocessForOcr(dataUrl, mode, rotate) {
    const img = await loadImageElement(dataUrl);
    const rot = ((rotate % 360) + 360) % 360;
    const swap = rot === 90 || rot === 270;
    const dispW = swap ? img.naturalHeight : img.naturalWidth;
    const dispH = swap ? img.naturalWidth : img.naturalHeight;

    // 1. Oriented preview canvas
    const prevCanvas = document.createElement("canvas");
    prevCanvas.width = dispW;
    prevCanvas.height = dispH;
    const pctx = prevCanvas.getContext("2d");
    pctx.fillStyle = "#ffffff";
    pctx.fillRect(0, 0, dispW, dispH);
    pctx.save();
    pctx.translate(dispW / 2, dispH / 2);
    pctx.rotate((rot * Math.PI) / 180);
    pctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
    pctx.restore();
    const previewUrl = prevCanvas.toDataURL("image/png");

    // 2. OCR canvas with scaling & pixel preprocessing
    const maxSide = Math.max(dispW, dispH);
    let scale = 1;
    if (mode !== "standard" && maxSide < 1200) {
      scale = Math.min(2, 2400 / maxSide);
    } else if (maxSide > 2600) {
      scale = 2600 / maxSide;
    }

    const ocrW = Math.max(1, Math.round(dispW * scale));
    const ocrH = Math.max(1, Math.round(dispH * scale));
    const ocrCanvas = document.createElement("canvas");
    ocrCanvas.width = ocrW;
    ocrCanvas.height = ocrH;
    const octx = ocrCanvas.getContext("2d");
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = "high";
    octx.drawImage(prevCanvas, 0, 0, ocrW, ocrH);

    if (mode === "enhance" || mode === "invert" || mode === "binarize") {
      const imgData = octx.getImageData(0, 0, ocrW, ocrH);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        if (mode === "invert") {
          d[i] = 255 - d[i];
          d[i + 1] = 255 - d[i + 1];
          d[i + 2] = 255 - d[i + 2];
        } else {
          const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          let val = gray;
          if (mode === "enhance") {
            val = Math.max(0, Math.min(255, (gray - 128) * 1.55 + 128));
          } else if (mode === "binarize") {
            val = gray > 142 ? 255 : 0;
          }
          d[i] = d[i + 1] = d[i + 2] = val;
        }
      }
      octx.putImageData(imgData, 0, 0);
    }

    return {
      previewUrl,
      ocrUrl: ocrCanvas.toDataURL("image/png"),
      width: dispW,
      height: dispH,
      scaleX: ocrW / dispW,
      scaleY: ocrH / dispH,
    };
  }

  async function getLocalWorker(lang) {
    if (cachedWorker && cachedWorkerLang === lang) {
      return cachedWorker;
    }
    if (cachedWorker) {
      await cachedWorker.terminate().catch(() => {});
      cachedWorker = null;
    }
    const opts = {
      workerPath: chrome.runtime.getURL("vendor/tesseract/worker.min.js"),
      corePath: chrome.runtime.getURL("vendor/tesseract/tesseract-core-lstm.wasm.js"),
      workerBlobURL: false,
    };
    if (lang === "eng") {
      opts.langPath = chrome.runtime.getURL("vendor/tesseract/lang/");
    }
    cachedWorker = await Tesseract.createWorker(lang, 1, opts);
    cachedWorkerLang = lang;
    return cachedWorker;
  }

  async function makeThumbDataUrl(previewUrl) {
    try {
      const img = await loadImageElement(previewUrl);
      const maxDim = 160;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      return c.toDataURL("image/jpeg", 0.72);
    } catch {
      return "";
    }
  }

  async function saveToLocalHistory(item) {
    const thumb = await makeThumbDataUrl(item.previewUrl);
    const entry = {
      id: item.id,
      filename: item.filename,
      text: item.editedText,
      lines: item.lines,
      width: item.width,
      height: item.height,
      mode: item.mode,
      rotate: item.rotate,
      thumb,
      ts: Date.now(),
    };
    state.history = [entry, ...state.history.filter((h) => h.id !== entry.id)].slice(0, 30);
    els.historyCount.textContent = String(state.history.length);
    await chrome.storage.local.set({ pictextHistory: state.history });
  }

  async function syncToServerIfConfigured(item, mode) {
    const baseUrl = (state.settings.serverUrl || "").trim().replace(/\/+$/, "");
    if (!baseUrl) return null;
    const endpoint = mode === "ocr" ? `${baseUrl}/api/ocr` : `${baseUrl}/api/ocr/save`;
    const payload =
      mode === "ocr"
        ? {
            image_base64: item.originalDataUrl,
            filename: item.filename,
            mode: item.mode,
            rotate: item.rotate,
            language: state.lang === "eng" ? "auto" : state.lang,
          }
        : {
            filename: item.filename,
            format: "PNG",
            width: item.width,
            height: item.height,
            mode: item.mode,
            rotate: item.rotate,
            language: state.lang,
            duration_ms: item.durationMs || 0,
            text: item.editedText,
            lines: item.lines,
            preview_data_url: item.previewUrl,
          };

    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) throw new Error(`Server error ${resp.status}`);
    return resp.json();
  }

  async function runOcrForItem(item) {
    item.isProcessing = true;
    updateStatusBadge();
    render();

    const t0 = performance.now();
    try {
      const baseUrl = (state.settings.serverUrl || "").trim().replace(/\/+$/, "");
      const isTiff = /\.tiff?$/i.test(item.filename);

      if (baseUrl && (state.settings.useServerOcr || isTiff)) {
        els.loadingText.textContent = "Scanning via PicText server...";
        const res = await syncToServerIfConfigured(item, "ocr");
        if (res && !res.needs_client_ocr) {
          item.previewUrl = res.preview_url
            ? res.preview_url.startsWith("http") || res.preview_url.startsWith("data:")
              ? res.preview_url
              : `${baseUrl}${res.preview_url}`
            : item.originalDataUrl;
          item.width = res.width;
          item.height = res.height;
          item.lines = res.lines || [];
          item.rawText = res.text || "";
          item.editedText = res.edited_text ?? res.text ?? "";
          item.durationMs = res.duration_ms || +(performance.now() - t0).toFixed(1);
          item.engineLabel = "Server";
          await saveToLocalHistory(item);
          return;
        }
      }

      els.loadingText.textContent = "Reading text from picture...";
      const prep = await preprocessForOcr(item.originalDataUrl, item.mode, item.rotate);
      item.previewUrl = prep.previewUrl;
      item.width = prep.width;
      item.height = prep.height;

      const worker = await getLocalWorker(state.lang);
      const result = await worker.recognize(prep.ocrUrl);

      const rawLines = (result && result.data && result.data.lines) || [];
      const lines = rawLines
        .map((l) => {
          const txt = (l.text || "").trim();
          const b = l.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
          return {
            text: txt,
            bbox: {
              x: +(b.x0 / prep.scaleX).toFixed(2),
              y: +(b.y0 / prep.scaleY).toFixed(2),
              w: +((b.x1 - b.x0) / prep.scaleX).toFixed(2),
              h: +((b.y1 - b.y0) / prep.scaleY).toFixed(2),
            },
          };
        })
        .filter((l) => l.text.length > 0);

      item.lines = lines;
      item.rawText =
        lines.map((l) => l.text).join("\n") || ((result && result.data && result.data.text) || "").trim();
      item.editedText = item.rawText;
      item.durationMs = +(performance.now() - t0).toFixed(1);
      item.engineLabel = "Local OCR";

      await saveToLocalHistory(item);
      if (baseUrl) {
        syncToServerIfConfigured(item, "save").catch(() => {});
      }
    } catch (err) {
      showToast(err.message || "OCR failed");
    } finally {
      item.isProcessing = false;
      updateStatusBadge();
      render();
    }
  }

  function updateStatusBadge() {
    const busy = state.items.some((it) => it.isProcessing);
    els.statusBadge.classList.toggle("busy", busy);
    els.statusBadge.textContent = busy ? "Scanning..." : "Ready";
  }

  function getActiveItem() {
    return state.items.find((it) => it.id === state.activeId) || null;
  }

  async function addImageDataUrl(dataUrl, filename = "picture.png") {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const item = {
      id,
      filename,
      originalDataUrl: dataUrl,
      previewUrl: dataUrl,
      width: 0,
      height: 0,
      mode: "auto",
      rotate: 0,
      lines: [],
      rawText: "",
      editedText: "",
      durationMs: 0,
      engineLabel: "",
      isProcessing: true,
    };
    state.items.unshift(item);
    state.activeId = item.id;
    render();
    await runOcrForItem(item);
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.size > 0);
    for (const f of files) {
      const dataUrl = await fileToDataUrl(f);
      await addImageDataUrl(dataUrl, f.name || "image.png");
    }
  }

  async function consumePendingJob() {
    const stored = await chrome.storage.local.get("pendingJob");
    const job = stored && stored.pendingJob;
    if (!job) return;
    await chrome.storage.local.remove("pendingJob");

    if (job.kind === "error") {
      showToast(job.error || "Capture failed");
      return;
    }
    if (job.kind === "image" && job.dataUrl) {
      await addImageDataUrl(job.dataUrl, job.filename || "web-image.png");
    } else if (job.kind === "crop" && job.dataUrl && job.rect) {
      const cropped = await cropDataUrl(job.dataUrl, job.rect, job.dpr || 1);
      await addImageDataUrl(cropped, job.filename || "snip.png");
    }
  }

  function renderQueue() {
    els.queueBar.classList.toggle("hidden", state.items.length < 2);
    els.copyAllQueueBtn.classList.toggle("hidden", state.items.length < 2);
    els.queueList.innerHTML = "";
    for (const item of state.items) {
      const el = document.createElement("div");
      el.className = `queue-item${item.id === state.activeId ? " active" : ""}`;
      const img = document.createElement("img");
      img.className = "queue-thumb";
      img.src = item.previewUrl || item.originalDataUrl;
      const name = document.createElement("span");
      name.className = "queue-name";
      name.textContent = item.filename;
      el.append(img, name);
      el.addEventListener("click", () => {
        state.activeId = item.id;
        render();
      });
      els.queueList.appendChild(el);
    }
  }

  function renderOverlay(item) {
    els.bboxOverlay.innerHTML = "";
    if (!item || !state.showBoxes || !item.width || !item.height) {
      els.bboxOverlay.classList.remove("active");
      return;
    }
    els.bboxOverlay.classList.add("active");
    item.lines.forEach((line, idx) => {
      const b = line.bbox;
      if (!b || b.w <= 0 || b.h <= 0) return;
      const box = document.createElement("div");
      box.className = "ocr-box";
      box.dataset.idx = String(idx);
      box.style.left = `${(b.x / item.width) * 100}%`;
      box.style.top = `${(b.y / item.height) * 100}%`;
      box.style.width = `${(b.w / item.width) * 100}%`;
      box.style.height = `${(b.h / item.height) * 100}%`;
      box.title = `Click to copy: ${line.text}`;
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        copyText(line.text, "Line copied!");
      });
      els.bboxOverlay.appendChild(box);
    });
  }

  function renderLinesView(item) {
    els.linesContainer.innerHTML = "";
    const q = state.search.trim().toLowerCase();
    (item.lines || []).forEach((line, idx) => {
      if (q && !line.text.toLowerCase().includes(q)) return;
      const card = document.createElement("div");
      card.className = "line-card";
      const span = document.createElement("span");
      span.className = "line-card-text";
      span.textContent = line.text;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-secondary btn-xs";
      btn.textContent = "Copy";
      btn.addEventListener("click", () => copyText(line.text, "Line copied!"));
      card.addEventListener("mouseenter", () => {
        const box = els.bboxOverlay.querySelector(`.ocr-box[data-idx="${idx}"]`);
        if (box) box.classList.add("highlighted");
      });
      card.addEventListener("mouseleave", () => {
        const box = els.bboxOverlay.querySelector(`.ocr-box[data-idx="${idx}"]`);
        if (box) box.classList.remove("highlighted");
      });
      card.append(span, btn);
      els.linesContainer.appendChild(card);
    });
  }

  function renderHistoryDrawer() {
    els.historyList.innerHTML = "";
    const q = els.historySearchInput.value.trim().toLowerCase();
    const filtered = state.history.filter(
      (h) => !q || h.filename.toLowerCase().includes(q) || (h.text || "").toLowerCase().includes(q)
    );
    if (!filtered.length) {
      const p = document.createElement("p");
      p.style.color = "var(--text-muted)";
      p.style.fontSize = "0.82rem";
      p.style.textAlign = "center";
      p.textContent = "No saved scans yet.";
      els.historyList.appendChild(p);
      return;
    }
    for (const h of filtered) {
      const card = document.createElement("div");
      card.className = "history-card";
      const thumb = document.createElement("img");
      thumb.className = "history-thumb";
      thumb.src = h.thumb || "";
      const body = document.createElement("div");
      body.className = "history-body";
      const title = document.createElement("div");
      title.className = "history-title";
      title.textContent = h.filename;
      const snip = document.createElement("div");
      snip.className = "history-snippet";
      snip.textContent = (h.text || "").trim() || "(No text)";
      const row = document.createElement("div");
      row.className = "row-gap";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-secondary btn-xs";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        copyText(h.text, "Copied!");
      });
      row.appendChild(copyBtn);
      body.append(title, snip, row);
      card.append(thumb, body);
      card.addEventListener("click", () => {
        const item = {
          id: h.id,
          filename: h.filename,
          originalDataUrl: h.thumb || "",
          previewUrl: h.thumb || "",
          width: h.width || 0,
          height: h.height || 0,
          mode: h.mode || "auto",
          rotate: h.rotate || 0,
          lines: h.lines || [],
          rawText: h.text || "",
          editedText: h.text || "",
          durationMs: 0,
          engineLabel: "Saved",
          isProcessing: false,
        };
        if (!state.items.some((x) => x.id === item.id)) {
          state.items.unshift(item);
        }
        state.activeId = item.id;
        els.historyDrawer.classList.add("hidden");
        els.historyBackdrop.classList.add("hidden");
        render();
      });
      els.historyList.appendChild(card);
    }
  }

  function updateStats(text, item) {
    const clean = text || "";
    const chars = clean.length;
    const words = clean.trim() ? clean.trim().split(/\s+/).length : 0;
    const lines = clean ? clean.split(/\r?\n/).length : 0;
    els.textStats.textContent = `${lines} lines · ${words} words · ${chars} chars`;
    els.ocrTiming.textContent =
      item && item.durationMs ? `${item.engineLabel} · ${item.durationMs} ms` : item?.engineLabel || "";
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
    els.langSelect.value = state.lang;
    els.loadingOverlay.classList.toggle("hidden", !item.isProcessing);
    els.previewImg.src = item.previewUrl || item.originalDataUrl;
    els.imageMeta.textContent =
      item.width && item.height ? `${item.width} × ${item.height}px` : item.filename;

    renderOverlay(item);

    const text = item.editedText || "";
    if (els.textEditor.value !== text) {
      els.textEditor.value = text;
    }

    const noText = !item.isProcessing && !text.trim();
    els.noTextBanner.classList.toggle("hidden", !noText);

    const isEditor = state.view === "editor";
    els.viewEditorBtn.classList.toggle("active", isEditor);
    els.viewLinesBtn.classList.toggle("active", !isEditor);
    els.textEditor.classList.toggle("hidden", !isEditor);
    els.linesContainer.classList.toggle("hidden", isEditor);
    if (!isEditor) renderLinesView(item);

    updateStats(text, item);
  }

  // Controls
  async function startSnip() {
    const resp = await chrome.runtime.sendMessage({ type: "START_SNIP" });
    if (!resp || !resp.ok) {
      showToast((resp && resp.error) || "Open a webpage tab to snip.");
    }
  }

  async function captureTab() {
    const resp = await chrome.runtime.sendMessage({ type: "CAPTURE_TAB" });
    if (!resp || !resp.ok) {
      showToast((resp && resp.error) || "Could not capture active tab.");
      return;
    }
    await addImageDataUrl(resp.dataUrl, resp.filename || "tab.png");
  }

  async function pasteFromButton() {
    try {
      const items = await navigator.clipboard.read();
      for (const ci of items) {
        const type = ci.types.find((t) => t.startsWith("image/"));
        if (type) {
          const blob = await ci.getType(type);
          const dataUrl = await fileToDataUrl(blob);
          await addImageDataUrl(dataUrl, `clipboard-${Date.now()}.png`);
          return;
        }
      }
      showToast("No image in clipboard. Take a screenshot or copy an image first.");
    } catch {
      showToast("Press Ctrl + V anywhere in this panel to paste a copied picture.");
    }
  }

  els.snipBtn.addEventListener("click", startSnip);
  els.emptySnipBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    startSnip();
  });
  els.captureTabBtn.addEventListener("click", captureTab);
  els.uploadBtn.addEventListener("click", () => els.fileInput.click());
  els.emptyUploadBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    els.fileInput.click();
  });
  els.emptyPasteBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    pasteFromButton();
  });
  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => {
    if (els.fileInput.files && els.fileInput.files.length) {
      addFiles(els.fileInput.files);
      els.fileInput.value = "";
    }
  });

  els.popoutBtn.addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("panel.html?full=1") });
  });

  els.themeBtn.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    applyTheme(cur === "dark" ? "light" : "dark");
  });

  els.settingsBtn.addEventListener("click", () => els.settingsModal.classList.remove("hidden"));
  els.closeSettingsBtn.addEventListener("click", () => els.settingsModal.classList.add("hidden"));
  els.saveSettingsBtn.addEventListener("click", async () => {
    state.settings.serverUrl = els.serverUrlInput.value.trim();
    state.settings.useServerOcr = els.useServerOcrCheck.checked;
    await chrome.storage.local.set({ pictextSettings: state.settings });
    els.settingsModal.classList.add("hidden");
    showToast("Settings saved!");
  });

  els.historyBtn.addEventListener("click", () => {
    renderHistoryDrawer();
    els.historyDrawer.classList.remove("hidden");
    els.historyBackdrop.classList.remove("hidden");
  });
  els.closeHistoryBtn.addEventListener("click", () => {
    els.historyDrawer.classList.add("hidden");
    els.historyBackdrop.classList.add("hidden");
  });
  els.historyBackdrop.addEventListener("click", () => {
    els.historyDrawer.classList.add("hidden");
    els.historyBackdrop.classList.add("hidden");
  });
  els.historySearchInput.addEventListener("input", renderHistoryDrawer);
  els.clearHistoryBtn.addEventListener("click", async () => {
    state.history = [];
    els.historyCount.textContent = "0";
    await chrome.storage.local.set({ pictextHistory: [] });
    renderHistoryDrawer();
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
  els.modeSelect.addEventListener("change", () => {
    const item = getActiveItem();
    if (!item) return;
    item.mode = els.modeSelect.value;
    runOcrForItem(item);
  });
  els.langSelect.addEventListener("change", () => {
    state.lang = els.langSelect.value;
    const item = getActiveItem();
    if (item) runOcrForItem(item);
  });
  els.overlayToggle.addEventListener("change", () => {
    state.showBoxes = els.overlayToggle.checked;
    renderOverlay(getActiveItem());
  });

  els.viewEditorBtn.addEventListener("click", () => {
    state.view = "editor";
    render();
  });
  els.viewLinesBtn.addEventListener("click", () => {
    state.view = "lines";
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
      }, 1500);
    }
  }

  els.copyAllBtn.addEventListener("click", triggerCopyAll);
  els.copyAllQueueBtn.addEventListener("click", () => {
    const combined = state.items
      .filter((it) => (it.editedText || "").trim())
      .map((it) => `=== ${it.filename} ===\n${it.editedText.trim()}`)
      .join("\n\n");
    copyText(combined, "Copied all pictures' text!");
  });

  els.downloadTxtBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item || !item.editedText) return showToast("No text to download.");
    const blob = new Blob([item.editedText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${item.filename.replace(/\.[^.]+$/, "") || "extracted"}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });

  els.fmtJoinBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.editedText = (item.editedText || "")
      .replace(/\r\n/g, "\n")
      .replace(/([^\n])\n([^\n])/g, "$1 $2")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    render();
  });
  els.fmtCleanBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.editedText = (item.editedText || "")
      .split(/\r?\n/)
      .map((l) => l.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .trim();
    render();
  });
  els.fmtStripBtn.addEventListener("click", () => {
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
    if (!item) return;
    item.editedText = item.rawText || "";
    render();
  });

  els.searchInput.addEventListener("input", () => {
    state.search = els.searchInput.value;
    if (state.view === "lines") {
      const item = getActiveItem();
      if (item) renderLinesView(item);
    } else if (state.search.trim()) {
      const idx = els.textEditor.value.toLowerCase().indexOf(state.search.trim().toLowerCase());
      if (idx !== -1) {
        els.textEditor.focus();
        els.textEditor.setSelectionRange(idx, idx + state.search.trim().length);
        els.searchInput.focus();
      }
    }
  });

  // Global drag & drop + Ctrl+V paste
  window.addEventListener("dragenter", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      dragDepth += 1;
      els.dropOverlay.classList.remove("hidden");
    }
  });
  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    if (dragDepth > 0) dragDepth -= 1;
    if (dragDepth === 0) els.dropOverlay.classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.classList.add("hidden");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      addFiles(e.dataTransfer.files);
    }
  });

  window.addEventListener("paste", async (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const ci of items) {
      if (ci.type && ci.type.startsWith("image/")) {
        const f = ci.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      await addFiles(files);
    }
  });

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "c") {
      if (getActiveItem()) {
        e.preventDefault();
        triggerCopyAll();
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "PENDING_JOB_READY") {
      consumePendingJob();
    }
  });

  initSettingsAndTheme().then(() => consumePendingJob());
})();
