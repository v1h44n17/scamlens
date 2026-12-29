// functions/api/health.js — GET /api/health: confirms the app is up and which Gemma 4 models it uses.
import { PRIMARY_MODEL, FALLBACK_MODEL } from "../../lib/gemma.js";

export async function onRequestGet() {
  return Response.json(
    { ok: true, model: PRIMARY_MODEL, fallback: FALLBACK_MODEL },
    { headers: { "cache-control": "no-store" } },
  );
}
