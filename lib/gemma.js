// lib/gemma.js — Gemma 4 via the official Gemini API (plain REST, no SDK).
// Pipeline: Phase A (Gemma picks & calls safety-check tools) -> safety net ->
// Phase B (fresh request, no tools, strict JSON verdict) -> normalise + guardrails.

import { SYSTEM_PROMPT, VERDICT_SCHEMA, buildPhaseAInstruction, buildPhaseBInstruction, schemaTextForPrompt } from "./prompt.js";
import { FUNCTION_DECLARATIONS, runTool, extractEntities, entityKey } from "./tools.js";
import { normaliseVerdict, applyGuardrails } from "./validate.js";

// Constants set from scripts/API_FINDINGS.md (Milestone 0):
// - Function calling works on both Gemma 4 models -> Phase A tool loop is the main path.
// - gemma-4-26b-a4b-it answered in ~3-12 s while gemma-4-31b-it took ~62 s under load,
//   so the faster model is primary and 31b is the fallback.
// - JSON mode: see JSON_MODE below (set from API_FINDINGS.md; promptOnly works on both).
export const PRIMARY_MODEL = "gemma-4-26b-a4b-it";
export const FALLBACK_MODEL = "gemma-4-31b-it";
export const JSON_MODE = "promptOnly"; // "jsonSchema" | "schema" | "mimeOnly" | "promptOnly"

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const CALL_TIMEOUT_MS = 25000; // 25 s per model call
const MAX_TOOL_ROUNDS = 3;
const VALID_TOOLS = new Set(["check_url", "check_upi_id", "check_phone"]);
export const BUSY_MESSAGE = "The AI service is busy. Please try again in a few seconds.";
export const FALLBACK_SUMMARY = "Couldn't fully analyse this. Treat it with caution and verify through official channels.";

// --- REST call with model fallback ------------------------------------------------
async function callOnce(apiKey, model, body, timeoutMs = CALL_TIMEOUT_MS) {
  const started = Date.now();
  try {
    const res = await fetch(`${API_BASE}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const elapsedMs = Date.now() - started;
    if (!res.ok) {
      // Cancel the error body unread; only the status is recorded.
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return { ok: false, model, status: res.status, elapsedMs, reason: `http_${res.status}` };
    }
    const json = await res.json();
    return { ok: true, model, status: res.status, elapsedMs, json };
  } catch (err) {
    const elapsedMs = Date.now() - started;
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return { ok: false, model, status: 0, elapsedMs, reason: timedOut ? "timeout" : "network_error" };
  }
}

const HOPELESS_STATUS = new Set([400, 401, 403, 413]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Try the primary model, then the fallback model (25 s timeout each). During "high demand"
// 503 bursts the API fails fast, so we make up to 3 quick passes; if a call actually times
// out we only finish the current pass to stay inside the time budget. Any non-OK response
// (including 404 for a wrong model name) falls back to the other model.
async function callWithFallback(apiKey, body, onAttempt, deadline = Infinity) {
  let last = null;
  let timedOut = false;
  for (let pass = 0; pass < 3; pass++) {
    if (pass > 0) await sleep(250 + Math.floor(Math.random() * 250));
    for (const model of [PRIMARY_MODEL, FALLBACK_MODEL]) {
      const remaining = deadline - Date.now();
      if (remaining < 1500) return last || { ok: false, model, status: 0, elapsedMs: 0, reason: "deadline" };
      const resp = await callOnce(apiKey, model, body, Math.min(CALL_TIMEOUT_MS, remaining));
      if (onAttempt) onAttempt(resp);
      if (resp.ok) return resp;
      last = resp;
      if (resp.reason === "timeout") timedOut = true;
      if (HOPELESS_STATUS.has(resp.status)) return resp;
    }
    if (timedOut) break;
  }
  return last;
}

// --- response parsing ---------------------------------------------------------------
// Reads candidates[0].content.parts. Ignores parts with thought === true.
export function parseGemmaResponse(json) {
  const content = json?.candidates?.[0]?.content || null;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const text = parts
    .filter((p) => p && p.thought !== true && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
  const calls = parts
    .filter((p) => p && p.functionCall && typeof p.functionCall.name === "string")
    .map((p) => ({ name: p.functionCall.name, args: p.functionCall.args && typeof p.functionCall.args === "object" ? p.functionCall.args : {} }));
  return { text, calls, content, hasThoughts: parts.some((p) => p && p.thought === true) };
}

// Parse JSON from model text; if plain JSON.parse fails, try the {...} substring.
export function parseJsonLoose(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const candidates = [stripped];
  const first = stripped.indexOf("{"), last = stripped.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(stripped.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* try next */ }
  }
  return null;
}

function hasRequiredFields(obj) {
  if (!obj || typeof obj !== "object") return false;
  const keys = ["verdict", "risk_score", "scam_type", "summary", "red_flags", "entities", "what_to_do", "if_already_paid", "report_summary_en"];
  return keys.every((k) => obj[k] !== undefined && obj[k] !== null) && typeof obj.verdict === "string";
}

// --- Phase A: Gemma decides which checks to run, then the safety net fills gaps -----
async function runPhaseA({ apiKey, imagePart, text, trace, deadline }) {
  const parts = [{ text: buildPhaseAInstruction(text) }];
  if (imagePart) parts.push(imagePart);
  const contents = [{ role: "user", parts }];
  const checks = [];
  const seen = new Set();
  let modelText = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    if (round > 0 && Date.now() > deadline - 2500) break; // leave time for Phase B
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
      generationConfig: { temperature: 0.2 },
    };
    const resp = await callWithFallback(apiKey, body, (a) => trace.push({ phase: "A", model: a.model, ok: a.ok, status: a.status, ms: a.elapsedMs, reason: a.reason }), deadline);
    if (!resp.ok) break; // Phase A gave up; safety net + Phase B still run.
    const parsed = parseGemmaResponse(resp.json);
    modelText += `\n${parsed.text}\n${parsed.calls.map((c) => JSON.stringify(c.args)).join("\n")}`;
    if (!parsed.calls.length) break;

    // Run all requested tools in parallel, then record the new (deduped) checks.
    const results = await Promise.all(parsed.calls.map(async (call) => {
      const result = await runTool(call.name, call.args);
      return { tool: call.name, input: call.args, result };
    }));
    for (const c of results) {
      if (!VALID_TOOLS.has(c.tool)) continue;
      const key = entityKey(c.tool, c.input);
      if (seen.has(key)) continue;
      seen.add(key);
      checks.push(c);
    }

    // Send the model's content back exactly as returned, then one functionResponse per call.
    if (parsed.content) contents.push(parsed.content);
    contents.push({
      role: "user",
      parts: parsed.calls.map((call, i) => ({
        functionResponse: { name: call.name, response: { result: results[i].result } },
      })),
    });
  }

  // Safety net: regex-extract entities from user text + all Phase A model text and
  // run the matching tool for anything not already checked.
  const extracted = extractEntities(`${text}\n${modelText}`);
  const pending = [];
  const addPending = (tool, input, key) => {
    if (seen.has(key)) return;
    seen.add(key);
    pending.push({ tool, input, key });
  };
  for (const url of extracted.urls) addPending("check_url", { url }, entityKey("check_url", { url }));
  for (const upi of extracted.upi_ids) addPending("check_upi_id", { upi_id: upi }, entityKey("check_upi_id", { upi_id: upi }));
  for (const number of extracted.phones) addPending("check_phone", { number }, entityKey("check_phone", { number }));
  const extra = await Promise.all(pending.map(async (p) => ({ tool: p.tool, input: p.input, result: await runTool(p.tool, p.input) })));
  checks.push(...extra);
  return checks;
}

// --- Phase B: fresh request, no tools, JSON verdict -------------------------------
function buildGenerationConfig() {
  const base = { temperature: 0.2 };
  if (JSON_MODE === "jsonSchema") return { ...base, responseMimeType: "application/json", responseJsonSchema: VERDICT_SCHEMA };
  if (JSON_MODE === "schema") return { ...base, responseMimeType: "application/json", responseSchema: VERDICT_SCHEMA };
  if (JSON_MODE === "mimeOnly") return { ...base, responseMimeType: "application/json" };
  return base;
}

async function runPhaseB({ apiKey, imagePart, text, lang, checks, trace, deadline }) {
  let instruction = buildPhaseBInstruction({ lang, checks, text });
  if (JSON_MODE === "promptOnly" || JSON_MODE === "mimeOnly") instruction += schemaTextForPrompt();
  const parts = [{ text: instruction }];
  if (imagePart) parts.push(imagePart);
  const userContent = { role: "user", parts };

  const ask = (contents) => callWithFallback(apiKey, {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents,
    generationConfig: buildGenerationConfig(),
  }, (a) => trace.push({ phase: "B", model: a.model, ok: a.ok, status: a.status, ms: a.elapsedMs, reason: a.reason }), deadline);

  let resp = await ask([userContent]);
  if (!resp.ok) return { ok: false, reason: "upstream", model: resp.model };
  let parsed = parseGemmaResponse(resp.json);
  let raw = parseJsonLoose(parsed.text);
  let model = resp.model;

  // Retry once if the reply was not parseable JSON or required fields are missing.
  if (!raw || !hasRequiredFields(raw)) {
    const retryContents = [userContent];
    if (parsed.content) retryContents.push(parsed.content);
    retryContents.push({ role: "user", parts: [{ text: "Your last reply was not valid JSON. Return only the JSON object." }] });
    const second = await ask(retryContents);
    if (second.ok) {
      model = second.model;
      parsed = parseGemmaResponse(second.json);
      raw = parseJsonLoose(parsed.text);
    }
  }
  if (!raw || !hasRequiredFields(raw) || typeof raw !== "object") return { ok: false, reason: "bad_json", model };
  return { ok: true, raw, model };
}

// --- public entry point -------------------------------------------------------------
export async function analyzeWithGemma({ apiKey, image, mimeType, text = "", lang = "en" }) {
  const started = Date.now();
  const imagePart = image ? { inlineData: { mimeType, data: image } } : null;
  const trace = [];

  const checks = await runPhaseA({ apiKey, imagePart, text, trace, deadline: started + 24000 });
  const phaseB = await runPhaseB({ apiKey, imagePart, text, lang, checks, trace, deadline: started + 55000 });

  if (!phaseB.ok && phaseB.reason === "upstream") {
    return { ok: false, busy: true, error: BUSY_MESSAGE, trace, elapsedMs: Date.now() - started };
  }

  let verdict;
  let model = phaseB.model || trace.filter((t) => t.ok).pop()?.model || PRIMARY_MODEL;
  if (phaseB.ok) {
    verdict = normaliseVerdict(phaseB.raw);
    const flagText = verdict.red_flags.map((f) => `${f.flag} ${f.evidence}`).join("\n");
    const context = [text, verdict.summary, verdict.report_summary_en, flagText].join("\n");
    verdict = applyGuardrails(verdict, checks, context);
  } else {
    // Both JSON attempts failed: safe SUSPICIOUS verdict plus whatever checks we have.
    verdict = normaliseVerdict({ verdict: "SUSPICIOUS", risk_score: 55, scam_type: "other", summary: FALLBACK_SUMMARY });
    verdict.report_summary_en = FALLBACK_SUMMARY;
  }

  return { ok: true, model, verdict, checks, trace, elapsedMs: Date.now() - started };
}
