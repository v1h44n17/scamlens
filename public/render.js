// public/render.js — verdict card (gauge, reasons, checks, next steps, actions) and error card.
// All model output is inserted with textContent / createElement only (never innerHTML).
import { h, svg, icon, reducedMotion, scrollToNode } from "./dom.js";
import { renderCheck, renderCheckSummary } from "./checks.js";

const VERDICTS = {
  SCAM: { cls: "scam", label: "SCAM", icon: "alert", advice: "Don't click, pay or reply." },
  SUSPICIOUS: { cls: "suspicious", label: "SUSPICIOUS", icon: "alert", advice: "Be careful — verify through official channels." },
  LIKELY_SAFE: { cls: "safe", label: "LIKELY SAFE", icon: "check", advice: "Looks fine — still never share OTPs or PINs." },
};
const TYPE_LABELS = {
  bank_kyc: "Bank / KYC impersonation", fake_payment_proof: "Fake payment proof", job_task: "Job / task scam",
  phishing_link: "Phishing link", prize_lottery: "Prize / lottery scam", delivery_parcel: "Parcel / delivery scam",
  investment: "Investment scam", impersonation: "Impersonation",
};

// --- WhatsApp share text ----------------------------------------------------------------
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

// --- risk gauge ---------------------------------------------------------------------------
function riskGauge(score) {
  const ring = (cls) => svg("circle", { class: cls, cx: 50, cy: 50, r: 43, pathLength: 100 });
  const value = ring("gauge-value");
  const number = h("span", { class: "gauge-number", text: "0" });
  const set = (n) => {
    number.textContent = String(Math.round(n));
    value.style.strokeDashoffset = String(100 - n);
    value.style.opacity = n > 0 ? "1" : "0"; // a round line cap would show a dot at 0
  };
  const node = h("div", { class: "gauge", role: "img", "aria-label": `Risk score ${score} out of 100` }, [
    svg("svg", { viewBox: "0 0 100 100", "aria-hidden": "true" }, [ring("gauge-track"), value]),
    h("div", { class: "gauge-text", "aria-hidden": "true" }, [number, h("span", { class: "gauge-unit", text: "/100 risk" })]),
  ]);
  const start = () => {
    if (reducedMotion()) return set(score);
    const ms = 800, t0 = performance.now();
    let done = false;
    const finish = () => { done = true; set(score); };
    const frame = (now) => {
      if (done) return;
      const t = Math.min(1, Math.max(0, (now - t0) / ms));
      if (t >= 1) return finish();
      set(score * (1 - (1 - t) ** 3));
      requestAnimationFrame(frame);
    };
    set(0);
    requestAnimationFrame(frame);
    setTimeout(finish, ms + 200); // frames pause in a background tab; the score must still land
  };
  return { node, start };
}

// --- result card ----------------------------------------------------------------------------
// Parts appear one after the other: .reveal delays each by its --i (motion.css).
const section = (i, title, children) => h("section", { class: "section reveal", style: `--i:${i}` }, [h("h3", { class: "section-title", text: title }), ...children]);
const empty = (text) => h("p", { class: "section-empty", text });
const list = (v) => (Array.isArray(v) ? v : []);
const steps = (items) => h("ol", { class: "todo" }, items.map((step) => h("li", { text: String(step) })));

function reasons(flags, meta) {
  if (!flags.length) return empty("No specific red flags were found.");
  return h("ul", { class: "flags" }, flags.map((f) => h("li", { class: "flag-item" }, [
    icon(meta.icon),
    h("div", {}, [
      h("p", { class: "flag-name", text: String((f && f.flag) || "Red flag") }),
      f && f.evidence ? h("blockquote", { class: "evidence", text: String(f.evidence) }) : null,
    ]),
  ])));
}

function paidBox(paid) {
  if (!paid.length) return null;
  return h("div", { class: "paid-box" }, [
    h("p", { class: "paid-title", text: "Already paid or shared details?" }),
    steps(paid),
    h("p", { class: "helpline" }, [
      "Call the cyber crime helpline ", h("a", { href: "tel:1930", text: "1930" }), " right away and report the fraud.",
    ]),
  ]);
}

// Short labels are shown in the phone's bottom bar; screen readers always get the full one.
function actionBar(waText, actions) {
  const inner = (name, full, short) => [icon(name), h("span", { class: "label-full", text: full }), h("span", { class: "label-short", "aria-hidden": "true", text: short })];
  return h("div", { class: "actions reveal", style: "--i:5" }, [
    h("button", { type: "button", class: "primary-btn", "aria-label": "Report", onclick: actions.openReport }, inner("alert", "Report", "Report")),
    h("a", {
      class: "secondary-btn", href: "https://wa.me/?text=" + encodeURIComponent(waText), target: "_blank", rel: "noopener",
      "aria-label": "Warn family on WhatsApp",
    }, inner("share", "Warn family on WhatsApp", "Warn family")),
    h("button", { type: "button", class: "secondary-btn", "aria-label": "Check another", onclick: actions.resetForm }, inner("refresh", "Check another", "Check another")),
  ]);
}

export function renderResult(data, lang, root, actions, bannerText) {
  const v = data.verdict || {};
  const meta = VERDICTS[v.verdict] || VERDICTS.SUSPICIOUS;
  const score = Math.max(0, Math.min(100, Math.round(Number(v.risk_score) || 0)));
  const type = Object.hasOwn(TYPE_LABELS, v.scam_type) ? TYPE_LABELS[v.scam_type] : "";
  const banner = bannerText ? h("div", { class: "saved-banner", role: "status" }, [icon("alert"), h("span", { text: bannerText })]) : null;
  const gauge = riskGauge(score);
  const checks = list(data.checks);
  const todo = list(v.what_to_do);
  const seconds = Math.max(0.1, (Number(data.elapsedMs) || 0) / 1000).toFixed(1);
  const model = data.model || "Gemma 4";

  const card = h("article", { class: "card result-card " + meta.cls }, [
    h("div", { class: "verdict-head reveal" }, [
      gauge.node,
      h("div", { class: "verdict-text" }, [
        h("h2", { class: "badge" }, [icon(meta.icon), h("span", { text: meta.label })]),
        type ? h("span", { class: "type-chip", text: type }) : null,
      ]),
    ]),
    h("div", { class: "verdict-summary reveal", style: "--i:1" }, [
      h("p", { class: "summary", text: String(v.summary || "") }),
      h("p", { class: "advice", text: meta.advice }),
      v.payment_screenshot === true || v.scam_type === "fake_payment_proof"
        ? h("p", { class: "payment-note" }, [icon("card"), h("span", { text: "Only your own bank or UPI app can confirm the money arrived." })])
        : null,
    ]),
    section(2, "Why", [reasons(list(v.red_flags), meta)]),
    section(3, "Checks run", [checks.length
      ? h("ul", { class: "checks" }, checks.map(renderCheck))
      : empty("No links, UPI IDs or numbers found.")]),
    section(4, "What to do now", [
      todo.length ? steps(todo) : empty("Verify through the official app or website before acting."),
      paidBox(list(v.if_already_paid)),
    ].filter(Boolean)),
    h("p", { class: "model-note", text: banner
      ? `Saved Gemma 4 result from earlier today (${model}). Screenshots and messages are never stored.`
      : `Checked with ${model} in ${seconds} s. Screenshots and messages are never stored.` }),
  ]);
  const side = h("aside", { class: "result-side", "aria-label": "Summary and actions" }, [
    h("div", { class: "checks-summary reveal", style: "--i:4" }, [
      h("h3", { class: "section-title", text: "Checks at a glance" }),
      checks.length ? h("ul", {}, checks.map(renderCheckSummary)) : empty("No links, UPI IDs or numbers found."),
    ]),
    actionBar(buildShareText(v, lang || "en"), actions),
  ]);

  root.replaceChildren(...(banner ? [banner] : []), h("div", { class: "result-layout" }, [card, side]));
  gauge.start();
  scrollToNode(banner || card);
}

export function showError(title, message, onRetry, root) {
  root.replaceChildren(h("div", { class: "card error-card", role: "alert" }, [
    h("p", { class: "error-title" }, [icon("alert"), h("span", { text: title })]),
    h("p", { class: "error-text", text: message }),
    h("button", { type: "button", class: "primary-btn", onclick: onRetry }, [icon("refresh"), h("span", { text: "Try again" })]),
  ]));
}
