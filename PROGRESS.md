# ScamLens — Progress

**Event:** HACKCEMBER'26 x Parul University (MLH) · Track: Best Use of Gemma 4
**Repo:** https://github.com/v1h44n17/scamlens (public)
**Live URL:** https://scamlens-vp.pages.dev
**Last updated:** 29 Dec 2026, 12:20 PM IST

## Milestones

| # | Milestone | Tag | Status |
|---|-----------|-----|--------|
| 0 | API capability check (`scripts/test-gemma.mjs`) | — | Done (see `scripts/API_FINDINGS.md`) |
| 1 | Core analyze endpoint deployed | `v0.1.0` | Done |
| 2 | Full UI + demo samples | `v0.2.0` | Done |
| 3 | Tools + function calling | `v0.3.0` | Done |
| 4 | Report, share, languages, polish | `v0.4.0` | Done |
| 4.5 | Demo reliability: live 200s, saved sample results, busy notice | `v0.5.0` | Done |
| 5 | README, final checks, final deploy | `v1.0.0` | Done |
| 6 | UI/UX polish (branch `ui-polish`) | `v1.1.0` | Done |
| 7 | Design v2 + complaint report fix | `v1.2.0` | Done |
| 8 | Payment receipt accuracy | `v1.2.1` | Done |
| 9 | Cloudflare Workers deployment | `v1.2.2` | Done |

## Decisions & notes

- The session started in an unrelated repo (`~/dash`, a macOS app). ScamLens lives in its own
  directory `~/scamlens` with its own git repo so the other project is untouched.
- **Repo on GitHub:** created public as `v1h44n17/scamlens`; `.dev.vars` is gitignored and
  `git ls-files` was checked before the first push (no secrets tracked).
- **Primary/fallback swap (Milestone 0):** `gemma-4-31b-it` was extremely slow or returned
  503 under load (25–65 s per success). `gemma-4-26b-a4b-it` answered in ~2–12 s and did
  function calling correctly, so **primary = `gemma-4-26b-a4b-it`, fallback = `gemma-4-31b-it`**.
- **Function calling works** on Gemma 4 through the Gemini API, so Phase A uses the real
  tool-call loop (no tools-in-code fallback needed).
- **JSON mode:** `responseMimeType: "application/json"` only (`mimeOnly`) + schema in prompt.
  `responseJsonSchema` / `responseSchema` were accepted but the full verdict schema did not
  return within 60 s on 26b under load, so they are not used.
- **Thinking:** Gemma 4 returns `thought: true` parts; our parser ignores them.
  `thinkingConfig.thinkingBudget` is rejected with HTTP 400 ("not supported for this model").
- **Retry tuning (deviation from a plain 1+1 fallback):** the API shows bursts of fast
  HTTP 503 "high demand" errors, and the free tier allows only ~15 requests/min per model
  per project. Aggressive retries triggered **HTTP 429** on 26b with a `retryDelay`, so
  `callWithFallback` now paces retries: ~4–5 s pause after a 503, honours 429 `retryDelay`
  (capped 30 s), and runs the slow 31b fallback in parallel on its own paced loop so a
  hanging 31b call cannot block 26b retries. (Budgets were changed in v0.5.0, see below.)
- **First real end-to-end results:**
  - SBI KYC sample screenshot (local browser) → `SCAM`, risk 95, `check_url` found
    `sbi-yono-kyc-verify.top` not registered + imitates SBI, report draft built (31 s).
  - Plain text `hi` (local, after pacing change) → `LIKELY_SAFE`, risk 0, 45 s: Phase A
    succeeded on first try (2.1 s), Phase B needed 8 retries during a 503 storm, then 26b
    returned strict JSON (15 s). Proves pacing survives a storm without 429.
  - Live `/api/analyze` on the SBI SMS returned 502 in 56 s during a 503 storm; the same
    pipeline succeeds as soon as a request window opens (retry when API calms).
- **M3 tools/function calling:** `npm run test:tools` passes (URL/RDAP + look-alike, UPI
  handle check, phone types, entity regexes). `npm run test:pipeline` mocks the Gemini API
  and proves the Phase A loop: `functionCall` → `runTool` → `functionResponse` sent back
  → `DONE` → Phase B prompt contains tool results → JSON verdict, thoughts ignored; also
  proves primary 404 falls back to `gemma-4-31b-it`, guardrails upgrade LIKELY_SAFE on strong
  risk, bad values clamp, and the complaint report builds. Real `functionCall` parts were
  also observed from both models in Milestone 0.
- **v0.5.0 demo reliability:**
  - Production returned 502 on every live check until 06:24 UTC. A new `upstream` status count
    in the 502 body showed only 503s and timeouts, so Cloudflare and the secret were fine.
  - Part of it was our own doing: the 18 s per-attempt timeout aborted calls the API had accepted
    (one full verdict took 35.2 s). Hanging calls now stay alive and are hedged; total budget 85 s.
  - `thinkingLevel: "minimal"` cut the same Phase B call from 35.2 s to ~11 s.
  - Links/UPI IDs/phones first seen in the Phase B verdict are now checked too. Before, a
    screenshot got no checks at all if Phase A failed.
  - First live 200s: SBI text → SCAM 98 in 13.9 s; sample 1 screenshot → SCAM 95 in 35.5 s.
  - Reading the first captures exposed two real bugs, fixed before re-capturing the samples:
    (1) Gemma was not told today's date and called 29 Dec 2026 an "impossible future date";
    (2) `.me`/`.io` links were reported as "not registered" because rdap.org's own 404 (no RDAP
    service for that TLD) was read as the registry's answer. Regression test added.
  - Saved real live responses for the samples in `public/samples/results/`; shown only when a
    SAMPLE request fails or passes 25 s, with the amber banner. "Gemma is busy, retrying…" shows
    after 15 s. Verified in the browser with mocked responses, including that user uploads never
    request a saved file. A sample without a saved file in the chosen language uses English.
- **M4 polish verified:**
  - WhatsApp share is verdict- and language-aware (English/Hindi/Gujarati prefixes and
    tails; safe messages do not say "Scam alert"). Checked via mocked `/api/analyze`
    responses in the browser for English SCAM and Hindi LIKELY_SAFE.
  - Model fields containing `<img onerror=...>` render as literal text (textContent only),
    no injected element, no script execution; modal shows draft; paid box appears when
    `if_already_paid` is non-empty; footer updates per response (26b → 31b in the mock).
  - Language radio switches `html lang`, persists in localStorage, and drives `/api/analyze`.
  - 16 MB file rejected with the >15 MB toast; image preview/remove works; 4 sample canvases
    all load as JPEG blobs (67 KB / 60 KB / 78 KB / 69 KB); live page loads with zero console
    errors; tap targets 44–52 px.
  - `test:pipeline` also proves a primary 404 falls back to 31b, guardrails upgrade
    LIKELY_SAFE on strong risk, and thought parts never leak.
  - Frontend split into `public/app.js` (293 lines, state/events/API), `public/render.js`
    (195 lines, DOM helpers/result card/share/error), `public/image.js` (34 lines, canvas
    compression) so every source file is near or under ~300 lines; all flows re-verified
    offline in the browser after the split (sample upload → query, result, report, reset,
    Hindi safe result, network error, empty input).
  - Retry timers are cleared (`raceTimeout`/`raceUntil`/`waitAbortable`) so worker isolates
    and Node tests exit promptly. 26b Phase B attempts get 18 s each (a real success took
    14.98 s). `promptOnly` JSON was tried for 5 full attempts during a storm window with
    0 successes vs `mimeOnly`; reverted to `mimeOnly` for strict JSON.
- **API key:** only in gitignored `.dev.vars` locally and as a Cloudflare Pages secret in
  production. Never printed, never committed.
- **UI verified in the in-app browser** (localhost): 4 sample chips + language radio group
  render; KYC SMS sample shows canvas preview (720x1280 JPEG), loading steps, full result card
  (SCAM 95, red flags, real `check_url` row, next steps), report modal opens/copies/closes,
  "Check another" resets, empty-input error card appears; file input upload of
  `scripts/test.png` compresses to 1280x1280 JPEG preview. Screenshot saved at
  `docs/screenshot.png`.
- **M2 UI/UX:** dark theme tokens, 720px max-width cards, 44px+ tap targets, verdict colours
  (`#e5484d` / `#f5a524` / `#30a46c`), all model output rendered with `textContent`. Footer
  model name comes from `/api/health` and updates from each `/api/analyze` response.
- **Cloudflare Pages project** could not be named `scamlens` (Cloudflare API `code 8000000`
  unknown error on project create), so the project is `scamlens-vp` → https://scamlens-vp.pages.dev
  (deployed and verified; `/api/health` live returns both Gemma 4 model names).
- Look-alike domain check uses Levenshtein distance 1–2 (not 0) on brand labels ≥ 4 chars, so
  official domains like `google.co.in` are not falsely flagged; RDAP is skipped for restricted
  `.bank.in` / `.gov.in` zones (reports `lookup_failed`, not `not_found`).
- `rdap.org` blocks requests without a browser-like User-Agent (returns 403), so the RDAP
  request sends `User-Agent: Mozilla/5.0 (ScamLens link check)`.

## Known issues

- Gemini API intermittently returns fast 503 "high demand" errors for both Gemma 4 models
  for minutes at a time. Retries are paced (503 pauses, 429 retryDelay, parallel 31b
  fallback, hedged slow calls) for up to 85 s, but a long outage still ends in the friendly
  502 "busy" message for user uploads. Samples fall back to their saved results.
- `npm run deploy` publishes `public/` + `functions/` + bundled `lib/`. Cloudflare project
  create for the name `scamlens` failed with API error 8000000; using `scamlens-vp`.

## Final checks (v1.0.0)

- Live site: SBI text, all 4 sample screenshots (en), sample 1 (gu), a Hindi electricity scam
  (SCAM 90, Hindi answer) and a harmless `socket.io` link (LIKELY_SAFE 10) all returned 200.
- Typical live time is 15-50 s while Google returns 503s (~11 s of that is generation), so samples
  often switch to their saved result at 25 s. That is expected.
- No non-Gemma model names in the repo; API key absent from all tracked files and git history;
  no unsafe DOM APIs; `test:tools` and `test:pipeline` pass, also from a fresh clone.

## What's left

- Nothing required. Optional: demo video / Devpost text.

## UI/UX polish (`v1.1.0`)

- App code changed only in `public/`; `functions/` and `lib/` are identical to v1.0.0.
- One inline SVG icon sprite in `index.html` replaces the emoji icons (the WhatsApp share *text* keeps ⚠️).
- New: header pill + trust chips, drop zone with file name/size, scan line and skeleton while
  loading, risk gauge with plain-word scam type, status pills with a "Details" toggle, action bar
  that sticks to the bottom on phones, "How it works" strip, two-line footer, social preview tags.
- New files: `dom.js` (helpers), `checks.js` (check rows), `loading.js`, `report.js` (toast + complaint
  modal), `result.css`, `og.png`, `apple-touch-icon.png`. Every file is under 300 lines.
- Bug fixed on the way: pressing Enter on "Remove screenshot" opened the file picker.
- Tested in Chrome with mocked API responses at 320, 375, 599, 600 and 1440 px: samples, saved-result
  banner, busy note, languages, upload/paste/drop, 15 MB limit, report + copy, share, reset, errors,
  hostile model output, reduced motion, text contrast (4.5:1 or better).
- README and `og.png` show the new result card. The trust chip says "We don't store anything", and the
  README states that content is sent to Google's Gemini API and may be used by Google on the free tier.

## Design v2 + report fix (`v1.2.0`)

- **Design (`public/` only):** 1.25 type scale and 4-64px spacing as CSS variables, one blue accent (red/amber/
  green only as status colours in results), 12/8/4-column grid with a sticky side panel from 1024px,
  staggered reveal, CSS scroll-driven effects behind `@supports`, WebGL hero band (`hero.js`, 114 lines).
- **Shader cost:** 30 fps, DPR capped at 1.5, about 2% main thread on the dev Mac. Pauses off-screen and in hidden
  tabs; CSS gradient without WebGL, after context loss, or with reduced motion. Text contrast 9.9:1 or better.
- **Report bug fixed:** Gemma once checked `cybercrime.gov.in`, which was not in the message, and the draft listed it
  under "Suspicious links". Official domains (`.gov.in`, `.bank.in`, listed brands) are now left out of the links
  and red flags in the draft. Still reported: official links that redirect elsewhere, and Google Forms /
  Sites / Drive links, because anyone can publish there. Covered by pipeline test 6.
- Preview deployments now have their own `GEMINI_API_KEY` secret, so live checks work there too.
- Tested in Chrome only (320-1440px).

## Payment receipt accuracy (`v1.2.1`)

- **Bug:** a real Google Pay receipt came back SUSPICIOUS because of its small amount and masked digits.
- Masked UPI IDs and phone numbers now return status `masked` with no risk signal (grey "Masked by app" pill).
- The prompt asks for concrete evidence on receipts. Gemma still flagged "small amount", so `applyReceiptRules` in
  `lib/validate.js` drops flags that are only about a small amount, masking or general advice. If nothing
  else is left, and there is no risky context or tool signal, the verdict becomes LIKELY_SAFE.
- New context chips under the message box, and a neutral "Only your own bank or UPI app can confirm" line.
- **Limit:** a well-made fake receipt with no visible errors can also come back LIKELY_SAFE. A screenshot can't
  prove payment, so the result always says to check your own bank/UPI app.
- Covered by pipeline tests 7 and 8.

## Cloudflare Workers deployment (`v1.2.2`)

- `worker/index.js` routes `/api/*` to the existing Pages Functions handlers and serves `public/` as static assets.
  No changes to `lib/` or `public/`. Live at https://scamlens.vihaanp6248.workers.dev
- Pushing to `main` builds the Worker. The Pages project `scamlens-vp` has no Git connection, so it only changes
  with `npm run deploy`.
