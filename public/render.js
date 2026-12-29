// public/render.js — DOM helpers, verdict card, checks, WhatsApp share, error/loading cards.
// All model output is inserted with textContent / createElement only (never innerHTML).

// --- tiny DOM helper (textContent only; attributes via setAttribute) ----------------
const VERDICTS = {
  SCAM: { cls: "scam", badge: "🔴 SCAM" },
  SUSPICIOUS: { cls: "suspicious", badge: "🟠 SUSPICIOUS" },
  LIKELY_SAFE: { cls: "safe", badge: "🟢 LIKELY SAFE" },
};
const TOOL_ICONS = { check_url: "🔗", check_upi_id: "💳", check_phone: "📞" };

export function h(tag, props = {}, children = []) {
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

export function renderResult(data, lang, root, actions, bannerText) {
  const v = data.verdict || {};
  const meta = VERDICTS[v.verdict] || VERDICTS.SUSPICIOUS;
  const score = Math.max(0, Math.min(100, Math.round(Number(v.risk_score) || 0)));
  const banner = bannerText ? h("div", { class: "saved-banner", role: "status", text: bannerText }) : null;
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
  const waText = buildShareText(v, lang || "en");
  card.append(h("div", { class: "actions" }, [
    h("button", { type: "button", class: "primary-btn", text: "Report", onclick: actions.openReport }),
    h("a", { class: "secondary-btn", href: "https://wa.me/?text=" + encodeURIComponent(waText), target: "_blank", rel: "noopener", text: "Warn family on WhatsApp" }),
    h("button", { type: "button", class: "secondary-btn", text: "Check another", onclick: actions.resetForm }),
  ]));
  const seconds = Math.max(0.1, (Number(data.elapsedMs) || 0) / 1000).toFixed(1);
  const note = banner
    ? `Saved Gemma 4 result from earlier today (${data.model || "Gemma 4"}). Screenshots and messages are never stored.`
    : `Checked with ${data.model || "Gemma 4"} in ${seconds} s. Screenshots and messages are never stored.`;
  card.append(h("p", { class: "model-note", text: note }));

  root.replaceChildren(...(banner ? [banner] : []), card);
  try { (banner || card).scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* older browsers */ }
}

export function showError(title, message, onRetry, root) {
  root.replaceChildren(h("div", { class: "card error-card", role: "alert" }, [
    h("p", { class: "error-title", text: title }),
    h("p", { class: "error-text", text: message }),
    h("button", { type: "button", class: "primary-btn", text: "Try again", onclick: onRetry }),
  ]));
}

