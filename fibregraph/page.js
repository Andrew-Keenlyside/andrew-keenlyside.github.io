// FibreGraph page: everything below the hero that moves or shines.
//  1. Page grain: one static random noise image the size of the window (no tile, no motion).
//  2. Glow (dark theme): a faint light taken from each image's own streamline density, spilling
//     onto the page around it (images from tools/fibregraph_glows.py).
//  3. Live plates: the still studies drawn as live stipple like the hero, from their tone before
//     stipple (tools/fibregraph_plates.py): grain that fades cell by cell to new random images, and a
//     light that leans gently towards the mouse. Without WebGL 2 the stippled JPEGs stay.
(() => {
  "use strict";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const dprOf = () => Math.min(window.devicePixelRatio || 1, 2);

  function randomBytes(n) {
    const a = new Uint8Array(n);
    for (let o = 0; o < n; o += 65536) crypto.getRandomValues(a.subarray(o, o + 65536));   // 64 KB per call
    return a;
  }

  // ---------- 1. page grain ----------
  const grain = document.createElement("canvas");
  grain.className = "fg-grain";
  grain.setAttribute("aria-hidden", "true");
  document.body.append(grain);
  document.documentElement.classList.add("fg-js");
  function paintGrain() {
    const w = Math.ceil(window.innerWidth), h = Math.ceil(window.innerHeight);
    if (grain.width >= w && grain.height >= h) return;
    grain.width = Math.max(w, grain.width); grain.height = Math.max(h, grain.height);
    const ctx = grain.getContext("2d"), img = ctx.createImageData(grain.width, grain.height), d = img.data;
    const r = randomBytes(grain.width * grain.height);
    for (let p = 0; p < r.length; p++) { d[4 * p] = d[4 * p + 1] = d[4 * p + 2] = r[p]; d[4 * p + 3] = 255; }
    ctx.putImageData(img, 0, 0);
  }
  paintGrain();
  let rz = 0;
  window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(paintGrain, 200); });

  // ---------- 2. glow behind the images ----------
  const PAD = 0.35;   // as in tools/fibregraph_glows.py
  const layer = document.createElement("div");
  layer.className = "fg-glow-layer";
  layer.setAttribute("aria-hidden", "true");
  document.body.prepend(layer);
  const glows = [...document.querySelectorAll("[data-glow]")].map((el) => {
    const g = document.createElement("div");
    g.className = "fg-glow";
    g.style.backgroundImage = `url(${el.dataset.glow})`;
    layer.append(g);
    return [el, g];
  });
  function placeGlows() {
    layer.style.height = document.documentElement.scrollHeight + "px";
    for (const [el, g] of glows) {
      const r = el.getBoundingClientRect();
      Object.assign(g.style, {
        left: (r.left + window.scrollX - PAD * r.width).toFixed(0) + "px",
        top: (r.top + window.scrollY - PAD * r.height).toFixed(0) + "px",
        width: ((1 + 2 * PAD) * r.width).toFixed(0) + "px",
        height: ((1 + 2 * PAD) * r.height).toFixed(0) + "px",
      });
    }
  }
  placeGlows();
  new ResizeObserver(placeGlows).observe(document.body);
  document.fonts?.ready.then(placeGlows);

  // ---------- 3. live plates ----------
  const plates = [...document.querySelectorAll(".fg-img[data-tone]")];
  if (!plates.length || !document.createElement("canvas").getContext("webgl2")) return;

  const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS = `#version 300 es
precision highp float;
uniform sampler2D tTone, tN0, tN1;
uniform vec2 uRes, uNoiseSize, uLight;
uniform float uMixT, uCell, uLean;
uniform vec3 uGround, uInk;
out vec4 colour;
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uv = fc / uRes;
  vec2 tm = texture(tTone, uv).rg;
  float T = tm.r, M = tm.g;
  // a light that leans towards the mouse: up to a quarter brighter near it, a little dimmer away
  vec2 d = (uv - uLight) * vec2(uRes.x / uRes.y, 1.0);
  float lp = exp(-dot(d, d) / 0.12);
  T = clamp(T * mix(1.0, 0.85 + 0.4 * lp, uLean), 0.0, 1.0);
  // grain as in the hero: random images, one value per CSS pixel, each cell fading at its own moment
  float tt = pow(T, 1.15);
  vec2 nuv = (floor(fc / uCell) + 0.5) / uNoiseSize;
  vec4 na = texture(tN0, nuv), nb = texture(tN1, nuv);
  float sw = smoothstep(nb.b - 0.12, nb.b + 0.12, uMixT * 1.24 - 0.12);
  float n = mix(na.r, nb.r, sw);
  float strength = 0.45 + 0.55 * mix(na.g, nb.g, sw);
  float w = max(1e-4, min(0.4, 2.0 * min(tt, 1.0 - tt)));
  float B = clamp((tt - n) / w + 0.5, 0.0, 1.0);
  float ink = max(clamp(0.64 * B * strength + 0.36 * T, 0.0, 1.0), M * 0.97);   // strands crisp on top
  colour = vec4(mix(uGround, uInk, ink), 1.0);
}`;

  const ctx2d = document.createElement("canvas").getContext("2d");
  const rgb = (v) => { ctx2d.fillStyle = "#000"; ctx2d.fillStyle = v.trim(); const h = ctx2d.fillStyle; return [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255); };
  const SCHEMES = { theme: ["--ground", "--ink"], night: ["--night", "--thread"], paper: ["--paper", "--print-ink"] };

  function makePlate(el) {
    const imgs = [...el.querySelectorAll("img")];
    const w0 = Number(imgs[0].getAttribute("width")), h0 = Number(imgs[0].getAttribute("height"));
    const canvas = document.createElement("canvas");
    canvas.className = "fg-live";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", imgs[0].alt);
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
    if (!gl) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    try {
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) { console.warn("FibreGraph plate:", e); return null; }
    gl.useProgram(prog);
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = {};
    for (const n of ["tTone", "tN0", "tN1", "uRes", "uNoiseSize", "uLight", "uMixT", "uCell", "uLean", "uGround", "uInk"]) U[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(U.tTone, 0); gl.uniform1i(U.tN0, 1); gl.uniform1i(U.tN1, 2);

    // the JPEGs are no longer needed: stop them loading, keep the box's proportions
    el.style.aspectRatio = `${w0} / ${h0}`;
    const srcs = imgs.map((i) => i.getAttribute("src"));
    imgs.forEach((i) => { i.removeAttribute("src"); i.hidden = true; });
    el.insertBefore(canvas, imgs[imgs.length - 1].nextSibling);
    const restore = () => { canvas.remove(); el.style.aspectRatio = ""; imgs.forEach((i, k) => { i.src = srcs[k]; i.hidden = false; }); };

    const P = { el, gl, U, canvas, ready: false, visible: false, cw: 0, ch: 0, dpr: 1, nw: 0, nh: 0,
      noise: [gl.createTexture(), gl.createTexture()], cur: 0, start: 0, mix: 0,
      light: [0.5, 0.5], target: null, lean: 0, colours: [[0, 0, 0], [1, 1, 1]], dirty: true, restore };

    P.loadTone = () => {
      if (P.loading) return;
      P.loading = true;
      const img = new Image();
      img.decoding = "async";
      img.src = el.dataset.tone;
      img.decode().then(() => {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        P.ready = true; P.dirty = true;
        size(P);
      }).catch((e) => { console.warn("FibreGraph plate:", e); P.dead = true; restore(); });
    };

    el.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const r = el.getBoundingClientRect();
      P.target = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    });
    el.addEventListener("pointerleave", () => { P.target = null; });
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); P.dead = true; restore(); });
    return P;
  }

  function noiseImage(P, tex) {
    const { gl } = P;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, P.nw, P.nh, 0, gl.RGBA, gl.UNSIGNED_BYTE, randomBytes(P.nw * P.nh * 4));
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  }
  function bindNoise(P) {
    const { gl } = P;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, P.noise[P.cur]);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, P.noise[1 - P.cur]);
  }
  function size(P) {
    const r = P.el.getBoundingClientRect(), dpr = dprOf();
    const cw = Math.max(1, Math.round(r.width * dpr)), ch = Math.max(1, Math.round(r.height * dpr));
    if (cw !== P.cw || ch !== P.ch) { P.canvas.width = P.cw = cw; P.canvas.height = P.ch = ch; P.dpr = dpr; P.gl.viewport(0, 0, cw, ch); P.dirty = true; }
    const nw = Math.ceil(r.width), nh = Math.ceil(r.height);
    if (nw !== P.nw || nh !== P.nh) { P.nw = nw; P.nh = nh; noiseImage(P, P.noise[0]); noiseImage(P, P.noise[1]); bindNoise(P); P.dirty = true; }
  }
  function colours(P) {
    const cs = getComputedStyle(document.documentElement);
    const [g, i] = SCHEMES[P.el.dataset.scheme || "theme"];
    P.colours = [rgb(cs.getPropertyValue(g)), rgb(cs.getPropertyValue(i))];
    P.dirty = true;
  }
  function draw(P) {
    const { gl, U } = P;
    gl.uniform2f(U.uRes, P.cw, P.ch);
    gl.uniform2f(U.uNoiseSize, P.nw, P.nh);
    gl.uniform2f(U.uLight, P.light[0], P.light[1]);
    gl.uniform1f(U.uMixT, P.mix);
    gl.uniform1f(U.uCell, P.dpr);
    gl.uniform1f(U.uLean, P.lean);
    gl.uniform3fv(U.uGround, P.colours[0]);
    gl.uniform3fv(U.uInk, P.colours[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  const live = plates.map(makePlate).filter(Boolean);
  live.forEach(colours);
  const recolour = () => live.forEach(colours);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", recolour);
  new MutationObserver(recolour).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const byEl = new Map(live.map((P) => [P.el, P]));
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    const P = byEl.get(e.target);
    P.visible = e.isIntersecting;
    if (P.visible) P.loadTone();
  }), { rootMargin: "300px 0px" });
  live.forEach((P) => io.observe(P.el));
  const ro = new ResizeObserver((es) => es.forEach((e) => { const P = byEl.get(e.target); if (P.ready) size(P); }));
  live.forEach((P) => ro.observe(P.el));

  let last = 0;
  function tick(t) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.1, (t - (last || t)) / 1000);
    last = t;
    if (document.hidden) return;
    for (const P of live) {
      if (!P.visible || !P.ready || P.dead) continue;
      if (!reduce.matches) {
        if (!P.start) P.start = t;
        P.mix = (t - P.start) / 2000;
        if (P.mix >= 1) { P.cur = 1 - P.cur; noiseImage(P, P.noise[1 - P.cur]); bindNoise(P); P.start = t; P.mix = 0; }
        P.dirty = true;
      }
      // the light eases to the mouse and its lean fades in; with no mouse the lean fades out
      const k = reduce.matches ? 1 : Math.min(1, dt * 2);
      const goal = P.target ? 1 : 0;
      if (P.target) { P.light[0] += (P.target[0] - P.light[0]) * k; P.light[1] += (P.target[1] - P.light[1]) * k; }
      const nl = P.lean + (goal - P.lean) * k;
      if (Math.abs(nl - P.lean) > 1e-3 || P.target) { P.lean = nl; P.dirty = true; }
      if (P.dirty) { P.dirty = false; draw(P); }
    }
  }
  requestAnimationFrame(tick);
})();
