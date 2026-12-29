// public/saved.js — saved Gemma 4 results for the four built-in samples.
// Used only when a live SAMPLE request fails or is too slow. User uploads never come here.

export const SAMPLE_TIMEOUT_MS = 25000;
export const SAMPLE_BUSY_MESSAGE = "Live Gemma 4 is busy right now. Showing this sample's saved Gemma 4 result from earlier today.";

async function fetchSaved(id, lang) {
  try {
    const res = await fetch(`/samples/results/sample${id}.${lang}.json`);
    if (!res.ok) return null;
    const data = await res.json(); // a missing file may come back as index.html -> not JSON -> null
    return data && data.ok === true && data.verdict ? { data, lang } : null;
  } catch { return null; }
}

// Saved result in the chosen language, else the English one, else null.
export async function loadSavedSample(sample, lang) {
  return (await fetchSaved(sample.id, lang)) || (lang !== "en" ? fetchSaved(sample.id, "en") : null);
}
