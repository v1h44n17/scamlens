// scripts/test-gemma.mjs — Milestone 0 capability check for Gemma 4 on the Gemini API.
// Tests: plain text, image input, function calling, structured JSON modes, thought parts.
// Reads GEMINI_API_KEY from .dev.vars (or the environment). Writes scripts/API_FINDINGS.md.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const API = "https://generativelanguage.googleapis.com/v1beta/models";
const MODELS = ["gemma-4-31b-it", "gemma-4-26b-a4b-it"];
const ROUNDTRIP_TIMEOUT_MS = 90000;

const SYSTEM_PROMPT = "You are ScamLens, a careful cyber-fraud analyst who protects everyday Indian users.";
const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["SCAM", "SUSPICIOUS", "LIKELY_SAFE"] },
    risk_score: { type: "integer", minimum: 0, maximum: 100 },
    scam_type: {
      type: "string",
      enum: ["bank_kyc", "fake_payment_proof", "job_task", "phishing_link", "prize_lottery",
        "delivery_parcel", "investment", "impersonation", "other", "none"],
    },
    summary: { type: "string", description: "One plain sentence verdict for the user" },
    red_flags: {
      type: "array",
      items: {
        type: "object",
        properties: { flag: { type: "string" }, evidence: { type: "string" } },
        required: ["flag", "evidence"],
      },
    },
    entities: {
      type: "object",
      properties: {
        urls: { type: "array", items: { type: "string" } },
        phones: { type: "array", items: { type: "string" } },
        upi_ids: { type: "array", items: { type: "string" } },
        amounts: { type: "array", items: { type: "string" } },
      },
      required: ["urls", "phones", "upi_ids", "amounts"],
    },
    what_to_do: { type: "array", items: { type: "string" } },
    if_already_paid: { type: "array", items: { type: "string" } },
    report_summary_en: { type: "string" },
  },
  required: ["verdict", "risk_score", "scam_type", "summary", "red_flags", "entities",
    "what_to_do", "if_already_paid", "report_summary_en"],
};

// --- tiny .dev.vars reader (KEY=VALUE lines) ---------------------------------
function readDevVars() {
  const file = join(ROOT, ".dev.vars");
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}
const KEY = process.env.GEMINI_API_KEY || readDevVars().GEMINI_API_KEY;
if (!KEY) {
  console.error("Missing GEMINI_API_KEY. Add GEMINI_API_KEY=... to .dev.vars and retry.");
  process.exit(1);
}

// --- low-level REST call (retries transient "high demand" 503s / 429s) ----------
const TRANSIENT = new Set([0, 429, 500, 503]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rawCall(model, body) {
  const started = Date.now();
  try {
    const res = await fetch(`${API}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ROUNDTRIP_TIMEOUT_MS),
    });
    const elapsedMs = Date.now() - started;
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* keep raw */ }
    return { ok: res.ok, status: res.status, elapsedMs, json, raw };
  } catch (err) {
    return { ok: false, status: 0, elapsedMs: Date.now() - started, json: null, raw: String(err?.message || err) };
  }
}

async function callGemma(model, body, { retries = 3 } = {}) {
  let res;
  for (let attempt = 0; attempt <= retries; attempt++) {
    res = await rawCall(model, body);
    res.tries = attempt + 1;
    if (res.ok || !TRANSIENT.has(res.status)) return res;
    if (attempt < retries) {
      const wait = 1500 * 2 ** attempt; // 1.5s, 3s, 6s
      console.log(`      (HTTP ${res.status || "network error"} — retry ${attempt + 1}/${retries} in ${wait / 1000}s)`);
      await sleep(wait);
    }
  }
  res.elapsedMs = res.elapsedMs; // time of the last attempt only
  return res;
}

function partsOf(res) {
  return res?.json?.candidates?.[0]?.content?.parts || [];
}
function textOf(res) {
  return partsOf(res).filter((p) => typeof p.text === "string" && p.thought !== true).map((p) => p.text).join("");
}
function hasThoughts(res) {
  return partsOf(res).some((p) => p.thought === true);
}
function functionCallsOf(res) {
  return partsOf(res).filter((p) => p.functionCall).map((p) => p.functionCall);
}
// Extract + parse JSON from model text, tolerating ``` fences / chatter.
function tryParseJson(text) {
  if (!text) return { ok: false };
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  for (const candidate of [stripped, stripped.slice(stripped.indexOf("{"), stripped.lastIndexOf("}") + 1)]) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === "object") return { ok: true, value };
    } catch { /* try next */ }
  }
  return { ok: false };
}
function errorOf(res) {
  const msg = res?.json?.error?.message || res?.raw || "unknown error";
  return `HTTP ${res.status}: ${String(msg).slice(0, 300)}`;
}
function clip(text, n = 220) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n) + "…" : s;
}
function oneLine(text) {
  return String(text || "").replace(/\|/g, "\\|").replace(/\s+/g, " ");
}

// --- individual tests ---------------------------------------------------------
async function testPlainText(model) {
  const res = await callGemma(model, {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: "user", parts: [{ text: "In one short sentence, what should an Indian bank customer do if they get an SMS saying their KYC expired and they must click a link?" }] }],
    generationConfig: { temperature: 0.2 },
  });
  const text = textOf(res);
  return {
    ok: res.ok && text.length > 0, tries: res.tries,
    elapsedMs: res.elapsedMs,
    thoughts: hasThoughts(res),
    text,
    error: res.ok ? (text ? "" : "200 but no text parts") : errorOf(res),
  };
}

async function testImage(model) {
  const jpg = join(ROOT, "scripts", "test.jpg");
  const png = join(ROOT, "scripts", "test.png");
  const file = existsSync(jpg) ? jpg : existsSync(png) ? png : null;
  if (!file) return { ok: false, skipped: true, elapsedMs: 0, thoughts: false, text: "", error: "no scripts/test.jpg or scripts/test.png — drop any screenshot there and re-run" };
  const mimeType = file.endsWith(".png") ? "image/png" : "image/jpeg";
  const data = readFileSync(file).toString("base64");
  const res = await callGemma(model, {
    contents: [{ role: "user", parts: [{ text: "What text is in this image?" }, { inlineData: { mimeType, data } }] }],
    generationConfig: { temperature: 0.2 },
  });
  const text = textOf(res);
  return {
    ok: res.ok && text.length > 0, tries: res.tries,
    elapsedMs: res.elapsedMs,
    thoughts: hasThoughts(res),
    text,
    error: res.ok ? (text ? "" : "200 but no text parts") : errorOf(res),
  };
}

async function testFunctionCalling(model) {
  const tools = [{
    functionDeclarations: [{
      name: "get_time",
      description: "Return the current time. Call this whenever the user asks what time it is.",
      parameters: { type: "object", properties: { city: { type: "string", description: "Optional city name" } }, required: [] },
    }],
  }];
  const userContent = { role: "user", parts: [{ text: "What time is it? Use the tool." }] };
  const first = await callGemma(model, {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [userContent],
    tools,
    generationConfig: { temperature: 0.2 },
  });
  const calls = functionCallsOf(first);
  const out = {
    ok: false,
    tries: first.tries,
    elapsedMs: first.elapsedMs,
    thoughts: hasThoughts(first),
    firstText: textOf(first),
    calls,
    followUpOk: false,
    followUpText: "",
    followUpElapsedMs: 0,
    error: first.ok ? "" : errorOf(first),
  };
  if (!first.ok) return out;
  out.ok = calls.length > 0;
  if (!calls.length) { out.error = "no functionCall part returned"; return out; }
  // Send the tool results back exactly as the spec describes.
  const modelContent = first.json.candidates[0].content;
  const responseParts = calls.map((c) => ({
    functionResponse: { name: c.name, response: { result: { time: new Date().toISOString(), note: "test result" } } },
  }));
  const second = await callGemma(model, {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [userContent, modelContent, { role: "user", parts: responseParts }],
    tools,
    generationConfig: { temperature: 0.2 },
  });
  const text = textOf(second);
  out.followUpOk = second.ok && text.length > 0;
  out.followUpText = text;
  out.followUpElapsedMs = second.elapsedMs;
  if (!second.ok) out.error = errorOf(second);
  return out;
}

async function testJsonMode(model) {
  const prompt = "A message says: 'Your SBI account will be blocked today. Update KYC at http://sbi-yono-kyc-verify.top/login'. Give your verdict as a single JSON object matching the schema. Output JSON only.";
  const variants = [
    { key: "jsonSchema", label: "responseMimeType + responseJsonSchema",
      gen: { temperature: 0.2, responseMimeType: "application/json", responseJsonSchema: VERDICT_SCHEMA }, prompt },
    { key: "schema", label: "responseMimeType + responseSchema",
      gen: { temperature: 0.2, responseMimeType: "application/json", responseSchema: VERDICT_SCHEMA }, prompt },
    { key: "mimeOnly", label: "responseMimeType only",
      gen: { temperature: 0.2, responseMimeType: "application/json" }, prompt },
    { key: "promptOnly", label: "plain prompt only",
      gen: { temperature: 0.2 }, prompt: `${prompt}\n\nJSON schema:\n${JSON.stringify(VERDICT_SCHEMA)}` },
  ];
  const attempts = [];
  for (const v of variants) {
    const res = await callGemma(model, {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: v.prompt }] }],
      generationConfig: v.gen,
    });
    const text = textOf(res);
    const parsed = res.ok ? tryParseJson(text) : { ok: false };
    const attempt = {
      key: v.key, label: v.label, ok: res.ok && parsed.ok, httpOk: res.ok, parsedOk: parsed.ok,
      elapsedMs: res.elapsedMs, thoughts: hasThoughts(res), text, error: res.ok ? (parsed.ok ? "" : `unparseable text (${clip(text, 120)})`) : errorOf(res),
    };
    attempts.push(attempt);
    console.log(`    JSON ${v.key}: ${attempt.ok ? "OK" : "FAIL"} (${res.elapsedMs} ms) ${attempt.ok ? "" : attempt.error}`);
    if (attempt.ok) break; // use the first working mode in preference order
  }
  return attempts;
}

// --- run everything -----------------------------------------------------------
const results = {};
for (const model of MODELS) {
  console.log(`\n=== ${model} ===`);
  console.log("  [1] plain text…");
  const plain = await testPlainText(model);
  console.log(`      ${plain.ok ? "OK" : "FAIL"} in ${plain.elapsedMs} ms, thoughts=${plain.thoughts}${plain.ok ? "" : " — " + plain.error}`);
  console.log("  [2] image input…");
  const image = await testImage(model);
  console.log(`      ${image.skipped ? "SKIPPED" : image.ok ? "OK" : "FAIL"} in ${image.elapsedMs} ms${image.skipped ? " — " + image.error : ""}`);
  console.log("  [3] function calling…");
  const fn = await testFunctionCalling(model);
  console.log(`      functionCall=${fn.ok ? "YES" : "NO"} in ${fn.elapsedMs} ms; follow-up answer=${fn.followUpOk ? "YES" : "NO"} in ${fn.followUpElapsedMs} ms ${fn.ok ? "" : "— " + fn.error}`);
  console.log("  [4] structured JSON…");
  const json = await testJsonMode(model);
  console.log("  [5] thought parts:", plain.thoughts || image.thoughts || fn.thoughts || json.some((j) => j.thoughts) ? "SEEN" : "none seen");
  results[model] = { plain, image, fn, json };
}

// --- summary + constants --------------------------------------------------------
const anyFn = MODELS.some((m) => results[m].fn.ok && results[m].fn.followUpOk);
const jsonModeFor = (m) => results[m].json[results[m].json.length - 1]?.key || "promptOnly";
const p31 = results["gemma-4-31b-it"], p26 = results["gemma-4-26b-a4b-it"];
const avgPlain = (r) => r.plain.ok ? r.plain.elapsedMs : Infinity;
const primary = avgPlain(p31) > 12000 && avgPlain(p26) <= 12000 ? "gemma-4-26b-a4b-it" : "gemma-4-31b-it";
const fallback = primary === "gemma-4-31b-it" ? "gemma-4-26b-a4b-it" : "gemma-4-31b-it";
// JSON_MODE must work on the primary model (prefer the strongest mode that works on both).
const modes = ["jsonSchema", "schema", "mimeOnly", "promptOnly"];
const modeOf = (m) => { const ok = results[m].json.find((j) => j.ok); return ok ? ok.key : "promptOnly"; };
const working = modes.filter((k) => MODELS.every((m) => results[m].json.some((j) => j.key === k && j.ok)));
const jsonMode = working[0] || modeOf(primary);

const md = [];
md.push("# Gemma 4 API findings (Milestone 0)", "");
md.push(`Generated: ${new Date().toISOString()} by \`scripts/test-gemma.mjs\``, "");
md.push(`Endpoint: \`https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent\` with \`x-goog-api-key\`.`, "");
md.push("## Summary", "");
md.push("| Check | gemma-4-31b-it | gemma-4-26b-a4b-it |", "|---|---|---|");
const cell = (r, okText = "works") => r.skipped ? "skipped" : r.ok ? `${okText}, ${r.elapsedMs} ms${r.tries > 1 ? ` (${r.tries} attempts)` : ""}` : `**FAILS** — ${oneLine(r.error)}`;
md.push("", "Note: HTTP 503 \"model is currently experiencing high demand\" responses were retried up to 3 times before recording a failure; timings are for the successful attempt only.", "");
md.push(`| 1. Plain text | ${cell(p31.plain)} | ${cell(p26.plain)} |`);
md.push(`| 2. Image input | ${cell(p31.image)} | ${cell(p26.image)} |`);
md.push(`| 3. Function calling (call + follow-up) | ${p31.fn.ok ? `call OK (${p31.fn.elapsedMs} ms), follow-up ${p31.fn.followUpOk ? "OK" : "FAIL"}` : "**FAILS** — " + oneLine(p31.fn.error)} | ${p26.fn.ok ? `call OK (${p26.fn.elapsedMs} ms), follow-up ${p26.fn.followUpOk ? "OK" : "FAIL"}` : "**FAILS** — " + oneLine(p26.fn.error)} |`);
md.push(`| 4. JSON mode | \`${modeOf("gemma-4-31b-it")}\` | \`${modeOf("gemma-4-26b-a4b-it")}\` |`);
md.push(`| 5. Thought parts (\`thought: true\`) | ${p31.plain.thoughts ? "present (ignored by our parser)" : "none seen"} | ${p26.plain.thoughts ? "present (ignored by our parser)" : "none seen"} |`);
md.push("");
md.push("## Structured JSON attempts (in order)", "");
for (const m of MODELS) {
  md.push(`### ${m}`, "", "| Mode | HTTP | Parsed JSON | Time | Error / notes |", "|---|---|---|---|---|");
  for (const a of results[m].json) {
    md.push(`| \`${a.key}\` (${a.label}) | ${a.httpOk ? "OK" : "fail"} | ${a.parsedOk ? "yes" : "no"} | ${a.elapsedMs} ms${a.tries > 1 ? ` (${a.tries} attempts)` : ""} | ${a.error ? oneLine(a.error) : "—"} |`);
  }
  md.push("");
}
md.push("## Raw outputs (truncated)", "");
for (const m of MODELS) {
  const r = results[m];
  md.push(`### ${m}`, "");
  md.push(`- Plain text → ${r.plain.ok ? `"${clip(r.plain.text)}"` : "failed: " + oneLine(r.plain.error)}`);
  md.push(`- Image → ${r.image.skipped ? "skipped: " + r.image.error : r.image.ok ? `"${clip(r.image.text)}"` : "failed: " + oneLine(r.image.error)}`);
  md.push(`- Function call parts → ${r.fn.calls.length ? "`" + JSON.stringify(r.fn.calls) + "`" : "none"}${r.fn.followUpOk ? `; follow-up → "${clip(r.fn.followUpText)}"` : ""}`);
  const lastJson = r.json[r.json.length - 1];
  md.push(`- JSON (${lastJson.key}) → ${lastJson.ok ? "valid JSON: `" + clip(lastJson.text, 200) + "`" : "failed"}`);
  md.push("");
}
md.push("## Recommended constants for `lib/gemma.js`", "");
md.push("```js");
md.push(`const PRIMARY_MODEL = "${primary}";`);
md.push(`const FALLBACK_MODEL = "${fallback}";`);
md.push(`const JSON_MODE = "${jsonMode}"; // one of: jsonSchema | schema | mimeOnly | promptOnly`);
md.push("```", "");
md.push(`Function calling ${anyFn ? "works — use the Phase A tool loop" : "does NOT work — use the tools-in-code fallback"}.`, "");
md.push(`JSON_MODE works on both models: ${working.length ? "yes — " + working.join(", ") : "no mode worked on both; using the primary model's best mode"}.`, "");

writeFileSync(join(ROOT, "scripts", "API_FINDINGS.md"), md.join("\n"));
console.log("\nWrote scripts/API_FINDINGS.md");
console.log(`Recommended: PRIMARY=${primary} FALLBACK=${fallback} JSON_MODE=${jsonMode} tools=${anyFn ? "functionCalling" : "toolsInCode"}`);
