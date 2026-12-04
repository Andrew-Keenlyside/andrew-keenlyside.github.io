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
  if (!gl) { fallback(); return; }

  // ---------- shader ----------
  const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS = `#version 300 es
precision highp float;
uniform sampler2D tA, tB, tN0, tN1;   // density layers; current and next random noise images
uniform float uMixT, uCell;
uniform vec2 uNoiseSize;
uniform vec2 uRes, uOrigin, uFade;
uniform vec4 uExtent, uBox0, uBox1;
uniform vec3 uLight, uGround, uInk;
uniform float uPxmm, uTexPxmm, uFeather, uLod[5], uW[5];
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
  float T = (0.08 * lf + mass * lit + 0.25 * glow * lf) * inside;
  if (uFade.y > uFade.x) T *= smoothstep(uFade.x, uFade.y, fc.x);
  T *= clearOf(uBox0, fc) * clearOf(uBox1, fc);
  // fade out towards the hero's top and bottom edges, so the grain never stops on a straight line
  T *= smoothstep(0.0, 0.07 * uRes.y, fc.y) * smoothstep(0.0, 0.16 * uRes.y, uRes.y - fc.y);
  T = clamp(T, 0.0, 1.0);

  // tone made of grain: a random noise image the size of the canvas, one value per CSS pixel. Each cell
  // fades to the next random image at its own moment (blue channel), so the grain changes softly, never all at once.
  float tt = pow(T, 1.15);
  vec2 nuv = (floor(fc / uCell) + 0.5) / uNoiseSize;
  vec4 na = texture(tN0, nuv), nb = texture(tN1, nuv);
  float sw = smoothstep(nb.b - 0.12, nb.b + 0.12, uMixT * 1.24 - 0.12);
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
  } catch (e) { console.warn("FibreGraph hero:", e); fallback(); return; }
  gl.useProgram(prog);
  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const n of ["tA", "tB", "tN0", "tN1", "uMixT", "uNoiseSize", "uCell", "uRes", "uOrigin", "uFade", "uExtent", "uBox0", "uBox1",
    "uLight", "uGround", "uInk", "uPxmm", "uTexPxmm", "uFeather", "uLod", "uW"]) U[n] = gl.getUniformLocation(prog, n);

  async function texture(unit, url, mip) {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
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
  // random noise images, one value per CSS pixel of the canvas: R threshold, G strength, B switch moment
  const noise = { tex: [gl.createTexture(), gl.createTexture()], cur: 0, w: 0, h: 0, start: 0, mix: 0 };
  function randomImage(tex, w, h) {
    const data = new Uint8Array(w * h * 4);
    for (let o = 0; o < data.length; o += 65536) crypto.getRandomValues(data.subarray(o, o + 65536));   // 64 KB per call
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
  }
  function bindNoise() {
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, noise.tex[noise.cur]);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, noise.tex[1 - noise.cur]);
  }
  let ground = [0.9, 0.9, 0.9], ink = [0.07, 0.07, 0.07];
  let dirty = true, last = 0, ready = false, drawn = false;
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
      noise.w = nw; noise.h = nh;
      randomImage(noise.tex[0], nw, nh); randomImage(noise.tex[1], nw, nh);
      bindNoise();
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
  }

  // bold strands and nodes, in CSS pixels, masked like the stipple
  function drawStrands(w, h) {
    const s = view.pxmm / view.dpr;
    const X = (y) => ((y - view.y0) * s).toFixed(1), Y = (z) => ((view.z1 - z) * s).toFixed(1);
    svg.setAttribute("viewBox", `0 0 ${w.toFixed(1)} ${h.toFixed(1)}`);
    const f0 = fade[0] / view.dpr, f1 = fade[1] / view.dpr;
    const box = (b) => b[2] < 0 ? "" : `<rect x="${b[0] / view.dpr}" y="${b[1] / view.dpr}" width="${(b[2] - b[0]) / view.dpr}" height="${(b[3] - b[1]) / view.dpr}" fill="#000"/>`;
    let html = `<defs>
      <linearGradient id="fg-fade" gradientUnits="userSpaceOnUse" x1="${f1 > f0 ? f0 : -2}" x2="${f1 > f0 ? f1 : -1}" y1="0" y2="0"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>
      <linearGradient id="fg-vfade" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="${h}">
        <stop offset="0" stop-color="#000"/><stop offset="0.07" stop-color="#000" stop-opacity="0"/>
        <stop offset="0.84" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000"/></linearGradient>
      <filter id="fg-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="28"/></filter>
      <mask id="fg-mask" maskUnits="userSpaceOnUse" x="-50" y="-50" width="${w + 100}" height="${h + 100}">
        <rect x="-50" y="-50" width="${w + 100}" height="${h + 100}" fill="url(#fg-fade)"/>
        <rect x="-50" y="-50" width="${w + 100}" height="${h + 100}" fill="url(#fg-vfade)"/>
        <g filter="url(#fg-blur)">${box(boxes[0])}${box(boxes[1])}</g>
      </mask></defs><g mask="url(#fg-mask)" class="fg-lines${drawn ? " on" : ""}">`;
    art.strands.forEach((st, i) => {
      const d = "M" + st.p.map(([y, z]) => `${X(y)} ${Y(z)}`).join(" L");
      html += `<path d="${d}" pathLength="1" stroke-width="${Math.max(0.7, st.w * s).toFixed(2)}" style="--i:${i}"/>`;
    });
    art.nodes.forEach((n, i) => {
      const cx = X(n.y), cy = Y(n.z), r = n.r * s, at = `style="--i:${i}"`;
      if (n.kind === "dot") html += `<circle class="dot" cx="${cx}" cy="${cy}" r="${r.toFixed(2)}" ${at}/>`;
      if (n.kind === "ring") html += `<circle class="ring" cx="${cx}" cy="${cy}" r="${r.toFixed(2)}" ${at}/>`;
      if (n.kind === "target") html += `<circle class="dot" cx="${cx}" cy="${cy}" r="${(r * 0.32).toFixed(2)}" ${at}/><circle class="ring" cx="${cx}" cy="${cy}" r="${r.toFixed(2)}" ${at}/><circle class="halo" cx="${cx}" cy="${cy}" r="${(r * 1.7).toFixed(2)}" ${at}/>`;
    });
    svg.innerHTML = html + "</g>";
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
    gl.uniform1f(U.uMixT, noise.mix);
    gl.uniform2f(U.uNoiseSize, noise.w, noise.h);
    gl.uniform1f(U.uCell, view.dpr);
    gl.uniform2f(U.uFade, fade[0], fade[1]);
    gl.uniform4fv(U.uBox0, boxes[0]);
    gl.uniform4fv(U.uBox1, boxes[1]);
    gl.uniform1f(U.uFeather, 96 * view.dpr);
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
    if (!paused) {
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
    // the grain fades cell by cell towards the next random image over 2 s, then a new one is made
    if (!reduce.matches) {
      if (!noise.start) noise.start = t;
      noise.mix = (t - noise.start) / 2000;
      if (noise.mix >= 1) {
        noise.cur = 1 - noise.cur;                        // the faded-in image becomes the current one
        randomImage(noise.tex[1 - noise.cur], noise.w, noise.h);
        bindNoise();
        noise.start = t; noise.mix = 0;
      }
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
      await Promise.all([
        texture(0, base + "layers-a.webp", true),
        texture(1, base + "layers-b.webp", true),
      ]);
    } catch (e) { console.warn("FibreGraph hero:", e); fallback(); return; }
    gl.uniform1i(U.tA, 0); gl.uniform1i(U.tB, 1); gl.uniform1i(U.tN0, 2); gl.uniform1i(U.tN1, 3);

    home = [meta.light.y, meta.light.z];
    light = home.slice();
    slider.min = String(FMIN); slider.max = String(FMAX);
    focus = Math.max(FMIN, Math.min(FMAX, focus));
    readColours();
    ready = true;
    layout();
    setPaused(paused);
    stage.classList.add("live");
    requestAnimationFrame(() => requestAnimationFrame(() => {   // strands draw themselves in once
      drawn = true;
      svg.querySelector(".fg-lines")?.classList.add("on");
    }));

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
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); fallback(); });

    requestAnimationFrame(tick);
  }

  init();
})();

// Still plates: a faint grain that slowly crossfades between independent random tiles (never slides).
(() => {
  "use strict";
  const plates = [...document.querySelectorAll(".fg-img")];
  if (!plates.length) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const S = 384, N = 6, tiles = [];
  for (let i = 0; i < N; i++) {
    const c = document.createElement("canvas");
    c.width = c.height = S;
    const ctx = c.getContext("2d"), img = ctx.createImageData(S, S), d = img.data;
    const rnd = new Uint8Array(S * S);
    for (let o = 0; o < rnd.length; o += 65536) crypto.getRandomValues(rnd.subarray(o, o + 65536));   // the API gives 64 KB per call
    for (let p = 0; p < S * S; p++) { const v = rnd[p]; d[4 * p] = d[4 * p + 1] = d[4 * p + 2] = v; d[4 * p + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    tiles.push(`url(${c.toDataURL("image/png")})`);
  }
  const rnd = (n) => Math.floor(Math.random() * n);
  const set = (el, layer) => {
    el.style.setProperty(`--fg-noise-${layer}`, tiles[rnd(N)]);
    el.style.setProperty(`--fg-noise-${layer}-pos`, `${rnd(S)}px ${rnd(S)}px`);
  };
  plates.forEach((el) => { set(el, "a"); set(el, "b"); });
  const visible = new Set();
  const io = new IntersectionObserver((es) => es.forEach((e) => (e.isIntersecting ? visible.add(e.target) : visible.delete(e.target))));
  plates.forEach((p) => io.observe(p));
  // every 1.4 s: refill the hidden layer with a new tile, then fade it in over the shown one
  setInterval(() => {
    if (reduce.matches || document.hidden) return;
    visible.forEach((el) => {
      const showingB = el.classList.contains("fg-b");
      set(el, showingB ? "a" : "b");
      el.classList.toggle("fg-b", !showingB);
    });
  }, 1400);
})();
