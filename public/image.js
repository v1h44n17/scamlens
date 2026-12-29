// public/image.js — screenshot loading + canvas compression (longest side <=1280, JPEG 0.85).
const MAX_UPLOAD = 15 * 1024 * 1024; // 15 MB

// --- images: load, compress to JPEG <= 1280px, preview ---------------------------------
function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image"));
    img.src = url;
  });
}

export async function compressImage(blob) {
  if (blob.size > MAX_UPLOAD) throw new Error("That image is larger than 15 MB. Please use a smaller screenshot.");
  const url = URL.createObjectURL(blob);
  let img;
  try { img = await loadImageElement(url); }
  catch { URL.revokeObjectURL(url); throw new Error("That file doesn't look like an image ScamLens can read. Try a JPG, PNG or WebP screenshot."); }
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  URL.revokeObjectURL(url);
  if (!w0 || !h0) throw new Error("That image looks empty. Please try another screenshot.");
  const scale = Math.min(1, 1280 / Math.max(w0, h0));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w0 * scale));
  canvas.height = Math.max(1, Math.round(h0 * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { base64: dataUrl.split(",")[1] || "", mimeType: "image/jpeg", previewUrl: dataUrl };
}

