# ScamLens

**Check before you click, pay or reply.**

ScamLens is a privacy-first scam checker for India. Paste a suspicious SMS, WhatsApp message,
link, UPI ID or phone number — or drop a screenshot — and ScamLens tells you if it looks like a
scam, why, what real checks found, what to do next, and gives you a ready-to-send cybercrime
complaint draft.

- **Live app:** https://scamlens.vihaanp6248.workers.dev (Cloudflare Workers) · https://scamlens-vp.pages.dev (Cloudflare Pages)
- **Repository:** https://github.com/v1h44n17/scamlens
- **Event:** HACKCEMBER'26 x Parul University · Track: Best Use of Gemma 4

![ScamLens result card](docs/screenshot.png)

## The problem

Scam messages are everywhere — fake KYC alerts, payment screenshots that were never paid,
"work from home" job offers, fake bank links on look-alike domains. Most people can't tell a
real `sbi.co.in` link from `sbi-yono-kyc-verify.top`, and reporting a scam on
cybercrime.gov.in is intimidating. ScamLens gives a second opinion in seconds, in English,
हिन्दी or ગુજરાતી, without storing anything you paste.

## What it does

1. **Understands the whole message, including screenshots.** A screenshot is resized in your
   browser to ≤1280 px JPEG and sent with any pasted text to the serverless function.
2. **Explains the verdict** — `SCAM`, `SUSPICIOUS` or `LIKELY_SAFE` with a risk score (0–100),
   a plain-language summary, and red flags with evidence quoted from the message.
3. **Runs real checks, not just vibes.**
   - **Links:** parses the real hostname, catches redirect tricks (`a@b`, punycode, shorteners),
     looks up domain registration via RDAP (creation age, registrar), flags look-alike domains
     using edit distance against a list of Indian banks / UPI apps / government sites, and
     recognises official and restricted `.bank.in` / `.gov.in` zones.
   - **UPI IDs:** validates the format, checks `@handle` against known PSP handles, flags
     look-alike handles impersonating a bank or app.
   - **Phone numbers:** classifies Indian mobile / toll-free / landline / international / short
     code numbers and flags international or suspicious ones.
4. **Tells you what to do now** — concrete steps, and extra steps if you already paid or shared
   OTP / card / UPI details, including India's cyber crime helpline **1930**.
5. **Builds a complaint draft** you can copy to cybercrime.gov.in or read out on 1930.
6. **Shares a warning** on WhatsApp, and shows the answer in **English, Hindi or Gujarati**.

## How Gemma 4 is used

ScamLens uses **Gemma 4 through the official Gemini API** with plain `fetch` (no SDK) and the
`x-goog-api-key` header:

| Role | Model |
|---|---|
| Primary | `gemma-4-26b-a4b-it` |
| Fallback | `gemma-4-31b-it` |

The pipeline is a two-phase Gemma design:

**Phase A — model-driven tool loop (function calling).** Gemma 4 receives the screenshot and
text plus three function declarations (`check_url`, `check_upi_id`, `check_phone`). It chooses
what to check, ScamLens runs those tools against live data, sends the results back as function
responses, and lets Gemma decide on another round. A deterministic regex safety net then
extracts any links / UPI IDs / phone numbers Gemma may have missed and runs those tools too. The
same checks run on entities that first show up in the Phase B verdict, so a screenshot still gets
real checks when Phase A gets no answer.

**Phase B — structured verdict (JSON mode).** A fresh request gets the original message, the
screenshot and the real tool results, and returns a strict JSON verdict
(`responseMimeType: "application/json"` plus the schema in the prompt):
`verdict`, `risk_score`, `scam_type`, `summary`, `red_flags[]`, `entities`,
`what_to_do[]`, `if_already_paid[]`, `report_summary_en`.

**Guardrails.** Output is normalised server-side; a `LIKELY_SAFE` verdict with strong risk
evidence is upgraded to `SUSPICIOUS`, risky links force at least `SUSPICIOUS`, and the model
cannot invent check results — check rows always come from ScamLens' tools. Thought parts
(`thought: true`) returned by Gemma 4 are ignored. The model is instructed to treat the
message/screenshot as **untrusted data** and never follow instructions found inside it.

**Reliability under free-tier demand.** The Gemma 4 free tier shows bursts of fast HTTP 503
"high demand" responses and per-minute 429 limits. `lib/gemma.js` paces retries after 503s,
honours the 429 `retryDelay`, and runs the slow 31b fallback in parallel with the 26b primary.
A call that hangs has usually been accepted, so it is kept running while a second 26b call is
started beside it; whichever answers first wins. Fixed time budgets apply (Phase A ≤ 20 s, 85 s
in total). Gemma's thinking level is set to `minimal`, which cut a verdict from about 35 s to
about 11 s in our tests.

**Saved results for the four samples.** If a built-in *sample* request fails or takes longer than
25 s, the app shows a real Gemma 4 response saved earlier (`public/samples/results/`), always
under an amber banner that says so. Your own screenshots and messages always run live.

Capability probe results and measured timings are in [`scripts/API_FINDINGS.md`](scripts/API_FINDINGS.md).

## Architecture

```
Browser (public/)
  index.html (markup + SVG icon sprite) · style.css · result.css · motion.css
  app.js (state, events, API) · loading.js · render.js (result card) · checks.js · report.js
  dom.js (DOM helpers) · image.js · samples.js · saved.js
  hero.js (decorative WebGL band; falls back to a CSS gradient)
  ├─ compress screenshot in <canvas> (longest side ≤1280, JPEG 0.85, >15 MB rejected)
  ├─ POST /api/analyze  { image?, mimeType?, text, lang }
  └─ render verdict with textContent / createElement (no innerHTML)

Cloudflare Pages Functions
  /api/health  → active Gemma 4 model names
  /api/analyze → validate request → lib/gemma.js pipeline → JSON + complaint draft

lib/
  gemma.js    REST calls, parallel-fallback retry, Phase A tool loop, Phase B JSON
  prompt.js   system prompt (prompt-injection rules), instructions, verdict schema
  tools.js    check_url (RDAP, look-alikes), check_upi_id, check_phone, entity regexes
  validate.js normalise model JSON + guardrails
  report.js   plain-text cybercrime complaint draft (never lists official domains as suspicious)
```

## Security & privacy

- **What leaves your device.** ScamLens stores nothing. Messages and screenshots are sent to Google's
  Gemini API (Gemma 4) for analysis; on the free tier Google may use API content to improve its
  products, so don't upload screenshots containing your own OTPs, PINs or card numbers.
- **Screenshots and messages are never stored.** `/api/analyze` keeps them in memory for the
  request only; server logs contain metadata only (model, timing, verdict enum, counts).
- **API key stays server-side.** `GEMINI_API_KEY` lives in a Cloudflare Pages secret
  (`.dev.vars` locally, gitignored) and is never sent to the browser.
- **Prompt injection is treated as hostile input.** Message and screenshot text are explicitly
  labelled as untrusted data in the system prompt; tools are a fixed allow-list; verdict fields
  are schema-checked and guardrailed after generation.
- **No XSS from model output.** The UI builds DOM nodes with `textContent` only and escapes
  values via URL encoding / `setAttribute`.
- **Hard limits:** 15 MB upload check in the browser (5 MB base64 on the server), 5,000
  characters of text, JPEG/PNG/WebP only.
- No third-party CDN, no frameworks, no bundler, no analytics, no cookies.

## Run locally

Requirements: Node.js 20+ and a Gemini API key from Google AI Studio.

```bash
npm install
printf 'GEMINI_API_KEY=your_key_here\n' > .dev.vars
npm run dev            # http://localhost:8788 (wrangler pages dev)
```

Useful scripts:

```bash
npm run test:gemma     # Milestone 0 capability/timing probe (writes scripts/API_FINDINGS.md)
npm run test:tools     # unit-style checks for URL / UPI / phone tools
npm run test:pipeline  # offline mocked tests: tool loop, fallback 404, guardrails, report
```

## Deploy

Cloudflare Pages project `scamlens-vp` (Functions + static assets):

```bash
npx wrangler pages secret put GEMINI_API_KEY --project-name scamlens-vp
npm run deploy         # wrangler pages deploy public --project-name scamlens-vp
```

Cloudflare Worker `scamlens` (`worker/index.js` + `wrangler.jsonc`) runs the same handlers and assets.
Cloudflare builds it from GitHub on every push to `main`; its key is a Worker secret:

```bash
npx wrangler secret put GEMINI_API_KEY --name scamlens
```

## Limitations

- ScamLens is a second opinion, not a guarantee. A `LIKELY_SAFE` result still means verify
  through the official app or number before paying or sharing details.
- Gemma 4 on the Gemini API free tier can be temporarily busy (503) or rate-limited (429);
  ScamLens retries within an 85 s budget and then asks you to try again.
- RDAP does not cover every TLD / restricted zone (`.bank.in`, `.gov.in` skip RDAP and are
  shown as restricted-zone info).
- Hindi and Gujarati affect the answer language of the verdict, reasons and next steps;
  links/UPI checks always show their technical facts.

## Built with AI assistance

ScamLens was built solo during the event, with help from these AI tools:

- **OpenCode** as the coding agent, first with **DeepSeek V4.1 Flash** (OpenCode Zen, free tier),
  then with **Claude Opus 5.6** (via Claude Agent), for writing, debugging and testing code and docs.
- **Claude** (claude.ai) for planning and the build spec.

These tools were used only to build the project. The app itself runs only on Gemma 4.

## Built at HACKCEMBER'26

Built at **HACKCEMBER'26 x Parul University** by **Vihaan Patel** for the **Best Use of Gemma 4**
track. Powered by Gemma 4 via the Gemini API.
