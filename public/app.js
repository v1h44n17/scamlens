// public/app.js — ScamLens UI: image compression, /api/analyze call, rendering.
// All model output is inserted with textContent / createElement only (never innerHTML).
import { SAMPLES, loadSampleImage } from "./samples.js";

const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $("dropzone"), hint: $("dropzone-hint"), preview: $("preview"), previewImg: $("preview-img"),
  previewRemove: $("preview-remove"), fileInput: $("file-input"), message: $("message-input"),
  checkBtn: $("check-btn"), sampleChips: $("sample-chips"), resultArea: $("result-area"),
  footer: $("footer-text"), modal: $("report-modal"), reportText: $("report-text"),
  reportCopy: $("report-copy"), reportClose: $("report-close"), toast: $("toast"),
};

const VERDICTS = {
  SCAM: { cls: "scam", badge: "🔴 SCAM" },
  SUSPICIOUS: { cls: "suspicious", badge: "🟠 SUSPICIOUS" },
  LIKELY_SAFE: { cls: "safe", badge: "🟢 LIKELY SAFE" },
};
const TOOL_ICONS = { check_url: "🔗", check_upi_id: "💳", check_phone: "📞" };
const LANG_KEY = "scamlens-lang";
const MAX_UPLOAD = 15 * 1024 * 1024; // 15 MB
const state = { image: null, lang: "en", loading: false, timers: [], report: "", primaryModel: "", fallbackModel: "" };

// --- tiny DOM helper (textContent only; attributes via setAttribute) ----------------
function h(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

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

// --- images: load, compress to JPEG <= 1280px, preview ---------------------------------
function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image"));
    img.src = url;
  });
}

async function compressImage(blob) {
  if (blob.size > MAX_UPLOAD) throw new Error("That image is larger than 15 MB. Please use a smaller screenshot.");
  const url = URL.createObjectURL(blob);
  let img;
  try { img = await loadImageElement(url); }
  catch { URL.revokeObjectURL(url); throw new Error("That file doesn't look like an image ScamLens can read. Try a JPG, PNG or WebP screenshot."); }
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  URL.revokeObjectURL(url);
  if (!w0 || !h0) throw new Error("That image looks empty. Please try another screenshot.");
  const scale = Math.min(1, 1280 / Math.max(w0, h0));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w0 * scale));
  canvas.height = Math.max(1, Math.round(h0 * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { base64: dataUrl.split(",")[1] || "", mimeType: "image/jpeg", previewUrl: dataUrl };
}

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
  els.resultArea.replaceChildren(h("div", { class: "card loading-card" }, [
    h("p", { class: "section-title", text: "Analysing" }),
    h("ul", { class: "steps" }, items),
  ]));
  const activate = (idx) => items.forEach((li, i) => {
    li.classList.toggle("done", i < idx);
    li.classList.toggle("active", i === idx);
    li.querySelector(".step-dot").textContent = i < idx ? "✓" : "";
  });
  activate(0);
  state.timers.push(setTimeout(() => activate(1), 3000));
  state.timers.push(setTimeout(() => activate(2), 9000));
}

// --- result rendering -------------------------------------------------------------------
function hostOf(raw) {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "http://" + raw).hostname.replace(/^www\./, ""); }
  catch { return ""; }
}

function renderCheck(check) {
  const tool = check && check.tool;
  const input = (check && check.input) || {};
  const r = (check && check.result) || {};
  const signals = Array.isArray(r.risk_signals) ? r.risk_signals.map(String) : [];
  const notes = Array.isArray(r.notes) ? r.notes.map(String) : [];
  let title = "", facts = [], tone = "";

  if (tool === "check_url") {
    title = String(r.input_url || input.url || "");
    if (r.status === "ok") {
      const inputHost = hostOf(title);
      if (inputHost && r.hostname && r.hostname.replace(/^www\./, "") !== inputHost) facts.push(`${inputHost} → ${r.hostname}`);
      else if (r.hostname) facts.push(r.hostname);
      if (r.rdap_status === "found" && typeof r.domain_age_days === "number") {
        facts.push(r.domain_age_days === 0 ? "registered today" : `registered ${r.domain_age_days} day${r.domain_age_days === 1 ? "" : "s"} ago`);
      } else if (r.rdap_status === "not_found") facts.push("not registered");
      if (r.impersonates) facts.push(`looks like ${r.impersonates}`);
      if (r.restricted_zone) facts.push("restricted .bank.in / .gov.in zone ✓");
      else if (r.is_official_domain) facts.push("official domain ✓");
      const strong = Boolean(r.impersonates) || r.rdap_status === "not_found" || (typeof r.domain_age_days === "number" && r.domain_age_days < 90);
      if (signals.length) tone = strong ? "red" : "amber";
      else if (r.restricted_zone || r.is_official_domain) tone = "green";
    } else {
      facts = [r.status === "invalid_url" ? "doesn't look like a valid link" : "link could not be checked"];
    }
  } else if (tool === "check_upi_id") {
    title = String(r.upi_id || input.upi_id || "");
    if (r.status === "ok") {
      facts.push(r.handle_known ? `${r.handle_provider} handle (@${r.handle})` : `unknown handle (@${r.handle || "?"})`);
      facts.push(r.valid_format ? "valid format" : "invalid format");
      if (signals.some((s) => /impersonation/i.test(s))) tone = "red";
      else if (signals.length) tone = "amber";
      else tone = "green";
    } else facts = ["not a valid UPI ID format"];
  } else if (tool === "check_phone") {
    title = String(r.input || input.number || "");
    if (r.status === "ok") {
      const labels = { indian_mobile: "Indian mobile", indian_tollfree: "Indian toll-free", indian_landline: "Indian landline", international: "International", short_code: "Short code" };
      facts.push(labels[r.type] || r.type || "number");
      if (r.country) facts.push(r.country);
      if (r.normalized && r.normalized !== title) facts.push(r.normalized);
      tone = r.type === "international" ? "red" : r.type === "indian_mobile" ? "amber" : signals.length ? "amber" : "green";
    } else facts = ["not a valid phone number"];
  } else {
    title = JSON.stringify(input);
    facts = [r.reason || r.status || "check failed"];
  }

  const main = h("div", { class: "check-main" }, [
    h("div", { class: "check-input", text: title || "Check" }),
    facts.length ? h("div", { class: "check-facts", text: facts.join(" · ") }) : null,
  ]);
  const lines = [...signals, ...notes];
  if (lines.length) {
    main.append(h("ul", { class: "check-lines" }, lines.map((line, i) => h("li", { class: i >= signals.length ? "note" : "", text: line }))));
  }
  return h("div", { class: "check-row" + (tone ? " " + tone : "") }, [
    h("div", { class: "check-icon", "aria-hidden": "true", text: TOOL_ICONS[tool] || "🔎" }),
    main,
  ]);
}

const SHARE = {
  en: {
    prefix: { SCAM: "⚠️ Scam alert (checked with ScamLens)", SUSPICIOUS: "⚠️ Be careful (checked with ScamLens)", LIKELY_SAFE: "Checked with ScamLens" },
    safeTail: "No clear scam signs found, but still verify before you pay or share details.",
    advice: "Never share OTPs or pay through links in messages. Fraud helpline: 1930 · cybercrime.gov.in",
  },
  hi: {
    prefix: { SCAM: "⚠️ ठगी की चेतावनी (ScamLens जाँच)", SUSPICIOUS: "⚠️ सावधान रहें (ScamLens जाँच)", LIKELY_SAFE: "ScamLens जाँच" },
    safeTail: "कोई स्पष्ट ठगी का संकेत नहीं मिला, फिर भी भुगतान या जानकारी देने से पहले जाँच करें।",
    advice: "OTP कभी साझा न करें और संदेश के लिंक से भुगतान न करें। हेल्पलाइन: 1930 · cybercrime.gov.in",
  },
  gu: {
    prefix: { SCAM: "⚠️ છેતરપિંડીની ચેતવણી (ScamLens તપાસ)", SUSPICIOUS: "⚠️ સાવધાન રહો (ScamLens તપાસ)", LIKELY_SAFE: "ScamLens તપાસ" },
    safeTail: "ચોખ્ખા છેતરપિંડીના સંકેત મળ્યા નથી, તો પણ ચૂકવણી કે માહિતી આપતાં પહેલાં ચકાસો.",
    advice: "OTP ક્યારેય શેર ન કરો અને સંદેશની લિંકથી ચૂકવણી ન કરો. હેલ્પલાઇન: 1930 · cybercrime.gov.in",
  },
};
function buildShareText(v, lang) {
  const t = SHARE[lang] || SHARE.en;
  const verdict = v.verdict === "SCAM" || v.verdict === "SUSPICIOUS" ? v.verdict : "LIKELY_SAFE";
  const tail = verdict === "LIKELY_SAFE" ? t.safeTail : t.advice;
  return `${t.prefix[verdict]}: ${String(v.summary || "").trim()} ${tail}`.trim();
}

function renderResult(data, lang) {
  const v = data.verdict || {};
  const meta = VERDICTS[v.verdict] || VERDICTS.SUSPICIOUS;
  const score = Math.max(0, Math.min(100, Math.round(Number(v.risk_score) || 0)));
  const card = h("div", { class: "card result-card" });

  // 1. Verdict badge, 2. risk meter, 3. summary
  card.append(h("div", { class: "verdict-head" }, [
    h("div", { class: "badge " + meta.cls, text: meta.badge }),
    h("div", { class: "meter-row" }, [
      h("div", { class: "meter", role: "img", "aria-label": `Risk score ${score} out of 100` }, [
        h("div", { class: "meter-fill " + meta.cls, style: `width:${score}%` }),
      ]),
      h("span", { class: "meter-score", text: `${score}/100 risk` }),
    ]),
  ]));
  card.append(h("p", { class: "summary", text: String(v.summary || "") }));

  // Why
  const flags = Array.isArray(v.red_flags) ? v.red_flags : [];
  const why = h("section", { class: "section" }, [h("h3", { class: "section-title", text: "Why" })]);
  if (flags.length) {
    why.append(h("ul", { class: "flags" }, flags.map((f) => h("li", { class: "flag-item" }, [
      h("span", { class: "flag-name", text: String((f && f.flag) || "Red flag") }),
      f && f.evidence ? h("p", { class: "evidence", text: String(f.evidence) }) : null,
    ]))));
  } else why.append(h("p", { class: "section-empty", text: "No specific red flags were found." }));
  card.append(why);

  // Checks run
  const checks = Array.isArray(data.checks) ? data.checks : [];
  const checksSection = h("section", { class: "section" }, [h("h3", { class: "section-title", text: "Checks run" })]);
  if (checks.length) checksSection.append(h("div", { class: "checks" }, checks.map(renderCheck)));
  else checksSection.append(h("p", { class: "section-empty", text: "No links, UPI IDs or numbers found." }));
  card.append(checksSection);

  // What to do now (+ already paid box)
  const todo = Array.isArray(v.what_to_do) ? v.what_to_do : [];
  const what = h("section", { class: "section" }, [h("h3", { class: "section-title", text: "What to do now" })]);
  if (todo.length) what.append(h("ol", { class: "todo" }, todo.map((step) => h("li", { text: String(step) }))));
  else what.append(h("p", { class: "section-empty", text: "Verify through the official app or website before acting." }));
  const paid = Array.isArray(v.if_already_paid) ? v.if_already_paid : [];
  if (paid.length) {
    what.append(h("div", { class: "paid-box" }, [
      h("p", { class: "paid-title", text: "Already paid or shared details?" }),
      h("ol", { class: "todo" }, paid.map((step) => h("li", { text: String(step) }))),
      h("p", { class: "helpline" }, [
        "Call the cyber crime helpline ", h("a", { href: "tel:1930", text: "1930" }), " right away and report the fraud.",
      ]),
    ]));
  }
  card.append(what);

  // Actions: Report, WhatsApp share, Check another
  const waText = buildShareText(v, lang || state.lang);
  card.append(h("div", { class: "actions" }, [
    h("button", { type: "button", class: "primary-btn", text: "Report", onclick: openReport }),
    h("a", { class: "secondary-btn", href: "https://wa.me/?text=" + encodeURIComponent(waText), target: "_blank", rel: "noopener", text: "Warn family on WhatsApp" }),
    h("button", { type: "button", class: "secondary-btn", text: "Check another", onclick: resetForm }),
  ]));
  const seconds = Math.max(0.1, (Number(data.elapsedMs) || 0) / 1000).toFixed(1);
  card.append(h("p", { class: "model-note", text: `Checked with ${data.model || "Gemma 4"} in ${seconds} s. Screenshots and messages are never stored.` }));

  els.resultArea.replaceChildren(card);
  try { card.scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* older browsers */ }
}

function showError(title, message, onRetry) {
  clearTimers();
  els.resultArea.replaceChildren(h("div", { class: "card error-card", role: "alert" }, [
    h("p", { class: "error-title", text: title }),
    h("p", { class: "error-text", text: message }),
    h("button", { type: "button", class: "primary-btn", text: "Try again", onclick: onRetry }),
  ]));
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
  try {
    const body = { text: query.text, lang: query.lang };
    if (query.image) { body.image = query.image.base64; body.mimeType = query.image.mimeType; }
    const res = await fetch("/api/analyze", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && typeof data.error === "string" && data.error) || "Something went wrong while checking. Please try again.");
    }
    clearTimers();
    state.report = typeof data.report === "string" ? data.report : "";
    renderResult(data, query.lang);
    if (data.model) setFooterModel(data.model);
  } catch (err) {
    clearTimers();
    const raw = err && err.message ? String(err.message) : "";
    const message = (!raw || /failed to fetch|networkerror|load failed/i.test(raw))
      ? "Couldn't reach ScamLens. Check your internet connection and try again."
      : raw;
    showError("Couldn't check this right now", message, () => runQuery(query));
  } finally {
    state.loading = false;
    setBusy(false);
  }
}

async function runCheck() {
  if (state.loading) return;
  const text = els.message.value.trim();
  if (!text && !state.image) {
    showError("Add something to check", "Paste a message, a link or a number, or add a screenshot, then tap Check it.", () => els.message.focus());
    return;
  }
  if (text.length > 5000) {
    showError("That message is too long", "Please keep the message or context under 5,000 characters.", () => els.message.focus());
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
    showError("Couldn't load the sample", "Please try another sample or add your own screenshot.", () => runSample(sample));
    return;
  }
  setImage(image);
  els.message.value = sample.context;
  await runQuery({ text: sample.context, lang: state.lang, image });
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
