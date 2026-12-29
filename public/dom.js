// public/dom.js — tiny DOM helpers. Text goes in through textContent only (never innerHTML).
const SVG_NS = "http://www.w3.org/2000/svg";

function fill(node, props, children) {
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const h = (tag, props = {}, children = []) => fill(document.createElement(tag), props, children);
export const svg = (tag, props = {}, children = []) => fill(document.createElementNS(SVG_NS, tag), props, children);

// Icon from the sprite at the top of index.html, e.g. icon("shield").
export const icon = (name, cls = "") => svg("svg", { class: ("icon " + cls).trim(), "aria-hidden": "true" }, [
  svg("use", { href: "#i-" + name }),
]);

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function scrollToNode(node, block = "start") {
  try { node.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block }); } catch { /* older browsers */ }
}
