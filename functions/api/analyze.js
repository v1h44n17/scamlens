// functions/api/analyze.js — POST /api/analyze
// Validates the request, runs the Gemma 4 pipeline, returns verdict + checks + report.
// Nothing from the screenshot or message is stored or logged: logs carry metadata only.

import { analyzeWithGemma, BUSY_MESSAGE } from "../../lib/gemma.js";
import { buildReport } from "../../lib/report.js";

const MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const LANGS = new Set(["en", "hi", "gu"]);
const MAX_IMAGE_B64 = 7000000; // ~5 MB binary
const MAX_TEXT = 5000;

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const bad = (error) => json({ ok: false, error }, 400);

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return bad("Request body must be valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Request body must be a JSON object.");

  const image = typeof body.image === "string" ? body.image.trim() : "";
  const text = typeof body.text === "string" ? body.text : "";
  const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
  const lang = body.lang === undefined || body.lang === null || body.lang === "" ? "en" : body.lang;

  // --- request validation ---------------------------------------------------------
  if (!image && !text.trim()) return bad("Please add a screenshot, some message text, or both.");
  if (image) {
    if (!MIME_TYPES.has(mimeType)) return bad("Image must be JPEG, PNG or WebP.");
    if (image.length > MAX_IMAGE_B64) return bad("Image is too large. Please use an image under about 5 MB.");
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(image)) return bad("Image data must be base64 without the data: prefix.");
  }
  if (text.length > MAX_TEXT) return bad("Message text is too long (maximum 5,000 characters).");
  if (!LANGS.has(lang)) return bad("Language must be en, hi or gu.");
  if (!env || !env.GEMINI_API_KEY) return json({ ok: false, error: "Server is missing GEMINI_API_KEY" }, 500);

  // --- run the pipeline -----------------------------------------------------------
  try {
    const result = await analyzeWithGemma({
      apiKey: env.GEMINI_API_KEY,
      image,
      mimeType,
      text: text.trim(),
      lang,
    });

    // Metadata-only log line (no user content).
    const attempts = (result.trace || []).map((t) =>
      `${t.phase}:${t.model}:${t.ok ? "ok" : t.status || t.reason}:${t.ms}ms`);

    if (!result.ok) {
      console.log(JSON.stringify({ event: "analyze", ok: false, reason: "upstream", elapsedMs: result.elapsedMs, attempts }));
      // Status counts only (e.g. {"503":9,"timeout":1}) so an outage can be told apart from a bug.
      const upstream = {};
      for (const t of result.trace || []) { const k = String(t.status || t.reason); upstream[k] = (upstream[k] || 0) + 1; }
      return json({ ok: false, error: BUSY_MESSAGE, upstream }, 502);
    }

    const report = buildReport(result.verdict, result.checks);
    console.log(JSON.stringify({
      event: "analyze", ok: true, model: result.model, elapsedMs: result.elapsedMs,
      verdict: result.verdict.verdict, risk: result.verdict.risk_score, checks: result.checks.length, attempts,
    }));
    return json({
      ok: true,
      model: result.model,
      verdict: result.verdict,
      checks: result.checks,
      report,
      elapsedMs: result.elapsedMs,
    });
  } catch {
    console.error(JSON.stringify({ event: "analyze", ok: false, reason: "internal_error" }));
    return json({ ok: false, error: BUSY_MESSAGE }, 502);
  }
}
