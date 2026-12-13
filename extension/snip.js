(() => {
  if (window.__pictextSnipActive) return;
  window.__pictextSnipActive = true;

  const overlay = document.createElement("div");
  overlay.id = "__pictext_snip_overlay__";
  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483647",
    background: "rgba(15, 23, 42, 0.35)",
    cursor: "crosshair",
    userSelect: "none",
  });

  const banner = document.createElement("div");
  banner.textContent = "Drag over any text or image to extract · Press Esc to cancel";
  Object.assign(banner.style, {
    position: "fixed",
    top: "14px",
    left: "50%",
    transform: "translateX(-50%)",
    background: "#0f172a",
    color: "#ffffff",
    padding: "8px 16px",
    borderRadius: "999px",
    fontFamily: "system-ui, -apple-system, sans-serif",
    fontSize: "13px",
    fontWeight: "600",
    boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
    pointerEvents: "none",
  });

  const box = document.createElement("div");
  Object.assign(box.style, {
    position: "fixed",
    border: "2px solid #6366f1",
    background: "rgba(99, 102, 241, 0.16)",
    borderRadius: "4px",
    display: "none",
    pointerEvents: "none",
  });

  overlay.append(banner, box);
  document.documentElement.appendChild(overlay);

  let startX = 0;
  let startY = 0;
  let dragging = false;

  function cleanup() {
    window.__pictextSnipActive = false;
    window.removeEventListener("keydown", onKeyDown, true);
    overlay.remove();
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      cleanup();
    }
  }

  window.addEventListener("keydown", onKeyDown, true);

  overlay.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    box.style.left = `${startX}px`;
    box.style.top = `${startY}px`;
    box.style.width = "0px";
    box.style.height = "0px";
    box.style.display = "block";
  });

  overlay.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const x = Math.min(startX, e.clientX);
    const y = Math.min(startY, e.clientY);
    const w = Math.abs(e.clientX - startX);
    const h = Math.abs(e.clientY - startY);
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
  });

  overlay.addEventListener("mouseup", (e) => {
    if (!dragging) return;
    dragging = false;
    const x = Math.min(startX, e.clientX);
    const y = Math.min(startY, e.clientY);
    const width = Math.abs(e.clientX - startX);
    const height = Math.abs(e.clientY - startY);
    const dpr = window.devicePixelRatio || 1;
    cleanup();

    if (width < 8 || height < 8) return;

    // Wait two frames so overlay is fully repainted out before captureVisibleTab
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        chrome.runtime.sendMessage({
          type: "SNIP_COMPLETE",
          rect: { x, y, width, height },
          dpr,
        });
      });
    });
  });
})();
