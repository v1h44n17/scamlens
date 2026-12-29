# Gemma 4 API findings (Milestone 0)

Tested on **29 Dec 2026 (UTC)** against the official Gemini API:

`POST https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent`
with header `x-goog-api-key` (plain `fetch`, no SDK).

Sources: repeated runs of `scripts/test-gemma.mjs` plus targeted probes during the session.
The API had frequent **fast HTTP 503 "model is currently experiencing high demand"** bursts
all morning, so entries below say whether a capability was confirmed or only blocked by 503s.

## Summary

| Capability | `gemma-4-26b-a4b-it` (chosen primary) | `gemma-4-31b-it` (fallback) |
|---|---|---|
| 1. Plain text | works, ~2.4–11.7 s (multiple successes) | works, ~24.7–42 s; often 503 |
| 2. Image input | works — real Phase A tool call on a KYC SMS screenshot took 12.0 s; separate image probe was 503-limited | works in early probe (very slow, 31–62 s); often 503 |
| 3. Function calling (call + follow-up) | works: `functionCall` part returned, follow-up answer OK (~2.2–2.8 s) | works, ~31–62 s; often 503 |
| 4. JSON output | `mimeOnly` (`responseMimeType: "application/json"` + schema in prompt) returned a full valid verdict object; `promptOnly` also works (```json fences) | `mimeOnly` worked (~64.5 s); `promptOnly` worked (~61.6 s, fences) |
| 5. Thought parts (`thought: true`) | present; ignored by our parser | present; ignored by our parser |
| 6. `thinkingConfig.thinkingLevel: "minimal"` | **works, used.** Same Phase B prompt: 35.2 s with 1147 thought tokens by default, ~11 s with none on `minimal` | works (60.4 s) |
| 7. `thinkingConfig.thinkingBudget` | **HTTP 400** `INVALID_ARGUMENT`: "Thinking budget is not supported for this model." | same HTTP 400 |

## JSON mode details

| Mode | Result |
|---|---|
| `responseMimeType: "application/json"` + full verdict schema in the prompt (`mimeOnly`) | **Used.** Full Phase B prompt returned a parsed JSON verdict (9/9 required keys, verdict `SCAM`, risk 98) in one probe; small-schema prompts were not always strict JSON, so Phase B also instructs "Return only the JSON object" and the parser falls back to the `{...}` substring + one retry. |
| Plain prompt with schema (`promptOnly`) | Works on both models (often wrapped in ```json fences, handled by `parseJsonLoose`). Used as the fallback in `lib/gemma.js` if `mimeOnly` parsing fails. |
| `responseJsonSchema` / `responseSchema` | Accepted by the API for a tiny schema (`{"verdict":"SCAM"}` at ~8–9 s), but with the full verdict schema requests did not return within 60 s. Not used. |

## Raw observations (samples)

- `26b` plain + `temperature: 0.2`: 8433 ms, thought part (333 thought tokens) + JSON answer.
- `26b` `mimeOnly`: 9796 ms, thought part + strict JSON answer.
- `26b` function calling: `functionCall` part with `id`, follow-up answer ~2.2 s.
- `31b` plain: 24690 ms after 2 fast 503 retries; `mimeOnly`: 64546 ms after 5 fast 503 retries.
- Full Phase B probe (`26b`, `mimeOnly`): HTTP 200 after 7 attempts in 48.4 s, strict JSON parsed.
- Reliability probe during a demand burst: 0/12 `26b` calls in 42 s (9 fast 503s, 2 × 15 s timeouts, 1 fast 503).
- `thinkingConfig: { thinkingBudget: 0 }`: HTTP 400 on both models (unsupported, not a quota issue).

## Rate limits observed (important for retries)

- The free tier for Gemma 4 on the Gemini API is about **15 requests per minute per model
  per project** (community measurements, Dec 2026; Google shows the exact numbers in AI Studio).
  The two Gemma 4 models have separate buckets.
- During heavy retry testing (dozens of calls per minute) we saw **HTTP 429 RESOURCE_EXHAUSTED**
  on `gemma-4-26b-a4b-it`, while `gemma-4-31b-it` kept returning fast 503s. The 429 body carries a
  `retryDelay` (often 16–53 s).
- Conclusion: do **not** hammer the API. `callWithFallback` now pauses ~4–5 s after a 503,
  honours the 429 `retryDelay` (capped at 30 s), and keeps the slow 31b fallback on its own
  paced loop. The per-request budget is Phase A ≤ 20 s and 85 s in total.
- **Fast 503 = rejected, hanging = accepted (usually).** A 26b call that hung for 35.2 s returned a full
  verdict; the earlier 18 s per-attempt timeout was aborting calls like that. (31b sometimes
  hangs ~60 s and still ends in 503.) Hanging calls are now kept and hedged with a second call.

## Recommended constants for `lib/gemma.js`

```js
const PRIMARY_MODEL = "gemma-4-26b-a4b-it";
const FALLBACK_MODEL = "gemma-4-31b-it";
const JSON_MODE = "mimeOnly"; // one of: jsonSchema | schema | mimeOnly | promptOnly
```

- **Function calling works** — Phase A uses Gemma's real tool-calling loop.
- **31b is too slow to be the primary** (25–65 s when it succeeds, often 503), so 26b is primary
  and 31b is the fallback. In `callWithFallback` the fallback request runs in parallel with
  fast primary retries so a hanging 31b call cannot block retries on 26b.

## Rerunning the capability test

```bash
npm run test:gemma   # reads GEMINI_API_KEY from .dev.vars, writes scripts/API_FINDINGS.md
```

Because of the 503 bursts the script can report "not tested — HTTP 503 high demand" for
individual checks; rerun when the API is calmer for a complete table.
