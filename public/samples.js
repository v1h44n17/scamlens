// public/samples.js — demo screenshots drawn on <canvas> (or real files in /samples/).
// Every name, number, UPI ID and domain here is fictional.

const W = 720, H = 1280;
const FONT = '-apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

// --- canvas helpers -------------------------------------------------------------
function rr(ctx, x, y, w, h, r, fill, stroke, lw = 2) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}
function circle(ctx, x, y, r, fill) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}
function text(ctx, str, x, y, { size = 28, weight = 400, color = "#111", align = "left" } = {}) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(str, x, y);
}
// Split text into lines; breaks words that are wider than a full line (long links).
function layoutWords(ctx, str, maxWidth, size, weight) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  const space = ctx.measureText(" ").width;
  const lines = [];
  let line = [], lineWidth = 0;
  for (const raw of str.split(/\s+/).filter(Boolean)) {
    let word = raw, w = ctx.measureText(word).width;
    if (w > maxWidth) {
      let chunk = "";
      for (const ch of word) {
        if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
          lines.push([{ text: chunk, width: ctx.measureText(chunk).width }]);
          chunk = ch;
        } else chunk += ch;
      }
      word = chunk; w = ctx.measureText(word).width;
    }
    if (line.length && lineWidth + space + w > maxWidth) { lines.push(line); line = []; lineWidth = 0; }
    lineWidth += (line.length ? space : 0) + w;
    line.push({ text: word, width: w });
  }
  if (line.length) lines.push(line);
  return { lines, space };
}
// Draw wrapped text, colouring links blue like a real messaging app. Returns bottom y.
function drawWords(ctx, str, x, y, maxWidth, size, weight, color, linkColor, lineHeight) {
  const { lines, space } = layoutWords(ctx, str, maxWidth, size, weight);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = `${weight} ${size}px ${FONT}`;
  let yy = y;
  for (const line of lines) {
    let xx = x;
    for (const w of line) {
      const isLink = /^(https?:\/\/|www\.|t\.me\/)/i.test(w.text) || /\.(top|xyz|icu|shop|club|link)\b/i.test(w.text);
      ctx.fillStyle = isLink ? linkColor : color;
      ctx.fillText(w.text, xx, yy);
      xx += w.width + space;
    }
    yy += lineHeight;
  }
  return yy - lineHeight + size * 0.3;
}
// Bubble with wrapped text; returns the bubble's bottom y.
function bubble(ctx, str, x, y, w, { fill, color, linkColor, size = 30, weight = 400, pad = 28, lh = 43 }) {
  const maxW = w - pad * 2;
  const lines = layoutWords(ctx, str, maxW, size, weight).lines.length;
  const h = (lines - 1) * lh + size + pad * 2;
  rr(ctx, x, y, w, h, 28, fill);
  drawWords(ctx, str, x + pad, y + pad + size, maxW, size, weight, color, linkColor, lh);
  return y + h;
}
function homeBar(ctx) { rr(ctx, 270, 1252, 180, 8, 4, "#111111"); }
function smsInputBar(ctx, label) {
  rr(ctx, 26, 1128, 668, 74, 37, "#ffffff", "#d1d1d6", 2);
  text(ctx, label, 360, 1174, { size: 27, color: "#8e8e93", align: "center" });
  homeBar(ctx);
}

// --- the four demo screens --------------------------------------------------------
function drawKycSms(ctx) {
  ctx.fillStyle = "#f2f2f7"; ctx.fillRect(0, 0, W, H);
  rr(ctx, 0, 0, W, 170, 0, "#ffffff");
  text(ctx, "‹ Messages", 28, 58, { size: 26, weight: 500, color: "#0a7cff" });
  circle(ctx, 88, 120, 35, "#8e8e93");
  text(ctx, "VK", 88, 131, { size: 28, weight: 700, color: "#fff", align: "center" });
  text(ctx, "VK-SBlBNK", 142, 114, { size: 33, weight: 700, color: "#111" });
  text(ctx, "SMS · Today 10:42 am", 142, 148, { size: 22, color: "#8a8a8e" });
  ctx.fillStyle = "#d9d9de"; ctx.fillRect(0, 170, W, 2);
  bubble(ctx,
    "Dear Customer, your SBI YONO account will be BLOCKED today due to incomplete KYC. Update PAN immediately: http://sbi-yono-kyc-verify.top/login  Ignore to face suspension. -SBI",
    32, 226, 656, { fill: "#e5e5ea", color: "#111111", linkColor: "#0a66ff" });
  smsInputBar(ctx, "Text Message · SMS");
}

function drawFakePayment(ctx) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#f2fbf5"); g.addColorStop(0.55, "#ffffff"); g.addColorStop(1, "#f5f6f8");
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  text(ctx, "10:15", 34, 56, { size: 26, weight: 600, color: "#222" });
  text(ctx, "LTE  ▮▮▮▮", 686, 56, { size: 22, weight: 600, color: "#444", align: "right" });
  circle(ctx, 360, 292, 94, "#1fa463");
  ctx.strokeStyle = "#fff"; ctx.lineWidth = 18; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(313, 294); ctx.lineTo(346, 327); ctx.lineTo(411, 258); ctx.stroke();
  text(ctx, "Payment Successful", 360, 446, { size: 32, weight: 600, color: "#1f8a52", align: "center" });
  // Deliberately slightly misaligned layout (a real UPI screen is pixel-aligned).
  text(ctx, "₹5,000", 344, 560, { size: 104, weight: 800, color: "#111", align: "center" });
  text(ctx, "Paid to Rahul Sharma", 352, 632, { size: 36, weight: 600, color: "#222", align: "center" });
  rr(ctx, 58, 692, 594, 86, 18, "#e9f4ed", "#c8e0d0", 2);
  text(ctx, "From: sellerhelp.refund@ybl", 84, 747, { size: 31, weight: 500, color: "#1d3b2a" });
  rr(ctx, 96, 816, 566, 80, 16, "#f0f1f4");
  text(ctx, "UPI Ref No: 4821 9930 11", 384, 866, { size: 30, weight: 500, color: "#333", align: "center" });
  text(ctx, "29 Dec 2026, 10:15 am", 352, 956, { size: 28, color: "#777", align: "center" });
  ctx.fillStyle = "#d9dde2"; ctx.fillRect(122, 1004, 520, 2);
  rr(ctx, 196, 1072, 340, 80, 40, "#1f8a52");
  text(ctx, "Done", 366, 1125, { size: 32, weight: 700, color: "#fff", align: "center" });
  homeBar(ctx);
}

function drawJobOffer(ctx) {
  ctx.fillStyle = "#e5ddd5"; ctx.fillRect(0, 0, W, H);
  // light wallpaper pattern
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  for (let gy = 190; gy < 1120; gy += 120) for (let gx = 60; gx < W; gx += 140) circle(ctx, gx + (gy / 120 % 2) * 60, gy, 13, "rgba(255,255,255,0.22)");
  rr(ctx, 0, 0, W, 158, 0, "#075e54");
  text(ctx, "10:07", 34, 44, { size: 24, weight: 600, color: "#fff" });
  text(ctx, "←", 56, 118, { size: 42, weight: 500, color: "#fff" });
  circle(ctx, 122, 104, 34, "#25d366");
  text(ctx, "P", 122, 115, { size: 34, weight: 700, color: "#075e54", align: "center" });
  text(ctx, "+44 7700 900123", 170, 98, { size: 33, weight: 700, color: "#fff" });
  text(ctx, "online", 170, 132, { size: 24, color: "#c9e7e2" });
  text(ctx, "⋮", 684, 118, { size: 40, weight: 700, color: "#fff", align: "center" });
  rr(ctx, 256, 190, 208, 46, 23, "rgba(255,255,255,0.85)");
  text(ctx, "Today", 360, 222, { size: 24, weight: 500, color: "#667781", align: "center" });
  const msg = "Hi! I am Priya from Amazon HR team 😊 Part-time job: like YouTube videos and earn ₹3,000–₹8,000 daily from home. Only 10 min per task! Reply YES and join our Telegram: t.me/amazon_parttime_hr_desk";
  const bx = 30, by = 262, bw = 604, pad = 26, fsize = 30, lh = 43;
  const bottom = bubble(ctx, msg, bx, by, bw, { fill: "#ffffff", color: "#111b21", linkColor: "#1f7aec", size: fsize, pad, lh });
  ctx.fillStyle = "#ffffff";
  ctx.beginPath(); ctx.moveTo(bx + 6, by + 36); ctx.lineTo(bx - 16, by + 20); ctx.lineTo(bx + 24, by + 12); ctx.closePath(); ctx.fill();
  text(ctx, "10:07 am", bx + bw - pad, bottom - 16, { size: 22, color: "#667781", align: "right" });
  ctx.fillStyle = "#f0f2f5"; ctx.fillRect(0, 1150, W, 130);
  rr(ctx, 28, 1178, 590, 68, 34, "#ffffff");
  text(ctx, "Message", 60, 1222, { size: 28, color: "#8696a0" });
  circle(ctx, 662, 1212, 34, "#075e54");
  text(ctx, "➤", 662, 1223, { size: 28, color: "#fff", align: "center" });
  homeBar(ctx);
}

function drawRealBankSms(ctx) {
  ctx.fillStyle = "#f4f6f9"; ctx.fillRect(0, 0, W, H);
  rr(ctx, 0, 0, W, 176, 0, "#ffffff");
  text(ctx, "‹ Messages", 28, 58, { size: 26, weight: 500, color: "#0a7cff" });
  circle(ctx, 88, 122, 36, "#1f5fd1");
  text(ctx, "AX", 88, 133, { size: 28, weight: 700, color: "#fff", align: "center" });
  text(ctx, "AX-SBIINB", 142, 114, { size: 33, weight: 700, color: "#111" });
  text(ctx, "SMS · Transaction alert", 142, 148, { size: 22, color: "#8a8a8e" });
  ctx.fillStyle = "#dfe3ea"; ctx.fillRect(0, 176, W, 2);
  text(ctx, "Today, 10:03 am", 360, 214, { size: 24, weight: 500, color: "#8a929c", align: "center" });
  bubble(ctx,
    "Rs.250.00 debited from A/c XX4821 on 29-12-26 to VPA canteen.store@oksbi. UPI Ref No 436512998012. If not done by you, report via your bank's official app or call the number on your debit card.",
    32, 240, 656, { fill: "#dfe9f7", color: "#101828", linkColor: "#0a66ff" });
  smsInputBar(ctx, "Text Message · SMS");
}

// --- public API -------------------------------------------------------------------
export const SAMPLES = [
  { id: 1, label: "KYC SMS", context: "Got this SMS today.", draw: drawKycSms },
  { id: 2, label: "Payment screenshot", context: "A buyer on OLX sent me this screenshot saying he paid for my phone. Should I hand it over?", draw: drawFakePayment },
  { id: 3, label: "Job offer", context: "Is this job real?", draw: drawJobOffer },
  { id: 4, label: "Real bank SMS", context: "Got this after paying at the canteen.", draw: drawRealBankSms },
];

// Returns a JPEG Blob: real /samples/sampleN.jpg if present, else the drawn mock screen.
export async function loadSampleImage(sample) {
  try {
    const res = await fetch(`samples/sample${sample.id}.jpg`, { method: "HEAD" });
    const type = res.headers.get("content-type") || "";
    if (res.ok && type.startsWith("image/")) {
      const full = await fetch(`samples/sample${sample.id}.jpg`);
      if (full.ok) {
        const blob = await full.blob();
        if (blob.size > 1000) return blob;
      }
    }
  } catch { /* fall back to the canvas drawing */ }

  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  sample.draw(canvas.getContext("2d"));
  return await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not draw sample"))), "image/jpeg", 0.9);
  });
}
