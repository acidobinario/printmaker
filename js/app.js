import {
  HPLPPClient,
  SERVICE_UUID,
  TX_CHAR_UUID,
  RX_CHAR_UUID,
  PRINT_STATUS_LABELS,
  BATTERY_STATUS_LABELS,
  SUPPLY_TYPE_LABELS,
  CAP_STATUS_LABELS,
  QUEUE_STATUS_LABELS,
} from "./hplpp-client.js";

const STORAGE_KEY = "printmaker.lastDevice";
const PRINT_HEAD_HEIGHT = 150;

const el = (id) => document.getElementById(id);

const statusDot = el("statusDot");
const statusText = el("statusText");
const connectBtn = el("connectBtn");
const disconnectBtn = el("disconnectBtn");
const reconnectBtn = el("reconnectBtn");
const unsupportedBanner = el("unsupportedBanner");
const printBtn = el("printBtn");
const copiesInput = el("copiesInput");
const progressWrap = el("progressWrap");
const progressFill = el("progressFill");
const progressLabel = el("progressLabel");
const logPanel = el("logPanel");
const refreshStatusBtn = el("refreshStatusBtn");
const statusDashboard = el("statusDashboard");

let device = null;
let hplpp = null;
let currentJpegBytes = null; // Uint8Array ready to send, from whichever tab is active
let activeTab = "image";

// --- Logging ---------------------------------------------------------------

function log(level, msg) {
  const line = document.createElement("div");
  line.className = `log-line log-${level}`;
  const time = new Date().toLocaleTimeString();
  line.textContent = `[${time}] ${msg}`;
  logPanel.appendChild(line);
  logPanel.scrollTop = logPanel.scrollHeight;
  if (level === "error") console.error(msg);
}

// --- Connection state UI ----------------------------------------------------

function setConnectionState(state, label) {
  statusDot.className = "status-dot" + (state ? ` ${state}` : "");
  statusText.textContent = label;
  const connected = state === "connected";
  connectBtn.hidden = connected;
  disconnectBtn.hidden = !connected;
  reconnectBtn.hidden = connected || !getStoredDevice();
  printBtn.disabled = !connected || !currentJpegBytes;
  refreshStatusBtn.disabled = !connected;
}

function getStoredDevice() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function storeDevice(d) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ id: d.id, name: d.name }));
  } catch {
    // Ignore storage failures (private browsing, quota, etc.)
  }
}

// --- Bluetooth connect / disconnect -----------------------------------------

async function bindDevice(bleDevice) {
  device = bleDevice;
  device.addEventListener("gattserverdisconnected", onDisconnected);

  setConnectionState("connecting", `Connecting to ${device.name || "printer"}...`);

  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(SERVICE_UUID);
  const txChar = await service.getCharacteristic(TX_CHAR_UUID);
  const rxChar = await service.getCharacteristic(RX_CHAR_UUID);

  hplpp = new HPLPPClient(txChar, rxChar, { onLog: log });
  await hplpp.performHandshake();

  storeDevice(device);
  setConnectionState("connected", `Connected: ${device.name || device.id}`);
  log("success", `Connected to ${device.name || device.id}`);
}

async function connectFresh() {
  if (!navigator.bluetooth) return;
  try {
    // We don't know the printer's exact advertised name or whether it puts
    // its GATT service UUID in the advertisement packet at all (many BLE
    // peripherals only expose custom services after connecting), so a
    // filtered requestDevice() can silently show an empty chooser even
    // though the printer is on and advertising. acceptAllDevices sidesteps
    // that: it lists every nearby Bluetooth device and lets you pick the
    // printer by whatever name it actually broadcasts. optionalServices is
    // still required for the page to be allowed to touch our GATT service
    // after you pick it.
    const bleDevice = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [SERVICE_UUID],
    });
    await bindDevice(bleDevice);
  } catch (err) {
    if (err.name === "NotFoundError") {
      // User cancelled the chooser; not an error worth surfacing loudly.
      setConnectionState(null, "Not connected");
      return;
    }
    log("error", `Connection failed: ${err.message || err}`);
    setConnectionState("error", "Connection failed");
  }
}

async function connectRemembered() {
  const stored = getStoredDevice();
  if (!stored || !navigator.bluetooth?.getDevices) {
    return connectFresh();
  }
  try {
    const known = await navigator.bluetooth.getDevices();
    const match = known.find((d) => d.id === stored.id);
    if (!match) {
      log("warning", "Previously remembered printer is no longer authorized. Scanning instead.");
      return connectFresh();
    }
    await bindDevice(match);
  } catch (err) {
    log("warning", `Quick reconnect failed (${err.message || err}). Falling back to scan.`);
    await connectFresh();
  }
}

function onDisconnected() {
  hplpp = null;
  setConnectionState(null, "Disconnected");
  log("warning", "Printer disconnected.");
}

function disconnect() {
  if (device?.gatt?.connected) {
    device.gatt.disconnect();
  }
  hplpp = null;
  setConnectionState(null, "Not connected");
}

// --- Status dashboard --------------------------------------------------------

function renderStatus(status) {
  statusDashboard.innerHTML = "";
  const flags = status.systemFlags;

  const item = (iconId, label, value, tone) => {
    const wrap = document.createElement("div");
    wrap.className = "status-item" + (tone ? ` status-${tone}` : "");

    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#icon-${iconId}`);
    icon.appendChild(use);

    const text = document.createElement("div");
    text.className = "text";
    const l = document.createElement("span");
    l.className = "label";
    l.textContent = label;
    const v = document.createElement("span");
    v.className = "value";
    v.textContent = value;
    text.append(l, v);

    wrap.append(icon, text);
    statusDashboard.appendChild(wrap);
  };

  item(
    "printer",
    "Printer State",
    status.printStatus !== undefined ? (PRINT_STATUS_LABELS[status.printStatus] || `Unknown (${status.printStatus})`) : "Not reported",
    flags?.outOfPaper ? "bad" : undefined
  );

  if (status.batteryLevel !== undefined || status.batteryStatus !== undefined) {
    const batStat = BATTERY_STATUS_LABELS[status.batteryStatus] || (status.batteryStatus !== undefined ? `Unknown (${status.batteryStatus})` : "");
    item(
      "battery",
      "Battery",
      `${status.batteryLevel ?? "?"}% ${batStat ? `(${batStat})` : ""}`.trim(),
      flags?.batteryCritical ? "bad" : flags?.lowBattery ? "warn" : undefined
    );
  } else {
    item("battery", "Battery", "Not reported");
  }

  item("gauge", "Print Progress", status.printProgress !== undefined ? `${status.printProgress}%` : "Not reported");
  item("hash", "Current Job ID", status.currentJob !== undefined ? String(status.currentJob) : "Not reported");
  item("layers", "Queue State", status.queueStatus !== undefined ? (QUEUE_STATUS_LABELS[status.queueStatus] || `Unknown (${status.queueStatus})`) : "Not reported");

  if (status.supplyLevel !== undefined || status.supplyType !== undefined) {
    const typeStr = SUPPLY_TYPE_LABELS[status.supplyType] || `Unknown (${status.supplyType})`;
    item("droplet", "Ink Level", `${status.supplyLevel ?? "?"}% (${typeStr})`, flags?.lowOnSupplies ? "warn" : undefined);
  } else {
    item("droplet", "Ink Level", "Not reported");
  }

  item("shield", "Printhead Cover", status.capStatus !== undefined ? (CAP_STATUS_LABELS[status.capStatus] || `Unknown (${status.capStatus})`) : "Not reported");

  const alerts = document.createElement("div");
  alerts.className = "alert-list";
  const messages = [];
  if (flags) {
    if (flags.timeInvalid) messages.push("Device system time is invalid/not set.");
    if (flags.batteryCritical) messages.push("Battery is critically low!");
    if (flags.lowBattery) messages.push("Battery is low.");
    if (flags.lowOnSupplies) messages.push("Ink supply is low.");
    if (flags.outOfPaper) messages.push("Out of paper.");
    if (flags.printBusy) messages.push("Printer is busy.");
  }
  if (messages.length) {
    for (const m of messages) {
      const a = document.createElement("div");
      a.className = "alert-item";
      a.textContent = m;
      alerts.appendChild(a);
    }
  } else {
    const a = document.createElement("div");
    a.className = "alert-item clear";
    a.textContent = "All systems clear. No warnings.";
    alerts.appendChild(a);
  }
  statusDashboard.appendChild(alerts);
}

async function refreshStatus() {
  if (!hplpp) return;
  refreshStatusBtn.disabled = true;
  try {
    const status = await hplpp.readStatus();
    renderStatus(status);
  } catch (err) {
    log("error", `Failed to retrieve status: ${err.message || err}`);
  } finally {
    refreshStatusBtn.disabled = false;
  }
}

// --- Shared transform engine (zoom / rotate / pan / print length) ------------
//
// Both the Image and Text tabs work the same way under the hood: a "source"
// layer of some natural pixel size gets composited onto a fixed-height
// (150px, matching the printhead) output canvas, with a user-controlled
// zoom/rotation/pan/print-length on top. Image and Text just differ in how
// their source layer gets built.

function createTransformState() {
  return { source: null, naturalW: 0, naturalH: PRINT_HEAD_HEIGHT, zoom: 1, rotation: 0, offsetX: 0, offsetY: 0, canvasWidth: null };
}

function wrapAngle(deg) {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

function renderComposite(outputCanvas, state) {
  if (!state.source) return null;

  const scale = (PRINT_HEAD_HEIGHT / state.naturalH) * state.zoom;
  const canvasWidth = state.canvasWidth ?? Math.max(1, Math.round(state.naturalW * scale));

  outputCanvas.width = canvasWidth;
  outputCanvas.height = PRINT_HEAD_HEIGHT;
  const ctx = outputCanvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvasWidth, PRINT_HEAD_HEIGHT);

  const drawW = state.naturalW * scale;
  const drawH = state.naturalH * scale;

  ctx.save();
  ctx.translate(canvasWidth / 2 + state.offsetX, PRINT_HEAD_HEIGHT / 2 + state.offsetY);
  ctx.rotate((state.rotation * Math.PI) / 180);
  ctx.drawImage(state.source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  return canvasWidth;
}

function attachPanHandlers(canvas, state, onChange) {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener("pointerdown", (e) => {
    if (!state.source) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rect = canvas.getBoundingClientRect();
    const dxCss = e.clientX - lastX;
    const dyCss = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    state.offsetX += rect.width ? dxCss * (canvas.width / rect.width) : dxCss;
    state.offsetY += rect.height ? dyCss * (canvas.height / rect.height) : dyCss;
    onChange();
  });
  const endDrag = () => {
    dragging = false;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", endDrag);
}

function setupTransformControls(prefix, state, canvas, onChange) {
  const zoomInput = el(`${prefix}Zoom`);
  const rotationInput = el(`${prefix}Rotation`);
  const rotateCCW = el(`${prefix}RotateCCW`);
  const rotateCW = el(`${prefix}RotateCW`);
  const widthInput = el(`${prefix}Width`);
  const fitBtn = el(`${prefix}FitBtn`);
  const resetBtn = el(`${prefix}ResetBtn`);

  function syncInputsFromState() {
    zoomInput.value = Math.round(state.zoom * 100);
    rotationInput.value = state.rotation;
    if (state.canvasWidth != null) widthInput.value = state.canvasWidth;
  }

  function rerender() {
    const usedWidth = renderComposite(canvas, state);
    if (usedWidth != null && state.canvasWidth == null) widthInput.value = usedWidth;
    onChange();
  }

  zoomInput.addEventListener("input", () => {
    state.zoom = Number(zoomInput.value) / 100;
    rerender();
  });
  rotationInput.addEventListener("input", () => {
    state.rotation = Number(rotationInput.value);
    rerender();
  });
  rotateCCW.addEventListener("click", () => {
    state.rotation = wrapAngle(state.rotation - 90);
    rotationInput.value = state.rotation;
    rerender();
  });
  rotateCW.addEventListener("click", () => {
    state.rotation = wrapAngle(state.rotation + 90);
    rotationInput.value = state.rotation;
    rerender();
  });
  widthInput.addEventListener("change", () => {
    const v = Math.round(Number(widthInput.value));
    state.canvasWidth = Number.isFinite(v) && v > 0 ? v : null;
    rerender();
  });
  fitBtn.addEventListener("click", () => {
    state.canvasWidth = null;
    rerender();
  });
  resetBtn.addEventListener("click", () => {
    state.zoom = 1;
    state.rotation = 0;
    state.offsetX = 0;
    state.offsetY = 0;
    state.canvasWidth = null;
    syncInputsFromState();
    rerender();
  });

  attachPanHandlers(canvas, state, rerender);

  return { rerender, syncInputsFromState };
}

// --- Image tab ---------------------------------------------------------------

const imageInput = el("imageInput");
const imageCanvas = el("imageCanvas");
const imageEmptyMsg = el("imageEmptyMsg");
const imgTransformControls = el("imgTransformControls");

const imageState = createTransformState();
const imageTransform = setupTransformControls("img", imageState, imageCanvas, () => {
  if (activeTab === "image") commitCanvasAsPrintSource(imageCanvas);
});

imageInput.addEventListener("change", async () => {
  const file = imageInput.files?.[0];
  if (!file) return;

  const bitmap = await createImageBitmap(file);
  imageState.source = bitmap;
  imageState.naturalW = bitmap.width;
  imageState.naturalH = bitmap.height;
  imageState.zoom = 1;
  imageState.rotation = 0;
  imageState.offsetX = 0;
  imageState.offsetY = 0;
  imageState.canvasWidth = null;

  imageEmptyMsg.hidden = true;
  imageCanvas.hidden = false;
  imgTransformControls.hidden = false;

  imageTransform.syncInputsFromState();
  imageTransform.rerender();
  log("info", `Image loaded (${bitmap.width}x${bitmap.height}). Drag to reposition, or use zoom/rotate/length, then Print.`);
});

// --- Text tab ------------------------------------------------------------------

const textInput = el("textInput");
const fontSizeInput = el("fontSizeInput");
const textAlignInput = el("textAlignInput");
const boldInput = el("boldInput");
const fontFamilyInput = el("fontFamilyInput");
const textColorInput = el("textColorInput");
const bgColorInput = el("bgColorInput");
const textCanvas = el("textCanvas");

const textState = createTransformState();
const textTransform = setupTransformControls("txt", textState, textCanvas, () => {
  if (activeTab === "text") commitCanvasAsPrintSource(textCanvas);
});

function buildTextSource() {
  const text = textInput.value || "";
  const fontSize = Number(fontSizeInput.value);
  const align = textAlignInput.value;
  const bold = boldInput.checked;
  const font = `${bold ? "bold " : ""}${fontSize}px ${fontFamilyInput.value}`;

  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  mctx.font = font;
  const textWidth = mctx.measureText(text || " ").width;
  const padding = fontSize * 0.6;
  const naturalW = Math.max(1, Math.round(textWidth + padding * 2));
  const naturalH = PRINT_HEAD_HEIGHT;

  const source = document.createElement("canvas");
  source.width = naturalW;
  source.height = naturalH;
  const ctx = source.getContext("2d");
  ctx.fillStyle = bgColorInput.value;
  ctx.fillRect(0, 0, naturalW, naturalH);
  ctx.fillStyle = textColorInput.value;
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.textAlign = align === "center" ? "center" : "left";
  const x = align === "center" ? naturalW / 2 : padding;
  ctx.fillText(text, x, naturalH / 2);

  return { source, naturalW, naturalH };
}

function rebuildTextSourceAndRender() {
  const { source, naturalW, naturalH } = buildTextSource();
  textState.source = source;
  textState.naturalW = naturalW;
  textState.naturalH = naturalH;
  textTransform.rerender();
}

let textRenderTimer = null;
function scheduleTextRender() {
  clearTimeout(textRenderTimer);
  textRenderTimer = setTimeout(rebuildTextSourceAndRender, 120);
}

[textInput, fontSizeInput, textAlignInput, boldInput, fontFamilyInput, textColorInput, bgColorInput].forEach((input) => {
  input.addEventListener("input", scheduleTextRender);
});

// --- Shared canvas -> JPEG bytes ---------------------------------------------

function commitCanvasAsPrintSource(canvas) {
  return new Promise((resolve) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          resolve();
          return;
        }
        const buf = await blob.arrayBuffer();
        currentJpegBytes = new Uint8Array(buf);
        printBtn.disabled = !hplpp || !currentJpegBytes;
        resolve();
      },
      "image/jpeg",
      1.0
    );
  });
}

// --- Tabs ----------------------------------------------------------------------

document.querySelectorAll(".tab").forEach((tabBtn) => {
  tabBtn.addEventListener("click", async () => {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.toggle("active", t === tabBtn);
      t.setAttribute("aria-selected", t === tabBtn ? "true" : "false");
    });
    activeTab = tabBtn.dataset.tab;
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.hidden = p.id !== `panel-${activeTab}`;
    });

    if (activeTab === "text") {
      rebuildTextSourceAndRender();
    } else if (activeTab === "image" && imageState.source) {
      imageTransform.rerender();
    }
  });
});

// --- Print -----------------------------------------------------------------------

printBtn.addEventListener("click", async () => {
  if (!hplpp || !currentJpegBytes) return;
  const copies = Math.max(1, Math.min(20, Number(copiesInput.value) || 1));

  printBtn.disabled = true;
  progressWrap.hidden = false;
  progressFill.style.width = "0%";
  progressLabel.textContent = "0%";

  try {
    await hplpp.printImage(currentJpegBytes, copies, (sent, total) => {
      const pct = total ? Math.round((sent / total) * 100) : 0;
      progressFill.style.width = `${pct}%`;
      progressLabel.textContent = `${pct}%`;
    });
    log("success", "Print job sent successfully.");
  } catch (err) {
    log("error", `Print failed: ${err.message || err}`);
  } finally {
    printBtn.disabled = !currentJpegBytes;
    setTimeout(() => {
      progressWrap.hidden = true;
    }, 1500);
  }
});

// --- Wiring ------------------------------------------------------------------------

connectBtn.addEventListener("click", connectFresh);
reconnectBtn.addEventListener("click", connectRemembered);
disconnectBtn.addEventListener("click", disconnect);
refreshStatusBtn.addEventListener("click", refreshStatus);

async function init() {
  if (!navigator.bluetooth) {
    unsupportedBanner.hidden = false;
    connectBtn.disabled = true;
    log("error", "Web Bluetooth is not available in this browser.");
    return;
  }

  setConnectionState(null, "Not connected");
  rebuildTextSourceAndRender();

  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("sw.js");
    } catch (err) {
      console.warn("Service worker registration failed:", err);
    }
  }
}

init();
