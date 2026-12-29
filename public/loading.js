// public/loading.js — "Analysing" card: progress steps, busy note and a skeleton of the result.
import { h, icon } from "./dom.js";

const bar = (width, cls = "") => h("span", { class: "bone " + cls, style: `width:${width}` });

function skeleton() {
  return h("div", { class: "skeleton", "aria-hidden": "true" }, [
    h("div", { class: "skeleton-head" }, [h("span", { class: "bone circle" }), h("div", {}, [bar("60%", "tall"), bar("42%")])]),
    bar("94%"), bar("72%"), bar("100%", "block"),
  ]);
}

// Shows the card in root and returns the timer IDs, so the caller can stop them.
export function showLoading(root, hasImage) {
  const labels = [hasImage ? "Reading the screenshot…" : "Reading the message…", "Checking links, UPI IDs and numbers…", "Writing the verdict…"];
  const items = labels.map((label) => h("li", { class: "step" }, [h("span", { class: "step-dot" }, icon("check")), h("span", { text: label })]));
  const busyNote = h("p", { class: "busy-note", role: "status", hidden: "", text: "Gemma is busy, retrying…" });
  root.replaceChildren(h("div", { class: "card loading-card" }, [
    h("h2", { class: "section-title", text: "Analysing" }),
    h("ul", { class: "steps" }, items),
    busyNote,
    skeleton(),
  ]));
  const activate = (idx) => items.forEach((li, i) => {
    li.classList.toggle("done", i < idx);
    li.classList.toggle("active", i === idx);
  });
  activate(0);
  return [
    setTimeout(() => activate(1), 3000),
    setTimeout(() => activate(2), 9000),
    setTimeout(() => { busyNote.hidden = false; }, 15000),
  ];
}
