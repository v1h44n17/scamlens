// lib/tools.js — real safety checks for links, UPI IDs and phone numbers.
// Tools never throw: on any failure they return { status: "lookup_failed", reason }.
// Links are only ever fetched with redirect:"manual" and bodies are cancelled unread.

export const FUNCTION_DECLARATIONS = [
  {
    name: "check_url",
    description: "Safely inspect a link seen in the message or screenshot. Follows redirects to unshorten it, finds the real domain, the domain's registration age, and whether it imitates a known Indian bank, app or government brand. Call once per distinct link.",
    parameters: { type: "object", properties: {
      url: { type: "string", description: "The link exactly as seen, e.g. bit.ly/abc12 or http://example.com/login" },
    }, required: ["url"] },
  },
  {
    name: "check_upi_id",
    description: "Check a UPI ID (name@handle): whether the handle is a common UPI app handle and whether the name part contains impersonation words such as refund, kyc, helpdesk or a bank/brand name. Call once per distinct UPI ID.",
    parameters: { type: "object", properties: {
      upi_id: { type: "string", description: "The UPI ID exactly as seen, e.g. sbi.refund@ybl" },
    }, required: ["upi_id"] },
  },
  {
    name: "check_phone",
    description: "Check a phone number: country code and whether it is an Indian mobile, Indian toll-free, Indian landline or an international number. Call once per distinct number.",
    parameters: { type: "object", properties: {
      number: { type: "string", description: "The phone number exactly as seen" },
    }, required: ["number"] },
  },
];

// --- shared constants -----------------------------------------------------------
const SHORTENERS = new Set(["bit.ly", "tinyurl.com", "t.co", "cutt.ly", "is.gd", "rb.gy", "shorturl.at",
  "tiny.cc", "ow.ly", "rebrand.ly", "s.id", "t.ly"]);
const CHEAP_TLDS = new Set(["top", "xyz", "icu", "buzz", "click", "live", "shop", "online", "site", "cfd",
  "sbs", "cyou", "vip", "work", "support", "info", "rest", "quest"]);
const SECOND_LEVEL = new Set(["co", "gov", "org", "ac", "net", "nic", "res", "edu", "bank", "firm", "gen", "ind"]);

const BRANDS = [
  { name: "SBI", keywords: ["sbi", "yono", "onlinesbi"], official: ["sbi.co.in", "onlinesbi.sbi", "sbi.bank.in"] },
  { name: "HDFC Bank", keywords: ["hdfc"], official: ["hdfcbank.com", "hdfc.com", "hdfcbank.bank.in"] },
  { name: "ICICI Bank", keywords: ["icici"], official: ["icicibank.com", "icici.bank.in"] },
  { name: "Axis Bank", keywords: ["axisbank"], official: ["axisbank.com", "axis.bank.in"] },
  { name: "Kotak", keywords: ["kotak"], official: ["kotak.com", "kotak.bank.in"] },
  { name: "PNB", keywords: ["pnb"], official: ["pnbindia.in", "pnb.bank.in"] },
  { name: "Paytm", keywords: ["paytm"], official: ["paytm.com", "paytmbank.com"] },
  { name: "PhonePe", keywords: ["phonepe"], official: ["phonepe.com"] },
  { name: "Google Pay", keywords: ["gpay", "googlepay"], official: ["google.com"] },
  { name: "Amazon", keywords: ["amazon"], official: ["amazon.in", "amazon.com"] },
  { name: "Flipkart", keywords: ["flipkart"], official: ["flipkart.com"] },
  { name: "IRCTC", keywords: ["irctc"], official: ["irctc.co.in"] },
  { name: "India Post", keywords: ["indiapost"], official: ["indiapost.gov.in"] },
  { name: "UIDAI/Aadhaar", keywords: ["uidai", "aadhaar", "aadhar"], official: ["uidai.gov.in"] },
  { name: "Income Tax", keywords: ["incometax"], official: ["incometax.gov.in"] },
  { name: "EPFO", keywords: ["epfo"], official: ["epfindia.gov.in"] },
  { name: "NPCI/BHIM", keywords: ["npci", "bhim"], official: ["npci.org.in", "bhimupi.org.in"] },
];

// --- small helpers ---------------------------------------------------------------
function shortReason(err) {
  const msg = String(err?.name === "TimeoutError" || err?.name === "AbortError" ? "timed out" : err?.message || err);
  return msg.slice(0, 120);
}
function isIpHost(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":") || host.startsWith("[");
}
// Last 2 labels, or last 3 for second-level zones like co.in / bank.in / gov.in.
export function registeredDomainOf(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!host || isIpHost(host)) return host;
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  return SECOND_LEVEL.has(labels[labels.length - 2]) ? labels.slice(-3).join(".") : labels.slice(-2).join(".");
}
// Hosts on an official domain where anyone can publish (forms, pages), so scammers use them too.
const USER_CONTENT_HOSTS = new Set(["docs.google.com", "sites.google.com", "drive.google.com", "script.google.com"]);
// True for .gov.in / .bank.in and the listed official brand domains, including their subdomains.
export function isOfficialHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!host || USER_CONTENT_HOSTS.has(host)) return false;
  return /(^|\.)(gov|bank)\.in$/.test(host) || BRANDS.some((b) => b.official.includes(registeredDomainOf(host)));
}
function firstLabel(host) {
  return host.replace(/^www\./, "").split(".")[0] || "";
}
function levenshtein(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}
function daysAgo(dateStr) {
  const t = new Date(dateStr).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

// --- check_url -------------------------------------------------------------------
function detectBrand(host, registered) {
  for (const brand of BRANDS) {
    if (brand.official.includes(registered)) {
      return { impersonates: null, is_official_domain: true, official: brand.official, brand: brand.name };
    }
  }
  for (const brand of BRANDS) {
    if (brand.keywords.some((k) => host.includes(k))) {
      return { impersonates: brand.name, is_official_domain: false, official: brand.official };
    }
  }
  // Levenshtein look-alike (e.g. paytrn vs paytm). Distance 1-2 only: an exact label match
  // on a different TLD is already covered by the keyword check above.
  const label = firstLabel(host);
  if (label.length >= 4) {
    for (const brand of BRANDS) {
      const officialLabels = brand.official.map((d) => d.split(".")[0]);
      if (officialLabels.some((o) => o.length >= 4 && o !== label && levenshtein(label, o) <= 2)) {
        return { impersonates: brand.name, is_official_domain: false, official: brand.official };
      }
    }
  }
  return { impersonates: null, is_official_domain: false, official: [] };
}

async function unshorten(startUrl) {
  let current = startUrl;
  const chain = [current];
  let siteUnreachable = false;
  for (let hop = 0; hop < 5; hop++) {
    let res;
    try {
      res = await fetch(current, {
        method: "GET", redirect: "manual", signal: AbortSignal.timeout(3500),
        headers: { "User-Agent": "Mozilla/5.0 (ScamLens link check)" },
      });
    } catch { siteUnreachable = true; break; }
    try { await res.body?.cancel(); } catch { /* body is never read */ }
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!loc) break;
    let next;
    try { next = new URL(loc, current); } catch { break; }
    if (!/^https?:$/.test(next.protocol) || next.href === current) break;
    current = next.href;
    chain.push(current);
  }
  return { finalUrl: current, chain, siteUnreachable };
}

async function rdapLookup(registered) {
  try {
    // rdap.org blocks requests without a descriptive User-Agent (e.g. Node's default "node").
    const res = await fetch("https://rdap.org/domain/" + encodeURIComponent(registered), {
      headers: { accept: "application/rdap+json", "user-agent": "Mozilla/5.0 (ScamLens link check)" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.status === 404) {
      try { await res.body?.cancel(); } catch {}
      // rdap.org redirects to the TLD's registry. A 404 from the registry means "not registered";
      // a 404 from rdap.org itself only means this TLD (.me, .io, ...) has no RDAP service.
      let answeredBy = "";
      try { answeredBy = new URL(res.url).hostname; } catch {}
      const fromRegistry = answeredBy !== "" && !/(^|\.)rdap\.org$/.test(answeredBy);
      return { rdap_status: fromRegistry ? "not_found" : "lookup_failed" };
    }
    if (!res.ok) { try { await res.body?.cancel(); } catch {} return { rdap_status: "lookup_failed" }; }
    const data = await res.json();
    const ev = (Array.isArray(data?.events) ? data.events : []).find((e) => e?.eventAction === "registration");
    const days = ev?.eventDate ? daysAgo(ev.eventDate) : null;
    if (days === null) return { rdap_status: "lookup_failed" };
    return { rdap_status: "found", domain_registered_on: new Date(ev.eventDate).toISOString().slice(0, 10), domain_age_days: days };
  } catch { return { rdap_status: "lookup_failed" }; }
}

export async function checkUrl(rawUrl) {
  const input = String(rawUrl ?? "").trim();
  let parsed;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : "http://" + input);
  } catch { return { status: "invalid_url", input_url: input }; }
  if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname || (!parsed.hostname.includes(".") && !isIpHost(parsed.hostname))) {
    return { status: "invalid_url", input_url: input };
  }

  const inputHost = parsed.hostname.toLowerCase();
  const { finalUrl, chain, siteUnreachable } = await unshorten(parsed.href);
  let finalParsed;
  try { finalParsed = new URL(finalUrl); } catch { finalParsed = parsed; }
  const hostname = finalParsed.hostname.toLowerCase();
  const registered = registeredDomainOf(hostname);
  const tld = hostname.split(".").pop() || "";

  // Restricted zones (.bank.in / .gov.in) are positive signals, but still reported.
  const restrictedZone = registered.endsWith(".bank.in") || registered.endsWith(".gov.in");
  const brand = detectBrand(hostname, registered);
  const rdap = restrictedZone ? { rdap_status: "lookup_failed" } : await rdapLookup(registered);

  const risk = [];
  const notes = [];
  if (brand.impersonates) {
    risk.push(`Looks like ${brand.impersonates} but is not an official ${brand.impersonates} domain (official: ${brand.official.join(", ")})`);
  }
  if (SHORTENERS.has(inputHost.replace(/^www\./, ""))) risk.push(`Shortened link hides the real address (${inputHost})`);
  if (rdap.rdap_status === "not_found") risk.push(`Domain ${registered} is not registered (RDAP lookup found nothing)`);
  if (typeof rdap.domain_age_days === "number" && rdap.domain_age_days < 90) {
    risk.push(`Domain registered ${rdap.domain_age_days} day${rdap.domain_age_days === 1 ? "" : "s"} ago`);
  }
  if (CHEAP_TLDS.has(tld)) risk.push(`Uses a cheap .${tld} domain ending that is commonly abused in scams`);
  if (hostname.includes("xn--")) risk.push("Uses punycode in the domain name (can imitate look-alike letters)");
  if (isIpHost(hostname)) risk.push("Uses a raw IP address instead of a normal domain name");
  if (finalParsed.protocol !== "https:") risk.push("Link does not use HTTPS");
  if (restrictedZone) notes.push(`Uses the restricted .${registered.split(".").slice(-2).join(".")} zone (only banks or government bodies can register it)`);
  if (brand.is_official_domain) notes.push(`Official domain of ${brand.brand}`);
  if (siteUnreachable) notes.push("Site could not be reached from our checker (neutral fact, not proof of fraud)");

  return {
    status: "ok", input_url: input, final_url: finalUrl, redirect_chain: chain,
    hostname, registered_domain: registered, site_unreachable: siteUnreachable,
    rdap_status: rdap.rdap_status, domain_registered_on: rdap.domain_registered_on || null,
    domain_age_days: typeof rdap.domain_age_days === "number" ? rdap.domain_age_days : null,
    impersonates: brand.impersonates, is_official_domain: brand.is_official_domain,
    restricted_zone: restrictedZone, risk_signals: risk, notes,
  };
}

// --- check_upi_id -----------------------------------------------------------------
const UPI_HANDLES = {
  ybl: "PhonePe", ibl: "PhonePe", axl: "PhonePe",
  okaxis: "Google Pay", okhdfcbank: "Google Pay", okicici: "Google Pay", oksbi: "Google Pay",
  paytm: "Paytm", ptyes: "Paytm", ptaxis: "Paytm", pthdfc: "Paytm", ptsbi: "Paytm",
  apl: "Amazon Pay", yapl: "Amazon Pay", rapl: "Amazon Pay", upi: "BHIM",
  sbi: "SBI", icici: "ICICI Bank", hdfcbank: "HDFC Bank", axisbank: "Axis Bank",
  kotak: "Kotak Mahindra Bank", pnb: "PNB", barodampay: "Bank of Baroda", idfcbank: "IDFC FIRST Bank",
  aubank: "AU Small Finance Bank", federal: "Federal Bank", indus: "IndusInd Bank", yesbank: "Yes Bank",
};
const UPI_IMPERSONATION_WORDS = ["refund", "kyc", "helpdesk", "help", "support", "customercare", "care",
  "reward", "cashback", "prize", "lottery", "verify", "update", "official", "govt", "rbi", "sbi", "hdfc",
  "icici", "axis", "paytm", "phonepe", "amazon", "flipkart", "irctc", "electricity", "bill"];

// Payment apps hide part of phone numbers, UPI IDs and account numbers on real receipts
// (98•••••210, ra****@okaxis, XXXX1234). That is normal, so it is never a risk signal.
const MASK_CHARS = "•●∙⋅·◦*＊…";
const MASKED = new RegExp(`[${MASK_CHARS}]|x{3,}|(?<![a-z])x{2,}(?![a-z])`, "i");
const maskedResult = (value) => ({ status: "masked", ...value, risk_signals: [], notes: ["Partially hidden by the payment app — normal on real receipts"] });

export function checkUpiId(raw) {
  const upi = String(raw ?? "").trim();
  if (MASKED.test(upi)) return maskedResult({ upi_id: upi });
  if (!/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z0-9]{2,64}$/.test(upi)) {
    return { status: "invalid_format", upi_id: upi, valid_format: false, handle: "", handle_known: false, handle_provider: null, risk_signals: [] };
  }
  const [namePart, handleRaw] = upi.split("@");
  const handle = handleRaw.toLowerCase();
  const provider = Object.prototype.hasOwnProperty.call(UPI_HANDLES, handle) ? UPI_HANDLES[handle] : null;
  const risk_signals = [];
  if (!provider) risk_signals.push("Handle not in the common list (not proof of fraud, but verify)");
  const lower = namePart.toLowerCase();
  const matches = UPI_IMPERSONATION_WORDS.filter((w) => lower.includes(w));
  // Drop words that are only part of a longer matched word (e.g. "care" inside "customercare").
  const words = matches.filter((w) => !matches.some((other) => other !== w && other.includes(w)));
  for (const word of words.slice(0, 3)) {
    risk_signals.push(`Personal UPI IDs rarely contain '${word}'. This is common in impersonation scams`);
  }
  return { status: "ok", upi_id: upi, valid_format: true, handle, handle_known: Boolean(provider), handle_provider: provider, risk_signals };
}

// --- check_phone ------------------------------------------------------------------
const COUNTRY_BY_CODE = { 1: "US/Canada", 44: "UK", 971: "UAE", 92: "Pakistan", 880: "Bangladesh",
  62: "Indonesia", 84: "Vietnam", 855: "Cambodia", 63: "Philippines", 234: "Nigeria" };
function matchCountry(digits) {
  for (const len of [3, 2, 1]) {
    const code = digits.slice(0, len);
    if (COUNTRY_BY_CODE[code]) return { country_code: code, country: COUNTRY_BY_CODE[code] };
  }
  return { country_code: digits.slice(0, 2), country: "Unknown country" };
}

export function checkPhone(raw) {
  const input = String(raw ?? "").trim();
  if (MASKED.test(input)) return maskedResult({ input });
  const cleaned = input.replace(/[\s\-().]/g, "");
  const hasPlus = cleaned.startsWith("+");
  const has00 = cleaned.startsWith("00");
  let digits = cleaned.replace(/^\+/, "");
  const invalid = { status: "invalid", input, normalized: cleaned, country_code: null, country: null, type: "invalid", risk_signals: [], notes: [] };
  if (!/^\d{3,16}$/.test(digits)) return invalid;
  if (has00) digits = digits.slice(2);
  if (!digits) return invalid;

  // Short codes like 1930 or 56161 (3-6 digits, no country prefix).
  if (!hasPlus && !has00 && digits.length >= 3 && digits.length <= 6) {
    return { status: "ok", input, normalized: digits, country_code: null, country: null, type: "short_code", risk_signals: [],
      notes: ["Short code (banks and government bodies often use these for SMS alerts)"] };
  }

  const foreign = (hasPlus || has00) && !digits.startsWith("91");
  if (foreign) {
    const { country_code, country } = matchCountry(digits);
    return { status: "ok", input, normalized: "+" + digits, country_code, country, type: "international",
      risk_signals: ["International number. Indian banks, government offices and most Indian employers don't contact people from foreign numbers"], notes: [] };
  }

  // Indian number: strip +91 / 0091 / leading 0 / bare 91 country code.
  let national = digits;
  if ((hasPlus || has00) && national.startsWith("91")) national = national.slice(2);
  else if (national.length === 12 && national.startsWith("91")) national = national.slice(2);
  if (national.length === 11 && national.startsWith("0")) national = national.slice(1);

  const notes = [];
  const risk_signals = [];
  let type = "invalid";
  if (/^1(800|860)\d{6,7}$/.test(national)) type = "indian_tollfree";
  else if (/^[6-9]\d{9}$/.test(national)) type = "indian_mobile";
  else if (/^[1-9]\d{9,10}$/.test(national)) type = "indian_landline";

  if (type === "invalid") return invalid;
  if (type === "indian_mobile") {
    risk_signals.push("Real banks send alerts from registered sender IDs (like AX-SBIINB), not personal mobile numbers");
  } else if (type === "indian_tollfree") {
    notes.push("Toll-free numbers are often official. Confirm the number on the company's own website");
  } else {
    notes.push("Indian landline number");
  }
  return { status: "ok", input, normalized: "+91" + national, country_code: "91", country: "India", type, risk_signals, notes };
}

// --- entity extraction (safety net), dedupe keys, dispatcher ------------------------
const TLD_LIST = "com|in|net|org|co|io|top|xyz|info|buzz|icu|click|live|shop|online|site|cfd|sbs|cyou|vip|work|support|rest|quest|link|me|app|dev|gov|edu|bank|club|store|pro|cc|ly|gd|tiny|gl|be|uk|us|ae|ru|tk|ml|ga|cf";
const trimPunct = (s) => s.replace(/[.,;:!?)\]}'"»]+$/g, "").replace(/^[('"«]+/g, "");

// Pull links, UPI IDs and phone numbers out of free text (used as a safety net).
export function extractEntities(text) {
  const src = String(text || "");
  const urls = new Set(), upi_ids = new Set(), phones = new Set();
  for (const m of src.matchAll(/(?:https?:\/\/|www\.)[^\s<>"'`]+/gi)) {
    const u = trimPunct(m[0]);
    if (u.length > 4 && !u.includes("@")) urls.add(u);
  }
  for (const m of src.matchAll(new RegExp(`(?<![@\\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${TLD_LIST})\\b(?!@)(?:\\/[^\\s<>"'\`]*)?`, "gi"))) {
    const u = trimPunct(m[0]);
    if (u.length > 3) urls.add(u);
  }
  for (const m of src.matchAll(/\b[a-zA-Z0-9._-]{2,256}@[a-zA-Z0-9]{2,64}\b/g)) {
    if (m.index > 0 && MASK_CHARS.includes(src[m.index - 1])) continue; // visible tail of a masked ID
    const end = m.index + m[0].length;
    if (/^\.[a-z]{2,}/i.test(src.slice(end, end + 8))) continue; // looks like an email
    if (/\.(com|in|net|org|co|io)$/i.test(m[0])) continue;
    upi_ids.add(m[0]);
  }
  for (const m of src.matchAll(/\+\d{1,3}[\s.-]?(?:\d[\s().-]?){6,14}\d/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 8 && digits.length <= 15) phones.add(m[0].trim());
  }
  for (const m of src.matchAll(/\b(?:0091|91)?[\s-]?[6-9]\d{4}[\s-]?\d{5}\b/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length === 10 || (digits.length === 12 && digits.startsWith("91"))) phones.add(m[0].trim());
  }
  for (const m of src.matchAll(/\b1(?:800|860)[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g)) phones.add(m[0].trim());
  return { urls: [...urls], upi_ids: [...upi_ids], phones: [...phones] };
}

// Same tool + same normalised input => same key (used to remove duplicate checks).
export function entityKey(name, args = {}) {
  if (name === "check_url") {
    const raw = String(args?.url ?? "").trim();
    try {
      const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "http://" + raw);
      return "url:" + u.hostname.toLowerCase() + (u.port ? ":" + u.port : "") + u.pathname.replace(/\/+$/, "") + u.search;
    } catch { return "url:" + raw.toLowerCase(); }
  }
  if (name === "check_upi_id") return "upi:" + String(args?.upi_id ?? "").trim().toLowerCase();
  if (name === "check_phone") return "phone:" + String(args?.number ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return `${name}:${JSON.stringify(args ?? {})}`;
}

export async function runTool(name, args = {}) {
  const safeArgs = args && typeof args === "object" ? args : {};
  try {
    if (name === "check_url") return await checkUrl(safeArgs.url);
    if (name === "check_upi_id") return checkUpiId(safeArgs.upi_id);
    if (name === "check_phone") return checkPhone(safeArgs.number);
    return { status: "lookup_failed", reason: "Unknown tool" };
  } catch (err) {
    return { status: "lookup_failed", reason: shortReason(err) };
  }
}
