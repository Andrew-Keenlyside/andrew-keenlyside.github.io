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

// Plates with the hero's grain (the arc): drawn once, still, at the screen's own pixels from the tone
// before grain (img/*-tone.webp, R tone, G strands), so the pixel-sized grain is never resampled (a
// resampled JPEG of it aliases). Not animated, not interactive. Without WebGL 2 the JPEG stays.
(() => {
  "use strict";
  const plates = [...document.querySelectorAll(".fg-img[data-tone]")];
  // the JPEG fallback carries data-src (no src), so it is fetched only when it is really shown
  const jpeg = (el) => el.querySelectorAll("img[data-src]").forEach((i) => { i.hidden = false; i.src = i.dataset.src; });
  document.documentElement.classList.add("fg-plates");   // tells the head script's safety timer we took over
  if (!plates.length) return;
  if (!document.createElement("canvas").getContext("webgl2")) { plates.forEach(jpeg); return; }
  const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS = `#version 300 es
precision highp float;
uniform sampler2D tTone, tNoise;
uniform vec2 uRes, uNoiseSize;
uniform float uCell;
uniform vec3 uGround, uInk;
out vec4 colour;
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 tm = texture(tTone, fc / uRes).rg;
  float T = tm.r, M = tm.g;
  // the hero's grain, finer and lighter: one random threshold and strength per device pixel, a soft
  // threshold whose mean is the tone, half grain and half continuous tone (as tools/fibregraph_plates.py)
  vec4 nz = texture(tNoise, (floor(fc / uCell) + 0.5) / uNoiseSize);
  float tt = pow(T, 1.15);
  float w = max(1e-4, min(0.4, 2.0 * min(tt, 1.0 - tt)));
  float B = clamp((tt - nz.r) / w + 0.5, 0.0, 1.0);
  float ink = max(clamp(0.5 * B * (0.6 + 0.4 * nz.g) + 0.5 * T, 0.0, 1.0), M * 0.97);
  colour = vec4(mix(uGround, uInk, ink), 1.0);
}`;
  const ctx2d = document.createElement("canvas").getContext("2d");
  const rgb = (v) => { ctx2d.fillStyle = "#000"; ctx2d.fillStyle = v.trim(); const h = ctx2d.fillStyle; return [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255); };
  const SCHEMES = { night: ["--night", "--thread"], theme: ["--ground", "--ink"] };
  const bytes = (n) => { const a = new Uint8Array(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(a.subarray(o, o + 65536)); return a; };

  plates.forEach((el) => {
    const imgs = [...el.querySelectorAll("img")];
    const canvas = document.createElement("canvas");
    canvas.className = "fg-live";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", imgs[0].alt);
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
    if (!gl) { jpeg(el); return; }
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    try {
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) { console.warn("FibreGraph plate:", e); jpeg(el); return; }
    gl.useProgram(prog);
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = {};
    for (const n of ["tTone", "tNoise", "uRes", "uNoiseSize", "uCell", "uGround", "uInk"]) U[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(U.tTone, 0); gl.uniform1i(U.tNoise, 1);
    const tex = (unit) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); return t; };
    const params = (filter) => { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); };

    // the canvas takes the JPEG's place and proportions; the JPEG loads only on a failure
    const w0 = Number(imgs[0].getAttribute("width")), h0 = Number(imgs[0].getAttribute("height"));
    el.style.aspectRatio = `${w0} / ${h0}`;
    imgs.forEach((i) => { i.hidden = true; });
    el.insertBefore(canvas, imgs[imgs.length - 1].nextSibling);
    const restore = () => { canvas.remove(); el.style.aspectRatio = ""; jpeg(el); };
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); restore(); });

    let ready = false, cells = [0, 0];
    function draw() {
      if (!ready) return;
      const r = el.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(1, Math.round(r.width * dpr)), ch = Math.max(1, Math.round(r.height * dpr));
      canvas.width = cw; canvas.height = ch;
      gl.viewport(0, 0, cw, ch);
      const nw = cw, nh = ch;   // one noise value per device pixel
      if (nw !== cells[0] || nh !== cells[1]) {
        cells = [nw, nh];
        tex(1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, nw, nh, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes(nw * nh * 4));
        params(gl.NEAREST);
      }
      const cs = getComputedStyle(document.documentElement), [g, i] = SCHEMES[el.dataset.scheme || "night"];
      gl.uniform2f(U.uRes, cw, ch);
      gl.uniform2f(U.uNoiseSize, nw, nh);
      gl.uniform1f(U.uCell, 1);
      gl.uniform3fv(U.uGround, rgb(cs.getPropertyValue(g)));
      gl.uniform3fv(U.uInk, rgb(cs.getPropertyValue(i)));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    let loading = false;
    const load = () => {
      if (loading) return;
      loading = true;
      const img = new Image();
      img.decoding = "async";
      img.src = el.dataset.tone;
      img.decode().then(() => {
        tex(0);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
        params(gl.LINEAR);
        gl.activeTexture(gl.TEXTURE0);
        ready = true;
        draw();
      }).catch((e) => { console.warn("FibreGraph plate:", e); restore(); });
    };
    new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) load(); }, { rootMargin: "600px 0px" }).observe(el);
    let rz = 0;
    new ResizeObserver(() => { cancelAnimationFrame(rz); rz = requestAnimationFrame(draw); }).observe(el);
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", draw);
    new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  });
})();

// The image cards appear once, the first time each comes into view, as the hero does: their bold strands
// trace on the bare ground, then the image develops behind them and its readouts follow. The traced
// lines lie exactly on the strands drawn into the image (img/*-strands.json, from
// tools/fibregraph_plates.py). Captions stay readable throughout. Reduced motion or no script: the
// cards simply stand.
(() => {
  "use strict";
  const cards = [...document.querySelectorAll(".fg-img[data-strands]")];
  if (!cards.length || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const NS = "http://www.w3.org/2000/svg";
  const node = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.append(e); return e; };
  const state = new Map();
  cards.forEach((el) => {
    el.classList.add("fg-pending");
    state.set(el, { data: null, seen: false, done: false });
  });
  function build(el, d) {
    const svg = node("svg", { class: "fg-trace", viewBox: `0 0 ${d.w} ${d.h}`, preserveAspectRatio: "none", "aria-hidden": "true" }, el);
    el.insertBefore(svg, el.querySelector(".fg-scale"));
    const g = node("g", {}, svg);
    d.strands.forEach((st, i) => node("path", { d: "M" + st.p.map((q) => q.join(" ")).join(" L"), "stroke-width": st.w, pathLength: 1, style: `--i:${i}` }, g));
    d.nodes.forEach((n, i) => {
      const at = (cls, r, sw) => node("circle", { class: cls, cx: n.x, cy: n.y, r, "stroke-width": sw ?? 0, style: `--i:${i}` }, g);
      if (n.kind === "dot") at("dot", n.r);
      if (n.kind === "ring") at("ring", n.r, n.ring);
      if (n.kind === "target") { at("dot", n.r * 0.32); at("ring", n.r, n.ring); at("halo", n.r * 1.7, n.halo); }
    });
    return svg;
  }
  function appear(el) {
    const s = state.get(el);
    if (s.done || !s.seen) return;
    if (!s.data) { if (s.data === false) { s.done = true; el.classList.remove("fg-pending"); } return; }
    s.done = true;
    const svg = build(el, s.data);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      svg.classList.add("on");                       // 1. the strands trace
      el.classList.add("fg-appear");                 // 2. the image and readouts develop (delayed in CSS)
      el.classList.remove("fg-pending");
    }));
  }
  // fetch each card's strands as it nears the screen; play when a third of it is in view
  const near = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    near.unobserve(e.target);
    const s = state.get(e.target);
    fetch(e.target.dataset.strands).then((r) => r.json()).then((d) => { s.data = d; }, () => { s.data = false; }).then(() => appear(e.target));
  }), { rootMargin: "600px 0px" });
  const seen = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    seen.unobserve(e.target);
    state.get(e.target).seen = true;
    appear(e.target);
  }), { threshold: 0.3 });
  cards.forEach((el) => { near.observe(el); seen.observe(el); });
})();

