# Gemma 4 API findings (Milestone 0)

Generated: 2026-12-29T04:39:45.180Z by `scripts/test-gemma.mjs`

Endpoint: `https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent` with `x-goog-api-key`.

## Summary

| Check | gemma-4-31b-it | gemma-4-26b-a4b-it |
|---|---|---|
| 1. Plain text | **FAILS** — HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. | works, 11729 ms |
| 2. Image input | skipped | **FAILS** — HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| 3. Function calling (call + follow-up) | **FAILS** — HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. | call OK (2806 ms), follow-up OK |
| 4. JSON mode | `promptOnly` | `promptOnly` |
| 5. Thought parts (`thought: true`) | none seen | present (ignored by our parser) |

## Structured JSON attempts (in order)

### gemma-4-31b-it

| Mode | HTTP | Parsed JSON | Time | Error / notes |
|---|---|---|---|---|
| `jsonSchema` (responseMimeType + responseJsonSchema) | fail | no | 625 ms | HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| `schema` (responseMimeType + responseSchema) | fail | no | 20058 ms | HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| `mimeOnly` (responseMimeType only) | fail | no | 787 ms | HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| `promptOnly` (plain prompt only) | OK | yes | 61592 ms | — |

### gemma-4-26b-a4b-it

| Mode | HTTP | Parsed JSON | Time | Error / notes |
|---|---|---|---|---|
| `jsonSchema` (responseMimeType + responseJsonSchema) | fail | no | 550 ms | HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| `schema` (responseMimeType + responseSchema) | fail | no | 732 ms | HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| `mimeOnly` (responseMimeType only) | fail | no | 807 ms | HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| `promptOnly` (plain prompt only) | fail | no | 999 ms | HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |

## Raw outputs (truncated)

### gemma-4-31b-it

- Plain text → failed: HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.
- Image → skipped: no scripts/test.jpg or scripts/test.png — drop any screenshot there and re-run
- Function call parts → none
- JSON (promptOnly) → valid JSON: ````json { "verdict": "SCAM", "risk_score": 100, "scam_type": "bank_kyc", "summary": "This is a phishing scam designed to steal your SBI banking credentials by creating a fake sense of urgency regardin…`

### gemma-4-26b-a4b-it

- Plain text → "Do not click the link; instead, verify your KYC status only through your bank's official app or by visiting a branch in person."
- Image → failed: HTTP 503: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.
- Function call parts → `[{"name":"get_time","args":{},"id":"call_16599228232740666833"}]`; follow-up → "The current time is 4:39 AM on December 29, 2026 (UTC)."
- JSON (promptOnly) → failed

## Recommended constants for `lib/gemma.js`

```js
const PRIMARY_MODEL = "gemma-4-26b-a4b-it";
const FALLBACK_MODEL = "gemma-4-31b-it";
const JSON_MODE = "promptOnly"; // one of: jsonSchema | schema | mimeOnly | promptOnly
```

Function calling works — use the Phase A tool loop.

JSON_MODE works on both models: no mode worked on both; using the primary model's best mode.
