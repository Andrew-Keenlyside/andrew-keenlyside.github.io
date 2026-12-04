// FibreGraph page: the background grain. One static random noise image the size of the window,
// laid behind the content (body and the sticky top bar share it, fixed to the window, so it lines
// up across them). Images and the hero sit on top and keep only their own grain. Nothing moves.
(() => {
  "use strict";

  function randomBytes(n) {
    const a = new Uint8Array(n);
    for (let o = 0; o < n; o += 65536) crypto.getRandomValues(a.subarray(o, o + 65536));   // 64 KB per call
    return a;
  }

  let url = null, size = [0, 0], alpha = -1;
  function paint() {
    const w = Math.ceil(window.innerWidth), h = Math.ceil(window.innerHeight);
    // strength comes from design.css (--grain), stored in the image's alpha
    const a = Math.round(255 * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--grain")) || 0.03));
    if (w <= size[0] && h <= size[1] && a === alpha) return;
    size = [Math.max(w, size[0]), Math.max(h, size[1])]; alpha = a;
    const c = document.createElement("canvas");
    c.width = size[0]; c.height = size[1];
    const ctx = c.getContext("2d"), img = ctx.createImageData(c.width, c.height), d = img.data;
    const r = randomBytes(c.width * c.height);
    for (let p = 0; p < r.length; p++) { d[4 * p] = d[4 * p + 1] = d[4 * p + 2] = r[p]; d[4 * p + 3] = a; }
    ctx.putImageData(img, 0, 0);
    c.toBlob((b) => {
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(b);
      document.documentElement.style.setProperty("--fg-grain", `url(${url})`);
      document.documentElement.classList.add("fg-js");
    });
  }
  paint();
  let rz = 0;
  window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(paint, 200); });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", paint);
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
})();

// The dealt moment (word-highlight): the statement after the hero rests in grey and turns to ink word
// by word as it crosses the middle of the screen, and back on the way up. Scrubbed to the scrollbar,
// nothing else on the page moves with the scroll. Reduced motion and no script: the statement in ink.
(() => {
  "use strict";
  const text = document.querySelector('[data-moment="word-highlight"]');
  if (!text || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const words = [];
  const split = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 3) {
        const frag = document.createDocumentFragment();
        for (const part of child.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) { frag.append(part); continue; }
          const w = document.createElement("span");
          w.className = "fg-w"; w.textContent = part;
          frag.append(w); words.push(w);
        }
        child.replaceWith(frag);
      } else if (child.nodeType === 1) split(child);
    }
  };
  split(text);
  text.classList.add("fg-wh");
  const FROM = 0.85, TO = 0.45;   // the statement's top at 85 % of the screen turns the first word, its bottom at 45 % the last
  let n = -1, queued = false;
  const update = () => {
    queued = false;
    const r = text.getBoundingClientRect(), vh = window.innerHeight;
    const start = vh * FROM, end = vh * TO;
    const t = Math.min(1, Math.max(0, (start - r.top) / Math.max(1, start - end + r.height)));
    const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    const k = atEnd ? words.length : Math.round(t * words.length);
    if (k === n) return;
    n = k;
    words.forEach((w, i) => w.classList.toggle("is-on", i < k));
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", queue);
  update();
})();
