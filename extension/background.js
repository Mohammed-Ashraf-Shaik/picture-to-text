const MENU_IMAGE = "pictext-extract-image";
const MENU_SNIP = "pictext-snip-region";

function registerMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_IMAGE,
      title: "PicText: Extract text from this picture",
      contexts: ["image"],
    });
    chrome.contextMenus.create({
      id: MENU_SNIP,
      title: "PicText: Snip & copy text from screen",
      contexts: ["page", "selection", "video", "frame"],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerMenus();
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

async function openPanelForWindow(windowId) {
  if (chrome.sidePanel && chrome.sidePanel.open && windowId) {
    try {
      await chrome.sidePanel.open({ windowId });
      return;
    } catch {
      // Fallback to tab if sidePanel.open is unsupported
    }
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL("panel.html?full=1") });
}

function arrayBufferToDataUrl(buffer, mimeType) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType || "image/png"};base64,${btoa(binary)}`;
}

async function fetchImageAsDataUrl(url) {
  if (url.startsWith("data:")) return url;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const blob = await resp.blob();
  const buf = await blob.arrayBuffer();
  return arrayBufferToDataUrl(buf, blob.type || "image/png");
}

async function setPendingJob(job) {
  await chrome.storage.local.set({
    pendingJob: { ...job, ts: Date.now() },
  });
  chrome.runtime.sendMessage({ type: "PENDING_JOB_READY" }).catch(() => {});
}

async function startSnipOnTab(tab) {
  if (!tab || !tab.id) return;
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["snip.js"],
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === MENU_IMAGE && info.srcUrl) {
    await openPanelForWindow(tab && tab.windowId);
    try {
      const dataUrl = await fetchImageAsDataUrl(info.srcUrl);
      const rawName = info.srcUrl.split("?")[0].split("/").pop() || "web-image.png";
      const filename = rawName.startsWith("data:") ? "web-image.png" : rawName.slice(0, 80);
      await setPendingJob({ kind: "image", dataUrl, filename });
    } catch (err) {
      await setPendingJob({ kind: "error", error: `Could not fetch image: ${err.message}` });
    }
    return;
  }

  if (info.menuItemId === MENU_SNIP && tab) {
    await startSnipOnTab(tab);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === "START_SNIP") {
    (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.id) {
          sendResponse({ ok: false, error: "No active webpage tab found." });
          return;
        }
        await startSnipOnTab(tab);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || "Cannot snip on this page (try a regular http/https tab)." });
      }
    })();
    return true;
  }

  if (msg.type === "CAPTURE_TAB") {
    (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab) {
          sendResponse({ ok: false, error: "No active tab." });
          return;
        }
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        sendResponse({ ok: true, dataUrl, filename: `tab-${Date.now()}.png` });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || "Could not capture tab." });
      }
    })();
    return true;
  }

  if (msg.type === "SNIP_COMPLETE" && sender.tab) {
    (async () => {
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" });
        await setPendingJob({
          kind: "crop",
          dataUrl,
          rect: msg.rect,
          dpr: msg.dpr || 1,
          filename: `snip-${Date.now()}.png`,
        });
        await openPanelForWindow(sender.tab.windowId);
      } catch (err) {
        await setPendingJob({ kind: "error", error: `Capture failed: ${err.message}` });
      }
    })();
    return false;
  }

  return false;
});
