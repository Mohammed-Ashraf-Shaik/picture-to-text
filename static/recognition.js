// Browser OCR is loaded only when the server asks for it. The queue in app.js
// serializes scans so one WebAssembly worker can serve an entire batch.
const PicTextOCR = (() => {
  "use strict";
  const base = new URL(document.currentScript.dataset.engine, location.href);
  const asset = name => new URL(name, base).href;
  let worker;
  let workerLanguage;
  let report;
  let fail;

  async function request(url, options = {}) {
    let response;
    try {
      response = await fetch(url, options);
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new Error("Connection lost. Check your network and try again.");
    }
    if (response.status === 413) throw new Error("Picture too large for the server. Try a smaller image.");
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) throw new Error(data?.error || "The server could not complete this request.");
    return data;
  }

  function post(url, body, signal) {
    const form = body instanceof FormData;
    return request(url, {
      method: "POST", signal,
      headers: form ? {} : { "Content-Type": "application/json" },
      body: form ? body : JSON.stringify(body),
    });
  }

  async function rasterizeSvg(file) {
    if (file.type !== "image/svg+xml" && !/\.svg$/i.test(file.name)) return file;
    const img = new Image();
    img.src = URL.createObjectURL(file.slice(0, file.size, "image/svg+xml"));
    try {
      await img.decode();
      const scale = Math.min(4, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!png) throw new Error();
      return new File([png], file.name.replace(/\.svg$/i, ".png"), { type: "image/png" });
    } catch {
      throw new Error("Could not open the SVG. Export it as a PNG and try again.");
    } finally {
      URL.revokeObjectURL(img.src);
    }
  }

  function loadEngine() {
    if (window.Tesseract) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = asset("tesseract.min.js");
      script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load the text reader. Check your connection and retry."));
      document.head.append(script);
    });
  }

  function release() {
    worker?.terminate();
    worker = null;
    workerLanguage = null;
  }

  async function recognize(source, language, progress, signal) {
    const lang = language === "auto" || /^en(-|$)/i.test(language) ? "eng" : language;
    report = progress;
    let timer;
    const interruption = new Promise((_, reject) => {
      fail = () => reject(new Error("Could not load the text reader or language. Check your connection and retry."));
      timer = setTimeout(() => reject(new Error("Scanning took too long. Try a smaller picture.")), 120000);
    });
    const abort = () => fail?.();
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (workerLanguage !== lang) {
        release();
        report("Loading text reader…");
        await Promise.race([loadEngine(), interruption]);
        const options = {
          workerPath: asset("worker.min.js"),
          corePath: asset("tesseract-core-lstm.wasm.js"),
          workerBlobURL: false,
          errorHandler: () => fail?.(),
          logger: ({ status, progress }) => {
            if (status === "recognizing text") report(`Reading text · ${Math.round(progress * 100)}%`);
          },
        };
        if (lang === "eng") options.langPath = asset("lang");
        worker = await Promise.race([Tesseract.createWorker(lang, 1, options), interruption]);
        workerLanguage = lang;
      }
      report("Reading text…");
      const { data } = await Promise.race([worker.recognize(source), interruption]);
      return data;
    } catch (error) {
      release();
      if (error instanceof Error) throw error;
      throw new Error("Could not read the image. Try another language or scan mode.");
    } finally {
      clearTimeout(timer);
      fail = null;
      signal.removeEventListener("abort", abort);
    }
  }

  function lineData(data, sx, sy) {
    const scaled = ({ x0, y0, x1, y1 }) => ({
      x: x0 / sx, y: y0 / sy, w: (x1 - x0) / sx, h: (y1 - y0) / sy,
    });
    return (data.lines || []).filter(line => line.text.trim()).map(line => ({
      text: line.text.trim(),
      bbox: scaled(line.bbox),
      words: (line.words || []).map(word => ({ text: word.text, ...scaled(word.bbox) })),
    }));
  }

  async function scan(item, options, progress, signal) {
    const start = performance.now();
    let prepared;
    progress("Preparing picture…");
    if (item.dbId) {
      prepared = await post(`/api/history/${item.dbId}/rescan`, options, signal);
    } else {
      const form = new FormData();
      form.append("file", await rasterizeSvg(item.file));
      for (const [key, value] of Object.entries(options)) form.append(key, value);
      form.append("save", item.save);
      prepared = await post("/api/ocr", form, signal);
    }
    if (!prepared.needs_client_ocr) return prepared;

    const { ocr_data_url, scale_x, scale_y, needs_client_ocr, ...metadata } = prepared;
    const data = await recognize(ocr_data_url, metadata.language, progress, signal);
    const lines = lineData(data, scale_x, scale_y);
    const text = lines.map(line => line.text).join("\n") || data.text.trim();
    const result = {
      ...metadata, text, lines, doc_id: item.dbId,
      duration_ms: Math.round(performance.now() - start),
    };
    if (item.save && !signal.aborted) {
      progress("Saving scan…");
      let body = result;
      if (metadata.page_count > 1 && !item.dbId) {
        body = new FormData();
        body.append("result", JSON.stringify(result));
        body.append("source", item.file);
      }
      try {
        const saved = await post("/api/ocr/save?compact=1", body, signal);
        // Keep the existing preview instead of downloading the same picture again.
        if (saved.saved) return { ...result, ...saved, edited_text: text };
      } catch (error) {
        if (signal.aborted) throw error;
        // The user can still copy or export the result if history is unavailable.
      }
    }
    return { ...result, saved: false, edited_text: text };
  }

  return { request, scan, release };
})();
