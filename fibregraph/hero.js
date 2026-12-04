// FibreGraph hero: streamlines from a FibreGraph run on public HiP-CT (S-21-46), drawn as live stipple.
// tools/fibregraph_hero.py stores the streamline density as five left-to-right depth layers at 12 px/mm.
// Here WebGL 2 blurs and dims the layers away from a moving plane of focus, lights the result from the
// pointer, turns tone into stipple and draws the bold strands on top as SVG.
// Progressive: without WebGL 2 a still frame is shown, without JS the <noscript> frame is.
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
    svg.remove();
  }

  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!gl) { fallback(); document.documentElement.classList.add("fg-enter-go"); return; }

  // ---------- shader ----------
  const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS = `#version 300 es
precision highp float;
uniform sampler2D tA, tB, tPhase;      // density layers; each grain cell's own clock offset
uniform highp sampler2DArray tNoise;   // four random noise images, one value per CSS pixel
uniform float uTime, uCell;
uniform vec2 uNoiseSize;
uniform vec2 uRes, uOrigin, uFade;
uniform vec4 uExtent, uBox0, uBox1;
uniform vec3 uLight, uGround, uInk;
uniform float uPxmm, uTexPxmm, uFeather, uGain, uLod[5], uW[5];
out vec4 colour;

// low (not zero) inside a box where text sits, rising softly to 1 well outside it
float clearOf(vec4 b, vec2 p) {
  vec2 d = max(b.xy - p, p - b.zw);
  float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);   // rounded corners, no straight cut
  return mix(0.04, 1.0, smoothstep(-0.3 * uFeather, uFeather, dist));
}

void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 mm = vec2(uOrigin.x + fc.x / uPxmm, uOrigin.y - fc.y / uPxmm);            // (y, z) in mm
  vec2 uv = vec2((mm.x - uExtent.x) / (uExtent.y - uExtent.x), (uExtent.w - mm.y) / (uExtent.w - uExtent.z));
  float edge = min(min(mm.x - uExtent.x, uExtent.y - mm.x), min(mm.y - uExtent.z, uExtent.w - mm.y));
  float inside = smoothstep(0.0, 4.0, edge);                                      // fade over 4 mm at the data's edge
  float lod0 = max(0.0, log2(uTexPxmm / uPxmm));                                  // texels per device pixel

  // layers away from the plane of focus are blurred (coarser mip) and dimmed
  float t0 = textureLod(tA, uv, lod0 + uLod[0]).r;
  float t1 = textureLod(tA, uv, lod0 + uLod[1]).g;
  float t2 = textureLod(tA, uv, lod0 + uLod[2]).b;
  float t3 = textureLod(tB, uv, lod0 + uLod[3]).r;
  float t4 = textureLod(tB, uv, lod0 + uLod[4]).g;
  float keep = (1.0 - uW[0] * t0) * (1.0 - uW[1] * t1) * (1.0 - uW[2] * t2) * (1.0 - uW[3] * t3) * (1.0 - uW[4] * t4);
  float mass = 1.0 - keep;
  vec3 ga = textureLod(tA, uv, 4.46).rgb;
  vec2 gb = textureLod(tB, uv, 4.46).rg;
  float glow = 1.0 - exp(-(ga.r + ga.g + ga.b + gb.r + gb.g) * 2.2);

  float d = length(mm - uLight.xy) / uLight.z;
  float lf = exp(-d * d);
  float lit = 0.22 + 0.78 * lf;
  float T = (0.08 * lf + mass * lit + 0.25 * glow * lf) * inside * uGain;   // uGain: the stipple develops on load
  if (uFade.y > uFade.x) T *= smoothstep(uFade.x, uFade.y, fc.x);
  T *= clearOf(uBox0, fc) * clearOf(uBox1, fc);
  T = clamp(T, 0.0, 1.0);

  // tone made of grain: a random noise image the size of the canvas, one value per CSS pixel. Each cell
  // fades to the next random image at its own moment (blue channel), so the grain changes softly, never all at once.
  float tt = pow(T, 1.15);
  vec2 nuv = (floor(fc / uCell) + 0.5) / uNoiseSize;
  // every cell runs its own 1.6 s clock, offset at random, and fades to its next random value over the
  // last 30 % of each period. The offsets are uniform, so the grain changes at the same rate at every
  // moment: no cycle, no surge, no pause.
  float u = uTime / 1.6 + texture(tPhase, nuv).r;
  float e = floor(u);
  vec4 na = texture(tNoise, vec3(nuv, mod(e, 4.0))), nb = texture(tNoise, vec3(nuv, mod(e + 1.0, 4.0)));
  float sw = smoothstep(0.7, 1.0, u - e);
  float n = mix(na.r, nb.r, sw);
  float strength = 0.45 + 0.55 * mix(na.g, nb.g, sw);                            // each dot its own grey
  // soft threshold, so cells near it print grey. The band narrows towards tone 0 and 1, which keeps the
  // average equal to the tone: faint areas stay faint and every fade stays a fade.
  float w = max(1e-4, min(0.4, 2.0 * min(tt, 1.0 - tt)));
  float B = clamp((tt - n) / w + 0.5, 0.0, 1.0);
  float ink = clamp(0.64 * B * strength + 0.36 * T, 0.0, 1.0);
  colour = vec4(mix(uGround, uInk, ink), 1.0);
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
  } catch (e) { console.warn("FibreGraph hero:", e); fallback(); document.documentElement.classList.add("fg-enter-go"); return; }
  gl.useProgram(prog);
  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const n of ["tA", "tB", "tPhase", "tNoise", "uTime", "uNoiseSize", "uCell", "uRes", "uOrigin", "uFade", "uExtent", "uBox0", "uBox1",
    "uLight", "uGround", "uInk", "uPxmm", "uTexPxmm", "uFeather", "uGain", "uLod", "uW"]) U[n] = gl.getUniformLocation(prog, n);

  async function decoded(url) {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  }
  async function texture(unit, src, mip) {
    const img = typeof src === "string" ? await decoded(src) : src;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
    const wrap = mip ? gl.CLAMP_TO_EDGE : gl.REPEAT;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    if (mip) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    }
  }

  // ---------- state ----------
  let meta, art;
  let focus = Number(field.dataset.focus) || -35;
  let dir = 1;
  let paused = reduce.matches;
  let visible = true;
  let pointer = null;                      // (y, z) mm while a mouse is over the stage
  let light = null, home = null;
  let view = { cw: 1, ch: 1, dpr: 1, pxmm: 1, y0: 0, z1: 0 };   // device px; mm at the top-left corner
  let fade = [0, 0];
  let boxes = [[-9, -9, -9, -9], [-9, -9, -9, -9]];
  // grain: four random noise images (a texture array) and a static random clock offset per cell, all one
  // value per CSS pixel. In 1.6 s period E the cells use images E, E+1 and E+2 (mod 4), so image E+3 is
  // free: it is refilled with new random values a few rows a frame, never all at once.
  const PERIOD = 1.6, WRAP = 640;   // seconds; WRAP is a whole number of 4-period rounds
  const noise = { arr: gl.createTexture(), phase: gl.createTexture(), w: 0, h: 0, period: -1, layer: 0, row: 0 };
  const randomBytes = (n) => { const d = new Uint8Array(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(d.subarray(o, o + 65536)); return d; };
  const nearest = (target) => { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(target, k, v); };
  function makeNoise(w, h) {
    noise.w = w; noise.h = h; noise.period = -1; noise.row = h;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, noise.arr);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, w, h, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, randomBytes(w * h * 16));
    nearest(gl.TEXTURE_2D_ARRAY);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, noise.phase);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, randomBytes(w * h));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    nearest(gl.TEXTURE_2D);
  }
  function refreshNoise(sec) {
    const E = Math.floor(sec / PERIOD);
    if (E !== noise.period) { noise.period = E; noise.layer = (E + 3) % 4; noise.row = 0; }
    if (noise.row >= noise.h) return;
    const rows = Math.min(Math.ceil(noise.h / 8), noise.h - noise.row);   // the free image, in 8 bands
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, noise.arr);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, noise.row, noise.layer, noise.w, rows, 1, gl.RGBA, gl.UNSIGNED_BYTE, randomBytes(noise.w * rows * 4));
    noise.row += rows;
  }
  let clock = 0;
  let ground = [0.9, 0.9, 0.9], ink = [0.07, 0.07, 0.07];
  let dirty = true, last = 0, ready = false;
  // load order: the bold strands trace first, then the text and the stipple come in
  let enterAt = 0, texAt = 0, gain = reduce.matches ? 1 : 0;
  const START = 600, DEVELOP = 2000;   // text and stipple start fading in 0.6 s into the trace (which ends at about 1.4 s)
  const go = () => document.documentElement.classList.add("fg-enter-go");
  const FMIN = -60, FMAX = 60;

  const mm = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);

  function readColours() {
    const cs = getComputedStyle(document.documentElement);
    const ctx = document.createElement("canvas").getContext("2d");
    const rgb = (v) => { ctx.fillStyle = "#000"; ctx.fillStyle = v.trim(); const h = ctx.fillStyle; return [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255); };
    ground = rgb(cs.getPropertyValue("--ground"));
    ink = rgb(cs.getPropertyValue("--ink"));
    dirty = true;
  }

  // ---------- layout: frame the view, then place everything that sits on it ----------
  function layout() {
    const r = stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round(r.width * dpr)), ch = Math.max(1, Math.round(r.height * dpr));
    canvas.width = cw; canvas.height = ch;
    gl.viewport(0, 0, cw, ch);
    const [vz0, vz1] = meta.view.z;
    const pxmm = ch / (vz1 - vz0);                          // the height shows z; the right edge sits at y = view.right
    view = { cw, ch, dpr, pxmm, y0: meta.view.right - cw / pxmm, z1: vz1 };
    const nw = Math.ceil(r.width), nh = Math.ceil(r.height);
    if (nw !== noise.w || nh !== noise.h) {
      makeNoise(nw, nh);
    }

    const over = getComputedStyle(field).position === "absolute";
    if (over && heroText) {
      const tr = heroText.getBoundingClientRect().right - r.left;
      fade = [(tr - r.width * 0.05) * dpr, (tr + r.width * 0.09) * dpr];
    } else fade = [0, 0];
    const pad = 14;
    const rect = (els) => {
      const rs = els.map((e) => e.getBoundingClientRect()).filter((q) => q.width && q.bottom > r.top && q.top < r.bottom);
      if (!rs.length) return [-9, -9, -9, -9];
      return [Math.min(...rs.map((q) => q.left)) - r.left - pad, Math.min(...rs.map((q) => q.top)) - r.top - pad,
              Math.max(...rs.map((q) => q.right)) - r.left + pad, Math.max(...rs.map((q) => q.bottom)) - r.top + pad].map((v) => v * dpr);
    };
    boxes = [rect([...field.querySelectorAll(".readout > *")]), rect([...stage.querySelectorAll(".fg-hud")])];

    bar.querySelector("i").style.width = (20 * pxmm / dpr).toFixed(1) + "px";
    drawStrands(r.width, r.height);
    dirty = true;
    if (ready) render();   // a resized canvas is blank until drawn: draw now, not next frame
    else { gl.clearColor(ground[0], ground[1], ground[2], 1); gl.clear(gl.COLOR_BUFFER_BIT); }   // bare ground while the strands trace
  }

  // bold strands and nodes, in CSS pixels, masked like the stipple. Built once; a resize or a late
  // font or texture only moves them, so the trace on load is never restarted or cut short.
  const NS = "http://www.w3.org/2000/svg";
  let lines = null, paths = [], dots = [];
  const node = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    parent.append(e);
    return e;
  };
  function buildStrands() {
    svg.innerHTML = `<defs>
      <linearGradient id="fg-fade" gradientUnits="userSpaceOnUse" x1="-2" x2="-1" y1="0" y2="0"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>
      <filter id="fg-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="28"/></filter>
      <mask id="fg-mask" maskUnits="userSpaceOnUse"><rect class="fg-mask-all" fill="url(#fg-fade)"/>
        <g filter="url(#fg-blur)"><rect class="fg-box" fill="#000"/><rect class="fg-box" fill="#000"/></g></mask>
    </defs>`;
    lines = node("g", { mask: "url(#fg-mask)", class: "fg-lines" }, svg);
    paths = art.strands.map((st, i) => node("path", { pathLength: 1, style: `--i:${i}` }, lines));
    art.nodes.forEach((n, i) => {
      const at = (cls) => ({ class: cls, style: `--i:${i}` });
      const parts = n.kind === "dot" ? [["dot", 1]] : n.kind === "ring" ? [["ring", 1]] : [["dot", 0.32], ["ring", 1], ["halo", 1.7]];
      for (const [cls, k] of parts) dots.push({ n, k, el: node("circle", at(cls), lines) });
    });
  }
  function drawStrands(w, h) {
    if (!lines) buildStrands();
    const s = view.pxmm / view.dpr;
    const X = (y) => ((y - view.y0) * s).toFixed(1), Y = (z) => ((view.z1 - z) * s).toFixed(1);
    svg.setAttribute("viewBox", `0 0 ${w.toFixed(1)} ${h.toFixed(1)}`);
    const f0 = fade[0] / view.dpr, f1 = fade[1] / view.dpr, g = svg.querySelector("#fg-fade");
    g.setAttribute("x1", f1 > f0 ? f0 : -2); g.setAttribute("x2", f1 > f0 ? f1 : -1);
    const all = { x: -50, y: -50, width: w + 100, height: h + 100 };
    for (const el of [svg.querySelector("#fg-mask"), svg.querySelector(".fg-mask-all")]) for (const k in all) el.setAttribute(k, all[k]);
    svg.querySelectorAll(".fg-box").forEach((el, i) => {
      const b = boxes[i], none = b[2] < 0;
      el.setAttribute("x", none ? 0 : b[0] / view.dpr); el.setAttribute("y", none ? 0 : b[1] / view.dpr);
      el.setAttribute("width", none ? 0 : (b[2] - b[0]) / view.dpr); el.setAttribute("height", none ? 0 : (b[3] - b[1]) / view.dpr);
    });
    art.strands.forEach((st, i) => {
      paths[i].setAttribute("d", "M" + st.p.map(([y, z]) => `${X(y)} ${Y(z)}`).join(" L"));
      paths[i].setAttribute("stroke-width", Math.max(0.7, st.w * s).toFixed(2));
    });
    for (const { n, k, el } of dots) {
      el.setAttribute("cx", X(n.y)); el.setAttribute("cy", Y(n.z)); el.setAttribute("r", (n.r * s * k).toFixed(2));
    }
  }

  function render() {
    const c = meta.centres_mm;
    const e = meta.extent_mm;
    gl.uniform2f(U.uRes, view.cw, view.ch);
    gl.uniform2f(U.uOrigin, view.y0, view.z1);
    gl.uniform1f(U.uPxmm, view.pxmm);
    gl.uniform1f(U.uTexPxmm, meta.px_per_mm);
    gl.uniform4f(U.uExtent, e.y[0], e.y[1], e.z[0], e.z[1]);
    gl.uniform1fv(U.uLod, c.map((x) => Math.min(Math.abs(x - focus) / 24 * 1.6, 3)));
    gl.uniform1fv(U.uW, c.map((x) => 0.12 + 0.88 * Math.exp(-(((x - focus) / 22) ** 2))));   // as in tools/fibregraph_hero.py
    gl.uniform3f(U.uLight, light[0], light[1], meta.light.r);
    gl.uniform1f(U.uTime, clock);
    gl.uniform2f(U.uNoiseSize, noise.w, noise.h);
    gl.uniform1f(U.uCell, view.dpr);
    gl.uniform2f(U.uFade, fade[0], fade[1]);
    gl.uniform4fv(U.uBox0, boxes[0]);
    gl.uniform4fv(U.uBox1, boxes[1]);
    gl.uniform1f(U.uFeather, 96 * view.dpr);
    gl.uniform1f(U.uGain, gain);
    gl.uniform3fv(U.uGround, ground);
    gl.uniform3fv(U.uInk, ink);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function updateReadout() {
    out.value = mm(focus);
    slider.value = String(Math.round(focus));
    coord.textContent = pointer ? `y ${mm(pointer[0])}  z ${mm(pointer[1])} mm` : "";
  }

  function tick(t) {
    requestAnimationFrame(tick);
    if (!visible || document.hidden) { last = t; return; }
    const dt = Math.min(0.1, (t - (last || t)) / 1000);
    last = t;
    if (!ready) return;
    if (gain < 1) {
      const k = Math.min(1, Math.max(0, (t - Math.max(enterAt + START, texAt)) / DEVELOP));
      gain = reduce.matches ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * k);   // a slow, even fade
      dirty = true;
    }
    if (!paused && gain >= 1) {
      focus += dir * dt * 10;                      // the plane of focus moves 10 mm a second
      if (focus >= FMAX) { focus = FMAX; dir = -1; }
      if (focus <= FMIN) { focus = FMIN; dir = 1; }
      dirty = true;
    }
    // the light leans a fifth of the way towards the mouse, slowly; otherwise it drifts a little near home
    let target = pointer ? [home[0] + 0.2 * (pointer[0] - home[0]), home[1] + 0.2 * (pointer[1] - home[1])] : null;
    if (!target) target = reduce.matches ? home : [home[0] + 5 * Math.sin(t / 7600), home[1] + 2.5 * Math.sin(t / 5900)];
    const k = reduce.matches ? 1 : Math.min(1, dt * 1.5);
    const ny = light[0] + (target[0] - light[0]) * k, nz = light[1] + (target[1] - light[1]) * k;
    if (Math.abs(ny - light[0]) + Math.abs(nz - light[1]) > 0.01) { light = [ny, nz]; dirty = true; }
    // the grain: every cell on its own clock (see the shader); the free noise image refills a band a frame
    if (!reduce.matches) {
      clock = (t / 1000) % WRAP;
      refreshNoise(clock);
      dirty = true;
    }
    if (dirty) { dirty = false; render(); updateReadout(); }
  }

  function setPaused(p) {
    paused = p;
    pauseBtn.setAttribute("aria-pressed", String(p));
    pauseBtn.textContent = p ? "play" : "pause";
  }

  async function init() {
    try {
      [meta, art] = await Promise.all([
        fetch(base + "meta.json").then((r) => r.json()),
        fetch(base + "strands.json").then((r) => r.json()),
      ]);
    } catch (e) { console.warn("FibreGraph hero:", e); fallback(); go(); return; }

    home = [meta.light.y, meta.light.z];
    light = home.slice();
    slider.min = String(FMIN); slider.max = String(FMAX);
    focus = Math.max(FMIN, Math.min(FMAX, focus));
    readColours();
    layout();
    setPaused(paused);
    stage.classList.add("live");
    // 1. the strands trace on the bare ground
    enterAt = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      lines?.classList.add("on");
    }));
    // 2. the text starts to fade in while they are still tracing
    setTimeout(go, reduce.matches ? 0 : START);

    new ResizeObserver(layout).observe(stage);
    document.fonts?.ready.then(layout);
    darkQ.addEventListener?.("change", readColours);
    new MutationObserver(readColours).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    reduce.addEventListener?.("change", () => { setPaused(reduce.matches || paused); dirty = true; });
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold: 0 }).observe(stage);

    stage.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const r = stage.getBoundingClientRect();
      const s = view.pxmm / view.dpr;
      pointer = [view.y0 + (e.clientX - r.left) / s, view.z1 - (e.clientY - r.top) / s];
      dirty = true;
    });
    stage.addEventListener("pointerleave", () => { pointer = null; dirty = true; });
    slider.addEventListener("input", () => { focus = Number(slider.value); setPaused(true); dirty = true; });
    pauseBtn.addEventListener("click", () => setPaused(!paused));
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); fallback(); go(); });
    requestAnimationFrame(tick);

    // 3. the stipple develops alongside the text. The images decode off the main thread and go to the
    //    GPU at the start of the fade, not at the very start of the trace.
    try {
      const [ia, ib] = await Promise.all([decoded(base + "layers-a.webp"), decoded(base + "layers-b.webp")]);
      const wait = enterAt + START - performance.now();
      if (wait > 0 && !reduce.matches) await new Promise((r) => setTimeout(r, wait));
      await texture(0, ia, true);
      await texture(1, ib, true);
    } catch (e) { console.warn("FibreGraph hero:", e); fallback(); go(); return; }
    gl.uniform1i(U.tA, 0); gl.uniform1i(U.tB, 1); gl.uniform1i(U.tNoise, 2); gl.uniform1i(U.tPhase, 3);
    texAt = performance.now();
    ready = true;
    layout();
  }

  init();
})();
