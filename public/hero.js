// public/hero.js — decorative WebGL band behind the hero: slow noise seen through a drifting lens.
// Raw WebGL, one triangle, one fragment shader. If anything fails, the CSS gradient stays.
const FRAME_MS = 32; // ~30 fps
const MAX_DPR = 1.5;

const VERT = "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }";
const FRAG = `
precision mediump float;
uniform vec2 size; uniform vec2 pointer; uniform float time; uniform float scroll;
const vec3 ACCENT = vec3(0.357, 0.616, 1.0);

float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float flow(vec2 p) {
  p += 0.6 * vec2(noise(p + time * 0.10), noise(p + 7.0 - time * 0.08));
  return 0.65 * noise(p * 1.3 + time * 0.05) + 0.35 * noise(p * 2.9 - time * 0.07);
}
void main() {
  vec2 uv = gl_FragCoord.xy / size.y;                       // y: 0..1, x: 0..aspect
  float aspect = size.x / size.y;
  vec2 lens = vec2(aspect * 0.74 + 0.14 * sin(time * 0.17), 0.60 + 0.07 * cos(time * 0.23)) + pointer * 0.06;
  vec2 d = uv - lens;
  float r = length(d) / 0.42;                               // 0 at the centre, 1 at the rim
  float inside = 1.0 - smoothstep(0.96, 1.0, r);
  vec2 bent = uv - d * inside * 0.55 * (1.0 - r * r);       // refraction: magnified towards the centre
  float n = flow(bent * 2.2 + pointer * 0.10);
  float glow = smoothstep(0.35, 0.85, n) * mix(0.42, 0.70, inside);
  glow += 0.35 * exp(-pow((r - 0.98) * 16.0, 2.0)) * (0.45 + 0.55 * n);    // rim light
  glow += 0.10 * exp(-r * 1.4);
  float a = clamp(glow, 0.0, 1.0) * (1.0 - scroll);
  gl_FragColor = vec4(ACCENT * a, a);                       // premultiplied alpha
}`;

export function startHero(band) {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  let canvas = null, gl = null, uniforms = null, raf = 0, last = 0, clock = 0, visible = true;

  function build() {
    canvas = document.createElement("canvas");
    // On software-only rendering this returns null, so slow machines keep the gradient.
    gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
    if (!gl) return;
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); stop(); band.classList.remove("live"); });
    canvas.addEventListener("webglcontextrestored", link);
    band.append(canvas);
    link();
  }

  function link() {
    uniforms = null;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    const parallel = gl.getExtension("KHR_parallel_shader_compile"); // lets us wait without blocking
    const ready = () => {
      if (gl.isContextLost()) return;
      if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) { setTimeout(ready, 30); return; }
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { canvas.remove(); return; }
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const p = gl.getAttribLocation(program, "p");
      gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
      uniforms = Object.fromEntries(["size", "pointer", "time", "scroll"].map((n) => [n, gl.getUniformLocation(program, n)]));
      resize(); update();
    };
    ready();
  }

  function resize() {
    if (!uniforms) return;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    canvas.width = Math.max(1, Math.round(band.clientWidth * dpr));
    canvas.height = Math.max(1, Math.round(band.clientHeight * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uniforms.size, canvas.width, canvas.height);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (now - last < FRAME_MS) return;
    clock += Math.min(now - last, 100) / 1000; // no jump after a pause
    last = now;
    pointer.x += (pointer.tx - pointer.x) * 0.06;
    pointer.y += (pointer.ty - pointer.y) * 0.06;
    gl.uniform2f(uniforms.pointer, pointer.x, pointer.y);
    gl.uniform1f(uniforms.time, clock);
    gl.uniform1f(uniforms.scroll, Math.min(1, Math.max(0, window.scrollY / band.clientHeight)));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    band.classList.add("live");
  }
  function stop() { cancelAnimationFrame(raf); raf = 0; }
  function update() { // run only while someone can see it
    const run = uniforms && visible && !document.hidden && !calm.matches && !gl.isContextLost();
    if (!run) { stop(); if (calm.matches) band.classList.remove("live"); } else if (!raf) raf = requestAnimationFrame(frame);
  }

  calm.addEventListener("change", () => { if (!gl && !calm.matches) build(); else update(); });
  if (!calm.matches) build();
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); }).observe(band);
  document.addEventListener("visibilitychange", update);
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("pointermove", (e) => {
    pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.ty = 1 - (e.clientY / window.innerHeight) * 2;
  }, { passive: true });
}
