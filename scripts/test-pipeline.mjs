// scripts/test-pipeline.mjs — offline pipeline tests (no API key, no network).
// Mocks the Gemini API with fetch stubs to verify:
//   1. Phase A function-calling loop: functionCall -> runTool -> functionResponse -> DONE
//      -> Phase B prompt carries the tool results -> JSON verdict.
//   2. Primary model 404 -> fallback model wins; thought parts never leak into output.
//   3. Guardrails, normalisation and complaint report.
// Run: npm run test:pipeline

import assert from "node:assert/strict";
import { analyzeWithGemma } from "../lib/gemma.js";
import { normaliseVerdict, applyGuardrails } from "../lib/validate.js";
import { buildReport } from "../lib/report.js";

const VERDICT = {
  verdict: "SCAM", risk_score: 92, scam_type: "fake_payment_proof",
  summary: "Fake payment screenshot.", red_flags: [{ flag: "Refund handle", evidence: "sellerhelp.refund@ybl" }],
  entities: { urls: [], phones: [], upi_ids: ["sellerhelp.refund@ybl"], amounts: ["₹5,000"] },
  what_to_do: ["Check your own bank app"], if_already_paid: [], report_summary_en: "Buyer sent a fake UPI payment proof.",
};
const okJson = (parts) => Response.json({ candidates: [{ content: { role: "model", parts } }] });
const realFetch = globalThis.fetch;

// --- Test 1: tool loop on the primary model --------------------------------------------
{
  const log = [];
  let phaseARound = 0;
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    await new Promise((r) => setTimeout(r, 5));
    if (!String(url).includes("26b")) return new Response("{}", { status: 503 });
    if (body.tools) {
      phaseARound++;
      const kinds = body.contents.length === 1 ? "user" : "user+model+fnResponse";
      log.push(`A${phaseARound}:${kinds}`);
      if (phaseARound === 1) {
        return okJson([{ functionCall: { name: "check_upi_id", args: { upi_id: "sellerhelp.refund@ybl" } } }]);
      }
      return okJson([{ text: "DONE" }]);
    }
    const prompt = body.contents[0].parts[0].text;
    log.push(`B:${prompt.includes("sellerhelp.refund@ybl") && prompt.includes("handle_provider") ? "has-tool-results" : "missing-tool-results"}`);
    return okJson([{ thought: true, text: "secret chain of thought" }, { text: JSON.stringify(VERDICT) }]);
  };
  const r = await analyzeWithGemma({ apiKey: "test", text: "buyer sent this payment screenshot", lang: "en" });
  assert.equal(r.ok, true);
  assert.equal(r.model, "gemma-4-26b-a4b-it");
  assert.equal(r.verdict.verdict, "SCAM");
  assert.equal(r.verdict.risk_score, 92);
  assert.equal(r.checks.length, 1, "Phase A tool call recorded once (safety net deduped)");
  assert.equal(r.checks[0].tool, "check_upi_id");
  assert.ok(r.checks[0].result.risk_signals.some((s) => /impersonation/i.test(s)));
  assert.deepEqual(log, ["A1:user", "A2:user+model+fnResponse", "B:has-tool-results"]);
  assert.ok(!JSON.stringify(r).includes("secret chain of thought"), "thought parts are ignored");
  assert.ok(buildReport(r.verdict, r.checks).includes("1930"));
  console.log("ok 1 — Phase A function-calling loop, tool results in Phase B, thoughts ignored");
}

// --- Test 2: primary returns 404 (wrong model name) -> fallback model answers ----------
{
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const model = String(url).includes("26b") ? "26b" : "31b";
    calls.push(model + (body.tools ? ":A" : ":B"));
    if (model === "26b") return new Response("{}", { status: 404 });
    return body.tools ? okJson([{ text: "DONE" }]) : okJson([{ text: JSON.stringify(VERDICT) }]);
  };
  const r = await analyzeWithGemma({ apiKey: "test", text: "check this", lang: "en" });
  assert.equal(r.ok, true);
  assert.equal(r.model, "gemma-4-31b-it");
  assert.equal(r.verdict.verdict, "SCAM");
  assert.ok(calls.includes("26b:A") && calls.includes("31b:A") && calls.includes("31b:B"), "fallback ran both phases");
  console.log("ok 2 — primary 404 switches to gemma-4-31b-it fallback");
}

// --- Test 3: guardrails + normalisation + report ---------------------------------------
{
  const base = normaliseVerdict({ verdict: "LIKELY_SAFE", risk_score: 5, summary: "Looks fine", entities: { urls: [], phones: [], upi_ids: [], amounts: [] } });
  assert.equal(base.verdict, "LIKELY_SAFE");
  assert.equal(base.risk_score, 5);
  const flagged = applyGuardrails(structuredClone(base), [{
    tool: "check_url", input: { url: "http://sbi-kyc.top" },
    result: { status: "ok", hostname: "sbi-kyc.top", registered_domain: "sbi-kyc.top", rdap_status: "not_found", impersonates: "SBI" },
  }], "SBI KYC");
  assert.equal(flagged.verdict, "SUSPICIOUS");
  assert.ok(flagged.red_flags.some((f) => /Automatic safety check failed/.test(f.flag)));
  const weird = normaliseVerdict({ verdict: "weird", risk_score: "999" });
  assert.equal(weird.verdict, "SUSPICIOUS");
  assert.equal(weird.risk_score, 74);
  assert.ok(buildReport(flagged, []).startsWith("CYBER FRAUD COMPLAINT"));
  console.log("ok 3 — guardrail upgrades LIKELY_SAFE on strong risk; bad JSON values clamped; report builds");
}

// --- Test 4: hanging primary call is kept, hedged, and still wins; Phase B entities checked ---
{
  let phaseB = 0, aborted = 0;
  globalThis.fetch = (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "minimal");
    if (!String(url).includes("generativelanguage")) throw new Error("unexpected host");
    if (body.tools) return Promise.resolve(new Response("{}", { status: 400 })); // Phase A unavailable
    if (String(url).includes("31b")) return Promise.resolve(new Response("{}", { status: 503 }));
    phaseB++;
    const mine = phaseB;
    return new Promise((resolve, reject) => {
      opts.signal.addEventListener("abort", () => { aborted++; reject(new Error("aborted")); }, { once: true });
      if (mine === 1) setTimeout(() => resolve(okJson([{ text: JSON.stringify(VERDICT) }])), 9000);
    });
  };
  const r = await analyzeWithGemma({ apiKey: "test", image: "aGk=", mimeType: "image/jpeg", text: "", lang: "en" });
  assert.equal(r.ok, true);
  assert.equal(phaseB, 2, "a second primary call was started next to the hanging one");
  assert.ok(aborted >= 1, "the losing call was aborted");
  assert.deepEqual(r.checks.map((c) => c.tool), ["check_upi_id"], "entity from the verdict was checked");
  console.log("ok 4 — hanging call kept and hedged; Phase B entities get real checks");
}

// --- Test 5: a 404 from rdap.org itself is "unknown", only the registry can say "not registered" ---
{
  const at = (url) => Object.defineProperty(new Response("{}", { status: 404 }), "url", { value: url });
  globalThis.fetch = async (url) => (String(url).startsWith("https://rdap.org/")
    ? at(String(url).endsWith(".me") ? String(url) : "https://rdap.zdnsgtld.com/top/domain/x")
    : new Response("ok"));
  const { checkUrl } = await import("../lib/tools.js");
  const me = await checkUrl("https://t.me/some_group");
  assert.equal(me.rdap_status, "lookup_failed");
  assert.ok(!me.risk_signals.some((s) => /not registered/.test(s)));
  assert.equal((await checkUrl("http://sbi-yono-kyc-verify.top/login")).rdap_status, "not_found");
  console.log("ok 5 — TLDs without RDAP are not reported as unregistered");
}

// --- Test 6: official domains are never reported as suspicious; everything else still is ---
{
  const check = (url, hostname) => ({ tool: "check_url", input: { url }, result: { status: "ok", hostname, registered_domain: hostname } });
  const official = ["cybercrime.gov.in", "https://sbi.bank.in/kyc", "https://www.onlinesbi.sbi", "https://www.amazon.in/orders"];
  const bad = ["http://sbi-yono-kyc-verify.top/login", "https://sbi.co.in.verify.top/x", "https://sbi.co.in@evil.top/", "https://docs.google.com/forms/d/1", "notgov.in"];
  const urls = [...official, ...bad, "https://x.gov.in/go?u=1"];
  const report = buildReport({
    ...VERDICT, entities: { ...VERDICT.entities, urls },
    red_flags: [
      { flag: "Suspicious phishing link", evidence: "visit cybercrime.gov.in today" },
      { flag: "Unknown contact", evidence: "https://sbi.bank.in/kyc" },
      { flag: "Asks for OTP", evidence: "Share your OTP to unlock sbi.co.in" },
      { flag: "Fake domain", evidence: "sbi-yono-kyc-verify.top is not sbi.co.in" },
    ],
  }, [check("cybercrime.gov.in", "cybercrime.gov.in"), check("https://x.gov.in/go?u=1", "evil.top"), check("sbi-kyc.top", "sbi-kyc.top")]);
  const links = report.split("\n").find((l) => l.startsWith("Suspicious links:"));
  for (const u of official) assert.ok(!links.includes(u), `official, not listed: ${u}`);
  for (const u of [...bad, "https://x.gov.in/go?u=1", "sbi-kyc.top"]) assert.ok(links.includes(u), `still listed: ${u}`);
  const flags = report.slice(report.indexOf("Key red flags:"), report.indexOf("Money lost:"));
  assert.ok(!/cybercrime\.gov\.in|sbi\.bank\.in/.test(flags));
  assert.ok(flags.includes("Asks for OTP") && flags.includes("Fake domain"));
  assert.ok(buildReport({ ...VERDICT, red_flags: [] }, [check("cybercrime.gov.in", "cybercrime.gov.in")]).includes("Suspicious links: None"));
  console.log("ok 6 — official domains never reported as suspicious links or red flags");
}

// --- Test 7: masked values are normal on receipts, and payment receipts are recognised ---
{
  const { checkUpiId, checkPhone, extractEntities } = await import("../lib/tools.js");
  for (const v of ["ra••••sh@okaxis", "ra****@okaxis", "XXXXXX1234@ybl", "98xx@ybl"]) {
    const r = checkUpiId(v);
    assert.equal(r.status, "masked", v);
    assert.deepEqual(r.risk_signals, []);
    assert.match(r.notes[0], /normal on real receipts/);
  }
  for (const v of ["+91 98••••••10", "98*****210", "XXXXXX3210", "xx3210"]) assert.equal(checkPhone(v).status, "masked", v);
  for (const v of ["maxx@ybl", "foxx99@okaxis"]) assert.equal(checkUpiId(v).status, "ok", v);
  assert.equal(checkPhone("9876543210").status, "ok");
  assert.ok(checkUpiId("sellerhelp.refund@ybl").risk_signals.length > 0);
  assert.deepEqual(extractEntities("From ra••••sh@okaxis").upi_ids, []);
  const receipt = { ...VERDICT, verdict: "LIKELY_SAFE", risk_score: 10, scam_type: "none", red_flags: [], payment_screenshot: true };
  const checks = [{ tool: "check_upi_id", input: {}, result: checkUpiId("ra••••sh@okaxis") }, { tool: "check_phone", input: {}, result: checkPhone("98••••••10") }];
  const v = applyGuardrails(normaliseVerdict(receipt), checks, "Google Pay bank payment");
  assert.equal(v.verdict, "LIKELY_SAFE");
  assert.equal(v.payment_screenshot, true);
  console.log("ok 7 — masked digits stay neutral; genuine receipts stay LIKELY_SAFE");
}

// --- Test 8: a receipt warning needs concrete evidence; real evidence always survives ---
{
  const { applyReceiptRules } = await import("../lib/validate.js");
  const v = (red_flags, extra = {}) => normaliseVerdict({ ...VERDICT, verdict: "SUSPICIOUS", risk_score: 50, payment_screenshot: true, red_flags, ...extra });
  const small = { flag: "Small amount used to test or lure", evidence: "₹10" };
  const weak = [small, { flag: "Potential scam context", evidence: "₹10" }, { flag: "Masked phone number", evidence: "+91 •••••• 0942" }, { flag: "Never trust screenshots", evidence: "Completed" },
    { flag: "Potential scam context", evidence: "The small amount of ₹10 is often used in 'test' transactions or to build trust before a larger scam." }];
  const safe = applyReceiptRules(v(weak), [], "");
  assert.deepEqual([safe.verdict, safe.scam_type, safe.red_flags.length], ["LIKELY_SAFE", "none", 0]);
  assert.match(safe.what_to_do[0], /bank or UPI app/);
  for (const real of [{ flag: "Amount font looks edited", evidence: "₹5,000" }, { flag: "UPI reference is not 12 digits", evidence: "4821 9930 11" }, { flag: "Amounts do not match", evidence: "₹5,000 / ₹500" },
    { flag: "Suspicious UPI ID", evidence: "The word refund is often used in scams" }, { flag: "Collect request", evidence: "Enter PIN to receive ₹10" }]) {
    const kept = applyReceiptRules(v([small, real]), [], "");
    assert.deepEqual([kept.verdict, kept.red_flags.length], ["SUSPICIOUS", 1], real.flag);
  }
  assert.equal(applyReceiptRules(v(weak), [], "A buyer sent this, should I hand it over?").verdict, "SUSPICIOUS");
  assert.equal(applyReceiptRules(v(weak), [{ tool: "check_upi_id", result: { status: "ok", risk_signals: ["x"] } }], "").verdict, "SUSPICIOUS");
  assert.equal(applyReceiptRules(v(weak, { payment_screenshot: false }), [], "").verdict, "SUSPICIOUS");
  console.log("ok 8 — receipts need concrete evidence; real evidence and scam context still warn");
}

globalThis.fetch = realFetch;
console.log("\nAll offline pipeline tests passed.");
