// FibreGraph hero: streamlines from a FibreGraph run on public HiP-CT (S-21-46), drawn as live stipple.
// The density textures are precomputed (tools/fibregraph_hero.py); this file only lights them,
// turns tone into grain and sweeps a 12 mm slab from left to right. Progressive: without WebGL
// a still frame is shown, without JS the <noscript> frame is.
(() => {
  "use strict";

  const field = document.getElementById("fg-field");
  if (!field) return;
  const stage = document.getElementById("fg-stage");
  const canvas = document.getElementById("fg-canvas");
  const svg = document.getElementById("fg-strands");
  const slider = document.getElementById("slice");
  const out = document.getElementById("slice-out");
  const pauseBtn = document.getElementById("pause");
  const coord = document.getElementById("fg-coord");
  const bar = document.getElementById("fg-bar");
  const heroText = document.querySelector(".hero-text");
  const base = field.dataset.base;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const darkQ = window.matchMedia("(prefers-color-scheme: dark)");

  function fallback() {
    if (stage.querySelector(".fg-static")) return;
    const pic = document.createElement("picture");
    pic.innerHTML = `<source srcset="${base}static-dark.jpg" media="(prefers-color-scheme: dark)"><img class="fg-static" src="${base}static-light.jpg" alt="">`;
    stage.prepend(pic);
    canvas.remove();
  }

  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, preserveDrawingBuffer: false });
  if (!gl) { fallback(); return; }

  // ---------- shader ----------
  const VS = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D tTone, tGlow, tGhost, tNoise;
uniform vec2 uRes, uOff, uTile, uGrid, uLight, uNoiseOff, uFade;
uniform vec4 uBox0, uBox1;
uniform float uScale, uDpr, uRad, uMix, uFeather;
uniform vec2 uT0, uT1;
uniform vec3 uM0, uM1, uGround, uInk;
// 0 inside a box (where text sits), rising to 1 a feather's width outside it
float clear(vec4 b, vec2 p) {
  vec2 d = max(b.xy - p, p - b.zw);
  return smoothstep(0.0, uFeather, max(d.x, d.y));
}
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 tp = (fc - uOff) / uScale;                 // tile pixels
  vec2 uv = tp / uTile;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  vec2 h = 1.0 / uTile;
  vec2 uc = clamp(uv, h, 1.0 - h);
  vec2 cell = uc / uGrid;
  float tone = mix(dot(texture2D(tTone, uT0 + cell).rgb, uM0), dot(texture2D(tTone, uT1 + cell).rgb, uM1), uMix);
  vec2 gc = clamp(uv, 4.0 * h, 1.0 - 4.0 * h) / uGrid;
  float glow = mix(dot(texture2D(tGlow, uT0 + gc).rgb, uM0), dot(texture2D(tGlow, uT1 + gc).rgb, uM1), uMix);
  float ghost = texture2D(tGhost, uc).r;
  float d = length(tp - uLight) / uRad;
  float lf = exp(-d * d);
  float lit = 0.22 + 0.78 * lf;
  float T = (0.08 * lf + 0.72 * tone * lit + 0.30 * ghost * lit + 0.25 * glow * lf) * inside;
  if (uFade.y > uFade.x) T *= smoothstep(uFade.x, uFade.y, fc.x);
  T *= clear(uBox0, fc) * clear(uBox1, fc);
  T = clamp(T, 0.0, 1.0);
  float n = texture2D(tNoise, fc / 256.0 + uNoiseOff).r;   // one noise texel per device pixel
  float B = step(n, pow(T, 1.15));
  float o = clamp(0.72 * B + 0.28 * T, 0.0, 1.0);
  gl_FragColor = vec4(mix(uGround, uInk, o), 1.0);
}`;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  let prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) { console.warn("FibreGraph hero:", e); fallback(); return; }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const n of ["tTone", "tGlow", "tGhost", "tNoise", "uRes", "uOff", "uTile", "uGrid", "uLight", "uNoiseOff", "uFade",
    "uScale", "uDpr", "uRad", "uMix", "uFeather", "uBox0", "uBox1", "uT0", "uT1", "uM0", "uM1", "uGround", "uInk"]) U[n] = gl.getUniformLocation(prog, n);

  async function texture(unit, url, repeat) {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  // ---------- state ----------
  let meta, strands = [], groups = [];
  let W = 0, H = 0, PX = 1, Y0 = 0, Z1 = 0, N = 0;
  let pos = Number(field.dataset.start) || 0;
  let dir = 1;
  let paused = reduce.matches;
  let visible = true;
  let pointer = null;               // tile px while a mouse is over the stage
  let light = null, lightHome = null;
  let fit = { scale: 1, offX: 0, offY: 0, cw: 0, ch: 0, dpr: 1 };
  let fade = [0, 0];
  let boxes = [[-9, -9, -9, -9], [-9, -9, -9, -9]];
  let ready = false;
  let noiseOff = [0, 0], lastBoil = 0;
  let ground = [0.9, 0.9, 0.9], ink = [0.07, 0.07, 0.07];
  let dirty = true, last = 0;

  const mm = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);
  const slabX = (p) => {
    const c = meta.centres_mm, i = Math.max(0, Math.min(N - 1, p));
    const a = Math.floor(i), b = Math.min(N - 1, a + 1);
    return c[a] + (c[b] - c[a]) * (i - a);
  };

  function readColours() {
    const cs = getComputedStyle(document.documentElement);
    const ctx = document.createElement("canvas").getContext("2d");
    const rgb = (v) => { ctx.fillStyle = "#000"; ctx.fillStyle = v.trim(); const h = ctx.fillStyle; return [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255); };
    ground = rgb(cs.getPropertyValue("--ground"));
    ink = rgb(cs.getPropertyValue("--ink"));
    dirty = true;
  }

  function layout() {
    const r = stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round(r.width * dpr)), ch = Math.max(1, Math.round(r.height * dpr));
    canvas.width = cw; canvas.height = ch;
    const scale = Math.max(cw / W, ch / H);           // cover, anchored right and centred: preserveAspectRatio xMaxYMid slice
    fit = { scale, offX: cw - W * scale, offY: (ch - H * scale) / 2, cw, ch, dpr };
    gl.viewport(0, 0, cw, ch);
    // fade the stipple out under the text column when the text sits over the image
    const over = getComputedStyle(field).position === "absolute";
    if (over && heroText) {
      const tr = heroText.getBoundingClientRect().right - r.left;
      fade = [(tr - r.width * 0.05) * dpr, (tr + r.width * 0.09) * dpr];
    } else fade = [0, 0];
    // clear the stipple under text that sits on the image: the caption and the corner readouts
    const pad = 14;
    const rect = (els) => {
      const rs = els.map((e) => e.getBoundingClientRect()).filter((q) => q.width && q.bottom > r.top && q.top < r.bottom);
      if (!rs.length) return [-9, -9, -9, -9];
      return [Math.min(...rs.map((q) => q.left)) - r.left - pad, Math.min(...rs.map((q) => q.top)) - r.top - pad,
              Math.max(...rs.map((q) => q.right)) - r.left + pad, Math.max(...rs.map((q) => q.bottom)) - r.top + pad].map((v) => v * dpr);
    };
    boxes = [rect([...field.querySelectorAll(".readout > *")]), rect([...stage.querySelectorAll(".fg-hud")])];
    maskStrands();
    // 20 mm scale bar, in CSS pixels
    bar.querySelector("i").style.width = (20 * PX * scale / dpr).toFixed(1) + "px";
    dirty = true;
    if (ready) render();   // a resized canvas is blank until drawn: draw now, not next frame
  }

  // The strands get the same clear areas as the stipple: fade under the text column, gaps under readouts.
  // Canvas pixels to tile pixels (the SVG's viewBox units).
  function maskStrands() {
    const tx = (v) => (v - fit.offX) / fit.scale, ty = (v) => (v - fit.offY) / fit.scale;
    const g = svg.querySelector("#fg-fade");
    if (fade[1] > fade[0]) { g.setAttribute("x1", tx(fade[0])); g.setAttribute("x2", tx(fade[1])); }
    else { g.setAttribute("x1", -2); g.setAttribute("x2", -1); }
    svg.querySelectorAll(".fg-box").forEach((el, i) => {
      const b = boxes[i];
      el.setAttribute("x", tx(b[0])); el.setAttribute("y", ty(b[1]));
      el.setAttribute("width", Math.max(0, (b[2] - b[0]) / fit.scale)); el.setAttribute("height", Math.max(0, (b[3] - b[1]) / fit.scale));
    });
    svg.querySelector("#fg-blur feGaussianBlur").setAttribute("stdDeviation", (14 * fit.dpr / fit.scale).toFixed(2));
  }

  function slabUniforms(i, which) {
    const t = Math.floor(i / 3), c = i % 3;
    const [cols, rows] = meta.grid;
    gl.uniform2f(which ? U.uT1 : U.uT0, (t % cols) / cols, Math.floor(t / cols) / rows);
    gl.uniform3f(which ? U.uM1 : U.uM0, c === 0 ? 1 : 0, c === 1 ? 1 : 0, c === 2 ? 1 : 0);
  }

  function render() {
    const p = Math.max(0, Math.min(N - 1, pos));
    const a = Math.floor(p), b = Math.min(N - 1, a + 1);
    slabUniforms(a, 0); slabUniforms(b, 1);
    gl.uniform1f(U.uMix, p - a);
    gl.uniform2f(U.uRes, fit.cw, fit.ch);
    gl.uniform2f(U.uOff, fit.offX, fit.offY);
    gl.uniform1f(U.uScale, fit.scale);
    gl.uniform1f(U.uDpr, fit.dpr);
    gl.uniform2f(U.uTile, W, H);
    gl.uniform2f(U.uGrid, meta.grid[0], meta.grid[1]);
    gl.uniform2f(U.uLight, light[0], light[1]);
    gl.uniform1f(U.uRad, 55 * PX);
    gl.uniform2f(U.uNoiseOff, noiseOff[0], noiseOff[1]);
    gl.uniform2f(U.uFade, fade[0], fade[1]);
    gl.uniform4fv(U.uBox0, boxes[0]);
    gl.uniform4fv(U.uBox1, boxes[1]);
    gl.uniform1f(U.uFeather, 36 * fit.dpr);
    gl.uniform3fv(U.uGround, ground);
    gl.uniform3fv(U.uInk, ink);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function updateStrands() {
    for (const g of groups) {
      const on = Math.abs(pos - g.slab) < 0.75;
      if (on !== g.on) { g.on = on; g.el.classList.toggle("on", on); }
    }
  }

  function updateReadout() {
    const x = slabX(pos);
    out.value = mm(x);
    slider.value = String(Math.round(pos));
    if (pointer) {
      const y = Y0 + pointer[0] / PX, z = Z1 - pointer[1] / PX;
      coord.textContent = `x ${mm(x)}  y ${mm(y)}  z ${mm(z)} mm`;
    } else coord.textContent = `x ${mm(x)} mm`;
  }

  function tick(t) {
    requestAnimationFrame(tick);
    if (!visible || document.hidden) { last = t; return; }
    const dt = Math.min(0.1, (t - (last || t)) / 1000);
    last = t;
    if (!paused) {
      pos += dir * dt * 1.6;
      if (pos >= N - 1) { pos = N - 1; dir = -1; }
      if (pos <= 0) { pos = 0; dir = 1; }
      dirty = true;
    }
    // the light follows the mouse; otherwise it drifts slowly near its home
    let target = pointer;
    if (!target) {
      target = reduce.matches ? lightHome
        : [lightHome[0] + 18 * PX * Math.sin(t / 7600), lightHome[1] + 10 * PX * Math.sin(t / 5900)];
    }
    const k = reduce.matches ? 1 : Math.min(1, dt * 4);
    const nx = light[0] + (target[0] - light[0]) * k, ny = light[1] + (target[1] - light[1]) * k;
    if (Math.abs(nx - light[0]) + Math.abs(ny - light[1]) > 0.05) { light = [nx, ny]; dirty = true; }
    // the grain boils eight times a second
    if (!reduce.matches && t - lastBoil > 125) { lastBoil = t; noiseOff = [Math.random(), Math.random()]; dirty = true; }
    if (dirty) { dirty = false; render(); updateStrands(); updateReadout(); }
  }

  function setPaused(p) {
    paused = p;
    pauseBtn.setAttribute("aria-pressed", String(p));
    pauseBtn.textContent = p ? "play" : "pause";
  }

  function buildStrands() {
    const NS = "http://www.w3.org/2000/svg";
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = `<defs>
      <linearGradient id="fg-fade" gradientUnits="userSpaceOnUse" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>
      <filter id="fg-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
      <mask id="fg-mask" maskUnits="userSpaceOnUse" x="-2000" y="-2000" width="6000" height="6000">
        <rect x="-2000" y="-2000" width="6000" height="6000" fill="url(#fg-fade)"/>
        <g filter="url(#fg-blur)"><rect class="fg-box" fill="#000"/><rect class="fg-box" fill="#000"/></g>
      </mask></defs><g id="fg-lines" mask="url(#fg-mask)"></g>`;
    const host = svg.querySelector("#fg-lines");
    const kinds = ["dot", "target", "ring", "dot", "ring", "target"];
    strands.forEach((s, i) => {
      const g = document.createElementNS(NS, "g");
      g.setAttribute("class", "fg-strand");
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", s.d);
      path.setAttribute("pathLength", "1");
      path.setAttribute("stroke-width", (2.1 - (i % 2) * 0.7).toFixed(1));
      g.append(path);
      const pts = s.d.slice(1).split(" L").map((q) => q.split(" ").map(Number));
      const end = pts[pts.length - 1];
      const kind = kinds[i % kinds.length];
      const add = (cls, r) => { const c = document.createElementNS(NS, "circle"); c.setAttribute("cx", end[0]); c.setAttribute("cy", end[1]); c.setAttribute("r", r); c.setAttribute("class", "end " + cls); g.append(c); };
      if (kind === "dot") add("dot", 2.6);
      if (kind === "ring") add("ring", 5.5);
      if (kind === "target") { add("dot", 1.8); add("ring", 5); add("halo", 8.5); }
      host.append(g);
      groups.push({ el: g, slab: s.slab, on: false });
    });
  }

  async function init() {
    try {
      [meta, strands] = await Promise.all([
        fetch(base + "meta.json").then((r) => r.json()),
        fetch(base + "strands.json").then((r) => r.json()),
      ]);
      [W, H] = meta.tile; PX = meta.px_per_mm; Y0 = meta.crop_mm.y[0]; Z1 = meta.crop_mm.z[1]; N = meta.slabs;
      await Promise.all([
        texture(0, base + "tone.webp", false),
        texture(1, base + "glow.webp", false),
        texture(2, base + "ghost.webp", false),
        texture(3, base + "noise.webp", true),
      ]);
    } catch (e) { console.warn("FibreGraph hero:", e); fallback(); return; }
    gl.uniform1i(U.tTone, 0); gl.uniform1i(U.tGlow, 1); gl.uniform1i(U.tGhost, 2); gl.uniform1i(U.tNoise, 3);

    lightHome = [(-20 - Y0) * PX, (Z1 - 10) * PX];   // y -20 mm, z +10 mm
    light = lightHome.slice();
    pos = Math.max(0, Math.min(N - 1, pos));
    slider.max = String(N - 1);
    buildStrands();
    readColours();
    ready = true;
    layout();
    setPaused(paused);
    stage.classList.add("live");

    new ResizeObserver(layout).observe(stage);
    document.fonts?.ready.then(layout);
    darkQ.addEventListener?.("change", readColours);
    new MutationObserver(readColours).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    reduce.addEventListener?.("change", () => { setPaused(reduce.matches || paused); dirty = true; });
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold: 0 }).observe(stage);

    stage.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const r = stage.getBoundingClientRect();
      const cx = (e.clientX - r.left) * fit.dpr, cy = (e.clientY - r.top) * fit.dpr;
      pointer = [(cx - fit.offX) / fit.scale, (cy - fit.offY) / fit.scale];
      dirty = true;
    });
    stage.addEventListener("pointerleave", () => { pointer = null; dirty = true; });
    slider.addEventListener("input", () => { pos = Number(slider.value); setPaused(true); dirty = true; });
    pauseBtn.addEventListener("click", () => setPaused(!paused));
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); fallback(); });

    requestAnimationFrame(tick);
  }

  init();
})();
