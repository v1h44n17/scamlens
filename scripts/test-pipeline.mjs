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

globalThis.fetch = realFetch;
console.log("\nAll offline pipeline tests passed.");
