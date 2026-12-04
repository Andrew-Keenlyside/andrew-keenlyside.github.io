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
  // Two passes, so the GPU does the expensive part once per CSS pixel, not per device pixel:
  //  1. tone: density layers, focus blur, light, fades -> an R8 image the size of the canvas in CSS px,
  //     only when one of those changes;
  //  2. grain: per device pixel, one tone lookup plus the noise -> the screen.
  const FS_TONE = `#version 300 es
precision highp float;
uniform sampler2D tA, tB;
uniform vec2 uRes, uToneSize, uOrigin, uFade;
uniform vec4 uExtent, uBox0, uBox1;
uniform vec3 uLight;
uniform float uPxmm, uTexPxmm, uFeather, uGain, uLod[5], uW[5];
out vec4 colour;

// low (not zero) inside a box where text sits, rising softly to 1 well outside it
float clearOf(vec4 b, vec2 p) {
  vec2 d = max(b.xy - p, p - b.zw);
  float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);   // rounded corners, no straight cut
  return mix(0.04, 1.0, smoothstep(-0.3 * uFeather, uFeather, dist));
}

void main() {
  vec2 s = uRes / uToneSize;                                                      // device px per tone px
  vec2 fc = vec2(gl_FragCoord.x * s.x, uRes.y - gl_FragCoord.y * s.y);            // device px, top left
  vec2 mm = vec2(uOrigin.x + fc.x / uPxmm, uOrigin.y - fc.y / uPxmm);            // (y, z) in mm
  vec2 uv = vec2((mm.x - uExtent.x) / (uExtent.y - uExtent.x), (uExtent.w - mm.y) / (uExtent.w - uExtent.z));
  float edge = min(min(mm.x - uExtent.x, uExtent.y - mm.x), min(mm.y - uExtent.z, uExtent.w - mm.y));
  float inside = smoothstep(0.0, 4.0, edge);                                      // fade over 4 mm at the data's edge
  float lod0 = max(0.0, log2(uTexPxmm * s.x / uPxmm));                            // texels per tone pixel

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
  colour = vec4(clamp(T, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;
  const FS_GRAIN = `#version 300 es
precision highp float;
uniform sampler2D tTone, tPhase;                // the tone pass; each grain cell's own clock offset
uniform highp sampler2DArray tNoise;            // four random noise images, one value per CSS pixel
uniform vec2 uRes, uNoiseSize;
uniform float uTime, uCell;
uniform vec3 uGround, uInk;
out vec4 colour;
void main() {
  float T = texture(tTone, gl_FragCoord.xy / uRes).r;
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // tone made of grain: random noise images the size of the canvas, one value per CSS pixel. Every cell
  // runs its own 1.6 s clock, offset at random, and fades to its next random value over the last 30 %
  // of each period. The offsets are uniform, so the grain changes at the same rate at every moment.
  float tt = pow(T, 1.15);
  vec2 nuv = (floor(fc / uCell) + 0.5) / uNoiseSize;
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
  const link = (fs) => {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, "p");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  };
  let progTone, progGrain;
  try { progTone = link(FS_TONE); progGrain = link(FS_GRAIN); }
  catch (e) { console.warn("FibreGraph hero:", e); fallback(); document.documentElement.classList.add("fg-enter-go"); return; }
  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const uniforms = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
  const UT = uniforms(progTone, ["tA", "tB", "uRes", "uToneSize", "uOrigin", "uFade", "uExtent", "uBox0", "uBox1",
    "uLight", "uPxmm", "uTexPxmm", "uFeather", "uGain", "uLod", "uW"]);
  const UG = uniforms(progGrain, ["tTone", "tPhase", "tNoise", "uRes", "uNoiseSize", "uTime", "uCell", "uGround", "uInk"]);
  gl.useProgram(progTone); gl.uniform1i(UT.tA, 0); gl.uniform1i(UT.tB, 1);
  gl.useProgram(progGrain); gl.uniform1i(UG.tNoise, 2); gl.uniform1i(UG.tPhase, 3); gl.uniform1i(UG.tTone, 4);
  // the tone pass draws into this (unit 4), one texel per CSS pixel
  const tone = { tex: gl.createTexture(), fbo: gl.createFramebuffer(), w: 0, h: 0, key: "", at: 0 };
  function makeTone(w, h) {
    tone.w = w; tone.h = h; tone.key = "";
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, tone.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, tone.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tone.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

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
  let dirty = true, last = 0, ready = false, lastDraw = 0;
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
    // canvas pixels per CSS pixel. The grain is one value per CSS pixel, so on a whole-number pixel ratio
    // (2x, 3x) the canvas is drawn at CSS-pixel size and enlarged with crisp nearest-pixel scaling: the same
    // picture for a quarter of the work. In-between ratios (1.25, 1.5) keep device resolution.
    const ratio = window.devicePixelRatio || 1;
    const dpr = Number.isInteger(ratio) ? 1 : Math.min(ratio, 2);
    canvas.style.imageRendering = dpr === 1 && ratio > 1 ? "pixelated" : "";
    const cw = Math.max(1, Math.round(r.width * dpr)), ch = Math.max(1, Math.round(r.height * dpr));
    canvas.width = cw; canvas.height = ch;
    gl.viewport(0, 0, cw, ch);
    const [vz0, vz1] = meta.view.z;
    const pxmm = ch / (vz1 - vz0);                          // the height shows z; the right edge sits at y = view.right
    view = { cw, ch, dpr, pxmm, y0: meta.view.right - cw / pxmm, z1: vz1 };
    const nw = Math.ceil(r.width), nh = Math.ceil(r.height);
    if (nw !== noise.w || nh !== noise.h) {
      makeNoise(nw, nh);
      makeTone(nw, nh);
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

    drawStrands(r.width, r.height);
    dirty = true;
    if (ready) render();   // a resized canvas is blank until drawn: draw now, not next frame
    else { gl.clearColor(ground[0], ground[1], ground[2], 1); gl.clear(gl.COLOR_BUFFER_BIT); }   // bare ground while the strands trace
  }

  // bold strands and nodes, in CSS pixels, masked like the stipple. Built once; a resize or a late
  // font or texture only moves them, so the trace on load is never restarted or cut short.
  const NS = "http://www.w3.org/2000/svg";
  let lines = null, paths = [], dots = [], hits = [];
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
    // each node sits at the end of one strand: find which, so it stays with its strand when one is picked
    const near = (n) => {
      let best = -1, bd = 1;                         // within 1 mm of a strand's end
      art.strands.forEach((st, i) => { for (const [y, z] of [st.p[0], st.p[st.p.length - 1]]) { const d = Math.hypot(y - n.y, z - n.z); if (d < bd) { bd = d; best = i; } } });
      return best;
    };
    art.nodes.forEach((n, i) => {
      const at = (cls) => ({ class: cls, style: `--i:${i}` });
      const parts = n.kind === "dot" ? [["dot", 1]] : n.kind === "ring" ? [["ring", 1]] : [["dot", 0.32], ["ring", 1], ["halo", 1.7]];
      const strand = near(n);
      for (const [cls, k] of parts) dots.push({ n, k, strand, el: node("circle", at(cls), lines) });
    });
    // a wide invisible band along each strand to click or tap, reachable by keyboard too
    hits = art.strands.map((st, i) => node("path", { class: "fg-hit", "data-i": i, tabindex: 0, role: "button",
      "aria-pressed": "false", "aria-label": `Streamline ${i + 1} of ${art.strands.length}` }, svg));
  }
  // the strand nearest the pointer (the click bands of a bundle overlap, so the topmost band is not enough)
  function closestStrand(e) {
    const r = stage.getBoundingClientRect(), s = view.pxmm / view.dpr;
    const px = e.clientX - r.left, py = e.clientY - r.top;
    let best = 0, bd = Infinity;
    art.strands.forEach((st, i) => {
      for (let k = 1; k < st.p.length; k++) {
        const ax = (st.p[k - 1][0] - view.y0) * s, ay = (view.z1 - st.p[k - 1][1]) * s;
        const bx = (st.p[k][0] - view.y0) * s, by = (view.z1 - st.p[k][1]) * s;
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
        const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
        if (d < bd) { bd = d; best = i; }
      }
    });
    return best;
  }
  // a strand comes forward while the pointer is over it, and stays forward once clicked: it doubles in
  // weight, the other strands and their nodes fade back. Moving off shows the clicked one again, if any.
  let picked = -1, hovered = -1;
  function show() {
    const i = hovered >= 0 ? hovered : picked;
    lines.classList.toggle("has-pick", i >= 0);
    paths.forEach((p, k) => p.classList.toggle("pick", k === i));
    for (const d of dots) d.el.classList.toggle("pick", d.strand === i && i >= 0);
    hits.forEach((h, k) => h.setAttribute("aria-pressed", String(k === picked)));
  }
  function pick(i) { picked = i === picked ? -1 : i; show(); }
  function hover(i) { if (i !== hovered) { hovered = i; show(); } }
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
      const d = "M" + st.p.map(([y, z]) => `${X(y)} ${Y(z)}`).join(" L");
      paths[i].setAttribute("d", d);
      paths[i].style.setProperty("--w", Math.max(0.7, st.w * s).toFixed(2) + "px");
      hits[i].setAttribute("d", d);
    });
    for (const { n, k, el } of dots) {
      el.setAttribute("cx", X(n.y)); el.setAttribute("cy", Y(n.z)); el.setAttribute("r", (n.r * s * k).toFixed(2));
    }
  }

  function render() {
    const c = meta.centres_mm;
    const e = meta.extent_mm;
    // 1. tone, only when something it depends on has changed
    // focus and light move slowly, so the tone is redrawn only when one has moved enough to show, and at
    // most 15 times a second (the grain still changes at 30)
    const key = [(focus * 4).toFixed(0), (light[0] * 10).toFixed(0), (light[1] * 10).toFixed(0), gain.toFixed(3), view.cw, view.ch, fade[0], fade[1], boxes.join()].join("|");
    const now = performance.now();
    if (key !== tone.key && (now - tone.at > 64 || gain < 1 || tone.key === "")) {
      tone.at = now;
      tone.key = key;
      gl.useProgram(progTone);
      gl.bindFramebuffer(gl.FRAMEBUFFER, tone.fbo);
      gl.viewport(0, 0, tone.w, tone.h);
      gl.uniform2f(UT.uRes, view.cw, view.ch);
      gl.uniform2f(UT.uToneSize, tone.w, tone.h);
      gl.uniform2f(UT.uOrigin, view.y0, view.z1);
      gl.uniform1f(UT.uPxmm, view.pxmm);
      gl.uniform1f(UT.uTexPxmm, meta.px_per_mm);
      gl.uniform4f(UT.uExtent, e.y[0], e.y[1], e.z[0], e.z[1]);
      gl.uniform1fv(UT.uLod, c.map((x) => Math.min(Math.abs(x - focus) / 24 * 1.6, 3)));
      gl.uniform1fv(UT.uW, c.map((x) => 0.12 + 0.88 * Math.exp(-(((x - focus) / 22) ** 2))));   // as in tools/fibregraph_hero.py
      gl.uniform3f(UT.uLight, light[0], light[1], meta.light.r);
      gl.uniform2f(UT.uFade, fade[0], fade[1]);
      gl.uniform4fv(UT.uBox0, boxes[0]);
      gl.uniform4fv(UT.uBox1, boxes[1]);
      gl.uniform1f(UT.uFeather, 96 * view.dpr);
      gl.uniform1f(UT.uGain, gain);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    // 2. grain, per device pixel
    gl.useProgram(progGrain);
    gl.viewport(0, 0, view.cw, view.ch);
    gl.uniform2f(UG.uRes, view.cw, view.ch);
    gl.uniform2f(UG.uNoiseSize, noise.w, noise.h);
    gl.uniform1f(UG.uTime, clock);
    gl.uniform1f(UG.uCell, view.dpr);
    gl.uniform3fv(UG.uGround, ground);
    gl.uniform3fv(UG.uInk, ink);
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
    // at most 30 frames a second: the grain fades over half a second, so more frames add cost, not smoothness
    if (dirty && t - lastDraw >= 32) { dirty = false; lastDraw = t; render(); updateReadout(); }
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
      setTimeout(() => lines?.classList.add("drawn"), 2200);   // after the trace: picking responds at once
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
      if (lines) hover(e.target.closest?.(".fg-hit") ? closestStrand(e) : -1);
      const r = stage.getBoundingClientRect();
      const s = view.pxmm / view.dpr;
      pointer = [view.y0 + (e.clientX - r.left) / s, view.z1 - (e.clientY - r.top) / s];
      dirty = true;
    });
    stage.addEventListener("pointerleave", () => { pointer = null; dirty = true; if (lines) hover(-1); });
    stage.addEventListener("click", (e) => {
      const h = e.target.closest?.(".fg-hit");
      if (h) pick(closestStrand(e)); else if (picked >= 0) pick(picked);
    });
    svg.addEventListener("keydown", (e) => {
      const h = e.target.closest?.(".fg-hit");
      if (h && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pick(Number(h.dataset.i)); }
      if (e.key === "Escape" && picked >= 0) pick(picked);
    });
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
    texAt = performance.now();
    ready = true;
    layout();
  }

  init();
})();
