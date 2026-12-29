// lib/report.js — builds the plain-text cybercrime complaint draft (always English).
import { entityKey, extractEntities, isOfficialHost } from "./tools.js";

const SCAM_TYPE_WORDS = {
  bank_kyc: "Bank / KYC fraud",
  fake_payment_proof: "Fake UPI payment proof",
  job_task: "Part-time job / task scam",
  phishing_link: "Phishing link",
  prize_lottery: "Prize / lottery scam",
  delivery_parcel: "Parcel / delivery scam",
  investment: "Investment / trading scam",
  impersonation: "Impersonation of a bank, company or government office",
  other: "Other online fraud",
  none: "No fraud type identified",
};

function pad2(n) { return String(n).padStart(2, "0"); }
function formatDate(d) {
  return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
}
function uniq(list) {
  const out = [];
  for (const item of list) {
    const s = String(item ?? "").trim();
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}

function hostOf(raw) {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "http://" + raw).hostname; } catch { return ""; }
}
// Official sites must not be reported as suspicious. The checked final address decides, so a
// link that starts on an official site but redirects somewhere else is still reported.
function isOfficialLink(url, checks) {
  const check = checks.find((c) => c?.tool === "check_url" && entityKey("check_url", c.input) === entityKey("check_url", { url }));
  return isOfficialHost(check?.result?.hostname || hostOf(url));
}
// A flag about an official link itself is a model mistake. A flag that only quotes one while
// describing something else ("Share your OTP to unlock sbi.co.in") is kept.
const BLAMES_LINK = /(suspicious|fake|phishing|unofficial|non-official|malicious|unknown|look-?alike|shortened|unsafe)[^.]{0,30}(link|url|domain|web\s?site|site|address)/i;
function blamesOfficialLink(f, checks) {
  const evidence = String(f.evidence ?? "");
  const links = extractEntities(`${f.flag ?? ""} ${evidence}`).urls;
  if (!links.length || !links.every((url) => isOfficialLink(url, checks))) return false;
  const rest = links.reduce((text, url) => text.replaceAll(url, " "), evidence);
  return !/\p{L}{2}/u.test(rest) || BLAMES_LINK.test(String(f.flag ?? ""));
}

// Build the copy-ready complaint draft from the verdict and the tool checks.
export function buildReport(verdict, checks = [], now = new Date()) {
  const v = verdict || {};
  const ent = v.entities || {};
  const list = Array.isArray(checks) ? checks : [];

  // Suspicious links: original link + the real final domain found by the check.
  const linkParts = [];
  for (const raw of [...(ent.urls || []), ...list.filter((c) => c?.tool === "check_url").map((c) => c?.input?.url)]) {
    const url = String(raw ?? "").trim();
    if (!url || isOfficialLink(url, list)) continue;
    if (linkParts.some((p) => p.startsWith(url + " ") || p === url)) continue;
    const check = list.find((c) => c?.tool === "check_url" && String(c?.input?.url ?? "").trim() === url);
    const r = check?.result;
    if (r && r.status === "ok" && (r.hostname || r.registered_domain)) {
      linkParts.push(`${url} (real domain: ${r.registered_domain || r.hostname})`);
    } else {
      linkParts.push(url);
    }
  }

  const phones = uniq([...(ent.phones || []), ...list.filter((c) => c?.tool === "check_phone").map((c) => c?.input?.number)]);
  const upis = uniq([...(ent.upi_ids || []), ...list.filter((c) => c?.tool === "check_upi_id").map((c) => c?.input?.upi_id)]);
  const amounts = uniq(ent.amounts || []);
  const flags = Array.isArray(v.red_flags) ? v.red_flags.filter((f) => f && (f.flag || f.evidence) && !blamesOfficialLink(f, list)) : [];

  const lines = [
    "CYBER FRAUD COMPLAINT – DRAFT (prepared with ScamLens)",
    `Date: ${formatDate(now)}`,
    `Type of fraud: ${SCAM_TYPE_WORDS[v.scam_type] || SCAM_TYPE_WORDS.other}`,
    `What happened: ${String(v.report_summary_en || v.summary || "").trim() || "(describe what happened in your own words)"}`,
    "",
    `Suspicious links: ${linkParts.length ? linkParts.join("; ") : "None"}`,
    `Phone numbers: ${phones.length ? phones.join(", ") : "None"}`,
    `UPI IDs: ${upis.length ? upis.join(", ") : "None"}`,
    `Amounts mentioned: ${amounts.length ? amounts.join(", ") : "None"}`,
    "Key red flags:",
    ...(flags.length ? flags.map((f) => `- ${f.flag}: ${f.evidence}`) : ["- None noted"]),
    "",
    "Money lost: [ ] No  [ ] Yes – amount: ______  date/time: ______  transaction ID: ______",
    "",
    "Next steps:",
    "1. If money was sent, call the National Cyber Crime Helpline 1930 immediately.",
    "2. File this complaint at https://cybercrime.gov.in",
    "3. Keep the original screenshots and messages. Don't delete the chat.",
  ];
  return lines.join("\n");
}
