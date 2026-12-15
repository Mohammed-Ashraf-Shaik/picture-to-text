(() => {
  "use strict";

  const state = {
    items: [],
    activeId: null,
    history: [],
    view: "editor", // "editor" | "lines"
    zoom: 1, // 1 = fit
    showOverlay: true,
    mono: false,
    language: "auto",
    search: "",
    dbConnected: true,
  };

  const els = {
    globalDropOverlay: document.getElementById("globalDropOverlay"),
    historyBackdrop: document.getElementById("historyBackdrop"),
    historyDrawer: document.getElementById("historyDrawer"),
    historyBtn: document.getElementById("historyBtn"),
    historyCountBadge: document.getElementById("historyCountBadge"),
    closeHistoryBtn: document.getElementById("closeHistoryBtn"),
    historySearchInput: document.getElementById("historySearchInput"),
    historyList: document.getElementById("historyList"),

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
  let saveTimer = null;
  let historySearchTimer = null;

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.remove("show");
    }, 2200);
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

  function updateStatusBadge() {
    const busyCount = state.items.filter((it) => it.isProcessing).length;
    els.statusBadge.classList.remove("busy", "warn");
    if (busyCount > 0) {
      els.statusBadge.textContent = busyCount > 1 ? `Scanning (${busyCount})...` : "Scanning...";
      els.statusBadge.classList.add("busy");
    } else if (!state.dbConnected) {
      els.statusBadge.textContent = "DB Offline";
      els.statusBadge.classList.add("warn");
    } else {
      els.statusBadge.textContent = "Ready · PostgreSQL";
    }
  }

  async function loadHealth() {
    try {
      const res = await fetch("/api/health");
      const data = await res.json();
      state.dbConnected = Boolean(data.db_connected);
      if (Array.isArray(data.languages)) {
        els.languageSelect.innerHTML = '<option value="auto">Auto</option>';
        for (const lang of data.languages) {
          const opt = document.createElement("option");
          opt.value = lang.tag;
          opt.textContent = lang.name || lang.tag;
          els.languageSelect.appendChild(opt);
        }
      }
      if (!data.db_connected && data.db_error) {
        els.statusBadge.title = `PostgreSQL error: ${data.db_error}`;
      }
      updateStatusBadge();
    } catch {
      state.dbConnected = false;
      els.statusBadge.textContent = "Offline";
      els.statusBadge.classList.add("warn");
    }
  }

  async function fetchHistory(query = "") {
    if (!state.dbConnected) return;
    try {
      const url = query ? `/api/history?q=${encodeURIComponent(query)}` : "/api/history";
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.json();
      if (data.ok && Array.isArray(data.items)) {
        state.history = data.items;
        if (!query) {
          els.historyCountBadge.textContent = String(data.items.length);
        }
        renderHistoryList();
      }
    } catch {
      // ignore transient network errors
    }
  }

  function openHistoryDrawer() {
    els.historyBackdrop.classList.remove("hidden");
    els.historyDrawer.classList.remove("hidden");
    fetchHistory(els.historySearchInput.value.trim());
    els.historySearchInput.focus();
  }

  function closeHistoryDrawer() {
    els.historyBackdrop.classList.add("hidden");
    els.historyDrawer.classList.add("hidden");
  }

  function renderHistoryList() {
    els.historyList.innerHTML = "";
    if (!state.dbConnected) {
      const msg = document.createElement("div");
      msg.className = "history-empty";
      msg.textContent = "PostgreSQL is not connected yet. Configure .env and run python manage.py migrate.";
      els.historyList.appendChild(msg);
      return;
    }
    if (!state.history.length) {
      const msg = document.createElement("div");
      msg.className = "history-empty";
      msg.textContent = els.historySearchInput.value.trim()
        ? "No saved pictures match your search."
        : "No saved pictures yet. Upload or paste a picture to save it here.";
      els.historyList.appendChild(msg);
      return;
    }

    for (const h of state.history) {
      const card = document.createElement("div");
      card.className = "history-card";

      const thumb = document.createElement("img");
      thumb.className = "history-thumb";
      thumb.src = h.preview_url || "";
      thumb.alt = "";

      const body = document.createElement("div");
      body.className = "history-body";

      const top = document.createElement("div");
      top.className = "history-top";

      const title = document.createElement("span");
      title.className = "history-title";
      title.textContent = h.filename;

      const meta = document.createElement("span");
      meta.className = "history-meta";
      meta.textContent = `${h.format} · ${h.line_count} lines`;

      top.append(title, meta);

      const snippet = document.createElement("div");
      snippet.className = "history-snippet";
      snippet.textContent = (h.edited_text || "").trim() || "(No text detected)";

      const actions = document.createElement("div");
      actions.className = "history-actions";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-secondary btn-xs";
      copyBtn.textContent = "Copy Text";
      copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        copyText(h.edited_text, `Copied text from ${h.filename}`);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-ghost btn-xs";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        await deleteHistoryItem(h.id);
      });

      actions.append(copyBtn, delBtn);
      body.append(top, snippet, actions);
      card.append(thumb, body);

      card.addEventListener("click", async () => {
        await openHistoryItem(h.id);
        closeHistoryDrawer();
      });

      els.historyList.appendChild(card);
    }
  }

  async function openHistoryItem(docId) {
    const existing = state.items.find((it) => it.dbId === docId);
    if (existing) {
      state.activeId = existing.id;
      state.zoom = 1;
      render();
      return;
    }

    try {
      const res = await fetch(`/api/history/${docId}`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Could not load saved picture");
      }
      const item = {
        id: `db-${data.id}`,
        dbId: data.id,
        filename: data.filename,
        originalBase64: data.preview_url || "",
        mode: data.mode || "auto",
        rotate: data.rotate || 0,
        page: data.page || 0,
        pageCount: data.page_count || 1,
        result: data,
        editedText: data.edited_text ?? data.text ?? "",
        isProcessing: false,
        error: null,
      };
      state.items.unshift(item);
      state.activeId = item.id;
      state.zoom = 1;
      render();
    } catch (err) {
      showToast(err.message || "Failed to load saved item");
    }
  }

  async function deleteHistoryItem(docId) {
    try {
      const res = await fetch(`/api/history/${docId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete");
      state.history = state.history.filter((x) => x.id !== docId);
      const localIdx = state.items.findIndex((it) => it.dbId === docId);
      if (localIdx !== -1) {
        const removed = state.items[localIdx];
        state.items.splice(localIdx, 1);
        if (state.activeId === removed.id) {
          state.activeId = state.items[localIdx]?.id || state.items[localIdx - 1]?.id || null;
        }
      }
      els.historyCountBadge.textContent = String(state.history.length);
      renderHistoryList();
      render();
      showToast("Deleted from history");
    } catch (err) {
      showToast(err.message || "Delete failed");
    }
  }

  function scheduleSaveEditedText(item) {
    if (!item || !item.dbId || !state.dbConnected) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await fetch(`/api/history/${item.dbId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ edited_text: item.editedText }),
        });
        fetchHistory(els.historySearchInput.value.trim());
      } catch {
        // silent background save failure
      }
    }, 450);
  }

  function getActiveItem() {
    return state.items.find((it) => it.id === state.activeId) || null;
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

  let tesseractPromise = null;

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tesseractPromise) return tesseractPromise;
    tesseractPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      s.async = true;
      s.onload = () => resolve(window.Tesseract);
      s.onerror = () => reject(new Error("Failed to load Tesseract.js OCR library"));
      document.head.appendChild(s);
    });
    return tesseractPromise;
  }

  function mapTesseractLang(lang) {
    if (!lang || lang === "auto") return "eng";
    if (lang.startsWith("en")) return "eng";
    return lang;
  }

  async function runClientTesseractOcr(prepData, existingDocId) {
    const t0 = performance.now();
    const Tesseract = await loadTesseract();
    const langCode = mapTesseractLang(prepData.language);
    const result = await Tesseract.recognize(prepData.ocr_data_url, langCode);

    const sx = prepData.scale_x || 1;
    const sy = prepData.scale_y || 1;
    const rawLines = (result && result.data && result.data.lines) || [];
    const lines = rawLines
      .map((l) => {
        const txt = (l.text || "").trim();
        const b = l.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
        const words = (l.words || []).map((w) => {
          const wb = w.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
          return {
            text: (w.text || "").trim(),
            x: +(wb.x0 / sx).toFixed(2),
            y: +(wb.y0 / sy).toFixed(2),
            w: +((wb.x1 - wb.x0) / sx).toFixed(2),
            h: +((wb.y1 - wb.y0) / sy).toFixed(2),
          };
        });
        return {
          text: txt,
          bbox: {
            x: +(b.x0 / sx).toFixed(2),
            y: +(b.y0 / sy).toFixed(2),
            w: +((b.x1 - b.x0) / sx).toFixed(2),
            h: +((b.y1 - b.y0) / sy).toFixed(2),
          },
          words,
        };
      })
      .filter((l) => l.text.length > 0);

    const text = lines.map((l) => l.text).join("\n") || ((result && result.data && result.data.text) || "").trim();
    const durationMs = +(performance.now() - t0).toFixed(1);

    const payload = {
      doc_id: existingDocId || prepData.id || null,
      filename: prepData.filename,
      format: prepData.format,
      width: prepData.width,
      height: prepData.height,
      page: prepData.page,
      page_count: prepData.page_count,
      mode: prepData.mode,
      rotate: prepData.rotate,
      language: langCode,
      text_angle: 0,
      duration_ms: durationMs,
      text,
      lines,
      preview_data_url: prepData.preview_data_url,
    };

    try {
      const saveRes = await fetch("/api/ocr/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (saveRes.ok) {
        const saved = await saveRes.json();
        if (saved && saved.ok && saved.id) {
          return saved;
        }
      }
    } catch {
      // still return extracted text even if DB persistence is unavailable
    }

    return {
      ok: true,
      saved: false,
      filename: prepData.filename,
      format: prepData.format,
      width: prepData.width,
      height: prepData.height,
      page: prepData.page,
      page_count: prepData.page_count,
      mode: prepData.mode,
      rotate: prepData.rotate,
      language: langCode,
      text_angle: 0,
      duration_ms: durationMs,
      text,
      edited_text: text,
      lines,
      preview_data_url: prepData.preview_data_url,
    };
  }

  async function runOcrForItem(item) {
    item.isProcessing = true;
    item.error = null;
    updateStatusBadge();
    render();

    try {
      let res;
      if (item.dbId) {
        res = await fetch(`/api/history/${item.dbId}/rescan`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: item.mode,
            rotate: item.rotate,
            language: state.language,
            page: item.page,
          }),
        });
      } else {
        res = await fetch("/api/ocr", {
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
      }

      let data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to extract text");
      }
      if (data.needs_client_ocr) {
        data = await runClientTesseractOcr(data, item.dbId);
      }
      item.dbId = data.id || item.dbId;
      item.result = data;
      item.editedText = data.edited_text ?? data.text ?? "";
      item.pageCount = data.page_count || 1;
      item.page = data.page || 0;
      fetchHistory(els.historySearchInput.value.trim());
    } catch (err) {
      item.error = err.message || "OCR error";
      showToast(item.error);
    } finally {
      item.isProcessing = false;
      updateStatusBadge();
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
          dbId: null,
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

  function getPreviewSrc(item) {
    if (!item) return "";
    if (item.result && item.result.preview_url) return item.result.preview_url;
    if (item.result && item.result.preview_data_url) return item.result.preview_data_url;
    return item.originalBase64 || "";
  }

  function renderQueue() {
    els.queueList.innerHTML = "";
    for (const item of state.items) {
      const el = document.createElement("div");
      el.className = `queue-item${item.id === state.activeId ? " active" : ""}`;
      el.title = item.filename;

      const thumb = document.createElement("img");
      thumb.className = "queue-thumb";
      thumb.src = getPreviewSrc(item);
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
      rm.title = "Close from strip";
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
      const savedTag = item.dbId ? " · Saved" : "";
      els.ocrTiming.textContent = `${item.result.language} · ${item.result.duration_ms} ms${savedTag}`;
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

    const previewSrc = getPreviewSrc(item);
    if (previewSrc && els.previewImg.getAttribute("src") !== previewSrc) {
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

  els.historyBtn.addEventListener("click", openHistoryDrawer);
  els.closeHistoryBtn.addEventListener("click", closeHistoryDrawer);
  els.historyBackdrop.addEventListener("click", closeHistoryDrawer);
  els.historySearchInput.addEventListener("input", () => {
    clearTimeout(historySearchTimer);
    historySearchTimer = setTimeout(() => {
      fetchHistory(els.historySearchInput.value.trim());
    }, 200);
  });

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

  window.addEventListener("dragleave", () => {
    if (dragDepth > 0) dragDepth -= 1;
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

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.historyDrawer.classList.contains("hidden")) {
      closeHistoryDrawer();
    }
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
    scheduleSaveEditedText(item);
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

  els.fmtJoinBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.editedText = (item.editedText || "")
      .replace(/\r\n/g, "\n")
      .replace(/([^\n])\n([^\n])/g, "$1 $2")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    scheduleSaveEditedText(item);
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
    scheduleSaveEditedText(item);
    render();
  });

  els.fmtStripEmptyBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item) return;
    item.editedText = (item.editedText || "")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .join("\n");
    scheduleSaveEditedText(item);
    render();
  });

  els.fmtResetBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (!item || !item.result) return;
    item.editedText = item.result.text || "";
    scheduleSaveEditedText(item);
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

  // IEEE-winners Shell Controls: Sidebar, Font Scaler, Outdoor High-Contrast
  const appSidebar = document.getElementById("appSidebar");
  const sidebarToggleBtn = document.getElementById("sidebarToggleBtn");
  const brandHomeBtn = document.getElementById("brandHomeBtn");
  const navStudioBtn = document.getElementById("navStudioBtn");
  const navUploadBtn = document.getElementById("navUploadBtn");
  const navPasteBtn = document.getElementById("navPasteBtn");
  const navHistoryBtn = document.getElementById("navHistoryBtn");
  const contrastBtn = document.getElementById("contrastBtn");

  if (sidebarToggleBtn && appSidebar) {
    sidebarToggleBtn.addEventListener("click", () => {
      appSidebar.classList.toggle("collapsed");
    });
  }
  if (brandHomeBtn) {
    brandHomeBtn.addEventListener("click", () => {
      state.items = [];
      state.activeId = null;
      render();
    });
  }
  if (navStudioBtn) {
    navStudioBtn.addEventListener("click", () => {
      closeHistoryDrawer();
    });
  }
  if (navUploadBtn) navUploadBtn.addEventListener("click", () => els.fileInput.click());
  if (navPasteBtn) navPasteBtn.addEventListener("click", pasteFromClipboardButton);
  if (navHistoryBtn) navHistoryBtn.addEventListener("click", openHistoryDrawer);

  document.querySelectorAll(".scale-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const scale = btn.dataset.scale || "normal";
      document.documentElement.setAttribute("data-font-scale", scale);
      document.querySelectorAll(".scale-btn").forEach((b) => b.classList.toggle("active", b === btn));
      localStorage.setItem("pictext_font_scale", scale);
    });
  });
  const savedScale = localStorage.getItem("pictext_font_scale");
  if (savedScale) {
    document.documentElement.setAttribute("data-font-scale", savedScale);
    document.querySelectorAll(".scale-btn").forEach((b) => b.classList.toggle("active", b.dataset.scale === savedScale));
  }

  if (contrastBtn) {
    const savedContrast = localStorage.getItem("pictext_outdoor_contrast") === "1";
    document.documentElement.classList.toggle("outdoor-contrast", savedContrast);
    contrastBtn.addEventListener("click", () => {
      const active = document.documentElement.classList.toggle("outdoor-contrast");
      localStorage.setItem("pictext_outdoor_contrast", active ? "1" : "0");
      showToast(active ? "Outdoor High-Contrast ON (WCAG AAA)" : "Outdoor High-Contrast OFF");
    });
  }

  loadHealth().then(() => fetchHistory());
})();
