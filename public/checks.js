// public/checks.js — "Checks run" rows: status pills up front, full findings behind "Details".
import { h, icon } from "./dom.js";

const ICONS = { check_url: "link", check_upi_id: "card", check_phone: "phone" };
const MASKED_PILL = ["", "Masked by app"]; // real receipts hide digits, so this stays neutral
const PHONE_LABELS = {
  indian_mobile: "Indian mobile", indian_tollfree: "Indian toll-free", indian_landline: "Indian landline",
  international: "International", short_code: "Short code",
};

function hostOf(raw) {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "http://" + raw).hostname.replace(/^www\./, ""); }
  catch { return ""; }
}
function ageText(days) {
  if (days === 0) return "Registered today";
  if (days < 365) return `Registered ${days} day${days === 1 ? "" : "s"} ago`;
  const years = Math.floor(days / 365);
  return `Registered ${years} year${years === 1 ? "" : "s"} ago`;
}

// Each describe* returns { title, facts, pills: [[tone, text], ...] }.
function describeUrl(r, input, signals) {
  const title = String(r.input_url || input.url || "");
  if (r.status !== "ok") return { title, facts: [], pills: [["", r.status === "invalid_url" ? "Not a valid link" : "Couldn't check"]] };
  const has = (re) => signals.some((s) => re.test(s));
  const pills = [], facts = [];
  const from = hostOf(title), host = String(r.hostname || "");
  if (from && host && host.replace(/^www\./, "") !== from) facts.push(`Opens ${host}`);
  if (r.impersonates) pills.push(["red", `Looks like ${r.impersonates}`]);
  if (r.rdap_status === "not_found") pills.push(["red", "Not registered"]);
  if (typeof r.domain_age_days === "number") pills.push([r.domain_age_days < 90 ? "red" : "", ageText(r.domain_age_days)]);
  if (has(/^Shortened link/)) pills.push(["amber", "Shortened link"]);
  if (has(/raw IP address/)) pills.push(["amber", "No website name"]);
  if (has(/punycode/)) pills.push(["amber", "Look-alike letters"]);
  if (has(/^Uses a cheap/)) pills.push(["amber", `Risky .${host.split(".").pop()} ending`]);
  if (has(/not use HTTPS/)) pills.push(["amber", "No HTTPS"]);
  if (r.restricted_zone || r.is_official_domain) pills.unshift(["green", "Official domain"]);
  return { title, facts, pills };
}

function describeUpi(r, input, signals) {
  const title = String(r.upi_id || input.upi_id || "");
  if (r.status === "masked") return { title, facts: [], pills: [MASKED_PILL] };
  if (r.status !== "ok") return { title, facts: [], pills: [["amber", "Not a valid UPI ID"]] };
  const pills = [];
  for (const s of signals) {
    const word = /rarely contain '([^']+)'/.exec(s);
    if (word) pills.push(["red", `Contains “${word[1]}”`]);
  }
  pills.push(r.handle_known ? ["", `${r.handle_provider} ID`] : ["amber", "Uncommon handle"]);
  return { title, facts: r.handle_known ? [`@${r.handle} is a ${r.handle_provider} handle`] : [], pills };
}

function describePhone(r, input) {
  const title = String(r.input || input.number || "");
  if (r.status === "masked") return { title, facts: [], pills: [MASKED_PILL] };
  if (r.status !== "ok") return { title, facts: [], pills: [["", "Not a valid number"]] };
  const tone = r.type === "international" ? "red" : r.type === "indian_mobile" ? "amber" : "";
  const country = r.type === "international" && r.country ? `: ${r.country}` : "";
  return {
    title,
    facts: r.normalized && r.normalized !== title ? [`Full number: ${r.normalized}`] : [],
    pills: [[tone, (PHONE_LABELS[r.type] || "Number") + country]],
  };
}

function describe(check) {
  const tool = check && check.tool;
  const input = (check && check.input) || {};
  const r = (check && check.result) || {};
  const signals = Array.isArray(r.risk_signals) ? r.risk_signals.map(String) : [];
  const notes = Array.isArray(r.notes) ? r.notes.map(String) : [];

  let d;
  if (tool === "check_url") d = describeUrl(r, input, signals);
  else if (tool === "check_upi_id") d = describeUpi(r, input, signals);
  else if (tool === "check_phone") d = describePhone(r, input);
  else d = { title: JSON.stringify(input), facts: [String(r.reason || r.status || "")], pills: [["", "Couldn't check"]] };

  const tones = d.pills.map(([tone]) => tone);
  const tone = ["red", "amber", "green"].find((t) => tones.includes(t)) || "";
  if (r.status === "ok" && !signals.length && tone !== "green") d.pills.push(["", "Nothing unusual found"]);

  const lines = [...signals.map((t) => ["", t]), ...[...d.facts, ...notes].filter(Boolean).map((t) => ["note", t])];
  return { title: d.title || "Check", pills: d.pills, tone, lines, icon: ICONS[tool] || "shield" };
}

export function renderCheck(check) {
  const { title, pills, tone, lines, icon: name } = describe(check);
  return h("li", { class: "check-row " + tone }, [
    h("span", { class: "check-icon" }, icon(name)),
    h("div", { class: "check-main" }, [
      h("p", { class: "check-input", text: title }),
      h("div", { class: "pills" }, pills.map(([t, text]) => h("span", { class: "status-pill " + t, text }))),
      lines.length ? h("details", { class: "check-details" }, [
        h("summary", { text: "Details" }),
        h("ul", {}, lines.map(([cls, text]) => h("li", { class: cls, text }))),
      ]) : null,
    ]),
  ]);
}

// Compact line for the side panel on wide screens: the most serious finding, plus how many more.
export function renderCheckSummary(check) {
  const { title, pills, tone, icon: name } = describe(check);
  const top = pills.find(([t]) => t === tone) || pills[0];
  const more = pills.filter(([t]) => t === "red" || t === "amber").length - 1;
  return h("li", { class: "check-row " + tone }, [
    h("span", { class: "check-icon" }, icon(name)),
    h("div", { class: "check-main" }, [
      h("p", { class: "check-input", text: title }),
      h("div", { class: "pills" }, [
        h("span", { class: "status-pill " + top[0], text: top[1] }),
        more > 0 ? h("span", { class: "more", text: `+${more} more` }) : null,
      ]),
    ]),
  ]);
}
