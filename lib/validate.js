// lib/validate.js — normalises the model's verdict JSON and applies server-side guardrails.

export const VERDICTS = ["SCAM", "SUSPICIOUS", "LIKELY_SAFE"];
export const SCAM_TYPES = ["bank_kyc", "fake_payment_proof", "job_task", "phishing_link", "prize_lottery",
  "delivery_parcel", "investment", "impersonation", "other", "none"];

// Allowed score range for each verdict.
const BANDS = { SCAM: [75, 100], SUSPICIOUS: [35, 74], LIKELY_SAFE: [0, 34] };

const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const strArray = (v) => (Array.isArray(v) ? v.map(str).filter((s) => s.trim() !== "") : []);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// Turn whatever the model returned into the exact shape the UI expects.
export function normaliseVerdict(raw) {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const verdict = VERDICTS.includes(o.verdict) ? o.verdict : "SUSPICIOUS";

  // Score: integer 0–100, then pulled into the verdict's band.
  let score = typeof o.risk_score === "number" ? o.risk_score : Number(o.risk_score);
  if (!Number.isFinite(score)) score = verdict === "SCAM" ? 85 : verdict === "LIKELY_SAFE" ? 15 : 55;
  const [lo, hi] = BANDS[verdict];
  score = clamp(Math.round(score), lo, hi);

  const flagsIn = Array.isArray(o.red_flags) ? o.red_flags : [];
  const red_flags = flagsIn
    .filter((f) => f && typeof f === "object")
    .map((f) => ({ flag: str(f.flag), evidence: str(f.evidence) }))
    .filter((f) => f.flag !== "" || f.evidence !== "");

  const ent = o.entities && typeof o.entities === "object" ? o.entities : {};
  const entities = {
    urls: strArray(ent.urls),
    phones: strArray(ent.phones),
    upi_ids: strArray(ent.upi_ids),
    amounts: strArray(ent.amounts),
  };

  const summary = str(o.summary);
  return {
    verdict,
    risk_score: score,
    scam_type: SCAM_TYPES.includes(o.scam_type) ? o.scam_type : "other",
    payment_screenshot: o.payment_screenshot === true,
    summary,
    red_flags,
    entities,
    what_to_do: strArray(o.what_to_do),
    if_already_paid: strArray(o.if_already_paid),
    report_summary_en: str(o.report_summary_en) || summary,
  };
}

// Words that suggest the message claims to come from an Indian institution/company.
const INSTITUTION_CLAIM = /(bank|sbi|hdfc|icici|axis|kotak|pnb|paytm|phonepe|gpay|google\s*pay|upi|uidai|aadhaar|aadhar|income\s*tax|epfo|provident|irctc|india\s*post|government|govt|police|cyber|amazon|flipkart|hr\s*team|recruit|hiring|employer|company|department|ministry|electricity|bill)/i;

// Returns a plain-English strong-risk description for one tool result, or null.
export function strongRiskSignal(check, contextText = "") {
  const r = check?.result;
  if (!r || typeof r !== "object") return null;

  if (check.tool === "check_url" && r.status === "ok") {
    const domain = r.registered_domain || r.hostname || "";
    if (r.impersonates) {
      return `Link imitates ${r.impersonates} but is not an official domain (${domain})`;
    }
    if (r.rdap_status === "not_found") return `Domain ${domain} is not registered`;
    if (typeof r.domain_age_days === "number" && r.domain_age_days < 90) {
      return `Domain ${domain} was registered only ${r.domain_age_days} day(s) ago`;
    }
  }

  if (check.tool === "check_upi_id" && r.status === "ok") {
    const sig = (Array.isArray(r.risk_signals) ? r.risk_signals : [])
      .find((s) => /impersonation/i.test(String(s)));
    if (sig) return `UPI ID ${r.upi_id || r.input || ""}: ${sig}`;
  }

  if (check.tool === "check_phone" && r.type === "international") {
    if (INSTITUTION_CLAIM.test(contextText)) {
      const place = r.country ? `${r.normalized || r.input} (${r.country})` : (r.normalized || r.input);
      return `International phone number ${place} in a message claiming to be an Indian bank, company or government office`;
    }
  }
  return null;
}

// --- payment receipts: a warning needs concrete evidence ------------------------------
// The model sometimes flags a genuine receipt only because the amount is small, digits are masked,
// or "screenshots can be faked". Those flags are dropped. Anything else it found is kept.
const ONLY_AMOUNT = /^\W*(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d+)?\W*$/i;
const ONLY_MASKED = /^(?=.*(?:[•●∙⋅·*＊]|x{3,}))[+\d\s•●∙⋅·*＊x-]*(?:@[a-z0-9]+)?$/i;
const VAGUE_FLAG = /small|low amount|low value|tiny|nominal|\btest|lure|context|potential|possible|छोटी|कम राशि|નાની|ઓછી/i;
const MASK_FLAG = /mask|hidden|partial|obscured|redact|छिप|છુપા/i;
const ADVICE_FLAG = /(never|don't|do not|cannot|can't) (trust|rely|prove)|screenshots? (can|could|may) be|(easily|can be) (faked|edited)/i;
// Opinions instead of evidence, e.g. "The small amount of ₹10 is often used in test transactions".
const OPINION = /(small|low|tiny|nominal|minor)\b.{0,20}\b(amount|payment|transaction|value|sum)|test (transaction|payment)|build(ing)? trust|larger scam|\blure|often used|commonly used|(could|may|might|can) be (fake|edited|a scam)|(छोटी|कम) (राशि|रकम)|(નાની|ઓછી) (રકમ|રાશિ)/i;
// Words that point at something specific on the screen; a flag with one of these is always kept.
const SPECIFIC = /font|edit(ed|ing) (mark|artefact|artifact|text|area)|looks? edited|overlap|align|layout|blurr|mismatch|(not|n't|does not) match|differ|contradict|digit|reference|misspel|spelling|typo|logo|upi id|handle|refund|collect request|unknown app|future/i;
const RISKY_CONTEXT = /buyer|seller|olx|refund|extra|hand (it )?over|deliver|parcel|ship|release|collect|urgent|stranger|unknown|return|send back|[\u0900-\u097f\u0a80-\u0aff]/i;

function isConcrete({ flag, evidence }) {
  const quote = evidence.trim();
  if (OPINION.test(`${flag} ${quote}`) && !SPECIFIC.test(`${flag} ${quote}`)) return false;
  if (ADVICE_FLAG.test(`${flag} ${quote}`)) return false;
  if (ONLY_AMOUNT.test(quote) && VAGUE_FLAG.test(flag)) return false;
  if (ONLY_MASKED.test(quote) && (MASK_FLAG.test(flag) || VAGUE_FLAG.test(flag))) return false;
  return true;
}

const RECEIPT_TEXT = {
  en: ["This looks like a genuine payment receipt — no signs of editing found. A screenshot alone can't prove money arrived: check your own bank/UPI app.",
    "Open your own bank or UPI app and check that the money has arrived.", "If someone asks you to send money back or hand over goods, check with your bank first."],
  hi: ["यह असली भुगतान रसीद लगती है — एडिटिंग का कोई संकेत नहीं मिला। सिर्फ़ स्क्रीनशॉट से साबित नहीं होता कि पैसा आया है: अपना बैंक/UPI ऐप देखें।",
    "अपना बैंक या UPI ऐप खोलकर देखें कि पैसा आया है या नहीं।", "अगर कोई पैसे वापस माँगे या सामान माँगे, तो पहले अपने बैंक से पुष्टि करें।"],
  gu: ["આ સાચી ચુકવણીની રસીદ લાગે છે — ફેરફારના કોઈ સંકેત મળ્યા નથી. માત્ર સ્ક્રીનશોટથી સાબિત થતું નથી કે પૈસા આવ્યા છે: તમારી બેંક/UPI એપ તપાસો.",
    "તમારી બેંક કે UPI એપ ખોલીને તપાસો કે પૈસા આવ્યા છે કે નહીં.", "જો કોઈ પૈસા પાછા માંગે કે સામાન માંગે, તો પહેલાં તમારી બેંક સાથે ખાતરી કરો."],
};

export function applyReceiptRules(verdict, checks = [], userText = "", lang = "en") {
  if (!verdict.payment_screenshot) return verdict;
  const before = verdict.red_flags.length;
  verdict.red_flags = verdict.red_flags.filter(isConcrete);
  if (verdict.verdict === "LIKELY_SAFE" || verdict.red_flags.length || !before) return verdict;
  if (!["fake_payment_proof", "other", "none"].includes(verdict.scam_type)) return verdict;
  if (RISKY_CONTEXT.test(userText) || checks.some((c) => c?.result?.risk_signals?.length)) return verdict;
  const [summary, ...steps] = RECEIPT_TEXT[lang] || RECEIPT_TEXT.en;
  return { ...verdict, verdict: "LIKELY_SAFE", risk_score: 15, scam_type: "none", summary, what_to_do: steps, if_already_paid: [],
    report_summary_en: "A payment receipt screenshot was checked. No concrete signs of fraud were found." };
}

// Guardrail: never let a LIKELY_SAFE verdict stand when a real check found a strong risk.
export function applyGuardrails(verdict, checks = [], contextText = "") {
  if (!verdict || verdict.verdict !== "LIKELY_SAFE") return verdict;
  const signals = [];
  for (const check of Array.isArray(checks) ? checks : []) {
    const s = strongRiskSignal(check, contextText);
    if (s) signals.push(s);
  }
  if (!signals.length) return verdict;

  verdict.verdict = "SUSPICIOUS";
  verdict.risk_score = Math.max(Number(verdict.risk_score) || 0, 50);
  verdict.risk_score = clamp(verdict.risk_score, 35, 74);
  if (!Array.isArray(verdict.red_flags)) verdict.red_flags = [];
  for (const signal of signals.slice(0, 3)) {
    verdict.red_flags.push({ flag: "Automatic safety check failed", evidence: signal });
  }
  return verdict;
}
