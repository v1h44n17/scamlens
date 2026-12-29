// public/app.js — ScamLens UI: state, image intake, /api/analyze call, events.
// All model output is inserted with textContent / createElement only (never innerHTML).
import { SAMPLES, loadSampleImage } from "./samples.js";
import { h, reducedMotion, scrollToNode } from "./dom.js";
import { renderResult, showError } from "./render.js";
import { showLoading } from "./loading.js";
import { showToast, showReport, initReport } from "./report.js";
import { compressImage } from "./image.js";
import { loadSavedSample, SAMPLE_TIMEOUT_MS, SAMPLE_BUSY_MESSAGE } from "./saved.js";

const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $("dropzone"), hint: $("dropzone-hint"), preview: $("preview"), previewImg: $("preview-img"),
  previewRemove: $("preview-remove"), previewChange: $("preview-change"), fileName: $("file-name"), fileSize: $("file-size"),
  fileInput: $("file-input"), message: $("message-input"), checkBtn: $("check-btn"), checkLabel: $("check-label"),
  sampleChips: $("sample-chips"), resultArea: $("result-area"), footerModel: $("footer-model"),
};

const LANG_KEY = "scamlens-lang";
const state = { image: null, lang: "en", loading: false, timers: [], report: "", primaryModel: "", fallbackModel: "" };

// --- language segmented control -------------------------------------------------------
function setLang(lang, persist = true) {
  state.lang = lang === "hi" || lang === "gu" ? lang : "en";
  document.documentElement.lang = state.lang;
  for (const btn of document.querySelectorAll(".seg-btn")) {
    const active = btn.dataset.lang === state.lang;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
  }
  if (persist) { try { localStorage.setItem(LANG_KEY, state.lang); } catch { /* private mode */ } }
}
function initLang() {
  let saved = null;
  try { saved = localStorage.getItem(LANG_KEY); } catch { /* ignore */ }
  setLang(saved || "en", false);
}

// --- images: selection + preview -------------------------------------------------------
function sizeText(bytes) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// name and size are only shown on the preview; they are never sent anywhere.
function setImage(image, name = "", size = 0) {
  state.image = image || null;
  if (state.image) {
    els.previewImg.src = state.image.previewUrl;
    els.fileName.textContent = name || "Screenshot";
    els.fileSize.textContent = size ? sizeText(size) : "";
    els.preview.hidden = false;
    els.hint.hidden = true;
  } else {
    els.preview.hidden = true;
    els.hint.hidden = false;
    els.previewImg.removeAttribute("src");
    els.fileInput.value = "";
  }
}

async function acceptImageBlob(blob, name = blob && blob.name) {
  if (!blob) return false;
  if (blob.type && !blob.type.startsWith("image/")) {
    showToast("That file doesn't look like an image. Try a JPG, PNG or WebP screenshot.");
    return false;
  }
  try {
    const image = await compressImage(blob);
    setImage(image, name, blob.size);
    return true;
  } catch (err) {
    showToast(err && err.message ? err.message : "Could not read that image. Try another screenshot.");
    return false;
  }
}

// --- loading state & steps -------------------------------------------------------------
function clearTimers() { for (const t of state.timers) clearTimeout(t); state.timers = []; }

function setBusy(busy) {
  els.checkBtn.disabled = busy;
  els.checkBtn.classList.toggle("busy", busy);
  els.checkLabel.textContent = busy ? "Checking…" : "Check for scams";
  els.dropzone.classList.toggle("scanning", busy);
  els.previewChange.textContent = busy ? "Reading your screenshot…" : "Tap to change screenshot";
  for (const chip of els.sampleChips.querySelectorAll("button")) chip.disabled = busy;
}

// --- running a check --------------------------------------------------------------------------
async function runQuery(query) {
  state.loading = true;
  setBusy(true);
  clearTimers();
  state.timers.push(...showLoading(els.resultArea, Boolean(query.image)));
  // Bring the steps into view, once the preview has its final height.
  const steps = els.resultArea.querySelector(".steps");
  Promise.resolve(query.image && els.previewImg.decode()).catch(() => {}).then(() => { if (steps.isConnected) scrollToNode(steps, "nearest"); });
  // Built-in samples only: after 25 s switch to the saved result, if there is one.
  // Without a saved result the live request simply keeps running, like a user upload.
  const controller = new AbortController();
  const savedPromise = query.sample ? loadSavedSample(query.sample, query.lang) : null;
  if (savedPromise) {
    state.timers.push(setTimeout(async () => { if (await savedPromise) controller.abort(); }, SAMPLE_TIMEOUT_MS));
  }
  try {
    const body = { text: query.text, lang: query.lang };
    if (query.image) { body.image = query.image.base64; body.mimeType = query.image.mimeType; }
    const res = await fetch("/api/analyze", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      signal: controller.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && typeof data.error === "string" && data.error) || "Something went wrong while checking. Please try again.");
    }
    clearTimers();
    state.report = typeof data.report === "string" ? data.report : "";
    renderResult(data, query.lang, els.resultArea, { openReport: () => showReport(state.report), resetForm });
    if (data.model) setFooterModel(data.model);
  } catch (err) {
    clearTimers();
    const saved = await savedPromise;
    if (saved) {
      state.report = typeof saved.data.report === "string" ? saved.data.report : "";
      renderResult(saved.data, saved.lang, els.resultArea, { openReport: () => showReport(state.report), resetForm }, SAMPLE_BUSY_MESSAGE);
      if (saved.data.model) setFooterModel(saved.data.model);
      if (saved.lang !== query.lang) showToast("This saved result is available in English only");
      return;
    }
    const raw = err && err.message ? String(err.message) : "";
    const message = (!raw || /failed to fetch|networkerror|load failed/i.test(raw))
      ? "Couldn't reach ScamLens. Check your internet connection and try again."
      : raw;
    showError("Couldn't check this right now", message, () => runQuery(query), els.resultArea);
  } finally {
    state.loading = false;
    setBusy(false);
  }
}

// Context chips: put their sentence in the message box, replacing the other chip's sentence and
// keeping anything the person typed.
function addContext(sentence, all) {
  const own = els.message.value.split("\n").filter((line) => !all.includes(line.trim())).join("\n").trim();
  els.message.value = own ? `${own}\n${sentence}` : sentence;
}

async function runCheck() {
  if (state.loading) return;
  const text = els.message.value.trim();
  if (!text && !state.image) {
    showError("Add something to check", "Paste a message, a link or a number, or add a screenshot, then tap Check for scams.", () => els.message.focus(), els.resultArea);
    return;
  }
  if (text.length > 5000) {
    showError("That message is too long", "Please keep the message or context under 5,000 characters.", () => els.message.focus(), els.resultArea);
    return;
  }
  await runQuery({ text, lang: state.lang, image: state.image ? { ...state.image } : null });
}

async function runSample(sample) {
  if (state.loading) return;
  state.loading = true;
  setBusy(true);
  let image, blob;
  try {
    blob = await loadSampleImage(sample);
    image = await compressImage(blob);
  } catch (err) {
    state.loading = false;
    setBusy(false);
    showError("Couldn't load the sample", "Please try another sample or add your own screenshot.", () => runSample(sample), els.resultArea);
    return;
  }
  setImage(image, `Sample: ${sample.label}`, blob.size);
  els.message.value = sample.context;
  await runQuery({ text: sample.context, lang: state.lang, image, sample });
}

function resetForm() {
  setImage(null);
  els.message.value = "";
  els.resultArea.replaceChildren();
  state.report = "";
  window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
  els.message.focus({ preventScroll: true });
}

// --- footer + init -------------------------------------------------------------------------------
function setFooterModel(model, fallback) {
  const shown = model || state.primaryModel || "Gemma 4";
  els.footerModel.textContent = shown;
  if (fallback) state.fallbackModel = fallback;
}
async function loadHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    if (data && data.ok && data.model) {
      state.primaryModel = data.model;
      state.fallbackModel = data.fallback || "";
      setFooterModel(data.model);
    }
  } catch { /* footer keeps its generic text */ }
}

function init() {
  initLang();
  for (const sample of SAMPLES) {
    els.sampleChips.append(h("button", {
      type: "button", class: "chip", text: sample.label, "aria-label": `Try sample: ${sample.label}`,
      onclick: () => runSample(sample),
    }));
  }

  const contextChips = [...document.querySelectorAll("[data-context]")];
  const sentences = contextChips.map((chip) => chip.textContent);
  for (const chip of contextChips) chip.addEventListener("click", () => addContext(chip.textContent, sentences));

  // Language buttons
  for (const btn of document.querySelectorAll(".seg-btn")) btn.addEventListener("click", () => setLang(btn.dataset.lang));
  // Check button + Ctrl/Cmd+Enter
  els.checkBtn.addEventListener("click", runCheck);
  els.message.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") runCheck(); });

  // Screenshot: click / keyboard on drop zone
  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (e) => {
    if (e.target !== els.dropzone) return; // Enter on the Remove button must not open the file picker
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); els.fileInput.click(); }
  });
  els.fileInput.addEventListener("change", async () => {
    const file = els.fileInput.files && els.fileInput.files[0];
    els.fileInput.value = "";
    if (file) await acceptImageBlob(file);
  });
  els.previewRemove.addEventListener("click", (e) => { e.stopPropagation(); setImage(null); });

  // Drag & drop anywhere on the page
  document.addEventListener("dragover", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
      e.preventDefault();
      els.dropzone.classList.add("dragging");
    }
  });
  document.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) els.dropzone.classList.remove("dragging");
  });
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    els.dropzone.classList.remove("dragging");
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) await acceptImageBlob(file);
  });

  // Paste an image anywhere with Ctrl/Cmd+V
  document.addEventListener("paste", async (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          if (await acceptImageBlob(file, "Pasted screenshot")) showToast("Screenshot pasted");
          return;
        }
      }
    }
  });

  initReport();
  loadHealth();

  // Decorative WebGL band: fetched only once the browser is idle, so it never delays the input card.
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 400));
  idle(() => { import("./hero.js").then((m) => m.startHero($("hero-band"))).catch(() => { /* CSS gradient stays */ }); });
}

init();
