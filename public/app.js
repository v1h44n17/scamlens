// public/app.js — ScamLens UI: state, image intake, /api/analyze call, report modal, events.
// All model output is inserted with textContent / createElement only (never innerHTML).
import { SAMPLES, loadSampleImage } from "./samples.js";
import { h, renderResult, showError } from "./render.js";
import { compressImage } from "./image.js";
import { loadSavedSample, SAMPLE_TIMEOUT_MS, SAMPLE_BUSY_MESSAGE } from "./saved.js";

const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $("dropzone"), hint: $("dropzone-hint"), preview: $("preview"), previewImg: $("preview-img"),
  previewRemove: $("preview-remove"), fileInput: $("file-input"), message: $("message-input"),
  checkBtn: $("check-btn"), sampleChips: $("sample-chips"), resultArea: $("result-area"),
  footer: $("footer-text"), modal: $("report-modal"), reportText: $("report-text"),
  reportCopy: $("report-copy"), reportClose: $("report-close"), toast: $("toast"),
};

const LANG_KEY = "scamlens-lang";
const state = { image: null, lang: "en", loading: false, timers: [], report: "", primaryModel: "", fallbackModel: "" };

// --- toast --------------------------------------------------------------------------
let toastTimer = null;
function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2600);
}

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
function setImage(image) {
  state.image = image || null;
  if (state.image) {
    els.previewImg.src = state.image.previewUrl;
    els.preview.hidden = false;
    els.hint.hidden = true;
  } else {
    els.preview.hidden = true;
    els.hint.hidden = false;
    els.previewImg.removeAttribute("src");
    els.fileInput.value = "";
  }
}

async function acceptImageBlob(blob, onError) {
  if (!blob) return false;
  if (blob.type && !blob.type.startsWith("image/")) {
    showToast("That file doesn't look like an image. Try a JPG, PNG or WebP screenshot.");
    return false;
  }
  try {
    const image = await compressImage(blob);
    setImage(image);
    return true;
  } catch (err) {
    const message = err && err.message ? err.message : "Could not read that image. Try another screenshot.";
    if (onError) onError(message); else showToast(message);
    return false;
  }
}

// --- loading state & steps -------------------------------------------------------------
function clearTimers() { for (const t of state.timers) clearTimeout(t); state.timers = []; }

function setBusy(busy) {
  els.checkBtn.disabled = busy;
  els.checkBtn.textContent = busy ? "Checking…" : "Check it";
  for (const chip of els.sampleChips.querySelectorAll("button")) chip.disabled = busy;
}

function showLoading() {
  clearTimers();
  const labels = ["Reading the screenshot…", "Checking links, UPI IDs and numbers…", "Writing the verdict…"];
  const items = labels.map((label) => h("li", { class: "step" }, [
    h("span", { class: "step-dot", "aria-hidden": "true" }), h("span", { text: label }),
  ]));
  const busyNote = h("p", { class: "busy-note", role: "status", text: "Gemma is busy, retrying…" });
  busyNote.hidden = true;
  els.resultArea.replaceChildren(h("div", { class: "card loading-card" }, [
    h("p", { class: "section-title", text: "Analysing" }),
    h("ul", { class: "steps" }, items),
    busyNote,
  ]));
  const activate = (idx) => items.forEach((li, i) => {
    li.classList.toggle("done", i < idx);
    li.classList.toggle("active", i === idx);
    li.querySelector(".step-dot").textContent = i < idx ? "✓" : "";
  });
  activate(0);
  state.timers.push(setTimeout(() => activate(1), 3000));
  state.timers.push(setTimeout(() => activate(2), 9000));
  state.timers.push(setTimeout(() => { busyNote.hidden = false; }, 15000));
}

// --- report modal ---------------------------------------------------------------------------
function openReport() {
  els.reportText.value = state.report || "No complaint draft is available.";
  els.modal.hidden = false;
  document.body.style.overflow = "hidden";
  els.reportCopy.textContent = "Copy draft";
  els.reportCopy.focus();
}
function closeReport() {
  els.modal.hidden = true;
  document.body.style.overflow = "";
}
async function copyReport() {
  const text = els.reportText.value;
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; }
  catch {
    try { els.reportText.focus(); els.reportText.select(); els.reportText.setSelectionRange(0, text.length); ok = document.execCommand("copy"); }
    catch { ok = false; }
  }
  els.reportCopy.textContent = ok ? "Copied ✓" : "Press Ctrl/Cmd+C";
  showToast(ok ? "Complaint draft copied" : "Select the text and press Ctrl/Cmd+C to copy");
  setTimeout(() => { els.reportCopy.textContent = "Copy draft"; }, 1800);
}

// --- running a check --------------------------------------------------------------------------
async function runQuery(query) {
  state.loading = true;
  setBusy(true);
  showLoading();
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
    renderResult(data, query.lang, els.resultArea, { openReport, resetForm });
    if (data.model) setFooterModel(data.model);
  } catch (err) {
    clearTimers();
    const saved = await savedPromise;
    if (saved) {
      state.report = typeof saved.data.report === "string" ? saved.data.report : "";
      renderResult(saved.data, saved.lang, els.resultArea, { openReport, resetForm }, SAMPLE_BUSY_MESSAGE);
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

async function runCheck() {
  if (state.loading) return;
  const text = els.message.value.trim();
  if (!text && !state.image) {
    showError("Add something to check", "Paste a message, a link or a number, or add a screenshot, then tap Check it.", () => els.message.focus(), els.resultArea);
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
  let image;
  try {
    const blob = await loadSampleImage(sample);
    image = await compressImage(blob);
  } catch (err) {
    state.loading = false;
    setBusy(false);
    showError("Couldn't load the sample", "Please try another sample or add your own screenshot.", () => runSample(sample), els.resultArea);
    return;
  }
  setImage(image);
  els.message.value = sample.context;
  await runQuery({ text: sample.context, lang: state.lang, image, sample });
}

function resetForm() {
  setImage(null);
  els.message.value = "";
  els.resultArea.replaceChildren();
  state.report = "";
  window.scrollTo({ top: 0, behavior: "smooth" });
  els.message.focus({ preventScroll: true });
}

// --- footer + init -------------------------------------------------------------------------------
function setFooterModel(model, fallback) {
  const shown = model || state.primaryModel || "Gemma 4";
  els.footer.textContent = `Powered by Gemma 4 (${shown}) via the Gemini API · Screenshots are never stored · Built at HACKCEMBER'26`;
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

  // Language buttons
  for (const btn of document.querySelectorAll(".seg-btn")) btn.addEventListener("click", () => setLang(btn.dataset.lang));
  // Check button + Ctrl/Cmd+Enter
  els.checkBtn.addEventListener("click", runCheck);
  els.message.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") runCheck(); });

  // Screenshot: click / keyboard on drop zone
  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (e) => {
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
          if (await acceptImageBlob(file)) showToast("Screenshot pasted");
          return;
        }
      }
    }
  });

  // Report modal
  els.reportCopy.addEventListener("click", copyReport);
  els.reportClose.addEventListener("click", closeReport);
  els.modal.addEventListener("click", (e) => { if (e.target === els.modal) closeReport(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !els.modal.hidden) closeReport(); });

  loadHealth();
}

init();
