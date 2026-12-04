// FibreGraph page: the background grain. One static random noise image the size of the window, on a
// fixed layer behind the content; the sticky top bar carries the same image from the window's corner, so
// they line up. Images and the hero sit on top and keep only their own grain. Nothing moves.
(() => {
  "use strict";

  function randomBytes(n) {
    const a = new Uint8Array(n);
    for (let o = 0; o < n; o += 65536) crypto.getRandomValues(a.subarray(o, o + 65536));   // 64 KB per call
    return a;
  }

  // a fixed layer behind the content, which the browser composites: no repaint while scrolling (a fixed
  // background-attachment repaints the whole window every frame)
  const layer = document.createElement("div");
  layer.className = "fg-grain-layer";
  layer.setAttribute("aria-hidden", "true");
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
      if (!layer.isConnected) document.body.prepend(layer);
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

// Image cards build up out of nothing as they scroll into view, as an alternative to fading in: like a
// progressive path-traced render, sparse samples land on the bare ground in the image's shape, fill in,
// and their noise falls away, until the card is clean once three quarters of it are in view. Scrubbed
// to the scroll (scrolling back up takes it back towards nothing); the noise is fixed per card, so it
// builds and resolves without boiling. Draws only while the scroll position changes.
// The arc is drawn at the screen's own pixels from its tone (img/arc-tone.webp) with the hero's grain, so
// that grain is never resampled; the trunk and dome are drawn from their JPEGs, which take over once
// resolved. Reduced motion: nothing resolves, the cards stand. Without WebGL 2 the JPEGs stand.
(() => {
  "use strict";
  const cards = [...document.querySelectorAll(".fg-img")];
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // the arc's JPEG carries data-src (no src), so it is fetched only when it is really shown
  const jpeg = (el) => el.querySelectorAll("img[data-src]").forEach((i) => { i.hidden = false; i.src = i.dataset.src; });
  document.documentElement.classList.add("fg-plates");   // tells the head script's safety timer we took over
  if (!cards.length) return;
  if (!document.createElement("canvas").getContext("webgl2")) { cards.forEach(jpeg); return; }

  const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  // the card builds up out of nothing like a progressive path-traced render: each pixel gets its first
  // sample at its own random moment (until then it is bare ground), then gains samples as the scroll
  // goes on. Each sample "finds" ink with chance q, so a pixel's estimate is k / (N q) times its true
  // ink: up to 8 samples counted exactly from fixed random numbers, more by the normal approximation,
  // plus a few stray samples that thin out as N grows. Every pixel is clean at the end.
  const SPECKLE = `
uniform highp sampler2DArray tSpeck;   // fixed random numbers, one set per CSS pixel
uniform vec2 uSpeckSize;
uniform float uP, uSpeckCell;
float speckle(float I, vec2 fc) {
  vec2 suv = (floor(fc / uSpeckCell) + 0.5) / uSpeckSize;
  vec4 a = texture(tSpeck, vec3(suv, 0.0)), b = texture(tSpeck, vec3(suv, 1.0));
  vec4 c = texture(tSpeck, vec3(suv, 2.0)), d = texture(tSpeck, vec3(suv, 3.0));
  float arrive = 0.35 * d.r;                        // this pixel's first sample
  if (uP <= arrive) return 0.0;                     // not sampled yet: bare ground
  float lp = clamp((uP - arrive) / (1.0 - arrive), 0.0, 1.0);
  float N = pow(2.0, 6.0 * pow(lp, 0.9));           // 1 sample at first, 64 near the end
  const float q = 0.1;
  float u[8] = float[8](a.r, a.g, a.b, a.a, b.r, b.g, b.b, b.a);
  float k = 0.0;
  for (int i = 0; i < 8; i++) k += clamp(N - float(i), 0.0, 1.0) * step(u[i], q);
  float rExact = k / (min(N, 8.0) * q);
  float z = sqrt(-2.0 * log(max(c.r, 1e-5))) * cos(6.2831853 * c.g);
  float rGauss = 1.0 + z * sqrt((1.0 - q) / (N * q));
  float r = max(mix(rExact, rGauss, smoothstep(8.0, 16.0, N)), 0.0);
  float stray = step(c.b, 0.06 / N) * (0.2 + 0.5 * c.a);   // a few, so the early samples keep the image's shape
  return mix(clamp(I * r + stray, 0.0, 1.0), I, smoothstep(0.7, 1.0, lp));
}`;
  const FS_TONE = `#version 300 es
precision highp float;
uniform sampler2D tTone, tNoise;
uniform vec2 uRes, uNoiseSize;
uniform vec3 uGround, uInk;
out vec4 colour;
${SPECKLE}
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 tm = texture(tTone, fc / uRes).rg;
  float T = tm.r, M = tm.g;
  // the hero's grain, finer and lighter: one random threshold and strength per device pixel, a soft
  // threshold whose mean is the tone, half grain and half continuous tone (as tools/fibregraph_plates.py)
  vec4 nz = texture(tNoise, (floor(fc) + 0.5) / uNoiseSize);
  float tt = pow(T, 1.15);
  float w = max(1e-4, min(0.4, 2.0 * min(tt, 1.0 - tt)));
  float B = clamp((tt - nz.r) / w + 0.5, 0.0, 1.0);
  float ink = max(clamp(0.5 * B * (0.6 + 0.4 * nz.g) + 0.5 * T, 0.0, 1.0), M * 0.97);
  colour = vec4(mix(uGround, uInk, speckle(ink, fc)), 1.0);
}`;
  const FS_IMG = `#version 300 es
precision highp float;
uniform sampler2D tImg;
uniform vec2 uRes;
uniform vec3 uGround, uInk;
out vec4 colour;
${SPECKLE}
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 c = texture(tImg, fc / uRes).rgb;
  vec3 axis = uInk - uGround;
  float I = clamp(dot(c - uGround, axis) / dot(axis, axis), 0.0, 1.0);   // the JPEG's ink, 0 ground to 1 ink
  colour = vec4(mix(uGround, uInk, speckle(I, fc)), 1.0);
}`;

  const PAPER = [237, 234, 227], INK = [22, 22, 26], NIGHT = [13, 14, 16], THREAD = [244, 241, 234];
  const unit = (c) => c.map((v) => v / 255);
  const bytes = (n) => { const a = new Uint8Array(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(a.subarray(o, o + 65536)); return a; };
  const dprOf = () => Math.min(window.devicePixelRatio || 1, 2);
  const live = [];

  function makeCard(el) {
    const tone = !!el.dataset.tone;
    if (!tone && reduce) return;                    // a JPEG card with reduced motion: it simply stands
    const imgs = [...el.querySelectorAll("img")];
    const canvas = document.createElement("canvas");
    canvas.className = "fg-live";
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.visibility = "hidden";             // shown once its noise is ready
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
    if (!gl) { jpeg(el); return; }
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    try {
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, tone ? FS_TONE : FS_IMG));
      gl.bindAttribLocation(prog, 0, "p");
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) { console.warn("FibreGraph card:", e); jpeg(el); return; }
    gl.useProgram(prog);
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const U = {};
    for (const n of ["tTone", "tNoise", "tImg", "tSpeck", "uRes", "uNoiseSize", "uSpeckSize", "uSpeckCell", "uP", "uGround", "uInk"]) U[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(U.tTone, 0); gl.uniform1i(U.tImg, 0); gl.uniform1i(U.tNoise, 1); gl.uniform1i(U.tSpeck, 2);
    const params = (target, filter, mip) => { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(target, k, v); };

    // until the card has resolved, its JPEG stays hidden: it must never show clean before its time
    const w0 = Number(imgs[0].getAttribute("width")), h0 = Number(imgs[0].getAttribute("height"));
    el.style.aspectRatio = `${w0} / ${h0}`;
    if (tone) imgs.forEach((i) => { i.hidden = true; });
    else imgs.forEach((i) => { i.style.visibility = "hidden"; });
    el.insertBefore(canvas, imgs[imgs.length - 1].nextSibling);
    const C = { el, gl, U, canvas, tone, imgs, prepared: false, loaded: false, p: -1, shown: 0, cw: 0, ch: 0, nw: 0, nh: 0, sw: 0, sh: 0 };
    C.restore = () => {
      C.dead = true; canvas.remove(); el.style.aspectRatio = "";
      imgs.forEach((i) => { i.style.visibility = ""; }); jpeg(el);
    };
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); C.restore(); });
    C.colours = tone || !imgs.some((i) => i.classList.contains("fg-d") && getComputedStyle(i).display !== "none")
      ? (tone ? [unit(NIGHT), unit(THREAD)] : [unit(PAPER), unit(INK)]) : [unit(NIGHT), unit(THREAD)];

    // the noise (the expensive part to make) and a blank source, so the card can show noise at once
    C.size = () => {
      const r = el.getBoundingClientRect(), dpr = dprOf();
      const cw = Math.max(1, Math.round(r.width * dpr)), ch = Math.max(1, Math.round(r.height * dpr));
      if (cw === C.cw && ch === C.ch) return;
      C.cw = cw; C.ch = ch; canvas.width = cw; canvas.height = ch; gl.viewport(0, 0, cw, ch);
      if (tone) {                                   // the arc's grain: one value per device pixel
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cw, ch, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes(cw * ch * 4));
        params(gl.TEXTURE_2D, gl.NEAREST); C.nw = cw; C.nh = ch;
      }
      const sw = Math.ceil(r.width), shh = Math.ceil(r.height);   // speckle: one set per CSS pixel
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture());
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, sw, shh, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes(sw * shh * 16));
      params(gl.TEXTURE_2D_ARRAY, gl.NEAREST); C.sw = sw; C.sh = shh;
      C.p = -1;
    };
    C.prepare = () => {
      if (C.prepared || C.dead) return;
      C.prepared = true;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, tone ? new Uint8Array([0, 0, 0]) : new Uint8Array(C.colours[0].map((v) => Math.round(v * 255))));
      params(gl.TEXTURE_2D, gl.NEAREST);
      C.size();
      canvas.style.visibility = "";
      C.p = -1; kick();
    };
    C.load = async () => {
      if (C.loading || C.dead) return;
      C.loading = true;
      try {
        let img;
        if (tone) { img = new Image(); img.decoding = "async"; img.src = el.dataset.tone; }
        else { img = imgs.find((i) => getComputedStyle(i).display !== "none") || imgs[0]; img.loading = "eager"; }
        await img.decode();
        if (!tone) C.colours = img.classList.contains("fg-d") ? [unit(NIGHT), unit(THREAD)] : [unit(PAPER), unit(INK)];
        C.prepare();
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
        if (tone) params(gl.TEXTURE_2D, gl.LINEAR); else { gl.generateMipmap(gl.TEXTURE_2D); params(gl.TEXTURE_2D, gl.LINEAR, true); }
        C.loaded = true;
        C.p = -1; kick();                            // a late image builds up to the scroll at the capped speed
      } catch (e) { console.warn("FibreGraph card:", e); C.restore(); }
    };
    live.push(C);
    return C;
  }

  // how far the card has risen into view: 0 with its top at the bottom of the screen, 1 once three
  // quarters of it are in view (a card taller than the screen: three quarters of a screen)
  function progress(el) {
    const r = el.getBoundingClientRect(), vh = window.innerHeight;
    return Math.min(1, Math.max(0, (vh - r.top) / Math.min(0.75 * r.height, 0.75 * vh)));
  }
  // the build shown follows the scroll, but no faster than a full build in about 0.8 s, so a quick scroll
  // still shows the card coming in (and a late image catches up the same way); small scrolls track closely
  const SPEED = 1.25;
  const approach = (shown, target, dt) => {        // eases in over about 0.1 s, never faster than SPEED a second
    const d = target - shown;
    return shown + Math.sign(d) * Math.min(Math.abs(d) * Math.min(1, dt * 10), dt * SPEED);
  };
  function update(C, dt) {
    if (!C.prepared || C.dead) return false;
    let target = reduce ? 1 : progress(C.el);
    if (!C.loaded) target = 0;                       // nothing until the image is in
    C.shown = reduce ? target : approach(C.shown, target, dt);
    const p = C.shown;
    const moving = Math.abs(target - p) > 0.002;
    if (Math.abs(p - C.p) < 0.002) return moving;
    C.p = p;
    C.el.dataset.build = p.toFixed(2);               // how far the card has built (0-1)
    const { gl, U } = C;
    gl.uniform2f(U.uRes, C.cw, C.ch);
    gl.uniform2f(U.uNoiseSize, C.nw, C.nh);
    gl.uniform2f(U.uSpeckSize, C.sw, C.sh);
    gl.uniform1f(U.uSpeckCell, dprOf());
    gl.uniform1f(U.uP, p);                           // 0 nothing, 1 clean (see SPECKLE)
    gl.uniform3fv(U.uGround, C.colours[0]);
    gl.uniform3fv(U.uInk, C.colours[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!C.tone) {                                   // resolved: the JPEG itself shows
      const done = C.loaded && p > 0.995;
      C.canvas.style.visibility = done ? "hidden" : "";
      C.imgs.forEach((i) => { i.style.visibility = done ? "" : "hidden"; });
    }
    return moving;
  }
  // one loop runs while the page scrolls or any card is still catching up with the scroll
  let running = false, lastT = 0;
  function kick() {
    if (running) return;
    running = true; lastT = 0;
    const step = (t) => {
      const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 1 / 60;
      lastT = t;
      let moving = false;
      for (const C of live) moving = update(C, dt) || moving;
      if (moving) requestAnimationFrame(step); else running = false;
    };
    requestAnimationFrame(step);
  }

  cards.forEach(makeCard);
  const byEl = new Map(live.map((C) => [C.el, C]));
  // make every card's noise and load its image early, one at a time in idle moments after the page has
  // loaded, so none is still loading when it is reached; a card coming near the screen goes first
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 50));
  const queue = live.slice();
  const work = () => {
    const C = queue.shift();
    if (!C) return;
    C.prepare();
    C.load().finally(() => idle(work));
  };
  const start = () => idle(work);
  if (document.readyState === "complete") start(); else window.addEventListener("load", start, { once: true });
  const near = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    const C = byEl.get(e.target);
    near.unobserve(e.target);
    const k = queue.indexOf(C);
    if (k >= 0) { queue.splice(k, 1); C.prepare(); C.load(); }
  }), { rootMargin: "1200px 0px" });
  live.forEach((C) => near.observe(C.el));

  window.addEventListener("scroll", kick, { passive: true });
  const ro = new ResizeObserver((es) => es.forEach((e) => { const C = byEl.get(e.target); if (C && C.prepared) { C.size(); C.p = -1; kick(); } }));
  live.forEach((C) => ro.observe(C.el));
  // a theme change swaps the trunk's JPEG: draw from the one now shown
  const retheme = () => live.forEach((C) => { if (!C.tone && C.loaded) { C.loading = false; C.loaded = false; C.load(); } });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", retheme);
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
})();

// Text below the hero comes in out of noise as it rises through the bottom third of the screen: a
// random dissolve from none of its pixels to all of them, scrubbed to the scroll and reversible. It uses
// 24 inline SVG filters (one fixed noise pattern, a lower cut-off at each step), so a step change is never
// waiting on an image and never blanks the text. Contact and the footer are left alone, and at the foot
// of the page everything stands in full, since nothing there can rise any further. The words stay in the
// page; reduced motion or no script: they stand.
(() => {
  "use strict";
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const blocks = [...document.querySelectorAll([
    ".fg-statement .fg-say", ".fg-statement .fg-facts > div",
    "main > section:not(.hero):not(.fg-statement):not(#contact) .sec-head > *", "main > section:not(.hero) dl.grid > div",
    ".pubs > li", ".fg-plate figcaption", ".fg-band figcaption",
  ].join(","))];
  if (!blocks.length) return;
  const LEVELS = 24, S = 256;
  // one random noise tile (one value per CSS pixel), read by every step's filter; step k shows the pixels
  // whose value is above its cut-off, so each step adds pixels to those already shown. Text that has not
  // started is made invisible instead (no filter work); finished text has no filter at all.
  const rnd = new Uint8Array(S * S * 4);
  for (let o = 0; o < rnd.length; o += 65536) crypto.getRandomValues(rnd.subarray(o, o + 65536));
  for (let q = 3; q < rnd.length; q += 4) rnd[q] = 255;
  const c = document.createElement("canvas"); c.width = c.height = S;
  c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rnd.buffer), S, S), 0, 0);
  const tile = c.toDataURL("image/png");
  let defs = "";
  for (let k = 1; k < LEVELS; k++) {
    const cut = 1 - k / LEVELS;
    defs += `<filter id="fg-dissolve-${k}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB" primitiveUnits="userSpaceOnUse">
      <feImage href="${tile}" x="0" y="0" width="${S}" height="${S}" preserveAspectRatio="none" result="t"/>
      <feTile in="t" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0" result="a"/>
      <feComponentTransfer in="a" result="m"><feFuncA type="discrete" tableValues="${Array.from({ length: 64 }, (_, i) => (i / 64 >= cut ? 1 : 0)).join(" ")}"/></feComponentTransfer>
      <feComposite in="SourceGraphic" in2="m" operator="in"/></filter>`;
  }
  const holder = document.createElement("div");
  holder.setAttribute("aria-hidden", "true");
  holder.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  holder.innerHTML = `<svg width="0" height="0" focusable="false">${defs}</svg>`;
  document.body.append(holder);
  const state = new Map(blocks.map((el) => [el, -1]));
  const set = (el, k) => {
    if (state.get(el) === k) return;
    state.set(el, k);
    el.style.opacity = k === 0 ? "0" : "";
    el.style.filter = k === 0 || k >= LEVELS ? "" : `url(#fg-dissolve-${k})`;
  };
  const shown = new Map();
  let moving = false, dt = 1 / 60;
  const update = () => {
    moving = false;
    const vh = window.innerHeight;
    const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    for (const el of blocks) {
      const t = el.getBoundingClientRect().top;
      const target = atEnd ? 1 : Math.min(1, Math.max(0, (vh - t) / (vh / 3)));   // 0 at the bottom edge, 1 a third up
      const was = shown.get(el) ?? target;
      const d = target - was;
      const p = was + Math.sign(d) * Math.min(Math.abs(d) * Math.min(1, dt * 10), dt * 2);   // a full dissolve takes at least 0.5 s
      shown.set(el, p);
      if (Math.abs(target - p) > 0.002) moving = true;
      set(el, Math.round(p * LEVELS));
    }
  };
  let running = false, lastT = 0;
  const kick = () => {
    if (running) return;
    running = true; lastT = 0;
    const step = (t) => {
      dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 1 / 60;
      lastT = t;
      update();
      if (moving) requestAnimationFrame(step); else running = false;
    };
    requestAnimationFrame(step);
  };
  window.addEventListener("scroll", kick, { passive: true });
  window.addEventListener("resize", kick);
  kick();
})();

// A thin bar along the top of the window that fills from left to right as the page is read: how far down
// the page the reader is. It eases to its new length, so it fills steadily rather than in jumps.
(() => {
  "use strict";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const bar = document.createElement("div");
  bar.className = "fg-progress";
  bar.setAttribute("aria-hidden", "true");
  document.body.append(bar);
  let shown = 0, running = false, last = 0;
  const target = () => {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
  };
  const step = (t) => {
    const dt = last ? Math.min(0.1, (t - last) / 1000) : 1 / 60;
    last = t;
    const goal = target(), d = goal - shown;
    shown = reduce ? goal : shown + d * Math.min(1, dt * 6);
    bar.style.transform = `scaleX(${shown.toFixed(4)})`;
    if (Math.abs(goal - shown) > 0.0005) requestAnimationFrame(step); else { running = false; last = 0; }
  };
  const kick = () => { if (!running) { running = true; requestAnimationFrame(step); } };
  window.addEventListener("scroll", kick, { passive: true });
  window.addEventListener("resize", kick);
  shown = target(); kick();
})();

