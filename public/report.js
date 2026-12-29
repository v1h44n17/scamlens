// public/report.js — toast messages and the cybercrime complaint draft modal.
const $ = (id) => document.getElementById(id);

let toastTimer = null;
export function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
}

let returnFocus = null;
let copyTimer = null;
function setCopyState(label, copied) {
  clearTimeout(copyTimer);
  $("report-copy-label").textContent = label;
  $("report-copy").classList.toggle("copied", copied);
}

export function showReport(text) {
  returnFocus = document.activeElement;
  $("report-text").value = text || "No complaint draft is available.";
  $("report-modal").hidden = false;
  document.body.style.overflow = "hidden";
  setCopyState("Copy draft", false);
  $("report-copy").focus();
}

function closeReport() {
  $("report-modal").hidden = true;
  document.body.style.overflow = "";
  if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
}

async function copyReport() {
  const box = $("report-text");
  let ok = false;
  try { await navigator.clipboard.writeText(box.value); ok = true; }
  catch {
    try { box.focus(); box.select(); box.setSelectionRange(0, box.value.length); ok = document.execCommand("copy"); }
    catch { ok = false; }
  }
  setCopyState(ok ? "Copied" : "Press Ctrl/Cmd+C", ok);
  showToast(ok ? "Complaint draft copied" : "Select the text and press Ctrl/Cmd+C to copy");
  copyTimer = setTimeout(() => setCopyState("Copy draft", false), 1800);
}

export function initReport() {
  const modal = $("report-modal");
  $("report-copy").addEventListener("click", copyReport);
  $("report-close").addEventListener("click", closeReport);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeReport(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) closeReport(); });
}
