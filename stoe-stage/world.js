// STOE · scene worlds. Each scene builds its own landscape at a scale far beyond the stage, so the band's
// instrument stands inside a place — and every part of that place is driven by the same music:
//   银白 Silver  — a cosmic equaliser: three halo rings (16 spectrum bands, mirrored) and an endless light grid
//                  below, through which each drum hit runs as a ring
//   水墨 Ink     — a shan-shui landscape: ink mountains along the route, drifting mist, a vermilion sun
//   琉璃 Glass   — a field of glass crystals that glitter band by band, under shafts of light
//   琼楼 Jade    — white-jade towers on a sea of cloud under the moon, and sky lanterns released by the music
//   夜潮 Tide    — an open ocean to the horizon whose swell follows the bass, under a large moon
import * as THREE from 'three';
import { bandVoices, drumEnv } from './band.js';
import { beatPos } from './audio.js';

// what the GPU can filter: smooth (linear) sampling of 32-bit float textures is an extension that iPhones and many
// phones lack, and there such a texture reads as empty. Height fields fall back to half floats, which every WebGL2
// device filters. (The stage fills this in once it has a renderer.)
export const GPUCAPS = { floatLinear: true };
function heightTex(hd, nx, nz) {
  let t; if (GPUCAPS.floatLinear) t = new THREE.DataTexture(hd, nx, nz, THREE.RedFormat, THREE.FloatType);
  else { const h = new Uint16Array(hd.length); for (let i = 0; i < hd.length; i++) h[i] = THREE.DataUtils.toHalfFloat(hd[i]); t = new THREE.DataTexture(h, nx, nz, THREE.RedFormat, THREE.HalfFloatType); }
  t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}

const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
const vnoise = (x, y) => { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1); return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy; };
const fbm = (x, y) => { let s = 0, a = 0.5; for (let i = 0; i < 5; i++) { s += a * vnoise(x, y); x *= 2.03; y *= 2.03; a *= 0.5; } return s; };
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const NOISE = /* glsl */`
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }`;
const WORLD_VERT = /* glsl */`varying vec3 vW; varying vec2 vUv; void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

// spectrum, loudness and the last drum hit at time t
function features(stage, t) {
  const A = stage.A, F = A.nFrames, f = Math.max(0, Math.min(F - 1, Math.round(t * A.fps))), s = new Float32Array(16);
  if (A.spec16) for (let b = 0; b < 16; b++) s[b] = A.spec16[f * 16 + b];
  const L = stage.ringList || []; let lo = 0, hi = L.length; while (lo < hi) { const m = (lo + hi) >> 1; if (L[m].t <= t) lo = m + 1; else hi = m; }
  const hit = L[lo - 1] || { t: -99, a: 0 };
  return { spec: s, low: A.low[f], high: A.high[f], loud: A.loud[f], sus: A.sustain ? A.sustain[f] : 0, hitT: hit.t, hitA: Math.min(1, hit.a / 0.3) };
}
// the song's moment (its biggest drop) seen from time t: seconds since it (negative before it), or null if it has none.
// Each world stages one spectacle on it, a pure function of this age, so a seek, a pause or an export frame by frame
// all show the same picture at the same instant
function momentAge(stage, t) { const M = stage.moment; return M ? t - M.t : null; }
const ss01 = (e0, e1, x) => { x = e1 === undefined ? e0 : (x - e0) / (e1 - e0); x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };   // ss01(x) on [0, 1], or ss01(e0, e1, x) like smoothstep
// keep scenery off the route: the path curves, so a thing set beside one moment can sit on the path at another.
// Horizontal distance to the whole route (sampled every 0.4 s) must exceed r (its own size plus room for the camera).
function clearOfPath(stage, p, r) {
  const F = stage.path.frames; for (let i = 0; i < F.length; i += 10) { const q = F[i].p, dx = q.x - p.x, dz = q.z - p.z; if (dx * dx + dz * dz < r * r) return false; }
  return true;
}
const ss = (e0, e1, x) => { const k = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return k * k * (3 - 2 * k); };
// scenery rises out of the ground (or the mist) as the stage approaches it, and stays once passed
const riseAt = (tObj, t, from, to) => (tObj <= t ? 1 : ss(from, to, tObj - t));
// the moment of the route closest (horizontally) to a point
function nearestTime(stage, p) {
  const F = stage.path.frames; let best = 0, bd = 1e18;
  for (let i = 0; i < F.length; i += 5) { const q = F[i].p, d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2; if (d < bd) { bd = d; best = i; } }
  return best * (stage.pathDt || 0.04);
}
function pathFloor(stage) { let y = 1e9; for (const fr of stage.path.frames) y = Math.min(y, fr.p.y); return y; }

// ---------------------------------------------------------------------------------------------- planar reflection
// A polished floor (or the sea) mirrors the scene: each frame the scene is drawn once more from the camera mirrored
// in the plane y = this.y (with an oblique near plane on the mirror, so nothing below it leaks in), at half
// resolution in linear HDR. The floor's own shader samples it through the projective matrix uRefMat, blurs it by
// its roughness and weighs it by Fresnel — reflections of the real lights and objects, not a painted sheen.
class Mirror {
  constructor(scale = 0.5) {
    this.scale = scale; this.y = 0; this.hide = []; this.active = false;
    this.rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType });
    this.rt.depthTexture = new THREE.DepthTexture(2, 2); this.rt.depthTexture.type = THREE.UnsignedIntType;   // kept: how far each reflected thing stands off the mirror
    this.cam = new THREE.PerspectiveCamera(); this.mat = new THREE.Matrix4(); this.pinv = new THREE.Matrix4();
    this.u = { tRef: { value: this.rt.texture }, tRefD: { value: this.rt.depthTexture }, uRefMat: { value: this.mat }, uRefPInv: { value: this.pinv }, uRefOn: { value: 0 } };
    this._v = [0, 1, 2, 3, 4].map(() => new THREE.Vector3()); this._q = new THREE.Vector4(); this._pl = new THREE.Plane(); this._sz = new THREE.Vector2();
  }
  render(renderer, scene, camera) {
    renderer.getSize(this._sz); const pr = renderer.getPixelRatio();
    const w = Math.max(2, Math.min(this.cap || 1400, Math.round(this._sz.x * pr * this.scale))), h = Math.max(2, Math.round(w * this._sz.y / Math.max(1, this._sz.x)));
    if (this.rt.width !== w || this.rt.height !== h) {   // a new size: a fresh target (resizing one with a depth texture left it incomplete in three r160)
      const old = this.rt; this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
      this.rt.depthTexture = new THREE.DepthTexture(w, h); this.rt.depthTexture.type = THREE.UnsignedIntType;
      this.u.tRef.value = this.rt.texture; this.u.tRefD.value = this.rt.depthTexture; old.depthTexture.dispose(); old.dispose(); }
    camera.updateMatrixWorld();
    const [cp, fwd, up, tgt] = this._v, Y = this.y;
    cp.setFromMatrixPosition(camera.matrixWorld);
    const was = this.active; this.active = cp.y > Y + 0.02; this.u.uRefOn.value = this.active ? 1 : 0;
    if (!this.active) return;
    // every other frame: the reflection keeps the matrix it was rendered with, so a one-frame-old image is still
    // placed correctly; only a fast cut (camera jump) forces a fresh one
    const jump = !this._lp || this._lp.distanceToSquared(cp) > 4; this._lp = (this._lp || new THREE.Vector3()).copy(cp);
    this._n = (this._n || 0) + 1; if (was && !jump && (this._n & 1)) return;
    fwd.set(0, 0, -1).transformDirection(camera.matrixWorld); up.set(0, 1, 0).transformDirection(camera.matrixWorld);
    tgt.copy(cp).add(fwd); tgt.y = 2 * Y - tgt.y;
    const C = this.cam; C.position.set(cp.x, 2 * Y - cp.y, cp.z); C.up.set(up.x, -up.y, up.z); C.lookAt(tgt);
    C.near = camera.near; C.far = camera.far; C.updateMatrixWorld(); C.projectionMatrix.copy(camera.projectionMatrix);
    this.mat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(C.projectionMatrix).multiply(C.matrixWorldInverse);
    // oblique near plane = the mirror plane (Lengyel), so geometry under the floor never shows in the reflection
    this._pl.setFromNormalAndCoplanarPoint(this._v[4].set(0, 1, 0), tgt.set(cp.x, Y, cp.z)).applyMatrix4(C.matrixWorldInverse);
    const P = C.projectionMatrix.elements, cl = this._q.set(this._pl.normal.x, this._pl.normal.y, this._pl.normal.z, this._pl.constant), q = new THREE.Vector4();
    q.x = (Math.sign(cl.x) + P[8]) / P[0]; q.y = (Math.sign(cl.y) + P[9]) / P[5]; q.z = -1; q.w = (1 + P[10]) / P[14];
    cl.multiplyScalar(2 / cl.dot(q)); P[2] = cl.x; P[6] = cl.y; P[10] = cl.z + 1 - 0.003; P[14] = cl.w;
    C.projectionMatrixInverse.copy(C.projectionMatrix).invert(); this.pinv.copy(C.projectionMatrixInverse);
    if (this.hideThin) { this._thin = []; scene.traverse(o => { if (o.renderOrder >= 7 && (o.isPoints || o.geometry?.isInstancedBufferGeometry || o.material?.uniforms?.uMode)) this._thin.push(o); }); }
    const hid = this.hideThin ? this.hide.concat(this._thin) : this.hide;   // (optionally) fine lines and motes are left out: a rough wet floor would blur them away, and sharp copies double the clutter
    const vis = hid.map(o => o.visible); hid.forEach(o => { o.visible = false; });
    const prev = renderer.getRenderTarget(); renderer.setRenderTarget(this.rt); renderer.clear(); renderer.render(scene, C); renderer.setRenderTarget(prev);
    hid.forEach((o, i) => { o.visible = vis[i]; });
  }
}
// GLSL: the mirrored scene at a world point, blurred over a disc (rotated per pixel, so the blur is smooth grain,
// never a pattern) and displaced by the surface slope
const MIRROR_GLSL = /* glsl */`
uniform sampler2D tRef, tRefD; uniform mat4 uRefMat, uRefPInv; uniform float uRefOn;
float mh(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 mirrorAt(vec3 w, vec2 warp, float blur) {
  if (uRefOn < 0.5) return vec3(0.0);
  vec4 pr = uRefMat * vec4(w, 1.0); vec2 uv = pr.xy / pr.w + warp;
  // contact hardening: a rough mirror blurs a reflection in proportion to how far the reflected thing stands off
  // the surface — sharp where it touches, soft far above. The gap comes from the mirror pass's own depth.
  { vec2 u0 = clamp(uv, 0.001, 0.999); float dr = texture2D(tRefD, u0).r;
    vec4 e = uRefPInv * vec4(u0 * 2.0 - 1.0, dr * 2.0 - 1.0, 1.0); float zo = -e.z / e.w, gap = max(zo - pr.w, 0.0);
    blur *= dr >= 0.9999 ? 1.0 : clamp(0.12 + gap / 10.0, 0.12, 1.0); }
  float a0 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831; vec3 s = vec3(0.0);   /* an even rotation from pixel to pixel: fine, not clumpy grain */
  for (int i = 0; i < 10; i++) { float fi = float(i), r = sqrt((fi + 0.5) / 10.0) * blur, a = a0 + fi * 2.39996;
    vec3 c = texture2D(tRef, clamp(uv + r * vec2(cos(a), sin(a)), 0.001, 0.999)).rgb; s += (any(isnan(c)) || any(isinf(c))) ? vec3(0.0) : min(c, vec3(24.0)); }
  return s / 10.0;
}`;

export { Mirror };
// 落霞 · 秋水共长天一色: the evening sky of the ink scene as a function of direction. The sky dome paints it, the river
// mirrors it, the mist and the far ranges fade into it — so where water meets sky there is no line, only one colour.
// Colours are given in display (sRGB) terms and converted, so they read as the painter's washes
export const DUSK_GLSL = /* glsl */`
uniform float uDusk, uDuskE, uPaperOn; uniform vec3 uSunDir;
// 宣纸: the ink scene is painted on paper. The sheet lies on the screen, not in the world (the painting is the
// paper): a fine tooth, and long pale fibres laid every way, as raw xuan paper shows them against the light; they
// show in the washes and the bare paper, the ink sits over them
float paperTex() {
  if (uPaperOn < 0.5) return 1.0;
  vec2 p0 = gl_FragCoord.xy, p = p0 + 40.0 * vec2(vnoise(p0 * 0.006), vnoise(p0 * 0.006 + 9.0)); float f = 0.0;   /* bent, not ruled */
  for (int i = 0; i < 4; i++) { float a = float(i) * 0.83 + 0.4 + 0.5 * vnoise(p0 * 0.003 + float(i) * 4.0), c = cos(a), s = sin(a); vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    f += pow(vnoise(q * vec2(0.009, 0.26) + float(i) * 17.0), 10.0) * smoothstep(0.3, 0.7, vnoise(p0 * 0.01 + float(i) * 3.0)); }   /* in drifts, here thick, there sparse */
  float tooth = vnoise(p * 0.55) * 0.6 + vnoise(p * 1.3 + 5.0) * 0.4, cloud = vnoise(p0 * 0.004 + 3.0);
  return (0.97 + 0.045 * tooth) * (1.0 - 0.04 * cloud) * (1.0 + 0.12 * min(f, 1.0)); }
vec3 lin3(vec3 c) { return pow(c, vec3(2.2)); }
float duskCloud(vec3 d) {     // long horizontal evening clouds (横云) low over the horizon
  float az = atan(d.z, d.x), y = d.y;
  if (y < 0.008 || y > 0.3) return 0.0;   /* the band only: no noise evaluated elsewhere */
  float wS = smoothstep(-3.1416, -2.3, az), az2 = az + 6.2832;                                   /* blended across the ±π wrap */
  // each wrap's pattern is evaluated only where it shows (both only in the narrow seam band)
  float cA = 0.0, cB = 0.0, lA = 0.0, lB = 0.0;
  if (wS < 0.999) { cA = fbm(vec2(az2 * 2.4 + uTime * 0.004, y * 34.0) + vec2(fbm(vec2(az2 * 7.0, y * 80.0)) * 0.55, 0.0)); lA = fbm(vec2(az2 * 3.0, y * 10.0)); }
  if (wS > 0.001) { cB = fbm(vec2(az * 2.4 + uTime * 0.004, y * 34.0) + vec2(fbm(vec2(az * 7.0, y * 80.0)) * 0.55, 0.0)); lB = fbm(vec2(az * 3.0, y * 10.0)); }
  float c = mix(cA, cB, wS);
  float layer = 0.6 + 0.4 * sin(y * 95.0 + mix(lA, lB, wS) * 4.0);              /* stacked streaks, as the brush lays them */
  return smoothstep(0.44, 0.66, c) * layer * smoothstep(0.008, 0.04, y) * smoothstep(0.3, 0.06, y);
}
vec3 duskSky(vec3 d, vec3 base) {
  vec3 h = normalize(vec3(d.x, 0.0, d.z) + 1e-5), sh = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-5);
  float side = pow(0.5 + 0.5 * dot(h, sh), 2.5), y = max(d.y, 0.0), sd = max(dot(normalize(d), uSunDir), 0.0);
  vec3 glow = mix(lin3(vec3(0.80, 0.77, 0.82)), mix(lin3(vec3(0.95, 0.80, 0.62)), lin3(vec3(0.97, 0.6, 0.36)), exp(-y * 10.0)), side);
  vec3 c = mix(base, glow, uDusk * exp(-y * 2.4) * (0.7 + 0.3 * side));
  c += lin3(vec3(1.0, 0.6, 0.3)) * (pow(sd, 60.0) * 0.6 + pow(sd, 8.0) * 0.25) * uDusk;            // the glow round the sun
  float cl = duskCloud(d);
  vec3 cc = mix(lin3(vec3(0.55, 0.5, 0.58)), lin3(vec3(0.9, 0.42, 0.28)), side * (0.65 + 0.35 * uDuskE)); // lit undersides toward the sun, ink-violet away
  cc += lin3(vec3(1.0, 0.8, 0.5)) * pow(sd, 28.0) * 0.6;                                               // bright edges near the sun
  return mix(c, cc, cl * 0.8 * uDusk);
}`;
// a program's live state, read from its score (every note written down when the piece was synthesised): which
// stems just played (fresh notes), how loud each stem is, and which voice leads — the melodic stem with the most,
// highest and newest notes over the last two and a half seconds (accompaniment holds long notes; a line moves).
// A new leader must beat the old one by a quarter for a third of a second, so the lead does not flicker
export class ProgramState {
  constructor(stage, prog) { this.stage = stage; this.prog = prog; this.n = -1; this.lastT = -1; this.ptr = 0; this.fresh = []; this.lead = -1; this._lead = -1; this._lt = 0; this.bl = new Float32Array(16); }
  update(t) {
    if (t === this.lastT) return this;
    const A = this.stage.A, sc = A && A.score, S = (sc || (A && A.vScore)) || [], T = ((sc ? A.tracks : A && A.vTracks)) || [], n = T.length;   /* a synthesised piece's own score, or a song's voices read from its mix (混音模式) */
    if (n !== this.n) { this.n = n; this.lv = new Float32Array(n); this.on = new Float32Array(n); this.sc = new Float32Array(n); }
    const jump = this.lastT < 0 || t < this.lastT - 0.05 || t - this.lastT > 1, dt = jump ? 0 : t - this.lastT;
    this.fresh = [];
    if (jump) { let lo = 0, hi = S.length; while (lo < hi) { const m = (lo + hi) >> 1; if (S[m].t < t) lo = m + 1; else hi = m; } this.ptr = lo; this._lead = -1; }
    else while (this.ptr < S.length && S[this.ptr].t <= t) this.fresh.push(S[this.ptr++]);
    for (let i = 0; i < n; i++) this.on[i] *= Math.exp(-dt * 5);
    for (const e of this.fresh) if (e.s < n) this.on[e.s] = Math.max(this.on[e.s], Math.min(1, e.v * 6));
    const f = A ? Math.max(0, Math.min(A.nFrames - 1, Math.round(t * A.fps))) : 0;
    for (let i = 0; i < n; i++) { const tg = T[i].loud[f]; this.lv[i] += (tg - this.lv[i]) * (jump ? 1 : 1 - Math.exp(-dt * 10)); this.sc[i] = 0; }
    const lastOn = this._lo || (this._lo = []); lastOn.length = 0;
    for (let k = this.ptr - 1; k >= 0 && S[k].t > t - 2.5; k--) { const e = S[k]; if (e.s >= n) continue; const r = T[e.s].role;
      if (r === 'drums' || r === 'cymbals' || r === 'timpani') continue;
      if (lastOn[e.s] != null && Math.abs(lastOn[e.s] - e.t) < 0.035) continue; lastOn[e.s] = e.t;   // a chord is one gesture, not three notes
      this.sc[e.s] += e.v * (1 + 0.02 * (e.m - 55)) * Math.exp(-(t - e.t) / 1.2) * (r === 'bass' ? 0.35 : 1); }
    let best = -1, bv = 0; for (let i = 0; i < n; i++) if (this.sc[i] > bv) { bv = this.sc[i]; best = i; }
    if (this._lead < 0) this._lead = best;
    else if (best >= 0 && best !== this._lead) { if (bv > this.sc[this._lead] * 1.25) { this._lt += dt; if (this._lt > 0.33) { this._lead = best; this._lt = 0; } } else this._lt = 0; }
    this.lead = bv > 0.004 ? this._lead : -1;
    this.lastT = t; this.dt = dt; return this;
  }
  // the notes of a stem sounding at t
  active(stem, t, back = 10) { const S = this.stage.A.score || this.stage.A.vScore || [], out = []; for (let k = this.ptr - 1; k >= 0 && S[k].t > t - back; k--) { const e = S[k]; if (e.s === stem && t <= e.t + e.d) out.push(e); } return out; }
  // 16 band levels made of voices: each spec {s: stem, b0, b1, lo, hi} — a note lights the band of its pitch; held
  // notes keep it lit, fresh ones flash it
  bands(t, specs) { const bl = this.bl; for (let b = 0; b < 16; b++) bl[b] *= Math.exp(-this.dt * 3.5);
    for (const sp of specs) { const at = m => sp.b0 + Math.max(0, Math.min(sp.b1 - sp.b0, Math.round((m - sp.lo) / (sp.hi - sp.lo) * (sp.b1 - sp.b0))));
      const lead = this.lead === sp.s ? 1.0 : 0.75;
      for (const e of this.active(sp.s, t)) { const b = at(e.m); bl[b] = Math.max(bl[b], (0.45 + 0.55 * Math.exp(-(t - e.t) * 3)) * lead); } }
    return bl; }
}
// STOE 149 + 150. A causal, seekable history in the song clock. Every
// material in a world shares a single bank, including mirror renders.
const ACOUSTIC_GLSL = /* glsl */`
uniform vec4 uAcoustic[8];
uniform vec3 uEmitter;
vec4 acousticAt(float seconds){
  float p=clamp(seconds/.16,0.,7.);
  int i=min(6,int(p));
  return mix(uAcoustic[i],uAcoustic[i+1],p-float(i));
}
`;
function bindAcoustics(stage,w){
 const frames=Array.from({length:8},()=>new THREE.Vector4());
 const history={value:frames}, origin={value:new THREE.Vector3()};
 let count=0;
 stage.world.traverse(o=>{
   if(!o.material)return;
   for(const m of Array.isArray(o.material)?o.material:[o.material]){
     if(!m.fragmentShader?.includes('uniform vec4 uAcoustic['))continue;
     m.uniforms.uAcoustic=history;m.uniforms.uEmitter=origin;count++;
   }
 });
 w.soundField={frames,origin,count};
 const update=w.update.bind(w);
 w.update=(t,dt,fr)=>{
   const A=stage.A, fps=A.fps||60, last=Math.max(0,Math.min(A.nFrames-1,(A.fDone??A.nFrames)-1));
   origin.value.copy(fr.p);
   for(let j=0;j<8;j++){
     const dst=frames[j];dst.set(0,0,0,0);
     if(stage.reduceMotion)continue;
     // Five causal samples over 160 ms. Bass, body, air and transient.
     for(let k=0;k<5;k++){
       const at=(t-.16*j-.04*k)*fps;
       if(at<0)continue;
       const i=Math.min(last,Math.floor(at)), h=Math.min(last,i+1), u=Math.min(1,at-i);
       const l=A.loud[i]*(1-u)+A.loud[h]*u;
       // Measure the preceding phrase at this delayed sample. Stateless for seeking.
       let bed=0;
       for(let n=1;n<=8;n++)bed+=A.loud[Math.max(0,i-Math.round(n*.18*fps))]*.125;
       const gate=Math.min(1,Math.max(0,(l-.008)/.122));
       const drive=Math.min(1.25,Math.max(.72,1+.58*(l-bed)-.22*bed));
       const weight=(5-k)/15*gate*gate*(3-2*gate);
       let lo=0,mid=0,hi=0;
       if(A.spec16){
         for(let b=0;b<16;b++){
           const v=A.spec16[i*16+b]*(1-u)+A.spec16[h*16+b]*u;
           if(b<4)lo+=v*.25;else if(b<11)mid+=v/7;else hi+=v*.2;
         }
       }else lo=mid=hi=l;
       // Soft saturation preserves headroom for onsets even in dense mixes.
       const arc=stage.arcData;
       const strength=arc?arc.curve[i]*(1-u)+arc.curve[h]*u:1;
       const gain=weight*drive*(.32+.68*strength);
       dst.x+=gain*lo/(1+.14*lo);
       dst.y+=gain*mid/(1+.21*mid);
       dst.z+=gain*hi/(1+.26*hi);
       const rise=Math.max(0,l-A.loud[Math.max(0,i-Math.round(.095*fps))]);
       dst.w+=weight*(arc?strength*arc.attack[i]:1)*Math.min(1,4.2*rise+1.6*(A.flux?.[i]||0)+.32*(A.onsetStrength?.[i]||0));
     }
   }
   update(t,dt,fr);
 };
}
export function createWorld(stage, lib) {
  stage.prog = stage.program ? new ProgramState(stage, stage.program) : null;
  const w = makeWorld(stage, lib); if(w){landmarks(stage,w);bindAcoustics(stage,w);}
  if (w && stage.prog) { const u = w.update.bind(w); w.update = (t, dt, fr) => { stage.prog.update(t); u(t, dt, fr); }; }   // the program's state advances once per frame, before the world reads it
  return w;
}
function makeWorld(stage, lib) {
  const id = stage.sceneDef.id;
  if (id === 'silver') return new SilverWorld(stage);
  if (id === 'ink') return new InkWorld(stage);
  if (id === 'glass') return new GlassWorld(stage);
  if (id === 'lacquer') return new JadeWorld(stage);
  if (id === 'tide') return new TideWorld(stage);
  if (id === 'cyber') return new CyberWorld(stage, lib);
  if (id === 'forge') return new ForgeWorld(stage);
  if (id === 'void') return new VoidWorld(stage, lib);
  if (id === 'ice') return new IceWorld(stage);
  if (id === 'dune') return new DuneWorld(stage);
  if (id === 'peach') return new PeachWorld(stage);
  if (id === 'reef') return new ReefWorld(stage);
  if (id === 'ironflower') return new IronWorld(stage);
  return null;
}

// ---------------------------------------------------------------------------------------------- silver
// the silver hall as polished metal sees it: a dark floor below, a dim dome, the far grid's glow along the horizon
// and three long softboxes overhead; brushed metal smears it along its grain (three taps along the tangent)
const SILVER_ENV = /* glsl */`
vec3 studio1(vec3 R) { float y = R.y, az = atan(R.z, R.x);
  vec3 c = mix(vec3(0.003, 0.0035, 0.0045), vec3(0.01, 0.011, 0.013), smoothstep(-0.05, 0.25, y));
  c += vec3(0.2, 0.22, 0.25) * exp(-y * y / 0.0015) * 0.7;
  for (int i = 0; i < 3; i++) { float a0 = float(i) * 2.094 + 0.4, da = abs(mod(az - a0 + 3.1416, 6.2832) - 3.1416);
    c += vec3(0.85, 0.9, 1.0) * smoothstep(0.11, 0.07, da) * smoothstep(0.36, 0.42, y) * smoothstep(0.8, 0.74, y) * 1.3; }
  return c; }
vec3 studio(vec3 R, vec3 T, float br) { R = normalize(R); T = normalize(T - R * dot(T, R) + 1e-5);
  return (studio1(R) * 0.4 + studio1(R + T * br) * 0.3 + studio1(R - T * br) * 0.3); }`;
class SilverWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef, W = stage.world;
    this.floorY = pathFloor(stage) - 13;
    // the light grid: fine and coarse lines, polar rings round the stage, and each drum hit running outward as a ring
    this.gridU = { ...stage.shared, uColor: { value: new THREE.Color(S.thread) }, uCenter: { value: new THREE.Vector3() }, uHitT: { value: -99 }, uHitA: { value: 0 }, uAirC: { value: 60 } };
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: this.gridU, fragmentShader: /* glsl */`
uniform vec3 uCam, uColor, uCenter; uniform float uTime, uEnergy, uBeat, uHitT, uHitA, uAirC; varying vec3 vW;
float line(float x, float s) { float v = x / s; return 1.0 - min(abs(fract(v - 0.5) - 0.5) / max(fwidth(v), 1e-4), 1.0); }
void main() {
  vec2 p = vW.xz; float d = length(vW - uCam), r = length(p - uCenter.xz);
  float l = max(line(p.x, 20.0), line(p.y, 20.0)) * 0.34;                                           // inset light strips between the 20 m slabs
  vec2 q = p - 20.0 * floor(p / 20.0 + 0.5);                                                         // + marks at every 20 m crossing
  l += (step(abs(q.x), 1.2) * line(p.y, 20.0) + step(abs(q.y), 1.2) * line(p.x, 20.0)) * 0.6;
  float rings = line(r, 12.0) * (0.25 + 0.6 * uEnergy);
  float ang = atan(p.y - uCenter.z, p.x - uCenter.x + 1e-5);
  rings += line(ang * 3.8197, 1.0) * 0.05 * smoothstep(10.0, 16.0, r) * (1.0 - smoothstep(40.0, 80.0, r));   // polar spokes every 15°
  float tk = line(ang * 19.0986, 1.0) * (1.0 - smoothstep(0.0, 1.2, abs(fract(r / 12.0 + 0.5) - 0.5) * 12.0));  // ticks on each range ring
  rings += tk * 0.35 * smoothstep(10.0, 14.0, r);
  float age = uTime - uHitT, wave = 0.0;
  if (age > 0.0 && age < 3.5) wave = exp(-(((r - age * uAirC) / (0.8 + age * 0.9)) * ((r - age * uAirC) / (0.8 + age * 0.9)))) * exp(-age * 0.9) * uHitA * 0.7 * min(1.0, 30.0 / max(r, 1.0));   // a crisp ring of light, widening a little as it runs   // sound speed, 1/r
  float fade = exp(-d / 170.0);
  float a = (l + rings + wave * 1.0 * smoothstep(5.0, 14.0, r)) * fade * (0.3 + 0.45 * uEnergy + 0.35 * uBeat);
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor, min(a, 1.0));
}` }));
    grid.scale.set(1400, 1, 1400); grid.frustumCulled = false; grid.renderOrder = -5; W.add(grid); this.grid = grid;
    // the floor under the grid is black glass: it mirrors the stage, the halos and the light pillars, a little
    // softened by the fine scratches of a polished surface; at grazing angles it reflects almost fully (Fresnel)
    this.mirror = new Mirror(0.5);
    this.floorU = { ...stage.shared, ...this.mirror.u, uBg: { value: new THREE.Color(S.bg) } };
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, depthWrite: false,
      uniforms: this.floorU, fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}

uniform vec3 uCam, uBg; varying vec3 vW;
${NOISE}
${MIRROR_GLSL}
void main() {
  vec3 V = normalize(uCam - vW); float nv = clamp(V.y, 0.0, 1.0), d = length(uCam - vW);
  float F = 0.045 + 0.955 * pow(1.0 - nv, 5.0);
  vec2 wp = (vec2(vnoise(vW.xz * 0.21), vnoise(vW.xz * 0.21 + 7.0)) - 0.5) * 0.004;          // the slab is not perfectly flat
  vec3 ref = mirrorAt(vW, wp, 0.0035 + 0.006 * (1.0 - nv));
  vec2 resonantAxis=vW.xz-uEmitter.xz;
  vec4 metalNote=acousticAt((abs(resonantAxis.x)+.74*abs(resonantAxis.y))*.017);
  float brushFade=1.-smoothstep(.12,.72,fwidth(vW.z)*3.);
  float machining=(vnoise(vW.xz*vec2(.28,14.))-.5)*brushFade;
  float smudge=.78+.2*vnoise(vW.xz*.06)+.16*machining;                                              // wiped, not perfect
  vec2 tq = abs(fract(vW.xz / 4.0) - 0.5) * 4.0; float seam = 1.0 - smoothstep(0.0, 0.03 + fwidth(vW.x) * 1.5, 2.0 - max(tq.x, tq.y));   // 4 m glass tiles
  vec3 col = (uBg * 0.6 + ref * F * 1.25 * smudge) * (1.0 - 0.7 * seam) + vec3(0.5, 0.55, 0.6) * seam * F * 0.08;
  // Directional brushed reflection interrupted by the panel joints.
  float milled=(.5+.5*sin(vW.z*111.+machining*4.))*(1.-smoothstep(.012,.058,fwidth(vW.z)));
  float sweep=pow(clamp(abs(V.x),0.,1.),6.);
  col+=vec3(.032,.037,.044)*sweep*(.35+milled)*(1.-seam)*exp(-d*.022);
  col*=1.-.14*seam*(1.-F);
  float tileEdge=1.-smoothstep(.03,.19+fwidth(vW.x),2.-max(tq.x,tq.y));
  float charge=metalNote.x*metalNote.x*.62+metalNote.w*.38;
  col+=vec3(.069,.085,.107)*charge*(.28*seam+.07*tileEdge+.065*F)*exp(-d*.019);
  col+=vec3(.005,.006,.008)*F*(.35+metalNote.z)*(.75+machining);
  // fine polishing scratches in the glass: hair-thin, short, every way; seen only where a bright reflection lies
  // behind them (they scatter it), so they gather round the reflected lights as real scratches do
  if (d < 90.0) { float scr = 0.0;
    for (int l = 0; l < 2; l++) { vec2 q = vW.xz * (1.3 + 0.9 * float(l)) + float(l) * 7.7, ci = floor(q), f = fract(q); float h = hash(ci + float(l) * 31.0);
      if (h < 0.55) { float a = hash(ci + 3.3) * 3.1416, Ls = 0.15 + 0.3 * hash(ci + 5.1); vec2 t = vec2(cos(a), sin(a)), c = 0.5 + 0.2 * (vec2(hash(ci + 1.7), hash(ci + 9.2)) - 0.5);
        float dp = abs(dot(f - c, vec2(-t.y, t.x))), al = abs(dot(f - c, t)), fw = fwidth(dp) + 1e-4;
        scr += (1.0 - smoothstep(0.012, 0.012 + fw * 1.5, dp)) * smoothstep(Ls, Ls * 0.6, al) * (1.0 - smoothstep(1.0, 2.5, fw * 40.0)); } }
    float lum = dot(ref, vec3(0.3, 0.6, 0.1));
    col += vec3(0.6, 0.65, 0.72) * min(scr, 1.0) * (0.006 + 0.9 * lum) * smoothstep(90.0, 40.0, d); }
  col *= exp(-d / 260.0);
  gl_FragColor = vec4(col, 1.0);
}` }));
    floor.scale.set(1400, 1, 1400); floor.frustumCulled = false; floor.renderOrder = -7; W.add(floor); this.floor = floor;
    this.mirror.hide = [floor, grid]; this.mirror.hideThin = true;
    // three halo rings of spectrum bars around the stage, each slowly turning on its own tilt
    this.NB = 96; this.rings = [0, 1, 2].map(i => ({ R: 125 + 45 * i, tilt: 0.18 + 0.2 * i, spin: 0.015 + 0.01 * i, phase: i * 1.7, y: 34 + 16 * i }));
    // each band is a physical meter: a brushed-aluminium fin carrying a column of 30 LED segments, lit up to the level,
    // with a peak segment that holds and then falls slowly — fixed hardware, only the light moves
    this.lv = new Float32Array(3 * this.NB); this.pk = new Float32Array(3 * this.NB);
    const fg = new THREE.BoxGeometry(1, 1, 1); fg.setAttribute('aLv', new THREE.InstancedBufferAttribute(this.lv, 1).setUsage(THREE.DynamicDrawUsage)); fg.setAttribute('aPk', new THREE.InstancedBufferAttribute(this.pk, 1).setUsage(THREE.DynamicDrawUsage));
    this.finU = { uCam: stage.shared.uCam, uLight: stage.shared.uLight, uEnergy: stage.shared.uEnergy, uColor: { value: new THREE.Color(S.thread) }, uBg: { value: new THREE.Color(S.bg) } };
    this.bars = new THREE.InstancedMesh(fg, new THREE.ShaderMaterial({ uniforms: this.finU, vertexShader: /* glsl */`
attribute float aLv, aPk; varying vec3 vP, vNo, vN, vW, vT; varying float vL, vPk;
void main() { vP = position; vNo = normal; vL = aLv; vPk = aPk; mat4 M = modelMatrix * instanceMatrix; vN = normalize(mat3(M) * normal); vT = normalize(mat3(M) * vec3(0.0, 1.0, 0.0));
  vec4 w = M * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
uniform vec3 uCam, uLight, uColor, uBg; uniform float uEnergy; varying vec3 vP, vNo, vN, vW, vT; varying float vL, vPk;
${SILVER_ENV}
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(uLight), H = normalize(L + V); float nv = clamp(abs(dot(N, V)), 0.0, 1.0), d = length(uCam - vW);
  float th = dot(normalize(vT), H), aniso = pow(sqrt(max(1.0 - th * th, 0.0)), 90.0);           // brushed along the fin: the highlight is a streak across it
  float F = 0.6 + 0.4 * pow(1.0 - nv, 5.0);
  vec3 metal = vec3(0.035, 0.04, 0.045) * (0.4 + max(dot(N, L), 0.0)) + vec3(0.7, 0.75, 0.8) * aniso * 0.3 * F
             + studio(reflect(-V, N), vT, 0.25) * vec3(0.9, 0.93, 0.97) * F * 0.9;                    /* aluminium mirrors the hall, smeared along its grain */
  float yn = vP.y + 0.5, seg = floor(yn * 30.0), fs = fract(yn * 30.0);
  float strip = step(abs(vP.x), 0.17) * step(0.18, fs) * step(fs, 0.82) * step(0.5, abs(vNo.z));   // a narrow LED column set in the fin: the metal shows round it
  float bevel = smoothstep(0.42, 0.5, max(abs(vP.x), abs(vP.y))) * step(0.5, abs(vNo.z));           // machined chamfer catching the light at the fin's edges
  metal += vec3(0.75, 0.8, 0.86) * bevel * (0.06 + 0.5 * pow(max(dot(reflect(-V, N), L), 0.0), 12.0));
  float on = step(seg + 0.5, vL * 30.0), pk = step(abs(seg - floor(vPk * 30.0)), 0.25) * step(0.03, vPk);
  vec3 tint = mix(uColor * vec3(0.8, 0.88, 1.0), vec3(1.0), smoothstep(0.7, 1.0, yn));             // cooler low, white at the top of the column
  vec3 led = tint * (on * (0.35 + 0.9 * yn) * 1.15 + pk * 2.2) + uColor * 0.02;                     // unlit segments stay faintly visible
  vec3 col = mix(metal, led, strip);
  col = mix(col, uBg, smoothstep(150.0, 420.0, d));
  gl_FragColor = vec4(col, 1.0);
}` }), 3 * this.NB);
    this.bars.frustumCulled = false; this.bars.renderOrder = -4; W.add(this.bars);
    // each halo runs on a fine orbit line with a second, dotted guide just inside it
    const circ = (n, R) => { const a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const t = 2 * Math.PI * i / n; a.set([Math.cos(t) * R, 0, Math.sin(t) * R], i * 3); } return new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(a, 3)); };
    // the ring frames: a machined metal torus with a thin light line along its inner face, carrying the fins
    const ringMat = new THREE.ShaderMaterial({ uniforms: this.finU, vertexShader: /* glsl */`varying vec3 vN, vW, vT; varying vec2 vUv; void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vT = normalize(mat3(modelMatrix) * vec3(-sin(uv.x * 6.2831), 0.0, cos(uv.x * 6.2831)));   /* the ring's direction (the torus was turned flat) */ gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uLight, uColor, uBg; uniform float uEnergy; varying vec3 vN, vW, vT; varying vec2 vUv;
${SILVER_ENV}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(uLight), H = normalize(L + V); float th = dot(vT, H), d = length(uCam - vW);
  float aniso = pow(sqrt(max(1.0 - th * th, 0.0)), 70.0), F = 0.6 + 0.4 * pow(1.0 - abs(dot(N, V)), 5.0);
  float ridge = 0.85 + 0.15 * step(0.5, fract(vUv.y * 6.0));                                     // machined grooves round the tube
  vec3 col = (vec3(0.015, 0.017, 0.019) * (0.4 + max(dot(N, L), 0.0)) + vec3(0.75, 0.8, 0.85) * aniso * 0.35 * F + studio(reflect(-V, N), vT, 0.12) * F * 0.95) * ridge;   /* machined chrome: a near-perfect mirror of the hall */
  col += uColor * smoothstep(0.03, 0.0, abs(vUv.y - 0.5)) * (0.4 + 1.2 * uEnergy);                   // the light line on the inner face
  gl_FragColor = vec4(mix(col, uBg, smoothstep(150.0, 420.0, d)), 1.0); }` });
    this.orbits = this.rings.map(ring => { const g = new THREE.Group();
      const tor = new THREE.Mesh(new THREE.TorusGeometry(ring.R, 0.9, 12, 512).rotateX(Math.PI / 2), ringMat); g.add(tor);
      g.children.forEach(o => { o.frustumCulled = false; o.renderOrder = -4; }); W.add(g); return g; });
    this.base = new THREE.Color(S.thread); this.tmp = new THREE.Color(); this.m = new THREE.Matrix4();
    // beam rings: a drum hit raises a circle of light pillars that rides outward on its ring across the grid
    this.NBEAM = 28; this.beams = new THREE.InstancedMesh(new THREE.CylinderGeometry(.435,.5,1,12), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }), 3 * this.NBEAM);
    this.beams.frustumCulled = false; this.beams.renderOrder = -4; W.add(this.beams);
    this.c = null;
    this.buildKinetic(stage); this.buildCanyon(stage);
  }
  // kinetic rings: seven concentric rings of slim brushed-metal bars hang on wires over the stage. Each bar's two ends
  // sit at the membrane's own displacement at the matching (r, φ), so the rings undulate with the mode shape, drawn
  // large in the air — lines, not a crowd of objects; the middle stays open over the drumhead
  buildKinetic(stage) {
    const S = stage.sceneDef, Rm = S.width / 2, R = Rm * 2.5, bars = [];
    for (let k = 0; k < 7; k++) { const r = 0.32 + 0.64 * k / 6, n = Math.max(12, Math.round(2 * Math.PI * r * R / 1.3));
      for (let j = 0; j < n; j++) { const c = 2 * Math.PI * (j + 0.5 * (k % 2)) / n, hw = Math.PI / n * 0.82; bars.push([r, c - hw, c + hw]); } }
    const N = bars.length; this.kN = N; this.kR = R; this.kH = 6.4; this.kAmp = 2.4; this.kBars = bars;
    this.kLv = new Float32Array(N);
    const section=new THREE.Shape();
    section.moveTo(-.38,-.5);
    section.lineTo(.38,-.5);section.quadraticCurveTo(.5,-.5,.5,-.38);
    section.lineTo(.5,.38);section.quadraticCurveTo(.5,.5,.38,.5);
    section.lineTo(-.38,.5);section.quadraticCurveTo(-.5,.5,-.5,.38);
    section.lineTo(-.5,-.38);section.quadraticCurveTo(-.5,-.5,-.38,-.5);
    const g=new THREE.ExtrudeGeometry(section,{depth:1,bevelEnabled:false,curveSegments:3})
      .translate(0,0,-.5).rotateY(Math.PI/2);
    g.setAttribute('aLv', new THREE.InstancedBufferAttribute(this.kLv, 1).setUsage(THREE.DynamicDrawUsage));
    this.kU = { uCam: stage.shared.uCam, uLight: stage.shared.uLight, uEnergy: stage.shared.uEnergy, uRelease: stage.shared.uRelease, uColor: { value: new THREE.Color(S.thread) }, uBg: { value: new THREE.Color(S.bg) }, uStageP: { value: new THREE.Vector3() }, uCone: { value: 0.9 } };
    const mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ uniforms: this.kU, vertexShader: /* glsl */`
attribute float aLv; uniform vec3 uCam, uStageP; uniform float uCone; varying vec3 vN, vW, vT, vNo; varying float vL;
void main() { vL = aLv; vNo = normal; mat4 M = modelMatrix * instanceMatrix; vec3 c = M[3].xyz;
  float d = length(c - uCam), k = smoothstep(1.2, 3.5, d);                       // a bar the camera passes through thins away
  vec3 tb = uStageP - uCam; float cs = dot((c - uCam) / max(d, 1e-3), normalize(tb));
  k *= 1.0 - step(d, length(tb)) * smoothstep(uCone - 0.035, uCone + 0.01, cs);   // nothing hangs between the eye and the drumhead
  vec3 lp = position * vec3(1.0, k, k);
  vN = normalize(mat3(M) * normal); vT = normalize(mat3(M) * vec3(1.0, 0.0, 0.0));
  vec4 w = M * vec4(lp, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
uniform vec3 uCam, uLight, uColor, uBg; uniform float uEnergy, uRelease; varying vec3 vN, vW, vT, vNo; varying float vL;
${SILVER_ENV}
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(uLight), H = normalize(L + V); float nv = abs(dot(N, V)), d = length(uCam - vW);
  float th = dot(normalize(vT), H), aniso = pow(sqrt(max(1.0 - th * th, 0.0)), 80.0);          // brushed along the bar: a long soft streak of light
  float F = 0.5 + 0.5 * pow(1.0 - nv, 5.0);
  vec3 col = vec3(0.012, 0.013, 0.015) * (0.4 + max(dot(N, L), 0.0)) + vec3(0.72, 0.76, 0.82) * aniso * 0.32 * F + studio(reflect(-V, N), vT, 0.3) * F * 0.8;
  float under = step(vNo.y, -0.5);                                                              // a fine light line along the underside
  col += uColor * under * (0.22 + 1.3 * vL * vL) * (0.45 + 0.5 * uEnergy + 0.4 * uRelease);
  col = mix(col, uBg, smoothstep(140.0, 400.0, d));
  gl_FragColor = vec4(col, 1.0);
}` }), N);
    mesh.frustumCulled = false; mesh.renderOrder = -3; stage.world.add(mesh); this.kMesh = mesh; this._km = new THREE.Matrix4();
    // the wires: one fine line from each bar up into the dark
    this.kWire = new Float32Array(N * 6);
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.BufferAttribute(this.kWire, 3).setUsage(THREE.DynamicDrawUsage));
    const wc = new Float32Array(N * 6); for (let i = 0; i < N; i++) wc.set(i % 2 ? [0, 0, 0, 0, 0, 0] : [0.26, 0.29, 0.34, 0, 0, 0], i * 6);   // every other bar shows its wire
    wg.setAttribute('color', new THREE.BufferAttribute(wc, 3));
    const wires = new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending }));
    wires.frustumCulled = false; wires.renderOrder = -3; stage.world.add(wires); this.kWires = wires;
  }
  updateKinetic(t, dt, fr) {
    const st = this.stage, M = st.A.modal, c = st.fieldCoef(t, t), live = c.live, th0 = st.sliceAngle(t);
    const Wr = this.kWire, N = this.kN, R = this.kR, H = this.kH, amp = this.kAmp * 1.6 * (1 + 0.35 * (st.release || 0));
    const HT = st._ht, mods = live.map(k => M.modes[k]), w = live.map(k => c.amp[k] * c.cos[k]);
    const bin = fr.bin.clone().setY(0).normalize(), tan = fr.tan.clone().setY(0).normalize();
    const cy = fr.p.y + H + 1.2 * (st.dropKick || 0) - 0.8 * (st.charge || 0);   // a drop lifts the rings, the inhale lowers them
    this.kc = this.kc ? this.kc.lerp(new THREE.Vector3(fr.p.x, cy, fr.p.z), 1 - Math.exp(-dt * 3)) : new THREE.Vector3(fr.p.x, cy, fr.p.z);
    const C = this.kc, top = C.y + 14;
    const field = (r, ph) => { const ri = Math.min(255, Math.round(r * 255)), th = ph + th0; let h = HT ? HT[Math.min(128, Math.round(r * 128))] : 0;
      for (let q = 0; q < mods.length; q++) { const md = mods[q]; h += w[q] * md.radial[ri] * (md.orient === 's' ? Math.sin(md.m * th) : Math.cos(md.m * th)); } return h; };
    const pt = (r, ph, h, out) => { const a = Math.cos(ph) * r * R, b = -Math.sin(ph) * r * R; return out.set(C.x + bin.x * a + tan.x * b, C.y + h * amp, C.z + bin.z * a + tan.z * b); };
    const A = this._ka || (this._ka = new THREE.Vector3()), B = this._kb || (this._kb = new THREE.Vector3()), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), Mx = this._km;
    for (let i = 0; i < N; i++) {
      const [r, p0, p1] = this.kBars[i], h0 = field(r, p0), h1 = field(r, p1);
      pt(r, p0, h0, A); pt(r, p1, h1, B);
      X.subVectors(B, A); const len = X.length(); X.divideScalar(len); Z.crossVectors(X, up).normalize(); Y.crossVectors(Z, X);
      Mx.makeBasis(X, Y, Z).scale(Z.set(len, 0.06, 0.12)); Mx.setPosition((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2); this.kMesh.setMatrixAt(i, Mx);
      const lv = Math.min(1, Math.abs(h0 + h1) * 1.1); this.kLv[i] += (lv - this.kLv[i]) * Math.min(1, dt * 10);
      const o6 = i * 6, mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2 + 0.03, mz = (A.z + B.z) / 2;
      Wr[o6] = mx; Wr[o6 + 1] = my; Wr[o6 + 2] = mz; Wr[o6 + 3] = mx; Wr[o6 + 4] = top; Wr[o6 + 5] = mz;
    }
    { const cam = st.camera.position, dd = cam.distanceTo(fr.p); this.kU.uStageP.value.copy(fr.p); this.kU.uCone.value = Math.cos(Math.atan((st.sceneDef.width / 2 + 1.5) / Math.max(1, dd))); }
    this.kMesh.instanceMatrix.needsUpdate = true; this.kMesh.geometry.getAttribute('aLv').needsUpdate = true;
    this.kWires.geometry.getAttribute('position').needsUpdate = true;
  }
  // the moment: the floor rises into a canyon of sound. Across = frequency (bass mountains on the outside, treble
  // in the middle), along = time: the terrain ahead is the music still to come, flowing toward the stage and
  // reaching it exactly as it sounds; behind lies what has been played
  buildCanyon(stage) {
    const A = stage.A, S = stage.sceneDef; if (!A.spec16) return;
    const RF = 20, rows = Math.min(16000, Math.ceil(A.duration * RF) + 1), data = new Uint8Array(16 * rows);
    const raw = new Float32Array(16 * rows);
    for (let j = 0; j < rows; j++) { const f = Math.min(A.nFrames - 1, Math.round(j / RF * A.fps)); for (let b = 0; b < 16; b++) raw[j * 16 + b] = A.spec16[f * 16 + b]; }
    for (let j = 0; j < rows; j++) for (let b = 0; b < 16; b++) { let m = 0, w = 0;   // ~0.3 s of smoothing: landforms, not noise
      for (let k = -5; k <= 5; k++) { const jj = Math.max(0, Math.min(rows - 1, j + k)), g = Math.exp(-k * k / 12); m += raw[jj * 16 + b] * g; w += g; }
      data[j * 16 + b] = Math.round(255 * Math.min(1, m / w)); }
    const tex = new THREE.DataTexture(data, 16, rows, THREE.RedFormat, THREE.UnsignedByteType); tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
    this.cyU = { ...stage.shared, uSpec: { value: tex }, uRows: { value: rows }, uRF: { value: RF }, uT: { value: 0 }, uK: { value: 0 }, uFlow: { value: 9 }, uColor: { value: new THREE.Color(S.thread) }, uBg: { value: new THREE.Color(S.bg) } };
    const g = new THREE.PlaneGeometry(260, 300, 260, 300).rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.cyU, vertexShader: /* glsl */`
uniform sampler2D uSpec; uniform float uRows, uRF, uT, uK, uFlow; varying vec3 vW; varying vec2 vL; varying float vH;
float hAt(vec2 l) { float u = clamp(abs(l.x) / 120.0, 0.0, 1.0), b = (1.0 - u) * 15.0;   // centre = treble, outside = bass
  float tt = uT - l.y / uFlow, v = (tt * uRF + 0.5) / uRows;                                // local -z is ahead (future)
  float s = texture2D(uSpec, vec2((b + 0.5) / 16.0, v)).r * step(0.0, tt);
  return pow(s, 1.1) * (7.0 + 24.0 * u) * uK * smoothstep(5.0, 20.0, abs(l.x)); }       // the stage's own lane stays flat
void main() { vec3 p = position; float h = hAt(p.xz); p.y += h; vH = h; vL = p.xz;
  vec4 w = modelMatrix * vec4(p, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
uniform vec3 uCam, uColor, uBg; uniform float uK, uEnergy, uRelease; varying vec3 vW; varying vec2 vL; varying float vH;
float line(float x, float s) { float v = x / s; return 1.0 - min(abs(fract(v - 0.5) - 0.5) / max(fwidth(v), 1e-4), 1.0); }
void main() {
  vec3 N = normalize(cross(dFdx(vW), dFdy(vW))); if (N.y < 0.0) N = -N; vec3 V = normalize(uCam - vW); float d = length(uCam - vW);
  float slope = 1.0 - N.y;
  vec3 col = vec3(0.012, 0.014, 0.018) * (0.5 + max(dot(N, normalize(vec3(0.3, 1.0, 0.2))), 0.0));
  col += vec3(0.6, 0.66, 0.75) * pow(1.0 - max(dot(N, V), 0.0), 4.0) * 0.18;                       // grazing sheen on the black metal
  float iso = line(vH, 2.0) * smoothstep(0.3, 1.2, vH);                                           // contour every metre of height
  float grid = max(line(vL.x, 4.0), line(vL.y, 4.0)) * 0.35;                                         // survey grid
  col += uColor * (iso * (0.25 + 0.03 * vH) + grid * (0.06 + 0.012 * vH)) * (0.6 + 0.6 * uEnergy + 0.4 * uRelease) * smoothstep(0.0, 0.3, uK);
  col = mix(col, uBg, smoothstep(90.0, 160.0, d));
  gl_FragColor = vec4(col, 1.0);
}`, extensions: { derivatives: true } }));
    m.frustumCulled = false; m.renderOrder = -6; m.visible = false; stage.world.add(m); this.canyon = m;
    const mo = stage.moment; this.cyT0 = mo ? mo.t : 1e9;
    // how long the canyon stays: to the end of the loud stretch after the moment (≥ 20 s), then it sinks back
    if (mo) { let e = mo.t + 20; for (let tt = mo.t; tt < A.duration; tt += 0.5) { if ((stage.loudSlow[Math.round(tt * A.fps)] || 0) > 0.45) e = Math.max(e, tt); else if (tt > mo.t + 20) break; } this.cyT1 = Math.min(A.duration, e + 2); }
  }
  updateCanyon(t, fr) {
    if (!this.canyon) return;
    const k = ss(this.cyT0, this.cyT0 + 3.5, t) * (1 - ss(this.cyT1, this.cyT1 + 6, t));
    this.canyon.visible = k > 0.002; if (!this.canyon.visible) return;
    this.cyU.uK.value = k; this.cyU.uT.value = t;
    const tan = fr.tan.clone().setY(0).normalize();
    this.canyon.position.set(fr.p.x, this.floorY + 0.05, fr.p.z); this.canyon.rotation.set(0, Math.atan2(tan.x, tan.z) + Math.PI, 0);
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t), en = st.energy;
    this.updateKinetic(t, dt, fr); this.updateCanyon(t, fr);
    this.c = this.c ? this.c.lerp(fr.p, 1 - Math.exp(-dt * 1.5)) : fr.p.clone();
    this.grid.position.set(st.camera.position.x, this.floorY, st.camera.position.z);
    this.floor.position.set(st.camera.position.x, this.floorY - 0.02, st.camera.position.z); this.mirror.y = this.floorY;
    this.gridU.uCenter.value.copy(fr.p);   // sound leaves from the stage itself, not the lagging halo centre
    this.gridU.uHitT.value = F.hitT; this.gridU.uHitA.value = F.hitA; this.gridU.uAirC.value = st.airSpeed || 60;
    let k = 0; const up = new THREE.Vector3(0, 1, 0);
    const HP = st.prog && st.prog.update(t), HS = HP && HP.prog.id === 'house' ? HP : null;   // House: the halos are the synth
    for (const ring of this.rings) {
      const ax = new THREE.Vector3(Math.cos(ring.phase), 0, Math.sin(ring.phase)), q = new THREE.Quaternion().setFromAxisAngle(ax, ring.tilt);
      const u0 = new THREE.Vector3(1, 0, 0).applyQuaternion(q), v0 = new THREE.Vector3(0, 0, 1).applyQuaternion(q), n = up.clone().applyQuaternion(q);
      const spin = t * ring.spin * 2 * Math.PI, C = this.c.clone().add(new THREE.Vector3(0, ring.y, 0));
      const ob = this.orbits[this.rings.indexOf(ring)]; ob.position.copy(C); ob.quaternion.copy(q); ob.rotateY(-spin);
      for (let i = 0; i < this.NB; i++, k++) {
        const a = 2 * Math.PI * i / this.NB + spin, ca = Math.cos(a), sa = Math.sin(a);
        const rad = u0.clone().multiplyScalar(ca).addScaledVector(v0, sa), tan = u0.clone().multiplyScalar(-sa).addScaledVector(v0, ca);
        const b = i < 48 ? Math.floor(i / 3) : Math.floor((95 - i) / 3), s = F.spec[b];
        const len = 30 + 6 * this.rings.indexOf(ring), w = ring.R * 2 * Math.PI / this.NB * 0.22, lvl = HS ? Math.min(1, (0.25 + 0.75 * s) * HS.lv[3] * 1.3 + HS.on[3] * 0.3) : Math.min(1, s * (0.45 + 0.75 * en));
        this.m.makeBasis(tan, rad, n).scale(new THREE.Vector3(w, len, 0.35)).setPosition(C.clone().addScaledVector(rad, ring.R + 1.2 + len / 2));
        this.bars.setMatrixAt(k, this.m);
        this.lv[k] += (lvl - this.lv[k]) * (lvl > this.lv[k] ? 0.6 : 1 - Math.exp(-dt * 6));             // meter ballistics: fast attack, slower release
        this.pk[k] = Math.max(this.lv[k], this.pk[k] - dt * 0.25);                                     // the peak segment holds, then falls
      }
    }
    this.bars.instanceMatrix.needsUpdate = true; this.bars.geometry.getAttribute('aLv').needsUpdate = true; this.bars.geometry.getAttribute('aPk').needsUpdate = true;
    const L = st.ringList || []; let lo = 0, hi = L.length; while (lo < hi) { const mm = (lo + hi) >> 1; if (L[mm].t <= t) lo = mm + 1; else hi = mm; }
    for (let h = 0; h < 3; h++) { const R = L[lo - 1 - h], age = R ? t - R.t : 99;
      for (let j = 0; j < this.NBEAM; j++) { const k = h * this.NBEAM + j;
        if (age > 3 || !R || R.a < 0.12) { this.m.makeScale(0, 0, 0); this.beams.setMatrixAt(k, this.m); continue; }   // only strong hits raise pillars
        const r = 8 + age * (st.airSpeed || 60), a = 2 * Math.PI * j / this.NBEAM, hgt = 17 * Math.min(1, R.a / 0.3) * Math.exp(-1.3 * age) * ss(0, 0.15, age);
        const o = R.p || (R.p = st.frameAt(R.t).p.clone());   // the ring stays where the hit happened
        this.m.makeScale(0.22, Math.max(0.01, hgt), 0.22).setPosition(o.x + Math.cos(a) * r, this.floorY + hgt / 2, o.z + Math.sin(a) * r);
        this.beams.setMatrixAt(k, this.m); this.beams.setColorAt(k, this.tmp.copy(this.base).multiplyScalar((st.closeView ? 0.24 : 0.72) * Math.exp(-0.9 * age))); } }
    this.beams.instanceMatrix.needsUpdate = true; if (this.beams.instanceColor) this.beams.instanceColor.needsUpdate = true;
  }
}

SilverWorld.prototype.preRender = function (r, sc, cam) { this.mirror.render(r, sc, cam); };

// ---------------------------------------------------------------------------------------------- ink
// A drop diffusing through paper. Precompute 16 time slices on first use.
// Fluxes across each pair of cells are equal and opposite. Horizontal fibres
// conduct more rapidly than vertical ones. Deposited pigment stops moving.
let paperAtlas;
function pigmentAtlas() {
  const n=96, count=n*n, stride=4*n;
  if (!paperAtlas) {
    const data=new Uint8Array(count*16), kx=new Float32Array(count), ky=kx.slice(), fixed=kx.slice();
    let a=kx.slice(), b=kx.slice(), seed=187;
    const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
    for(let y=0;y<n;y++) for(let x=0;x<n;x++){
      const i=y*n+x, dx=x-47.5, dy=y-47.5;
      kx[i]=x===n-1?0:0.08+0.15*random();
      ky[i]=y===n-1?0:0.015+0.11*random();
      a[i]=Math.exp(-(dx*dx+dy*dy)/86)*(0.8+0.2*random());
    }
    for(let step=0;step<=450;step++){
      if(step%30===0){
        const f=step/30;
        for(let y=0;y<n;y++)for(let x=0;x<n;x++){
          const i=y*n+x;
          data[(y+(f>>2)*n)*stride+(f%4)*n+x]=Math.round(255*Math.sqrt(Math.min(1,a[i]+fixed[i])));
        }
      }
      for(let i=0;i<count;i++){
        const v=a[i];
        let w=v;
        if(kx[i])w+=kx[i]*(a[i+1]-v);
        if(i>0)w+=kx[i-1]*(a[i-1]-v);
        if(ky[i])w+=ky[i]*(a[i+n]-v);
        if(i>=n)w+=ky[i-n]*(a[i-n]-v);
        const sink=w*0.0012;
        fixed[i]+=sink;b[i]=w-sink;
      }
      const tmp=a;a=b;b=tmp;
    }
    paperAtlas=data;
  }
  const tex=new THREE.DataTexture(paperAtlas,stride,stride,THREE.RedFormat);
  tex.minFilter=tex.magFilter=THREE.LinearFilter;tex.needsUpdate=true;
  return tex;
}
class InkWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef, W = stage.world, A = stage.A, rnd = rng(17), Rm = S.width / 2;
    this.baseY = pathFloor(stage) - 7;
    // ridge meshes: a crest along x, falling away in z; brush texture and mist are in the shader
    // two levels of detail: the near ranges at ~0.75 m a quad (finer than a pixel from where they stand), the far ones,
    // three to five times larger and 170–300 m off, much coarser: the silhouette is the same, the cost a fraction
    const ridge = (seed, nx, nz) => {
      const g = new THREE.PlaneGeometry(90, 44, nx, nz).rotateX(-Math.PI / 2), p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i);
        const ridge = Math.max(0, 1 - Math.pow(Math.abs(z) / 22, 1.5)), prof = 0.35 + 0.65 * fbm(x * 0.035 + seed * 9, seed * 3.1);
        const det = 0.8 + 0.4 * fbm(x * 0.16 + seed, z * 0.16 + seed * 2), y = 26 * ridge * prof * det * (1 - Math.pow(Math.abs(x) / 45, 4));
        p.setY(i, Math.max(0, y)); }
      g.computeVertexNormals(); g.computeBoundingSphere(); return g; };
    const geos = [0, 1, 2, 3].map(seed => ridge(seed, 120, 56)), geosFar = [0, 1, 2, 3].map(seed => ridge(seed, 60, 28));
    this.inkK = { value: 0.85 };   // how loaded the brush is: pale ink in the quiet, dense ink as the feeling deepens (see arc)
    const mkMat = hmax => new THREE.ShaderMaterial({ uniforms: { ...stage.shared, uPaper: { value: new THREE.Color(S.bg) }, uInk: { value: new THREE.Color(S.colA) }, uHmax: { value: hmax }, uInkK: this.inkK },
      vertexShader: /* glsl */`uniform float uHmax; varying vec3 vW; varying float vH; varying vec3 vN; void main() { vH = position.y / uHmax; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}

uniform vec3 uPaper, uInk, uCam; uniform float uTime, uEnergy, uInkK; varying vec3 vW; varying float vH; varying vec3 vN;
${NOISE}
${DUSK_GLSL}
void main() {
  float steep = 1.0 - abs(vN.y);                                     // cun strokes gather on the steep faces
  float dC = length(uCam - vW), farC = smoothstep(50.0, 300.0, dC);
  float brush = fbm(vW.xz * 0.11 + vec2(0.0, vW.y * 0.35)) * 0.6 + fbm(vec2(vW.x * 0.6, vW.y * 1.8)) * 0.4;
  float ink = smoothstep(0.02, 0.75, vH) * (0.45 + 0.55 * brush) + steep * 0.35 * smoothstep(0.1, 0.5, vH);
  // hemp-fibre strokes (披麻皴): long, slightly wavering vertical strokes down the steep faces, dry and broken
  if (farC < 0.93) {                                                  /* fine strokes only where they can still be told apart */
  float around = (vW.x + vW.z) * 0.8 + fbm(vW.xz * 0.15 + vW.y * 0.05) * 4.0;
  float hemp = smoothstep(0.7, 0.92, vnoise(vec2(around * 6.0, vW.y * 0.1))) * smoothstep(0.3, 0.65, vnoise(vec2(around * 1.2, vW.y * 0.6)));
  hemp *= 0.55 + 0.45 * vnoise(vec2(around * 40.0, vW.y * 3.0));                                // dry brush: the stroke breaks up
  ink += hemp * steep * 0.4 * smoothstep(0.12, 0.45, vH);
  // moss dots (苔点) on the gentler tops: short dabs of dense ink
  vec2 dc = vW.xz * 0.9; vec2 di = floor(dc), df = fract(dc) - 0.5; float dh = fract(sin(dot(di, vec2(12.9898, 78.233))) * 43758.5);
  ink += step(0.9, dh) * smoothstep(0.16, 0.05, length(df * vec2(1.0, 1.6))) * smoothstep(0.55, 0.85, abs(vN.y)) * smoothstep(0.5, 0.8, vH) * 0.8;
  }
  // the painter outlines a ridge where the eye grazes it (勾): a dry, broken contour that thins as it fades into mist
  vec3 Nn = normalize(vN), V = normalize(uCam - vW);
  float rim = pow(1.0 - abs(dot(Nn, V)), 4.0) * smoothstep(0.08, 0.35, vH) * (0.55 + 0.45 * smoothstep(0.35, 0.65, fbm(vW.xz * 0.4 + vW.y * 0.3)));
  ink += rim * (.43+.38*fbm(vW.xz*1.6));
  float mist = 1.0 - smoothstep(0.0, 0.51, vH + (fbm(vW.xz * 0.05 + uTime * 0.02) - 0.5) * 0.25);
  float d = length(uCam - vW), far = smoothstep(50.0, 300.0, d);
  float k = clamp(1.24*ink * (1.0 - mist) * (1.0 - 0.85 * far) * uInkK, 0.0, 1.0);
  // at dusk the unpainted paper of a mountain takes the evening light, and the far ranges and the mist dissolve into the
  // glow of the horizon behind them instead of into white
  vec3 hd = normalize(vec3(vW.x - uCam.x, 0.04 * d, vW.z - uCam.z));
  vec3 paper = mix(uPaper, duskSky(hd, uPaper), 0.3 + 0.7 * clamp(max(mist, far) * 1.2, 0.0, 1.0));
  vec4 wash=acousticAt(.0038*length(vW.xz-uEmitter.xz)+.18*(1.-vH));
  float grainInk=vnoise(vec2(vW.x*.21+vW.z*.16,vW.y*1.6));
  float wick=smoothstep(.05,.42,k)*(1.-far)*(.24+.76*grainInk);
  k=clamp(k+wick*(wash.y*.31+wash.w*.12-.11),0.,1.);
  vec2 pulpUV=vec2(dot(vW.xz,vec2(.72,.38)),vW.y)*vec2(1.23,6.);
  float pulp=(vnoise(pulpUV)-.5)*(1.-smoothstep(.19,.91,length(fwidth(pulpUV))));
  k=clamp(k+.32*pulp*k*(1.-k)*(1.-far),0.,1.);
  vec3 col=mix(paper,uInk,k*.92);
  col=mix(col,paper,clamp(.32*mist*(1.-wash.x)+.13*far,0.,.42));
  // 浅绛 (light-colour landscape): a pale ochre wash laid over the mid-tones of the near rock where it faces the light,
  // and the far ranges washed in indigo (花青) — colour stays thin, under the ink, never over it
  float mid = smoothstep(0.12, 0.35, k) * (1.0 - smoothstep(0.5, 0.8, k));
  vec3 Ls = normalize(normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-5) * (0.3 + 0.7 * uDusk) + vec3(-0.4, 0.75, 0.5) * (1.0 - uDusk) + vec3(0.0, 0.45, 0.0));
  float lit = smoothstep(-0.1, 0.7, dot(Nn, Ls));
  col = mix(col, col * vec3(1.07, 0.93, 0.76), mid * lit * (1.0 - far) * 0.75 * (0.6 + 0.4 * fbm(vW.xz * 0.07)));
  col = mix(col, mix(paper, vec3(0.33, 0.41, 0.48), clamp(k * 1.4, 0.0, 1.0)), far * 0.55 * smoothstep(0.02, 0.2, k) * (1.0 - 0.5 * uDusk));
  float sface = smoothstep(0.0, 0.6, dot(Nn, normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-5)));
  col *= mix(vec3(1.0), lin3(vec3(1.06, 0.93, 0.84)), clamp(rim * 1.5 + 0.3 * lit, 0.0, 1.0) * sface * uDusk * (1.0 - far));   // the edges facing the low sun catch it
  col *= mix(paperTex(), 1.0, k * 0.7);                                                                  /* the paper shows through the washes, less under dense ink */
  gl_FragColor = vec4(col, 1.0);
}` });
    const mat = mkMat(26), kmat = mkMat(68);
    // karst peaks (as round Guilin): clusters of steep pillars with rounded tops, each its own height, with faint strata
    const karst = [0, 1, 2].map(seed => {
      const g = new THREE.PlaneGeometry(100, 100, 132, 132).rotateX(-Math.PI / 2), p = g.attributes.position, kr = rng(300 + seed), pk = [];
      const n = 4 + Math.floor(kr() * 4); for (let k = 0; k < n; k++) pk.push([(kr() - 0.5) * 60, (kr() - 0.5) * 60, 9 + 12 * kr(), 28 + 40 * kr()]);
      for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); let y = 0;
        for (const [px, pz, r, h] of pk) { const f = Math.max(0, 1 - Math.hypot(x - px, z - pz) / (r * (0.85 + 0.3 * fbm(x * 0.05 + seed, z * 0.05)))); y = Math.max(y, h * (1 - Math.pow(1 - f, 4))); }   // near-vertical flanks, a rounded crown
        y *= 0.88 + 0.24 * fbm(x * 0.09 + seed * 5, z * 0.09); y += Math.sin(y * 0.9 + fbm(x * 0.1, z * 0.1) * 3) * 0.35 * Math.min(1, y / 6);   // strata
        p.setY(i, y); }
      g.computeVertexNormals();
      // pine sites: high, fairly level ground near the summits
      const nm = g.attributes.normal, sites = []; g.computeBoundingSphere(); for (let i = 0; i < p.count; i += 3) if (p.getY(i) > 22 && nm.getY(i) > 0.55) sites.push(new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)));
      for (let i = sites.length - 1; i > 0; i--) { const j = Math.floor(kr() * (i + 1)); [sites[i], sites[j]] = [sites[j], sites[i]]; }
      return { g, sites: sites.slice(0, 16) }; });
    // an ink pine: a leaning, bent trunk and flat layered pads of needles, as painters draw them
    const pine = (() => { const parts = [], pr = rng(77);
      const trunk = new THREE.CylinderGeometry(0.12, 0.28, 5, 6, 6); const tp = trunk.attributes.position;
      for (let i = 0; i < tp.count; i++) { const y = tp.getY(i) + 2.5; tp.setX(i, tp.getX(i) + 0.5 * Math.sin(y * 0.7)); tp.setY(i, y); }
      trunk.computeVertexNormals(); parts.push([trunk, 0]);
      for (let k = 0; k < 4; k++) { const pad = new THREE.SphereGeometry(1, 10, 6); pad.scale(1.8 - 0.3 * k + pr(), 0.35, 1.2 + 0.6 * pr()); pad.translate((pr() - 0.5) * 1.6 + 0.5 * Math.sin((2.2 + k) * 0.7), 2.2 + k * 0.85, (pr() - 0.5) * 1.2); parts.push([pad, 1]); }
      return mergeParts(parts); })();
    const pineMat = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, uPaper: { value: new THREE.Color(S.bg) }, uInk: { value: new THREE.Color(S.colA) }, uInkK: this.inkK },
      vertexShader: /* glsl */`attribute vec2 aQ; varying vec3 vW, vN; varying float vK; void main() { vK = aQ.x; mat4 M = modelMatrix * instanceMatrix; vN = normalize(mat3(M) * normal); vec4 w = M * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uPaper, uInk, uCam; uniform float uInkK; varying vec3 vW, vN; varying float vK;
${NOISE}
void main() { float d = length(uCam - vW), dry = fbm(vW.xz * 2.5 + vW.y * 1.5);
  float k = vK < 0.5 ? 0.92 : (0.78 + 0.22 * smoothstep(0.3, 0.7, dry)) * (0.85 + 0.15 * smoothstep(-0.2, 0.6, vN.y));   // needle pads: broken, darker on top
  k *= (1.0 - 0.7 * smoothstep(120.0, 420.0, d)) * mix(1.0, uInkK, 0.6);
  vec3 col = mix(uPaper, uInk, clamp(k, 0.0, 1.0) * 0.95);
  if (vK > 0.5) col = mix(col, col * vec3(0.8, 1.02, 0.98), 0.6);   /* needle pads take a thin wash of 花青 green */
  gl_FragColor = vec4(col, 1.0); }` });
    const T = A.duration, N = 30; this.peaks = [];
    for (let i = 0; i < N + 12; i++) {
      const far = i >= N, isK = !far && i % 2 === 0, kk = karst[i % 3], m = new THREE.Mesh(isK ? kk.g : (far ? geosFar : geos)[i % 4], isK ? kmat : mat); let ok = false, sc = 1, fr = null;
      for (let tries = 0; tries < 24 && !ok; tries++) {
        const t = far ? rnd() * T : ((i + rnd()) / N) * T, side = rnd() < 0.5 ? -1 : 1; fr = stage.frameAt(t);
        sc = far ? 3 + 2.5 * rnd() : isK ? 0.7 + 0.7 * rnd() : 0.8 + 1.2 * rnd();
        const lat = far ? 170 + 130 * rnd() : isK ? Rm + 50 * sc + 35 + 50 * rnd() : Rm + 34 * sc + 30 + 40 * rnd();
        m.position.copy(fr.p).addScaledVector(fr.bin, side * lat).addScaledVector(fr.tan, (rnd() - 0.5) * 20);
        ok = clearOfPath(stage, m.position, (isK ? 50 : 45) * sc * 0.75 + 34);
      }
      if (!ok) continue;
      m.position.y = this.baseY - (far ? 10 : 0);
      m.rotation.y = Math.atan2(fr.tan.x, fr.tan.z) + Math.PI / 2 + (rnd() - 0.5) * 0.6; m.scale.set(sc, sc * (0.8 + 0.5 * rnd()), sc);
      m.frustumCulled = true; m.renderOrder = -6; W.add(m);   /* culled when out of view (most of them, most of the time) */
      if (!far) this.peaks.push({ m, sy: m.scale.y, tt: null });
      (this.hills || (this.hills = [])).push({ m, r: isK ? 48 : 40, h: isK ? 62 : 25, sy0: m.scale.y, near: !far, low: 0 });   /* a rough dome per mountain, for the cranes to fly around */
      if (isK && kk.sites.length) { const pm = new THREE.InstancedMesh(pine, pineMat, kk.sites.length), M4 = new THREE.Matrix4(), Q4 = new THREE.Quaternion();
        kk.sites.forEach((s, j) => { const ps = (0.9 + 0.8 * rnd()) / sc; Q4.setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.3, rnd() * 6.3, (rnd() - 0.5) * 0.3)); pm.setMatrixAt(j, M4.compose(s.clone().setY(s.y - 0.3), Q4, new THREE.Vector3(ps, ps * sc / m.scale.y, ps))); });
        pm.computeBoundingSphere(); pm.frustumCulled = true; pm.renderOrder = -6; m.add(pm); }
    }
    for (const pk of this.peaks) pk.tt = nearestTime(stage, pk.m.position);
    // red-crowned cranes (丹顶鹤). They are not always there: now and then a flight of them passes — across the
    // valley in front, as a high skein far off, or low over the camera from behind — and flies on out of the picture.
    // Real size (span ≈ 2.5 m), real speed (12–15 m/s), real wingbeat (≈ 2 Hz; downstroke 56 % of the cycle, and on
    // the upstroke the wrist folds the hand back); each follower chases its place in the V with lag, banks into its
    // turns, and the beat travels down the line. Drawn as ink: white plumage with a brush contour, black neck and
    // black secondaries/tertials, white primaries, the vermilion crown
    this.NCR = 13; const crB = craneBodyGeometry(), crW = craneWingGeometry();
    this.crFl = new Float32Array(this.NCR * 4);
    crW.setAttribute('aFl', new THREE.InstancedBufferAttribute(this.crFl, 4).setUsage(THREE.DynamicDrawUsage));
    const crU = { ...stage.shared, uPaper: { value: new THREE.Color(S.bg) }, uInk: { value: new THREE.Color(S.colA) }, uRed: { value: new THREE.Color(0xb2432c) }, uFogC: { value: new THREE.Vector2(170, 560) } };
    const CR_FRAG_HEAD = /* glsl */`uniform vec3 uPaper, uInk, uRed, uCam; uniform vec2 uFogC; uniform float uDusk; uniform vec3 uSunDir;
${NOISE}
vec3 inkCol(float k, vec3 W) {
  // against the low sun a bird is seen by the light behind it: the white plumage goes dark, a silhouette on the glow
  float bl = smoothstep(0.9, 0.995, dot(normalize(W - uCam), uSunDir)) * uDusk; if (k >= 0.0) k = mix(k, 0.92, bl);
  vec3 c = k < 0.0 ? mix(uPaper, uRed, 0.9) : mix(uPaper, uInk, clamp(k, 0.0, 1.0)); return mix(c, uPaper, 0.7 * smoothstep(uFogC.x, uFogC.y, length(uCam - W))); }`;
    this.craneBody = new THREE.InstancedMesh(crB, new THREE.ShaderMaterial({ uniforms: crU,
      vertexShader: /* glsl */`attribute vec2 aQ; varying vec3 vW, vN, vL, vLN; varying float vK;
void main() { vK = aQ.x; vL = position; vLN = normal; mat4 M = modelMatrix * instanceMatrix; vN = normalize(mat3(M) * normal); vec4 w = M * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: CR_FRAG_HEAD + /* glsl */`
varying vec3 vW, vN, vL, vLN; varying float vK;
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW); float white = 1.0, k;
  float under = smoothstep(0.25, -0.75, N.y);                                       // a grey wash in the shadowed underside
  if (vK > 4.5) { float nape = smoothstep(0.25, 0.6, vLN.y) * smoothstep(1.2, 1.05, vL.z);   // black neck, white stripe down the nape
    k = mix(0.86 + 0.08 * vnoise(vL.zy * 40.0), 0.08 + 0.14 * under, nape); white = nape; }
  else if (vK > 2.5) { k = 0.42 - 0.15 * smoothstep(1.3, 1.5, vL.z); white = 0.0; }         // horn-coloured bill, paler toward the tip
  else if (vK > 1.5) k = -1.0;
  else if (vK > 0.5) { k = 0.88; white = 0.0; }
  else k = 0.05 + 0.18 * under + 0.05 * vnoise(vL.zx * 30.0);
  float rim = pow(1.0 - abs(dot(N, V)), 3.0) * (0.5 + 0.5 * smoothstep(0.3, 0.7, fbm(vL.zy * 9.0)));
  gl_FragColor = vec4(inkCol(k < 0.0 ? k : k + rim * 0.65 * white, vW), 1.0);
}` }), this.NCR);
    this.craneWing = new THREE.InstancedMesh(crW, new THREE.ShaderMaterial({ uniforms: crU, side: THREE.DoubleSide,
      vertexShader: /* glsl */`
attribute vec4 aJ; attribute vec2 aC; attribute vec4 aFl; varying vec3 vW, vN; varying vec2 vC; varying float vKind, vIdx;
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }    // lifts the span (x) toward up
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }    // sweeps the span back (−z)
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }    // pitches the leading edge down
void main() {
  vC = aC; vKind = aJ.z; vIdx = aJ.w;
  float ph = fract(aFl.x), A = aFl.y, gl = aFl.z, flap = A * (1.0 - gl);
  // one wingbeat: a powerful downstroke (56 % of the cycle) and a quicker, folded upstroke
  float dn = clamp(ph / 0.56, 0.0, 1.0), up = clamp((ph - 0.56) / 0.44, 0.0, 1.0), isUp = step(0.56, ph);
  float e = mix(1.0 - 2.0 * (0.5 - 0.5 * cos(3.14159 * dn)), -1.0 + 2.0 * (0.5 - 0.5 * cos(3.14159 * up)), isUp);   // +1 top … −1 bottom
  float fold = isUp * sin(3.14159 * up) * flap;
  float thS = mix(0.1, 0.18 + 0.72 * e, flap);                                   // shoulder elevation (glide: a shallow dihedral)
  float thH = flap * 0.42 * sin(6.2832 * ph + 1.2) - 0.08 * gl;                  // the hand lags the arm, so the tip whips
  float swA = 0.22 * fold + 0.06 * gl, swH = 0.95 * fold + 0.18 * gl;            // the wrist folds the hand back on the upstroke
  float tw = flap * (0.22 * (1.0 - isUp) * sin(3.14159 * dn) - 0.12 * isUp * sin(3.14159 * up));   // feathers pitch down on the downstroke
  vec3 S0 = vec3(0.14, 0.0, 0.05), W0 = vec3(0.9, 0.0, 0.03), p = position, n = normal;
  mat3 Rh = rotY(swH) * rotZ(thH); vec3 ph_ = W0 + Rh * (p - W0);
  vec3 q = mix(p, ph_, aJ.x), nq = mix(n, Rh * n, aJ.x);
  mat3 Ra = rotY(swA) * rotZ(thS) * rotX(tw);
  q = S0 + Ra * (q - S0); nq = Ra * nq;
  q.x *= aJ.y; nq.x *= aJ.y;
  mat4 M = modelMatrix * instanceMatrix; vN = normalize(mat3(M) * nq);
  vec4 w = M * vec4(q, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
}`,
      fragmentShader: CR_FRAG_HEAD + /* glsl */`
varying vec3 vW, vN; varying vec2 vC; varying float vKind, vIdx;
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW); if (dot(N, V) < 0.0) N = -N;
  float under = smoothstep(0.3, -0.7, N.y), k, line = 0.0;
  if (vKind < 0.5) {                     // coverts: rows of small rounded feathers, a contour on the leading edge
    float row = vC.y * 4.0 + 0.12 * sin(vC.x * 70.0 + floor(vC.y * 4.0) * 2.0), sc = abs(fract(row) - 0.5);
    line = smoothstep(0.4, 0.5, sc) * 0.22 * (0.6 + 0.4 * vnoise(vC * vec2(80.0, 8.0)));
    line += (1.0 - smoothstep(0.0, 0.07 + fwidth(vC.y) * 1.5, vC.y)) * (0.7 - 0.35 * vC.x);
    k = 0.05 + 0.08 * vC.y + 0.16 * under + line;
  } else {                               // a flight feather: tapering vane, rounded tip, the shaft
    float x = vC.x - 0.5, t = vC.y, hw = 0.5 * (1.0 - 0.3 * t) * sqrt(max(0.0, 1.0 - ((max(0.0, (t - 0.72) / 0.28)) * (max(0.0, (t - 0.72) / 0.28)))));
    if (abs(x) > hw) discard;
    float edge = smoothstep(hw - 0.14 - fwidth(x) * 1.5, hw, abs(x)), shaft = 1.0 - smoothstep(0.0, 0.025 + fwidth(x), abs(x - 0.06 * (1.0 - t)));
    if (vKind < 1.5) k = 0.86 + 0.06 * vnoise(vec2(x * 30.0, t * 40.0 + vIdx * 9.0)) - 0.12 * edge * t;              // black; only the free tips show their edges
    else k = 0.05 + 0.08 * t + 0.16 * under + edge * smoothstep(0.35, 0.8, t) * 0.5 + shaft * 0.16 * (1.0 - t);   // white; the outline only where the tips part
  }
  gl_FragColor = vec4(inkCol(k, vW), 1.0);
}` }), this.NCR);
    for (const m of [this.craneBody, this.craneWing]) { m.frustumCulled = false; m.renderOrder = 18; m.count = 0; W.add(m); }
    // when flights come: a deterministic schedule, about one every 20–36 s
    { const rs = rng(91); this.crSched = []; for (let tt = 8 + 10 * rs(); tt < A.duration - 6; tt += 20 + 16 * rs()) this.crSched.push(tt); }
    this.crSoloT = A.duration * (0.58 + 0.1 * rng(5)()); this.crSched = this.crSched.filter(x => x < this.crSoloT - 14 || x > this.crSoloT + 24);
    this.crFlight = null; this.crNext = 0; this.crLastT = null; this.lastHit = -99;
    this._crM = new THREE.Matrix4(); this._crQ = new THREE.Quaternion(); this._crR = new THREE.Quaternion();
    // drifting mist, thinner when the music swells
    this.mistU = { ...stage.shared, uPaper: { value: new THREE.Color(S.bg) }, uDens: { value: 0.5 }, uStageP: { value: new THREE.Vector3(0, -1e4, 0) } };
    this.mists = [2, 7.5].map((h, i) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, transparent: true, depthWrite: false,
      uniforms: { ...this.mistU, uLayer: { value: i } }, fragmentShader: /* glsl */`
uniform vec3 uPaper, uCam, uStageP; uniform float uTime, uDens, uLayer; varying vec3 vW;
${NOISE}
${DUSK_GLSL}
void main() { float n = fbm(vW.xz * (0.012 + 0.008 * uLayer) + vec2(uTime * 0.015, uTime * 0.006 * (uLayer + 1.0)));
  float d = length(uCam.xz - vW.xz), a = smoothstep(0.42, 0.85, n) * uDens * (1.0 - smoothstep(120.0, 420.0, d)) * smoothstep(6.0, 30.0, d);
  // the mist parts round the stage and along the eye's line to it: it lies over the far river, never over the membrane
  vec2 cs = uStageP.xz - uCam.xz, cw = vW.xz - uCam.xz; float tl = clamp(dot(cw, cs) / max(dot(cs, cs), 1e-3), 0.0, 1.0);
  float lane = length(cw - cs * tl), dS = length(vW.xz - uStageP.xz);
  a *= smoothstep(18.0, 42.0, dS) * mix(1.0, smoothstep(10.0, 26.0, lane), step(0.0, 1.0 - tl) * (1.0 - step(1.0, tl)));
  if (a < 0.01) discard; vec3 hd = normalize(vec3(vW.x - uCam.x, 0.02 * d, vW.z - uCam.z)); gl_FragColor = vec4(duskSky(hd, uPaper) * paperTex(), a); }` }));
      m.scale.set(1000, 1, 1000); m.position.y = this.baseY + h; m.frustumCulled = false; m.renderOrder = 15 + i; W.add(m); return m; });
    // the river at dusk (秋水共长天一色): a mirror of the evening sky, tilted by slow swells and fine wind ripples, so the
    // glow, the clouds and the sun's broken vermilion path lie on the water; near the camera you look down into it
    // (Fresnel), far off it is only sky. A few broken ink ripple strokes, each boat's V wake, and its lantern drawn
    // out into a long trembling streak, as lights on water are
    this.waterU = { ...stage.shared, uInk: { value: new THREE.Color(S.colA) }, uPaper: { value: new THREE.Color(S.bg) }, uDir: { value: new THREE.Vector2(1, 0) },
      uBoat: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 1, 0)) }, uLamp: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, -1e4, 0, 0)) } };
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, transparent: true, depthWrite: false, uniforms: this.waterU,
      fragmentShader: /* glsl */`uniform vec3 uInk, uPaper, uCam; uniform vec2 uDir; uniform float uTime; uniform vec4 uBoat[6], uLamp[6]; varying vec3 vW;
${NOISE}
${DUSK_GLSL}
void main() {
  vec2 p = vW.xz, dr = normalize(uDir), nr = vec2(-dr.y, dr.x); float along = dot(p, dr), across = dot(p, nr), d = length(uCam.xz - p);
  vec2 g = (vec2(fbm(p * 0.05 + uTime * 0.04), fbm(p * 0.05 + 7.3 - uTime * 0.035)) - 0.5) * 0.09
         + (vec2(vnoise(p * vec2(0.4, 1.6) + uTime * 0.5), vnoise(p * vec2(1.6, 0.4) + 3.1 - uTime * 0.45)) - 0.5) * 0.05 * (1.0 - smoothstep(30.0, 160.0, d));
  float wake = 0.0;
  for (int i = 0; i < 6; i++) { if (uBoat[i].w <= 0.0) continue;
    vec2 q = p - uBoat[i].xy, bd = vec2(cos(uBoat[i].z), sin(uBoat[i].z)); float a = -dot(q, bd), b = dot(q, vec2(-bd.y, bd.x));
    if (a > -1.0 && a < 40.0) { float arm = abs(b) - max(a, 0.0) * 0.354, w = exp(-arm * arm / (0.12 + 0.03 * a)) * exp(-max(a, 0.0) / 13.0) * step(0.0, a);
      w += exp(-b * b / 0.5) * exp(-max(a, 0.0) / 3.5) * step(0.0, a) * 0.6;              // churned water straight behind the oar
      wake += w; g += normalize(vec2(b, 0.3) + 1e-4) * w * 0.05 * sin(a * 3.0 - uTime * 4.0); } }
  vec3 N = normalize(vec3(g.x, 1.0, g.y)), V = normalize(vW - uCam), R = reflect(V, N); R.y = max(R.y, 0.002);
  float fres = 0.3 + 0.7 * pow(1.0 - max(-V.y, 0.0), 5.0);
  vec3 col = mix(uPaper * 0.9, duskSky(R, uPaper), fres);
  float sg = pow(max(dot(R, uSunDir), 0.0), 140.0) * smoothstep(0.4, 0.7, vnoise(vec2(along * 0.4, across * 2.5) + uTime * 0.3));   // the sun's path, in broken strokes
  col = mix(col, lin3(vec3(0.92, 0.42, 0.24)), clamp(sg * 1.3, 0.0, 0.85) * uDusk);   /* on paper the sun's path is a wash of colour, not added light */
  float v = across * 0.55 + fbm(p * 0.03) * 5.0 + sin(along * 0.08 + uTime * 0.3) * 0.6;
  float ln = smoothstep(0.85, 1.0, 1.0 - abs(fract(v) - 0.5) * 2.0 * (1.0 + fwidth(v) * 6.0));
  float breaks = smoothstep(0.55, 0.75, vnoise(vec2(along * 0.06, floor(v) * 7.3))) * smoothstep(0.45, 0.7, fbm(p * 0.012 + 3.0));
  col = mix(col, uInk, ln * breaks * 0.22 * (1.0 - smoothstep(60.0, 220.0, d)) * smoothstep(8.0, 25.0, d) + min(wake, 1.0) * 0.22);
  for (int i = 0; i < 6; i++) { if (uBoat[i].w <= 0.0) continue;    // each boat's dark reflection, drawn out toward the eye and broken by ripples
    vec2 q = p - uBoat[i].xy, dc = normalize(uCam.xz - uBoat[i].xy + 1e-4); float al = dot(q, dc), lt = abs(q.x * dc.y - q.y * dc.x);
    vec2 bd = vec2(cos(uBoat[i].z), sin(uBoat[i].z)); float hw = 3.9 * abs(bd.x * dc.y - bd.y * dc.x) + 0.8;
    col = mix(col, uInk, 0.3 * smoothstep(hw, hw * 0.6, lt) * exp(-max(al, 0.0) / 2.2) * step(-0.8, al) * (0.6 + 0.4 * vnoise(vec2(al * 3.0 - uTime, lt * 2.0)))); }
  for (int i = 0; i < 6; i++) { if (uLamp[i].w <= 0.0) continue;
    vec2 q = p - uLamp[i].xz, dc = normalize(uCam.xz - uLamp[i].xz + 1e-4); float al = dot(q, dc), lt = abs(q.x * dc.y - q.y * dc.x);
    float sh = 0.55 + 0.45 * vnoise(vec2(al * 2.5 - uTime * 1.8, lt * 6.0));
    col = mix(col, lin3(vec3(0.9, 0.36, 0.16)), clamp(uLamp[i].w * exp(-lt * lt / (0.05 + 0.004 * max(al, 0.0))) * exp(-max(al, 0.0) / 5.0) * step(-0.5, al) * sh, 0.0, 0.8)); }
  col *= paperTex();
  gl_FragColor = vec4(col, 1.0 - smoothstep(600.0, 780.0, d));
}` }));
    this.water.scale.set(1600, 1, 1600); this.water.position.y = this.baseY + 0.4; this.water.frustumCulled = false; this.water.renderOrder = -5; W.add(this.water);
    // 渔舟唱晚: covered fishing boats (乌篷船) rowing slowly home. A boatman sculls at the stern (摇橹) — one stroke every two
    // beats of the piece — and a paper lantern at the bow is lit as the light goes
    const boatMat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { ...stage.shared, uPaper: { value: new THREE.Color(S.bg) }, uInk: { value: new THREE.Color(S.colA) } },
      vertexShader: /* glsl */`attribute vec2 aQ; varying vec3 vW, vN; varying float vK; void main() { vK = aQ.x; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uPaper, uInk, uCam; uniform float uTime; varying vec3 vW, vN; varying float vK;
${NOISE}
${DUSK_GLSL}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); float rim = pow(1.0 - abs(dot(N, V)), 3.0);
  float k = vK > 1.5 ? 0.88 - 0.1 * smoothstep(0.6, 0.9, abs(fract(vW.y * 9.0 + vnoise(vW.xz * 3.0)) - 0.5) * 2.0) : vK > 0.5 ? 0.62 + 0.2 * fbm(vW.xz * 3.0 + vW.y) + rim * 0.3 : 0.86;   // canopy / weathered hull / figure and oar
  vec3 col = mix(uPaper, uInk, clamp(k, 0.0, 1.0));
  col *= mix(vec3(1.0), lin3(vec3(1.08, 0.9, 0.78)), smoothstep(0.2, 0.8, dot(N, normalize(vec3(uSunDir.x, 0.3, uSunDir.z)))) * uDusk * 0.8);
  float far = smoothstep(120.0, 400.0, length(uCam - vW)); col = mix(col, duskSky(normalize(vec3(vW.x - uCam.x, 0.02 * length(uCam - vW), vW.z - uCam.z)), uPaper), far * 0.8);
  gl_FragColor = vec4(col, 1.0); }` });
    const boatG = (() => { const hull = new THREE.CylinderGeometry(0.6, 0.6, 6, 14, 1, true, Math.PI, Math.PI).rotateZ(Math.PI / 2).scale(1, 0.75, 1);   /* the lower half: a hull */
      const p = hull.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), k = 1 - Math.pow(Math.abs(x) / 3, 2.2) * 0.85; p.setZ(i, p.getZ(i) * k); p.setY(i, p.getY(i) * (0.6 + 0.4 * k) + 0.3 * Math.pow(Math.abs(x) / 3, 2)); }
      hull.computeVertexNormals();
      const canopy = new THREE.CylinderGeometry(0.62, 0.62, 2.4, 14, 1, true, 0, Math.PI).rotateZ(Math.PI / 2).translate(-0.1, 0.15, 0);   // the arched bamboo mat roof
      return mergeParts([[hull, 1], [new THREE.BoxGeometry(5.2, 0.05, 0.9).translate(0, 0.12, 0), 1], [canopy, 2],
        [new THREE.CylinderGeometry(0.03, 0.03, 1.7, 5).translate(2.5, 0.95, 0), 0]]); })();
    const figG = mergeParts([[new THREE.CylinderGeometry(0.12, 0.22, 0.95, 7).translate(0, 0.6, 0), 0], [new THREE.SphereGeometry(0.11, 8, 6).translate(0.04, 1.15, 0), 0], [new THREE.ConeGeometry(0.42, 0.22, 12).translate(0.04, 1.3, 0), 0]]);
    const oarG = mergeParts([[new THREE.CylinderGeometry(0.03, 0.035, 3.4, 5).translate(0, -1.7, 0).rotateZ(-1.05), 0], [new THREE.BoxGeometry(0.06, 0.6, 0.18).translate(0, -3.1, 0).rotateZ(-1.05), 0]]);
    const lampMat = new THREE.ShaderMaterial({ uniforms: { uI: { value: 0 } }, transparent: true, depthWrite: false,
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float uI; varying vec2 vUv; void main() { vec2 q = (vUv - 0.5) * 2.0; float r = length(q * vec2(1.25, 1.0)), body = smoothstep(0.34, 0.28, r), core = smoothstep(0.2, 0.05, length(q)), halo = exp(-r * r * 6.0) * 0.35;
        if (r > 1.0 || uI <= 0.0) discard; vec3 c = mix(vec3(0.62, 0.1, 0.05), vec3(1.0, 0.78, 0.45), core);   /* a vermilion paper lantern, lit from inside */
        gl_FragColor = vec4(c, max(body, halo) * uI); }` });
    this.boats = []; const nb = 6;
    for (let i = 0; i < nb; i++) { const t = (i + 0.5) / nb * T, fr = stage.frameAt(t), side = rnd() < 0.5 ? -1 : 1, p = fr.p.clone().addScaledVector(fr.bin, side * (Rm + 22 + 36 * rnd())); p.y = this.baseY + 0.45;
      if (!clearOfPath(stage, p, Rm + 14)) continue;
      const dir = fr.tan.clone().setY(0).normalize().multiplyScalar(rnd() < 0.5 ? 1 : -1).applyAxisAngle(new THREE.Vector3(0, 1, 0), (rnd() - 0.5) * 0.5);
      const b = new THREE.Group(), hull = new THREE.Mesh(boatG, boatMat), fig = new THREE.Mesh(figG, boatMat), oar = new THREE.Mesh(oarG, boatMat);
      fig.position.set(-2.35, 0.1, 0); oar.position.set(-2.4, 1.05, 0.05); hull.add(fig); hull.add(oar);
      const lamp = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.8), lampMat.clone()); lamp.renderOrder = 19; lamp.frustumCulled = false;
      b.add(hull); b.scale.setScalar(1.3); W.add(b); W.add(lamp);
      for (const m of [hull, fig, oar]) { m.frustumCulled = false; m.renderOrder = -5; }
      this.boats.push({ b, hull, fig, oar, lamp, p0: p.clone(), dir, sp: 0.9 + 0.6 * rnd(), ph: rnd() * 6.3, tm: t }); }   /* at its own moment the boat is where it was placed, beside the passing stage */
    // the setting sun: lower and deeper red as the piece goes on, behind the bands of evening cloud
    this.sun = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.ShaderMaterial({ transparent: true, depthWrite: false,
      uniforms: { ...stage.shared, uA: { value: new THREE.Color(0xc0472c) }, uB: { value: new THREE.Color(0xa52c1c) } }, vertexShader: WORLD_VERT,
      fragmentShader: /* glsl */`uniform vec3 uA, uB, uCam; uniform float uTime; varying vec2 vUv; varying vec3 vW;
${NOISE}
${DUSK_GLSL}
void main() { float r = length(vUv - 0.5) * 2.0; if (r > 1.0) discard;
  vec3 c = mix(uA, uB, uDusk) * (1.0 + 0.12 * (1.0 - r * r));
  float cl = duskCloud(normalize(vW - uCam)); c = mix(c, lin3(vec3(0.66, 0.36, 0.36)), cl * 0.75);
  gl_FragColor = vec4(c, smoothstep(1.0, 0.95, r) * 0.88); }` }));
    this.sun.frustumCulled = false; this.sun.renderOrder = -8; W.add(this.sun);
    // splashes: a strong hit lands on the scroll like a drop of ink. It spreads at once with the impact, keeps creeping
    // outward as it soaks in (diffusion, r ∝ √t), the ink is carried to the edge and dries there darker (the
    // coffee-ring effect), satellite drops are flung out past the rim, and the blot stays where the hit landed,
    // paling as it dries, while the stage moves on
    const stain = pigmentAtlas();
    this.splashes = Array.from({ length: 8 }, (_, i) => {
      const u = { uStain: { value: stain }, uTime: stage.shared.uTime, uT0: { value: -99 }, uS: { value: 0 }, uSeed: { value: i * 7.31 }, uInk: { value: new THREE.Color(S.colA) }, uDry: { value: new THREE.Color(S.colB) },
        uCam: stage.shared.uCam, uFogC: { value: new THREE.Vector2(S.fog[1] * 1.5, S.fog[2] * 1.3) } };
      const m = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 4.2).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false,
        vertexShader: WORLD_VERT, fragmentShader: /* glsl */`
uniform sampler2D uStain;
float absorb(vec2 xy,float frame){
  vec2 ij=vec2(mod(frame,4.0),floor(frame/4.0));
  return texture2D(uStain,(96.0*ij+0.5+95.0*clamp(xy,0.0,1.0))/384.0).r;
}
uniform float uTime, uT0, uS, uSeed; uniform vec3 uInk, uDry, uCam; uniform vec2 uFogC; varying vec2 vUv; varying vec3 vW;
${NOISE}
void main() {
  float age = uTime - uT0; if (age < 0.0 || age > 14.0 || uS <= 0.0) discard;
  vec2 q = (vUv * 2.0 - 1.0) * 2.1;                                   /* room round the blot for its lobes and spatter: never cut square */ float ang = atan(q.y, q.x + 1e-5), grow = 1.0 - exp(-age * 9.0);
  float Rn = min(0.62, (0.27 + 0.13 * uS) * grow + 0.05 * sqrt(age));               // impact spread, then diffusion
  float lobes = fbm(vec2(cos(ang), sin(ang)) * 1.6 + uSeed), fingers = pow(vnoise(vec2(ang * 4.77 + uSeed * 3.0, uSeed)), 3.0);
  float edgeR = Rn * (0.72 + 0.5 * lobes + 0.55 * fingers * grow);
  // the edge as ink on xuan paper really ends: sharp to the pixel, but frayed — it creeps out along the fibres in fine hairs
  float fib = pow(vnoise(vec2(ang * 90.0 + uSeed, length(q) * 6.0)), 6.0) * 0.022 * grow + (fbm(q * 9.0 + uSeed) - 0.5) * 0.045 + (vnoise(q * 40.0 + uSeed) - 0.5) * 0.012;
  float d = length(q) - fib;
  float ew = max(fwidth(d) * 1.2, 0.004);
  float body = 1.0-smoothstep(edgeR-ew,edgeR,d);
  float rim = body * smoothstep(edgeR - 0.035, edgeR - 0.006, d);                     // the ink carried to the edge dries darker there
  // 墨分五色: dense where the drop struck and in the pooled lobes, paler where it thinned as it spread
  float tone = 0.32 + 0.5 * smoothstep(0.35, 0.75, fbm(q * 2.6 + uSeed * 2.0)) + 0.3 * (1.0 - smoothstep(0.0, edgeR * 0.55, d)) * (1.0 - 0.6 * smoothstep(0.5, 3.0, age));
  // spatter: a few fine streaks thrown out along the line of the impact, each a short tapered dash pointing away (never round dots)
  float cells = 38.0, k = floor((ang / 6.2832 + 0.5) * cells), h = fract(sin(k * 12.9898 + uSeed * 78.233) * 43758.5453);
  float ac = ((k + 0.5) / cells - 0.5) * 6.2832; vec2 dir = vec2(cos(ac), sin(ac)), nrm = vec2(-dir.y, dir.x);
  float rd = edgeR * (1.1 + 0.7 * fract(h * 7.13)) * grow, len = (0.03 + 0.07 * fract(h * 3.71)) * (0.6 + 0.6 * uS) * grow;
  float along = dot(q, dir) - rd, across = abs(dot(q, nrm)), taper = clamp(1.0 - along / max(len,0.0001), 0.0, 1.0), wd = 0.006 * (0.4 + taper) + fwidth(across) * 0.7;
  float drop = step(0.84, h) * step(0.0, along) * step(along, len) * (1.0-smoothstep(wd*0.4,wd,across));
  float dry = smoothstep(0.8, 8.0, age), fade = 1.0 - smoothstep(9.0, 14.0, age);
  float frame=15.0*(1.0-exp(-0.52*age));
  vec2 uv=0.5+q*(0.38/(0.42+0.58*grow))*(1.15-0.25*uS)+vec2(fib,0.05*(lobes-0.5));
  float stain=mix(absorb(uv,floor(frame)),absorb(uv,min(15.0,floor(frame)+1.0)),fract(frame));
  stain *= grow*(1.0-smoothstep(0.39,0.5,max(abs(uv.x-0.5),abs(uv.y-0.5))));
  float a = (body * (0.29 * tone + 0.36 * rim) + 0.72 * drop + 0.46*stain) * (0.55 + 0.45 * uS) * (1.0 - 0.45 * dry) * fade;
  a *= 1.0 - smoothstep(uFogC.x, uFogC.y, length(uCam - vW));
  if (a < 0.01) discard;
  gl_FragColor = vec4(mix(uInk, uDry, 0.65 * dry), min(a, 0.92));
}` }));
      m.frustumCulled = false; m.renderOrder = -2; m.visible = false; W.add(m); return m; });
    this.splashIdx = 0; this.lastSplash = -99;
    this.buildPlume(stage);
    this.c = null;
  }
  // 墨入清水: at a drop a drop of ink falls into the sky-water and blooms. A falling drop rolls up into a vortex ring
  // that sinks and widens while it slows (its impulse is shared with more and more water); its core keeps turning;
  // after about two seconds the ring goes unstable (Widnall instability) and breaks into lobes, each of which sinks
  // on as a smaller ring of its own — the cascade that gives ink in water its branching, hanging plumes. Ink is
  // not light: the particles darken the paper (normal blending), and spread and pale as they diffuse.
  // the song's arc (Stage.updateArc): the brush is loaded as the feeling deepens — pale, watery ink in the quiet
  // passages and the opening, dense ink at the height of it, and a little darker as the piece goes on
  arc(t, a) { const want = 0.7 + 0.42 * a.e + 0.1 * a.p; this.inkK.value += (want - this.inkK.value) * 0.05; }
  buildPlume(stage) {
    const S = stage.sceneDef, N = 7000, rnd = rng(5), A = new Float32Array(N * 4), B = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const tail = rnd() < 0.22;
      A.set([rnd() * 6.2832, rnd() * 6.2832, Math.sqrt(rnd()), rnd()], i * 4);
      B.set([Math.floor(rnd() * 7), 0.4 + 1.6 * Math.pow(rnd(), 2.2), tail ? 1 : 0, rnd()], i * 4);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    g.setAttribute('aA', new THREE.BufferAttribute(A, 4)); g.setAttribute('aB', new THREE.BufferAttribute(B, 4));
    this.plU = { uTime: stage.shared.uTime, uCam: stage.shared.uCam, uPixel: stage.shared.uPixel, uRes: stage.shared.uRes, uDusk: stage.shared.uDusk, uP0: { value: new THREE.Vector4(0, -1e4, 0, -99) }, uPS: { value: 1 }, uInk: { value: new THREE.Color(S.colA) }, uPaper: { value: new THREE.Color(S.bg) } };
    const m = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: this.plU, transparent: true, depthWrite: false, vertexShader: /* glsl */`
attribute vec4 aA, aB; uniform vec4 uP0; uniform float uTime, uPS, uPixel; uniform vec2 uRes; uniform vec3 uCam; varying float vA, vK;
void main() {
  float a = uTime - uP0.w, S = uPS; if (a < 0.0 || a > 22.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  float th = aA.x, ph = aA.y, rf = aA.z, sd = aA.w, lobe = aB.x, tail = aB.z;
  float zc = S * (6.0 * (1.0 - exp(-a / 1.6)) + 0.22 * a);                       // the ring sinks and slows
  float R = S * (1.0 + 4.6 * (1.0 - exp(-a / 2.4)) + 0.22 * a);                  // and widens
  float rc = S * (0.35 + 0.32 * sqrt(a)) * rf;                                   // its core thickens by diffusion
  float om = 5.0 / (1.0 + 0.8 * a), phi = ph + om * a / (0.35 + rf);             // the core keeps rolling, the inside faster: the ink winds into spirals
  // cascade: the ring breaks into 7 lobes, each sinking on as its own smaller ring
  float c = smoothstep(1.8, 3.6, a), n = 7.0, thk = (floor(th * n / 6.2832) + 0.5) * 6.2832 / n;
  float th2 = mix(th, thk, c * 0.85);
  vec3 ctr = vec3(cos(th2) * R, -zc, sin(th2) * R);
  float lr = S * (0.25 + 1.3 * c) * (0.6 + 0.8 * fract(sd * 7.0)), psi = th * 9.0 + sd * 6.28;
  float drop = c * S * (2.5 + 3.0 * fract(lobe * 0.37 + sd)) * (1.0 - exp(-max(a - 1.8, 0.0) / 2.2));
  ctr += vec3(cos(psi), 0.0, sin(psi)) * lr * c + vec3(0.0, -drop, 0.0);
  vec3 radial = normalize(vec3(cos(th2), 0.0, sin(th2)));
  vec3 p = ctr + (radial * cos(phi) + vec3(0.0, sin(phi), 0.0)) * rc;
  // threads: as the lobes sink they draw the ink of the ring after them in fine hanging filaments, each one a
  // line of particles from a point on the rolling core down to the lobe's own small ring
  if (aB.w < 0.7 && tail < 0.5) {
    float tid = floor(sd * 150.0), u = fract(sd * 150.0), h1 = fract(sin(tid * 12.9898) * 43758.5), h2 = fract(sin(tid * 78.233) * 43758.5), h3 = fract(sin(tid * 37.719) * 43758.5);
    float tt = h1 * 6.2832, tk = (floor(tt * n / 6.2832) + 0.5) * 6.2832 / n, pt = h2 * 6.2832 + om * a;
    vec3 rd = vec3(cos(tt), 0.0, sin(tt));
    vec3 r0 = vec3(cos(tt) * R, -zc, sin(tt) * R) + (rd * cos(pt) + vec3(0.0, sin(pt), 0.0)) * S * (0.35 + 0.32 * sqrt(a)) * 0.8;
    float lr2 = S * (0.25 + 1.3 * c) * (0.6 + 0.8 * h3), ps2 = h3 * 6.2832 + a * 0.6;
    float dk = c * S * (2.5 + 3.0 * fract(floor(tt * n / 6.2832) * 0.37 + h3)) * (1.0 - exp(-max(a - 1.8, 0.0) / 2.2));
    vec3 r1 = vec3(cos(tk) * R, -zc - dk, sin(tk) * R) + vec3(cos(ps2), 0.0, sin(ps2)) * lr2;
    float uu = u * c;
    p = mix(r0, r1, uu) + vec3(sin(u * 7.0 + tid), 0.0, cos(u * 5.0 + tid * 1.3)) * S * 0.25 * uu * (1.0 - uu) * 4.0;
  }
  // the stem: ink left behind on the drop's path, hanging in threads from the entry point down to the ring
  if (tail > 0.5) { float u = pow(sd, 0.7); p = mix(vec3(0.0, S * 2.0, 0.0), ctr * vec3(0.35, 1.0, 0.35), u) + vec3(cos(th) , 0.0, sin(th)) * S * 0.25 * u * (1.0 + a * 0.2); }
  p += vec3(sin(p.y * 0.35 + sd * 20.0 + a * 0.4), 0.0, cos(p.y * 0.3 + sd * 13.0 - a * 0.3)) * S * 0.12 * a;   // slow turbulence
  vec3 W = uP0.xyz + p; vec4 mv = viewMatrix * vec4(W, 1.0); gl_Position = projectionMatrix * mv;
  float d = length(uCam - W);
  bool fine = aB.w < 0.7;                                                          // most of the ink is in fine threads; a few soft washes carry the tone
  vA = smoothstep(0.0, 0.2, a) * (1.0 - smoothstep(12.0, 22.0, a)) * smoothstep(8.0, 28.0, d) * (tail > 0.5 ? 0.7 : 1.0)   /* ink right at the lens would only be a blot over everything: it thins away near the eye */ * (0.55 + 0.45 * rf) * (fine ? 1.7 : 0.8);
  vK = fine ? 0.0 : rf;
  float wsz = fine ? S * (0.16 + 0.14 * aB.y) * (1.0 + 0.05 * a) : S * (0.35 + 0.9 * aB.y) * (0.6 + 0.16 * a);
  gl_PointSize = clamp(wsz * projectionMatrix[1][1] * uRes.y * 0.5 / max(-mv.z, 0.5), 1.0, 70.0);
}`, fragmentShader: /* glsl */`
uniform vec3 uInk, uPaper; uniform float uDusk; varying float vA, vK;
void main() { vec2 c = gl_PointCoord - 0.5; float r = length(c) * 2.0; if (r > 1.0) discard;
  float a = vA * pow(1.0 - r, 1.5) * 0.13;                                         // soft washes that build up where many overlap
  vec3 col = mix(uInk * 0.45, mix(uInk, uPaper, 0.35), smoothstep(0.2, 1.0, vK));
  if (a < 0.003) discard; gl_FragColor = vec4(col, a); }` }));
    m.frustumCulled = false; m.renderOrder = 2; stage.world.add(m); this.plume = m;
  }
  onDrop(d, t) {
    if (d.moment) return;                                     // the moment has its own image: the stroke across the sky (one hero, not two)
    const st = this.stage, ahead = st.frameAt(Math.min(st.A.duration, d.t + (d.moment ? 4.5 : 2.5)));
    // the moment's drop falls on the route ahead, so the camera flies through the bloom a few seconds later
    const P = ahead.p.clone().addScaledVector(ahead.up, d.moment ? 21 : 26).addScaledVector(ahead.bin, d.moment ? 0 : (Math.random() < 0.5 ? -1 : 1) * 14);
    this.plU.uP0.value.set(P.x, P.y, P.z, d.t); this.plU.uPS.value = d.moment ? 1.9 : 1.1;
  }
  // 高潮奇观 · the song's moment written across the sky: one huge horizontal stroke (一横), struck with the drop —
  // pressed in hard at the start (起笔), drawn out fast and lighter so the bristles split into dry-brush streaks (飞白),
  // pressed again and turned back at the end (收笔 回锋). The brush crosses the sky in under a second; then the ink
  // settles, its edges soften into the paper and it pales away. It is set high in the frame the camera holds at the
  // moment, far beyond the stage, so it never lies over the membrane
  updateSkyStroke(t) {
    const st = this.stage, a = momentAge(st, t);
    if (a == null || a < -0.15 || a > 11) { if (this.sky) this.sky.visible = false; if (a == null || a < -0.15) this._skyPose = null; return; }
    if (!this.sky) {
      const NS = 220, pos = new Float32Array((NS + 1) * 2 * 3), aQ = new Float32Array((NS + 1) * 2 * 2), idx = [];
      for (let i = 0; i <= NS; i++) for (let e = 0; e < 2; e++) aQ.set([i / NS, e ? 1 : -1], (i * 2 + e) * 2);
      for (let i = 0; i < NS; i++) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aQ', new THREE.BufferAttribute(aQ, 2)); g.setIndex(idx);
      this.skyU = { uA: { value: 0 }, uSeed: { value: Math.random() * 50 }, uMem: { value: new THREE.Vector4(0, 0, 0.2, 1) } };
      this.sky = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, uniforms: this.skyU,
        vertexShader: `attribute vec2 aQ; varying vec2 vQ; varying vec4 vS; void main() { vQ = aQ; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); vS = gl_Position; }`,
        fragmentShader: /* glsl */`uniform float uA, uSeed; uniform vec4 uMem; varying vec2 vQ; varying vec4 vS;
float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void main() {
  float u = vQ.x, v = vQ.y, a = uA;
  // the brush's travel: struck with the drop, across the sky in ~0.9 s, fast in the middle, slowing into the press at the end
  float k = clamp((a + 0.1) / 1.0, 0.0, 1.0), head = 1.0 - pow(1.0 - k, 2.4);
  if (u > head + 0.03) discard;
  // the stroke's width along its length: the pressed start, the lighter, faster middle, the press and turn at the end
  float press0 = exp(-pow((u - 0.045) / 0.05, 2.0)), press1 = exp(-pow((u - 0.9) / 0.055, 2.0));
  float w = (0.6 + 0.06 * sin(u * 9.0 + uSeed) + 0.22 * press0 + 0.3 * press1) * (1.0 - smoothstep(0.955, 1.0, u));
  float soak = smoothstep(1.3, 6.0, a);                                                   // the ink spreads into the paper as it settles
  float edge = w * (1.0 + 0.05 * soak) * (1.0 + 0.07 * (vn(vec2(u * 90.0, v * 3.0 + uSeed)) - 0.5) + 0.04 * (vn(vec2(u * 340.0, uSeed)) - 0.5));
  float av = abs(v), al = smoothstep(edge, edge - 0.03 - 0.08 * soak, av);
  al *= smoothstep(0.0, 0.008, u - 0.012 - 0.03 * (v + 1.0) * 0.5);                      // 起笔: the brush enters on a slant, not a round dab
  // the brush's rounded front while it is still moving
  float tip = (u - head) / 0.03 + 0.9 * (1.0 - sqrt(max(0.0, 1.0 - av * av / max(w * w, 1e-3))));
  al *= 1.0 - smoothstep(0.0, 1.0, tip) * (1.0 - step(1.0, k));
  // 飞白: the bristles part where the brush runs fast and runs dry — long streaks along the stroke, more at the edges
  float dry = 0.22 + 0.5 * smoothstep(0.25, 0.8, u) * (1.0 - press1) + 0.25 * av;
  float br = vn(vec2(v * 44.0 + uSeed, u * 3.2)) * 0.6 + vn(vec2(v * 120.0 + uSeed * 3.0, u * 7.0)) * 0.4;
  al *= mix(1.0, smoothstep(dry - 0.12, dry + 0.08, br + 0.3 * (1.0 - av)), 0.9 * (1.0 - press0));
  // ink: deep where the brush pressed and at the core, a little thinner where it flew; pales as it dries
  float dens = 0.78 + 0.22 * max(press0, press1) + 0.08 * (1.0 - av);
  vec3 col = mix(vec3(0.045, 0.048, 0.055), vec3(0.3, 0.31, 0.33), smoothstep(2.5, 10.0, a) * 0.8 + (1.0 - dens) * 0.5);
  float fade = 1.0 - smoothstep(5.0, 10.5, a);
  // it is painted after the mist, so it never crosses the stage: round the membrane (and the cloud rising off it) it thins away
  vec2 sp = vS.xy / vS.w, dm = (sp - uMem.xy) * vec2(uMem.w, 1.0);
  float o = al * dens * fade * smoothstep(uMem.z * 1.05, uMem.z * 1.7, length(dm)); if (o < 0.004) discard;
  gl_FragColor = vec4(col, min(1.0, o)); }` }));
      this.sky.frustumCulled = false; this.sky.renderOrder = 17; st.world.add(this.sky);   // over the far ranges and the mist (a stroke across a finished landscape), kept clear of the stage below
    }
    const cam = st.camera; cam.updateMatrixWorld();
    if (!this._skyPose) {   // laid out once in the camera's frame: high in it, far beyond the stage
      const D = 320, asp = Math.max(0.5, cam.aspect), tv = Math.tan(cam.fov * Math.PI / 360);
      const L = 2 * D * tv * Math.min(asp, 1.9) * 0.86, W = L * 0.05, g = this.sky.geometry, P = g.attributes.position.array, NS = P.length / 6 - 1;
      for (let i = 0; i <= NS; i++) { const u = i / NS, x = (u - 0.5) * L - D * tv * asp * 0.04, y = D * tv * 0.68 + L * (0.035 * (u - 0.5) + 0.03 * Math.sin(Math.PI * u) - 0.012 * Math.sin(2 * Math.PI * u));   // rising a little, gently arched
        for (let e = 0; e < 2; e++) P.set([x, y + (e ? 1 : -1) * W, -D], (i * 2 + e) * 3); }
      g.attributes.position.needsUpdate = true; g.computeBoundingSphere(); this._skyPose = true; this.skyU.uSeed.value = (st.moment.t * 7.13) % 50;
      this.sky.quaternion.copy(cam.quaternion); this._skyT = t;
    }
    // it hangs in the sky ahead: it follows the camera's turn only slowly (a far thing, not a sticker on the lens)
    { const dt = Math.min(0.5, Math.max(0, t - (this._skyT ?? t))); this._skyT = t; this.sky.quaternion.slerp(cam.quaternion, 1 - Math.exp(-dt * 0.9)); this.sky.position.copy(cam.position); this.sky.updateMatrixWorld(true);
      const fp = st.frameAt(t).p, pr = fp.clone().project(cam), d = Math.max(0.1, cam.position.distanceTo(fp)), R = (st.sceneDef.width || 10) / 2;
      this.skyU.uMem.value.set(pr.x, pr.y, (R / d) / Math.tan(cam.fov * Math.PI / 360), cam.aspect); }
    this.skyU.uA.value = a; this.sky.visible = true;
  }
  // the dizi as one long brush stroke across the sky: its last eight seconds, height = pitch, width = breath;
  // dry-brush where the breath thins, gone where it rests
  updateStroke(t, P) {
    const st = this.stage, NS = 160, back = 8;
    if (!this.stroke) { const pos = new Float32Array((NS + 1) * 2 * 3), aW = new Float32Array((NS + 1) * 2 * 2), idx = [];
      for (let i = 0; i < NS; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aW', new THREE.BufferAttribute(aW, 2)); g.setIndex(idx);
      this.stroke = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, uniforms: { uTime: st.shared.uTime },
        vertexShader: `attribute vec2 aW; varying vec2 vW; void main() { vW = aW; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */`varying vec2 vW;
float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void main() { float a = vW.y; if (a < 0.02) discard;
  float across = abs(vW.x), dry = smoothstep(0.05, 0.4, vn(vec2(across * 14.0, gl_FragCoord.x * 0.05 + gl_FragCoord.y * 0.02)) * 0.7 + a * 0.75);   /* 飞白 only as streaks along the edges, never gaps across */
  float ink = (1.0 - smoothstep(0.75, 1.0, across)) * dry * a;
  gl_FragColor = vec4(vec3(0.06, 0.065, 0.07), min(1.0, ink * 1.4)); }` }));
      this.stroke.frustumCulled = false; this.stroke.renderOrder = 12; st.world.add(this.stroke); }
    const g = this.stroke.geometry, pos = g.attributes.position.array, aW = g.attributes.aW.array, notes = (st.A.score || []).filter(e => e.s === 1 && e.t < t && e.t + e.d > t - back);
    const fr = st.frameAt(t), C = fr.p.clone().addScaledVector(fr.tan, 30).addScaledVector(fr.up, 11), bin = fr.bin, up = fr.up;
    for (let i = 0; i <= NS; i++) { const age = back * i / NS, tt = t - age; let m = null, br = 0;
      for (const e of notes) if (tt >= e.t && tt <= e.t + e.d) { m = e.m; br = e.v * 6 * Math.min(1, (tt - e.t) / 0.25) * Math.min(1, (e.t + e.d - tt) / 0.35) * (0.8 + 0.2 * Math.sin(tt * 5.6)); }   // the brush presses in, lifts off
      if (m == null) {   // between two notes of a phrase: the brush does not lift — a hair-thin linking stroke (牵丝) slides from one pitch to the next
        let e1 = null, e2 = null; for (const e of notes) { const end = e.t + e.d; if (end <= tt && (!e1 || end > e1.t + e1.d)) e1 = e; if (e.t > tt && (!e2 || e.t < e2.t)) e2 = e; }
        if (e1 && e2 && e2.t - (e1.t + e1.d) < 0.9) { const u = (tt - e1.t - e1.d) / Math.max(1e-3, e2.t - e1.t - e1.d), sm = u * u * (3 - 2 * u); m = e1.m + (e2.m - e1.m) * sm; br = 0.22; }
        else { const prev = i ? (pos[(i - 1) * 6 + 1] - C.y) : 0; m = 86 + prev / 0.75; br = 0; } }
      const c = C.clone().addScaledVector(bin, 17 - age * 4.4).addScaledVector(up, (m - 86) * 0.75), w = 0.03 + 0.32 * br * (1 - 0.5 * age / back);
      pos.set([c.x + up.x * w, c.y + up.y * w, c.z + up.z * w, c.x - up.x * w, c.y - up.y * w, c.z - up.z * w], i * 6);
      const a = Math.min(1, br * 1.6) * (1 - 0.7 * age / back); aW.set([1, a, -1, a], i * 4); }
    g.attributes.position.needsUpdate = true; g.attributes.aW.needsUpdate = true; this.stroke.visible = true;
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t), cam = st.camera.position;
    this.c = this.c ? this.c.lerp(fr.p, 1 - Math.exp(-dt * 0.8)) : fr.p.clone();
    const P = st.prog && st.prog.update(t), gf = P && P.prog.id === 'guofeng';
    this.updateSkyStroke(t);
    if (gf) { for (const e of P.fresh) if (e.s === 0 && e.v > 0.1) {                         // a zheng pluck: a small drop of ink where its pitch lies
        const h = st.frameAt(Math.min(st.A.duration, e.t + 2.5)), m = this.splashes[this.splashIdx++ % this.splashes.length], Rm = st.sceneDef.width / 2;
        m.position.copy(h.p).addScaledVector(h.bin, (e.m - 70) * 0.7).addScaledVector(h.up, -0.25); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), h.up);
        m.scale.setScalar(Rm * (0.35 + 1.8 * e.v)); m.rotateY((e.t * 37.17) % 6.28);
        m.material.uniforms.uT0.value = e.t; m.material.uniforms.uS.value = Math.min(1, e.v * 4); m.material.uniforms.uSeed.value = (e.t * 73.83) % 100; m.visible = true; this.lastSplash = e.t; }
      this.updateStroke(t, P); }
    else if (this.stroke) this.stroke.visible = false;
    if (!gf && st.hitS > 0.55 && st.hitT > this.lastSplash + 0.9 && t - st.hitT < 0.2) {          // a new strong hit: a drop lands
      const h = st.frameAt(st.hitT), m = this.splashes[this.splashIdx++ % this.splashes.length], Rm = st.sceneDef.width / 2;
      const side = (this.splashIdx & 1) ? 1 : -1, sc = Rm * (0.9 + 1.1 * st.hitS);   // the drop lands beside the stage's path, clear of the membrane, alternating sides
      m.position.copy(h.p).addScaledVector(h.bin, side * (Rm * 1.25 + sc * 0.62)).addScaledVector(h.up, -0.25); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), h.up);
      m.scale.setScalar(sc); m.rotateY((st.hitT * 37.17) % 6.28);
      m.material.uniforms.uT0.value = st.hitT; m.material.uniforms.uS.value = Math.min(1, (st.hitS - 0.3) / 0.6); m.material.uniforms.uSeed.value = (st.hitT * 73.83) % 100; m.visible = true;
      this.lastSplash = st.hitT; }
    if (t < this.lastSplash - 0.5) { this.lastSplash = -99; for (const m of this.splashes) m.visible = false; }   // after seeking back
    this.water.position.x = cam.x; this.water.position.z = cam.z; const td = fr.tan.clone().setY(0).normalize(); this.waterU.uDir.value.lerp(new THREE.Vector2(td.x, td.z), 1 - Math.exp(-dt * 0.3));
    {   // the evening comes on through the piece: golden at the start, the sun on the horizon at the end
      const T = st.A.duration, pr = Math.max(0, Math.min(1, t / Math.max(1, T))), dusk = 0.45 + 0.55 * (pr * pr * (3 - 2 * pr));
      st.shared.uDusk.value = dusk; st.shared.uDuskE.value = st.energy; this.dusk = dusk;
      const sph = beatPos(st.A, t) / 2;   // one scull stroke per two beats
      const lampI = Math.max(0, Math.min(1, (dusk - 0.55) / 0.3)), WU = this.waterU;
      this.boats.forEach((B, i) => {
        const p = B.p0.clone().addScaledVector(B.dir, B.sp * (t - B.tm)); p.y = this.baseY + 0.75 + 0.06 * Math.sin(t * 0.9 + B.ph);   /* afloat: the hull shows above the water */
        B.b.position.copy(p); B.b.rotation.set(0, Math.atan2(-B.dir.z, B.dir.x), 0.02 * Math.sin(t * 0.7 + B.ph));
        const st2 = 6.2832 * sph + B.ph; B.oar.rotation.set(0.35 * Math.sin(st2), 0.4 * Math.sin(st2), 0); B.fig.rotation.z = 0.12 * Math.sin(st2 - 0.6);
        const lp = new THREE.Vector3(2.5, 1.85, 0).multiplyScalar(1.3).applyEuler(B.b.rotation).add(p); B.lamp.position.copy(lp); B.lamp.lookAt(cam); B.lamp.material.uniforms.uI.value = lampI;
        if (i < 6) { WU.uBoat.value[i].set(p.x, p.z, Math.atan2(B.dir.z, B.dir.x), 1); WU.uLamp.value[i].set(lp.x, lp.y, lp.z, lampI); }
      });
    }
    this.mists.forEach((m, i) => { m.position.x = cam.x; m.position.z = cam.z; m.material.uniforms.uStageP.value.copy(fr.p); m.material.uniforms.uDens.value = 0.55 * (1 - 0.55 * st.energy) * (i === 0 ? 1 - 0.65 * (this.dusk || 0) : 1); });   /* the low mist thins at sunset so the water can mirror the sky */
    { const sp = (this.dusk - 0.45) / 0.55;   // the sun sinks from high in the west to just above the far ranges
      const ft = this.stage.frameAt(Math.min(this.stage.A.duration, t + 25)).p.clone().sub(this.c).setY(0).normalize();   // down the valley, where the river runs on
      this._sunH = this._sunH ? this._sunH.lerp(ft, 1 - Math.exp(-dt * 0.15)).normalize() : ft;                                // turning only very slowly
      this.sun.position.copy(cam).addScaledVector(this._sunH, 380); this.sun.position.y = cam.y + 380 * (0.035 + 0.2 * (1 - sp));
      this.sun.lookAt(cam); { const sz = (17 + 6 * sp) * (1 + 0.04 * F.low); this.sun.scale.set(sz, sz * (1 - 0.08 * sp), sz); }   /* near the horizon refraction flattens the disc */
      st.shared.uSunDir.value.copy(this.sun.position).sub(cam).normalize(); }
    for (const pk of this.peaks) { const r = riseAt(pk.tt, t, 22, 3); pk.m.scale.y = pk.sy * (0.35 + 0.65 * r); }
    // 留白 toward the sunset: a range standing in the line of the low sun is let down into the haze, so the sun sets over open
    // water (a painter's composition, not geography); it eases, so nothing jumps
    if (this._sunH) for (const hl of this.hills || []) {
      const dx = hl.m.position.x - cam.x, dz = hl.m.position.z - cam.z, dd = Math.hypot(dx, dz) + 1e-3, c = (dx * this._sunH.x + dz * this._sunH.z) / dd;
      const half = Math.min(0.5, (hl.r * hl.m.scale.x) / dd), want = c > 0 ? Math.max(0, Math.min(1, (c - Math.cos(half + 0.12)) / 0.04)) * (this.dusk - 0.3) / 0.7 : 0;
      hl.low += (want - hl.low) * (1 - Math.exp(-dt * 0.5)); if (!hl.near) hl.m.scale.y = hl.sy0; hl.m.scale.y *= 1 - 0.8 * hl.low; }   // distant ranges stay on the horizon, near peaks rise as the stage comes
    this.updateCranes(t, F, cam, fr);
  }
  spawnCranes(t, fr, solo) {
    // anchored to the landscape along the route, not to the lens: shots mostly look toward the stage and what lies ahead
    // laid out in the view the camera has when the flight comes, entering from the side the camera is turning toward
    const st = this.stage, D = new THREE.Vector3(); st.camera.getWorldDirection(D); D.y = 0; D.normalize(); const cam = st.camera.position;
    const R = new THREE.Vector3(-D.z, 0, D.x), yr = this.camYawRate || 0, sg = Math.abs(yr) > 0.05 ? Math.sign(yr) : (Math.random() < 0.5 ? -1 : 1), r = Math.random();
    const speed = 12 + 3 * Math.random(), floorY = fr.p.y, cs = st.frameAt(t + 1).p.distanceTo(fr.p); let p0, dir, n, veer = 0, sp = speed;
    if (r < 0.45) {          // across the valley in front, 35–75 m out
      const d = 28 + 30 * Math.random() + cs * 3.5; p0 = cam.clone().addScaledVector(D, d).addScaledVector(R, -sg * (45 + 15 * Math.random())); p0.y = Math.max(cam.y + 4, floorY + 9) + 12 * Math.random();
      dir = R.clone().multiplyScalar(sg).addScaledVector(D, (Math.random() - 0.5) * 0.7).normalize(); n = 3 + Math.floor(Math.random() * 5);
    } else if (r < 0.75) {   // a high skein far off
      const d = 120 + 90 * Math.random() + cs * 9; p0 = cam.clone().addScaledVector(D, d).addScaledVector(R, -sg * 170); p0.y = cam.y + 28 + 25 * Math.random();
      dir = R.clone().multiplyScalar(sg).addScaledVector(D, (Math.random() - 0.5) * 0.5).normalize(); n = 7 + Math.floor(Math.random() * 6);
    } else {                 // low over the camera from behind, then away ahead
      p0 = cam.clone().addScaledVector(D, -30).addScaledVector(R, sg * (3 + 8 * Math.random())); p0.y = Math.max(cam.y + 5, floorY + 8) + 4 * Math.random();
      dir = D.clone().addScaledVector(R, -sg * 0.12).normalize(); n = 2 + Math.floor(Math.random() * 4); sp = Math.max(speed, cs + 9); veer = -sg * 0.13;   /* overtake, then bank away */
    }
    if (solo) {              // 孤鹜: one bird, far out at the height of the evening clouds, crossing in front of the setting sun
      const sd = st.shared.uSunDir.value, sh = new THREE.Vector3(sd.x, 0, sd.z).normalize(), pr = new THREE.Vector3(-sh.z, 0, sh.x), dist = 85 + 25 * Math.random();
      p0 = cam.clone().addScaledVector(sh, dist).addScaledVector(pr, -sg * 14); p0.y = cam.y + dist * Math.max(0.05, sd.y + 0.03);
      dir = pr.clone().multiplyScalar(sg); n = 1; sp = 10;
    }
    n = Math.min(n, this.NCR);
    const v0 = dir.clone().multiplyScalar(sp), oneSide = n > 3 && Math.random() < 0.35, ar = Math.random() < 0.5 ? -1 : 1;
    const fl = { t0: t, seed: Math.random() * 100, speed, slots: [], birds: [], glideAt: t + (solo ? 1 : 3 + 5 * Math.random()), glideTo: -1, startle: 0, veer, seen: -1, solo: !!solo };
    for (let i = 0; i < n; i++) {
      const k = oneSide ? i : Math.ceil(i / 2), arm = oneSide ? ar : (i % 2 ? 1 : -1);
      fl.slots.push(new THREE.Vector3(arm * k * 2.1, k * 0.12, -k * 2.3));          // (right, up, forward) in the leader's frame, ≈ one span apart
      const fwd = v0.clone().normalize(), rt = new THREE.Vector3(fwd.z, 0, -fwd.x).normalize();
      const p = p0.clone().addScaledVector(rt, -arm * k * 2.1).addScaledVector(fwd, -k * 2.3).add(new THREE.Vector3((Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 1.5));
      fl.birds.push({ p, v: v0.clone(), a: new THREE.Vector3(), ph: Math.random(), f: 1.95 + 0.15 * (Math.random() - 0.5), amp: 0.9, gl: 0, bank: 0, k });
    }
    return fl;
  }
  updateCranes(t, F, cam, fr) {
    const st = this.stage, dS = this.crLastT == null ? 0 : t - this.crLastT; this.crLastT = t;
    if (dS < -0.3 || dS > 1.5) { this.crFlight = null; this.crPend = null; this.crSoloDone = false; this.crNext = this.crSched.findIndex(x => x > t); if (this.crNext < 0) this.crNext = this.crSched.length; }
    { const cd = new THREE.Vector3(); st.camera.getWorldDirection(cd); const yaw = Math.atan2(cd.x, cd.z);   // camera yaw rate, for where to enter
      if (this._yaw != null && dS > 0) { let dy = yaw - this._yaw; dy -= Math.round(dy / 6.2832) * 6.2832; this.camYawRate = (this.camYawRate || 0) * 0.8 + 0.2 * dy / dS; } this._yaw = yaw;
      while (this.crNext < this.crSched.length && t >= this.crSched[this.crNext]) { this.crPend = this.crSched[this.crNext]; this.crNext++; }
      // a flight that is due waits (≤ 10 s) for a shot that looks across the land, not straight down, and for a calmer moment than a climax
      if (!this.crFlight && !this.crSoloDone && this.crSoloT != null && t >= this.crSoloT && t - this.crSoloT < 22) {   // the lone bird waits for the sun to be in the picture
        const sv = this.sun.position.clone().project(st.camera); if (Math.abs(sv.x) < 0.85 && Math.abs(sv.y) < 0.9 && sv.z < 1) { this.crFlight = this.spawnCranes(t, fr, true); this.crSoloDone = true; } }
      if (this.crPend != null && !this.crFlight) { if (t - this.crPend > 10) this.crPend = null; else if (cd.y > -0.45 && st.energy < 0.85) { this.crFlight = this.spawnCranes(t, fr); this.crPend = null; } } }
    const fl = this.crFlight;
    if (!fl) { this.craneBody.count = this.craneWing.count = 0; return; }
    let h = Math.max(0, Math.min(dS, 0.6)); const B = fl.birds, L = B[0];   /* substepped below, so a slow frame does not slow the birds */
    if (F.hitT > this.lastHit && t - F.hitT < 0.2) { this.lastHit = F.hitT; if (F.hitA > 0.6) fl.startle = 1; }   // a heavy hit startles them: harder beats, a climb
    // the flock glides now and then, the leader first and the others in turn down the line
    if (t > fl.glideAt && fl.glideTo < 0) { fl.glideTo = t + (fl.solo ? 3 + 2 * Math.random() : 1.5 + 2 * Math.random()); }
    if (fl.glideTo > 0 && t > fl.glideTo + 1.5) { fl.glideTo = -1; fl.glideAt = t + (fl.solo ? 1.5 + 1.5 * Math.random() : 4 + 6 * Math.random()); }   /* the lone bird mostly glides */
    const steps = Math.ceil(h / 0.034); h /= Math.max(1, steps);
    for (let s = 0; s < steps; s++) {
      fl.startle *= Math.exp(-h * 0.7);
      // the leader: a gentle wandering turn and a slow rise and fall; bank = atan(v ω / g)
      const om = 0.07 * Math.sin(t * 0.13 + fl.seed) + 0.04 * Math.sin(t * 0.31 + fl.seed * 2) + (t - fl.t0 > 10 ? fl.veer : 0), vh = Math.hypot(L.v.x, L.v.z);
      const c = Math.cos(om * h), sn = Math.sin(om * h), vx = L.v.x * c - L.v.z * sn, vz = L.v.x * sn + L.v.z * c; L.a.set((vx - L.v.x) / h, 0, (vz - L.v.z) / h); L.v.x = vx; L.v.z = vz;
      // mountains: look 2.5 s ahead; if that point is inside a mountain's dome, climb over it and turn away from its centre
      let climb = 0, dOm = 0; const ah = L.p.clone().addScaledVector(L.v, 2.5), rt0 = new THREE.Vector3(-L.v.z, 0, L.v.x).normalize();
      for (const hl of this.hills || []) { const mp = hl.m.position, dx = ah.x - mp.x, dz = ah.z - mp.z, R = hl.r * hl.m.scale.x, d = Math.hypot(dx, dz); if (d > R) continue;
        const top = mp.y + hl.h * hl.m.scale.y * (1 - 0.6 * (d / R) * (d / R)) + 6; if (ah.y > top) continue;
        climb = Math.max(climb, Math.min(5, (top - ah.y) * 0.4)); dOm += ((mp.x - L.p.x) * rt0.x + (mp.z - L.p.z) * rt0.z > 0 ? -0.25 : 0.25); }
      if (dOm) { const c2 = Math.cos(dOm * h), s2 = Math.sin(dOm * h), x2 = L.v.x * c2 - L.v.z * s2, z2 = L.v.x * s2 + L.v.z * c2; L.a.x += (x2 - L.v.x) / h; L.a.z += (z2 - L.v.z) / h; L.v.x = x2; L.v.z = z2; }
      const vyT = 0.7 * Math.sin(t * 0.21 + fl.seed) + 2.2 * fl.startle + climb; L.v.y += (vyT - L.v.y) * (1 - Math.exp(-h * 1.2)); L.p.addScaledVector(L.v, h);
      const fwd = new THREE.Vector3(L.v.x, 0, L.v.z).normalize(), rt = new THREE.Vector3(-fwd.z, 0, fwd.x);
      for (let i = 1; i < B.length; i++) { const b = B[i], sl = fl.slots[i];
        // a follower flies toward its place behind the leader (a damped spring on the position error, matching the leader's velocity)
        const tg = L.p.clone().addScaledVector(rt, sl.x).addScaledVector(fwd, sl.z).add(new THREE.Vector3(0, sl.y, 0));
        const a = tg.sub(b.p).multiplyScalar(0.9).add(L.v.clone().sub(b.v).multiplyScalar(1.6));
        a.x += 0.3 * Math.sin(t * 0.7 + i * 3.1); a.y += 0.2 * Math.sin(t * 0.9 + i * 1.7);
        if (a.length() > 6) a.setLength(6); b.a.copy(a); b.v.addScaledVector(a, h); b.p.addScaledVector(b.v, h); }
      for (const b of B) {
        const glide = fl.glideTo > 0 && t > fl.glideAt + b.k * 0.3 && t < fl.glideTo + b.k * 0.3;
        b.gl += ((glide ? 1 : 0) - b.gl) * (1 - Math.exp(-h * 2.2));
        b.amp += ((0.82 + 0.1 * st.energy + 0.25 * fl.startle) - b.amp) * (1 - Math.exp(-h * 2));
        // the beat travels down the line: each bird is drawn toward the leader's phase, a little later the further back it flies
        const tgp = L.ph - b.k * 0.14, dph = tgp - b.ph;
        b.ph += h * (b.f * (1 + 0.18 * fl.startle) * (1 - 0.85 * b.gl) + (b === L ? 0 : 0.35 * Math.sin(6.2832 * dph)));
        const v = b.v, fh = new THREE.Vector3(v.x, 0, v.z).normalize(), lat = b.a.x * -fh.z + b.a.z * fh.x;
        b.bank += (Math.max(-0.6, Math.min(0.6, Math.atan(lat / 9.81) * 1.4)) - b.bank) * (1 - Math.exp(-h * 3));
      }
    }
    let far = true;
    B.forEach((b, i) => {
      const v = b.v.clone().normalize(), up = new THREE.Vector3(0, 1, 0), x = new THREE.Vector3().crossVectors(up, v).normalize(), y = new THREE.Vector3().crossVectors(v, x);
      this._crM.makeBasis(x, y, v); this._crQ.setFromRotationMatrix(this._crM).multiply(this._crR.setFromAxisAngle(new THREE.Vector3(0, 0, 1), b.bank));
      // the body rises on each downstroke and sinks on the upstroke
      const p = b.p.clone(); p.y += 0.05 * b.amp * (1 - b.gl) * Math.sin(6.2832 * b.ph);
      this._crM.compose(p, this._crQ, new THREE.Vector3(0.72, 0.72, 0.72)); this.craneBody.setMatrixAt(i, this._crM); this.craneWing.setMatrixAt(i, this._crM);
      this.crFl.set([b.ph, b.amp, b.gl, 0], i * 4);
      if (b.p.distanceTo(cam) < 330) far = false;
      const pv = b.p.clone().project(st.camera); if (Math.abs(pv.x) < 1.1 && Math.abs(pv.y) < 1.1 && pv.z < 1) fl.seen = t;
    });
    this.craneBody.count = this.craneWing.count = B.length;
    this.craneBody.instanceMatrix.needsUpdate = true; this.craneWing.instanceMatrix.needsUpdate = true; this.craneWing.geometry.getAttribute('aFl').needsUpdate = true;
    if ((far && t - fl.t0 > 4) || t - fl.t0 > 50 || (t - fl.t0 > 9 && t - Math.max(fl.seen, fl.t0 + 6) > 3)) this.crFlight = null;   /* gone: far away, or out of the picture for 3 s */
  }
}

// ---------------------------------------------------------------------------------------------- glass
class GlassWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef, W = stage.world, A = stage.A, rnd = rng(29), Rm = S.width / 2, N = 760;
    const geo = new THREE.OctahedronGeometry(1, 0); geo.scale(0.55, 1.6, 0.55);
    const seed = new Float32Array(N), band = new Float32Array(N);
    this.mesh = new THREE.InstancedMesh(geo, null, N);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), T = A.duration;
    for (let i = 0; i < N; i++) {
      const t = rnd() * T, fr = stage.frameAt(t), side = rnd() < 0.5 ? -1 : 1, giant = rnd() < 0.06;
      const lat = Rm + 7 + (giant ? 90 + 90 * rnd() : 70 * Math.pow(rnd(), 1.3)), sc = giant ? 6 + 8 * rnd() : 0.25 + 1.8 * Math.pow(rnd(), 2.5);
      const p = fr.p.clone().addScaledVector(fr.bin, side * lat).add(new THREE.Vector3(0, -6 + 40 * Math.pow(rnd(), 1.3) + (giant ? 10 : 0), 0));
      if (!clearOfPath(stage, p, Rm + 3 + 1.6 * sc)) { p.y -= 1e4; }      // would cross the route: parked out of sight
      q.setFromEuler(new THREE.Euler(rnd() * 6.3, rnd() * 6.3, rnd() * 6.3)); m.compose(p, q, new THREE.Vector3(sc, sc, sc)); this.mesh.setMatrixAt(i, m);
      seed[i] = rnd(); band[i] = Math.floor(rnd() * 16);
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 1)); geo.setAttribute('aBand', new THREE.InstancedBufferAttribute(band, 1));
    this.u = { ...stage.shared, uSpec: { value: new Float32Array(16) }, uRT: { value: new THREE.Vector3() }, uColA: { value: new THREE.Color(S.colA) }, uColB: { value: new THREE.Color(S.colB) }, uColC: { value: new THREE.Color(S.colC) } };
    this.mesh.material = new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */`
attribute float aSeed; attribute float aBand; uniform float uTime; uniform float uSpec[16];
varying vec3 vN, vW; varying float vGlow, vSeed;
mat3 rot(vec3 a, float t) { float c = cos(t), s = sin(t), o = 1.0 - c; return mat3(c + a.x*a.x*o, a.y*a.x*o + a.z*s, a.z*a.x*o - a.y*s, a.x*a.y*o - a.z*s, c + a.y*a.y*o, a.z*a.y*o + a.x*s, a.x*a.z*o + a.y*s, a.y*a.z*o - a.x*s, c + a.z*a.z*o); }
void main() {
  vec3 ax = normalize(vec3(sin(aSeed * 12.0), cos(aSeed * 7.0), sin(aSeed * 3.0) + 0.4));
  mat3 R = rot(ax, uTime * (0.06 + 0.2 * fract(aSeed * 5.3)) + aSeed * 6.28);
  vec4 w = modelMatrix * instanceMatrix * vec4(R * position, 1.0); vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * (R * normal));
  vGlow = uSpec[int(aBand)]; vSeed = aSeed;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}

uniform vec3 uCam, uColA, uColB, uColC; uniform float uEnergy, uBeat; varying vec3 vN, vW; varying float vGlow, vSeed;
void main() {
  vec3 V = normalize(uCam - vW), N = normalize(vN); if (dot(N, V) < 0.0) N = -N;
  float nv = clamp(dot(N, V), 0.0, 1.0), fr = pow(1.0 - nv, 3.0), d = length(uCam - vW);
  // clear glass (n ≈ 1.5): each flat facet mirrors the dark water below or the lit sky and shafts above, by Fresnel;
  // a faint rainbow (dispersion) only at grazing angles; a crystal flares when its band sounds
  float F = 0.04 + 0.96 * pow(1.0 - nv, 5.0); vec3 Rf = reflect(-V, N);
  vec3 env = mix(vec3(0.01, 0.03, 0.04), mix(uColA, vec3(0.75, 0.9, 1.0), 0.5) * 0.45, smoothstep(-0.25, 0.7, Rf.y)) + vec3(0.92, 0.97, 1.0) * pow(max(Rf.y, 0.0), 28.0) * 1.6;
  vec3 irid = 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + nv * 2.2 + vSeed * 2.0));
  vec3 col = env * F * 1.8 + mix(uColA, uColB, vSeed) * 0.02 * (1.0 - F) + irid * F * 0.18 + mix(uColA, uColC, 0.6) * vGlow * vGlow * (0.12 + 0.6 * fr) * (0.4 + 0.8 * uEnergy);
  vec3 transmitted=refract(-V,N,0.67);
  float skyLine=exp(-38.0*abs(transmitted.y+0.28*transmitted.x+0.16));
  vec3 dichroic=0.5+0.5*cos(12.0*Rf.y+4.0*Rf.z+vec3(0.0,2.1,4.2));
  col+=vec3(.015,.077,.098)+dichroic*(.21*skyLine+.21*F)+vec3(.15,.45,.61)*pow(max(0.0,Rf.y),8.0);
  vec4 chime=acousticAt(length(vW-uEmitter)*.009+.21*vSeed);
  float glintEdge=exp(-46.*abs(Rf.x+.34*Rf.z-.35+vSeed*.2));
  col*=exp(-vec3(.37,.12,.043)*(.18+.6*vSeed)*(1.-F));
  float prismGain=chime.z*chime.z+.38*chime.w;
  col+=mix(vec3(.16,.72,1.),vec3(.92,.52,1.),vSeed)*prismGain*(glintEdge+.31*skyLine+.24*fr);
  col*=mix(vec3(1.),vec3(.52,.79,.94),smoothstep(25.,130.,d));
  float a = (0.145 + 0.9 * F + 0.3 * vGlow * vGlow) * exp(-d / 260.0) * smoothstep(4.0, 14.0, d);
  gl_FragColor = vec4(col, min(a, 1.0));
}` });
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -4; W.add(this.mesh); this.mesh.visible = false;   // loose shards: only the climax swarm uses them now
    // crystal formations: clusters of hexagonal columns with pyramidal tips, rooted in the glass floor and leaning
    // outward from a common base, as quartz grows; giant spires far off. Each grows up out of the floor as the stage nears.
    const floorY = pathFloor(stage) - 12, kinds = [crystalCluster(5, rnd, 0), crystalCluster(9, rnd, 0), crystalCluster(7, rnd, 1)];
    this.cl = []; this.clMesh = [];
    const lists = [[], [], []];
    for (let t = 1; t < T + 4; t += 2.5 + 3 * rnd()) for (const side of [-1, 1]) { if (rnd() < 0.3) continue;
      const fr = stage.frameAt(Math.min(t, T)), k = rnd() < 0.5 ? 0 : 1, sc = 1.0 + 1.6 * rnd(), lat = Rm + 9 + 4 * sc + 55 * Math.pow(rnd(), 1.4);
      const p = fr.p.clone().addScaledVector(fr.bin, side * lat).addScaledVector(fr.tan, (rnd() - 0.5) * 8); p.y = floorY;
      if (!clearOfPath(stage, p, Rm + 5 + 4 * sc)) continue;
      lists[k].push({ p, s: sc, r: rnd() * 6.3, t: nearestTime(stage, p), seed: rnd(), band: Math.floor(rnd() * 16) }); }
    for (let i = 0; i < 40 && lists[2].length < 14; i++) { const t = rnd() * T, fr = stage.frameAt(t), side = rnd() < 0.5 ? -1 : 1, sc = 2.5 + 3.5 * rnd();
      const p = fr.p.clone().addScaledVector(fr.bin, side * (110 + 150 * rnd())).addScaledVector(fr.tan, (rnd() - 0.5) * 80); p.y = floorY;
      if (!clearOfPath(stage, p, 70) || lists[2].some(q => q.p.distanceTo(p) < 70)) continue;   // a few lone spires, never a wall of overlapping glass
      lists[2].push({ p, s: sc, r: rnd() * 6.3, t: -99, seed: rnd(), band: Math.floor(rnd() * 16) }); }
    const cmat = this.crystalMaterial();
    kinds.forEach((g, k) => { const L = lists[k], n = Math.max(1, L.length), sd = new Float32Array(n), bd = new Float32Array(n);
      L.forEach((q, i) => { sd[i] = q.seed; bd[i] = q.band; });
      g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 1)); g.setAttribute('aBand', new THREE.InstancedBufferAttribute(bd, 1));
      const m = new THREE.InstancedMesh(g, cmat, n); m.count = L.length; m.frustumCulled = false; m.renderOrder = -4; W.add(m); this.clMesh.push({ m, L }); });
    // shafts of light from the sky
    this.shaftU = { ...stage.shared, uColor: { value: new THREE.Color(S.colC) }, uGain: { value: 0.2 } };
    const sg = new THREE.CylinderGeometry(2.5, 16, 160, 32, 1, true).translate(0, -80, 0);
    this.shafts = [0, 1, 2, 3, 4, 5].map(i => { const m = new THREE.Mesh(sg, new THREE.ShaderMaterial({ uniforms: { ...this.shaftU, uSeed: { value: i * 1.37 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */`varying vec2 vUv; varying vec3 vN, vW; void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uColor, uCam; uniform float uGain, uTime, uSeed; varying vec2 vUv; varying vec3 vN, vW;
void main() { float ln = length(vN); if (ln < 1e-5) discard;
  float edge = pow(clamp(abs(dot(vN / ln, normalize(uCam - vW))), 0.0, 1.0), 1.5), shimmer = 0.75 + 0.25 * sin(uTime * 0.7 + uSeed + vUv.x * 18.0);
  float a = uGain * edge * pow(clamp(vUv.y, 0.0, 1.0), 1.6) * shimmer * smoothstep(1.0, 0.8, vUv.y) * smoothstep(0.0, 0.3, vUv.y);   // no hard ends; clamped: a NaN here would be smeared into black blocks by the bloom
  if (!(a >= 0.003)) discard; gl_FragColor = vec4(uColor, min(a, 1.0)); }` }));
      m.frustumCulled = false; m.renderOrder = -3; W.add(m); return m; });
    // the swarm: small crystals that gather and wheel round the stage when the music is at its height
    this.NSW = 240; const swg = new THREE.OctahedronGeometry(1, 0); swg.scale(0.4, 1.2, 0.4);
    const sSeed = new Float32Array(this.NSW), sBand = new Float32Array(this.NSW); this.sw = [];
    for (let i = 0; i < this.NSW; i++) { sSeed[i] = rnd(); sBand[i] = Math.floor(rnd() * 16); this.sw.push({ a: rnd() * 6.3, r: 11 + 22 * rnd(), y: (rnd() - 0.3) * 12, w: 0.6 + 0.8 * rnd(), s: 0.35 + 0.8 * rnd() }); }
    swg.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sSeed, 1)); swg.setAttribute('aBand', new THREE.InstancedBufferAttribute(sBand, 1));
    this.swarm = new THREE.InstancedMesh(swg, this.mesh.material, this.NSW); this.swarm.frustumCulled = false; this.swarm.renderOrder = -2; W.add(this.swarm);
    this.swarmAmt = 0; this.swarmSpin = 0;
    // a glass floor far below, lit by moving caustics that brighten with the music
    this.floorU = { ...stage.shared, uColA: this.u.uColA, uColC: this.u.uColC };
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: this.floorU, fragmentShader: /* glsl */`
uniform vec3 uCam, uColA, uColC; uniform float uTime, uEnergy, uBeat; varying vec3 vW;
${NOISE}
// caustics: light refracted by a rippled glass sheet above gathers into thin bright filaments where the refracted
// rays cross (folds of the ray map). An iterated warp of the plane gives that net of sharp cusps; the three colours
// are refracted a little differently (dispersion), so each filament has a faint rainbow edge.
float caustic(vec2 p, float t) {
  p = mod(p, 6.2831) - 250.0; vec2 i = p; float c = 1.0;
  for (int n = 0; n < 5; n++) { float tt = t * (1.0 - 3.5 / float(n + 1));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / 0.006), p.y / (cos(i.y + tt) / 0.006))); }
  c = 1.17 - pow(c / 5.0, 1.4); return pow(abs(c), 9.0);
}
void main() {
  float d = length(uCam - vW); vec2 p = vW.xz * 0.11, w = vec2(fbm(vW.xz * 0.01), fbm(vW.xz * 0.01 + 4.0)) * 6.0;
  float t = uTime * 0.35 + 23.0, aa = smoothstep(260.0, 60.0, d);   // filaments thinner than a pixel far away are averaged, not aliased
  vec2 q = p + w, dq = vec2(0.012, 0.008);
  vec3 c = vec3(caustic(q + dq, t), caustic(q, t), caustic(q - dq, t));
  c = mix(vec3(0.16), min(c, vec3(4.0)), aa);
  float pool = smoothstep(0.35, 0.75, fbm(vW.xz * 0.006 + vec2(uTime * 0.01, 0.0)));                  // the light falls in pools
  float fade = exp(-d / 220.0) * smoothstep(10.0, 40.0, d);
  vec3 col = (uColA * 0.025 + mix(uColA, uColC, 0.7) * c * (0.12 + 0.5 * pool)) * (0.35 + 0.8 * uEnergy + 0.3 * uBeat);
  float a = fade; if (a < 0.003) discard; gl_FragColor = vec4(col * a, 1.0);
}` }));
    this.floor.scale.set(1100, 1, 1100); this.floor.position.y = pathFloor(stage) - 12; this.floor.frustumCulled = false; this.floor.renderOrder = -7; W.add(this.floor);
    this.c = null;
    // the moment: the formations near the stage shatter. The shards fly out on the blast, hang in the air in slow
    // motion for a phrase, then the film runs backward and they fly home and the crystals stand again
    this.NSH = 840; const shg = new THREE.TetrahedronGeometry(1, 0);   // fewer, larger shards: a cloud of many tiny ones read as cotton
    const shS = new Float32Array(this.NSH), shB = new Float32Array(this.NSH); for (let i = 0; i < this.NSH; i++) { shS[i] = rnd(); shB[i] = Math.floor(rnd() * 16); }
    shg.setAttribute('aSeed', new THREE.InstancedBufferAttribute(shS, 1)); shg.setAttribute('aBand', new THREE.InstancedBufferAttribute(shB, 1));
    this.shards = new THREE.InstancedMesh(shg, this.mesh.material, this.NSH); this.shards.frustumCulled = false; this.shards.renderOrder = -2; this.shards.visible = false; W.add(this.shards);
  }
  planShatter() {
    const st = this.stage, mo = st.moment; this.shPlan = mo || null; this.sh = null; if (!mo) return;
    const fr = st.frameAt(mo.t), rnd = rng(71), hit = [];
    for (const { L } of this.clMesh) for (const q of L) { q.hid = false; if (q.t < -50) continue; const d = Math.hypot(q.p.x - fr.p.x, q.p.z - fr.p.z); if (d < 75 && Math.abs(q.t - mo.t) < 9) hit.push([d, q]); }
    hit.sort((a, b) => a[0] - b[0]); const use = hit.slice(0, 14).map(h => h[1]); if (!use.length) return;
    use.forEach(q => (q.hid = true));
    const per = Math.floor(this.NSH / use.length), list = [];
    use.forEach((q, j) => { for (let i = 0; i < per; i++) {
      const a = rnd() * 6.283, rr = Math.sqrt(rnd()) * 1.6 * q.s, y = Math.pow(rnd(), 1.4) * 6.5 * q.s;
      const p0 = new THREE.Vector3(q.p.x + Math.cos(a) * rr, q.p.y + y, q.p.z + Math.sin(a) * rr);
      const out = p0.clone().sub(fr.p); const dist = out.length(); out.normalize(); out.y = Math.abs(out.y) * 0.6 + 0.25 + 0.4 * rnd(); out.normalize();
      const v = out.multiplyScalar((14 + 30 * rnd()) / (1 + dist / 70)).add(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(8));
      const sz = (0.22 + 0.85 * Math.pow(rnd(), 2)) * q.s, ax = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
      list.push({ p0, v, sc: new THREE.Vector3(sz * (0.5 + rnd()), sz * (1.2 + 2 * rnd()), sz * 0.35), ax, spin: (rnd() - 0.5) * 14, q0: new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 6, rnd() * 6, rnd() * 6)) });
    } });
    // reassembly waits a phrase (4 bars, 7–12 s)
    const bar = 4 * 60 / Math.max(60, st.A.tempo); this.sh = { t0: mo.t, tr: mo.t + Math.max(7, Math.min(12, 4 * bar)), list, use };
  }
  shatterF(a, tr) {          // how far along its flight each shard is (0 = in place, 1 = full flight)
    if (a < 0) return 0;
    let f = a < 0.3 ? 0.6 * (1 - Math.pow(1 - a / 0.3, 3)) : 0.6 + 0.4 * (1 - Math.exp(-(a - 0.3) / 2.2));   // blown out, then slow motion
    if (a > tr) { const e = Math.min(1, (a - tr) / 2.4); f *= 1 - e * e * (3 - 2 * e); }                         // the film runs backward
    return f;
  }
  updateShatter(t) {
    if (this.shPlan !== this.stage.moment) this.planShatter();
    const S = this.sh; if (!S) { this.shards.visible = false; return; }
    const a = t - S.t0, tr = S.tr - S.t0, live = a >= 0 && a < tr + 2.4;
    for (const q of S.use) q.hid = live;
    this.shards.visible = live; if (!live) return;
    const f = this.shatterF(a, tr), M = this._shM || (this._shM = new THREE.Matrix4()), Q = new THREE.Quaternion(), P = new THREE.Vector3(), dq = new THREE.Quaternion();
    S.list.forEach((s, i) => { P.copy(s.p0).addScaledVector(s.v, f); dq.setFromAxisAngle(s.ax, s.spin * f); Q.copy(s.q0).premultiply(dq); M.compose(P, Q, s.sc); this.shards.setMatrixAt(i, M); });
    for (let i = S.list.length; i < this.NSH; i++) { M.makeScale(0, 0, 0); this.shards.setMatrixAt(i, M); }
    this.shards.instanceMatrix.needsUpdate = true;
  }
  onDrop(d, t) { if (!d.moment) this.swarmKick = 1; }
  crystalMaterial() {
    return new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, vertexShader: /* glsl */`
attribute vec4 aL; attribute float aK, aSeed, aBand; uniform float uSpec[16]; uniform vec3 uCam; varying vec4 vL; varying vec3 vN, vW, vP, vCo; varying float vK, vGlow, vSeed;
void main() { vL = aL; vK = aK; vSeed = aSeed; vGlow = uSpec[int(aBand)]; mat4 M = modelMatrix * instanceMatrix; vP = position; vCo = (inverse(M) * vec4(uCam, 1.0)).xyz;
  vN = normalize(mat3(M) * normal); vec4 w = M * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
uniform vec3 uCam, uColA, uColB, uColC, uRT; uniform float uEnergy, uBeat, uTime; varying vec4 vL; varying vec3 vN, vW, vP, vCo; varying float vK, vGlow, vSeed;
${NOISE3}
void main() {
  /* every face is a flat cut: its true plane from the pixel neighbours, so each face mirrors its own patch of sky */
  vec3 V = normalize(uCam - vW), Nf = normalize(cross(dFdx(vW), dFdy(vW))), N = normalize(mix(normalize(vN), Nf, 0.85)); if (dot(N, V) < 0.0) N = -N;
  float nv = clamp(dot(N, V), 0.0, 1.0), d = length(uCam - vW), F = 0.045 + 0.955 * pow(1.0 - nv, 5.0);     // quartz, n ≈ 1.54
  // the edges of the hexagonal column and the ridges of its tip catch the light as thin bright lines
  float ang = atan(vL.x, vL.z), e = abs(fract(ang / 1.0472) - 0.5);
  float ed = (0.5 - e) * 1.0472 * length(vL.xz), edge = 1.0 - smoothstep(0.0, 0.035 + fwidth(ed) * 1.5, ed);
  float yn = vL.y / vL.w;                                                                       // 0 at the root, 1 at the tip
  vec3 Rf = reflect(-V, N);
  vec3 env = mix(vec3(0.01, 0.03, 0.04), mix(uColA, vec3(0.75, 0.9, 1.0), 0.5) * 0.28, smoothstep(-0.25, 0.7, Rf.y)) + vec3(0.92, 0.97, 1.0) * pow(max(Rf.y, 0.0), 40.0) * 1.4;
  // the light crossing the crystal: a longer path at grazing angles absorbs toward its body tint; growth lines (phantoms) inside
  float thick = 1.0 / max(nv, 0.12), phantom = smoothstep(0.85, 1.0, sin(vL.y * 2.4 + vSeed * 30.0) * 0.5 + 0.5) * 0.5;
  vec3 body = mix(uColA, uColB, vSeed * 0.5) * (0.015 + 0.02 * thick) * (1.0 + phantom);
  vec3 fire = 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + nv * 2.6 + yn + vSeed * 3.0));  // dispersion at grazing angles
  // what hangs inside: looking in along the (refracted) view ray, milky veils of trapped fluid and a few hair-fine
  // needles (rutile) at different depths, shifting against the faces as the eye moves
  vec3 rdL = normalize(vP - vCo); float inc = 0.0, ndl = 0.0;
  if (d < 140.0) { float sc = 1.0 / max(vL.w, 1.0) * 32.0;
    for (int k = 1; k <= 3; k++) { vec3 q = (vP + rdL * float(k) * 0.35 * vL.w / 9.0) * sc + vSeed * 40.0;
      inc += smoothstep(0.52, 0.7, n3(q * vec3(1.0, 0.35, 1.0)) * 0.6 + n3(q * 2.7) * 0.4) * (0.45 - 0.1 * float(k));
      vec3 qn = q * vec3(4.0, 0.5, 4.0) + float(k) * 5.0; float nn = n3(qn), nw = fwidth(nn) + 1e-3;
      ndl += (1.0 - smoothstep(0.0, 0.012 + nw, abs(nn - 0.5))) * smoothstep(0.62, 0.75, n3(q * 0.7 + 3.0)) * 0.6; } }
  float g = vGlow * vGlow * (0.4 + 0.8 * uEnergy);
  vec3 col = env * F * 0.62 + body * 0.7 + fire * F * 0.16 + (vec3(0.55, 0.62, 0.7) * inc * 0.3 + vec3(0.95, 0.82, 0.55) * ndl * 0.4) * (0.6 + 0.8 * g) * smoothstep(140.0, 60.0, d)
           + fire * edge * 0.12 * (0.4 + 0.6 * F) + mix(uColC, uColA, 0.3) * edge * (0.05 + 0.2 * F + 0.5 * g)
           + mix(uColA, uColC, 0.6) * g * (0.06 + 0.25 * smoothstep(0.3, 1.0, yn)) * (0.5 + 0.5 * vK);   // a sounding crystal lights from the root up
  if (uRT.z > 0.5) col += uColA * uRT.x * (1.0 - smoothstep(0.0, 0.3, yn)) * 1.1 + mix(uColC, vec3(1.0), 0.5) * uRT.y * smoothstep(0.62, 1.0, yn) * (0.45 + 0.9 * edge) * 2.6;   /* a program: the bass lights the roots, the guitar the tips */
  col *= smoothstep(6.0, 24.0, d) * exp(-d / 300.0) * (0.6 + 0.4 * smoothstep(0.0, 0.25, yn)) * 0.8;   /* a crystal right at the lens would only be a veil of light */
  gl_FragColor = vec4(min(col, vec3(1.2)), 1.0);
}` });
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t);
    { const P = st.prog && st.prog.update(t), on = P && P.prog.id === 'bossa' ? 1 : 0;
      if (on) { this._rt = this._rt || [0, 0]; for (const e of P.fresh) { if (e.s === 1) this._rt[0] = Math.max(this._rt[0], 0.6 + 2 * e.v); if (e.s === 0) this._rt[1] = Math.max(this._rt[1], 0.5 + 4 * e.v); }
        this._rt[0] *= Math.exp(-dt * 3.2); this._rt[1] *= Math.exp(-dt * 5.5); this.u.uRT.value.set(this._rt[0], this._rt[1], 1); } else this.u.uRT.value.z = 0; }
    this.floor.position.x = st.camera.position.x; this.floor.position.z = st.camera.position.z;
    this.updateShatter(t);
    { const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), S3 = new THREE.Vector3(), P = new THREE.Vector3();
      for (const { m, L } of this.clMesh) { L.forEach((q, i) => { const k = q.t < -50 ? 1 : riseAt(q.t, t, 9, 2), g = Math.max(0.02, k);
        if (q.hid) { m.setMatrixAt(i, M.makeScale(0, 0, 0)); return; }
        Q.setFromAxisAngle(up, q.r); S3.set(q.s * (0.6 + 0.4 * g), q.s * g, q.s * (0.6 + 0.4 * g)); m.setMatrixAt(i, M.compose(P.copy(q.p), Q, S3)); }); m.instanceMatrix.needsUpdate = true; } }
    this.swarmKick = (this.swarmKick || 0) * Math.exp(-dt / 2.5);
    const want = Math.max(ss(0.5, 0.85, st.energy), st.reveal || 0, this.swarmKick); this.swarmAmt += (want - this.swarmAmt) * (1 - Math.exp(-dt * 1.2));
    this.swarmSpin += dt * (0.25 + 1.1 * st.energy);
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), C = (this.c || fr.p).clone().add(new THREE.Vector3(0, 3, 0));
    this.sw.forEach((p, i) => { const a = p.a + this.swarmSpin * p.w, r = p.r * (1.6 - 0.6 * this.swarmAmt), sc = p.s * this.swarmAmt;
      V.set(C.x + Math.cos(a) * r, C.y + p.y + Math.sin(a * 2 + i) * 2.5, C.z + Math.sin(a) * r);
      Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a); M.compose(V, Q, new THREE.Vector3(sc, sc, sc)); this.swarm.setMatrixAt(i, M); });
    this.swarm.instanceMatrix.needsUpdate = true;
    // the glints answer the spectrum quickly but fall back slowly, like light settling in glass
    const s = this.u.uSpec.value; for (let b = 0; b < 16; b++) s[b] = Math.max(F.spec[b], s[b] - dt * 1.4);
    this.c = this.c ? this.c.lerp(fr.p, 1 - Math.exp(-dt * 1.2)) : fr.p.clone();
    this.shaftU.uGain.value = 0.04 + 0.16 * st.energy;
    this.shafts.forEach((m, i) => { const a = i / 6 * 2 * Math.PI + 0.4 + t * 0.01, r = 55 + 30 * (i % 3);
      m.position.copy(this.c).add(new THREE.Vector3(Math.cos(a) * r, 75, Math.sin(a) * r)); m.rotation.set(0.12 * Math.sin(i * 2.1), 0, 0.12 * Math.cos(i * 1.3)); });
  }
}

// ---------------------------------------------------------------------------------------------- lacquer
// ---------------------------------------------------------------------------------------------- jade palace
// 琼楼玉宇: white-jade towers standing on a sea of cloud under the moon, rising out of the cloud as the stage nears;
// sky lanterns (孔明灯) climb past them. Each lantern is a paper envelope lit from inside by its own flame
// (light falls off as 1/d² from the flame, so the bottom glows and the dome is dim), lifted by buoyancy against
// drag and carried by the wind; when its fuel burns out it cools, slows and sinks into the dark.
// Lanterns are released by the music: each strong drum hit launches one from the point of the membrane that is
// moving most, the sound pressure of each hit pushes the nearby lanterns outward, and the towers send up a
// steady stream in proportion to the loudness. Each tower's windows glow with one frequency band.

// merge non-indexed geometries, each tagged with a material id and its own normalised height (for occlusion)
// a red-crowned crane in flight, local frame +z forward, +x right, +y up; ≈ 1.6× life size (the instance scale brings
// it to life size). Body ids: 0 white, 1 black, 2 red crown, 3 bill, 5 neck (black, white nape)
function craneBodyGeometry() {
  const parts = [], body = new THREE.SphereGeometry(1, 22, 14).scale(0.2, 0.18, 0.55), bp = body.attributes.position;
  for (let i = 0; i < bp.count; i++) { const z = bp.getZ(i); bp.setY(i, bp.getY(i) * (1 + 0.12 * Math.max(0, z / 0.55)) - 0.02 * Math.max(0, z / 0.55)); bp.setX(i, bp.getX(i) * (1 - 0.25 * Math.max(0, -z / 0.55))); }
  body.computeVertexNormals(); parts.push([body, 0]);
  const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.03, 0.38), new THREE.Vector3(0, 0.07, 0.72), new THREE.Vector3(0, 0.05, 1.02), new THREE.Vector3(0, 0.035, 1.22)]);
  const neck = new THREE.TubeGeometry(curve, 24, 1, 10), np = neck.attributes.position, nn = neck.attributes.normal;
  for (let s = 0; s <= 24; s++) { const c = curve.getPointAt(s / 24), r = 0.085 - 0.045 * Math.pow(s / 24, 0.7);
    for (let j = 0; j <= 10; j++) { const i = s * 11 + j; np.setXYZ(i, c.x + nn.getX(i) * r, c.y + nn.getY(i) * r * 1.1, c.z + nn.getZ(i) * r); } }
  neck.computeVertexNormals(); parts.push([neck, 5]);
  parts.push([new THREE.SphereGeometry(1, 14, 10).scale(0.05, 0.052, 0.085).translate(0, 0.04, 1.27), 1]);
  parts.push([new THREE.SphereGeometry(1, 10, 6).scale(0.036, 0.016, 0.045).translate(0, 0.085, 1.265), 2]);
  parts.push([new THREE.ConeGeometry(0.019, 0.2, 7).rotateX(Math.PI / 2).translate(0, 0.035, 1.43), 3]);
  parts.push([new THREE.SphereGeometry(1, 12, 6).scale(0.12, 0.035, 0.2).translate(0, 0.03, -0.55), 0]);
  for (const sx of [-1, 1]) { parts.push([new THREE.CylinderGeometry(0.011, 0.014, 0.8, 5).rotateX(Math.PI / 2 - 0.06).translate(sx * 0.035, -0.07, -0.85), 1]);
    parts.push([new THREE.ConeGeometry(0.025, 0.12, 5).rotateX(-Math.PI / 2).translate(sx * 0.035, -0.095, -1.3), 1]); }
  return mergeParts(parts);
}
// both wings at rest, flat; the shader mirrors x for the left one and bends them at shoulder and wrist.
// aJ = (hand weight, side, kind 0 coverts / 1 black flight feather / 2 white primary, feather index), aC = surface coords
function craneWingGeometry() {
  const P = [], Nm = [], J = [], C = [], I = [];
  const zl = x => 0.1 - 0.05 * Math.pow(Math.max(0, x - 0.14) / 1.36, 1.5) - 0.07 * Math.max(0, x - 0.9) / 0.6, ch = x => 0.4 - 0.16 * Math.min(1, Math.max(0, x - 0.14) / 1.36);
  const sm = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
  for (const side of [1, -1]) {
    const base = P.length / 3, NS = 28, NC = 4;
    for (let i = 0; i <= NS; i++) for (let j = 0; j <= NC; j++) { const x = 0.14 + 1.36 * i / NS, v = j / NC;
      P.push(x, 0.03 * Math.sin(Math.PI * (0.15 + 0.85 * v)) * (1 - 0.6 * i / NS) + 0.006, zl(x) - v * ch(x) * 0.68);   /* coverts: the front two-thirds */ Nm.push(0, 1, 0); J.push(sm(0.78, 1.02, x), side, 0, i / NS); C.push(i / NS, v); }
    for (let i = 0; i < NS; i++) for (let j = 0; j < NC; j++) { const a = base + i * (NC + 1) + j, b = a + NC + 1; I.push(a, b, a + 1, a + 1, b, b + 1); }
    const card = (rx, rz, ry, ang, len, wid, hand, kind, idx) => { const b0 = P.length / 3, dx = Math.cos(ang), dz = Math.sin(ang), wx = -dz, wz = dx;
      for (let q = 0; q <= 5; q++) for (let k = 0; k <= 1; k++) { const tt = q / 5, ww = (k - 0.5) * wid;
        P.push(rx + dx * len * tt + wx * ww, ry - 0.008 - 0.012 * tt * tt, rz + dz * len * tt + wz * ww); Nm.push(0, 1, 0); J.push(hand, side, kind, idx); C.push(k, tt); }
      for (let q = 0; q < 5; q++) { const a = b0 + q * 2; I.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); } };
    for (let q = 0; q < 4; q++) card(0.16 + 0.05 * q, zl(0.2) - 0.22, 0.025 - 0.004 * q, -Math.PI / 2 - 0.3 + 0.08 * q, 0.6 - 0.04 * q, 0.13, 0, 1, q / 4);              // tertials
    for (let q = 0; q < 16; q++) { const x = 0.24 + 0.68 * q / 15; card(x, zl(x) - ch(x) * 0.55, -0.004 - 0.0015 * (q % 2), -Math.PI / 2 + 0.1 + 0.2 * q / 15, 0.42 - 0.05 * q / 15, 0.15, 0, 1, q / 16); }   // secondaries, overlapping like roof tiles
    for (let q = 0; q < 10; q++) { const f = q / 9, x = 0.92 + 0.52 * f; card(x, zl(x) - ch(x) * 0.45, -0.006 - 0.003 * q, -1.05 + 0.95 * f, 0.55 + 0.27 * Math.sin(Math.PI * Math.min(1, f * 1.12)), 0.2 - 0.04 * f, 1, 2, f); }   // primaries: overlapping, only the tips part
  }
  const G = new THREE.BufferGeometry(); G.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); G.setAttribute('normal', new THREE.Float32BufferAttribute(Nm, 3));
  G.setAttribute('aJ', new THREE.Float32BufferAttribute(J, 4)); G.setAttribute('aC', new THREE.Float32BufferAttribute(C, 2)); G.setIndex(I); return G;
}
function mergeParts(parts) {
  let n = 0; const gs = parts.map(([g, m]) => { const q = g.index ? g.toNonIndexed() : g; q.computeBoundingBox(); n += q.attributes.position.count; return [q, m]; });
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), Q = new Float32Array(n * 2), B = new Float32Array(n * 2); let o = 0;
  for (const [g, m] of gs) { const p = g.attributes.position, nm = g.attributes.normal, bb = g.boundingBox, hh = Math.max(1e-4, bb.max.y - bb.min.y);
    for (let i = 0; i < p.count; i++, o++) { P.set([p.getX(i), p.getY(i), p.getZ(i)], o * 3); N.set([nm.getX(i), nm.getY(i), nm.getZ(i)], o * 3); Q[o * 2] = m; Q[o * 2 + 1] = (p.getY(i) - bb.min.y) / hh; B[o * 2] = bb.min.y; B[o * 2 + 1] = hh; } }
  const G = new THREE.BufferGeometry(); G.setAttribute('position', new THREE.BufferAttribute(P, 3)); G.setAttribute('normal', new THREE.BufferAttribute(N, 3)); G.setAttribute('aQ', new THREE.BufferAttribute(Q, 2)); G.setAttribute('aB', new THREE.BufferAttribute(B, 2));
  return G;
}
// a curved hip roof: concave slopes (举折), eaves that sweep up at the four corners (起翘)
function roofGeometry(R, H, lift, N = 22) {
  const g = new THREE.PlaneGeometry(2 * R, 2 * R, N, N).rotateX(-Math.PI / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), d = Math.min(1, Math.max(Math.abs(x), Math.abs(z)) / R), c = Math.min(1, Math.min(Math.abs(x), Math.abs(z)) / R);
    p.setY(i, H * Math.pow(1 - d, 1.8) + lift * Math.pow(c, 3.5) * Math.pow(d, 6)); }
  g.computeVertexNormals(); return g;
}
// a tower of n tiers on a jade terrace with a balustrade; material ids: 0 jade stone, 1 wall/windows, 2 glazed tiles,
// 3 gilt bronze, 4 little palace lanterns hung at the eave corners
function palaceGeometry(n, W0, rnd, roofN = 12) {
  const parts = [], add = (g, m, x, y, z) => { g.translate(x, y, z); parts.push([g, m]); };
  const PW = W0 * 1.5; add(new THREE.BoxGeometry(PW, 1.6, PW), 0, 0, 0.8, 0); add(new THREE.BoxGeometry(PW + 0.6, 0.25, PW + 0.6), 0, 0, 1.72, 0);
  for (const s of [-1, 1]) { add(new THREE.BoxGeometry(PW, 0.12, 0.16), 0, 0, 2.7, s * PW / 2); add(new THREE.BoxGeometry(0.16, 0.12, PW), 0, s * PW / 2, 2.7, 0);
    for (let k = 0; k <= Math.round(PW / 1.6); k++) { const u = -PW / 2 + k * PW / Math.round(PW / 1.6);
      add(new THREE.BoxGeometry(0.2, 1.0, 0.2), 0, u, 2.3, s * PW / 2); add(new THREE.BoxGeometry(0.2, 1.0, 0.2), 0, s * PW / 2, 2.3, u); } }
  let y = 1.85, w = W0;
  for (let i = 0; i < n; i++) {
    const hb = i === 0 ? 4.4 : 3.2 + 0.4 * rnd(); add(new THREE.BoxGeometry(w, hb, w), 1, 0, y + hb / 2, 0);
    if (i > 0) { add(new THREE.BoxGeometry(w + 1.4, 0.22, w + 1.4), 0, 0, y + 0.1, 0);
      for (const s of [-1, 1]) { add(new THREE.BoxGeometry(w + 1.4, 0.5, 0.1), 0, 0, y + 0.45, s * (w + 1.3) / 2); add(new THREE.BoxGeometry(0.1, 0.5, w + 1.4), 0, s * (w + 1.3) / 2, y + 0.45, 0); } }
    add(new THREE.BoxGeometry(w + 0.5, 0.55, w + 0.5), 5, 0, y + hb + 0.27, 0);          // bracket sets (斗拱), gilt and painted
    const R = w / 2 + 1.5 + 0.12 * w, last = i === n - 1, H = last ? 0.55 * R + 1.2 : 0.42 * R, lift = 0.9 + 0.05 * R, y0 = y + hb + 0.5;
    add(roofGeometry(R, H, lift, roofN), 2, 0, y0, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const lx = sx * (R - 0.35), lz = sz * (R - 0.35), ly = y0 + lift - 0.85;   // a six-sided palace lantern (宫灯): paper panels between ribs, gilt caps, a tassel
      add(new THREE.CylinderGeometry(0.24, 0.24, 0.5, 6), 4, lx, ly, lz);
      add(new THREE.CylinderGeometry(0.16, 0.27, 0.09, 6), 3, lx, ly + 0.29, lz); add(new THREE.CylinderGeometry(0.27, 0.16, 0.09, 6), 3, lx, ly - 0.29, lz);
      add(new THREE.CylinderGeometry(0.015, 0.03, 0.32, 4), 3, lx, ly - 0.5, lz);
      add(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 4), 3, lx, y0 + lift - 0.35, lz); }
    if (last) { add(new THREE.CylinderGeometry(0.0, 0.35, 2.2, 12), 3, 0, y0 + H + 1.0, 0); add(new THREE.SphereGeometry(0.5, 16, 10), 3, 0, y0 + H + 0.1, 0); }
    const wn = Math.max(2.4, w * 0.8); y = y0 + H * Math.pow(1 - wn / 2 / R, 1.8) - 0.15; w = wn;
  }
  return { geo: mergeParts(parts), height: y + 4 };
}

// a rock: a subdivided icosahedron pushed out by layered noise, flattened below the waterline; small facets read as fractured stone
function rockGeometry(sx, sy, sz, seed, detail = 4) {
  const g = new THREE.IcosahedronGeometry(1, detail), p = g.attributes.position, r = rng(seed), ox = r() * 50, oz = r() * 50;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.7 + 0.6 * fbm(x * 1.7 + ox, z * 1.7 + y * 1.3 + oz) + 0.18 * fbm(x * 6 + oz, z * 6 + y * 5 + ox);
    p.setXYZ(i, x * sx * k, (y < 0 ? y * 0.25 : y * (0.7 + 0.3 * (1 - Math.abs(x)))) * sy * k, z * sz * k); }
  g.computeVertexNormals(); return g;
}
// average the normals of coincident vertices, so a faceted rock reads as smooth stone (its fine relief comes from the shader)
function smoothNormals(g) {
  const p = g.attributes.position, n = g.attributes.normal, m = new Map(), key = i => `${Math.round(p.getX(i) * 200)},${Math.round(p.getY(i) * 200)},${Math.round(p.getZ(i) * 200)}`;
  for (let i = 0; i < p.count; i++) { const k = key(i), a = m.get(k) || [0, 0, 0]; a[0] += n.getX(i); a[1] += n.getY(i); a[2] += n.getZ(i); m.set(k, a); }
  for (let i = 0; i < p.count; i++) { const a = m.get(key(i)), l = Math.hypot(a[0], a[1], a[2]) || 1; n.setXYZ(i, a[0] / l, a[1] / l, a[2] / l); }
  return g;
}
// a crystal cluster: n hexagonal columns with six-sided pyramidal tips, leaning outward from a shared root.
// Each vertex keeps its column-local position and the column's length (aL), so the shader can find edges and height.
function crystalCluster(n, rnd, big) {
  const P = [], Nn = [], Lc = [], K = [], M = new THREE.Matrix4(), Nm = new THREE.Matrix3(), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const r = (big ? 1.4 : 0.45) * (0.45 + 0.8 * rnd()) * (i === 0 ? 1.4 : 1), h = r * (i === 0 ? 9 : 3 + 7 * rnd()), tip = r * (1.3 + 0.7 * rnd()), az = rnd() * 6.283;
    const tilt = i === 0 ? 0.06 * rnd() : 0.25 + 0.55 * rnd(), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(Math.sin(az), 0, -Math.cos(az)), tilt);
    M.compose(new THREE.Vector3(Math.cos(az), 0, Math.sin(az)).multiplyScalar(i === 0 ? 0 : r * (0.5 + 1.2 * rnd())), q, new THREE.Vector3(1, 1, 1)); Nm.getNormalMatrix(M);
    for (const [geo, k] of [[new THREE.CylinderGeometry(r, r * 1.04, h, 6, 1, true).translate(0, h / 2 - 0.5, 0), 0], [new THREE.ConeGeometry(r, tip, 6).translate(0, h - 0.5 + tip / 2, 0), 1]]) {
      const g = geo.toNonIndexed(), p = g.attributes.position, nm = g.attributes.normal;
      for (let j = 0; j < p.count; j++) { Lc.push(p.getX(j), p.getY(j) + 0.5, p.getZ(j), h + tip); K.push(k);
        v.set(p.getX(j), p.getY(j), p.getZ(j)).applyMatrix4(M); P.push(v.x, v.y, v.z); v.set(nm.getX(j), nm.getY(j), nm.getZ(j)).applyMatrix3(Nm).normalize(); Nn.push(v.x, v.y, v.z); } }
  }
  const G = new THREE.BufferGeometry(); G.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); G.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3));
  G.setAttribute('aL', new THREE.Float32BufferAttribute(Lc, 4)); G.setAttribute('aK', new THREE.Float32BufferAttribute(K, 1)); return G;
}
// the cloud field shared by the cloud geometry and its shading; strong hits' pressure rings lift it (1/√r, damped)
const CLOUD_FN = /* glsl */`
uniform vec4 uMo;   // the moment: centre x, z, start time, strength
float gFine = 0.0;
float moRing(vec2 p) { float a = uTime - uMo.z; if (a < 0.0 || a > 30.0) return 0.0;   // one great blast wave through the cloud sea
  float dd = length(p - uMo.xy), r = 8.0 + 19.0 * a, wd = 5.0 + 1.6 * a, x = dd - r;
  return uMo.w * (exp(-x * x / (wd * wd)) - 0.35 * smoothstep(0.0, -r * 0.8, x) * smoothstep(-r, -r * 0.3, x)) * exp(-a / 9.0) / sqrt(1.0 + dd / 40.0); }
float rings(vec2 p) { float s = 0.0; for (int i = 0; i < 3; i++) { float age = uTime - uHits[i].w; if (age < 0.0 || age > 7.0) continue;
  float dd = length(p - uHits[i].xz), r = 26.0 * age, wd = 2.0 + 1.2 * age;
  s += uHits[i].y * exp(-(((dd - r) / wd) * ((dd - r) / wd))) * exp(-0.55 * age) / sqrt(1.0 + dd / 15.0); } return s; }
float cl(vec2 p) { vec2 q = p + vec2(uTime * 0.9, uTime * 0.35) * (1.0 + uMist * 1.5);
  return fbm(q * 0.012) * 0.62 + fbm(q * 0.045 + 3.1) * 0.3 + vnoise(q * 0.21) * 0.08 + (vnoise(q * 0.55) - 0.5) * 0.045 * gFine + (vnoise(q * 1.4 + 7.0) - 0.5) * 0.02 * gFine + 0.16 * rings(p) + 0.42 * moRing(p); }`;
const JADE_COMMON = /* glsl */`
uniform vec3 uCam, uMoonDir, uFogC, uHaze; uniform float uTime, uCloudY;
vec3 atmos(vec3 col, vec3 w, float keep) {                                     // aerial perspective + mist lying on the cloud sea
  float d = length(uCam - w), f = 1.0 - exp(-d / 240.0), m = exp(-max(w.y - uCloudY, 0.0) / 7.0) * smoothstep(20.0, 120.0, d);
  float a = clamp(f + (1.0 - f) * m * 0.85, 0.0, 1.0) * (1.0 - keep);
  return mix(col, mix(uFogC, uHaze, m), a);
}`;

class JadeWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef, W = stage.world, A = stage.A, Rm = S.width / 2, rnd = rng(77);
    this.cloudY = pathFloor(stage) - 7;
    this.u = { uCam: stage.shared.uCam, uMoonDir: stage.shared.uMoonDir, uTime: stage.shared.uTime, uFogC: { value: new THREE.Color(0x1a2438) }, uHaze: { value: new THREE.Color(0x3a4560) },
      uCloudY: { value: this.cloudY }, uSpec: { value: new Float32Array(16) }, uTierOn: { value: 0 }, uTier: { value: new THREE.Vector3() }, uBeat: stage.shared.uBeat, uEnergy: stage.shared.uEnergy,
      uLamp: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, -1e4, 0, 0)) }, uHits: { value: Array.from({ length: 3 }, () => new THREE.Vector4(0, 0, 0, -99)) }, uMo: { value: new THREE.Vector4(0, 0, -99, 0) } };
    this.hitK = 0;
    // ---- towers: three kinds (a tall tower, a broad hall, a slender pagoda), placed along the route clear of it
    const kinds = [palaceGeometry(4, 10, rnd), palaceGeometry(2, 15, rnd), palaceGeometry(6, 7, rnd), palaceGeometry(4, 10, rnd, 6), palaceGeometry(2, 15, rnd, 6), palaceGeometry(6, 7, rnd, 6)];
    const T = A.duration, pl = [[], [], [], [], [], []];
    // a city, not a row: towers on both sides in two loose rows, at varied heights, then a deep skyline behind
    for (let t = 1.5; t < T + 6; t += 2.6 + 2.6 * rnd()) for (const side of [-1, 1]) for (let row = 0; row < 2; row++) {
      if (rnd() < (row ? 0.35 : 0.25)) continue;
      const fr = stage.frameAt(Math.min(t + rnd() * 2, T)), k = Math.floor(rnd() * 3), half = [10, 15, 7][k] * 0.75 + 2;
      const p = fr.p.clone().addScaledVector(fr.bin, side * (Rm + half + 30 + (row ? 55 + 70 * rnd() : 30 * rnd()))).addScaledVector(fr.tan, (rnd() - 0.5) * 14); p.y = this.cloudY - 1.0 - 4 * rnd();
      if (!clearOfPath(stage, p, Rm + half + 9)) continue;
      pl[k].push({ p, t: nearestTime(stage, p), s: 0.75 + 0.6 * rnd(), r: Math.floor(rnd() * 4) * Math.PI / 2 + (rnd() - 0.5) * 0.3, b: 2 + Math.floor(rnd() * 12), far: 0 });
    }
    for (let i = 0; i < 170; i++) {                                                 // the far ones: a skyline of towers in the haze
      const t = rnd() * T, fr = stage.frameAt(t), side = rnd() < 0.5 ? -1 : 1, k = Math.floor(rnd() * 3);
      const p = fr.p.clone().addScaledVector(fr.bin, side * (120 + 240 * rnd())).addScaledVector(fr.tan, (rnd() - 0.5) * 120); p.y = this.cloudY - 2 - 10 * rnd();
      if (!clearOfPath(stage, p, 70)) continue;
      pl[k + 3].push({ p, t: -99, s: 1.4 + 1.8 * rnd(), r: rnd() * 6.3, b: Math.floor(rnd() * 16), far: 1 });
    }
    this.towers = []; this.tops = [];
    kinds.forEach((K, k) => {
      const L = pl[k], n = Math.max(1, L.length), geo = K.geo, aI = new Float32Array(n * 4);
      L.forEach((q, i) => { aI.set([q.t, q.b, rnd(), q.far], i * 4); this.tops.push({ p: q.p, h: K.height * q.s, t: q.t, far: q.far }); });
      geo.setAttribute('aI', new THREE.InstancedBufferAttribute(aI, 4));
      const mesh = new THREE.InstancedMesh(geo, this.towerMaterial(), n); mesh.count = L.length; mesh.frustumCulled = false; mesh.renderOrder = -5;
      this.towers.push({ mesh, L, H: K.height }); W.add(mesh);
    });
    // ---- the sea of cloud below, and a thinner, faster layer of mist above it
    const mk = (alpha, order, seg) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400, seg, seg).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: this.cloudVert(),
      uniforms: { ...this.u, uMist: { value: alpha } }, transparent: alpha > 0, depthWrite: alpha === 0, fragmentShader: this.cloudFrag() }));
      m.frustumCulled = false; m.renderOrder = order; W.add(m); return m; };
    this.sea = mk(0, -7, 280); this.mist = mk(1, 14, 2); this.cloudStep = 1400 / 280;
    // ---- the sky full of lanterns: thousands far off, drifting up on the wind (more of them lit as the music swells)
    const NF = (window.matchMedia && matchMedia('(pointer: coarse)').matches) ? 1500 : 3500, fp = new Float32Array(NF * 3), fr_ = rng(11);
    for (let i = 0; i < NF * 3; i++) fp[i] = fr_();
    const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.BufferAttribute(fp, 3));
    this.fieldU = { ...this.u, uFrac: { value: 0.5 }, uPixel: stage.shared.uPixel };
    this.field = new THREE.Points(fg, new THREE.ShaderMaterial({ uniforms: this.fieldU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: /* glsl */`
uniform vec3 uCam; uniform float uTime, uCloudY, uFrac, uPixel; uniform vec4 uMo; varying float vI, vR;
void main() {
  vec3 s = position; vR = s.z;
  float H = 190.0, y = uCloudY + 3.0 + mod(s.y * H + uTime * (0.6 + 0.9 * fract(s.x * 7.31)), H);
  vec2 base = s.xz * 560.0 + vec2(0.7, 0.3) * uTime, xz = uCam.xz + mod(base - uCam.xz + 280.0, 560.0) - 280.0;   // world-fixed, wrapped round the camera
  vec3 W = vec3(xz.x, y, xz.y); float d = length(uCam - W);
  // the moment: a wave of ignition runs out from the stage and lights every lantern in the sky, flaring as it passes
  float ma = uTime - uMo.z, mr = length(xz - uMo.xy), mf = ma * 24.0;
  float mlit = ma > 0.0 ? uMo.w * step(mr, mf) * (1.0 - smoothstep(32.0, 48.0, ma)) * (1.0 + 2.2 * exp(-(((mr - mf) / 14.0) * ((mr - mf) / 14.0)))) : 0.0;
  vI = max(step(fract(s.x * 13.7 + s.z * 3.1), uFrac), mlit) * smoothstep(30.0, 70.0, d) * exp(-d / 300.0) * smoothstep(0.0, 12.0, y - uCloudY) * smoothstep(H, H - 25.0, y - uCloudY - 3.0);
  vec4 mv = viewMatrix * vec4(W, 1.0); gl_Position = projectionMatrix * mv;
  gl_PointSize = vI < 0.001 ? 0.0 : clamp(1300.0 * uPixel * (0.8 + 0.5 * s.z) / max(-mv.z, 1.0), 1.0, 6.0);
}`, fragmentShader: /* glsl */`
uniform float uTime; varying float vI, vR;
void main() { vec2 c = gl_PointCoord - 0.5; float r = length(c * vec2(1.45, 1.0)) * 2.0; if (r > 1.0 || vI < 0.001) discard;
  float base = 0.55 + 0.75 * smoothstep(-0.35, 0.4, c.y);                              // gl_PointCoord.y runs down: the flame end glows most
  vec3 col = mix(vec3(1.0, 0.62, 0.28), vec3(1.0, 0.42, 0.16), vR) * base * (0.5 + 0.9 * smoothstep(0.7, 0.0, r)) * (0.85 + 0.15 * sin(uTime * 9.0 + vR * 60.0));
  gl_FragColor = vec4(col * vI * 1.3 * smoothstep(1.0, 0.4, r), 1.0); }` }));
    this.field.frustumCulled = false; this.field.renderOrder = -4; W.add(this.field);
    // ---- strings of red palace lanterns hung across the route; each lantern is a pendulum (ω = √(g/L)) that the hits set swinging
    const hg = mergeParts([[new THREE.SphereGeometry(0.42, 16, 12).scale(1, 1.15, 1), 0], [new THREE.CylinderGeometry(0.22, 0.26, 0.1, 12).translate(0, 0.5, 0), 1],
      [new THREE.CylinderGeometry(0.26, 0.22, 0.1, 12).translate(0, -0.5, 0), 1], [new THREE.CylinderGeometry(0.03, 0.06, 0.55, 6).translate(0, -0.85, 0), 2]]);
    this.ropes = []; this.hang = [];
    for (let t = 4; t < T - 1; t += 8 + 4 * rnd()) {
      const fr = stage.frameAt(t), span = Rm + 14 + 6 * rnd(), y0 = fr.p.y + 16 + 4 * rnd(), sag = 3 + 1.5 * rnd(), K = 12;
      const A0 = fr.p.clone().addScaledVector(fr.bin, -span), B0 = fr.p.clone().addScaledVector(fr.bin, span), sw = fr.tan.clone().setY(0).normalize();
      const at = u => A0.clone().lerp(B0, u).setY(y0 - sag * (1 - (2 * u - 1) ** 2));
      const rp = []; for (let i = 0; i <= 24; i++) rp.push(at(i / 24));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(rp), new THREE.LineBasicMaterial({ color: 0x2a1c16, transparent: true, opacity: 0.8 })); line.frustumCulled = false; W.add(line);
      for (let k = 0; k < K; k++) { const u = (k + 0.5 + (rnd() - 0.5) * 0.3) / K, L = 0.6 + 2.4 * rnd();
        this.hang.push({ a: at(u), L, sw, th: (rnd() - 0.5) * 0.1, om: 0, ph: rnd() * 6.3, c: rnd() < 0.75 ? 0 : 1, p: fr.p.clone() }); }
    }
    const NH = Math.max(1, this.hang.length), hc = new Float32Array(NH * 2); this.hang.forEach((h, i) => { hc[i * 2] = h.c; hc[i * 2 + 1] = h.ph; });
    hg.setAttribute('aC', new THREE.InstancedBufferAttribute(hc, 2));
    this.hangB = new Float32Array(NH); hg.setAttribute('aB', new THREE.InstancedBufferAttribute(this.hangB, 1));   // 乐器化身: each lantern breathes with the drums
    this.hangMesh = new THREE.InstancedMesh(hg, new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: /* glsl */`
attribute vec2 aQ, aC; attribute float aB; varying vec3 vP, vN, vW; varying vec2 vC; varying float vK, vB;
void main() { vP = position; vK = aQ.x; vC = aC; vB = aB; mat4 M = modelMatrix * instanceMatrix; vN = normalize(mat3(M) * normal); vec4 w = M * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
${JADE_COMMON}
varying vec3 vP, vN, vW; varying vec2 vC; varying float vK, vB;
void main() {
  vec3 V = normalize(uCam - vW), N = normalize(vN); float d = length(uCam - vW); if (d < 1.5) discard;
  float fl = 0.88 + 0.12 * sin(uTime * 10.0 + vC.y * 20.0); vec3 col;
  if (vK < 0.5) { float a = atan(vP.z, vP.x);
    float ribs = 1.0 - 0.4 * smoothstep(0.92, 1.0, abs(fract(a * 1.5915 + 0.5) - 0.5) * 2.0);           // ten bamboo ribs
    vec3 paper = vC.x < 0.5 ? vec3(1.0, 0.22, 0.07) : vec3(1.0, 0.6, 0.22);
    col = paper * (0.9 + 1.6 * pow(abs(dot(N, V)), 1.5)) * ribs * fl * (0.75 + 0.25 * smoothstep(-0.5, 0.2, vP.y)) * (0.62 + 1.1 * vB);
    col = mix(col, col + vec3(1.0, 0.75, 0.4) * 0.6 * vB * vB, 0.5); }
  else if (vK < 1.5) col = vec3(0.6, 0.42, 0.18) * (0.08 + 0.25 * pow(max(dot(reflect(-V, N), normalize(uMoonDir)), 0.0), 20.0));
  else col = vec3(0.5, 0.06, 0.03) * 0.5;
  gl_FragColor = vec4(atmos(col, vW, 0.4), 1.0);
}` }), NH);
    this.hangMesh.count = this.hang.length; this.hangMesh.frustumCulled = false; this.hangMesh.renderOrder = 7; W.add(this.hangMesh);
    const sg2 = new THREE.BufferGeometry(); this.strP = new Float32Array(NH * 6); sg2.setAttribute('position', new THREE.BufferAttribute(this.strP, 3).setUsage(THREE.DynamicDrawUsage));
    this.strings = new THREE.LineSegments(sg2, new THREE.LineBasicMaterial({ color: 0x3a2418, transparent: true, opacity: 0.7 })); this.strings.frustumCulled = false; W.add(this.strings);
    this.hangHit = -99;
    // ---- sky lanterns
    this.NL = 640;
    const lat = [], prof = [[0.33, 0], [0.36, 0.25], [0.40, 0.55], [0.43, 0.85], [0.44, 1.02], [0.42, 1.14], [0.36, 1.24], [0.26, 1.31], [0.13, 1.35], [0.0, 1.36]];
    for (let i = 0; i < prof.length - 1; i++) { const [r0, y0] = prof[i], [r1, y1] = prof[i + 1]; for (let s = 0; s < 2; s++) { const f = s / 2; lat.push(new THREE.Vector2(r0 + (r1 - r0) * f, y0 + (y1 - y0) * f)); } }
    lat.push(new THREE.Vector2(0, 1.36));
    const paper = new THREE.LatheGeometry(lat, 28), ring = new THREE.TorusGeometry(0.33, 0.016, 5, 28).rotateX(Math.PI / 2),   /* 360 of them every frame: ~4k vertices each, still round */
      bar1 = new THREE.BoxGeometry(0.66, 0.012, 0.012).translate(0, 0.02, 0), bar2 = new THREE.BoxGeometry(0.012, 0.012, 0.66).translate(0, 0.02, 0), fuel = new THREE.CylinderGeometry(0.06, 0.06, 0.04, 16).translate(0, 0.03, 0);
    const lg = mergeParts([[paper, 0], [ring, 1], [bar1, 1], [bar2, 1], [fuel, 2]]);
    // the merge's normalised height is per part; the paper needs its own local height, which is position.y
    this.lanI = new Float32Array(this.NL * 4); lg.setAttribute('aL', new THREE.InstancedBufferAttribute(this.lanI, 4).setUsage(THREE.DynamicDrawUsage));
    this.lanterns = new THREE.InstancedMesh(lg, new THREE.ShaderMaterial({ uniforms: this.u, side: THREE.DoubleSide, vertexShader: /* glsl */`
attribute vec2 aQ; attribute vec4 aL; varying vec3 vP, vN, vW; varying vec4 vL; varying float vK;
void main() { vP = position; vK = aQ.x; vL = aL; mat4 M = modelMatrix * instanceMatrix; vN = normalize(mat3(M) * normal); vec4 w = M * vec4(position, 1.0); vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w; }`, fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}

${JADE_COMMON}
varying vec3 vP, vN, vW; varying vec4 vL; varying float vK;
float h21(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 15731.7); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main() {
  if (vL.w < 0.001) discard;
  float d = length(uCam - vW); if (d < 1.6 + 1.2 * h21(gl_FragCoord.xy)) discard;          // never a paper wall over the lens
  float seed = vL.y, fl = vL.x * (0.86 + 0.08 * sin(uTime * 11.0 + seed * 40.0) + 0.06 * sin(uTime * 23.0 + seed * 13.0));
  vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(uMoonDir);
  vec3 tint = seed < 0.62 ? vec3(1.0, 0.80, 0.52) : seed < 0.86 ? vec3(1.0, 0.56, 0.16) : vec3(0.95, 0.30, 0.10);   // cream, saffron or red paper
  vec3 col;
  if (vK < 0.5) {
    vec3 f = vec3(0.0, 0.09, 0.0) - vP; float r2 = dot(f, f);
    vec4 wickNote=acousticAt(.011*length(vW-uEmitter)+seed*.16);
    float flameLift=.75+.45*wickNote.y+.24*wickNote.w;
    float E=fl*.11*flameLift/(r2+.02);                                                     // the flame lights the paper as 1/d²
    float a = atan(vP.z, vP.x), rb = abs(fract(a / 6.2831 * 8.0) - 0.5) * 2.0, rw = fwidth(a / 6.2831 * 8.0) * 2.0 + 0.02;
    float rib = 1.0 - 0.55 * (1.0 - smoothstep(0.0, rw + 0.04, 1.0 - rb));                   // bamboo strips shadow the paper
    float sd = abs(fract(vP.y / 0.45 + 0.5) - 0.5) * 0.45;                                   // distance to a paper seam, in metres
    float seam = 1.0 - 0.3 * (1.0 - smoothstep(0.0, fwidth(vP.y) * 1.5 + 0.006, sd));
    float fib = 0.82 + 0.18 * vn(vec2(a * 30.0, vP.y * 40.0)) + 0.08 * vn(vec2(a * 120.0, vP.y * 160.0));
    float paperAA=1.-smoothstep(.15,1.,length(fwidth(vec2(a*30.,vP.y*40.))));
    fib=mix(.95,fib,paperAA);
    rib=mix(.94,rib,1.-smoothstep(.14,.67,rw));
    E*=.78+.22*smoothstep(.03,.5,abs(vP.y));
    float scorch = mix(0.5, 1.0, smoothstep(0.0, 0.14, vP.y + 0.03 * vn(vec2(a * 9.0, 0.0))));   // the rim above the flame is browned
    float fold=vn(vec2(a*7.,vP.y*19.));
    vec3 trans=tint*tint*E*rib*seam*fib*scorch*mix(vec3(.72,.59,.47),vec3(1.08),smoothstep(.08,.82,fold+.36*vP.y));
    trans*=1.-.26*smoothstep(28.,128.,d);                                // light through one sheet of paper
    vec3 Nw = normalize(N + 0.12 * (vec3(vn(vec2(a * 14.0, vP.y * 9.0)), 0.0, vn(vec2(a * 14.0 + 7.0, vP.y * 9.0))) - 0.5));   // paper is never smooth
    vec3 refl = tint * (0.02 + 0.06 * max(dot(Nw, L), 0.0)) + vec3(0.5, 0.6, 0.8) * 0.06 * pow(1.0 - abs(dot(Nw, V)), 3.0);
    col = gl_FrontFacing ? trans * 2.2 + refl + tint * 0.05 * fl                             // outside: through the paper
                         : tint * E * 1.4 * rib * fib * scorch;                              // inside, seen through the open bottom: lit directly
  } else if (vK < 1.5) col = vec3(0.12, 0.07, 0.03) * (0.15 + 2.5 * fl);                  // bamboo ring and cross bars
  else col = vec3(1.0, 0.55, 0.18) * fl * 9.0 + vec3(1.0, 0.85, 0.6) * fl * 6.0 * ((max(-V.y, 0.0)) * (max(-V.y, 0.0)));   // the burning fuel cake, seen from below
  col = atmos(col*vec3(1.16,0.89,0.65), vW, 0.35 * fl);
  gl_FragColor = vec4(col, 1.0);
}` }), this.NL);
    this.lanterns.frustumCulled = false; this.lanterns.renderOrder = 6; W.add(this.lanterns);
    this.lan = Array.from({ length: this.NL }, () => ({ p: new THREE.Vector3(0, -1e4, 0), v: new THREE.Vector3(), age: 1e9, life: 1, s: 1, seed: 0, ph: 0, on: false, inf: 1 }));
    this.lanIdx = 0; this.lanHit = -99; this.rnd = rng(5); this.spawnAcc = 0; this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler();
    // the sky is already full of lanterns released before the music began
    const fr0 = stage.frameAt(0);
    for (let i = 0; i < 190; i++) { const L = this.slot(), a = this.rnd() * 6.283, r = 14 + 110 * Math.sqrt(this.rnd());
      L.p.copy(fr0.p).add(new THREE.Vector3(Math.cos(a) * r, this.cloudY + 2 + 42 * this.rnd() - fr0.p.y, Math.sin(a) * r)); this.launch(L, L.p, 0.2 + 0.5 * this.rnd(), 0); L.age = 4 + 30 * this.rnd(); L.v.y = 1.3; }
  }
  towerMaterial() {
    return new THREE.ShaderMaterial({ uniforms: this.u, side: THREE.DoubleSide, vertexShader: /* glsl */`
attribute vec2 aQ, aB; attribute vec4 aI; uniform vec3 uCam; varying vec3 vP, vNo, vN, vW, vCo; varying vec2 vQ, vB; varying vec4 vI;
void main() { vP = position; vNo = normal; vQ = aQ; vB = aB; vI = aI; mat4 M = modelMatrix * instanceMatrix; vCo = (inverse(M) * vec4(uCam, 1.0)).xyz; vN = normalize(mat3(M) * normal); vec4 w = M * vec4(position, 1.0); vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w; }`, fragmentShader: /* glsl */`
${JADE_COMMON}
uniform float uSpec[16], uBeat, uEnergy, uTierOn; uniform vec3 uTier;
varying vec3 vP, vNo, vN, vW, vCo; varying vec2 vQ, vB; varying vec4 vI;
float h21(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 15731.7); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float band(float x, float a, float b) { float w = fwidth(x) + 1e-4; return smoothstep(a - w, a + w, x) * smoothstep(b + w, b - w, x); }
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(uMoonDir); if (!gl_FrontFacing) N = -N;
  float ndl = max(dot(N, L), 0.0), wrap = (dot(N, L) + 0.5) / 1.5, sky = 0.5 + 0.5 * N.y, fr = pow(1.0 - abs(dot(N, V)), 4.0);
  int bi = int(vI.y); float lvl = 0.0; for (int i = 0; i < 16; i++) if (i == bi) lvl = uSpec[i];
  if (uTierOn > 0.5) { float hy = vW.y - uCloudY; lvl = hy < 14.0 ? uTier.x : (hy < 28.0 ? uTier.y : uTier.z); }   /* a program: low storeys cello, middle viola, high violin */
  float near = vI.w > 0.5 ? 0.0 : exp(-(((uTime - vI.x) / 5.0) * ((uTime - vI.x) / 5.0)));
  float glowL = (uTierOn > 0.5 ? 0.08 + 1.5 * lvl : 0.55 + 1.0 * lvl + 0.5 * near) * (0.9 + 0.2 * uBeat);   /* a program: the storey's own instrument is its whole light */
  vec3 moon = vec3(0.62, 0.70, 0.90), amb = mix(vec3(0.05, 0.035, 0.03), vec3(0.10, 0.13, 0.22), sky), warm = vec3(1.0, 0.62, 0.28);
  float m = vQ.x; vec3 col; float keep = 0.0;
  if (m < 0.5) {                                                                           // white jade: soft, wrapped light, faint cloudy veins
    float vein = vn(vW.xz * 0.6 + vW.y * 0.3) * 0.6 + vn(vW.xy * 2.3) * 0.4;
    float streak = vn(vec2(vW.x * 3.0 + vW.z * 3.0, vW.y * 0.25)) * vn(vec2(vW.x * 0.7, vW.z * 0.7));   // rain streaks down the stone
    vec3 jade = mix(vec3(0.46, 0.50, 0.45), vec3(0.62, 0.65, 0.59), vein) * (0.8 + 0.2 * streak) * (0.75 + 0.25 * smoothstep(0.0, 0.6, vQ.y));
    col = jade * (moon * max(wrap, 0.0) * 0.55 + amb * 1.4) + moon * pow(max(dot(reflect(-V, N), L), 0.0), 40.0) * 0.25 + jade * moon * fr * 0.25;
    float s0 = abs(vNo.x) > 0.5 ? vP.z : vP.x, side0 = step(abs(vNo.y), 0.5);
    float groove = (band(vQ.y, 0.17, 0.21) + band(vQ.y, 0.79, 0.83)) * side0;                // carved mouldings of the plinth (须弥座)
    float petal = band(vQ.y, 0.32, 0.68) * side0, pu = abs(fract(s0 / 0.55) - 0.5) * 2.0, pv = (vQ.y - 0.32) / 0.36;
    float lotus = petal * (0.8 + 0.2 * smoothstep(0.0, 0.5, 1.0 - pu - 0.6 * pv)) * (1.0 - 0.4 * band(pu, 0.9, 1.0));
    col *= (1.0 - 0.45 * groove) * mix(1.0, lotus, petal);
    col += jade * warm * glowL * 0.06 * (1.0 - vQ.y);                                     // warm light from the doors on the stone
    col *= 0.55 + 0.45 * smoothstep(0.0, 0.35, vQ.y);                                     // occlusion where it meets what it carries
  } else if (m < 1.5) {                                                                    // walls: jade columns and lintels, lattice doors lit from inside
    float s = abs(vNo.x) > 0.5 ? vP.z : vP.x, bay = fract(s / 2.2 + 0.5);
    float col_ = 1.0 - band(bay, 0.16, 0.84), lintel = step(0.8, vQ.y) + step(vQ.y, 0.1), panel = band(bay, 0.3, 0.7) * band(vQ.y, 0.22, 0.7);
    vec2 g = vI.z > 0.5 ? vec2(s / 0.36, vP.y / 0.36) : vec2((s + vP.y) / 0.42, (s - vP.y) / 0.42);
    float lat = max(band(abs(fract(g.x) - 0.5), 0.0, 0.05), band(abs(fract(g.y) - 0.5), 0.0, 0.05));
    float cx = bay < 0.5 ? bay / 0.16 : (1.0 - bay) / 0.16, round_ = col_ * (0.7 + 0.3 * sin(clamp(cx, 0.0, 1.0) * 1.5708));
    float door = (1.0 - col_) * (1.0 - lintel) * step(abs(vNo.y), 0.5) * mix(0.25, 1.0, panel);   // lattice doors; the lit paper is in the middle panels
    float flick = 0.9 + 0.1 * vn(vec2(vI.z * 50.0 + floor(s / 2.2) * 3.1, uTime * 2.0));
    float wst = 0.8 + 0.2 * vn(vec2(s * 2.0, vP.y * 0.3) + vI.z * 9.0);
    vec3 jade = mix(vec3(0.52, 0.55, 0.50) * wst, vec3(0.20, 0.075, 0.05), col_ * (1.0 - lintel)) * (moon * max(wrap, 0.0) * 0.5 + amb * 1.4) + warm * glowL * 0.05;   // rosewood columns, jade lintels
    // behind each door is a real room, traced per pixel (interior mapping): a box one bay wide, the wall's height and
    // 2.4 m deep, so its back wall, side walls, ceiling and floor shift in true perspective as the camera moves past
    vec3 paper = vec3(0.0);
    if (door > 0.001) {                                                            // only behind a door: columns and lintels skip the trace
    vec3 nO = normalize(vNo), tA = abs(nO.x) > 0.5 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0), rd = normalize(vP - vCo);
    float da = dot(rd, tA), db = rd.y, dc = max(-dot(rd, nO), 1e-3);
    float kA = floor(s / 2.2 + 0.5), loA = (kA - 0.5) * 2.2, hiA = loA + 2.2, loB = vB.x + 0.1 * vB.y, hiB = vB.x + 0.8 * vB.y, Dp = 2.4;
    float ta = (da > 0.0 ? hiA - s : loA - s) / (abs(da) < 1e-4 ? 1e-4 : da), tb = (db > 0.0 ? hiB - vP.y : loB - vP.y) / (abs(db) < 1e-4 ? 1e-4 : db), tc = Dp / dc;
    float tt = min(tc, min(abs(ta), abs(tb)));
    float ha = s + da * tt, hb = vP.y + db * tt, hc = dc * tt;                    // hit point: across, up, depth
    float rid = fract(sin(kA * 12.9898 + floor(vB.x) * 7.13 + vI.z * 91.7) * 43758.5);
    float lit = (rid < 0.18 ? 0.12 : 0.6 + 0.6 * rid) * glowL * flick;            // some rooms are dark
    vec3 lamp = vec3((loA + hiA) * 0.5, hiB - 0.6, Dp * 0.5), hp = vec3(ha, hb, hc);
    float fall = 1.6 / (0.6 + dot(hp - lamp, hp - lamp) * 0.35);
    vec3 room;
    if (tt == tc) { float u = (ha - loA) / 2.2, v = (hb - loB) / max(hiB - loB, 0.1);           // back wall: plaster, a hanging scroll
      float scroll = step(abs(u - 0.5), 0.13) * step(0.25, v) * step(v, 0.85);
      room = mix(vec3(0.95, 0.66, 0.40), vec3(0.55, 0.42, 0.30), scroll) * fall; }
    else if (tt == abs(tb)) room = (db > 0.0 ? vec3(0.22, 0.09, 0.05) * 0.6 : vec3(0.45, 0.22, 0.11)) * fall;   // ceiling beams, wooden floor
    else room = vec3(0.70, 0.43, 0.26) * fall * 0.8;                                                           // side walls
    room *= 1.0 - 0.6 * smoothstep(0.4, 1.0, hc / Dp) * 0.5;
    vec3 rl = vec3(s, vP.y, 0.0), rdl = vec3(da, db, dc); vec3 w2 = lamp - rl; float tl = max(dot(w2, rdl), 0.0);
    float lampGlow = exp(-dot(w2 - rdl * tl, w2 - rdl * tl) * 9.0) * 2.5;           // the lamp itself, seen along the ray
    room = (room + vec3(1.0, 0.6, 0.3) * lampGlow) * warm * lit;
    paper = mix(room, warm * lit * 0.5, 0.12) * (1.0 - 0.85 * lat);
    }
    col = mix(jade * mix(1.0, round_, col_), paper + jade * 0.1, door);
    col *= 0.3 + 0.7 * smoothstep(1.0, 0.65, vQ.y) * smoothstep(0.0, 0.15, vQ.y) + 0.6 * door;   // shadow of the eaves
    keep = door * 0.4;
  } else if (m < 2.5) {                                                                    // glazed tiles: rows of half-round tiles catch the moon
    vec3 P = vP; float ax = abs(N.x) > abs(N.z) ? 1.0 : 0.0;
    float across = ax > 0.5 ? P.z : P.x, ph = fract(across / 0.36) - 0.5;
    vec3 Nt = normalize(N + 0.45 * ph * (ax > 0.5 ? vec3(0, 0, 1) : vec3(1, 0, 0)));
    float spec = pow(max(dot(reflect(-V, Nt), L), 0.0), 90.0), ridge = band(abs(abs(P.x) - abs(P.z)), -1.0, 0.18);
    vec2 tid = vec2(floor(across / 0.36), floor(P.y / 0.16)); float course = band(fract(P.y / 0.16), 0.0, 0.1);
    vec3 glaze = vec3(0.035, 0.085, 0.095) * (0.85 + 0.3 * h21(tid));                          // every tile fired a little differently
    vec3 tile = glaze * (0.4 + 0.6 * smoothstep(0.5, 0.2, abs(ph))) * (1.0 - 0.35 * course) * (amb * 3.0 + moon * ndl * 0.6);
    col = tile + moon * spec * (0.9 - 0.5 * course) + vec3(0.55, 0.6, 0.7) * fr * 0.08;
    float cap = band(vQ.y, 0.0, 0.035) * (1.0 - smoothstep(0.1, 0.16, abs(ph)));               // round end caps along the eave
    col = mix(col, vec3(0.07, 0.15, 0.15) * (amb * 3.0 + moon * 0.5) + vec3(0.85, 0.62, 0.28) * 0.15 * band(abs(ph), 0.0, 0.04), cap);
    col = mix(col, vec3(0.78, 0.81, 0.76) * (moon * max(wrap, 0.0) * 0.6 + amb * 1.3), ridge);
    if (dot(normalize(vN), vec3(0.0, 1.0, 0.0)) * (gl_FrontFacing ? 1.0 : -1.0) < 0.0)   // underside: painted rafters lit warm by the windows
      col = mix(vec3(0.05, 0.035, 0.028), vec3(0.075, 0.04, 0.03), smoothstep(0.35, 0.5, abs(fract(across / 0.5) - 0.5))) * (0.35 + 0.9 * glowL) * warm + vec3(0.02, 0.05, 0.05) * band(fract(across / 0.5), 0.0, 0.12) * glowL;
  } else if (m < 3.5) {                                                                    // gilt bronze
    vec3 gold = vec3(0.85, 0.62, 0.28);
    col = gold * (amb * 1.5 + moon * ndl * 0.45) + gold * pow(max(dot(reflect(-V, N), L), 0.0), 30.0) * 1.2 + gold * warm * glowL * 0.25 * (1.0 - vQ.y);
  } else if (m < 4.5) {                                                                    // palace lanterns: red paper panels lit from within, dark ribs at the six edges
    float side = step(abs(vNo.y), 0.5);
    float pa = atan(vNo.z, vNo.x) / 1.0472 + 0.5, rib = band(abs(fract(pa) - 0.5), 0.44, 0.5) * side;            /* the six ribs */
    vec3 paper = vec3(1.0, 0.32, 0.1) * (0.9 + 1.4 * glowL) * (0.55 + 0.45 * pow(abs(dot(N, V)), 0.6));       /* brightest face-on, where the light passes straight through */
    col = mix(paper, vec3(0.08, 0.03, 0.02) * (amb * 2.0 + warm * glowL * 0.3), rib); keep = 0.5; }
  else {                                                                                   // bracket sets, painted teal and blue with gold outlines (彩画)
    float s = abs(vNo.x) > 0.5 ? vP.z : vP.x, b = fract(s / 0.8), k = mod(floor(s / 0.8), 2.0);
    vec3 paint = mix(vec3(0.03, 0.10, 0.09), vec3(0.03, 0.055, 0.12), k) * (0.75 + 0.25 * vn(vec2(s * 4.0, vQ.y * 3.0)));
    /* each bay holds one bracket set: a block (斗) at the bottom, arms (拱) stepping wider above it, the space
       between the sets in deep shadow under the eave */
    float yb = vQ.y, hwB = yb < 0.34 ? 0.13 : (yb < 0.67 ? 0.3 : 0.44), inB = band(abs(b - 0.5), 0.0, hwB) * step(abs(vNo.y), 0.5);
    float step_ = band(yb, 0.31, 0.37) + band(yb, 0.64, 0.7);
    float edge = band(b, 0.0, 0.05) + band(b, 0.95, 1.0) + band(vQ.y, 0.0, 0.1) + band(vQ.y, 0.9, 1.0), dot_ = 1.0 - smoothstep(0.08, 0.11, length(vec2(b - 0.5, (vQ.y - 0.5) * 0.7)));
    float gm = clamp(edge + dot_, 0.0, 1.0) * step(abs(vNo.y), 0.5);
    vec3 lightI = amb * 1.6 + moon * max(wrap, 0.0) * 0.4 + warm * glowL * 0.3;
    col = mix(paint * lightI, vec3(0.62, 0.45, 0.22) * (lightI * 1.1 + moon * pow(max(dot(reflect(-V, N), L), 0.0), 30.0)), gm * 0.8);
    col = mix(vec3(0.006, 0.006, 0.008) + warm * glowL * 0.012, col * (1.0 - 0.35 * step_), max(inB, 1.0 - step(abs(vNo.y), 0.5)));
  }
  col = atmos(col, vW, keep);
  gl_FragColor = vec4(col, 1.0);
}` });
  }
  cloudVert() {
    return /* glsl */`
uniform float uTime, uMist, uCloudY; uniform vec4 uHits[3]; uniform vec3 uCam; varying vec3 vW, vN;
${NOISE}
${CLOUD_FN}
// the billows are geometry, not a picture: each vertex is lifted by the same cloud field the shading uses. The
// shading normal of the broad billows is taken here, per vertex (a few thousand evaluations instead of millions)
void main() { vec2 p = (modelMatrix * vec4(position, 1.0)).xz; float h = cl(p);
  float e = 0.6 + length(uCam.xz - p) * 0.004; vN = vec3(0.0, 1.0, 0.0);
  if (uMist < 0.5) { float hx = cl(p + vec2(e, 0.0)), hz = cl(p + vec2(0.0, e)); vN = normalize(vec3(-(hx - h) / e * 20.0, 1.0, -(hz - h) / e * 20.0)); }
  vW = vec3(p.x, uCloudY + (uMist > 0.5 ? 9.0 : 11.0 * pow(smoothstep(0.3, 0.85, h), 0.8) - 2.5), p.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }`;
  }
  cloudFrag() {
    return /* glsl */`
${JADE_COMMON}
uniform float uMist; uniform vec4 uLamp[8]; uniform vec4 uHits[3];
varying vec3 vW, vN;
${NOISE}
${CLOUD_FN}
void main() {
  vec3 V = normalize(uCam - vW), L = normalize(uMoonDir); float d = length(uCam - vW);
  gFine = 1.0 - smoothstep(25.0, 140.0, d);                                    // fine billows only where they can be seen
  float h = cl(vW.xz);                                                           // once per pixel: crisp edges; the slope comes from the vertices
  vec2 gh = vec2(dFdx(h), dFdy(h)) / max(length(vec2(dFdx(vW.x), dFdy(vW.z))), 1e-3);   // the fine billows' own slope, from the pixel neighbours
  vec3 N = uMist > 0.5 ? normalize(vec3(-gh.x * 20.0, 1.0, -gh.y * 20.0)) : normalize(normalize(vN) + vec3(-gh.x, 0.0, -gh.y) * 6.0 * gFine);
  float c = smoothstep(0.36, 0.74, h), ndl = max(dot(N, L), 0.0), back = pow(max(dot(-V, L), 0.0), 6.0);
  vec3 top = vec3(0.24, 0.28, 0.38), valley = vec3(0.012, 0.018, 0.04);
  vec3 col = mix(valley, top * (0.45 + 0.75 * ndl), c) + vec3(0.6, 0.66, 0.85) * back * (1.0 - c) * 0.25 * c * 4.0;
  /* the billows' rounded crowns: thin cloud at each crown's edge glows where the moon shines through it (silver
     lining), and the clefts between billows hold shadow */
  float rim = pow(1.0 - abs(dot(N, V)), 3.0) * smoothstep(0.45, 0.7, h);
  col += vec3(0.55, 0.62, 0.85) * rim * (0.05 + 0.3 * pow(max(dot(-V, L), 0.0), 3.0)) * (uMist > 0.5 ? 0.0 : 1.0);
  col *= mix(0.55, 1.0, smoothstep(0.32, 0.55, h + 0.25 * gFine * (vnoise(vW.xz * 0.3) - 0.5)));
  vec3 glow = vec3(0.0);                                                         // lanterns close above warm the cloud tops under them
  for (int i = 0; i < 8; i++) { vec3 q = uLamp[i].xyz - vW; glow += uLamp[i].w / (1.0 + dot(q, q) / 30.0); }
  col += vec3(1.0, 0.55, 0.22) * glow * (0.3 + 0.7 * c) * 0.5;
  float a = 1.0;
  if (uMist > 0.5) { a = smoothstep(0.48, 0.8, h) * 0.38 * smoothstep(8.0, 30.0, d); col = mix(valley, top, 0.6) * (0.6 + 0.6 * ndl) + vec3(1.0, 0.55, 0.22) * glow * 0.2; }
  col = mix(col, uHaze * 0.9, smoothstep(60.0, 700.0, d));
  gl_FragColor = vec4(col, a);
}`;
  }
  // drops push a blast ring through the clouds; the song's moment lights every lantern in the sky and releases a
  // ring of new ones from the stage, thrown outward by the blast
  onDrop(d, t) {
    const st = this.stage, fr = st.frameAt(d.t), r = this.rnd;
    this.u.uMo.value.set(fr.p.x, fr.p.z, d.t, d.moment ? 1 : 0.5);
    const n = d.moment ? 90 : 24;
    for (let j = 0; j < n; j++) { const L = this.slot(); if (!L) break; const ph = 2 * Math.PI * j / n + r() * 0.1, rr = 0.55 + 0.4 * r();
      const p = st.diskPoint(fr, d.t, rr, ph, 0.15); this.launch(L, p, 1, 1.6 + 2.6 * r());
      const out = p.clone().sub(fr.p).setY(0).normalize(); L.v.addScaledVector(out, 3 + 5 * r()); L.s *= 0.7 + 0.3 * r(); }
    // 万灯升空: at the song's moment the whole cloud sea lets go of its lanterns — hundreds rise out of the cloud on
    // every side, near and far, at their own pace, until the sky is full of them
    if (d.moment) for (let j = 0; j < 380; j++) { const L = this.slot(); if (!L) break;
      const a = r() * 6.2832, rr = 14 + 230 * Math.pow(r(), 0.8), p = new THREE.Vector3(fr.p.x + Math.cos(a) * rr, this.cloudY + 1 + 4 * r(), fr.p.z + Math.sin(a) * rr);
      this.launch(L, p, 1, 2.2 + 3.2 * r()); L.s *= 0.75 + 0.5 * r(); }
  }
  slot() { for (let k = 0; k < this.NL; k++) { const L = this.lan[(this.lanIdx + k) % this.NL]; if (!L.on) { this.lanIdx += k + 1; return L; } }
    let o = this.lan[0]; for (const L of this.lan) if (L.age > o.age) o = L; return o; }          // all aloft: reuse the oldest
  // three silk threads across the route, one per instrument (cello low, viola middle, violin high). Each note is a
  // bow stroke: a light runs along its thread for exactly the note's length, turning round with every new stroke
  // (down-bow, up-bow), bright while it is the lead
  updateBows(t, P) {
    const st = this.stage;
    if (!P || P.prog.id !== 'chamber') { if (this.bows) this.bows.visible = false; return; }
    if (!this.bows) { const NS = 96, pos = new Float32Array(3 * (NS + 1) * 2 * 3), aB = new Float32Array(3 * (NS + 1) * 2 * 3), idx = [];
      for (let k = 0; k < 3; k++) for (let i = 0; i <= NS; i++) for (let e = 0; e < 2; e++) aB.set([k, i / NS, e * 2 - 1], ((k * (NS + 1) + i) * 2 + e) * 3);
      for (let k = 0; k < 3; k++) for (let i = 0; i < NS; i++) { const a = (k * (NS + 1) + i) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aB', new THREE.BufferAttribute(aB, 3)); g.setIndex(idx);
      this.bowU = { uT: { value: 0 }, uBow: { value: Array.from({ length: 3 }, () => new THREE.Vector4(-99, 1, 1, 0)) }, uLead: { value: new THREE.Vector3() } };
      this.bows = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: this.bowU,
        vertexShader: `attribute vec3 aB; varying vec3 vB; varying float vD; void main() { vB = aB; vD = distance(position, cameraPosition); gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */`uniform float uT; uniform vec4 uBow[3]; uniform vec3 uLead; varying vec3 vB; varying float vD;
void main() { int k = int(vB.x + 0.5); vec4 B = uBow[0]; float ld = uLead.x; if (k == 1) { B = uBow[1]; ld = uLead.y; } if (k == 2) { B = uBow[2]; ld = uLead.z; }
  float u = vB.y, age = uT - B.x, f = clamp(age / B.y, 0.0, 1.0), head = B.z > 0.0 ? f : 1.0 - f, sounding = step(0.0, age) * step(age, B.y + 0.6);
  float behind = B.z > 0.0 ? head - u : u - head;                                       /* the part of the thread the bow has already drawn */
  float drawn = step(0.0, behind) * exp(-max(behind, 0.0) * 3.0) * exp(-max(age - B.y, 0.0) * 3.0);
  float dx = (u - head) * 60.0, tip = exp(-dx * dx) * step(age, B.y);
  float across = 1.0 - smoothstep(0.35, 1.0, abs(vB.z));
  vec3 c = mix(vec3(1.0, 0.82, 0.5), vec3(1.0, 0.95, 0.85), tip);
  float I = (0.035 + (drawn * 1.4 + tip * 3.5) * sounding * B.w) * (0.45 + 0.9 * ld);   /* idle threads barely there: only a bow stroke lights one */
  gl_FragColor = vec4(c * I * across * smoothstep(12.0, 40.0, vD), 1.0); }` }));   /* a silk thread is a far, fine thing: it fades out as the eye comes near it */
      this.bows.frustumCulled = false; this.bows.renderOrder = 8; st.world.add(this.bows); this.bowDir = [1, 1, 1]; }
    // strokes: the newest note of each instrument
    for (const e of P.fresh) if (e.s < 3) { this.bowDir[e.s] *= -1; this.bowU.uBow.value[e.s].set(e.t, Math.max(0.25, e.d), this.bowDir[e.s], Math.min(1, 0.4 + e.v * 4)); }
    this.bowU.uT.value = t; this.bowU.uLead.value.set(P.lead === 0 ? 1 : 0, P.lead === 1 ? 1 : 0, P.lead === 2 ? 1 : 0);
    // the threads hang across the route 40 m ahead, from one side of the city to the other, sagging a little
    const fr = st.frameAt(Math.min(st.A.duration, t + 9)), C = fr.p, bin = fr.bin.clone().setY(0).normalize(), g = this.bows.geometry, pos = g.attributes.position.array, NS = 96;
    const heights = [26, 16, 8], span = 44, w = 0.2;
    for (let k = 0; k < 3; k++) { const hk = this.cloudY + heights[k] + 18;
      for (let i = 0; i <= NS; i++) { const u = i / NS, x = (u - 0.5) * 2 * span, sag = (1 - (2 * u - 1) * (2 * u - 1)) * (3.5 + k);
        const px = C.x + bin.x * x, pz = C.z + bin.z * x, py = hk - sag + k * 0.0;
        const o = ((k * (NS + 1) + i) * 2) * 3; pos[o] = px; pos[o + 1] = py + w; pos[o + 2] = pz; pos[o + 3] = px; pos[o + 4] = py - w; pos[o + 5] = pz; } }
    g.attributes.position.needsUpdate = true; this.bows.visible = true;
  }
  launch(L, p, fuel, kick) {
    const r = this.rnd; L.p.copy(p); L.v.set((r() - 0.5) * 0.3, kick, (r() - 0.5) * 0.3); L.age = 0; L.life = 35 + 30 * r() * fuel + 10; L.s = 1.1 + 0.5 * r();
    L.seed = r(); L.ph = r() * 6.28; L.on = true; L.inf = kick > 0 ? 0 : 1;
  }
  update(t, dt, fr) {
    const st = this.stage, cam = st.camera.position, F = features(st, t), r = this.rnd, u = this.u;
    for (let b = 0; b < 16; b++) u.uSpec.value[b] = Math.min(1, F.spec[b]);
    { const P = st.prog && st.prog.update(t); u.uTierOn.value = P && P.prog.id === 'chamber' ? 1 : 0;
      if (u.uTierOn.value) { const L = i => P.lead === i ? Math.min(1.5, 0.95 + 0.5 * P.on[i] + 0.3 * P.lv[i]) : 0.04 + 0.1 * P.lv[i] + 0.12 * P.on[i]; u.uTier.value.set(L(2), L(1), L(0)); }
      this.updateBows(t, P); }
    this.sea.position.set(Math.round(cam.x / this.cloudStep) * this.cloudStep, 0, Math.round(cam.z / this.cloudStep) * this.cloudStep);   // snapped to the grid, so the billows never swim
    this.mist.position.set(cam.x, 0, cam.z);
    // towers rise out of the cloud as the stage nears (the far skyline is always there)
    const M = this._m, Q = this._q, one = new THREE.Vector3();
    for (const T of this.towers) { T.L.forEach((q, i) => { const k = q.far ? 1 : riseAt(q.t, t, 12, 3), drop = (1 - k) * (T.H * q.s + 8);
      Q.setFromAxisAngle(one.set(0, 1, 0), q.r); M.compose(new THREE.Vector3(q.p.x, q.p.y - drop, q.p.z), Q, new THREE.Vector3(q.s, q.s, q.s)); T.mesh.setMatrixAt(i, M); });
      T.mesh.instanceMatrix.needsUpdate = true; }
    this.fieldU.uFrac.value += ((0.35 + 0.65 * st.energy) - this.fieldU.uFrac.value) * (1 - Math.exp(-dt * 0.5));
    // hanging lanterns: pendulums θ'' = −(g/L) sin θ − cθ', kicked by each hit's air pressure (falls off with distance), stirred by the breeze
    const kick = F.hitT > this.hangHit && t - F.hitT < 0.2 ? F.hitA : 0; if (kick) this.hangHit = F.hitT;
    const Mh = this._m, Qh = this._q, upv = new THREE.Vector3(0, 1, 0);
    const BV = bandVoices(st.A);
    this.hang.forEach((h, i) => {
      if (kick) h.om += kick * 1.4 * Math.exp(-h.a.distanceTo(fr.p) / 40) / Math.sqrt(h.L);
      const n = 3, hs = dt / n; for (let s = 0; s < n; s++) { h.om += (-9.8 / h.L * Math.sin(h.th) - 0.35 * h.om + 0.05 * Math.sin(t * 0.7 + h.ph)) * hs; h.th += h.om * hs; }
      const c = h.a.clone().addScaledVector(h.sw, Math.sin(h.th) * h.L); c.y -= Math.cos(h.th) * h.L + 0.5;
      Qh.setFromAxisAngle(upv, 0.3 * Math.sin(t * 0.2 + h.ph)); Mh.compose(c, Qh, new THREE.Vector3(1, 1, 1)); this.hangMesh.setMatrixAt(i, Mh);
      this.hangB[i] = 0.35 + 0.65 * drumEnv(BV.drums, t, c.distanceTo(fr.p) / 45);
      this.strP.set([h.a.x, h.a.y, h.a.z, c.x, c.y + 0.55, c.z], i * 6);
    });
    if (this.hang.length) { this.hangMesh.instanceMatrix.needsUpdate = true; this.hangMesh.geometry.getAttribute('aB').needsUpdate = true; this.strings.geometry.getAttribute('position').needsUpdate = true; }
    // releases: one lantern from the most-moving point of the membrane on each strong hit, a stream from the towers
    if (F.hitT > this.lanHit && t - F.hitT < 0.25 && F.hitA > 0.35) { this.lanHit = F.hitT;
      u.uHits.value[this.hitK++ % 3].set(fr.p.x, F.hitA, fr.p.z, F.hitT);                     // its pressure ring on the cloud
      let best = null, bh = -1; for (let k = 0; k < 8; k++) { const rr = 0.25 + 0.6 * Math.sqrt(r()), ph = r() * 6.283, [h] = st.fieldCPU(t, rr, ph + st.sliceAngle(t), t);
        if (Math.abs(h) > bh) { bh = Math.abs(h); best = [rr, ph]; } }
      const n = 1 + (F.hitA > 0.8 ? 1 : 0);
      for (let j = 0; j < n; j++) { const L = this.slot(), p = st.diskPoint(fr, t, best[0] + 0.08 * j, best[1] + 0.4 * j, 0.1);
        this.launch(L, p, 1, 1.2 + 2.5 * F.hitA); L.s *= 0.75; }
      // the pressure pulse of the hit pushes nearby lanterns outward (falls off as 1/r)
      for (const L of this.lan) { if (!L.on) continue; const d = L.p.clone().sub(fr.p), r1 = d.length(); if (r1 < 60 && r1 > 0.5) L.v.addScaledVector(d, 1.6 * F.hitA / (r1 * (1 + r1 / 8))); }
    }
    this.spawnAcc += dt * (0.8 + 3.2 * F.loud);
    while (this.spawnAcc >= 1) { this.spawnAcc -= 1;
      const near = this.tops.filter(q => !q.far && q.t > t - 4 && q.t < t + 14); const q = near.length ? near[Math.floor(r() * near.length)] : null;
      const p = q ? q.p.clone().add(new THREE.Vector3((r() - 0.5) * 12, q.h * (0.4 + 0.5 * r()), (r() - 0.5) * 12))
                  : fr.p.clone().add(new THREE.Vector3((r() - 0.5) * 140, this.cloudY + 2 - fr.p.y, (r() - 0.5) * 140));
      this.launch(this.slot(), p, 1, 0.3); }
    // flight: buoyancy of the hot air (while the fuel burns) against quadratic drag, in a wind that strengthens with height
    const lamps = [];
    this.lan.forEach((L, i) => {
      if (!L.on) { this.lanI[i * 4 + 3] = 0; M.makeScale(0, 0, 0); this.lanterns.setMatrixAt(i, M); return; }
      L.age += dt; L.inf = Math.min(1, L.inf + dt / 0.9);
      const burn = L.age < L.life ? 1 : Math.exp(-(L.age - L.life) / 5), hgt = L.p.y - this.cloudY;
      const wx = 0.6 + 0.03 * hgt + 0.5 * Math.sin(L.p.z * 0.05 + t * 0.1), wz = 0.25 + 0.4 * Math.cos(L.p.x * 0.04 - t * 0.13), wy = 0.15 * Math.sin(L.p.x * 0.08 + L.p.z * 0.06 + t * 0.3);
      const rx = wx - L.v.x, ry = wy - L.v.y, rz = wz - L.v.z, rs = Math.hypot(rx, ry, rz);
      const lift = 1.25 * burn * L.inf - 0.55;                                    // net buoyancy minus the weight of the paper
      L.v.x += (0.35 * rs * rx) * dt; L.v.y += (lift + 0.35 * rs * ry) * dt; L.v.z += (0.35 * rs * rz) * dt;
      L.p.addScaledVector(L.v, dt);
      const d = L.p.distanceTo(cam);
      if (L.age > L.life + 25 || L.p.y < this.cloudY - 3 || d > 420) { L.on = false; this.lanI[i * 4 + 3] = 0; M.makeScale(0, 0, 0); this.lanterns.setMatrixAt(i, M); return; }
      // it leans with the wind that pushes it, and turns slowly
      this._e.set(Math.max(-0.35, Math.min(0.35, rz * 0.25)) + 0.04 * Math.sin(t * 1.3 + L.ph), t * 0.15 + L.ph, -Math.max(-0.35, Math.min(0.35, rx * 0.25)) + 0.04 * Math.cos(t * 1.1 + L.ph));
      Q.setFromEuler(this._e); const sc = L.s * (0.45 + 0.55 * L.inf), sy = sc * (0.55 + 0.45 * L.inf);
      M.compose(L.p, Q, new THREE.Vector3(sc, sy, sc)); this.lanterns.setMatrixAt(i, M);
      const fl = Math.min(1, L.age / 0.6) * burn;
      this.lanI.set([fl*(.36+.64*Math.exp(-Math.max(0,d-18)/54)), L.seed, 0, 1], i * 4);
      if (hgt < 18 && fl > 0.1) lamps.push([L.p, fl * L.s, d]);
    });
    this.lanterns.instanceMatrix.needsUpdate = true; this.lanterns.geometry.getAttribute('aL').needsUpdate = true;
    // the four lanterns nearest the membrane light it (its shader adds their warm light and highlights)
    const LM = st.shared.uLampM && st.shared.uLampM.value;
    if (LM) { const nb = []; this.lan.forEach((L, i) => { if (!L.on) return; const d2 = L.p.distanceToSquared(fr.p); if (d2 < 900) nb.push([L, d2, this.lanI[i * 4]]); });
      nb.sort((a, b) => a[1] - b[1]); for (let k = 0; k < 4; k++) { const q = nb[k]; if (q) LM[k].set(q[0].p.x, q[0].p.y + 0.3 * q[0].s, q[0].p.z, q[2] * q[0].s); else LM[k].set(0, -1e4, 0, 0); } }
    lamps.sort((a, b) => a[2] - b[2]); const U = u.uLamp.value;
    for (let k = 0; k < 8; k++) { const q = lamps[k]; if (q) U[k].set(q[0].x, q[0].y, q[0].z, q[1]); else U[k].set(0, -1e4, 0, 0); }
  }
}

// ---------------------------------------------------------------------------------------------- tide
// deep-water waves (ω = √(g k), slowed for the eye), crests sharpened like a trochoid; shared by the sea's points and surface
const SEA_GLSL = /* glsl */`
float wave(vec2 p, vec2 d, float L, float A, float sp) { float k = 6.2831 / L; float ph = dot(normalize(d), p) * k - uTime * sqrt(9.8 * k) * sp; return A * (2.0 * pow(0.5 + 0.5 * sin(ph), 1.7) - 0.8); }
uniform vec4 uBig;   // the drop's swell: centre x, z, start time, height
float bigSwell(vec2 p) { float a = uTime - uBig.z; if (a < 0.0 || a > 30.0) return 0.0;
  float r = length(p - uBig.xy), x = r - (6.0 + 11.0 * a), w = 5.0 + 0.5 * a;      // a long, solitary swell running out at ~11 m/s
  return uBig.w * 1.5 * exp(-x * x / (w * w)) * exp(-a / 10.0) * inversesqrt(1.0 + r / 25.0); }
float sea(vec2 p) { return bigSwell(p) + wave(p, vec2(1.0, 0.3), 74.0, 1.7, 0.55) + wave(p, vec2(-0.4, 1.0), 39.0, 0.95, 0.6) + wave(p, vec2(0.8, -0.7), 21.0, 0.5, 0.7) + wave(p, vec2(-1.0, -0.2), 11.0, 0.25, 0.8) + wave(p, vec2(0.2, 1.0), 6.0, 0.16, 0.9)
  +wave(p, vec2(-0.72,0.42), 3.9,0.085,0.91)+wave(p,vec2(0.55,0.89),2.46,0.042,1.0); }`;
class TideWorld {
  constructor(stage) {
    { const gp = new THREE.Vector3(0.3, 0.6, 0.74).normalize(); this.stars2 = starSky(stage, 16000, 404, gp, { twinkle: true, gain: 0.55 }); }   // a moonlit sky: fewer, fainter stars
    this.stage = stage; const S = stage.sceneDef, W = stage.world;
    this.y = pathFloor(stage) - 3.5; this.step = 760 / 240;
    this.u = { ...stage.shared, uSwell: { value: 0.3 }, uDeep: { value: new THREE.Color(0x061626) }, uTop: { value: new THREE.Color(S.sky.top) }, uHor: { value: new THREE.Color(S.sky.horizon) },
      uFoam: { value: new THREE.Color(S.colB) }, uStage: { value: new THREE.Vector3() }, uDir: { value: new THREE.Vector3(0, 0, 1) }, uSpeed: { value: 0 }, uRip: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, -99)) }, uNotes: { value: Array.from({ length: 20 }, () => new THREE.Vector4(0, 0, -99, 0)) }, uFlash: { value: new THREE.Vector4(0, -1e4, 0, 0) }, uStageCol: { value: new THREE.Color(S.particle.a) }, uStageI: { value: 0.5 }, uBig: { value: new THREE.Vector4(0, 0, -99, 0) }, uBioC: { value: new THREE.Color(0x2fd6ff) } };
    // the sea as particles, at the level of the stage itself: each point rides the same deep-water waves and lights up
    // only where its facet mirrors the moon or the stage into the eye, or where a crest breaks into foam. Around the
    // stage the points thin out: there the drumhead is the water.
    this.step = 1.6;
    Object.assign(this.u, { uLevel: { value: 0 }, uRm: { value: S.width / 2 }, uDeepCol: { value: new THREE.Color(0x4f7fae) }, uMoonCol: { value: new THREE.Color(0xf4f8ff) } });
    const ocean = new THREE.Points(new THREE.PlaneGeometry(480, 480, 300, 300).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */`
uniform float uTime, uSwell, uLevel, uPixel, uRm, uStageI; uniform vec3 uCam, uMoonDir, uStage;
varying float vB, vF, vM;
// deep-water waves (ω = √(g k), slowed for the eye), crests sharpened like a trochoid
${SEA_GLSL}
float h21(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 g0 = (modelMatrix * vec4(position, 1.0)).xz, cell = floor(g0 / 1.6 + 0.5);
  vec2 p = g0 + (vec2(h21(cell), h21(cell + 3.1)) - 0.5) * 1.5;          // jittered per world cell, so nothing swims
  float g = 0.35 + 1.9 * uSwell, e = 0.5;
  float h = sea(p) * g, hx = sea(p + vec2(e, 0.0)) * g, hz = sea(p + vec2(0.0, e)) * g;
  vec3 N = normalize(vec3(-(hx - h) / e, 1.0, -(hz - h) / e));
  vec3 W = vec3(p.x, uLevel + h * 0.55, p.y), V = normalize(uCam - W), R = reflect(-V, N);
  float tw = 0.5 + 0.5 * sin(uTime * (2.0 + 3.0 * h21(cell + 7.0)) + h21(cell) * 40.0);   // micro-facets catch the light in turn
  float m = max(dot(R, uMoonDir), 0.0), moon = pow(m, 150.0) * (0.3 + 0.7 * tw) * 3.0 + pow(m, 18.0) * 0.1;
  vec3 Ls = uStage - W; float ds = length(Ls), stg = pow(max(dot(R, Ls / max(ds, 1e-3)), 0.0), 120.0) * (0.3 + 0.7 * tw) * uStageI * 2.2 * (40.0 / (40.0 + ds));
  float foam = smoothstep(1.5, 3.0, h), fres = pow(1.0 - max(dot(N, V), 0.0), 4.0) * 0.4, crest = smoothstep(-0.6, 2.2, h) * 0.14;   // crests catch the sky, troughs stay dark: the waves read by their light
  float d = length(uCam - W), near = 0.25 + 0.75 * smoothstep(uRm * 0.75, uRm * 1.2, length(p - uStage.xz));
  vB = (0.8 * moon + 0.5 * stg + foam * 0.08) * near * (1.0 - smoothstep(150.0, 300.0, d)) * smoothstep(35.0, 80.0, d) * step(0.35, moon + stg);   /* only real glints of the moon and the stage, never a noisy band */   // only far sparkle: close by, the modelled surface carries the light
  vF = foam; vM = min(1.0, moon + stg);
  vec4 mv = viewMatrix * vec4(W, 1.0); gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uPixel * (1.0 + 1.6 * min(vB, 1.5)) * 30.0 / max(-mv.z, 1.0), 1.0, 3.5);   // glints are tiny facets, never blobs
}`,
      fragmentShader: /* glsl */`
uniform vec3 uDeepCol, uMoonCol, uFoam; varying float vB, vF, vM;
void main() { vec2 c = gl_PointCoord - 0.5; float d = length(c) * 2.0; if (d > 1.0) discard;
  vec3 col = mix(mix(uDeepCol, uMoonCol, vM), uFoam, vF * 0.6); float a = smoothstep(1.0, 0.3, d) * min(vB, 1.6);
  if (a < 0.008) discard; gl_FragColor = vec4(col, min(a, 1.0)); }` }));
    ocean.frustumCulled = false; ocean.renderOrder = -6; W.add(ocean); this.ocean = ocean; this.level = null;
    // the water surface: the same deep-water waves (shared function, so points and surface agree), with short wind
    // waves on top for the glitter. Water reflects by Fresnel (n ≈ 1.33): almost black looking down, a mirror toward
    // the horizon — it mirrors the night sky, the moon (a glitter path of tiny facets) and, through a planar
    // reflection displaced by the wave slopes, the stage, the lighthouse and the spray. Below the surface: deep blue,
    // lit a little where crests are thin.
    this.mirror = new Mirror(0.5);
    Object.assign(this.u, this.mirror.u);
    // Redistribute samples to resolve short swells near the eye without tessellating the horizon.
    const oceanGrid=new THREE.PlaneGeometry(480,480,280,280).rotateX(-Math.PI/2);
    const gridPos=oceanGrid.attributes.position;
    const warp=x=>x*(0.15+0.85*(x/240)**2);
    for(let i=0;i<gridPos.count;i++) gridPos.setXYZ(i,warp(gridPos.getX(i)),0,warp(gridPos.getZ(i)));
    const water = new THREE.Mesh(oceanGrid, new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false,
      vertexShader: /* glsl */`
uniform float uTime, uSwell, uLevel; varying vec3 vW; varying float vH;
${SEA_GLSL}
void main() { vec2 p = (modelMatrix * vec4(position, 1.0)).xz; float h = sea(p) * (0.35 + 1.9 * uSwell);
  vH = h; vW = vec3(p.x, uLevel + h * 0.55, p.y); gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}

uniform float uTime, uSwell, uLevel, uRm, uStageI, uSpeed, uEnergy, uCharge, uRelease, uBeat; uniform vec3 uCam, uMoonDir, uStage, uStageCol, uTop, uHor, uDeepCol, uMoonCol, uFoam, uDir, uBioC; uniform vec4 uRip[6], uFlash, uNotes[20];
varying vec3 vW; varying float vH;
${NOISE}
${SEA_GLSL}
${MIRROR_GLSL}
void main() {
  vec2 p = vW.xz; float g = 0.35 + 1.9 * uSwell, d = length(uCam - vW), e = 0.3;
  float h = sea(p) * g;
  vec3 N = normalize(vec3(-(sea(p + vec2(e, 0.0)) * g - h) / e * 0.55, 1.0, -(sea(p + vec2(0.0, e)) * g - h) / e * 0.55));
  // wind waves 0.5–6 m, eight directions, each faded out before it would alias at this distance
  vec2 gr = vec2(0.0);
  for (int i = 0; i < 8; i++) { float fi = float(i), a = fi * 2.399 + 0.6, L = 0.5 * pow(1.42, fi), k = 6.2831 / L;
    vec2 dir = vec2(cos(a), sin(a)); float ph = dot(dir, p) * k - uTime * sqrt(9.8 * k) * 0.7 + fi * 1.3;
    gr += dir * k * 0.022 * L * cos(ph) * (1.0 - smoothstep(L * 25.0, L * 70.0, d)); }
  N = normalize(N + vec3(-gr.x, 0.0, -gr.y) * (0.7 + 1.0 * uSwell));
  vec2 capUv=p*4.4+vec2(-0.48,0.33)*uTime;
  float fine=1.0-smoothstep(0.06,0.38,length(fwidth(p)));
  vec2 capG=vec2(vnoise(capUv)-0.5,vnoise(capUv+14.6)-0.5);
  N=normalize(N+vec3(capG.x,0.0,capG.y)*fine*0.21);
  float bio = 0.0, pRing = 0.0;   // bioluminescence: dinoflagellates flash where the water is sheared — wakes, ripples, the swell
  // ripples: each hit rings the drumhead, and the drumhead rings the sea — a dispersive packet of short waves runs out
  // from its rim (group speed ~ half the phase speed, so the crests move through the packet), spreading as 1/√r
  for (int i = 0; i < 6; i++) { float age = uTime - uRip[i].w; if (age < 0.0 || age > 9.0) continue;
    vec2 rv = p - uRip[i].xz; float rr = length(rv) + 1e-3, front = uRm * 0.9 + 5.0 * age, x = rr - front, wd = 1.2 + 0.9 * age;
    float env = uRip[i].y * exp(-x * x / (wd * wd)) * exp(-0.35 * age) * inversesqrt(1.0 + max(rr - uRm, 0.0) / 4.0) * (1.0 - smoothstep(60.0, 120.0, d));
    float k = 6.2831 / (0.9 + 0.12 * age), s = cos(k * rr - k * 10.0 * age) * env;
    N = normalize(N + vec3(rv.x, 0.0, rv.y) / rr * s * 0.55); bio += abs(s) * 1.4 + env * 0.25; }
  // a piano: every key strike drops a ring of short capillary–gravity waves where its pitch lies (low left, high
  // right); the ring runs out and fades as the string does (longer with the pedal down), so the rings of a phrase overlap
  for (int i = 0; i < 20; i++) { float age = uTime - uNotes[i].z; float hold = floor(uNotes[i].w) * 0.1 + 1.5, amp = fract(uNotes[i].w);
    if (age < 0.0 || age > hold + 4.0) continue;
    vec2 rv = p - uNotes[i].xy; float rr = length(rv) + 1e-3, x = rr - 1.9 * age, wd = 0.5 + 0.22 * age;   /* a short train: a few fine rings per key */
    float env = amp * exp(-x * x / (wd * wd)) * exp(-age / hold) * inversesqrt(1.0 + rr / 3.0);
    float k = 6.2831 / 0.7, s = cos(k * (rr - 2.6 * age)) * env;
    float cw = fwidth(k * rr) + 1e-3;
    N = normalize(N + vec3(rv.x, 0.0, rv.y) / rr * s * 1.0); bio += env * 0.38;
    pRing += smoothstep(1.0 - min(0.5, cw * 0.6) - 0.06, 1.0, cos(k * (rr - 2.6 * age))) * env * 1.8; }   /* each crest catches the moon: a thin silver line */
  // the stage moves over the water, so it leaves a Kelvin wake: whatever the speed, the waves stay inside a wedge of
  // half-angle 19.47° (asin 1/3); transverse waves of wavelength 2πU²/g fill it and the divergent waves pile up at its edges (cusps)
  vec2 dir = normalize(uDir.xz + 1e-5), rel = p - uStage.xz; float xb = -dot(rel, dir), yb = dot(rel, vec2(-dir.y, dir.x));
  float wakeFoam = 0.0;
  if (xb > uRm * 0.6 && xb < 160.0 && uSpeed > 0.3) {
    float ay = abs(yb), edge = xb * 0.3536, lam = clamp(6.2831 * uSpeed * uSpeed / 9.8, 2.5, 22.0), k = 6.2831 / lam;
    float inside = smoothstep(edge + 1.5, edge - 2.0, ay), decay = exp(-xb / 70.0) * min(1.0, uSpeed / 3.0);
    float cusp = exp(-(((ay - edge) / (0.8 + 0.04 * xb)) * ((ay - edge) / (0.8 + 0.04 * xb))));
    float ph = k * xb - 0.0, tr = sin(ph) * inside * decay / sqrt(1.0 + xb / 12.0);
    float dv = sin(k * 1.6 * (xb * 0.5 + ay)) * cusp * decay;                              // the short divergent crests along the arms
    N = normalize(N + vec3(dir.x, 0.0, dir.y) * tr * 0.32 + vec3(-dir.y, 0.0, dir.x) * sign(yb) * dv * 0.26);
    bio += cusp * decay * 1.2 + inside * decay * abs(tr) * 0.9 + smoothstep(uRm * 3.0, uRm * 0.8, xb) * smoothstep(uRm * 1.1, 0.0, ay) * 0.7;
    wakeFoam = cusp * decay * smoothstep(0.1, 0.9, dv) * 1.0 + smoothstep(uRm * 2.5, uRm * 0.8, xb) * smoothstep(uRm * 0.9, 0.0, ay) * smoothstep(0.45, 0.75, fbm(p * 0.6 + uTime * 0.3)) * 0.6;   // churned water just behind the stage
  }
  vec3 V = normalize(uCam - vW); float nv = clamp(dot(N, V), 0.0, 1.0);
  vec3 R = reflect(-V, N); R.y = abs(R.y);
  float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  vec3 sky = mix(uHor, uTop, pow(clamp(R.y, 0.0, 1.0), 0.45));
  // the sky low toward the moon is lit by it (scattered moonlight): the sea shows a broad silver sheen that way
  float az = max(dot(normalize(R.xz + 1e-5), normalize(uMoonDir.xz + 1e-5)), 0.0);
  sky += uMoonCol * 0.11 * pow(az, 5.0) * exp(-R.y * 3.0);
  float m = max(dot(R, uMoonDir), 0.0);
  // close by, capillary ripples break each glint into points — but only where a ripple spans a few pixels: finer than
  // that, the points would land on different pixels every frame (a large patch of water sparkling on and off), so
  // each scale fades to its average brightness as it drops below the pixel
  float fwp = length(fwidth(p)), aa9 = 1.0 - smoothstep(0.12, 0.3, fwp * 9.0), aa23 = 1.0 - smoothstep(0.12, 0.3, fwp * 23.0);
  float capN = mix(0.3, smoothstep(0.55, 0.85, vnoise(p * 9.0 + vec2(uTime * 0.7, -uTime * 0.5))), aa9) * mix(0.35, smoothstep(0.45, 0.8, vnoise(p * 23.0 - uTime * 1.1)), aa23) * 3.0, cap = mix(1.0, capN, 1.0 - smoothstep(8.0, 32.0, d));
  // Broaden the reflected lobe near the performer with conserved peak-weighted area.
  float spread=1.0+0.95*clamp(uBeat,0.0,1.0)*(1.0-smoothstep(12.0,55.0,length(p-uStage.xz)));
  vec3 moon = uMoonCol * (pow(m, 2400.0/spread) * 48.0 * cap/spread + pow(m, 260.0/spread) * 1.78/spread * mix(1.0, cap * 0.6, 1.0 - smoothstep(8.0, 32.0, d)) + pow(m, 30.0) * 0.2 + pow(m, 6.0) * 0.03);
  vec3 refl = mirrorAt(vW, N.xz * 0.05 + gr * 0.004, 0.0015 + 0.004 * smoothstep(20.0, 160.0, d));
  vec3 Ls = uStage - vW; float ds = length(Ls); vec3 Hs = normalize(Ls / max(ds, 1e-3) + V);
  float stg = pow(max(dot(N, Hs), 0.0), 260.0) * uStageI * 26.0 / (1.0 + ds * 0.06);
  vec3 Lb = normalize(vec3(-uMoonDir.x, 0.25, -uMoonDir.z));
  vec3 body = uDeepCol * (0.012 + 0.03 * smoothstep(-1.5, 2.5, h)) + uDeepCol * 0.15 * smoothstep(0.6, 2.8, h) * max(dot(N, -Lb) * 0.5 + 0.5, 0.0);   // moonlight through the thin crests
  vec2 fw = mat2(0.96, 0.28, -0.28, 0.96) * p;                                                         // foam streaks lie along the wind
  float foam = 0.0;
  foam += wakeFoam;
  float slope=length(gr);
  vec2 current=fw*vec2(0.52,1.68)+vec2(-0.14,0.29)*uTime;
  float lace=fbm(current+1.8*fbm(current*0.54));
  float froth=smoothstep(0.48,0.72,lace+0.12*capG.x);
  float lip=smoothstep(0.12,0.67,slope)*smoothstep(-0.36,1.45,h);
  vec4 surfNote=acousticAt(.025*length(p-uEmitter.xz));
  float bubbles=mix(.21,smoothstep(.51,.77,vnoise(current*5.+lace)),1.-smoothstep(.06,.3,fwp));
  float moonThrough=pow(clamp(dot(-V,uMoonDir),0.,1.),4.);
  body+=vec3(.026,.146,.166)*moonThrough*lip*(.3+.7*bubbles);
  foam*=.84+.24*bubbles;
  float beachFade=1.-smoothstep(24.,105.,d);
  foam+=froth*lip*(.37+.45*surfNote.x+.32*surfNote.w)*beachFade;
  body+=vec3(.014,.12,.18)*bubbles*lip*(.16+surfNote.z)*beachFade;
  body*=mix(vec3(1.),vec3(.61,.87,1.),smoothstep(12.,90.,d));
  body+=vec3(0.005,0.135,0.145)*(0.05+0.54*lip+0.16*az)*pow(1.0-nv,1.3);
  body+=vec3(0.004,0.055,0.082)*(0.30+0.70*lace)*(1.0-smoothstep(14.0,55.0,d));
  if (h > 2.0) foam += smoothstep(2.0, 3.3, h) * smoothstep(0.56, 0.68, fbm(vec2(fw.x * 0.22, fw.y * 0.9) + vec2(uTime * 0.04, 0.0))) * (0.6 + 0.4 * vnoise(p * 3.0));   // only on high crests
  {   // the rim of the drumhead stirs the sea with every beat; the drop's swell lights a ring across the whole bay
    float rs = length(p - uStage.xz); bio += smoothstep(uRm * 1.35, uRm * 0.98, rs) * smoothstep(uRm * 0.85, uRm * 1.0, rs) * (0.15 + 0.8 * uEnergy);
    float bs = bigSwell(p); bio += bs * 0.9 * smoothstep(0.2, 1.4, bs) + bs * 0.25;
    bio *= 1.0 + 0.8 * uRelease;
    // the light is single cells flashing, not a wash: a sparse field of points (a few % of the surface at a time)
    vec2 cp = p * 3.2; vec2 ci = floor(cp), cf = fract(cp) - 0.5; float hc = fract(sin(dot(ci, vec2(127.1, 311.7))) * 43758.5);
    float blink = fract(hc * 7.3 + uTime * (0.6 + hc)), dot_ = smoothstep(0.32, 0.05, length(cf - (vec2(fract(hc * 13.1), fract(hc * 17.7)) - 0.5) * 0.5)) * smoothstep(0.75, 1.0, blink);
    float spark = dot_ * (1.0 - smoothstep(25.0, 70.0, d)) + smoothstep(0.7, 0.95, vnoise(p * 2.0 - uTime * 0.4)) * 0.35;   // far off the points blend into a faint glow
    bio = min(bio, 1.6) * (0.06 + 1.6 * spark) * (1.0 - smoothstep(80.0, 200.0, d));
  }
  vec3 flash = vec3(0.85, 0.9, 1.0) * uFlash.w * 260.0 / (260.0 + length(vW - uFlash.xyz));   // a burst overhead lights the sea for a moment
  vec3 col = mix(body + flash * 0.05, sky * 0.9 + refl + flash * 0.35, F) + (moon*F*3.85/(1.0+moon*F*3.25)) * (0.35 + 0.65 * smoothstep(5.0, 25.0, d)) + min(uStageCol * stg * mix(1.0, capN * 0.6, 1.0 - smoothstep(20.0, 70.0, d)), vec3(2.0)) + uFoam * foam * (0.23 + 0.46 * F);
  col += uBioC * min(bio, 1.4) * 0.62 * (1.0 - 0.5 * F);   // the light comes from just under the surface
  col += vec3(0.78, 0.85, 1.0) * min(pRing, 1.5) * 0.5 * (1.0 - smoothstep(60.0, 140.0, d));
  // Low mist scatters moonlight along the water, attenuated between wave crests.
  float lunarPath=pow(max(0.,az),8.)*(1.-exp(-d*.021));
  col+=uMoonCol*lunarPath*(.009+.034*moonThrough)*(.32+.68*F);
  col/=1.+.095*max(col-.72,vec3(0.));
  col = mix(col, uHor+uMoonCol*.056*moonThrough,.29*(1.-exp(-.013*max(0.,d-24.))));
  col = mix(col, uHor, smoothstep(160.0, 330.0, d));
  float a = smoothstep(uRm * 0.85, uRm * 1.35, length(p - uStage.xz)) * (1.0 - smoothstep(300.0, 335.0, d));   // around the stage the membrane is the water
  if (any(isnan(col)) || !(a > 0.002)) discard;
  gl_FragColor = vec4(clamp(col, 0.0, 30.0), a);
}` }));
    water.frustumCulled = false; water.renderOrder = -7; W.add(water); this.water = water;
    this.mirror.hide = [water, ocean];
    // a lighthouse on the horizon: its beam sweeps once per bar at the tempo of the piece
    // the lighthouse and the islands are modelled, lit by the moon and mirrored by the sea: a whitewashed tower with
    // red bands on a rock islet, an iron gallery, a glass lamp room and a domed cap; rocky islands along the horizon
    this.isleU = { uCam: stage.shared.uCam, uMoonDir: stage.shared.uMoonDir, uTime: stage.shared.uTime, uHor: { value: new THREE.Color(S.sky.horizon) }, uLampOn: { value: 0 } };
    const isleMat = new THREE.ShaderMaterial({ uniforms: this.isleU, vertexShader: /* glsl */`
attribute vec2 aQ; varying vec3 vW, vN, vP; varying float vK;
void main() { vP = position; vK = aQ.x; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
uniform vec3 uCam, uMoonDir, uHor; uniform float uTime, uLampOn; varying vec3 vW, vN, vP; varying float vK;
${NOISE}
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(uMoonDir); if (!gl_FrontFacing) N = -N;
  float ndl = max(dot(N, L), 0.0), wrap = max((dot(N, L) + 0.3) / 1.3, 0.0), sky = 0.5 + 0.5 * N.y, d = length(uCam - vW);
  vec3 moon = vec3(0.55, 0.63, 0.82), amb = vec3(0.025, 0.035, 0.06) * (0.4 + sky), col;
  if (vK < 0.5) {                                              // whitewashed masonry, two red bands, salt stains, a few lit windows
    float band = step(0.5, fract(vP.y / 5.5 + 0.25)) * step(vP.y, 21.0), stain = fbm(vec2(atan(vP.z, vP.x) * 4.0, vP.y * 0.4));
    vec3 alb = mix(vec3(0.66, 0.66, 0.63), vec3(0.36, 0.07, 0.05), band) * (0.75 + 0.3 * stain) * (0.7 + 0.3 * smoothstep(0.0, 4.0, vP.y));
    col = alb * (moon * wrap * 0.7 + amb * 2.0);
    float a = atan(vP.z, vP.x), win = step(abs(fract(a / 6.2831 * 3.0) - 0.5), 0.04) * step(abs(fract(vP.y / 6.0) - 0.5), 0.07) * step(4.0, vP.y) * step(vP.y, 22.0);
    vec2 bq = vec2(a / 6.2831 * 12.0, vP.y / 0.8); float row = floor(bq.y); bq.x += 0.5 * mod(row, 2.0);   // dressed stone: mortar courses and staggered joints, drawn at pixel width
    vec2 bd = abs(fract(bq) - 0.5), bw = fwidth(bq) * 1.2 + vec2(0.012, 0.03);
    float mort = max(1.0 - smoothstep(0.0, bw.x, 0.5 - bd.x), 1.0 - smoothstep(0.0, bw.y, 0.5 - bd.y)) * clamp(0.06 / max(fwidth(bq.y), 1e-4), 0.0, 1.0);
    col *= (1.0 - 0.3 * mort) * (0.94 + 0.06 * hash(floor(bq) + 7.0));
    float door = step(abs(a - 0.8), 0.17) * step(vP.y, 2.6 + 0.35 * cos((a - 0.8) / 0.17 * 1.5708)) * step(0.15, vP.y);   // an arched door facing the sea path
    col = mix(col, vec3(0.05, 0.035, 0.03) * (0.4 + wrap), door);
    col = mix(col, vec3(1.0, 0.7, 0.35) * 1.4, win);
  } else if (vK > 3.5) {                                       // the keeper's cottage: whitewash, slate-dark plinth, one warm window
    float win2 = step(abs(vP.x - 7.0), 0.45) * step(abs(vP.y - 2.6), 0.5) * step(0.5, abs(N.z));
    col = vec3(0.6, 0.6, 0.57) * (0.8 + 0.25 * fbm(vP.xy * 0.7)) * (moon * wrap * 0.7 + amb * 2.0);
    col = mix(col, vec3(1.0, 0.68, 0.32) * 1.2, win2);
  } else if (vK < 1.5) {                                       // black iron: gallery, rail, glazing bars, cap
    col = vec3(0.03, 0.032, 0.035) * (0.4 + wrap) + moon * pow(max(dot(reflect(-V, N), L), 0.0), 40.0) * 0.6;
  } else if (vK < 2.5) {                                       // the lamp room: the light inside, brightest when the beam faces us
    float prism = 0.62 + 0.38 * smoothstep(0.15, 0.5, abs(fract((vP.y - 25.6) * 4.2) - 0.5) * 2.0);   // the Fresnel lens: stacked prism rings
    float bull = 1.0 - smoothstep(0.25, 0.55, length(vec2(atan(vP.z, vP.x) * 1.5 - 0.0, vP.y - 25.6)));
    col = vec3(1.0, 0.9, 0.7) * (1.5 + 14.0 * uLampOn) * (prism + 0.6 * bull);
  } else {                                                     // wet rock: dark, lit on its moonward faces, glinting where the sea wets it
    float n = fbm(vW.xz * 0.25 + vW.y * 0.4), ridge = fbm(vW.xz * 1.3 + vW.y * 1.1);
    float hb = ridge * 0.5 + 0.35 * fbm(vW.xz * 3.1 - vW.y * 2.3) + 0.25 * abs(fract(vW.y * 1.4 + 0.3 * n) - 0.5);   // crags and bedding planes as relief
    vec3 dx = dFdx(vW), dy = dFdy(vW), r1 = cross(dy, N), r2 = cross(N, dx); float det = dot(dx, r1);
    if (abs(det) > 1e-8) { N = normalize(abs(det) * N - sign(det) * (dFdx(hb) * r1 + dFdy(hb) * r2) * 1.6);
      ndl = max(dot(N, L), 0.0); wrap = max((dot(N, L) + 0.3) / 1.3, 0.0); }
    col = vec3(0.045, 0.05, 0.055) * (0.5 + n + 0.4 * ridge) * (0.3 + 1.0 * wrap) * (moon + 0.3)
        + moon * pow(max(dot(reflect(-V, N), L), 0.0), 16.0) * 0.22 * (1.0 - smoothstep(0.0, 3.5, vP.y + 1.0));
  }
  col = mix(col, uHor * 1.45, smoothstep(62.0, 450.0, d));   // the haze over the water
  gl_FragColor = vec4(col, 1.0);
}` });
    this.isles = new THREE.Group(); W.add(this.isles);
    const lp = [[3.3, 0], [3.1, 4], [2.75, 10], [2.4, 16], [2.15, 21], [2.05, 24]].map(([r, y]) => new THREE.Vector2(r, y));
    const parts = [[new THREE.LatheGeometry(lp, 48), 0], [new THREE.CylinderGeometry(3.1, 2.6, 0.4, 48).translate(0, 24.2, 0), 1], [new THREE.TorusGeometry(2.95, 0.05, 6, 64).rotateX(Math.PI / 2).translate(0, 25.3, 0), 1],
      [new THREE.CylinderGeometry(1.5, 1.5, 2.4, 32, 1, true).translate(0, 25.6, 0), 2], [new THREE.ConeGeometry(1.95, 1.6, 32).translate(0, 27.6, 0), 1], [new THREE.SphereGeometry(0.3, 12, 8).translate(0, 28.6, 0), 1],
      [new THREE.CylinderGeometry(1.6, 1.6, 0.25, 32).translate(0, 26.85, 0), 1], [smoothNormals(rockGeometry(15, 6, 12, 3, 6)).translate(0, -1.5, 0), 3]];
    for (let k = 0; k < 10; k++) { const a = k / 10 * Math.PI * 2; parts.push([new THREE.BoxGeometry(0.08, 2.4, 0.08).translate(Math.cos(a) * 1.52, 25.6, Math.sin(a) * 1.52), 1]); }
    for (let k = 0; k < 44; k++) { const a = k / 44 * Math.PI * 2; parts.push([new THREE.BoxGeometry(0.04, 0.9, 0.04).translate(Math.cos(a) * 2.95, 24.85, Math.sin(a) * 2.95), 1]); }   // gallery balusters
    parts.push([new THREE.TorusGeometry(2.95, 0.035, 5, 64).rotateX(Math.PI / 2).translate(0, 24.85, 0), 1]);
    for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2 + 0.2; parts.push([new THREE.BoxGeometry(0.12, 0.7, 0.12).rotateZ(0.6).translate(0, -0.35, 0).rotateY(-a).translate(Math.cos(a) * 2.45, 24.05, Math.sin(a) * 2.45), 1]); }   // gallery corbels
    parts.push([new THREE.CylinderGeometry(0.025, 0.025, 1.8, 6).translate(0, 29.6, 0), 1]);   // lightning rod
    parts.push([new THREE.CylinderGeometry(3.9, 4.2, 0.8, 48).translate(0, 0.1, 0), 4]);      // plinth
    { const cx = 7.0, cz = 2.5, roof = new THREE.CylinderGeometry(2.6, 2.6, 6.4, 3, 1).rotateY(Math.PI / 2).rotateZ(Math.PI / 2).scale(1, 0.55, 1).translate(cx, 4.2, cz);
      parts.push([new THREE.BoxGeometry(6, 3.2, 4.2).translate(cx, 1.9, cz), 4], [roof, 1], [new THREE.BoxGeometry(0.6, 1.6, 0.6).translate(cx + 1.8, 5.2, cz), 4]); }
    this.house = new THREE.Mesh(mergeParts(parts), isleMat); this.house.frustumCulled = false; this.isles.add(this.house);
    const T = stage.A.duration, rr = rng(19);
    for (const dd of [75, 95, 120, 150]) { const fr = stage.frameAt(T * 0.55), p = fr.p.clone().addScaledVector(fr.bin, dd).addScaledVector(fr.tan, 20); if (clearOfPath(stage, p, 32) || dd === 150) { this.house.position.set(p.x, 0, p.z); break; } }
    for (let t = 5; t < T + 25; t += 13 + 10 * rr()) {
      const fr = stage.frameAt(Math.min(t, T)), side = rr() < 0.5 ? -1 : 1, dd = 170 + 170 * rr(), sx = 30 + 60 * rr();
      const p = fr.p.clone().addScaledVector(fr.bin, side * dd).addScaledVector(fr.tan, (rr() - 0.5) * 60);
      if (!clearOfPath(stage, p, sx + 40)) continue;
      const m = new THREE.Mesh(mergeParts([[smoothNormals(rockGeometry(sx, 8 + 22 * rr(), sx * (0.5 + 0.5 * rr()), 100 + Math.floor(rr() * 1e4))).translate(0, -3, 0), 3]]), isleMat);
      m.position.set(p.x, 0, p.z); m.rotation.y = rr() * 6.3; m.frustumCulled = false; this.isles.add(m);
    }
    this.lamp = new THREE.Object3D(); this.house.add(this.lamp); this.lamp.position.set(0, 25.6, 0);
    // ---- a fireworks display (花火大会) over the water, in the scene's own silver-white: shells are fired from barges far
    // out on both sides, rise as comets and burst high above, clear of the track. Every star flies the exact path of
    // linear drag plus gravity, x(t) = v(1 − e^(−kt))/k − g(t/k − (1 − e^(−kt))/k²), and leaves a trail of its own
    // earlier positions. Four shells: chrysanthemum (菊, trailing stars), peony (牡丹, stars that crackle out),
    // willow (柳, long drooping warm-white trails), ring (环). Strong hits fire shells, a new section fires a salvo,
    // a climax keeps them coming; the sea mirrors every burst and brightens for a moment.
    const NS = 24, NST = 220, NJ = 11; this.NS = NS;
    this.fwU = { uTime: stage.shared.uTime, uPixel: stage.shared.uPixel, uSP: { value: Array.from({ length: NS }, () => new THREE.Vector4(0, -1e4, 0, -99)) },
      uSQ: { value: Array.from({ length: NS }, () => new THREE.Vector4(0, 0, 0, 0)) }, uSL: { value: Array.from({ length: NS }, () => new THREE.Vector4(0, -1e4, 0, -99)) },
      uColA: { value: new THREE.Color(S.colB) }, uColB: { value: new THREE.Color(S.colC) }, uColW: { value: new THREE.Color(0xf2e2c2) } };
    // each star: a glowing head (a point) and a continuous trail (line segments joining its earlier positions)
    const starGeo = js => { const n = NS * NST * js.length, st_ = new Float32Array(n * 4), sj = new Float32Array(n * 2), pos = new Float32Array(n * 3); let o = 0;
      for (let s = 0; s < NS; s++) for (let k = 0; k < NST; k++) { const y = 1 - 2 * (k + 0.5) / NST, r = Math.sqrt(1 - y * y), a = k * 2.39996 + s * 0.7;   // even sphere (Fibonacci)
        for (const j of js) { st_.set([Math.cos(a) * r, y, Math.sin(a) * r, (k + 0.5) / NST], o * 4); sj.set([s, j], o * 2); o++; } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aStar', new THREE.BufferAttribute(st_, 4)); g.setAttribute('aSJ', new THREE.BufferAttribute(sj, 2)); return g; };
    const segJ = []; for (let j = 0; j < NJ - 1; j++) segJ.push(j, j + 1);
    {
      const g = starGeo([0]);
      this.fw = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: this.fwU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: /* glsl */`
attribute vec4 aStar; attribute vec2 aSJ; uniform vec4 uSP[${NS}], uSQ[${NS}]; uniform float uTime, uPixel; uniform vec3 uColA, uColB, uColW; varying vec3 vC; varying float vB;
void main() {
  int i = int(aSJ.x); vec4 P = uSP[i], Q = uSQ[i]; float type = Q.x, j = aSJ.y;
  float k = 1.1, life = 2.6, tdt = 0.055, g = 6.0;
  if (type > 0.5 && type < 1.5) { k = 1.8; life = 1.9; tdt = 0.018; }
  else if (type > 1.5 && type < 2.5) { k = 0.55; life = 5.0; tdt = 0.1; g = 7.0; }
  else if (type > 2.5) { k = 1.3; life = 2.3; tdt = 0.04; }
  float age = uTime - P.w - j * tdt;
  vB = 0.0; vC = vec3(0.0); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0;
  if (Q.y <= 0.0 || age < 0.0 || age > life) return;
  vec3 dir = aStar.xyz;
  if (type > 2.5 && mod(floor(aStar.w * 220.0 + 0.5), 5.0) > 0.5) return;               // a ring is a circle of distinct stars
  if (type > 2.5) { float a = aStar.w * 6.2831; vec3 u = normalize(vec3(cos(Q.w), 0.45, sin(Q.w))), v = normalize(cross(u, vec3(sin(Q.w * 1.7), 1.0, cos(Q.w * 1.3)))); dir = cos(a) * u + sin(a) * v; }
  float sp = Q.y * (type > 2.5 ? 1.0 : 0.86 + 0.2 * fract(aStar.w * 13.7 + Q.w));
  float idx = floor(aStar.w * 220.0 + 0.5);
  bool pist = type < 1.5 && mod(idx, 4.0) < 0.5;                                          // a pistil: an inner sphere of slower stars in a second colour
  if (pist) { sp *= 0.48; life *= 0.8; }
  float e = exp(-k * age);
  vec3 p = P.xyz + dir * sp * (1.0 - e) / k - vec3(0.0, g, 0.0) * (age / k - (1.0 - e) / (k * k));
  float fade = 1.0 - smoothstep(life * 0.5, life, age);
  float tw = (type > 0.5 && type < 1.5) ? mix(1.0, (0.35 + 1.1 * step(0.45, fract(sin(aStar.w * 91.7 + floor(uTime * (14.0 + 9.0 * fract(aStar.w * 37.3)) + fract(aStar.w * 53.1)) * 3.1 + Q.w) * 43758.5))), smoothstep(life * 0.45, life * 0.7, age)) : 1.0;
  vB = fade * tw * (j < 0.5 ? 1.0 : (1.0 - j / ${NJ - 1}.0) * 0.6) * (1.0 + 2.5 * exp(-age * 9.0)) * Q.z * 1.5;
  vec3 base = (type > 1.5 && type < 2.5) ? uColW : mix(uColA, uColB, fract(Q.w * 3.7));
  if (pist) base = mix(uColW, mix(uColB, uColA, fract(Q.w * 3.7)), 0.35);
  vC = mix(vec3(1.0, 0.97, 0.92), base, smoothstep(0.0, 0.35, age));                     // a star bursts white-hot, then shows its colour
  vC = mix(vC, vec3(1.0, 0.5, 0.2) * dot(vC, vec3(0.33)), 0.55 * smoothstep(life * 0.55, life, age));   // and reddens as it burns out
  vec4 mv = viewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; float d = -mv.z;
  vB *= smoothstep(10.0, 35.0, d);                                                       // never a star at the lens
  gl_PointSize = clamp(uPixel * (j < 0.5 ? 520.0 : 340.0) / max(d, 1.0), 1.0, 4.0);
}`, fragmentShader: /* glsl */`varying vec3 vC; varying float vB;
void main() { if (vB < 0.003) discard; float r = length(gl_PointCoord - 0.5) * 2.0; if (r > 1.0) discard; gl_FragColor = vec4(vC * vB * smoothstep(1.0, 0.1, r) * 1.6, 1.0); }` }));
      this.fw.frustumCulled = false; this.fw.renderOrder = -2; W.add(this.fw);
      const tm = this.fw.material.clone(); tm.uniforms = this.fwU; tm.vertexShader = tm.vertexShader.replace('gl_PointSize = clamp(', 'vB *= 0.8; gl_PointSize = clamp(');
      tm.fragmentShader = 'varying vec3 vC; varying float vB; void main() { if (vB < 0.003) discard; gl_FragColor = vec4(vC * vB * 1.3, 1.0); }';
      this.trails = new THREE.LineSegments(starGeo(segJ), tm); this.trails.frustumCulled = false; this.trails.renderOrder = -2; W.add(this.trails); }
    { const NC = 12, sj = new Float32Array(NS * NC * 2), pos = new Float32Array(NS * NC * 3); let o = 0; for (let s = 0; s < NS; s++) for (let j = 0; j < NC; j++, o++) sj.set([s, j], o * 2);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSJ', new THREE.BufferAttribute(sj, 2));
      this.comets = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: this.fwU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: /* glsl */`
attribute vec2 aSJ; uniform vec4 uSP[${NS}], uSL[${NS}]; uniform float uTime, uPixel; varying float vB;
void main() { int i = int(aSJ.x); vec4 P = uSP[i], L = uSL[i]; float rise = P.w - L.w, age = uTime - L.w - aSJ.y * 0.045;
  vB = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0;
  if (rise <= 0.0 || age < 0.0 || uTime > P.w) return;
  float f = clamp(age / rise, 0.0, 1.0), h = 1.0 - (1.0 - f) * (1.0 - f);                       // the shell slows as it climbs
  vec3 p = mix(L.xyz, P.xyz, vec3(0.0, h, 0.0)) + vec3(P.x - L.x, 0.0, P.z - L.z) * f;
  vB = (1.0 - aSJ.y / 12.0) * (0.6 + 0.4 * sin(uTime * 40.0 + aSJ.y)) * 0.9;
  vec4 mv = viewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp(uPixel * 420.0 / max(-mv.z, 1.0), 1.0, 3.0); }`,
        fragmentShader: /* glsl */`varying float vB; void main() { if (vB < 0.003) discard; float r = length(gl_PointCoord - 0.5) * 2.0; if (r > 1.0) discard; gl_FragColor = vec4(vec3(1.0, 0.9, 0.75) * vB * smoothstep(1.0, 0.1, r), 1.0); }` }));
      this.comets.frustumCulled = false; this.comets.renderOrder = -2; W.add(this.comets); }
    this.fwK = 0; this.fwHit = -99; this.fwLast = -99; this.fwSec = 0; this.fwRnd = rng(91); this.fwT = 0;
    const bgeo = new THREE.CylinderGeometry(0.6, 9, 210, 24, 1, true).translate(0, 105, 0).rotateZ(-Math.PI / 2);
    this.beam = new THREE.Mesh(bgeo, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { ...stage.shared, uGain: { value: 0.3 } },
      vertexShader: /* glsl */`varying vec2 vUv; varying vec3 vN, vW; void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam; uniform float uGain; varying vec2 vUv; varying vec3 vN, vW;
void main() { float ln = length(vN); if (ln < 1e-5) discard; float edge = ((clamp(abs(dot(vN / ln, normalize(uCam - vW))), 0.0, 1.0)) * (clamp(abs(dot(vN / ln, normalize(uCam - vW))), 0.0, 1.0)));
  float a = uGain * edge * pow(clamp(vUv.y, 0.0, 1.0), 2.2) * smoothstep(15.0, 60.0, length(uCam - vW));   // never a veil over the camera
  if (!(a >= 0.003)) discard; gl_FragColor = vec4(1.0, 0.95, 0.82, min(a, 1.0)); }` }));
    this.beam.frustumCulled = false; this.beam.renderOrder = -3; W.add(this.beam);
    this.c = null;
    this.swell = 0.3;
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t), cam = st.camera.position;
    // the sea lies at the stage's own level (following the route slowly), so stage and water are one surface
    const lvl = fr.p.y - 0.15; this.level = this.level == null ? lvl : this.level + (lvl - this.level) * (1 - Math.exp(-dt * 0.6)); this.y = this.level;
    this.u.uLevel.value = this.level;
    this.ocean.position.set(Math.round(cam.x / this.step) * this.step, 0, Math.round(cam.z / this.step) * this.step);   // snapped, so the waves never swim
    this.water.position.set(cam.x, 0, cam.z); this.mirror.y = this.level;
    const target = F.low * (0.45 + 0.55 * st.energy); this.swell += (target - this.swell) * (1 - Math.exp(-dt * 0.8));
    this.u.uSwell.value = this.swell;
    this.u.uStage.value.copy(fr.p).add(new THREE.Vector3(0, 1.2, 0)); this.u.uStageI.value = 0.2 + 0.75 * st.energy;
    const P = st.prog && st.prog.update(t);
    if (P && P.prog.id === 'piano') for (const e of P.fresh) { const k = (this.noteK = ((this.noteK || 0) + 1) % 20), h = st.frameAt(Math.min(st.A.duration, e.t + 4.5));
      const at = h.p.clone().addScaledVector(h.bin, (e.m - 70) * 1.15 + (e.m < 70 ? -6 : 6)); /* low notes to the left of the stage, high ones to the right */ this.u.uNotes.value[k].set(at.x, at.z, e.t, Math.floor(Math.min(e.d, 9) * 10) + Math.min(0.99, e.v * 5)); }
    if (P && t < (this._pnT ?? 0) - 0.5) for (const v of this.u.uNotes.value) v.z = -99;
    this._pnT = t;
    if (F.hitT > (this.ripT ?? -99) && t - F.hitT < 0.2 && F.hitA > 0.15) { this.ripT = F.hitT; this.ripK = ((this.ripK || 0) + 1) % 6; this.u.uRip.value[this.ripK].set(fr.p.x, 0.4 + 0.6 * F.hitA, fr.p.z, F.hitT); }
    const ahead = st.frameAt(t + 0.5), vel = ahead.p.clone().sub(fr.p).setY(0).multiplyScalar(2);            // the stage's speed over the water
    this.u.uSpeed.value += (vel.length() - this.u.uSpeed.value) * (1 - Math.exp(-dt * 1.5)); if (vel.lengthSq() > 1e-6) this.u.uDir.value.copy(vel).normalize();
    this.c = this.c ? this.c.lerp(fr.p, 1 - Math.exp(-dt * 0.5)) : fr.p.clone();
    const A = st.A, ph = ((beatPos(A, t) / 4) % 1 + 1) % 1;
    this.isles.position.y = this.level;
    const lampW = this.lamp.getWorldPosition(new THREE.Vector3());
    this.beam.position.copy(lampW); this.beam.rotation.set(0, -2 * Math.PI * ph, -0.04);
    const toCam = cam.clone().sub(lampW).setY(0).normalize();                     // the lamp flashes as the beam sweeps past the camera
    this.isleU.uLampOn.value = Math.pow(Math.max(0, Math.cos(2 * Math.PI * ph) * toCam.x + Math.sin(2 * Math.PI * ph) * toCam.z), 14);
    this.beam.material.uniforms.uGain.value = 0.05 + 0.14 * st.energy;
    this.fireworks(t, dt, fr, F);
  }
}
TideWorld.prototype.preRender = function (r, sc, cam) { this.mirror.render(r, sc, cam); };
// a drop raises a solitary swell from the stage that runs out across the bay, lighting the plankton as it passes;
// the song's moment also opens the sky with a grand salvo
TideWorld.prototype.onDrop = function (d, t) {
  const fr = this.stage.frameAt(d.t); this.u.uBig.value.set(fr.p.x, fr.p.z, d.t, d.moment ? 1 : 0.55);
  // the moment: a crown of fireworks round the stage — twelve shells bursting together in a ring, then eight more
  // in a wider, higher ring, so the whole sky round the membrane opens at once
  if (d.moment) { const st = this.stage, f0 = st.frameAt(Math.min(st.A.duration, d.t + 1.2));
    for (let k = 0; k < 12; k++) { const a = k / 12 * 6.2832, P = f0.p.clone().addScaledVector(f0.bin, Math.cos(a) * 62).addScaledVector(f0.tan, Math.sin(a) * 62); P.y = this.level + 32 + 5 * Math.sin(a * 3);
      this.fireAt(t + 1.6 + 0.02 * k, P, 1, [0, 1, 3][k % 3]); }
    for (let k = 0; k < 8; k++) { const a = (k + 0.5) / 8 * 6.2832, P = f0.p.clone().addScaledVector(f0.bin, Math.cos(a) * 105).addScaledVector(f0.tan, Math.sin(a) * 105); P.y = this.level + 60;
      this.fireAt(t + 3.0 + 0.04 * k, P, 1, [2, 1][k % 2]); } }
};
// fire one shell: from a barge far to one side of the route ahead, bursting high, never over the track itself
TideWorld.prototype.fire = function (t, s, type) {
  const st = this.stage, r = this.fwRnd, U = this.fwU;
  // a burst is ≈ 110 m across: it must open well clear of the whole route and of the lens. Where the road curls back,
  // a point beside a future stretch can lie right on the camera's way, and the camera then flew through a burst — its
  // trails turned into long white lines across the whole frame
  const cam = st.camera.position;
  for (let tries = 0; tries < 14; tries++) {
    const fr = st.frameAt(Math.min(st.A.duration, t + 5 + 7 * r())), side = r() < 0.5 ? -1 : 1;
    const L = fr.p.clone().addScaledVector(fr.bin, side * (75 + 110 * r())).addScaledVector(fr.tan, (r() - 0.5) * 90); L.y = this.level;
    if (!clearOfPath(st, L, 70) || Math.hypot(L.x - cam.x, L.z - cam.z) < 110) { if (tries < 13) continue; return; }
    const i = this.fwK++ % this.NS, rise = 1.8 + 0.8 * r(), H = 45 + 50 * Math.min(1, s) * (0.6 + 0.4 * r());
    U.uSL.value[i].set(L.x, L.y, L.z, t); U.uSP.value[i].set(L.x + (r() - 0.5) * 6, L.y + H, L.z + (r() - 0.5) * 6, t + rise);
    U.uSQ.value[i].set(type, (type === 2 ? 26 : 34) + 26 * Math.min(1, s), 0.55 + 0.6 * Math.min(1, s), r() * 6.28);
    return;
  }
};
TideWorld.prototype.fireworks = function (t, dt, fr, F) {
  const st = this.stage, r = this.fwRnd, A = st.A;
  if (t < this.fwT - 0.5) { for (const v of this.fwU.uSQ.value) v.y = 0; this.fwHit = -99; this.fwLast = -99; this.fwSec = 0; }   // seeking back clears the sky
  const el = Math.min(1, Math.max(0, t - this.fwT)); this.fwT = t;                                                    // elapsed song time, whatever the frame rate
  const pz = st.pulseNow ?? 0.5, pick = () => (pz > 0.55 ? (r() < 0.55 ? 0 : 1) : (r() < 0.6 ? 2 : 0));
  if (F.hitT > this.fwHit && t - F.hitT < 0.25 && F.hitA > 0.35 && t - this.fwLast > 0.45) { this.fwHit = F.hitT; this.fwLast = t; this.fire(t, F.hitA, pick()); }
  const secs = A.sections; while (this.fwSec < secs.length && secs[this.fwSec] <= t) { const ts = secs[this.fwSec++]; if (ts > 0.5 && t - ts < 0.5)
    for (let k = 0; k < 5; k++) this.fire(t + k * 0.18, 0.9, [3, 0, 2, 0, 3][k]); }                                 // a salvo for each new section
  this.fwAcc = (this.fwAcc || 0) + el * (0.55 + 1.6 * st.energy);                                                   // a fireworks show never stops: more shells the fuller the music
  while (this.fwAcc >= 1) { this.fwAcc -= 1 + 0.6 * (r() - 0.5); this.fire(t, 0.45 + 0.55 * r() * (0.5 + st.energy), pick()); }
  // the brightest recent burst lights the sea
  let best = 0, bp = null; for (let i = 0; i < this.NS; i++) { const P = this.fwU.uSP.value[i], Q = this.fwU.uSQ.value[i], a = t - P.w; if (Q.y > 0 && a > 0 && a < 1.5) { const I = Q.z * Math.exp(-a * 2.5); if (I > best) { best = I; bp = P; } } }
  // the light on the sea follows the bursts as one envelope — it rises over ~0.4 s and falls slowly — so a salvo (five
  // shells 0.18 s apart) or a busy sky reads as one swell of light, never as separate flashes (photosensitivity: at
  // most three flashes a second over a large area)
  const Fl = this.u.uFlash.value, cur = Fl.w || 0, rate = el > 0 ? el : 0;
  const nw = best > cur ? Math.min(best, cur + 2.2 * rate) : Math.max(best, cur - 0.9 * rate);
  if (bp) { if (cur < 0.02) Fl.set(bp.x, bp.y, bp.z, nw); else { const k = Math.min(1, rate * 3); Fl.x += (bp.x - Fl.x) * k; Fl.y += (bp.y - Fl.y) * k; Fl.z += (bp.z - Fl.z) * k; Fl.w = nw; } }
  else Fl.w = nw;
};

// ---------------------------------------------------------------------------------------------- 霓虹深井 · Neon Well
// A rainy vertical city. The route is a street between towers 70–310 m tall, so from the stage the sky is a narrow
// slot. Every tower carries one of the 16 bands: its windows light from the street up to that band's level, like a
// meter the size of a building (bass on the left of the route in acid green, treble on the right in teal). Rain
// follows the treble, cars run in the air lanes above the street, the wet street mirrors everything. At a drop the
// city goes dark from the top down while the music draws in, then re-ignites from the stage outward and upward;
// at the strongest drop the membrane's own mode shape is projected over the street as a hologram.
// No signs carry letters: every light is a window, an edge strip or a plain band.
class CyberWorld {
  constructor(stage, lib) {
    this.stage = stage; this.lib = lib; const S = stage.sceneDef, W = stage.world, P = stage.path, Fr = P.frames, rnd = rng(2077);
    const fy = this.floorY = pathFloor(stage) - 4;
    this.lvl = new Float32Array(16);
    // ---- towers: rows along both sides of the street, then a skyline filling every direction
    const towers = [], tiers = [], greebles = [], masts = [], bridges = [], tanks = [], extra = [], cables = [];
    const fits = (x, z, r, clear) => { if (!clearOfPath(stage, { x, z }, r + clear)) return false;
      for (const T of towers) if ((T.x - x) ** 2 + (T.z - z) ** 2 < (T.r + r + 5) ** 2) return false; return true; };
    const addTower = (x, z, rot, band, near) => {
      const w = near ? 14 + rnd() * 16 : 20 + rnd() * 28, d = near ? 14 + rnd() * 16 : 20 + rnd() * 28, r = Math.hypot(w, d) / 2;
      if (!fits(x, z, r, near ? 34 : 50)) return null;
      const H = near ? 90 + rnd() * 170 : 130 + rnd() * 200, seed = rnd(), T = { x, z, r, w, d, H, rot, band, seed, near };
      towers.push(T);
      // setback tiers: the footprint steps in as the tower rises
      const nt = H > 150 ? 3 : H > 100 ? 2 : 1, split = nt === 1 ? [1] : nt === 2 ? [0.62, 0.38] : [0.48, 0.32, 0.2];
      let y = fy, tw = w, td = d;
      for (let k = 0; k < nt; k++) { const h = H * split[k]; tiers.push({ x, z, y: y + h / 2, w: tw, h, d: td, rot, band, seed, H, kind: 0, tz: k + (near ? 10 : 0) }); y += h; tw *= 0.74 + 0.1 * rnd(); td *= 0.74 + 0.1 * rnd(); }
      T.top = y; T.tw = tw / (0.79); T.td = td / 0.79;
      // rooftop machinery and a mast with a red aviation light
      const c = Math.cos(rot), s = Math.sin(rot), loc = (a, b) => [x + c * a + s * b, z - s * a + c * b];
      for (let k = 0, n = 2 + Math.floor(rnd() * 3); k < n; k++) { const bw = 3 + rnd() * 6, bd = 3 + rnd() * 6, bh = 2 + rnd() * 5, [gx, gz] = loc((rnd() - 0.5) * (T.tw - bw) * 0.8, (rnd() - 0.5) * (T.td - bd) * 0.8);
        greebles.push({ x: gx, z: gz, y: y + bh / 2, w: bw, h: bh, d: bd, rot }); }
      if (rnd() < 0.4) { const tr = 1.6 + rnd() * 1.4, th = 3 + rnd() * 2.5, [tx, tz] = loc((rnd() - 0.5) * T.tw * 0.5, (rnd() - 0.5) * T.td * 0.5); tanks.push({ x: tx, z: tz, y: y + 1.2 + th / 2, w: tr * 2, h: th, d: tr * 2, rot });
        greebles.push({ x: tx, z: tz, y: y + 0.6, w: tr * 1.6, h: 1.2, d: tr * 1.6, rot }); }   // a water tank on a low stand
      if (rnd() < 0.55) { const mh = 8 + rnd() * 26, [mx, mz] = loc((rnd() - 0.5) * T.tw * 0.5, (rnd() - 0.5) * T.td * 0.5);
        greebles.push({ x: mx, z: mz, y: y + mh / 2, w: 0.5, h: mh, d: 0.5, rot }); masts.push([mx, y + mh + 0.4, mz, rnd()]); }
      // air-conditioner units and pipe boxes on the lower facades of the street rows
      const fr1 = x => x - Math.floor(x), scrFace = fr1(seed * 7.77) < 0.6 ? Math.floor(fr1(seed * 3.3) * 4) : -1;   // the face that carries a screen gets no clutter
      if (near) for (let k = 0; k < 18; k++) { const face = Math.floor(rnd() * 4), fl = 1 + Math.floor(rnd() * 14), along = (rnd() - 0.5) * 0.8; if ([2, 3, 0, 1][face] === scrFace) continue;
        const hw = face < 2 ? w / 2 : d / 2, a = face < 2 ? along * d : (face === 2 ? 1 : -1) * (w / 2 + 0.45), b = face < 2 ? (face === 0 ? 1 : -1) * (d / 2 + 0.45) : along * w;
        const [gx, gz] = loc(face < 2 ? along * w : a, face < 2 ? b : along * d);
        if (hw < 2) continue; greebles.push({ x: gx, z: gz, y: fy + fl * 3.4 + 0.9, w: 1.3, h: 0.85, d: 0.9, rot: rot + (face < 2 ? 0 : Math.PI / 2) }); }
      return T;
    };
    // street rows: walk the route every ~20 m; left of the route = bass bands, right = treble bands
    let acc = 0, k8 = 0;
    for (let i = 1; i < Fr.length; i++) { acc += Fr[i].p.distanceTo(Fr[i - 1].p); if (acc < 17) continue; acc = 0; k8++;
      const fr = Fr[i], tn = fr.tan.clone().setY(0).normalize(), bn = new THREE.Vector3(tn.z, 0, -tn.x), rot = Math.atan2(tn.x, tn.z);
      const pair = [];
      for (const sd of [-1, 1]) {
        const lat = 44 + rnd() * 10, p = fr.p.clone().addScaledVector(bn, sd * lat).addScaledVector(tn, (rnd() - 0.5) * 6);
        pair.push(addTower(p.x, p.z, rot, (sd < 0 ? 0 : 8) + (k8 % 8), true));
        const lat2 = 80 + rnd() * 40, q = fr.p.clone().addScaledVector(bn, sd * lat2).addScaledVector(tn, (rnd() - 0.5) * 20);
        if (rnd() < 0.8) addTower(q.x, q.z, rot + (rnd() < 0.3 ? 0.4 : 0), (sd < 0 ? 0 : 8) + ((k8 + 3) % 8), false);
      }
      // a skybridge high over the street between the two street towers
      const [A, B] = pair;
      // power and data cables strung across the street, high above the camera; they sway with the bass
      if (A && B && rnd() < 0.6) { const ax = B.x - A.x, az = B.z - A.z, L = Math.hypot(ax, az), ux = ax / L, uz = az / L, ra = Math.min(A.w, A.d) / 2, rb = Math.min(B.w, B.d) / 2, top = Math.min(A.top, B.top) - fy - 12;
        for (let c = 0, n = 2 + Math.floor(rnd() * 3); c < n && top > 45; c++) { const y = fy + 34 + rnd() * Math.min(80, top - 34), sag = 3 + 0.035 * L + rnd() * 5;
          cables.push({ a: [A.x + ux * ra, y, A.z + uz * ra], b: [B.x - ux * rb, y + (rnd() - 0.5) * 6, B.z - uz * rb], sag, dir: [tn.x, tn.z], ph: rnd() * 6.28 }); } }
      if (A && B && rnd() < 0.3) { const hTop = Math.min(A.top, B.top) - fy; if (hTop > 95) {
        const y = fy + 70 + rnd() * Math.min(70, hTop - 85), ax = B.x - A.x, az = B.z - A.z, L = Math.hypot(ax, az);
        bridges.push({ x: (A.x + B.x) / 2, z: (A.z + B.z) / 2, y, w: L, h: 4.5, d: 7, rot: Math.atan2(-az, ax), kind: 2 }); } }
    }
    // the skyline: everything else around the route, so no direction ends in empty night
    let mnx = 1e9, mxx = -1e9, mnz = 1e9, mxz = -1e9; for (const f of Fr) { mnx = Math.min(mnx, f.p.x); mxx = Math.max(mxx, f.p.x); mnz = Math.min(mnz, f.p.z); mxz = Math.max(mxz, f.p.z); }
    for (let tries = 0, n = 0; tries < 9000 && n < 420; tries++) {
      const x = mnx - 320 + rnd() * (mxx - mnx + 640), z = mnz - 320 + rnd() * (mxz - mnz + 640);
      let bd = 1e18, bi = 0; for (let i = 0; i < Fr.length; i += 10) { const q = Fr[i].p, dd = (q.x - x) ** 2 + (q.z - z) ** 2; if (dd < bd) { bd = dd; bi = i; } }
      if (bd < 105 * 105) continue;
      const fr = Fr[bi], side = (x - fr.p.x) * fr.bin.x + (z - fr.p.z) * fr.bin.z;
      if (addTower(x, z, Math.atan2(fr.tan.x, fr.tan.z) + (rnd() < 0.5 ? 0 : 0.3), (side < 0 ? 0 : 8) + Math.floor(rnd() * 8), false)) n++;
    }
    this.towers = towers;
    this.buildLamps(stage, extra, towers, rnd); this.buildRail(stage, extra, rnd);
    // ---- one instanced mesh for every box: tower tiers (kind 0), machinery (1), skybridges (2)
    const all = [...tiers, ...greebles.map(g => ({ ...g, kind: 1, band: 0, seed: 0, H: 1 })), ...bridges.map(b => ({ ...b, band: 0, seed: rnd(), H: 1 })), ...extra];
    const N = all.length, aA = new Float32Array(N * 4), aB = new Float32Array(N * 4), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), yAx = new THREE.Vector3(0, 1, 0);
    const box = new THREE.BoxGeometry(1, 1, 1);
    this.lvU = { value: new Array(16).fill(0) };
    this.u = { uCam: stage.shared.uCam, uTime: stage.shared.uTime, uBeat: stage.shared.uBeat, uLv: this.lvU, uBg: { value: new THREE.Color(S.bg) }, uWalk: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, -99, 0)) }, uWalkOn: { value: 0 },
      uColLo: { value: new THREE.Color(S.colA) }, uColHi: { value: new THREE.Color(S.colB) }, uBlack: { value: 0 }, uIgnT: { value: -99 }, uIgnP: { value: new THREE.Vector3() },
      uStrip: { value: 0 }, uFloor: { value: fy }, uSpec: { value: this.specTexture(stage) }, uRows: { value: this.specRows }, uRF: { value: 20 }, uT: { value: 0 } };
    const mesh = new THREE.InstancedMesh(box, new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: /* glsl */`
attribute vec4 aA, aB; varying vec3 vW, vN, vP, vNo, vTu; varying vec4 vA, vB;
void main() { vA = aA; vB = aB; vP = position; vNo = normal; mat4 M = modelMatrix * instanceMatrix; vN = normalize(mat3(M) * normal);
  vTu = normalize(mat3(M) * (abs(normal.x) > 0.5 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
  vec4 w = M * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}

uniform vec3 uCam, uBg, uColLo, uColHi, uIgnP; uniform float uLv[16]; uniform float uTime, uBeat, uBlack, uIgnT, uStrip, uFloor, uRows, uRF, uT, uWalkOn; uniform sampler2D uSpec; uniform vec4 uWalk[4];
varying vec3 vW, vN, vP, vNo, vTu; varying vec4 vA, vB;
${NOISE}
float h1(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW); float d = length(uCam - vW), kind = vB.w;
  vec3 col = vec3(0.014, 0.016, 0.018) * (0.5 + 0.5 * clamp(N.y * 0.5 + 0.5, 0.0, 1.0));            // dark wet concrete
  col += vec3(0.02, 0.025, 0.025) * pow(1.0 - abs(dot(N, V)), 5.0);
  bool side = abs(vNo.y) < 0.5; float alive = 1.0 - uBlack;
  if (kind < 0.5 && side) {
    float hw = abs(vNo.x) > 0.5 ? vB.z * 0.5 : vB.x * 0.5, u = abs(vNo.x) > 0.5 ? vP.z * vB.z : vP.x * vB.x;
    float y = vW.y - uFloor, Ht = vA.w, hf = clamp(y / Ht, 0.0, 1.0), seed = vA.y; int band = int(vA.x + 0.5);
    float tier = mod(vA.z, 10.0), near = step(9.5, vA.z);
    float lv = uLv[band];
    vec3 neon = vA.x < 7.5 ? uColLo : uColHi;
    // re-ignition: a front leaves the stage at 70 m/s and climbs each tower
    float ia = uTime - uIgnT - length(vW.xz - uIgnP.xz) / 70.0 - hf * 0.7, ign = ia > 0.0 && ia < 4.0 ? exp(-ia * 1.6) : 0.0;
    // three facade systems: punched windows, ribbon windows, and a glass curtain wall with vertical fins
    float ft = floor(fract(seed * 3.71) * 3.0), cwid = ft < 0.5 ? 1.8 : ft < 1.5 ? 1.5 : 3.6;
    vec4 rc = ft < 0.5 ? vec4(0.14, 0.3, 0.86, 0.82) : ft < 1.5 ? vec4(0.03, 0.34, 0.97, 0.86) : vec4(0.0, 0.07, 1.0, 0.97);
    vec2 g = vec2((u + hw) / cwid, y / 3.4), cell = floor(g), f = fract(g), fw = fwidth(g); float px = max(fw.x, fw.y), far = smoothstep(0.3, 0.8, px);
    float h = h1(cell + seed * 91.7 + vec2(abs(vNo.x) * 17.0, vNo.z * 5.0));
    vec2 m = smoothstep(rc.xy - fw, rc.xy + fw, f) * (1.0 - smoothstep(rc.zw - fw, rc.zw + fw, f));
    float area = (rc.z - rc.x) * (rc.w - rc.y), pL = ft < 1.5 ? 0.2 : 0.14;
    float win = mix(m.x * m.y, area, far), occ = mix(step(1.0 - pL, h), pL, far) * alive;
    // a lit room has depth: its back wall shifts with the view (parallax), side walls and ceiling stay darker
    float vn = max(dot(V, N), 0.15); vec2 fb = f + vec2(-dot(V, vTu) / cwid, -V.y / 3.4) * 2.6 / vn;
    float back = step(rc.x, fb.x) * step(fb.x, rc.z) * step(rc.y, fb.y) * step(fb.y, rc.w);
    vec3 room = mix(vec3(0.62, 0.75, 0.85), vec3(1.0, 0.72, 0.45), step(0.55, fract(h * 7.3))) * (0.035 + 0.045 * fract(h * 3.1));
    room *= mix(mix(0.38, 0.8 + 0.35 * smoothstep(rc.y, rc.w, fb.y), back), 0.75, far);
    /* the people inside: some rooms behind lowered blinds (thin slats), some with a curtain half drawn, a few lit
       only by a television (cold, flickering) */
    float hk = fract(h * 13.7), wy = (f.y - rc.y) / (rc.w - rc.y), wx = (f.x - rc.x) / (rc.z - rc.x);
    if (hk < 0.3) { float sl = wy * 14.0, sw2 = fwidth(sl) + 1e-4; room *= mix(0.45 + 0.55 * smoothstep(0.35 - sw2, 0.35 + sw2, abs(fract(sl) - 0.5) * 2.0), 0.72, smoothstep(0.3, 0.8, sw2)); }
    else if (hk < 0.5) { float ce = fract(h * 29.3) < 0.5 ? wx : 1.0 - wx, cw2 = fwidth(wx) * 1.5 + 1e-4; room *= mix(mix(0.3, 1.0, smoothstep(0.42 - cw2, 0.42 + cw2, ce)), 0.7, far); }
    else if (hk < 0.56) { float fl = 0.55 + 0.45 * vnoise(vec2(uTime * 7.0 + h * 50.0, h)); room = vec3(0.25, 0.4, 0.75) * 0.05 * fl * mix(0.6 + 0.4 * back, 0.8, far); }
    /* rain running down the glass of the near towers: thin rivulets that catch the street's neon, slipping downward */
    float riv = 0.0; if (near > 0.5 && d < 90.0) { float rx = (u + hw) * 6.0, rcell = floor(rx), rh = h1(vec2(rcell, seed * 17.0));
      float rl = smoothstep(0.75, 0.95, vnoise(vec2(rcell * 3.1, y * 0.35 + uTime * (0.8 + rh) + rh * 40.0))), rxw = fwidth(rx) + 1e-4;
      riv = rl * (1.0 - smoothstep(0.06, 0.06 + rxw * 1.5, abs(fract(rx) - 0.5 - (rh - 0.5) * 0.6))) * step(0.55, rh) * smoothstep(90.0, 40.0, d); }
    vec3 glass = (neon * 0.06 + vec3(0.03, 0.035, 0.04)) * riv + (ft > 1.5 ? vec3(0.008, 0.011, 0.014) + vec3(0.05, 0.065, 0.07) * pow(1.0 - abs(dot(N, V)), 3.0) : vec3(0.006, 0.008, 0.01) + vec3(0.03, 0.04, 0.04) * pow(1.0 - abs(dot(N, V)), 4.0));
    vec3 wc = glass + room * occ + neon * ign * 0.5 * mix(step(0.4, h), 0.6, far);
    col = mix(col * (1.0 - 0.45 * step(0.93, fract(g.y)) * (1.0 - far)), wc, win);
    if (ft > 1.5) { float e = min(f.x, 1.0 - f.x) * cwid, fin = (1.0 - smoothstep(0.09, 0.09 + fwidth(e) * 1.5, e)) * (1.0 - far);   // fins at every 3.6 m
      col = mix(col, vec3(0.022, 0.025, 0.028) + vec3(0.06, 0.07, 0.075) * ((1.0 - abs(dot(N, V))) * (1.0 - abs(dot(N, V)))), fin); }
    // a drainpipe or a riser bundle down some faces of the street towers: round in section, neon on its flank
    if (near > 0.5) { float pu = hw - 1.4 - 2.5 * fract(seed * 19.3), dp = abs(u - pu * sign(fract(seed * 23.9) - 0.5)), pr2 = 0.16 + 0.1 * fract(seed * 41.7);
      float pw2 = fwidth(u) + 1e-4, pm = (1.0 - smoothstep(pr2 - pw2, pr2 + pw2, dp)) * step(0.4, fract(seed * 7.1 + vNo.x * 0.3 + vNo.z * 0.7)) * (1.0 - smoothstep(0.6, 1.2, pw2 / pr2));
      float xs = clamp(dp / pr2, 0.0, 1.0), sh2 = sqrt(1.0 - xs * xs);
      vec3 pc = vec3(0.012, 0.013, 0.015) * (0.4 + 0.6 * sh2) + neon * 0.08 * pow(xs, 3.0) * alive + vec3(0.05) * pow(sh2, 12.0);
      pc *= 1.0 - 0.6 * step(0.96, fract(y / 3.4 + 0.1));                                                  /* brackets at every floor */
      col = mix(col, pc, pm); }
    // the meter: one column of LED segments up the middle of every face, lit from the street to the band's level;
    // the inhale switches it off from the top down
    float cw = min(1.3, hw * 0.12), uw = fwidth(u) + 1e-4, col1 = 1.0 - smoothstep(cw - uw, cw + uw, abs(u));
    float sy = y / 3.4, sf = fract(sy), syw = fwidth(sy) + 1e-4, segm = mix(smoothstep(0.12 - syw, 0.12 + syw, sf) * (1.0 - smoothstep(0.82 - syw, 0.82 + syw, sf)), 0.7, smoothstep(0.3, 0.8, syw));
    float onM = step(hf, lv * 0.97 + 0.015) * (1.0 - step(1.0 - uBlack * 1.15, hf)), pk = 1.0 - smoothstep(0.0, 0.012 + syw * 3.4 / Ht, abs(hf - lv * 0.97 - 0.015));
    vec3 led = neon * (onM * (0.35 + 0.55 * hf) + pk * 1.1) * alive + neon * 0.03 + neon * ign * 1.2;
    col = mix(col, led * segm + vec3(0.01) * (1.0 - segm), col1);
    // edge strips on some towers: a thin vertical light on each corner, flashing with the drum hits
    float ew = fwidth(u) * 1.2 + 1e-4, strip = (1.0 - smoothstep(0.18, 0.18 + ew, hw - abs(u))) * step(fract(seed * 5.31), 0.35);
    vec3 sc = fract(seed * 11.7) < 0.12 ? vec3(1.0, 0.1, 0.07) : neon;
    vec4 towerNote=acousticAt(.82*hf+.21*seed);
    float floorPulse=mix(towerNote.x,towerNote.z,hf);
    float reveal=1.-.23*(1.-far)*win*(1.-back);
    float channel=vP.y*vB.y*.43+seed*17.;
    float shutter=cos(channel*6.283)*(1.-smoothstep(.15,.48,fwidth(channel)));
    col*=1.-.14*win*(1.-back)*(1.-shutter);
    col+=sc*.035*strip*alive*smoothstep(15.,93.,d)*(1.-far);
    col*=reveal*(1.-.27*smoothstep(45.,220.,d));
    col+=sc*strip*((.13+.4*uStrip+.48*floorPulse+.31*towerNote.w)*alive+1.5*ign)*(1.-.68*far);
    // a crown band at the top of every tier, as bright as its band is loud
    float crown = 1.0 - smoothstep(1.0, 1.0 + fwidth(vP.y * vB.y) * 1.5, (0.5 - vP.y) * vB.y);
    float topT = step(Ht - 1.0, y + (0.5 - vP.y) * vB.y);                                               // the bright crown only at the very top
    col += neon * crown * ((0.12 + 0.7 * lv) * alive + 1.2 * ign) * (0.25 + 0.75 * topT);
    // street level of the street towers: shop windows (lit interiors or closed shutters) under a thin neon line
    if (near > 0.5 && tier < 0.5 && y < 4.8) {
      float sx = (u + hw) / 4.2, sfx = fract(sx), shh = h1(vec2(floor(sx), seed * 53.0) + vNo.xz * 7.0);
      float gls = step(0.45, y) * step(y, 3.6) * smoothstep(0.0, fwidth(sx) * 1.5, min(sfx, 1.0 - sfx) - 0.025);
      vec3 shop = shh < 0.6 ? mix(vec3(1.0, 0.8, 0.58), shh < 0.18 ? neon : vec3(0.72, 0.86, 0.92), step(0.3, shh)) * (0.06 + 0.09 * fract(shh * 9.0)) * alive
                            : vec3(0.022) * (0.55 + 0.45 * step(0.5, fract(y * 6.0)));
      col = mix(vec3(0.012), shop, gls);
      col += neon * (1.0 - smoothstep(0.0, fwidth(y) * 1.5, abs(y - 4.05) - 0.05)) * step(shh, 0.75) * (0.28 + 0.4 * lv) * alive;
    }
    // giant screens on some towers: the song itself, without a single letter — a scrolling spectrogram (bass left,
    // treble right, now at the top) or the loudness history as a bar graph, drawn as an LED dot matrix
    float face = abs(vNo.x) > 0.5 ? (vNo.x > 0.0 ? 0.0 : 1.0) : (vNo.z > 0.0 ? 2.0 : 3.0);
    if (tier < 0.5 && fract(seed * 7.77) < 0.6 && abs(face - floor(fract(seed * 3.3) * 4.0)) < 0.5) {
      float sw = min(hw * 0.8, 14.0), y0 = max(9.0, 0.22 * vB.y), sH = min(0.62 * vB.y, sw * 2.6);
      vec2 sm = vec2(u + sw, y - y0);
      if (sm.x > 0.0 && sm.x < 2.0 * sw && sm.y > 0.0 && sm.y < sH) {
        float inner = step(0.45, min(min(sm.x, 2.0 * sw - sm.x), min(sm.y, sH - sm.y)));
        vec2 pq = sm / 0.5, pf = fract(pq), pw = fwidth(pq); float far2 = smoothstep(0.35, 0.8, max(pw.x, pw.y));
        float dm = mix(smoothstep(0.1 - pw.x, 0.1 + pw.x, pf.x) * (1.0 - smoothstep(0.9 - pw.x, 0.9 + pw.x, pf.x)) * smoothstep(0.1 - pw.y, 0.1 + pw.y, pf.y) * (1.0 - smoothstep(0.9 - pw.y, 0.9 + pw.y, pf.y)), 0.64, far2);
        vec2 sp = (floor(pq) + 0.5) * 0.5 / vec2(2.0 * sw, sH);
        vec3 led;
        if (fract(seed * 13.1) < 0.6) { float b = floor(sp.x * 16.0), tt = uT - (1.0 - sp.y) * 10.0;
          float v = texture2D(uSpec, vec2((b + 0.5) / 17.0, (tt * uRF + 0.5) / uRows)).r * step(0.0, tt);
          v = smoothstep(0.25, 0.95, v); led = mix(uColLo, uColHi, b / 15.0) * v * v * 0.8; }
        else { float c = floor(sp.x * 40.0), tt = uT - (1.0 - (c + 0.5) / 40.0) * 12.0;
          float L = texture2D(uSpec, vec2(16.5 / 17.0, (tt * uRF + 0.5) / uRows)).r * step(0.0, tt);
          led = mix(uColLo * 0.8, vec3(1.0, 0.1, 0.07), step(0.86, sp.y)) * step(sp.y, L * 0.98) * 0.6 + uColHi * 0.05 * step(abs(sp.y - 0.5), 0.01); }
        col = mix(vec3(0.01), (vec3(0.004) + led * alive * (1.0 + 1.5 * ign)) * dm, inner);
      }
    }
  } else if (kind > 3.5) {                                                                           // maglev beam: dark steel, two running rails on top, a light line underneath
    float ew = fwidth(vP.x) * 1.5 + 1e-4;
    if (vNo.y > 0.5) col += vec3(0.12, 0.13, 0.14) * (1.0 - smoothstep(0.0, ew, abs(abs(vP.x) - 0.33) - 0.03)) * (0.3 + pow(1.0 - abs(dot(N, V)), 3.0));
    if (vNo.y < -0.5) col += uColHi * 0.55 * alive * (1.0 - smoothstep(0.0, ew, abs(vP.x) - 0.06));
  } else if (kind > 2.5) {                                                                           // street lamp: a light bar, lit underneath
    col = vA.rgb * vA.w * (vNo.y < -0.5 ? 1.0 : 0.12) * (0.15 + 0.85 * alive);
    if (uWalkOn > 0.5) { float wk = 0.0; for (int i = 0; i < 4; i++) { float a = uT - uWalk[i].z; if (a < 0.0 || a > 2.0) continue; vec2 dv = vW.xz - uWalk[i].xy; wk += exp(-a * 2.6) * exp(-dot(dv, dv) / 60.0); }
      col += vec3(1.0, 0.78, 0.45) * min(wk, 1.5) * 4.5 * (vNo.y < -0.5 ? 1.0 : 0.35); }   /* the walking bass: each note lights the next lamp along the street */
  } else if (kind > 1.5 && side && abs(vNo.z) > 0.5) {                                                 // skybridge: one long lit window band
    float gb = abs(vP.y) * vB.y, x = vP.x * vB.x / 2.0, fx = fract(x), fw = fwidth(x) + 1e-4;
    float band = (1.0 - smoothstep(0.9, 0.9 + fwidth(gb) * 1.5, gb)) * smoothstep(0.0, fw * 1.5, abs(fx - 0.5) - 0.06);
    col = mix(col, vec3(0.005) + uColHi * 0.55 * alive, band);
  }
  col+=vec3(.012,.022,.044)*(1.0-exp(-d*.022));
  col=mix(col,vec3(.036,.015,.061),smoothstep(36.0,270.0,d)*.44);
  col = mix(col, uBg, smoothstep(260.0, 950.0, d));
  gl_FragColor = vec4(col, 1.0);
}` }), N);
    all.forEach((b, i) => { q.setFromAxisAngle(yAx, b.rot); m4.compose(new THREE.Vector3(b.x, b.y, b.z), q, new THREE.Vector3(b.w, b.h, b.d)); mesh.setMatrixAt(i, m4);
      aA.set(b.aA || [b.band, b.seed, b.tz || 0, b.H], i * 4); aB.set([b.w, b.h, b.d, b.kind], i * 4); });
    box.setAttribute('aA', new THREE.InstancedBufferAttribute(aA, 4)); box.setAttribute('aB', new THREE.InstancedBufferAttribute(aB, 4));
    mesh.frustumCulled = false; mesh.renderOrder = -4; W.add(mesh); this.city = mesh;
    // aviation lights: one red point on each mast, slow blink
    { const n = masts.length, pa = new Float32Array(n * 3), sa = new Float32Array(n); masts.forEach((m, i) => { pa.set(m.slice(0, 3), i * 3); sa[i] = m[3]; });
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pa, 3)); g.setAttribute('aS', new THREE.BufferAttribute(sa, 1));
      const pts = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: stage.shared.uTime, uBlack: this.u.uBlack },
        vertexShader: `attribute float aS; uniform float uTime, uBlack; varying float vI; void main() { vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vI = (step(0.82, fract(uTime * 0.5 + aS)) * 0.9 + 0.15) * (1.0 - uBlack); gl_PointSize = clamp(900.0 / c.w, 2.0, 5.0); gl_Position = c; }`,
        fragmentShader: `varying float vI; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = (1.0 - smoothstep(0.6, 1.0, d)) * vI; if (a < 0.01) discard; gl_FragColor = vec4(vec3(1.0, 0.12, 0.08) * a, 1.0); }` }));
      pts.frustumCulled = false; pts.renderOrder = -3; W.add(pts); }
    // rooftop water tanks: the same material, a round body
    if (tanks.length) { const cg = new THREE.CylinderGeometry(0.5, 0.5, 1, 20), n = tanks.length, ta = new Float32Array(n * 4), tb = new Float32Array(n * 4);
      const tm = new THREE.InstancedMesh(cg, mesh.material, n);
      tanks.forEach((b, i) => { q.setFromAxisAngle(yAx, b.rot); m4.compose(new THREE.Vector3(b.x, b.y, b.z), q, new THREE.Vector3(b.w, b.h, b.d)); tm.setMatrixAt(i, m4); ta.set([0, 0, 0, 1], i * 4); tb.set([b.w, b.h, b.d, 1], i * 4); });
      cg.setAttribute('aA', new THREE.InstancedBufferAttribute(ta, 4)); cg.setAttribute('aB', new THREE.InstancedBufferAttribute(tb, 4));
      tm.frustumCulled = false; tm.renderOrder = -4; W.add(tm); }
    this.buildCables(stage, cables); this.buildMarkings(stage);
    this.buildStreet(stage); this.buildRain(stage); this.buildTraffic(stage); this.buildHolo(stage); this.buildTrain(stage);
  }
  // the song's spectrum (16 bands) and loudness as a texture: one row per 1/20 s, for the screens
  specTexture(stage) {
    const A = stage.A, RF = 20, rows = Math.min(16000, Math.ceil(A.duration * RF) + 1), data = new Uint8Array(17 * rows);
    for (let j = 0; j < rows; j++) { const f = Math.min(A.nFrames - 1, Math.round(j / RF * A.fps));
      for (let b = 0; b < 16; b++) data[j * 17 + b] = Math.round(255 * Math.min(1, A.spec16 ? A.spec16[f * 16 + b] : 0));
      data[j * 17 + 16] = Math.round(255 * Math.min(1, (stage.loudS && stage.loudS[f]) || 0)); }
    const tex = new THREE.DataTexture(data, 17, rows, THREE.RedFormat, THREE.UnsignedByteType); tex.unpackAlignment = 1;
    tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true; this.specRows = rows; return tex;
  }
  // street lamps along both kerbs: a pole and a light bar over the pavement
  buildLamps(stage, extra, towers, rnd) {
    const Fr = stage.path.frames, fy = this.floorY; let acc = 0;
    for (let i = 1; i < Fr.length; i++) { acc += Fr[i].p.distanceTo(Fr[i - 1].p); if (acc < 23) continue; acc = 0;
      const fr = Fr[i], tn = fr.tan.clone().setY(0).normalize(), bn = new THREE.Vector3(tn.z, 0, -tn.x), rot = Math.atan2(tn.x, tn.z);
      for (const sd of [-1, 1]) { const p = fr.p.clone().addScaledVector(bn, sd * 36);
        if (!clearOfPath(stage, p, 32) || towers.some(T => (T.x - p.x) ** 2 + (T.z - p.z) ** 2 < (T.r + 2) ** 2)) continue;
        extra.push({ x: p.x, z: p.z, y: fy + 4.3, w: 0.22, h: 8.6, d: 0.22, rot, kind: 1, band: 0, seed: 0, H: 1 });
        const hx = p.x - bn.x * sd * 1.3, hz = p.z - bn.z * sd * 1.3;
        extra.push({ x: hx, z: hz, y: fy + 8.55, w: 3.0, h: 0.2, d: 0.55, rot, kind: 3, aA: [0.82, 0.94, 1.0, 0.7] }); } }
  }
  // an elevated maglev line high above one side of the street, on cantilever arms from the tower row
  buildRail(stage, extra, rnd) {
    const Fr = stage.path.frames, fy = this.floorY, raw = []; let acc = 0;
    for (let i = 1; i < Fr.length; i++) { acc += Fr[i].p.distanceTo(Fr[i - 1].p); if (acc < 4 && i < Fr.length - 1) continue; acc = 0;
      const fr = Fr[i], tn = fr.tan.clone().setY(0).normalize(), bn = new THREE.Vector3(tn.z, 0, -tn.x);
      raw.push(fr.p.clone().addScaledVector(bn, -24).setY(fy + 36)); }
    // smoothed (±24 m), then extended 120 m beyond both ends so the line comes from and goes into the city
    const pts = raw.map((_, i) => { const v = new THREE.Vector3(); let n = 0; for (let k = -6; k <= 6; k++) { const q = raw[Math.max(0, Math.min(raw.length - 1, i + k))]; v.add(q); n++; } return v.divideScalar(n); });
    if (pts.length < 2) return;
    const d0 = pts[0].clone().sub(pts[1]).normalize(), d1 = pts[pts.length - 1].clone().sub(pts[pts.length - 2]).normalize();
    for (let k = 1; k <= 30; k++) { pts.unshift(pts[0].clone().addScaledVector(d0, 4)); pts.push(pts[pts.length - 1].clone().addScaledVector(d1, 4)); }
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    this.rail = { pts, cum, L: cum[cum.length - 1] };
    for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz), rot = Math.atan2(dx, dz);
      extra.push({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, y: a.y, w: 2.2, h: 1.4, d: len + 0.15, rot, kind: 4, band: 0, seed: 0, H: 1 });
      if (i % 9 === 0) { const ox = -dz / len, oz = dx / len; let bd = 1e18, np = null; for (let k = 0; k < Fr.length; k += 10) { const qq = Fr[k].p, dd = (qq.x - a.x) ** 2 + (qq.z - a.z) ** 2; if (dd < bd) { bd = dd; np = qq; } }
        const side = ((a.x - np.x) * ox + (a.z - np.z) * oz) > 0 ? 1 : -1;   // the arm reaches away from the street, into the tower row
        extra.push({ x: a.x + ox * 11 * side, z: a.z + oz * 11 * side, y: a.y - 0.2, w: 22, h: 0.9, d: 0.9, rot: rot + Math.PI / 2, kind: 1, band: 0, seed: 0, H: 1 }); } }
  }
  // a five-car train runs along the line, windows lit, head lights white, tail lights red
  buildTrain(stage) {
    if (!this.rail) return;
    const g = new THREE.BoxGeometry(1, 1, 1);
    this.trU = { uCam: stage.shared.uCam, uBlack: this.u.uBlack, uBg: this.u.uBg, uCol: this.u.uColHi };
    const mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ uniforms: this.trU, vertexShader: /* glsl */`varying vec3 vP, vNo, vW; void main() { vP = position; vNo = normal; vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uBg, uCol; uniform float uBlack; varying vec3 vP, vNo, vW;
void main() { float d = length(uCam - vW), on = 1.0 - 0.8 * uBlack; vec3 col = vec3(0.025, 0.028, 0.032) * (0.6 + 0.4 * vNo.y);
  if (abs(vNo.x) > 0.5) { float z = vP.z * 15.0, fz = fract(z / 1.6), fw = fwidth(z / 1.6) + 1e-4;
    float w = step(abs(vP.y - 0.12), 0.18) * smoothstep(0.0, fw * 1.5, min(fz, 1.0 - fz) - 0.08) * step(abs(vP.z), 0.46);
    col = mix(col, vec3(0.75, 0.9, 0.92) * 0.32 * on, w); col += uCol * 0.5 * on * (1.0 - smoothstep(0.0, fwidth(vP.y) * 1.5, abs(vP.y + 0.32) - 0.02)); }
  if (vNo.z > 0.5) col += vec3(0.9, 1.0, 1.0) * step(abs(vP.y), 0.12) * step(0.25, abs(vP.x)) * step(abs(vP.x), 0.42) * on;
  if (vNo.z < -0.5) col += vec3(1.0, 0.1, 0.06) * step(abs(vP.y), 0.1) * step(0.25, abs(vP.x)) * step(abs(vP.x), 0.42) * 0.8 * on;
  gl_FragColor = vec4(mix(col, uBg, smoothstep(260.0, 900.0, d)), 1.0); }` }), 5);
    mesh.frustumCulled = false; mesh.renderOrder = -3; stage.world.add(mesh); this.train = mesh;
  }
  updateTrain(t) {
    if (!this.train) return;
    const R = this.rail, M = this._tm || (this._tm = new THREE.Matrix4()), q = new THREE.Quaternion(), yAx = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), sc = new THREE.Vector3(2.8, 2.6, 15);
    const loop = R.L + 700, s0 = ((t * 34) % loop) - 350;        // a pass every loop / 34 s; between passes it is inside the city
    for (let c = 0; c < 5; c++) { const sv = s0 - c * 15.6;
      if (sv < 0 || sv > R.L) { M.makeScale(0, 0, 0); this.train.setMatrixAt(c, M); continue; }
      let lo = 0, hi = R.cum.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (R.cum[mid] <= sv) lo = mid; else hi = mid; }
      const a = R.pts[lo], b = R.pts[hi], f = (sv - R.cum[lo]) / Math.max(1e-6, R.cum[hi] - R.cum[lo]);
      p.copy(a).lerp(b, f); p.y += 2.05; q.setFromAxisAngle(yAx, Math.atan2(b.x - a.x, b.z - a.z));
      M.compose(p, q, sc); this.train.setMatrixAt(c, M); }
    this.train.instanceMatrix.needsUpdate = true;
  }
  // cables: thin dark lines in catenary, swaying a little with the bass
  buildCables(stage, cables) {
    if (!cables.length) return; const SEG = 24, n = cables.length, pos = new Float32Array(n * SEG * 2 * 3), sw = new Float32Array(n * SEG * 2 * 4);
    let o = 0;
    for (const c of cables) { const pt = u => { const x = c.a[0] + (c.b[0] - c.a[0]) * u, y = c.a[1] + (c.b[1] - c.a[1]) * u - c.sag * 4 * u * (1 - u), z = c.a[2] + (c.b[2] - c.a[2]) * u; return [x, y, z]; };
      for (let k = 0; k < SEG; k++) for (const u of [k / SEG, (k + 1) / SEG]) { pos.set(pt(u), o * 3); sw.set([c.dir[0], c.dir[1], u, c.ph], o * 4); o++; } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSw', new THREE.BufferAttribute(sw, 4));
    this.cabU = { uTime: stage.shared.uTime, uLow: { value: 0 }, uCam: stage.shared.uCam, uBg: this.u.uBg };
    const lines = new THREE.LineSegments(g, new THREE.ShaderMaterial({ uniforms: this.cabU,
      vertexShader: `attribute vec4 aSw; uniform float uTime, uLow; varying float vD; void main() { vec3 p = position;
  float s = sin(3.14159 * aSw.z) * (0.25 + 1.6 * uLow) * sin(uTime * 1.25 + aSw.w); p.xz += aSw.xy * s; vec4 w = modelMatrix * vec4(p, 1.0); vD = length(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `uniform vec3 uBg; varying float vD; void main() { gl_FragColor = vec4(mix(vec3(0.035, 0.04, 0.045), uBg, smoothstep(200.0, 600.0, vD)), 1.0); }` }));
    lines.frustumCulled = false; lines.renderOrder = -3; stage.world.add(lines); this.cables = lines;
  }
  // lane markings painted on the wet street along the route: kerb lines, dashed lanes, a zebra crossing now and then
  buildMarkings(stage) {
    const Fr = stage.path.frames, fy = this.floorY, rows = [], W = 14; let s = 0;
    for (let i = 0; i < Fr.length; i += 2) { if (i > 0) s += Math.hypot(Fr[i].p.x - Fr[i - 2].p.x, Fr[i].p.z - Fr[i - 2].p.z); rows.push([Fr[i], s]); }
    const n = rows.length, pos = new Float32Array(n * 2 * 3), at = new Float32Array(n * 2 * 2), idx = [];
    rows.forEach(([fr, sv], i) => { const tn = fr.tan.clone().setY(0).normalize(), bx = tn.z, bz = -tn.x;
      for (const k of [0, 1]) { const v = k ? W : -W; pos.set([fr.p.x + bx * v, fy + 0.02, fr.p.z + bz * v], (i * 2 + k) * 3); at.set([sv, v], (i * 2 + k) * 2); }
      if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSV', new THREE.BufferAttribute(at, 2)); g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uCam: stage.shared.uCam, uBlack: this.u.uBlack },
      vertexShader: `attribute vec2 aSV; varying vec2 vSV; varying vec3 vW; void main() { vSV = aSV; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam; uniform float uBlack; varying vec2 vSV; varying vec3 vW;
float band(float x, float w) { float f = fwidth(x) + 1e-4; return 1.0 - smoothstep(w - f, w + f, abs(x)); }
void main() { float s = vSV.x, v = vSV.y, av = abs(v), fs = fwidth(s) + 1e-4;
  float kerb = band(av - 12.6, 0.12), lane = band(av - 4.3, 0.1) * smoothstep(0.0, fs * 1.5, 0.35 - fract(s / 9.0)) * smoothstep(0.0, fs * 1.5, fract(s / 9.0));
  float zs = mod(s, 80.0), zeb = step(zs, 4.0) * step(av, 11.8) * (1.0 - smoothstep(0.5 - fwidth(v / 1.1), 0.5 + fwidth(v / 1.1), abs(fract(v / 1.1) - 0.5) * 2.0));
  float p = max(max(kerb, lane), zeb * 0.85), d = length(uCam - vW);
  vec3 col = vec3(0.7, 0.75, 0.74) * p * 0.07 * exp(-d / 140.0) * (1.0 - 0.6 * uBlack);
  if (p < 0.01) discard; gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -6; stage.world.add(m); this.marks = m;
  }
  // the wet street: asphalt with puddles that mirror the city; rain rings spread in the puddles
  buildStreet(stage) {
    const S = stage.sceneDef; this.mirror = new Mirror(0.5);
    this.stU = { ...stage.shared, ...this.mirror.u, uBg: { value: new THREE.Color(S.bg) }, uRain: { value: 0 } };
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, depthWrite: false, uniforms: this.stU, fragmentShader: /* glsl */`
uniform vec3 uCam, uBg; uniform float uTime, uRain; varying vec3 vW;
${NOISE}
${MIRROR_GLSL}
void main() {
  vec3 V = normalize(uCam - vW); float nv = clamp(V.y, 0.0, 1.0), d = length(uCam - vW);
  float pud = smoothstep(0.47, 0.6, fbm(vW.xz * 0.05)) ;                                                // standing water in the low spots
  float F0 = mix(0.035, 0.02, pud), F = F0 + (1.0 - F0) * pow(1.0 - nv, 5.0);
  vec2 warp = (vec2(vnoise(vW.xz * 0.7), vnoise(vW.xz * 0.7 + 9.0)) - 0.5) * 0.006 * (1.0 - pud);
  // rain rings: in each 0.8 m cell a drop lands now and then, its ring widens and fades (only near the eye)
  if (d < 45.0 && pud > 0.05) { vec2 g = vW.xz * 1.25, ci = floor(g); float hh = hash(ci);
    if (hh < uRain) { float ph = fract(uTime * 0.9 + hh * 17.0); vec2 c = ci + 0.25 + 0.5 * vec2(hash(ci + 3.1), hash(ci + 7.7)); vec2 dv = g - c; float r = length(dv), R = ph * 0.55;
      float ring = exp(-(((r - R) / 0.03) * ((r - R) / 0.03))) * (1.0 - ph); warp += normalize(dv + 1e-4) * ring * 0.004 * pud * smoothstep(45.0, 15.0, d); } }
  vec3 ref = mirrorAt(vW, warp, mix(0.018, 0.0015, pud) + 0.004 * (1.0 - nv));
  vec3 asph = vec3(0.011, 0.012, 0.013) * (0.7 + 0.6 * vnoise(vW.xz * 2.7));
  vec3 col = asph * (1.0 - 0.7 * pud) + ref * F * mix(0.55, 1.25, pud);
  col *= exp(-d / 360.0);
  gl_FragColor = vec4(col, 1.0);
}` }));
    floor.scale.set(1600, 1, 1600); floor.frustumCulled = false; floor.renderOrder = -7; stage.world.add(floor); this.street = floor;
    this.mirror.hide = [floor]; this.mirror.hideThin = true;
  }
  // rain: thin falling lines in a box that travels with the eye; how many fall follows the treble
  buildRain(stage) {
    const N = 16000, a = new Float32Array(N * 2 * 4), r = rng(5);
    for (let i = 0; i < N; i++) { const x = r(), y = r(), z = r(); a.set([x, y, z, 0, x, y, z, 1], i * 8); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3)); g.setAttribute('aS', new THREE.BufferAttribute(a, 4));
    this.rainU = { uCam: stage.shared.uCam, uTime: stage.shared.uTime, uRain: this.stU.uRain, uFloor: { value: this.floorY }, uStageP: { value: new THREE.Vector3() }, uCone: { value: 0.9 } };
    const rain = new THREE.LineSegments(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.rainU,
      vertexShader: /* glsl */`attribute vec4 aS; uniform vec3 uCam, uStageP; uniform float uTime, uRain, uFloor, uCone; varying float vA;
void main() { vec3 B = vec3(64.0, 40.0, 64.0), wind = vec3(1.6, 0.0, 0.7); float sp = 10.5 + 3.0 * fract(aS.x * 91.3);
  vec3 p = aS.xyz * B + vec3(0.0, -uTime * sp, 0.0) + wind * uTime, c = uCam - B * 0.5 + vec3(0.0, 6.0, 0.0);
  p = c + mod(p - c, B); vec3 dir = normalize(vec3(wind.x, -sp, wind.z)); p -= dir * aS.w * 0.55;
  float on = step(fract(aS.x * 37.1 + aS.z * 13.7), uRain) * step(uFloor, p.y), d = length(p - uCam);
  vec3 tb = uStageP - uCam; float cs = dot((p - uCam) / max(d, 1e-3), normalize(tb));
  on *= 1.0 - step(d, length(tb)) * smoothstep(uCone - 0.03, uCone + 0.01, cs);   /* no rain between the eye and the drumhead */
  vA = on * smoothstep(0.8, 3.0, d) * (1.0 - smoothstep(18.0, 32.0, d)) * (1.0 - 0.6 * aS.w);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `varying float vA; void main() { if (vA < 0.01) discard; gl_FragColor = vec4(vec3(0.5, 0.6, 0.58) * vA * 0.22, 1.0); }` }));
    rain.frustumCulled = false; rain.renderOrder = 11; stage.world.add(rain); this.rain = rain; this.mirror.hide.push(rain);
    for (const r of stage.ribbons || []) this.mirror.hide.push(r);   // the long carved trail is left out of the street's reflection: it doubled its cost
  }
  // air traffic: lanes of cars 26–95 m above the street, both directions, head lights white-teal, tail lights red
  buildTraffic(stage) {
    const r = rng(77), N = 140; this.cars = [];
    const lanes = []; for (let k = 0; k < 10; k++) lanes.push({ lat: (k % 2 ? 1 : -1) * (16 + r() * 16), h: 26 + k * 7 + r() * 4, dir: k % 4 < 2 ? 1 : -1, v: 16 + r() * 14 });
    for (let i = 0; i < N; i++) { const L = lanes[i % lanes.length]; this.cars.push({ L, s: r(), jit: (r() - 0.5) * 2 }); }
    this.carL = lanes; this.carN = N;
    const g = new THREE.BoxGeometry(1, 1, 1);
    this.carU = { uCam: stage.shared.uCam, uBlack: this.u.uBlack, uBg: this.u.uBg };
    const mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ uniforms: this.carU, vertexShader: /* glsl */`varying vec3 vP, vNo, vW; void main() { vP = position; vNo = normal; vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uBg; uniform float uBlack; varying vec3 vP, vNo, vW;
void main() { float d = length(uCam - vW), on = 1.0 - 0.85 * uBlack; vec3 col = vec3(0.006, 0.007, 0.008);
  vec2 q = abs(vec2(vP.x, vP.y)); float lamp = step(0.3, q.x) * step(q.x, 0.45) * step(q.y, 0.18);
  if (vNo.z > 0.5) col += vec3(0.75, 1.0, 0.95) * lamp * 1.1 * on;                 // front: head lights
  if (vNo.z < -0.5) col += vec3(1.0, 0.08, 0.05) * (lamp + step(q.x, 0.45) * step(abs(vP.y + 0.05), 0.04)) * 0.9 * on;   // back: tail lights and a light bar
  gl_FragColor = vec4(mix(col, uBg, smoothstep(220.0, 700.0, d)), 1.0); }` }), N);
    mesh.frustumCulled = false; mesh.renderOrder = -3; stage.world.add(mesh); this.carMesh = mesh; this._cm = new THREE.Matrix4();
    // mean speed of the route, to turn a car's speed into route time
    const T = stage.A.duration; let len = 0; const F = stage.path.frames; for (let i = 1; i < F.length; i++) len += F[i].p.distanceTo(F[i - 1].p);
    this.routeV = Math.max(0.5, len / Math.max(1, T));
  }
  // the moment: the membrane's real mode shape, projected large over the street as a hologram of lines
  buildHolo(stage) {
    const d0 = stage.disks && stage.disks[0]; if (!d0) return;
    const S = stage.sceneDef, base = d0.material.uniforms;
    this.hoU = { ...base, uRadius: { value: 30 }, uCenter: { value: new THREE.Vector3() }, uBx: { value: new THREE.Vector3(1, 0, 0) }, uBy: { value: new THREE.Vector3(0, 1, 0) }, uUp: { value: new THREE.Vector3(0, 0, 1) },
      uLayer: { value: 0 }, uHolo: { value: 0 }, uColA: { value: new THREE.Color(S.colA) }, uColB: { value: new THREE.Color(S.colB) } };
    const mesh = new THREE.Mesh(d0.geometry, new THREE.ShaderMaterial({ vertexShader: this.lib.DISK_VERT, uniforms: this.hoU, defines: stage.defines, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      fragmentShader: /* glsl */`uniform float uHolo; uniform vec3 uColA, uColB; varying float vH, vEnv, vV; varying vec2 vLoc;
void main() {
  float rr = abs(vV) / 0.9, aw = fwidth(rr) * 1.2 + 1e-4, live = smoothstep(0.015, 0.1, vEnv);
  if (rr > uHolo * 1.25) discard;                                                       // it draws itself outward from the centre
  // contours of the vibration's amplitude map (the envelope, log-spaced): the pattern of the mode, steady from frame to
  // frame. Contours of the instantaneous height came and went twice per cycle — a large area flashing (photosensitivity)
  float hv = log(max(vEnv, 1e-3)) * 2.5, iso = abs(fract(hv + 0.5) - 0.5) / max(fwidth(hv), 1e-4), major = (1.0 - smoothstep(0.0, 1.2, iso)) * live * (1.0 - smoothstep(0.8, 0.9, rr));
  float sg = vH / (vEnv + 1e-4), nod = (1.0 - smoothstep(0.0, 1.4, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);
  float rim = (1.0 - smoothstep(0.0, aw, abs(rr - 0.97))) + 0.5 * (1.0 - smoothstep(0.0, aw, abs(rr - 0.93)));
  vec3 col = (uColA * major * 0.26 + vec3(1.0, 0.1, 0.07) * nod * 0.3 + uColB * rim * 0.5) * min(uHolo, 1.0);   // it redraws with every beat over a large area: kept faint enough never to read as flashing
  gl_FragColor = vec4(col, 1.0);
}` }));
    mesh.frustumCulled = false; mesh.renderOrder = 6; mesh.visible = false; stage.world.add(mesh); this.holo = mesh;
    const mo = stage.moment; this.hoT0 = mo ? mo.t : 1e9; this.hoT1 = 1e9;
    if (mo) { const A = stage.A; let e = mo.t + 16; for (let tt = mo.t; tt < A.duration; tt += 0.5) { if ((stage.loudSlow[Math.round(tt * A.fps)] || 0) > 0.45) e = Math.max(e, tt); else if (tt > mo.t + 16) break; } this.hoT1 = Math.min(A.duration - 1, e); }
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t), en = st.energy, U = this.u, rel = st.release || 0;
    // band meters: fast attack, slower fall
    const lv = this.lvU.value;
    const P = st.prog && st.prog.update(t), sw = P && P.prog.id === 'swing';
    if (sw) { const B = P.bands(t, [{ s: 0, b0: 0, b1: 7, lo: 55, hi: 84 }, { s: 1, b0: 8, b1: 15, lo: 55, hi: 80 }]);   // piano on one side of the street, sax on the other
      for (let b = 0; b < 16; b++) { const side = b < 8 ? 0 : 1, base = P.lead === side ? 0.5 : 0.04;   // the leading player's whole side of the street glows; the other answers quietly
        const tg = Math.max(B[b], base); lv[b] += (tg - lv[b]) * (tg > lv[b] ? 1 - Math.exp(-dt * 18) : 1 - Math.exp(-dt * 2.5)); }
      for (const e of P.fresh) if (e.s === 2) { const k = (this.walkK = ((this.walkK || 0) + 1) % 4); const h = st.frameAt(Math.min(st.A.duration, t + 1.2)); this._step = ((this._step || 0) + 1);
        const at = h.p.clone().addScaledVector(h.tan, (this._step % 6) * 4.5).addScaledVector(h.bin, (this._step % 2 ? 1 : -1) * 9); U.uWalk.value[k].set(at.x, at.z, e.t, 1); }
      U.uWalkOn.value = 1; }
    else { U.uWalkOn.value = 0;
      for (let b = 0; b < 16; b++) { const tgt = Math.min(1, Math.max(F.spec[b] * (0.55 + 0.75 * en), 0.85 * rel)); lv[b] += (tgt - lv[b]) * (tgt > lv[b] ? 1 - Math.exp(-dt * 18) : 1 - Math.exp(-dt * 3.5)); } }
    U.uBlack.value = Math.min(1, (st.charge || 0) * 1.1);
    U.uStrip.value = F.hitA * Math.exp(-Math.max(0, t - F.hitT) * 4);
    // the latest drop re-ignites the city from where the stage was
    let dl = null; for (const d of st.drops || []) if (d.t <= t) dl = d;
    if (dl) { if (this._ignD !== dl) { this._ignD = dl; U.uIgnP.value.copy(st.frameAt(dl.t).p); } U.uIgnT.value = dl.t; } else U.uIgnT.value = -99;
    this.stU.uRain.value = Math.min(0.95, 0.12 + 0.9 * F.high + 0.3 * en);
    // street and mirror follow the eye
    const cam = st.camera.position;
    this.street.position.set(cam.x, this.floorY, cam.z); this.mirror.y = this.floorY;
    { const dd = cam.distanceTo(fr.p); this.rainU.uStageP.value.copy(fr.p); this.rainU.uCone.value = Math.cos(Math.atan((st.sceneDef.width / 2 + 1.5) / Math.max(1, dd))); }
    this.updateTraffic(t, dt); this.updateHolo(t, dt); this.updateTrain(t);
    U.uT.value = t; if (this.cabU) this.cabU.uLow.value += (Math.min(1, F.low * (0.6 + 0.6 * en)) - this.cabU.uLow.value) * (1 - Math.exp(-dt * 4));
  }
  updateTraffic(t, dt) {
    const st = this.stage, Fr = st.path.frames, n = Fr.length, M = this._cm, T = st.A.duration;
    const pos = new THREE.Vector3(), tan = new THREE.Vector3(), bin = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(4.2, 1.1, 2.0), mx = new THREE.Matrix4();
    const win = 70, on = 1;
    for (let i = 0; i < this.carN; i++) { const c = this.cars[i], L = c.L;
      // each car loops through a 70 s window of the route around the playhead, at its own lane speed
      const u = ((c.s + t * L.dir * L.v / this.routeV / win) % 1 + 1) % 1, tau = t - 25 + u * win;
      if (tau < 0 || tau > T) { M.makeScale(0, 0, 0); this.carMesh.setMatrixAt(i, M); continue; }
      const x = Math.min(n - 1.001, tau / (st.pathDt || 0.04)), k = Math.floor(x), f = x - k, a = Fr[k], b = Fr[k + 1];
      pos.copy(a.p).lerp(b.p, f); tan.copy(a.tan).lerp(b.tan, f).setY(0).normalize(); bin.set(tan.z, 0, -tan.x);
      pos.addScaledVector(bin, L.lat + c.jit); pos.y = this.floorY + L.h + c.jit;
      const fwd = tan.clone().multiplyScalar(L.dir);
      mx.makeBasis(new THREE.Vector3(fwd.z, 0, -fwd.x), new THREE.Vector3(0, 1, 0), fwd); q.setFromRotationMatrix(mx);
      M.compose(pos, q, sc.set(1.8, 0.75, 4.4)); this.carMesh.setMatrixAt(i, M); }
    this.carMesh.instanceMatrix.needsUpdate = true;
  }
  updateHolo(t, dt) {
    if (!this.holo) return;
    const k = ss(this.hoT0, this.hoT0 + 2.2, t) * (1 - ss(this.hoT1, this.hoT1 + 3, t));
    this.holo.visible = k > 0.002; if (!this.holo.visible) return;
    const st = this.stage, cam = st.camera, fr = st.frameAt(t), tn = st.frameAt(Math.min(st.A.duration, t + 4)).p.sub(fr.p).setY(0);
    if (tn.lengthSq() < 1e-4) tn.set(fr.tan.x, 0, fr.tan.z); tn.normalize();
    const want = fr.p.clone().addScaledVector(tn, 75); want.y = this.floorY + 55;        // over the street ahead of the stage
    this._hc = this._hc && dt < 0.5 ? this._hc.lerp(want, 1 - Math.exp(-dt * 1.5)) : want;
    const v = cam.position.clone().sub(this._hc).normalize(), bx = new THREE.Vector3().crossVectors(v, new THREE.Vector3(0, 1, 0)).normalize(), by = new THREE.Vector3().crossVectors(bx, v).normalize();   // its plane faces the eye
    const U = this.hoU; U.uCenter.value.copy(this._hc); U.uBx.value.copy(bx); U.uBy.value.copy(by); U.uUp.value.copy(v); U.uHolo.value = k;
  }
}
CyberWorld.prototype.preRender = function (r, sc, cam) { this.mirror.render(r, sc, cam); };

// ============================================================================================== shared by the new worlds
// blackbody colour (Planck, fitted per channel; display-linear) and a cellular (Voronoi) field: x = F1, y = F2
export const BB_GLSL = /* glsl */`
vec3 bbody(float T) { float t = clamp(T, 600.0, 12000.0) / 100.0; vec3 c;
  c.r = t <= 66.0 ? 1.0 : clamp(1.29294 * pow(t - 60.0, -0.1332), 0.0, 1.0);
  c.g = t <= 66.0 ? clamp(0.39008 * log(t) - 0.63184, 0.0, 1.0) : clamp(1.12989 * pow(t - 60.0, -0.0755), 0.0, 1.0);
  c.b = t >= 66.0 ? 1.0 : (t <= 19.0 ? 0.0 : clamp(0.54321 * log(t - 10.0) - 1.19625, 0.0, 1.0));
  return pow(c, vec3(2.2)); }
vec2 cells(vec2 p) { vec2 i = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(float(x), float(y)), q = i + g;
    vec2 o = vec2(fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453), fract(sin(dot(q, vec2(269.5, 183.3))) * 43758.5453));
    vec2 r = g + o - f; float d = dot(r, r); if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d; }
  return vec2(sqrt(d1), sqrt(d2)); }`;

// distance (horizontal) from any point to the whole route, rasterised once on a 4 m grid
function routeField(stage, pad = 260, cell = 4, R = 240) {
  const F = stage.path.frames, pts = []; let lx = 1e9, lz = 1e9;
  for (const fr of F) { const dx = fr.p.x - lx, dz = fr.p.z - lz; if (dx * dx + dz * dz > 9) { pts.push(fr.p.x, fr.p.z); lx = fr.p.x; lz = fr.p.z; } }
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (let i = 0; i < pts.length; i += 2) { x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]); z0 = Math.min(z0, pts[i + 1]); z1 = Math.max(z1, pts[i + 1]); }
  const ox = x0 - pad, oz = z0 - pad, nx = Math.ceil((x1 - x0 + 2 * pad) / cell) + 1, nz = Math.ceil((z1 - z0 + 2 * pad) / cell) + 1, rc = Math.ceil(R / cell);
  const D = new Float32Array(nx * nz).fill(R);
  for (let i = 0; i < pts.length; i += 2) { const gx = (pts[i] - ox) / cell, gz = (pts[i + 1] - oz) / cell, ix = Math.round(gx), iz = Math.round(gz);
    for (let a = Math.max(0, iz - rc); a <= Math.min(nz - 1, iz + rc); a++) for (let b = Math.max(0, ix - rc); b <= Math.min(nx - 1, ix + rc); b++) {
      const d = Math.hypot((b - gx) * cell, (a - gz) * cell), k = a * nx + b; if (d < D[k]) D[k] = d; } }
  const dist = (x, z) => { const gx = (x - ox) / cell, gz = (z - oz) / cell; if (gx < 0 || gz < 0 || gx >= nx - 1 || gz >= nz - 1) return R;
    const ix = gx | 0, iz = gz | 0, fx = gx - ix, fz = gz - iz, k = iz * nx + ix;
    return (D[k] * (1 - fx) + D[k + 1] * fx) * (1 - fz) + (D[k + nx] * (1 - fx) + D[k + nx + 1] * fx) * fz; };
  return { dist, x0: ox, z0: oz, x1: ox + (nx - 1) * cell, z1: oz + (nz - 1) * cell, R };
}
// which side of the route a point is on, and how far along (s, metres) — for handing out the 16 bands
function routeSide(stage, x, z) {
  const F = stage.path.frames; let best = 0, bd = 1e18;
  for (let i = 0; i < F.length; i += 4) { const q = F[i].p, d = (q.x - x) ** 2 + (q.z - z) ** 2; if (d < bd) { bd = d; best = i; } }
  const fr = F[best], side = (x - fr.p.x) * fr.tan.z - (z - fr.p.z) * fr.tan.x;
  return { side: side >= 0 ? 1 : 0, i: best };
}
// a hexagonal prism, circumradius 1, from y = 0 to 1, flat-shaded sides and a top
function hexPrism() {
  const pos = [], nrm = [], uv = [];
  for (let k = 0; k < 6; k++) { const a0 = k * Math.PI / 3, a1 = (k + 1) * Math.PI / 3, x0 = Math.cos(a0), z0 = Math.sin(a0), x1 = Math.cos(a1), z1 = Math.sin(a1);
    const nx = Math.cos(a0 + Math.PI / 6), nz = Math.sin(a0 + Math.PI / 6);
    const quad = [[x0, 0, z0, 0, 0], [x1, 0, z1, 1, 0], [x1, 1, z1, 1, 1], [x0, 0, z0, 0, 0], [x1, 1, z1, 1, 1], [x0, 1, z0, 0, 1]];
    for (const q of quad) { pos.push(q[0], q[1], q[2]); nrm.push(nx, 0, nz); uv.push(k + q[3], q[4]); }
    pos.push(0, 1, 0, x1, 1, z1, x0, 1, z0); for (let j = 0; j < 3; j++) { nrm.push(0, 1, 0); uv.push(-1, 2); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}
// latest drop at or before t
function lastDrop(stage, t) { let dl = null; for (const d of stage.drops || []) if (d.t <= t) dl = d; return dl; }

// river coordinates for every point near the route: distance d, arc length s along the river and signed lateral
// offset n — baked into a float texture (nearest texels, interpolated in the shader), so the lava can flow along
// the route's own curves
function routeFlow(stage, pad = 260, cell = 2, R = 60) {
  const F = stage.path.frames, P = []; let lx = 1e9, lz = 1e9;
  for (const fr of F) { const dx = fr.p.x - lx, dz = fr.p.z - lz; if (dx * dx + dz * dz > 2.25) { P.push([fr.p.x, fr.p.z]); lx = fr.p.x; lz = fr.p.z; } }
  const S = [0], T = []; for (let i = 1; i < P.length; i++) S.push(S[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  for (let i = 0; i < P.length; i++) { const a = P[Math.max(0, i - 2)], b = P[Math.min(P.length - 1, i + 2)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; T.push([(b[0] - a[0]) / l, (b[1] - a[1]) / l]); }
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  const ox = x0 - pad, oz = z0 - pad, nx = Math.ceil((x1 - x0 + 2 * pad) / cell) + 1, nz = Math.ceil((z1 - z0 + 2 * pad) / cell) + 1, rc = Math.ceil(R / cell);
  const D = new Float32Array(nx * nz).fill(R), I = new Int32Array(nx * nz).fill(-1);
  for (let i = 0; i < P.length; i++) { const gx = (P[i][0] - ox) / cell, gz = (P[i][1] - oz) / cell, ix = Math.round(gx), iz = Math.round(gz);
    for (let a = Math.max(0, iz - rc); a <= Math.min(nz - 1, iz + rc); a++) for (let b = Math.max(0, ix - rc); b <= Math.min(nx - 1, ix + rc); b++) {
      const d = Math.hypot((b - gx) * cell, (a - gz) * cell), k = a * nx + b; if (d < D[k]) { D[k] = d; I[k] = i; } } }
  const data = new Float32Array(nx * nz * 4);
  for (let k = 0; k < nx * nz; k++) { const i = I[k]; if (i < 0) { data.set([R, 0, R, 0], k * 4); continue; }
    const x = ox + (k % nx) * cell, z = oz + Math.floor(k / nx) * cell, rx = x - P[i][0], rz = z - P[i][1], t = T[i];
    data.set([D[k], S[i] + rx * t[0] + rz * t[1], rx * t[1] - rz * t[0], 1], k * 4); }
  const tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat, THREE.FloatType); tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
  const near = (x, z) => { const ix = Math.round((x - ox) / cell), iz = Math.round((z - oz) / cell); if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) return null;
    const i = I[iz * nx + ix]; return i < 0 ? null : { x: P[i][0], z: P[i][1], s: S[i], t: T[i] }; };
  return { tex, box: new THREE.Vector4(ox, oz, cell, 0), size: new THREE.Vector2(nx, nz), near, L: S[S.length - 1] };
}
// 3D value noise and fbm (for volumes: fire, nebulae, planets)
const NOISE3 = /* glsl */`
float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1.0, 0.0, 0.0)), f.x), mix(h3(i + vec3(0.0, 1.0, 0.0)), h3(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(h3(i + vec3(0.0, 0.0, 1.0)), h3(i + vec3(1.0, 0.0, 1.0)), f.x), mix(h3(i + vec3(0.0, 1.0, 1.0)), h3(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z); }
float f3(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * n3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s * 1.143; }
float f5(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * n3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }`;
const FLOW_GLSL = /* glsl */`
uniform sampler2D tFlow; uniform vec4 uFlowBox; uniform vec2 uFlowN;
vec4 flowAt(vec2 q) {                      /* manual bilinear filtering of the float texture */
  vec2 g = (q - uFlowBox.xy) / uFlowBox.z, g0 = floor(g), f = g - g0;
  vec2 u00 = (g0 + 0.5) / uFlowN, du = vec2(1.0 / uFlowN.x, 0.0), dv = vec2(0.0, 1.0 / uFlowN.y);
  return mix(mix(texture2D(tFlow, u00), texture2D(tFlow, u00 + du), f.x), mix(texture2D(tFlow, u00 + dv), texture2D(tFlow, u00 + du + dv), f.x), f.y); }`;

// ============================================================================================== 熔炉 Forge
// A lava channel under the route between cliffs of columnar basalt, a volcano smoking on the horizon. Lava is a
// Bingham fluid: across the middle of the channel the crust rides as a rigid plug of plates (all at one speed),
// near the banks the speed falls to nothing and the crust is torn into incandescent shear streaks. Freshly
// opened lava is brightest in the middle of each crack and skins over within seconds; the molten skin wrinkles
// into ropes (pahoehoe); the cooled crust is black glass with a sheen that catches the orange light. Every glow
// is the blackbody colour of its temperature, and the river lights the rock from below. Flames stand where gas
// escapes at the banks; strong hits throw spatter fountains (exact ballistic arcs, each blob cooling as it flies);
// the drop opens a fissure in a curtain of fire.
class ForgeWorld {
  constructor(stage) {
    this.stage = stage; const W = stage.world, rnd = rng(1450), S = stage.sceneDef;
    const fy = this.floorY = pathFloor(stage) - 5;
    const RF = this.rf = routeField(stage), FL = this.flow = routeFlow(stage);
    this.lvU = { value: new Float32Array(16) };
    this.u = { uT: { value: 0 }, uFloor: { value: fy }, uLv: this.lvU, uCool: { value: 0 }, uIgnT: { value: -99 }, uIgnP: { value: new THREE.Vector3() }, uLow: { value: 0 },
      uHits: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, -99, 0)) }, uBg: { value: new THREE.Color(S.fog[0]) },
      tFlow: { value: FL.tex }, uFlowBox: { value: FL.box }, uFlowN: { value: FL.size }, uFlick: { value: 1 }, uHalfW: { value: 16 }, uFunk: { value: 0 }, uLR: { value: new THREE.Vector2() } };
    // ---- basalt: two hex grids, fine columns near the river, giant ones on the far cliffs
    const cols = [];
    const grid = (a, dMin, dMax, kind) => {
      const h = a * Math.sqrt(3) / 2;
      for (let j = Math.floor(RF.z0 / h); j * h < RF.z1; j++) for (let i = Math.floor(RF.x0 / a); i * a < RF.x1; i++) {
        const x = (i + 0.5 * (j & 1)) * a, z = j * h, d = RF.dist(x, z);
        if (d < dMin || d > dMax) continue;
        const n = fbm(x * 0.012, z * 0.012), n2 = vnoise(x * 0.05 + 7, z * 0.05);
        let top;
        if (kind === 0) { const c = ss(40, 66, d); top = c < 0.02 ? 0.4 + 3.2 * n2 * n2 : 3 + c * (14 + 40 * n); if (d < 40) top = Math.min(top, 4.0); }
        else { const g = vnoise(x * 0.021 + 3.1, z * 0.021 - 1.7), gully = ss(0.62, 0.8, g);   // far cliffs: gullies cut into them, a ragged broken crest, no regular staircase
          top = (20 + 70 * n * ss(70, 120, d) + 12 * n2) * (1 - 0.55 * gully) + (rnd() - 0.5) * 7 * ss(80, 130, d) + 5 * (vnoise(x * 0.11, z * 0.11) - 0.5); }
        top = kind === 0 ? Math.round(top / 0.7) * 0.7 + (rnd() - 0.5) * 0.5 : Math.max(6, top);   // near columns break at their cross-joints: the tops step
        cols.push({ x, z, r: a * 0.5 * (0.93 + 0.05 * rnd()), top, rot: (rnd() - 0.5) * 0.12, seed: rnd(), d, kind });
      }
    };
    grid(2.6, 18, 72, 0); grid(7.5, 72, 210, 1);
    cols.sort((p, q) => p.d - q.d); if (cols.length > 52000) cols.length = 52000;   // near the river first: the cliffs behind are hidden by the depth test
    const N = cols.length, geo = hexPrism(), aC = new Float32Array(N * 4), aR = new Float32Array(N * 4), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
    const mats = [];
    for (let k = 0; k < N; k++) { const c = cols[k]; let band = -1;
      if (c.kind === 0 && c.d > 34 && c.d < 70 && c.top > 8 && rnd() < 0.12) { const rs = routeSide(stage, c.x, c.z); band = rs.side * 8 + (Math.floor(rs.i / 25) % 8); }
      aC.set([band, c.seed, c.top, c.kind], k * 4);
      const nr = c.d < 58 ? FL.near(c.x, c.z) : null; let tx = 0, tz = 0; if (nr) { const l = Math.hypot(nr.x - c.x, nr.z - c.z) || 1; tx = (nr.x - c.x) / l; tz = (nr.z - c.z) / l; }
      aR.set([tx, tz, c.d, 0], k * 4);                                                     // which way the river is from this column, and how far
      M.compose(new THREE.Vector3(c.x, fy - 2, c.z), Q.setFromAxisAngle(Y, c.rot + c.seed * 1.0472), new THREE.Vector3(c.r, c.top + 2, c.r)); mats.push(M.clone()); }
    geo.setAttribute('aC', new THREE.InstancedBufferAttribute(aC, 4)); geo.setAttribute('aR', new THREE.InstancedBufferAttribute(aR, 4));
    const mesh = new THREE.InstancedMesh(geo, this.basaltMaterial(), N);
    for (let k = 0; k < N; k++) mesh.setMatrixAt(k, mats[k]);
    mesh.frustumCulled = false; mesh.renderOrder = -9; W.add(mesh); this.basalt = mesh;   // before the lava, so the river is not shaded where rock covers it
    this.buildLava(stage); this.buildVolcano(stage, rnd); this.buildPlume(stage); this.buildSmoke(stage); this.buildJets(stage); this.buildEmbers(stage); this.buildFlames(stage, rnd);
    this.jetSlot = 0; this.hitSlot = 0; this._lastHit = -99;
  }
  basaltMaterial() {
    return new THREE.ShaderMaterial({ uniforms: { ...this.stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec4 aC, aR; varying vec3 vW, vN, vP; varying vec2 vUv; varying vec4 vC, vR;
void main() { vUv = uv; vC = aC; vR = aR; vec3 p = position; vP = position;
  // far cliffs: each giant column's top is broken off at a slant (25–50°, its own direction), so the crest is a ragged
  // line of tilted fractures and not a staircase of flat hexagons
  if (aC.w > 0.5 && p.y > 0.99) { float a = fract(aC.y * 13.7) * 6.2832, tn = 0.45 + 0.75 * fract(aC.y * 7.3); p.y += dot(p.xz, vec2(cos(a), sin(a))) * tn * length(instanceMatrix[0].xyz) / max(length(instanceMatrix[1].xyz), 1.0); }
  vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0); vW = w.xyz;
  vN = normalize(mat3(modelMatrix * instanceMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uIgnP, uBg; uniform float uT, uTime, uFloor, uLv[16], uCool, uIgnT, uLow, uFlick; varying vec3 vW, vN, vP; varying vec2 vUv; varying vec4 vC, vR;
${NOISE}
${BB_GLSL}
void main() {
  vec3 N = normalize(vN), V = normalize(uCam - vW); float d = length(uCam - vW), hy = vW.y - uFloor, top = step(0.5, N.y);
  float seed = vC.y, H = vC.z, dr = vR.z;
  // basalt: fine vesicular grain, chipped facet edges, cross-joints every 0.5–0.9 m, ash on the tops
  float gr = vnoise(vW.xz * 3.0 + vW.y * 2.0) * 0.5 + vnoise(vW.xz * 11.0 + vW.y * 9.0) * 0.5;
  vec3 rock = vec3(0.05, 0.047, 0.05) * (0.7 + 0.6 * gr);
  float sp = 0.55 + 0.35 * seed, jy = (vW.y + seed * 7.0) / sp, jw = fwidth(jy) * 1.3 + 1e-4;
  float joint = (1.0 - smoothstep(0.0, jw + 0.04, abs(fract(jy + 0.5) - 0.5))) * (1.0 - top) * (1.0 - smoothstep(0.4, 0.8, jw));
  float ex = abs(fract(vUv.x) - 0.5) * 2.0, edge = smoothstep(0.86, 0.99, ex) * (1.0 - top);
  rock *= 1.0 - 0.6 * joint; rock += vec3(0.018) * edge;
  float rim = 0.0;
  if (top > 0.5) { rock = mix(rock, vec3(0.07, 0.064, 0.06), 0.55 * smoothstep(0.45, 0.7, vnoise(vW.xz * 1.3)));
    // the column's cross-section: a chipped hexagonal rim, a weathered centre, radial cooling cracks on some columns
    vec2 tp = vP.xz; float hd = max(abs(dot(tp, vec2(0.866, 0.5))), max(abs(tp.y), abs(dot(tp, vec2(-0.866, 0.5))))) / 0.866, hw = fwidth(hd) + 1e-4;
    float chip = 0.06 * vnoise(vec2(atan(tp.y, tp.x) * 6.0, seed * 30.0));
    rim = smoothstep(0.86 - chip - hw, 0.95 - chip, hd) * (1.0 - smoothstep(0.3, 0.6, hw * 6.0));
    rock *= 1.0 + 0.35 * rim + 0.25 * (1.0 - smoothstep(0.0, 0.55, hd)) * step(0.5, fract(seed * 5.3));
    float ang = atan(tp.y, tp.x) + seed * 6.0, ck = abs(sin(ang * (2.0 + floor(seed * 3.0)))) * hd, cw = fwidth(ck) * 1.2 + 1e-4;
    rock *= 1.0 - 0.6 * (1.0 - smoothstep(0.0, cw + 0.01, ck)) * smoothstep(0.15, 0.4, hd) * step(fract(seed * 11.7), 0.45) * (1.0 - smoothstep(0.3, 0.6, cw * 8.0)); }
  float ign = uIgnT > -50.0 ? smoothstep(-6.0, 0.0, (uT - uIgnT) * 45.0 - length(vW.xz - uIgnP.xz)) : 1.0;
  float heat = (1.0 - uCool) * mix(0.25, 1.0, ign) * uFlick;
  // the river is the light: it lies below and to one side; faces turned to it and low down get the most,
  // falling off with distance (an area light ~30 m wide), with a glassy sheen on the fresh fracture faces
  vec2 tr = vR.xy; float lit = dr < 57.0 ? 1.0 / (1.0 + ((max(dr - 11.0, 0.0) / 10.0) * (max(dr - 11.0, 0.0) / 10.0))) : 0.0;
  vec3 Ld = normalize(vec3(tr * max(dr - 9.0, 1.0), -max(hy, 0.0) - 1.5));
  float face = max(dot(N, Ld), 0.0), wrap = mix(0.25, 0.07, top) + 0.75 * face;   /* the river lies below: a top barely sees it */
  vec3 Lc = bbody(1300.0) * 2.4 * heat * (0.85 + 0.3 * uLow);
  vec3 col = rock * Lc * lit * wrap * exp(-max(hy, 0.0) / 14.0) * 2.0;
  col += Lc * lit * pow(max(dot(reflect(-V, N), Ld), 0.0), 28.0) * 0.05 * (1.0 - top);
  col += rock * (bbody(1300.0) * 0.12 * heat + vec3(0.02, 0.02, 0.025)) * (0.4 + 0.6 * max(N.y, 0.0));    // the glow of the whole valley, from the sky's smoke
  col += Lc * lit * rim * 0.012 * exp(-max(hy, 0.0) / 14.0);                                                // the broken edges catch the river's light
  if (dr < 23.0) col += bbody(980.0) * 0.5 * (1.0 - smoothstep(0.0, 0.7, hy)) * smoothstep(23.0, 18.0, dr) * heat * (1.0 - top);   // the foot of the bank, still red hot where the lava touches it
  // a glowing fissure up one face: the molten core showing through, risen to its band's level
  if (vC.x > -0.5) { int b = int(vC.x + 0.5); float lv = 0.0; for (int i = 0; i < 16; i++) if (i == b) lv = uLv[i];
    float fx = abs(fract(vUv.x) - 0.5 - 0.12 * (vnoise(vec2(vW.y * 0.6, seed * 9.0)) - 0.5)), fw = fwidth(vUv.x) * 1.2 + 1e-4;
    float onF = step(abs(floor(vUv.x) - floor(seed * 5.99)), 0.5) * (1.0 - top);
    float fis = (1.0 - smoothstep(0.012, 0.012 + fw, fx)) * onF, risen = 1.0 - smoothstep(-0.6, 0.0, hy - lv * H);
    float T = 1050.0 + 650.0 * lv * (1.0 - 0.6 * hy / max(H, 1.0));
    col += bbody(T) * pow(T / 1500.0, 4.0) * 1.4 * fis * risen * heat;
    col += bbody(T) * 0.08 * (1.0 - smoothstep(0.0, 0.2, fx)) * onF * risen * heat; }
  col = mix(col, uBg, smoothstep(160.0, 760.0, d));
  gl_FragColor = vec4(col, 1.0);
}` });
  }
  // the channel's surface is real geometry: convex across the channel, carrying waves that travel downstream
  // faster than the crust; on it the crust rafts stand proud, fresh lava wells up in boils and pushes them aside,
  // and the liquid reflects the burning smoke overhead (a glossy surface, n ≈ 1.6)
  buildLava(stage) {
    const g = new THREE.PlaneGeometry(760, 760, 380, 380).rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`uniform float uFloor, uTime, uHalfW; varying vec3 vW; varying float vWave;
${NOISE}
${FLOW_GLSL}
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vec4 fl = flowAt(w.xz);
  float x = clamp(abs(fl.z) / uHalfW, 0.0, 1.0), xs = clamp((x - 0.55) / 0.45, 0.0, 1.0), vel = 1.9 * (1.0 - xs * xs) + 0.05;
  float wave = (0.17 * sin(0.75 * (fl.y - 1.4 * vel * uTime) + 0.22 * fl.z + 2.2 * vnoise(vec2(fl.y * 0.04, fl.z * 0.15)))
              + 0.06 * sin(2.3 * (fl.y - 1.15 * vel * uTime) - 0.5 * fl.z + 1.3)) * (1.0 - x * x);
  w.y = uFloor + 0.5 * (1.0 - x * x) + wave + 1.4 * smoothstep(1.0, 1.4, abs(fl.z) / uHalfW);
  vW = w.xyz; vWave = wave; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}
uniform vec3 uCam, uIgnP, uBg; uniform float uT, uTime, uLow, uCool, uIgnT, uFlick, uHalfW; uniform vec4 uHits[4]; varying vec3 vW; varying float vWave;
${NOISE}
${BB_GLSL}
${FLOW_GLSL}
float em(float T) { return clamp(pow(T / 1450.0, 4.0), 0.0, 2.4); }
// the crust's plates (ragged, rounded rafts) at carried coordinates q: distance to the nearest crack
float crustE(vec2 q, float shear) {
  vec2 pq = vec2(q.x * mix(1.0, 0.45, shear), q.y) * 0.34;
  pq += (vec2(vnoise(q * 0.11), vnoise(q * 0.11 + 7.7)) - 0.5) * 1.6 + (vec2(vnoise(q * 0.4 + 2.0), vnoise(q * 0.4 + 5.0)) - 0.5) * 0.6 + (vec2(vnoise(q * 1.3), vnoise(q * 1.3 + 4.4)) - 0.5) * 0.12;
  vec2 c1 = cells(pq); return c1.y - c1.x; }
void main() {
  float dist = length(uCam - vW);
  vec4 fl = flowAt(vW.xz); float dr = fl.x, s = fl.y, n = fl.z;
  float x = clamp(abs(n) / uHalfW, 0.0, 1.0);
  // Bingham plug flow: a rigid plug across |x| < 0.55, a parabolic fall to the banks
  float xs = clamp((x - 0.55) / 0.45, 0.0, 1.0), vel = 1.9 * (1.0 - xs * xs) + 0.05, shear = xs;
  // the crust is carried. The plug moves rigidly; in the shear zones the drift is applied over two staggered 3 s cycles
  // and cross-faded (a flow map), so the crust visibly shears but is never drawn out into endless lines
  vec2 q = vec2(s - 1.95 * uTime, n);
  float fP = 3.0, f1 = fract(uTime / fP), f2 = fract(uTime / fP + 0.5), wA = 1.0 - abs(2.0 * f1 - 1.0), sh = 1.95 - vel;
  vec2 qA = q + vec2(sh * f1 * fP, 0.0), qB = q + vec2(sh * f2 * fP, 0.0);
  float core = 1.0 - x * x;
  float chan = smoothstep(0.35, 0.75, vnoise(q * vec2(0.012, 0.05)) * 0.7 + core * 0.5);
  float T0 = 1230.0 + 160.0 * core + 90.0 * chan + 60.0 * (vnoise(q * 0.05) - 0.5) + 60.0 * uLow;
  float press = 0.0; for (int i = 0; i < 4; i++) { float a = uT - uHits[i].z; if (a < 0.0 || a > 4.0) continue;
    float r = length(vW.xz - uHits[i].xy), fr = r - a * 26.0; press += uHits[i].w * exp(-fr * fr / 30.0) / sqrt(1.0 + r * 0.05) * exp(-a * 0.8); }
  float ign = uIgnT > -50.0 ? smoothstep(-6.0, 0.0, (uT - uIgnT) * 45.0 - length(vW.xz - uIgnP.xz)) : 1.0;
  float hot = (1.0 - uCool) * mix(0.2, 1.0, ign);
  float e1 = shear > 0.001 ? mix(crustE(qB, shear), crustE(qA, shear), wA) : crustE(q, 0.0), aw = fwidth(e1) * 1.2 + 1e-4;
  float raft = smoothstep(0.56, 0.64, vnoise(q * 0.075 + 11.0)) * (1.0 - shear);
  float w = (0.03 + 0.11 * chan * core + 0.05 * shear + 0.05 * uLow + 0.15 * min(press, 1.0)) * (0.55 + 0.9 * vnoise(q * 0.3)) * (1.0 - 0.8 * raft);
  // boils: fresh lava wells up from below, a dome that spreads (r ∝ √t) and shoves the crust into a ring
  vec2 bc = floor(q / 26.0), bp = q - (bc * 26.0 + (vec2(hash(bc), hash(bc + 3.1)) * 0.6 + 0.2) * 26.0);
  float bph = fract(uTime / (6.0 + 6.0 * hash(bc + 7.0)) + hash(bc + 1.3)), live = step(0.5, hash(bc + 9.1)) * smoothstep(0.25, 0.6, core);
  float bR = 5.5 * sqrt(bph), br = length(bp), boil = live * (1.0 - smoothstep(bR - 0.5, bR, br)) * (1.0 - bph * 0.8);
  float bRim = live * exp(-(((br - bR) / 0.7) * ((br - bR) / 0.7))) * (1.0 - bph);
  w *= 1.0 - 0.8 * bRim;
  float crack = 1.0 - smoothstep(w, w + aw, e1);
  float mid = mix(clamp(1.0 - e1 / max(w, 1e-3), 0.0, 1.0), 0.75, smoothstep(0.08, 0.2, w));
  float stq = n * 0.55 + vnoise(vec2(q.x * 0.03, n * 0.3)) * 1.8, stw = fwidth(stq) + 1e-4;
  float streak = shear * smoothstep(0.55, 0.85, vnoise(vec2(q.x * 0.025, floor(stq) * 3.7))) * smoothstep(0.5, 0.75, vnoise(vec2(q.x * 0.09, floor(stq) * 5.1 + 2.0)))   /* torn, tapering, now and then */
               * (1.0 - smoothstep(0.08, 0.08 + stw, abs(fract(stq) - 0.5) * (1.0 + 2.0 * vnoise(vec2(q.x * 0.2, stq)))));
  float open = max(max(crack, streak * 0.6), boil) * hot;
  float rope = q.x * 1.4 + 6.0 * ((abs(n) / uHalfW) * (abs(n) / uHalfW)) + vnoise(q * 0.5) * 1.6, rw = fwidth(rope) + 1e-4;
  float wrinkle = (1.0 - smoothstep(0.0, 0.12 + rw, abs(fract(rope) - 0.5))) * (1.0 - smoothstep(0.2, 0.5, rw)) * smoothstep(0.35, 0.75, vnoise(q * 0.25 + 9.0)) * (1.0 - mid * 0.6) * (1.0 - smoothstep(0.0, 0.3, shear));   /* ropy folds form on the moving plug */
  float Tm = T0 * (0.88 + 0.12 * mid) * (1.0 - 0.03 * wrinkle) + 120.0 * min(press, 1.0) + 90.0 * boil * (1.0 - br / max(bR, 0.1));
  Tm *= 1.0 + 0.05 * clamp(vWave * 6.0, -1.0, 1.0);                                              /* crests stretch the skin thin: brighter */
  // the liquid itself is never one colour: currents of hotter and cooler melt are drawn out into streaklines along
  // the flow (they move with it), and in the shear zones they roll up into eddies (Kelvin–Helmholtz)
  vec2 kh = shear * vec2(sin(n * 1.7 + q.x * 0.35 - uTime * 0.9), cos(q.x * 0.45 + n * 0.6 + uTime * 0.7)) * 1.8;
  vec2 fq = vec2((q.x + kh.x) * 0.16, (n + kh.y) * 1.05);
  float cur = vnoise(fq + 1.4 * vec2(vnoise(fq * 0.6 + vec2(uTime * 0.11, 0.0)), vnoise(fq * 0.6 - vec2(0.0, uTime * 0.09))));
  float strk = vnoise(vec2((q.x + kh.x) * 0.05, (n + kh.y) * 3.2 + vnoise(q * 0.07) * 2.5));
  Tm *= 0.84 + 0.22 * cur + 0.1 * strk;                                                            /* hotter yellow currents, deeper red eddies */
  float skin = smoothstep(0.45, 0.85, vnoise(q * 0.7 + 3.0) * 0.65 + vnoise(q * 2.1) * 0.35) * (1.0 - 0.7 * mid) * (1.0 - boil);
  float craze = 0.0; if (dist < 45.0) { vec2 cs = cells(q * 2.6 + 5.0); float es = cs.y - cs.x, aws = fwidth(es) * 1.2 + 1e-4; craze = (1.0 - smoothstep(0.03, 0.03 + aws, es)) * (1.0 - smoothstep(0.25, 0.6, aws * 6.0)) * smoothstep(45.0, 20.0, dist); }
  vec4 heatNote=acousticAt(.021*length(vW.xz-uEmitter.xz));
  Tm*=1.-.19*skin*(1.-craze);
  Tm+=hot*(125.*heatNote.x+94.*heatNote.w-58.)*(.34+.66*open);
  // relief: rafts stand ~0.25 m proud, domed; a boil bulges; the surface normal comes from it all
  float bump = (vnoise(q * 5.0) + 0.5 * vnoise(q * 13.0)) * smoothstep(60.0, 15.0, dist);             /* the crust is lumpy, never a flat cut-out */
  float ripple = (cur - 0.5) * 0.08 + (strk - 0.5) * 0.05;                                         /* the liquid's own gentle relief: moving glints */
  float dome = sqrt(clamp(e1 * 3.0, 0.0, 1.0)), hgt = (0.25 * dome + 0.15 * raft + 0.08 * bump) * (1.0 - open) + 0.35 * boil * (1.0 - br / max(bR, 0.1)) + 0.12 * bRim + ripple * open;
  vec3 dpx = dFdx(vW) + vec3(0.0, dFdx(hgt), 0.0), dpy = dFdy(vW) + vec3(0.0, dFdy(hgt), 0.0);
  vec3 N = normalize(cross(dpx, dpy)); if (N.y < 0.0) N = -N;
  vec3 V = normalize(uCam - vW); float nv = clamp(dot(N, V), 0.0, 1.0), Fr = 0.05 + 0.95 * pow(1.0 - nv, 5.0);
  vec3 R = reflect(-V, N);
  vec3 sky = bbody(1250.0) * (0.025 + 0.08 * smoothstep(0.0, 0.5, R.y)) * hot * uFlick * (0.85 + 0.3 * uLow);   /* the smoke deck overhead, lit by the river */
  vec3 lava = bbody(Tm) * em(Tm) * (0.55 + 0.45 * mid) * uFlick + sky * Fr * 0.8;                   /* molten glass: it glows and it mirrors */
  float near = 1.0 - smoothstep(w, w + 0.07 + aw, e1);
  vec3 glowAmb = bbody(T0) * em(T0) * (0.035 + 0.18 * near) * hot * uFlick;
  float rough = vnoise(q * 3.0) * 0.6 + vnoise(q * 11.0) * 0.4;
  vec3 crust = vec3(0.045, 0.042, 0.043) * (0.6 + 0.6 * rough) * (0.4 + 0.6 * max(N.y, 0.0)) + glowAmb * (0.12 + 0.9 * Fr) + sky * (0.15 * max(N.y, 0.0) + 1.2 * Fr * (1.0 - 0.5 * rough))
             + bbody(T0 - 260.0) * em(T0 - 260.0) * 0.05 * hot * near + bbody(T0 - 140.0) * em(T0 - 140.0) * 0.16 * hot * near * near;   /* each plate's edge glows red where it meets the melt */
  float pores=(vnoise(q*8.2)-.5)*(1.-smoothstep(.022,.14,length(fwidth(q))));
  crust*=.49+.41*rough+.24*pores;
  crust+=vec3(.23,.042,.009)*hot*near*pow(1.-clamp(N.y,0.,1.),2.)*(1.-open);
  crust+=vec3(.32,.045,.006)*hot*near*(craze*.46+.13)*heatNote.z;
  crust*=1.-.23*max(0.,.67-N.y);
  vec3 col = mix(crust, lava*(.88+.34*open*hot), open);
  float sub = smoothstep(0.08, 0.3, aw);
  col = mix(col, crust + lava * (0.12 + 0.3 * shear), sub * 0.85);
  float smokeTrans=exp(-.0031*max(0.,dist-18.));
  col=mix(vec3(.061,.009,.003),col,.39+.61*smokeTrans);
  col = mix(col, uBg, smoothstep(220.0, 820.0, dist));
  gl_FragColor = vec4(col, 1.0);
}` });
    const lava = new THREE.Mesh(g, mat);
    lava.frustumCulled = false; lava.renderOrder = -7; stage.world.add(lava); this.lava = lava;
  }
  // a volcano on the horizon: a lathe cone with a glowing crater rim and lava streams down its flanks
  buildVolcano(stage, rnd) {
    const F = stage.path.frames, c = F[Math.floor(F.length * 0.6)].p, a = rnd() * 6.28;
    let at = null; for (let k = 0; k < 16 && !at; k++) { const b = a + k * 0.39, x = c.x + Math.cos(b) * 700, z = c.z + Math.sin(b) * 700; if (this.rf.dist(x, z) > 380) at = { x, z }; }
    if (!at) at = { x: c.x + 700, z: c.z };
    this.vAt = at;
    const prof = []; for (let i = 0; i <= 40; i++) { const u = i / 40, y = 200 * (1 - Math.pow(u, 0.7)), r = 30 + 330 * u + 20 * Math.sin(u * 9); prof.push(new THREE.Vector2(r, y)); }
    prof.unshift(new THREE.Vector2(0, 160), new THREE.Vector2(22, 192));
    const g = new THREE.LatheGeometry(prof, 160);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, uniforms: { ...stage.shared, ...this.u, uC: { value: new THREE.Vector3(at.x, this.floorY, at.z) } },
      fragmentShader: /* glsl */`uniform vec3 uCam, uC, uBg; uniform float uTime, uCool, uLow; varying vec3 vW;
${NOISE}
${BB_GLSL}
void main() {
  vec3 q = vW - uC; float h = q.y / 200.0, az = atan(q.z, q.x);
  float rock = 0.6 + 0.4 * vnoise(vec2(az * 40.0, h * 30.0));
  vec3 col = vec3(0.014, 0.012, 0.012) * rock + bbody(1200.0) * 0.05 * smoothstep(0.6, 1.0, h);    /* the summit lit by its own crater */
  float rim = smoothstep(0.93, 0.975, h) * (1.0 - smoothstep(0.975, 0.99, h));
  float streams = 0.0; for (int i = 0; i < 3; i++) { float fi = float(i), w = az * (5.0 + 3.0 * fi) + fbm(vec2(h * 6.0, fi * 3.0)) * 2.5 + fi * 1.7;
    streams += (1.0 - smoothstep(0.0, 0.05 + fwidth(w) * 1.5, abs(fract(w / 6.2831) - 0.5) * 6.2831)) * smoothstep(0.98, 0.5, h) * smoothstep(0.1, 0.5, h) * step(0.55, vnoise(vec2(fi * 7.0, floor(w / 6.2831)))); }
  float T = 1050.0 + 250.0 * h;
  col += bbody(T) * pow(T / 1300.0, 4.0) * (rim * 2.0 + streams * 0.8) * (1.0 - 0.8 * uCool) * (0.8 + 0.4 * uLow);
  col = mix(col, uBg, 0.3);
  gl_FragColor = vec4(col, 1.0);
}` }));
    m.position.set(at.x, this.floorY - 2, at.z); m.frustumCulled = false; m.renderOrder = -8; stage.world.add(m); this.volcano = m;
  }
  // the eruption column over the crater: billowing ash, lit orange from below by the crater, dark above
  buildPlume(stage) {
    const at = this.vAt, g = new THREE.PlaneGeometry(1, 1, 1, 1);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { ...stage.shared, ...this.u, uC: { value: new THREE.Vector3(at.x, this.floorY + 190, at.z) } },
      vertexShader: /* glsl */`uniform vec3 uCam, uC; varying vec2 vQ; void main() { vQ = position.xy + vec2(0.0, 0.5);
  vec3 f = uC - uCam; f.y = 0.0; f = normalize(f); vec3 r = vec3(-f.z, 0.0, f.x);
  vec3 p = uC + r * position.x * 420.0 + vec3(0.0, 1.0, 0.0) * (position.y + 0.5) * 560.0; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform float uTime, uCool, uLow; varying vec2 vQ;
${NOISE}
${BB_GLSL}
void main() { float y = vQ.y, x = vQ.x;
  float wdt = 0.05 + 0.42 * pow(y, 0.7), bend = 0.18 * y * y;                                   /* the column widens as it rises and leans downwind */
  vec2 p = vec2((x - bend) / wdt, y * 5.0 - uTime * 0.04);
  float bill = fbm(p * vec2(1.2, 1.0) + vec2(0.0, -uTime * 0.03)) + 0.5 * fbm(p * 2.7 + 3.0);
  float dens = smoothstep(1.0, 0.55, abs(x - bend) / wdt + (0.75 - bill) * 0.9) * smoothstep(0.0, 0.05, y) * smoothstep(1.0, 0.75, y);
  if (dens < 0.01) discard;
  float below = exp(-y * 5.0) * (0.6 + 0.6 * bill);                                             /* the crater lights the underside */
  vec3 col = vec3(0.016, 0.014, 0.014) * (0.6 + 0.6 * bill) + bbody(1250.0) * 0.5 * below * (1.0 - 0.8 * uCool) * (0.8 + 0.4 * uLow);
  gl_FragColor = vec4(col, dens * 0.88); }` }));
    m.frustumCulled = false; m.renderOrder = -8; stage.world.add(m); this.plume = m;
  }
  // the smoke ceiling: the gas of the eruption spreads into a low deck of cloud overhead, lit orange from below by
  // the river and the vents (brightest straight above the channel), dark where nothing glows under it
  buildSmoke(stage) {
    this.smU = { ...stage.shared, ...this.u, uOff: { value: new THREE.Vector3() } };
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: this.smU,
      vertexShader: /* glsl */`uniform vec3 uOff; varying vec3 vW; void main() { vec3 p = position * vec3(2400.0, 1.0, 2400.0) + uOff; vW = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uCam; uniform float uTime, uCool, uLow, uFlick; varying vec3 vW;
${NOISE}
${BB_GLSL}
${FLOW_GLSL}
void main() { vec2 q = vW.xz * 0.006 + vec2(uTime * 0.004, uTime * 0.0025);
  float b = fbm(q + vec2(fbm(q * 1.7 + 4.0), fbm(q * 1.7 + 9.0)) * 0.6), dens = smoothstep(0.38, 0.75, b);
  float dr = flowAt(vW.xz).x, under = exp(-dr / 80.0);                                           /* how much open lava lies below */
  float d = length(uCam - vW);
  vec3 col = vec3(0.02, 0.016, 0.015) * (0.5 + 0.7 * b) + bbody(1250.0) * (0.09 + 0.3 * under) * (0.5 + 0.8 * b) * (1.0 - 0.7 * uCool) * (0.85 + 0.3 * uLow) * uFlick;
  float a = dens * 0.8 * smoothstep(1100.0, 500.0, d);
  if (a < 0.01) discard;
  gl_FragColor = vec4(col, a); }` }));
    m.frustumCulled = false; m.renderOrder = -8; stage.world.add(m); this.smoke = m;
  }
  // flames where gas escapes at the banks, as real volumes: each is ray-marched through a 3D field — a buoyant
  // plume that narrows as the gas accelerates, folded by eddies that grow as they rise and are carried up with it,
  // its top torn into tongues. Emission is the blackbody colour of the local temperature; soot absorbs a little,
  // so the flame has a body you can see into from any side
  buildFlames(stage, rnd) {
    const FL = this.flow, F = stage.path.frames, vents = [];
    for (let s = 24; s < FL.L && vents.length < 22; s += 34 + rnd() * 34) {
      let acc = 0, i = 1; for (; i < F.length && acc < s; i++) acc += F[i].p.distanceTo(F[i - 1].p); if (i >= F.length) break;
      const fr = F[i], bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).setY(0).normalize(), side = rnd() < 0.5 ? -1 : 1, off = 13.5 + rnd() * 3;
      const p = fr.p.clone().addScaledVector(bin, side * off); if (this.rf.dist(p.x, p.z) < 11) continue;
      vents.push({ x: p.x, z: p.z, h: 6 + rnd() * 6, w: 1.8 + rnd() * 1.2, seed: rnd() * 50 + (side > 0 ? 100 : 0) }); }
    const N = vents.length, geo = new THREE.CylinderGeometry(1, 1, 1, 24, 1, false).translate(0, 0.5, 0), aS = new Float32Array(N);
    const M = new THREE.Matrix4();
    const mesh = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute float aS; uniform float uLow, uCool, uFlick, uFunk; uniform vec2 uLR; varying vec3 vW, vC, vSc; varying float vSeed;
void main() { float side = step(99.0, aS); vSeed = aS - side * 100.0; float drive = uFunk > 0.5 ? (side > 0.5 ? uLR.y : uLR.x) : uLow;
  float k = (uFunk > 0.5 ? 0.45 + 1.6 * drive : 0.55 + 0.9 * drive) * (1.0 - 0.7 * uCool) * (0.92 + 0.16 * uFlick);
  vec3 c = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz) * k, length(instanceMatrix[2].xyz));
  vC = c; vSc = sc; vec3 p = c + position * sc; vW = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uCam; uniform float uTime; varying vec3 vW, vC, vSc; varying float vSeed;
${NOISE3}
${BB_GLSL}
void main() {
  vec3 rd = normalize(vW - uCam), o = (vW - vC) / vSc, dl = rd / vSc; float dlen = length(dl); vec3 dn = dl / dlen;
  float t = uTime * (1.5 + 0.3 * fract(vSeed)), ds = 2.3 / 30.0, jit = fract(52.9829 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));   /* interleaved gradient noise: an even, fine dither */
  vec3 acc = vec3(0.0); float tr = 1.0;
  for (int i = 0; i < 30; i++) {
    vec3 p = o + dn * ds * (float(i) + jit);
    if (p.y < 0.0 || p.y > 1.0 || dot(p.xz, p.xz) > 1.0) continue;
    float y = p.y;
    vec2 sway = (vec2(n3(vec3(y * 1.6 - t * 0.8, vSeed, 0.0)), n3(vec3(y * 1.6 - t * 0.8, vSeed + 5.0, 3.0))) - 0.5) * (0.12 + 0.9 * y);
    vec3 np = vec3(p.x * 2.2, y * 3.2 - t * 2.6, p.z * 2.2) + vSeed;                               /* eddies carried upward */
    float turb = f3(np), r = length(p.xz - sway);
    float R0 = 0.66 * pow(max(1.0 - y, 0.0), 1.1) * (1.0 + 0.12 * smoothstep(0.2, 0.0, y)) + 0.03;    /* broad at the fuel, drawn in by its own updraught */
    float dens = smoothstep(0.0, 0.07, R0 - r + (turb - 0.52) * (0.75 + 0.7 * y)) * smoothstep(1.0, 0.82, length(p.xz)) * smoothstep(0.0, 0.06, y);   /* never touching its bounding volume */
    dens *= 1.0 - smoothstep(0.45, 0.95, y) * smoothstep(0.38, 0.62, f3(np * 1.9 + 7.0));          /* the top breaks into separate tongues */
    if (dens < 0.003) continue;
    float sheet = 1.0 - abs(2.0 * f3(np * 1.6 + 3.0) - 1.0); sheet = sheet * sheet * sheet;         /* the reaction zone is a thin folded sheet: bright folds, darker gaps */
    float core = clamp(1.0 - r / max(R0, 0.05), 0.0, 1.0);                                           /* soot burns hottest inside: a yellow-white core, an orange-red mantle */
    float heat = clamp((0.3 + 0.6 * sheet) * (1.1 - 0.8 * y) + 0.12 * (1.0 - y) + 0.25 * core * (1.0 - y), 0.0, 1.0), T = 780.0 + 1200.0 * heat;
    vec3 e = bbody(T) * pow(T / 1500.0, 4.0) * dens * (0.25 + 1.6 * sheet);
    e += vec3(0.1, 0.16, 0.6) * 0.5 * smoothstep(0.08, 0.0, y) * dens;                              /* blue at the foot */
    acc += e * tr * ds * dlen * 3.0; tr *= exp(-dens * ds * 0.8);
    if (tr < 0.05) break;
  }
  gl_FragColor = vec4(acc, 1.0);
}` }), N);
    for (let i = 0; i < N; i++) { const v = vents[i]; M.compose(new THREE.Vector3(v.x, this.floorY + 0.3, v.z), new THREE.Quaternion(), new THREE.Vector3(v.w, v.h, v.w)); mesh.setMatrixAt(i, M); aS[i] = v.seed; }
    geo.setAttribute('aS', new THREE.InstancedBufferAttribute(aS, 1));
    mesh.frustumCulled = false; mesh.renderOrder = 7; stage.world.add(mesh); this.flames = mesh;
  }
  // spatter fountains: 16 vents × 190 blobs. A blob is heavy: p = p₀ + v₀τ + ½gτ². Each is drawn as a bright
  // drop (a disc whose size falls with distance) on the short chord it travels in 40 ms, cooling as it flies
  buildJets(stage) {
    const J = 16, B = 110, n = J * B, a = new Float32Array(n * 2 * 4);
    for (let j = 0; j < J; j++) for (let b = 0; b < B; b++) { const k = j * B + b, r1 = hash(j * 13.1 + b * 0.37, 1.7), r2 = hash(b * 1.93, j + 2.2), r3 = hash(b * 0.71 + 3.3, j * 1.1);
      for (let e = 0; e < 2; e++) a.set([j, r1, r2, r3 + e * 10], (k * 2 + e) * 4); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3)); g.setAttribute('aJ', new THREE.BufferAttribute(a, 4));
    this.jetU = { uTime: stage.shared.uTime, uFloor: this.u.uFloor, uJP: { value: Array.from({ length: J }, () => new THREE.Vector4(0, 0, 0, -99)) }, uJQ: { value: Array.from({ length: J }, () => new THREE.Vector4(0, 1, 0, 0.3)) }, uT: this.u.uT };
    const VERT = (pts) => /* glsl */`attribute vec4 aJ; uniform vec4 uJP[16], uJQ[16]; uniform float uT, uFloor; varying float vTk, vA;
void main() {
  int j = int(aJ.x + 0.5); vec4 P = vec4(0.0), Qv = vec4(0.0); for (int i = 0; i < 16; i++) if (i == j) { P = uJP[i]; Qv = uJQ[i]; }
  float e = aJ.w >= 9.5 ? 1.0 : 0.0, r3 = aJ.w - e * 10.0;
  float birth = P.w + aJ.y * Qv.y, tau = uT - birth - e * 0.045;
  float sp = Qv.x * (0.45 + 0.55 * aJ.z), az = r3 * 6.2831, el = 1.5708 - Qv.w * (0.2 + 0.8 * aJ.z) * (0.4 + 0.6 * fract(r3 * 7.3));
  vec3 v0 = sp * vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  vec3 off = vec3(0.0); if (Qv.z > 5.0) { float la = Qv.z - 10.0; vec2 ld = vec2(cos(la), sin(la)); v0.xz = v0.xz * 0.35; off = vec3(ld.x, 0.0, ld.y) * (fract(r3 * 3.7) - 0.5) * 40.0; }
  vec3 p = P.xyz + off + v0 * tau + vec3(0.0, -4.9, 0.0) * tau * tau;
  float live = step(0.0, tau) * step(uFloor, p.y) * step(tau, 8.0);
  vTk = 1400.0 - 260.0 * tau;                                                    /* a clot of spatter cools to dull red within two seconds */ vA = live * smoothstep(0.0, 0.05, tau);
  vec4 cp = projectionMatrix * viewMatrix * vec4(p, 1.0);
  gl_Position = live > 0.5 ? cp : vec4(2.0, 2.0, 2.0, 1.0);
  ${pts ? 'gl_PointSize = clamp((0.25 + 0.35 * fract(aJ.y * 17.0)) * 260.0 / max(cp.w, 1.0), 1.0, 3.2);' : ''} }`;
    const mk = (pts) => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.jetU, vertexShader: VERT(pts),
      fragmentShader: /* glsl */`varying float vTk, vA;
${BB_GLSL}
void main() { if (vA < 0.01) discard; ${pts ? 'float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard; float a = 1.0 - smoothstep(0.6, 1.0, d);' : 'float a = 1.0;'}
  float T = max(vTk, 700.0); gl_FragColor = vec4(bbody(T) * clamp(pow(T / 1300.0, 4.0), 0.0, 2.0) * vA * a * ${pts ? '1.1' : '0.8'}, 1.0); }` });
    const jets = new THREE.LineSegments(g, mk(false)), drops = new THREE.Points(g, mk(true));
    for (const o of [jets, drops]) { o.frustumCulled = false; o.renderOrder = 9; stage.world.add(o); }
    this.jets = jets; this.J = J;
  }
  // embers lifting off the open lava on its updraught (few, and only where the lava is open)
  buildEmbers(stage) {
    const N = 1600, a = new Float32Array(N * 4), r = rng(31); for (let i = 0; i < N; i++) a.set([r(), r(), r(), r()], i * 4);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aE', new THREE.BufferAttribute(a, 4));
    const em = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...this.stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec4 aE; uniform vec3 uCam; uniform float uTime, uFloor, uCool, uLow; varying float vA, vT;
void main() { float life = 5.0 + 4.0 * aE.w, ph = fract(uTime / life + aE.w * 13.0), cyc = floor(uTime / life + aE.w * 13.0);
  vec3 B = vec3(120.0, 1.0, 120.0), c = uCam - B * 0.5; vec3 p0 = vec3(aE.x + fract(cyc * 0.618), 0.0, aE.z + fract(cyc * 0.382)) * B;
  vec3 p = c + mod(p0 - c, B); float tt = ph * life;
  p.y = uFloor + 0.2 + 2.6 * tt + 0.3 * sin(tt * 2.0 + aE.y * 9.0); p.x += 1.2 * sin(tt * 0.9 + aE.y * 6.0); p.z += 1.2 * cos(tt * 0.7 + aE.x * 6.0);
  vT = mix(1500.0, 800.0, ph); vA = smoothstep(0.0, 0.05, ph) * (1.0 - ph) * (1.0 - uCool) * step(aE.y, 0.4 + 0.5 * uLow);
  vec4 cp = projectionMatrix * viewMatrix * vec4(p, 1.0); gl_Position = cp; gl_PointSize = clamp(60.0 / cp.w, 1.0, 2.5); vA *= smoothstep(3.0, 8.0, cp.w); }`,
      fragmentShader: /* glsl */`varying float vA, vT;
${BB_GLSL}
void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5 || vA < 0.01) discard; gl_FragColor = vec4(bbody(vT) * pow(vT / 1300.0, 4.0) * vA * 0.9, 1.0); }` }));
    em.frustumCulled = false; em.renderOrder = 8; stage.world.add(em); this.embers = em;
  }
  fire(p, sp, dur, spread, line, t) {
    const k = this.jetSlot++ % this.J; this.jetU.uJP.value[k].set(p.x, this.floorY, p.z, t); this.jetU.uJQ.value[k].set(sp, dur, line, spread);
  }
  onDrop(d, t) {
    const st = this.stage, fr = st.frameAt(t), ahead = st.frameAt(Math.min(st.A.duration, t + 5)).p;
    const dir = Math.atan2(fr.bin.z, fr.bin.x), big = d.moment ? 1 : 0.7;
    if (!d.moment) { for (let k = 0; k < 3; k++) { const p = ahead.clone().addScaledVector(fr.tan, 20 + k * 14).addScaledVector(fr.bin, (k % 2 ? 1 : -1) * (4 + 2 * k)); this.fire(p, 16 * big + 3 * k, 2.0 + 1.2 * big, 0.22, dir + 10, t + k * 0.12); } return; }
    // the moment: the river erupts — fountains burst one after another, racing from the stage up the lava river,
    // each a little later and farther, the first ones tallest, like a fissure tearing open along the flow
    for (let k = 0; k < 14; k++) { const fk = st.frameAt(Math.min(st.A.duration, d.t + 0.8 + k * 0.55)), p = fk.p.clone().addScaledVector(fk.bin, (k % 2 ? 1 : -1) * (3 + 3 * Math.random()));
      this.fire(p, (30 - 0.9 * k) * (0.85 + 0.3 * Math.random()), 2.4 + 0.8 * Math.random(), 0.16, dir + 10, t + 0.1 + k * 0.16); }
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t), en = st.energy, U = this.u, rel = st.release || 0;
    const lv = this.lvU.value;
    for (let b = 0; b < 16; b++) { const tgt = Math.min(1, Math.max(F.spec[b] * (0.55 + 0.75 * en), 0.85 * rel)); lv[b] += (tgt - lv[b]) * (tgt > lv[b] ? 1 - Math.exp(-dt * 14) : 1 - Math.exp(-dt * 2.5)); }
    U.uT.value = t; U.uCool.value = Math.min(0.85, (st.charge || 0) * 0.95);
    U.uLow.value += (Math.min(1, F.low * (0.6 + 0.6 * en)) - U.uLow.value) * (1 - Math.exp(-dt * 5));
    U.uFlick.value = 0.9 + 0.07 * Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1) + 0.05 * Math.sin(t * 13.7);   // the light of fire is never steady
    const dl = lastDrop(st, t); if (dl) { if (this._ignD !== dl) { this._ignD = dl; U.uIgnP.value.copy(st.frameAt(dl.t).p); } U.uIgnT.value = dl.t; } else U.uIgnT.value = -99;
    if (t < (this._pt ?? 0) - 0.5) { for (const v of this.jetU.uJP.value) v.w = -99; for (const h of U.uHits.value) h.z = -99; this._lastHit = -99; }
    this._pt = t;
    const P = st.prog && st.prog.update(t), funk = P && P.prog.id === 'funk'; U.uFunk.value = funk ? 1 : 0;
    if (funk) { this._lr = this._lr || [0, 0];
      for (const e of P.fresh) { if (e.s === 0) this._lr[0] = Math.max(this._lr[0], 0.5 + 0.6 * e.v); if (e.s === 2 && e.m === 36) { this._lr[1] = 1;   // the kick: a fountain out of the right bank's lava
          const h = st.frameAt(Math.min(st.A.duration, e.t + 3)), p = h.p.clone().addScaledVector(h.bin, 11 + Math.random() * 3); this.fire(p, 15 + 10 * e.v, 0.3, 0.3, 0, e.t); }
        if (e.s === 0 && e.v > 0.55) { const h = st.frameAt(Math.min(st.A.duration, e.t + 3)), p = h.p.clone().addScaledVector(h.bin, -11 - Math.random() * 3); this.fire(p, 8 + 6 * e.v, 0.2, 0.45, 0, e.t); } }
      this._lr[0] *= Math.exp(-dt * 7); this._lr[1] *= Math.exp(-dt * 7); U.uLR.value.set(this._lr[0], this._lr[1]); }
    if (!funk && F.hitT > this._lastHit && t - F.hitT < 0.25) { this._lastHit = F.hitT;
      if (F.hitA > 0.3) { const h = U.uHits.value[this.hitSlot++ % 4]; h.set(fr.p.x, fr.p.z, F.hitT, F.hitA); }
      if (F.hitA > 0.55 && F.hitT - (this._lastJet ?? -99) > 0.7) { this._lastJet = F.hitT;
        const r = hash(F.hitT * 3.1, 1.3), ah = st.frameAt(Math.min(st.A.duration, t + 3 + 3 * r)).p.addScaledVector(fr.bin, (r - 0.5) * 18);
        this.fire(ah, 10 + 8 * F.hitA, 0.3 + 0.3 * F.hitA, 0.35, 0, F.hitT); } }
    const cam = st.camera.position; this.lava.position.set(Math.round(cam.x / 2) * 2, 0, Math.round(cam.z / 2) * 2);   // snapped to the grid spacing: the surface never swims
    this.smU.uOff.value.set(cam.x, this.floorY + 150, cam.z);   // the smoke ceiling travels over the eye
  }
}

// ============================================================================================== 引力深空 Spacetime
// Deep space. A black hole hangs on the sky (at infinity, like the moon): its image is ray-traced through the
// Schwarzschild metric (photon paths bent by a″ = −1.5 h² x / r⁵, h = |x × v|), so the accretion disk's far side
// shows above and below the shadow, the near side runs bright where it moves toward us (Doppler beaming, g⁴) and
// every colour is the blackbody colour of the disk's temperature T ∝ r^−¾ (1 − √(3/r))^¼, shifted by g. The star
// field is lensed by the same mass (two images per star, θ± = ½(θ ± √(θ² + 4θE²)), magnified by μ±), and every
// drum hit is a gravitational wave: it runs out across a spacetime grid below the stage as a quadrupole ripple,
// and when it passes the eye the stars shift by the real astrometric deflection of a plane wave (plus polarisation).
// The strongest drop is a binary merger: two bodies spiral in (orbit ∝ τ^¼, phase ∝ τ^⅝) and the chirp runs out.
class VoidWorld {
  constructor(stage, lib) {
    this.stage = stage; const W = stage.world, S = stage.sceneDef, F = stage.path.frames;
    const fy = this.floorY = pathFloor(stage) - 7;
    const hd = F[F.length - 1].p.clone().sub(F[0].p).setY(0); if (hd.lengthSq() < 1) hd.set(1, 0, 0); hd.normalize();
    const a = Math.atan2(hd.z, hd.x) + 0.6; this.bhDir = new THREE.Vector3(Math.cos(a) * 0.985, 0.17, Math.sin(a) * 0.985).normalize();
    this.rs = 15; this.bhD = 640; this.uML = { value: new THREE.Vector4() };
    this.u = { uT: { value: 0 }, uBH: { value: new THREE.Vector3() }, uThE: { value: 0.2 }, uShadow: { value: 0.06 }, uGWh: { value: 0 }, uGWk: { value: new THREE.Vector3(0, 0, 1) },
      uHits: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, -99, 0)) }, uFloor: { value: fy }, uBin: { value: new THREE.Vector4(0, 0, -99, 0) }, uBinY: { value: 0 }, uCharge: { value: 0 } };
    this.buildStars(stage); this.buildGalaxies(stage); this.buildHole(stage); this.buildGrid(stage); this.buildBinary(stage);
    // the sun of this system (lights the planet and the rocks), a ringed giant, an emission nebula, the jets, a belt of rocks
    this.sunDir = new THREE.Vector3(Math.cos(a - 2.2), 0.22, Math.sin(a - 2.2)).normalize();
    this.planetDir = new THREE.Vector3(Math.cos(a + 2.35) * 0.97, 0.24, Math.sin(a + 2.35) * 0.97).normalize();
    this.u.uSun = { value: this.sunDir };
    this.buildNebula(stage); this.buildPlanet(stage); this.buildSun(stage); this.buildJets(stage);
    const gp = new THREE.Vector3(0.35, 0.55, -0.76).normalize(), gc = new THREE.Vector3().crossVectors(gp, new THREE.Vector3(0, 1, 0)).normalize();
    this.milky = milkyWay(stage, gp, gc, { gain: 0.34, resolved: 460000, starGain: .91, lens: this.uML }); this.sky2 = starSky(stage, 112000, 33, gp, { minY:-1, gain: 1.83, lens: this.uML }); this.buildLensRing(stage);
    // more worlds: an ice giant, a living blue world low over the grid, a small rust world, and a moon circling the ringed giant
    const dirAt = (az, el) => new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    this.worlds = [
      { m: planetBody(stage, this.u.uSun, 1, 46, new THREE.Vector3(0.1, 1, 0.3), 0.03), dir: dirAt(a + 1.25, 0.36), D: 760 },
      { m: planetBody(stage, this.u.uSun, 2, 78, new THREE.Vector3(-0.3, 1, 0.1), 0.02), dir: dirAt(a - 0.3, 0.09), D: 680 },
      { m: planetBody(stage, this.u.uSun, 4, 26, new THREE.Vector3(0.2, 1, -0.1), 0.04), dir: dirAt(a + 2.0, 0.42), D: 720 } ];
    this.moon = planetBody(stage, this.u.uSun, 3, 15, new THREE.Vector3(0, 1, 0), 0.01);
    this.buildComet(stage);
    this.hitSlot = 0; this._lastHit = -99; this.gw = [];
    const mo = stage.moment; this.tm = mo ? mo.t : null;
  }
  buildStars(stage) {
    const N = 31500, r = rng(88), aS = new Float32Array(N * 2 * 4), aI = new Float32Array(N * 2 * 2);
    for (let i = 0; i < N; i++) { const z = r() * 2 - 1, ph = r() * 6.2832, s = Math.sqrt(1 - z * z);
      const mag = Math.pow(r(), 8.2), T = 2800 + 9000 * Math.pow(r(), 1.8);       // few bright stars, many faint
      for (let e = 0; e < 2; e++) { aS.set([s * Math.cos(ph), z, s * Math.sin(ph), 0.09 + 1.17 * mag], (i * 2 + e) * 4); aI.set([e, T], (i * 2 + e) * 2); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3)); g.setAttribute('aS', new THREE.BufferAttribute(aS, 4)); g.setAttribute('aI', new THREE.BufferAttribute(aI, 2));
    const m = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...stage.shared, ...this.u, uML: this.uML },
      vertexShader: /* glsl */`attribute vec4 aS; attribute vec2 aI; uniform vec2 uRes; uniform vec3 uCam, uBH, uGWk; uniform float uThE, uShadow, uGWh; varying float vB; varying vec3 vC;
${BB_GLSL}
${MLENS_GLSL}
void main() {
  vec3 d = aS.xyz;
  // a passing gravitational wave (plane wave along k, plus polarisation): δn = (n + k)/(2(1 + k·n)) hᵢⱼnⁱnʲ − ½ hᵢⱼnʲ
  vec3 k = uGWk, e1 = normalize(cross(k, abs(k.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), e2 = cross(k, e1);
  float d1 = dot(d, e1), d2 = dot(d, e2), H = uGWh * (d1 * d1 - d2 * d2);
  d = normalize(d + (d + k) * H / (2.0 * (1.0 + dot(k, d)) + 1e-3) - 0.5 * uGWh * (e1 * d1 - e2 * d2));
  // the black hole lenses every star into two images
  vec3 b = normalize(uBH - uCam); float c = clamp(dot(d, b), -1.0, 1.0), th = acos(c);
  vec3 t = d - b * c; t = dot(t, t) > 1e-10 ? normalize(t) : vec3(1.0, 0.0, 0.0);
  float rt = sqrt(th * th + 4.0 * uThE * uThE), u = th / uThE, ru = sqrt(u * u + 4.0);
  float sec = aI.x, thI = sec < 0.5 ? 0.5 * (th + rt) : 0.5 * (th - rt);
  float mu = abs((u * u + 2.0) / (2.0 * u * ru + 1e-5) + (sec < 0.5 ? 0.5 : -0.5));
  vec3 di = b * cos(thI) + t * sin(thI);
  float vis = step(uShadow, abs(thI)) * step(0.02, mu);                  // nothing shows through the shadow
  vB = aS.w * min(mu, 6.0) * vis; vC = bbody(aI.y);
  float lmu; di = mlens(di, lmu); vB *= lmu;
  vec4 cp = projectionMatrix * viewMatrix * vec4(uCam + di * 820.0, 1.0);
  gl_Position = vB > 0.01 ? cp : vec4(2.0, 2.0, 2.0, 1.0);
  float pitch=clamp(uRes.y/980.,.83,2.45);
  gl_PointSize = (mix(3.1+2.5*sqrt(vB),17.,smoothstep(.92,1.65,vB)))*pitch; }`,
      fragmentShader: /* glsl */`varying float vB; varying vec3 vC;
void main() { vec2 q=abs(gl_PointCoord-.5)*2.;
  float d=length(q),r=d*mix(1.,3.55,smoothstep(.92,1.65,vB));
  // Approximate the pixel-integrated Gaussian. Preserve flux as the core widens.
  float footprint=length(fwidth(gl_PointCoord))*1.4142*mix(1.,3.55,smoothstep(.92,1.65,vB));
  float variance=1.+1.1167*footprint*footprint;
  float a=exp(-r*r*6.7/variance)/variance+.115*exp(-r*2.7);
  a+=.134*smoothstep(1.1,2.2,vB)*exp(-38.*min(q.x,q.y)-3.8*d)*(1.-smoothstep(.72,1.,d));
  vec3 col=mix(vC,vec3(1.),.19+.42*exp(-r*r*16.));
  gl_FragColor=vec4(col*min(vB,2.45)*a*1.14,1.); }` }));
    m.frustumCulled = false; m.renderOrder = -9; stage.world.add(m); this.stars = m;
  }
  // distant spiral galaxies: logarithmic arms, a warm core, tilted at random — few, scattered over the sky
  buildGalaxies(stage) {
    const N = 26, r = rng(404), aG = new Float32Array(N * 4 * 4), aD = new Float32Array(N * 4 * 4), idx = [];
    for (let i = 0; i < N; i++) { const z = r() * 1.6 - 0.6, ph = r() * 6.2832, s = Math.sqrt(1 - z * z), size = 9 + 30 * Math.pow(r(), 2), tilt = 0.25 + 0.75 * r(), rot = r() * 6.28, pitch = 0.2 + 0.25 * r();
      for (let c = 0; c < 4; c++) { aG.set([[-1, 1, 1, -1][c], [-1, -1, 1, 1][c], size, r()], (i * 4 + c) * 4); aD.set([s * Math.cos(ph), z, s * Math.sin(ph), tilt + 10 * Math.floor(rot * 10) + 1000 * Math.floor(pitch * 100)], (i * 4 + c) * 4); }
      idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 12), 3)); g.setAttribute('aG', new THREE.BufferAttribute(aG, 4)); g.setAttribute('aD', new THREE.BufferAttribute(aD, 4)); g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...stage.shared },
      vertexShader: /* glsl */`attribute vec4 aG, aD; uniform vec3 uCam; varying vec2 vQ; varying float vTilt, vRot, vPitch, vSeed;
void main() { vec3 d = normalize(aD.xyz), e1 = normalize(cross(d, vec3(0.0, 1.0, 0.0) + 1e-4)), e2 = cross(e1, d);
  vec3 p = uCam + d * 800.0 + (e1 * aG.x + e2 * aG.y) * aG.z; vQ = aG.xy;
  float pk = floor(aD.w / 1000.0), rk = floor((aD.w - pk * 1000.0) / 10.0); vTilt = aD.w - pk * 1000.0 - rk * 10.0; vRot = rk / 10.0; vPitch = pk / 100.0; vSeed = aG.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`varying vec2 vQ; varying float vTilt, vRot, vPitch, vSeed;
${NOISE}
void main() { vec2 q = mat2(cos(vRot), -sin(vRot), sin(vRot), cos(vRot)) * vQ; q.y /= max(vTilt, 0.15);
  float r = length(q), ph = atan(q.y, q.x); if (r > 1.0) discard;
  float arm = pow(0.5 + 0.5 * cos(2.0 * (ph - log(max(r, 0.02)) / tan(vPitch))), 4.0);
  float knots = 0.6 + 0.8 * vnoise(q * 14.0 + vSeed * 20.0);
  float disk = exp(-r / 0.28) * (0.25 + 0.75 * arm * knots) * (1.0 - smoothstep(0.7, 1.0, r)), core = exp(-r * r / 0.006);
  vec3 col = vec3(0.55, 0.65, 1.0) * disk * 0.35 + vec3(1.0, 0.85, 0.6) * (core * 0.9 + exp(-r / 0.1) * 0.2);
  gl_FragColor = vec4(col * 0.86, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -9; stage.world.add(m); this.galaxies = m;
  }
  buildHole(stage) {
    const n = new THREE.Vector3(0.1, 1, 0.06).normalize(), ex = new THREE.Vector3(1, 0, 0).sub(n.clone().multiplyScalar(n.x)).normalize(), ez = new THREE.Vector3().crossVectors(ex, n);
    this.bhU = { ...this.stage.shared, ...this.u, uRs: { value: this.rs }, uEx: { value: ex }, uEy: { value: n }, uEz: { value: ez }, uGlow: { value: 1 } };
    const R = 15;
    const m = new THREE.Mesh(new THREE.SphereGeometry(R * this.rs, 64, 32), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: this.bhU,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: WORLD_VERT,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}
uniform vec3 uCam, uBH, uEx, uEy, uEz; uniform float uRs, uTime, uGlow; varying vec3 vW;
${NOISE3}
${BB_GLSL}
// the gas at radius rc, azimuth ph: clumps and lanes carried round at the Kepler rate. Differential rotation winds them
// into trailing arcs; to keep them from winding without end into fine streaks, two phases of a short cycle are
// blended (each restarts from a fresh pattern while the other carries the eye)
float gas(float rc, float ph, float tc, float seed) {
  float om = pow(rc, -1.5) * 0.9, a = ph - om * tc, lr = log(rc);
  vec3 q = vec3(cos(a) * 2.2, sin(a) * 2.2, lr * 9.0 + seed);
  float big = f3(q), fine = n3(vec3(cos(a) * 7.0, sin(a) * 7.0, lr * 46.0 + seed * 1.7 + big * 2.0));
  float lanes = 0.5 + 0.5 * sin(lr * 52.0 + big * 5.0 + seed);                                   /* thin radial lanes: rings and gaps */
  return clamp(smoothstep(0.28, 0.82, big) * (0.55 + 0.45 * fine) * (0.55 + 0.45 * lanes) * 1.5, 0.0, 1.0); }
void main() {
  vec3 o = (uCam - uBH) / uRs, rd = normalize(vW - uCam);
  vec3 ro = vec3(dot(o, uEx), dot(o, uEy), dot(o, uEz)), v = vec3(dot(rd, uEx), dot(rd, uEy), dot(rd, uEz));
  float R = 15.0, bb = dot(ro, v), cc = dot(ro, ro) - R * R, disc = bb * bb - cc; if (disc < 0.0) discard;
  vec3 x = ro + v * max(-bb - sqrt(disc), 0.0);
  vec3 hv = cross(x, v); float h2 = dot(hv, hv);
  vec3 col = vec3(0.0); float al = 0.0, rmin = 99.0;
  float P = 9.0, c0 = uTime / P, w0 = abs(fract(c0) * 2.0 - 1.0);                                  /* two staggered cycles */
  float tA = fract(c0) * P, tB = fract(c0 + 0.5) * P, sA = floor(c0) * 3.7, sB = floor(c0 + 0.5) * 3.7 + 1.9;
  for (int i = 0; i < 160; i++) {
    float r2 = dot(x, x), r = sqrt(r2); rmin = min(rmin, r);
    if (r < 1.0) { break; }                                                // inside the horizon: no light comes back
    float dt = 0.035 * r + 0.005 * r2 + 0.006;                          /* fine near the photon sphere, long strides far out where light runs nearly straight */
    vec3 acc = -1.5 * h2 * x / (r2 * r2 * r);
    vec3 vn = normalize(v + acc * dt), xn = x + vn * dt;
    if (x.y * xn.y < 0.0) {                                             // crossed the disk plane
      vec3 xc = mix(x, xn, x.y / (x.y - xn.y)); float rc = length(xc.xz);
      if (rc > 2.9 && rc < 14.0) {
        float ph = atan(xc.z, xc.x);
        float dens = mix(gas(rc, ph, tA, sA), gas(rc, ph, tB, sB), w0);
        float beta = min(sqrt(0.5 / (rc - 1.0)), 0.7); vec3 bv = beta * normalize(vec3(-xc.z, 0.0, xc.x));
        float gam = 1.0 / sqrt(1.0 - beta * beta), dop = 1.0 / (gam * (1.0 - dot(bv, -vn))), g = dop * sqrt(1.0 - 1.0 / rc);
        /* hot at the inner edge, cooling outward: white-gold within, deep orange at the rim */
        float T = 7000.0 * pow(rc / 3.0, -1.05) * pow(max(1.0 - sqrt(3.0 / rc), 0.0), 0.25) / 0.488;
        vec4 orbitNote=acousticAt((14.-rc)*.092);
        float filaments=pow(.5+.5*cos(ph*3.-log(rc)*18.+dens*2.),4.);
        T*=.975+.061*orbitNote.y+.033*filaments*orbitNote.z;
        float Te = T * g, I = pow(g, 3.2) * pow(T / 7000.0, 2.2) * 0.7 * (0.25 + 0.75 * dens);
        float edge = smoothstep(2.95, 3.2, rc) * (1.0 - smoothstep(9.5, 14.0, rc));
        float strand = .5+.5*cos(log(rc)*84.+dens*5.+sin(ph*4.-uTime*.32));
        float depthGas=(.24+1.85*dens+.15*strand)/max(.52,abs(vn.y));
        float a=edge*(1.-exp(-depthGas));
        I*=.92+.15*filaments;
        I*=exp(-.14*depthGas*(1.-edge)); I*=(1.17+.28*strand)*(.89+.35*orbitNote.x+.26*filaments*orbitNote.w);
        a*=1.-.23*(1.-dens)*smoothstep(6.,12.,rc);                                                    /* thin where the gas is thin: stars show through the gaps */
        vec3 c = bbody(Te); c = mix(vec3(dot(c, vec3(0.3, 0.55, 0.15))), c, 1.25);             /* a little richer than the bare blackbody */
        col += (1.0 - al) * a * max(c, 0.0) * min(3.15,I/(1.+.15*max(0.,I-1.))) * uGlow; al += (1.0 - al) * a; if (al > 0.985) break; } }
    x = xn; v = vn;
    if (r > R + 0.2 && dot(x, v) > 0.0) break;
  }
  /* the shadow's edge: rays that graze the photon sphere (r = 1.5) and those that fall in differ by a hair of
     impact parameter, so the edge is softened over that hair instead of stepping from pixel to pixel */
  float rim = exp(-abs(rmin-1.56)*14.);
  col += (1.-al)*vec3(.23,.14,.079)*rim*uGlow;
  al += (1.0 - al) * (1.-smoothstep(1.47,1.62,rmin));
  gl_FragColor = vec4(col, al);
}` }));
    m.frustumCulled = false; m.renderOrder = -8; stage.world.add(m); this.hole = m;
  }
  // the spacetime grid below the stage: every drum hit runs out across it as a quadrupole ripple (cos 2φ about the
  // route), amplitude falling as 1/√r; at the moment a binary's chirp spirals out of the place it merges
  buildGrid(stage) {
    const g = new THREE.PlaneGeometry(1400, 1400, 280, 280).rotateX(-Math.PI / 2);
    this.gridU = { ...stage.shared, ...this.u, uOff: { value: new THREE.Vector2() }, uDir: { value: new THREE.Vector2(1, 0) } };
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.gridU,
      vertexShader: /* glsl */`uniform vec2 uOff, uDir; uniform float uT, uFloor, uBinY, uCharge; uniform vec4 uHits[6], uBin; varying vec3 vW; varying float vS;
float gw(vec2 q) {
  float h = 0.0;
  for (int i = 0; i < 6; i++) { float a = uT - uHits[i].z; if (a < 0.0 || a > 9.0) continue;
    vec2 dv = q - uHits[i].xy; float r = length(dv) + 1e-3, ret = a - r / 30.0; if (ret < 0.0) continue;
    float pa = dot(dv, uDir), pp = dot(dv, vec2(-uDir.y, uDir.x)), c2 = (pa * pa - pp * pp) / (r * r);   /* cos 2φ about the route: a quadrupole */
    h += uHits[i].w * sin(6.2832 * 1.4 * ret) * exp(-ret * 1.6) * c2 * 2.2 / sqrt(1.0 + r * 0.12); }
  if (uBin.w > 0.0) { vec2 dv = q - uBin.xy; float r = length(dv) + 1e-3, tr = uT - r / 60.0, tau = uBin.z - tr, ph = atan(dv.y, dv.x);
    if (tau > 0.0) { float T = 14.0, Phi = 6.2832 * 10.0 * (1.0 - pow(tau / T, 0.625)); h += uBin.w * pow(max(tau / T, 0.01), -0.25) * 0.35 * cos(2.0 * ph - 2.0 * Phi) * 1.2 / sqrt(1.0 + r * 0.08); }
    else { float a = -tau; h += uBin.w * 1.3 * exp(-a / 0.6) * cos(2.0 * ph - 6.2832 * 3.0 * a) * 1.2 / sqrt(1.0 + r * 0.08); } }
  return h; }
void main() { vec3 p = position; p.xz += uOff; float h = gw(p.xz); p.y = uFloor + h - uCharge * 3.0 * exp(-length(p.xz - uOff) / 200.0); vS = abs(h); vW = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uCam; varying vec3 vW; varying float vS;
void main() { float d = length(uCam - vW);
  vec2 q = vW.xz / 6.0, w = fwidth(q) * 1.2 + 1e-4;
  float l = max(1.0 - smoothstep(0.0, w.x, abs(fract(q.x + 0.5) - 0.5)), 1.0 - smoothstep(0.0, w.y, abs(fract(q.y + 0.5) - 0.5)));
  l = mix(l, 0.1, smoothstep(0.2, 0.5, max(w.x, w.y)));
  vec3 col = mix(vec3(0.12, 0.15, 0.32), vec3(1.0, 0.86, 0.6), clamp(vS * 0.8, 0.0, 1.0)) * l * (0.013 + 0.24 * min(vS, 1.5)) * smoothstep(300.0 + 300.0 * min(vS, 1.0), 50.0, d) * smoothstep(1.0, 6.0, d);   /* at rest a faint local fabric; only a passing wave lights it, and lights it far */
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -6; stage.world.add(m); this.grid = m;
  }
  // the two bodies of the merger at the moment: small, hot, white-blue; they spiral in over the charge
  buildBinary(stage) {
    const g = new THREE.SphereGeometry(0.32, 24, 12);
    const mat = new THREE.ShaderMaterial({ uniforms: { uCam: stage.shared.uCam }, vertexShader: WORLD_VERT.replace('varying vec3 vW;', 'varying vec3 vW; varying vec3 vN;').replace('vW = w.xyz;', 'vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);'),
      fragmentShader: `uniform vec3 uCam; varying vec3 vW; varying vec3 vN; void main() { float m = max(dot(normalize(vN), normalize(uCam - vW)), 0.0); gl_FragColor = vec4(vec3(0.8, 0.9, 1.0) * (1.4 + 1.2 * pow(m, 3.0)), 1.0); }` });
    this.bodies = [new THREE.Mesh(g, mat), new THREE.Mesh(g, mat)]; for (const b of this.bodies) { b.visible = false; b.renderOrder = 5; stage.world.add(b); }
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t), U = this.u, cam = st.camera.position;
    U.uT.value = t; U.uCharge.value = st.charge || 0;
    // the hole at infinity, in a fixed direction
    U.uBH.value.copy(cam).addScaledVector(this.bhDir, this.bhD);
    U.uThE.value = Math.sqrt(2 * this.rs / this.bhD) * (1 + 0.6 * (st.charge || 0)); U.uShadow.value = 2.6 * this.rs / this.bhD;
    this.hole.position.copy(U.uBH.value);
    if (t < (this._pt ?? 0) - 0.5) { for (const h of U.uHits.value) h.z = -99; this._lastHit = -99; this.gw.length = 0; }
    this._pt = t;
    if (F.hitT > this._lastHit && t - F.hitT < 0.25) { this._lastHit = F.hitT;
      if (F.hitA > 0.25) { const p = st.frameAt(F.hitT).p; U.uHits.value[this.hitSlot++ % 6].set(p.x, p.z, F.hitT, F.hitA); this.gw.push({ t: F.hitT, a: F.hitA, p }); if (this.gw.length > 8) this.gw.shift(); } }
    // the strain at the eye: each wave arrives after its travel time and rings down
    let h = 0, kx = 0, ky = 0, kz = 0;
    for (const w of this.gw) { const ret = t - w.t - w.p.distanceTo(cam) / 30; if (ret < 0 || ret > 4) continue;
      const hh = w.a * 0.022 * Math.sin(6.2832 * 1.4 * ret) * Math.exp(-ret * 1.6); h += hh;
      const k = cam.clone().sub(w.p).normalize(); kx += k.x * Math.abs(hh); ky += k.y * Math.abs(hh); kz += k.z * Math.abs(hh); }
    U.uGWh.value = h; if (kx * kx + ky * ky + kz * kz > 1e-12) U.uGWk.value.set(kx, ky, kz).normalize();
    this.gridU.uOff.value.set(Math.round(cam.x / 6) * 6, Math.round(cam.z / 6) * 6); this.gridU.uDir.value.set(fr.tan.x, fr.tan.z).normalize();
    this.updateBinary(t, F); this.updateLens(t);
    const P = this.planetU.uC.value.copy(cam).addScaledVector(this.planetDir, 700); this.planet.position.copy(P); this.rings.position.copy(P);
    for (const w of this.worlds) { const c = w.m.userData.U.uC.value.copy(cam).addScaledVector(w.dir, w.D); w.m.position.copy(c); }
    { const P = st.prog && st.prog.update(t), cin = P && P.prog.id === 'cinema';
      const wake = i => cin ? Math.min(1.8, 0.05 + P.lv[i] * 0.55 + P.on[i] * 0.6 + (P.lead === i ? 0.7 : 0)) : 1;
      const ease = (u, v) => { u.value += (v - u.value) * (1 - Math.exp(-dt * 2.5)); };
      ease(this.worlds[0].m.userData.U.uWake, wake(0)); ease(this.planetU.uWake, wake(1)); this.sunMesh.material.uniforms.uSp.value = cin ? Math.min(2.2, 0.15 + P.lv[2] * 1.6 + (P.lead === 2 ? 0.5 : 0)) : 1;
      ease(this.worlds[1].m.userData.U.uWake, cin ? 0.35 : 1); ease(this.worlds[2].m.userData.U.uWake, cin ? 0.35 : 1); }
    { const pole = this.planetU.uPole.value, e1 = new THREE.Vector3().crossVectors(pole, new THREE.Vector3(0, 0, 1)).normalize(), e2 = new THREE.Vector3().crossVectors(pole, e1), ang = t * 0.11 + 1.0;   // the moon's orbit, ~57 s
      const c = this.moon.userData.U.uC.value.copy(P).addScaledVector(e1, Math.cos(ang) * 330).addScaledVector(e2, Math.sin(ang) * 330); this.moon.position.copy(c); }
    this.cometU.uT.value = t; this.comet.position.copy(cam).addScaledVector(this.cometDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), t * 0.0025), 790);
    this.sunMesh.position.copy(cam).addScaledVector(this.sunDir, 820); this.sunMesh.lookAt(cam);
    this.jet.position.copy(U.uBH.value);
  }
  // the photon ring: a hairline of bent starlight at θE round the membrane, brightest in a few arcs, on the sky behind it
  buildLensRing(stage) {
    this.ringU = { uCam: stage.shared.uCam, uTime: stage.shared.uTime, uML: this.uML, uK: { value: 0 } };
    const m = new THREE.Mesh(new THREE.SphereGeometry(832, 128, 64), new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.ringU,
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec4 uML; uniform float uK, uTime; varying vec3 vD;
${NOISE}
void main() { vec3 d = normalize(vD), b = uML.xyz; float th = acos(clamp(dot(d, b), -1.0, 1.0)), E = uML.w; if (E <= 1e-5 || th > E * 2.0) discard;
  vec3 e1 = normalize(cross(b, abs(b.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), e2 = cross(b, e1); float az = atan(dot(d, e2), dot(d, e1));
  float pw = fwidth(th) + 1e-5, x = (th - E) / max(E * 0.018, pw * 0.8), core = exp(-x * x);
  float arcs = 0.08 + 0.92 * smoothstep(0.3, 0.85, vnoise(vec2(az * 1.6 + 3.0, uTime * 0.15))) * (0.55 + 0.45 * vnoise(vec2(az * 9.0, 1.0 + uTime * 0.3)));     /* the ring is never even: brighter arcs where the sky behind is rich */
  float y = (th - E) / (E * 0.09), halo = exp(-y * y) * 0.12;
  vec3 col = vec3(0.78, 0.88, 1.0) * (core * arcs * 0.6 + halo * arcs) * uK;
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -9.4; m.visible = false; stage.world.add(m); this.lensRing = m;
  }
  updateLens(t) {
    const st = this.stage, a = momentAge(st, t), V = this.uML.value;
    const env = a == null ? 0 : ss01(-0.1, 0.7, a) * (1 - ss01(7, 11, a));
    if (env <= 0) { V.w = 0; this.lensRing.visible = false; return; }
    const cam = st.camera.position, p = st.frameAt(t).p, dv = p.clone().sub(cam), dist = Math.max(1, dv.length()), R = (st.sceneDef.width || 10) / 2;
    V.set(dv.x / dist, dv.y / dist, dv.z / dist, 1.35 * Math.atan(R / dist) * env);
    this.ringU.uK.value = env * (1 + 0.6 * Math.exp(-Math.max(0, a) * 1.5)); this.lensRing.visible = true;
  }
  updateBinary(t) {
    const U = this.u, tm = this.tm; if (tm == null) return;
    const T = 14, tau = tm - t, on = tau < T && tau > -6;
    if (!on) { for (const b of this.bodies) b.visible = false; U.uBin.value.w = 0; return; }
    if (!this._bc || tau > T - 0.1) { const st = this.stage, fr = st.frameAt(Math.max(0, tm - 4)), c = st.frameAt(Math.min(st.A.duration, tm + 7)).p.clone().addScaledVector(fr.up, 12);
      this._bc = c; }
    const c = this._bc; U.uBin.value.set(c.x, c.z, tm, Math.min(1, (T - tau) / 3));
    if (tau > 0) { const a = 4 * Math.pow(tau / T, 0.25), ph = 6.2832 * 10 * (1 - Math.pow(tau / T, 0.625));
      for (let k = 0; k < 2; k++) { const b = this.bodies[k], s = k ? 1 : -1; b.visible = true; b.position.set(c.x + s * a * Math.cos(ph), c.y, c.z + s * a * Math.sin(ph)); b.scale.setScalar(1); } }
    else { this.bodies[0].visible = -tau < 1.2; this.bodies[0].position.copy(c); this.bodies[0].scale.setScalar(1.3 * Math.max(0, 1 + tau / 1.2)); this.bodies[1].visible = false; }
  }
  // an emission nebula across part of the sky: hydrogen-alpha red and oxygen teal glowing gas, folded by turbulence,
  // with dark dust lanes eating into it and a few young hot stars inside; it slowly churns
  buildNebula(stage) {
    const c = this.bhDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.9).setY(0.35).normalize();
    this.nebU = { ...stage.shared, uNC: { value: c } };
    const m = new THREE.Mesh(new THREE.SphereGeometry(845, 64, 32), new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.nebU,
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uNC; uniform float uTime; varying vec3 vD;
${NOISE3}
void main() { vec3 d = normalize(vD); float ca = dot(d, uNC); if (ca < 0.35) discard;
  float reg = smoothstep(0.35, 0.8, ca);
  vec3 p = d * 3.2 + vec3(0.0, 0.0, uTime * 0.004);
  vec3 w = vec3(f3(p + 1.3), f3(p + 7.1), f3(p + 3.7)) - 0.5;
  float g = f5(p * 1.4 + w * 1.6);
  float ha = smoothstep(0.42, 0.8, g) * reg, o3 = smoothstep(0.5, 0.85, f5(p * 2.1 + w * 1.2 + 4.0)) * reg * smoothstep(0.55, 0.9, ca);
  float dust = smoothstep(0.5, 0.72, f5(p * 3.0 - w * 2.0 + 9.0));                                   /* dark lanes in front of the glow */
  float fil = pow(1.0 - abs(2.0 * f3(p * 7.0 + w * 3.0) - 1.0), 6.0);                                  /* fine bright filaments at the ionisation fronts */
  vec3 col = vec3(0.85, 0.12, 0.22) * ha * (0.55 + 0.9 * fil) + vec3(0.12, 0.62, 0.7) * o3 * (0.5 + 0.7 * fil);
  col *= (1.0 - 0.85 * dust) * 0.16;
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -9.5; stage.world.add(m); this.nebula = m;
  }
  // a gas giant with rings, at infinity: latitude bands sheared by zonal winds that differ band to band (so the
  // belts visibly slide past each other), an oval storm, limb darkening, a soft terminator with a thin bright
  // atmosphere at the limb; the rings are many ringlets with gaps, lit by the sun, shadowed by the planet, and
  // they cast their own shadow across the bands
  buildPlanet(stage) {
    const Rp = 120, pole = new THREE.Vector3(0.28, 1, -0.18).normalize();
    this.planetU = { ...stage.shared, ...this.u, uC: { value: new THREE.Vector3() }, uRp: { value: Rp }, uPole: { value: pole }, uWake: { value: 1 } };
    const pm = new THREE.Mesh(new THREE.SphereGeometry(Rp, 96, 64), new THREE.ShaderMaterial({ uniforms: this.planetU, vertexShader: WORLD_VERT,
      fragmentShader: /* glsl */`uniform vec3 uCam, uC, uPole, uSun; uniform float uRp, uTime, uWake; varying vec3 vW;
${NOISE3}
// the cloud deck at latitude lat, carried by the zonal jets for tc seconds from a fresh start (seed): bands
// stirred by eddies where neighbouring jets shear past each other. The jets would wind any pattern into fine
// streaks without end, so two staggered cycles are blended (see main)
vec3 jov(float lat, float lon, float tc, float seed) {
  float wind = sin(lat * 14.0) * 0.06 + sin(lat * 5.0) * 0.03;                                     /* zonal jets: alternating east and west */
  float lo = lon + wind * tc;
  float shear = abs(cos(lat * 14.0)); vec3 wq = vec3(cos(lo) * cos(lat), sin(lat), sin(lo) * cos(lat)) * 16.0 + seed;   /* isotropic: eddies as wide as they are tall */
  float q1 = f3(wq), q2 = f3(wq * 2.3 + vec3(q1 * 3.0, 7.0, q1 * 2.0));
  float turb = f3(wq * 0.3 + 5.0);
  float latw = lat + (q1 - 0.5) * 0.05 * (0.4 + shear) + (q2 - 0.5) * 0.035 * shear + 0.012 * sin(lo * 26.0 + q1 * 6.0) * shear;
  float band = sin(latw * 22.0 + turb * 0.6 + 0.6 * sin(latw * 7.0)), fineb = sin(latw * 78.0 + q2 * 3.0);
  vec3 cream = vec3(0.86, 0.78, 0.62), tan = vec3(0.62, 0.42, 0.26), rust = vec3(0.45, 0.24, 0.14), pale = vec3(0.9, 0.86, 0.78);
  vec3 alb = mix(mix(tan, cream, smoothstep(-0.3, 0.5, band)), rust, smoothstep(0.75, 1.0, -band) * 0.6);
  alb *= 0.93 + 0.07 * fineb;                                                                        /* fine bands within each belt */
  alb = mix(alb, pale, smoothstep(0.66, 0.84, f3(wq * 0.7 + vec3(2.0, q1, 0.0))) * 0.35 * (0.3 + 0.7 * shear));   /* white ovals and plumes */
  return alb; }
void main() { vec3 N = normalize(vW - uC), V = normalize(uCam - vW), L = uSun; float nv = max(dot(N, V), 0.0);
  vec3 e1 = normalize(cross(uPole, vec3(0.0, 0.0, 1.0))), e2 = cross(uPole, e1);
  float lat = asin(clamp(dot(N, uPole), -1.0, 1.0)), lon = atan(dot(N, e2), dot(N, e1)) + uTime * 0.012;
  float P = 15.0, c0 = uTime / P, w0 = abs(fract(c0) * 2.0 - 1.0);
  vec3 alb = mix(jov(lat, lon, fract(c0) * P, floor(c0) * 3.7), jov(lat, lon, fract(c0 + 0.5) * P, floor(c0 + 0.5) * 3.7 + 1.9), w0);
  alb = mix(alb, vec3(0.42, 0.42, 0.43), smoothstep(0.95, 1.3, abs(lat)) * 0.6);                    /* grey-blue polar haze */
  float lo = lon + uTime * (sin(-0.38 * 14.0) * 0.06 + sin(-0.38 * 5.0) * 0.03);                   /* the great storm rides its own jet */
  vec2 so = vec2((mod(lo + 2.2, 6.2832) - 3.1416) * 1.6, (lat + 0.38) * 5.5); float storm = exp(-dot(so, so) * 1.3);
  alb = mix(alb, vec3(0.7, 0.3, 0.18), storm * 0.8);
  float dl = dot(N, L), lit = smoothstep(-0.06, 0.3, dl) * (0.35 + 0.65 * max(dl, 0.0));
  // the rings' shadow: walk from this point toward the sun to the ring plane
  float tR = -dot(vW - uC, uPole) / dot(L, uPole), shadow = 1.0;
  if (tR > 0.0) { float rr = length(vW + L * tR - uC) / uRp; shadow = 1.0 - 0.75 * smoothstep(1.32, 1.36, rr) * (1.0 - smoothstep(2.38, 2.42, rr)) * (1.0 - smoothstep(1.92, 1.95, rr) * (1.0 - smoothstep(2.0, 2.03, rr))); }
  vec3 col = alb * lit * shadow * pow(nv, 0.35) * 0.9;
  col += vec3(0.55, 0.7, 1.0) * pow(1.0 - nv, 4.0) * smoothstep(-0.15, 0.4, dl) * 0.35;               /* the atmosphere's thin bright limb */
  col += alb * 0.006;                                                                                /* ringshine on the night side */
  col *= 0.3 + 0.7 * min(uWake, 1.0); col += vec3(1.0, 0.85, 0.6) * pow(1.0 - nv, 3.0) * max(uWake - 1.0, 0.0) * 1.0;
  gl_FragColor = vec4(col, 1.0); }` }));
    pm.frustumCulled = false; pm.renderOrder = -8.5; stage.world.add(pm); this.planet = pm;
    pm.add(atmosphereShell({ ...this.planetU, uR: { value: Rp } }, Rp, [0.75, 0.68, 0.55], 0.012));
    const rg = new THREE.RingGeometry(Rp * 1.32, Rp * 2.42, 256, 1); rg.lookAt(pole);
    const rm = new THREE.Mesh(rg, new THREE.ShaderMaterial({ uniforms: this.planetU, transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexShader: WORLD_VERT,
      fragmentShader: /* glsl */`uniform vec3 uCam, uC, uPole, uSun; uniform float uRp, uWake; varying vec3 vW;
${NOISE3}
void main() { float r = length(vW - uC) / uRp, rw = fwidth(r) + 1e-5;
  float ring = 0.55 + 0.45 * sin(r * 180.0) * sin(r * 61.0 + 1.0) + 0.3 * (n3(vec3(r * 140.0, 0.0, 0.0)) - 0.5);   /* ringlets */
  ring = mix(ring, 0.6, smoothstep(0.002, 0.008, rw * 40.0));                                                  /* finer than a pixel: their mean */
  float dens = ring * smoothstep(1.32, 1.4, r) * (1.0 - smoothstep(2.3, 2.42, r));
  dens *= 1.0 - (smoothstep(1.92, 1.94, r) * (1.0 - smoothstep(2.01, 2.03, r))) * 0.95;                       /* the great gap */
  dens *= 1.0 - (smoothstep(2.25, 2.255, r) * (1.0 - smoothstep(2.265, 2.27, r))) * 0.9;
  dens *= mix(0.45, 1.0, smoothstep(1.4, 1.6, r)) * mix(1.0, 0.6, smoothstep(2.05, 2.3, r));
  vec3 L = uSun, V = normalize(uCam - vW), P = vW - uC;
  float b = dot(P, L), sh = (b < 0.0 && length(P - L * b) < uRp) ? 0.08 : 1.0;                               /* inside the planet's shadow */
  float sunUp = abs(dot(L, uPole)), viewSide = sign(dot(V, uPole)) * sign(dot(L, uPole));
  float fwd = pow(max(dot(-V, L), 0.0), 6.0);                                                                  /* seen against the sun the dust lights up */
  vec3 col = vec3(0.78, 0.7, 0.58) * (0.25 + 0.75 * sunUp) * (viewSide > 0.0 ? 1.0 : 0.45 + 0.3 * (1.0 - dens)) * sh * 0.75 + vec3(0.9, 0.8, 0.65) * fwd * 0.6 * sh;
  col *= 0.3 + 0.7 * min(uWake, 1.0) + 0.5 * max(uWake - 1.0, 0.0);
  gl_FragColor = vec4(col * dens, dens * 0.92); }` }));
    rm.frustumCulled = false; rm.renderOrder = -8.4; stage.world.add(rm); this.rings = rm;
  }
  // the system's sun, and the brightest stars, as a telescope sees them: a hard core and thin diffraction spikes
  // from the mirror's segments and struts (six long, two short) — lines, not a glow
  buildSun(stage) {
    const sm = new THREE.Mesh(new THREE.PlaneGeometry(140, 140), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uSp: { value: 1 } },
      vertexShader: `varying vec2 vQ; void main() { vQ = position.xy / 70.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */`varying vec2 vQ; uniform float uSp;
float spike(vec2 q, float a, float w, float len) { vec2 d = vec2(cos(a), sin(a)); float t = abs(dot(q, d)), o = abs(dot(q, vec2(-d.y, d.x)));
  return exp(-o / w) * exp(-t / len); }
void main() { float r = length(vQ);
  float core = smoothstep(0.035, 0.02, r) * 6.0 + exp(-r / 0.025) * 3.0 + exp(-r / 0.12) * 0.25;
  float sp = 0.0; for (int i = 0; i < 3; i++) sp += spike(vQ, float(i) * 1.0472 + 0.5236, 0.0035, 0.28 * uSp);   /* (a program) the brass: the spikes reach out as they play */
  sp += 0.5 * spike(vQ, 0.0, 0.0025, 0.12);
  vec3 col = vec3(1.0, 0.95, 0.86) * (core + sp * 2.2);
  gl_FragColor = vec4(col, 1.0); }` }));
    sm.frustumCulled = false; sm.renderOrder = -8.9; stage.world.add(sm); this.sunMesh = sm;
    // spikes on the 40 brightest stars
    const r = rng(91), N = 40, aS = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) { const z = r() * 1.7 - 0.7, ph = r() * 6.2832, sq = Math.sqrt(1 - z * z); aS.set([sq * Math.cos(ph), z, sq * Math.sin(ph), 0.4 + 0.6 * r()], i * 4); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aS', new THREE.BufferAttribute(aS, 4));
    const bs = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uCam: stage.shared.uCam },
      vertexShader: /* glsl */`attribute vec4 aS; uniform vec3 uCam; varying float vB; void main() { vB = aS.w; gl_Position = projectionMatrix * viewMatrix * vec4(uCam + aS.xyz * 815.0, 1.0); gl_PointSize = 18.0 + 30.0 * aS.w; }`,
      fragmentShader: /* glsl */`varying float vB;
void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; float r = length(q);
  float s = 0.0; for (int i = 0; i < 3; i++) { float a = float(i) * 1.0472 + 0.5236; vec2 d = vec2(cos(a), sin(a)); s += exp(-abs(dot(q, vec2(-d.y, d.x))) / 0.025) * (1.0 - smoothstep(0.0, 1.0, abs(dot(q, d)))); }
  float c = exp(-r / 0.06) * 2.0;
  gl_FragColor = vec4(vec3(0.85, 0.9, 1.0) * (c + s * 0.6) * vB * 0.8, 1.0); }` }));
    bs.frustumCulled = false; bs.renderOrder = -8.9; stage.world.add(bs); this.bright = bs;
  }
  // relativistic jets along the disk's axis: a narrow blue-white synchrotron beam with knots that run outward;
  // the one coming toward us is Doppler-brightened, the receding one faint
  buildJets(stage) {
    const n = this.bhU.uEy.value, L = this.rs * 26;
    const g = new THREE.PlaneGeometry(1, 1, 1, 64); g.translate(0, 0.5, 0);
    const pos = g.attributes.position, two = []; const idx = [];
    const aJ = []; const P = [];
    for (const sgn of [1, -1]) { for (let i = 0; i < pos.count; i++) { P.push(0, 0, 0); aJ.push(pos.getX(i), pos.getY(i), sgn); } }
    const gi = g.index.array; for (const off of [0, pos.count]) for (let k = 0; k < gi.length; k++) idx.push(gi[k] + off);
    const G = new THREE.BufferGeometry(); G.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); G.setAttribute('aJ', new THREE.Float32BufferAttribute(aJ, 3)); G.setIndex(idx);
    this.jetU = { ...stage.shared, uAx: { value: n.clone() }, uLen: { value: L }, uRs: { value: this.rs } };
    const m = new THREE.Mesh(G, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.jetU, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec3 aJ; uniform vec3 uCam, uAx; uniform float uLen, uRs; varying vec2 vQ; varying float vSg, vDop;
void main() { vec3 c = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, ax = uAx * aJ.z; float u = aJ.y;
  vec3 side = normalize(cross(ax, normalize(uCam - c)));
  float wdt = uRs * (0.35 + 2.2 * u);                                              /* a narrow cone */
  vec3 p = c + ax * (uRs * 2.0 + u * uLen) + side * aJ.x * wdt * 2.0; vQ = vec2(aJ.x * 2.0, u); vSg = aJ.z;
  float mu = dot(ax, normalize(uCam - c)), beta = 0.9, g = 1.0 / (sqrt(1.0 - beta * beta) * (1.0 - beta * mu)); vDop = pow(g, 2.6) * 0.08;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform float uTime; varying vec2 vQ; varying float vSg, vDop;
${NOISE3}
void main() { float u = vQ.y, x = abs(vQ.x);
  float core = exp(-x / 0.06) + 0.35 * exp(-x / 0.25);
  float knots = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(u * 38.0 - uTime * 2.2 + vSg), 6.0);
  float fil = 0.7 + 0.3 * n3(vec3(x * 12.0, u * 60.0 - uTime * 2.0, vSg));
  float I = core * knots * fil * exp(-u * 2.6) * smoothstep(0.0, 0.03, u) * min(vDop, 1.6) * 0.7;
  gl_FragColor = vec4(vec3(0.55, 0.7, 1.0) * I, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -7.9; stage.world.add(m); this.jet = m;
  }
  // a comet: a bright nucleus in its coma; the gas (ion) tail runs straight away from the sun, blue, streaked by
  // the solar wind; the dust tail curves behind it along the orbit, yellow-white. It drifts slowly across the stars
  buildComet(stage) {
    this.cometDir = this.sunDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.9).setY(0.3).normalize();
    this.cometU = { uSun: this.u.uSun, uT: { value: 0 }, uCam: stage.shared.uCam };
    const g = new THREE.PlaneGeometry(1, 1, 1, 1);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.cometU, side: THREE.DoubleSide,
      vertexShader: /* glsl */`uniform vec3 uSun, uCam; varying vec2 vQ; void main() { vec3 c = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, ax = -uSun, view = normalize(uCam - c);
  vec3 side = normalize(cross(ax, view)); vQ = vec2(position.x * 2.0, position.y + 0.5);
  vec3 p = c + ax * (position.y + 0.5) * 300.0 - ax * 8.0 + side * position.x * 90.0; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform float uT; varying vec2 vQ;
${NOISE3}
void main() { float u = vQ.y, x = vQ.x;
  float ion = exp(-abs(x) / (0.012 + 0.05 * u)) * exp(-u * 2.4) * (0.6 + 0.4 * n3(vec3(x * 40.0, u * 12.0 - uT * 0.6, 0.0)));          /* straight, streaky */
  float dx = x - 0.32 * u * u, dust = exp(-abs(dx) / (0.03 + 0.18 * u)) * exp(-u * 1.6);                                                /* curved, broad */
  float coma = exp(-length(vec2(x * 5.0, u * 16.0 - 0.45)) * 6.0);
  vec3 col = vec3(0.45, 0.65, 1.0) * ion * 0.35 + vec3(1.0, 0.92, 0.75) * dust * 0.22 + vec3(0.85, 1.0, 0.9) * coma * 0.9;
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -8.7; stage.world.add(m); this.comet = m;
  }
  // a belt of rocks along the route: irregular, cratered, each tumbling about its own axis and drifting, lit hard
  // by the sun (no air: a sharp terminator), with a faint warm fill from the accretion disk
  buildRocks(stage) {
    const F = stage.path.frames, r = rng(717), geos = [0, 1, 2, 3, 4].map(k => asteroidGeometry(500 + k * 37));
    const per = 32; this.rocks = [];
    for (let gi = 0; gi < geos.length; gi++) {
      const aR = new Float32Array(per * 4), aV = new Float32Array(per * 4), M = new THREE.Matrix4(); let n = 0;
      const mesh = new THREE.InstancedMesh(geos[gi], null, per);
      for (let k = 0; k < per * 6 && n < per; k++) {
        const fr = F[Math.floor(r() * F.length)], side = r() < 0.5 ? -1 : 1, size = 0.5 + 9 * Math.pow(r(), 4.0), off = 30 + size * 3 + r() * 170;
        const bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).normalize(), p = fr.p.clone().addScaledVector(bin, side * off).addScaledVector(fr.up, -14 + r() * 70).addScaledVector(fr.tan, (r() - 0.5) * 30);
        if (!clearOfPath(stage, p, 14 + size * 1.5)) continue;
        M.compose(p, new THREE.Quaternion(), new THREE.Vector3(size, size, size)); mesh.setMatrixAt(n, M);
        const ax = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
        aR.set([ax.x, ax.y, ax.z, (0.04 + 0.4 * r()) * (r() < 0.5 ? -1 : 1) / Math.sqrt(size)], n * 4);
        aV.set([(r() - 0.5) * 0.8, (r() - 0.5) * 0.3, (r() - 0.5) * 0.8, r() * 6.28], n * 4); n++; }
      mesh.count = n;
      geos[gi].setAttribute('aR', new THREE.InstancedBufferAttribute(aR, 4)); geos[gi].setAttribute('aV', new THREE.InstancedBufferAttribute(aV, 4));
      mesh.material = this.rockMaterial(); mesh.frustumCulled = false; mesh.renderOrder = -5; stage.world.add(mesh); this.rocks.push(mesh); }
  }
  rockMaterial() {
    return new THREE.ShaderMaterial({ uniforms: { ...this.stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec4 aR, aV; uniform float uTime; varying vec3 vW, vN, vO;
vec3 rot(vec3 v, vec3 k, float a) { return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }
void main() { float a = aR.w * uTime + aV.w; vO = position;
  vec3 c = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, sc = vec3(length(instanceMatrix[0].xyz));
  vec3 p = c + rot(position * sc, aR.xyz, a) + aV.xyz * uTime; vN = rot(normal, aR.xyz, a); vW = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uSun, uBH; varying vec3 vW, vN, vO;
${NOISE3}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); float d = length(uCam - vW);
  float reg = f3(vO * 6.0), fine = n3(vO * 30.0);
  vec3 alb = mix(vec3(0.045, 0.042, 0.04), vec3(0.1, 0.088, 0.075), reg) * (0.75 + 0.5 * fine);   /* dark carbonaceous rock */
  float ndl = dot(N, uSun);
  float lit = max(ndl, 0.0);                                                                       /* no air: the terminator is sharp */
  vec3 col = alb * vec3(1.0, 0.95, 0.88) * lit * 1.6 + alb * vec3(1.0, 0.75, 0.45) * max(dot(N, normalize(uBH - vW)), 0.0) * 0.12;
  col += vec3(1.0, 0.95, 0.88) * pow(max(dot(reflect(-uSun, N), V), 0.0), 20.0) * 0.04 * lit;
  col *= smoothstep(900.0, 300.0, d);
  gl_FragColor = vec4(col, 1.0); }` });
  }
}

// a real night sky's stars: tens of thousands, with the luminosity function of the sky (each magnitude ~2.2× as
// many stars as the one brighter), crowding toward the galactic plane; the faint ones are a single pixel whose
// brightness is their light, the bright few are a little larger; each is the colour of its temperature. Under an
// atmosphere they scintillate, more so near the horizon
// 高潮奇观 (深空): the membrane becomes a lens. uML = (direction from the eye to the membrane, θE). A star truly at angle β
// from it is seen at the outer image θ = ½(β + √(β² + 4θE²)), magnified μ = (u² + 2)/(2u√(u² + 4)) + ½: the stars behind
// pile into a ring round it. With θE = 0 nothing moves
const MLENS_GLSL = /* glsl */`uniform vec4 uML;
vec3 mlens(vec3 d, out float mu) { mu = 1.0; if (uML.w <= 1e-5) return d;
  vec3 b = uML.xyz; float c = clamp(dot(d, b), -1.0, 1.0), th = acos(c); if (th > 0.9) return d;
  vec3 t = d - b * c; t = dot(t, t) > 1e-10 ? normalize(t) : vec3(1.0, 0.0, 0.0);
  float E = uML.w, u = th / E, ru = sqrt(u * u + 4.0), thI = 0.5 * (th + sqrt(th * th + 4.0 * E * E));
  mu = min((u * u + 2.0) / (2.0 * u * ru + 1e-4) + 0.5, 7.0) * (1.0 - smoothstep(0.55, 0.9, th)) + smoothstep(0.55, 0.9, th);
  return b * cos(thI) + t * sin(thI); }`;
function starSky(stage, N, seed, pole, o = {}) {
  const r = rng(seed), aS = new Float32Array(N * 4), aT = new Float32Array(N * 2), minY = o.minY ?? -0.05, d = new THREE.Vector3();
  let n = 0;
  while (n < N) { const z = r() * 2 - 1, ph = r() * 6.2832, s = Math.sqrt(1 - z * z); d.set(s * Math.cos(ph), z, s * Math.sin(ph));
    if (d.y < minY) continue; const b = Math.asin(d.dot(pole)); if (r() > 0.18 + 0.82 * Math.exp(-b * b / 0.03)) continue;
    const m = Math.log10(1 + r() * (Math.pow(10, 0.36 * 9) - 1)) / 0.36, br = Math.pow(10, -0.21 * m);   // magnitudes 0–9 above the brightest (the range compressed, as a long exposure records it)
    aS.set([d.x, d.y, d.z, br], n * 4); aT.set([2600 + 9500 * Math.pow(r(), 1.6), r()], n * 2); n++; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aS', new THREE.BufferAttribute(aS, 4)); g.setAttribute('aT', new THREE.BufferAttribute(aT, 2));
  const m = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uCam: stage.shared.uCam, uTime: stage.shared.uTime, uDim: { value: 1 }, uTw: { value: o.twinkle ? 1 : 0 }, uGain: { value: o.gain ?? 1 }, uML: o.lens || { value: new THREE.Vector4() } },
    vertexShader: /* glsl */`attribute vec4 aS; attribute vec2 aT; uniform vec3 uCam; uniform float uDim, uTime, uTw, uGain; varying float vB, vH; varying vec3 vC;
${BB_GLSL}
${MLENS_GLSL}
void main() { float lmu; vec3 ld = mlens(aS.xyz, lmu); float b = aS.w * uGain * uDim * lmu;
  if (uTw > 0.5) { float air = 1.0 / max(aS.y + 0.08, 0.08); b *= 1.0 + 0.45 * min(air * 0.2, 1.0) * sin(uTime * (9.0 + 14.0 * aT.y) + aT.y * 60.0) * sin(uTime * (5.0 + 7.0 * aT.y) + aT.y * 17.0); b *= smoothstep(-0.02, 0.06, aS.y); }
  vec3 c = bbody(aT.x); vC = mix(vec3(dot(c, vec3(0.33))), c, 0.75);
  if (uTw > 0.5) { float air = smoothstep(0.0, 0.3, aS.y); vC *= mix(vec3(1.0, 0.7, 0.45), vec3(1.0), air); b *= 0.35 + 0.65 * air; }   /* through more air near the horizon: dimmer and redder */
  float sz = 1.0 + 2.4 * sqrt(max(b - 0.05, 0.0)); vH = smoothstep(0.35, 0.8, b);
  vB = b / (sz * sz) * 2.2;                                                       /* the same light, spread over the disc */
  if (vH > 0.0) { vB = b * 1.6; sz = 9.0; }                                      /* the brightest: a hard core and a faint halo of their own colour */
  gl_Position = projectionMatrix * viewMatrix * vec4(uCam + ld * 830.0, 1.0); gl_PointSize = vH > 0.0 ? sz : min(sz, 3.6); }`,
    fragmentShader: /* glsl */`varying float vB, vH; varying vec3 vC; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; if (vB < 0.002) discard;
  float a = vH > 0.0 ? (1.0 - smoothstep(0.12, 0.24, d)) + exp(-d * 6.0) * 0.18 * vH : (1.0 - smoothstep(0.6, 1.0, d));
  gl_FragColor = vec4(vC * min(vB, 3.0) * a, 1.0); }` }));
  m.frustumCulled = false; m.renderOrder = -9; stage.world.add(m); return m;
}
// a meteor shower. Each meteor is a grain of comet dust burning up 80–120 km high: it streaks along a great circle
// directly away from the shower's radiant (so the ones near the radiant are short, the ones far from it long), in
// 0.2–1.0 s; its light rises and falls as it ablates, white-gold at the head, green (magnesium) behind, the tail
// end warm. Brighter ones are wider; now and then a fireball flares and leaves a glowing train that lingers and
// slowly spreads. Drawn as ribbons a few pixels wide that taper to the tail (not 1-pixel lines), with a hard head.
// Strong treble hits bring extra ones
class Meteors {
  constructor(stage, radiant, seed = 5, o = {}) {
    this.stage = stage; this.radiant = radiant.clone().normalize(); this.r = rng(seed); const M = o.n || 32, S = 36; this.base = o.base !== false;
    this.n = M; this.slot = 0; this.next = 1; this._last = -99; this.nextBall = 6 + 8 * this.r();
    const aM = [], idx = [];
    for (let m = 0; m < M; m++) { for (let i = 0; i <= S; i++) for (const sd of [-1, 1]) aM.push(m, i / S, sd);
      const o0 = m * (S + 1) * 2; for (let i = 0; i < S; i++) { const a = o0 + i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(aM.length), 3)); g.setAttribute('aM', new THREE.Float32BufferAttribute(aM, 3)); g.setIndex(idx);
    this.u = { uCam: stage.shared.uCam, uRes: stage.shared.uRes, uT: { value: 0 }, uA: { value: Array.from({ length: M }, () => new THREE.Vector4(0, 1, 0, -99)) }, uB: { value: Array.from({ length: M }, () => new THREE.Vector4(0, 1, 0, 1)) }, uK: { value: Array.from({ length: M }, () => new THREE.Vector4(1, 0, 0, 0)) } };
    const VS = (train) => /* glsl */`attribute vec3 aM; uniform vec3 uCam; uniform vec2 uRes; uniform float uT; uniform vec4 uA[${M}], uB[${M}], uK[${M}]; varying float vI, vS, vU; varying vec3 vC;
vec4 P(vec3 a, vec3 b, float x) { return projectionMatrix * viewMatrix * vec4(uCam + normalize(mix(a, b, x)) * 800.0, 1.0); }
void main() { int m = int(aM.x + 0.5); vec4 A = vec4(0.0), B = vec4(0.0), K = vec4(0.0); for (int i = 0; i < ${M}; i++) if (i == m) { A = uA[i]; B = uB[i]; K = uK[i]; }
  float age = uT - A.w, f = clamp(age / B.w, 0.0, 1.0), u = aM.y;
  ${train ? `float along = u * f;                                                            /* the train: the whole path already burnt */
  float since = age - B.w * along, lc = sin(3.1416 * along);
  float I = K.z * step(0.0, age) * exp(-max(since, 0.0) / 2.6) * lc * 0.16 * smoothstep(0.0, 0.3, since);
  float wpx = 1.2 + 2.5 * min(max(since, 0.0), 4.0) / 4.0;` :
  `float tl = 0.4 + 0.35 * K.y, along = f - u * tl;
  float lc = sin(3.1416 * clamp(along, 0.0, 1.0)) * (1.0 + K.z * 1.2 * pow(abs(sin(along * 23.0 + K.w)), 12.0));   /* ablation light curve; a fireball flares as it fragments */
  float I = (age >= 0.0 && age <= B.w && along >= 0.0) ? K.x * lc * pow(1.0 - u, 1.6) : 0.0;
  float wpx = (0.7 + 2.6 * K.x * (1.0 + 1.5 * K.z)) * (1.0 - 0.8 * u);`}
  vec4 c0 = P(A.xyz, B.xyz, clamp(along, 0.0, 1.0)), c1 = P(A.xyz, B.xyz, clamp(along, 0.0, 1.0) + 0.003);
  vec2 dir = normalize((c1.xy / c1.w - c0.xy / c0.w) * uRes + 1e-6), nrm = vec2(-dir.y, dir.x);
  c0.xy += nrm * aM.z * wpx / uRes * c0.w;
  vI = I; vS = aM.z; vU = u;
  vC = ${train ? 'vec3(0.45, 0.85, 0.55)' : 'mix(mix(vec3(1.0, 0.95, 0.82), vec3(0.55, 1.0, 0.62), smoothstep(0.05, 0.35, u)), vec3(1.0, 0.55, 0.3), smoothstep(0.6, 1.0, u))'};
  gl_Position = I > 0.002 && c0.w > 0.0 ? c0 : vec4(2.0, 2.0, 2.0, 1.0); }`;
    const FS = `varying float vI, vS, vU; varying vec3 vC; void main() { float e = 1.0 - smoothstep(0.55, 1.0, abs(vS)); gl_FragColor = vec4(vC * vI * e * 1.6, 1.0); }`;
    const mk = tr => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.u, vertexShader: VS(tr), fragmentShader: FS, side: THREE.DoubleSide });
    this.tail = new THREE.Mesh(g, mk(false)); this.train = new THREE.Mesh(g, mk(true));
    for (const ob of [this.train, this.tail]) { ob.frustumCulled = false; ob.renderOrder = -8.8; stage.world.add(ob); }
  }
  spawn(t, bright, ball = 0) {
    const r = this.r, R = this.radiant, k = this.slot++ % this.n;
    // anywhere in the sky above the horizon, 8–100° from the radiant; it runs straight away from the radiant, and
    // its length on the sky grows with that distance (foreshortening near the radiant)
    let a = null;
    for (let tries = 0; tries < 12 && !a; tries++) { const z = r() * 0.95 + 0.05, ph = r() * 6.2832, sq = Math.sqrt(1 - z * z), c = new THREE.Vector3(sq * Math.cos(ph), z, sq * Math.sin(ph)); const ang = Math.acos(Math.max(-1, Math.min(1, c.dot(R)))); if (ang > 0.1 && ang < (this.maxAng || 1.75)) a = c; }
    if (!a) return;
    const ang = Math.acos(a.dot(R)), dir = a.clone().sub(R.clone().multiplyScalar(a.dot(R))).normalize(), len = (0.16 + 0.5 * r()) * Math.sin(ang) * (ball ? 1.6 : 1) * (this.base ? 1 : 1.6);   /* a storm's meteors: long, slow, bright */
    const b = a.clone().addScaledVector(dir, len).normalize(); if (b.y < 0.02) b.y = 0.02;
    const br = (ball ? 1.8 : bright * (0.4 + 1.0 * Math.pow(r(), 2.0))) * (this.base ? 1 : 1.4);
    this.u.uA.value[k].set(a.x, a.y, a.z, t); this.u.uB.value[k].set(b.x, b.y, b.z, (0.35 + 0.8 * r()) * (ball ? 2.0 : 1) * (this.base ? 1 : 1.5)); this.u.uK.value[k].set(br, 0.5 + r(), ball, r() * 6.28);
  }
  update(t, F, rate) {
    const U = this.u; U.uT.value = t;
    if (t < (this._pt ?? 0) - 0.5) { for (const v of U.uA.value) v.w = -99; this.next = t + 0.5; this._last = -99; this.nextBall = t + 6; }
    this._pt = t;
    if (!this.base) this.next = this.nextBall = 1e9;
    while (t >= this.next) { this.spawn(this.next, 1); this.next += (0.15 + 1.1 * Math.pow(this.r(), 1.5)) / rate; }
    // a storm (the moment, where a world asks for one): for a few seconds the sky rains meteors from the radiant, fireballs among them
    if (this.storm) { const S = this.storm; if (S.n == null || t < S.n - 1) S.n = Math.max(S.t0, t);
      while (t >= S.n && S.n < S.t0 + S.dur) { const k = (S.n - S.t0) / S.dur, rate = S.rate * Math.sin(Math.PI * Math.min(1, k * 1.4 + 0.08));
        this.spawn(S.n, 2.0, this.r() < 0.06 ? 1 : 0); S.n += (0.5 + this.r()) / Math.max(rate, 0.5); } }
    if (t >= this.nextBall) { this.spawn(t, 1, 1); this.nextBall = t + 9 + 12 * this.r(); }
    if (this.base && F && F.hitA > 0.55 && F.hitT > this._last && t - F.hitT < 0.2 && F.hitT - this._last > 1.2) { this._last = F.hitT; this.spawn(F.hitT, 1.3, F.hitA > 0.85 ? 1 : 0); }
  }
}
// the Milky Way as a band of light: unresolved star clouds (grainy, brightest toward the galactic centre, where
// the bulge swells warm), cut by dark dust lanes along its middle (a great rift) and dark clouds, with small pink
// emission nebulae; under an atmosphere it dims toward the horizon, where the night's own airglow lies — a faint
// green layer (oxygen 557.7 nm, ~95 km) and a red one above it (630 nm)
// a JS twin of NOISE3's n3/f3 and of galaxy()'s dust and clouds, so per-star values can be computed once at load
const frc = x => x - Math.floor(x);
function h3j(x, y, z) { x = frc(x * 0.3183099 + 0.1) * 17; y = frc(y * 0.3183099 + 0.1) * 17; z = frc(z * 0.3183099 + 0.1) * 17; return frc(x * y * z * (x + y + z)); }
function n3j(x, y, z) { const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z); let fx = x - ix, fy = y - iy, fz = z - iz; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const L = (a, b, t) => a + (b - a) * t, H = (a, b, c) => h3j(ix + a, iy + b, iz + c);
  return L(L(L(H(0, 0, 0), H(1, 0, 0), fx), L(H(0, 1, 0), H(1, 1, 0), fx), fy), L(L(H(0, 0, 1), H(1, 0, 1), fx), L(H(0, 1, 1), H(1, 1, 1), fx), fy), fz); }
function f3j(x, y, z) { let s = 0, a = 0.5; for (let i = 0; i < 3; i++) { s += a * n3j(x, y, z); x = x * 2.03 + 1.7; y = y * 2.03 + 9.2; z = z * 2.03 + 3.1; a *= 0.5; } return s * 1.143; }
function galaxyJS(l, b) {
  const sst = (e0, e1, x) => { const k = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return k * k * (3 - 2 * k); };
  const wdt = 0.15 + 0.08 * Math.exp(-l * l / 0.5), band = Math.exp(-b * b / (wdt * wdt)) * (0.3 + 0.7 * Math.exp(-l * l / 1.4));
  const px = l * 3, py = b * 22, pz = 0.5, wx = f3j(px + 2, py * 0.5 + 2, pz + 2) - 0.5, wy = f3j(px + 8, py * 0.5 + 8, pz + 8) - 0.5;
  const clouds = 0.3 + sst(0.3, 0.85, f3j(px * 2 + wx * 1.4, py + wy * 1.4, pz - 0.7) * 0.8 + 0.2 * n3j(px * 6, py * 3, pz));
  const rb = b - 0.01 * Math.sin(l * 4);
  const rift = Math.abs(b) > 0.25 ? 0 : sst(0.42, 0.6, f3j(l * 3.5 + wx * 1.5, b * 40 + wy * 5, 2) * 0.88 + 0.12 * n3j(l * 40, b * 160, 1)) * Math.exp(-rb * rb / 0.0035);
  const cx = f3j(l * 4 + wx * 0.8, b * 10 + wy * 0.8, 10.6);
  const dark = band > 0.03 ? sst(0.58, 0.74, f3j(l * 14 + wx * 1.2, b * 34 + wy * 1.2, 4.4) * 0.85 + 0.15 * n3j(l * 45, b * 110, 2)) * sst(0.42, 0.62, cx) * sst(0.03, 0.25, band) : 0;
  const fil = band > 0.05 ? (1 - sst(0, 0.05, Math.abs(f3j(l * 10 + wx * 1.5, b * 28 + wy * 1.5, 6.25) - 0.5))) * sst(0.35, 0.6, cx) * sst(0.05, 0.3, band) * 0.4 : 0;
  return { dust: Math.min(1, rift + dark * 0.85 + fil), clouds };
}
// the galaxy's light in a direction: rgb = diffuse glow of unresolved stars; a = how much dust stands in front.
// Shared by the glow (a sky shader) and by the resolved stars (each dimmed by the dust in front of it)
const MW_GLSL = /* glsl */`
uniform vec3 uPole, uGC;
vec4 galaxy(vec3 d, out float clouds) {
  vec3 e2 = normalize(cross(uPole, uGC)); float b = asin(clamp(dot(d, uPole), -1.0, 1.0)), l = atan(dot(d, e2), dot(d, uGC));
  float wdt = 0.15 + 0.08 * exp(-l * l / 0.5);
  float band = exp(-b * b / (wdt * wdt)) * (0.3 + 0.7 * exp(-l * l / 1.4)), bulge = exp(-(b * b / 0.018 + l * l / 0.09));
  clouds = 0.0;
  if (band + bulge < 0.004) return vec4(0.0);
  vec3 p = vec3(l * 3.0, b * 22.0, 0.5);
  vec3 w = vec3(f3(p * vec3(1.0, 0.5, 1.0) + 2.0), f3(p * vec3(1.0, 0.5, 1.0) + 8.0), 0.0) - 0.5;
  clouds = 0.3 + 1.0 * smoothstep(0.3, 0.85, f3(p * vec3(2.0, 1.0, 1.0) + w * 1.4) * 0.8 + 0.2 * n3(p * vec3(6.0, 3.0, 1.0)));
  float rift = abs(b) > 0.25 ? 0.0 : smoothstep(0.42, 0.6, f3(vec3(l * 3.5, b * 40.0, 2.0) + w * vec3(1.5, 5.0, 0.0)) * 0.88 + 0.12 * n3(vec3(l * 40.0, b * 160.0, 1.0))) * exp(-((b - 0.01 * sin(l * 4.0)) * (b - 0.01 * sin(l * 4.0))) / 0.0035);
  float cx = f3(vec3(l * 4.0, b * 10.0, 11.0) + w * 0.8);                                   /* where dark-cloud complexes gather */
  float dark = band > 0.03 ? smoothstep(0.58, 0.74, f3(vec3(l * 14.0, b * 34.0, 5.0) + w * 1.2) * 0.85 + 0.15 * n3(vec3(l * 45.0, b * 110.0, 2.0))) * smoothstep(0.42, 0.62, cx) * smoothstep(0.03, 0.25, band) : 0.0;   /* clumpy clouds, ragged edges */
  float fil = band > 0.05 ? (1.0 - smoothstep(0.0, 0.05, abs(f3(vec3(l * 10.0, b * 28.0, 7.0) + w * 1.5) - 0.5))) * smoothstep(0.35, 0.6, cx) * smoothstep(0.05, 0.3, band) * 0.4 : 0.0;   /* wisps trailing from them */
  float dust = clamp(rift + dark * 0.85 + fil, 0.0, 1.0);
  float hii = band > 0.08 ? smoothstep(0.72, 0.9, n3(vec3(l * 40.0, b * 60.0, 9.0) + w * 1.0) * 0.7 + 0.3 * n3(vec3(l * 90.0, b * 130.0, 4.0))) * band : 0.0;
  // the coloured cloud complex above the centre: the golden glow round a red supergiant, blue reflection nebulae, red emission
  float rho = exp(-((l - 0.14) * (l - 0.14) / 0.012 + (b - 0.24) * (b - 0.24) / 0.008));
  vec3 rhoC = rho > 0.01 ? mix(vec3(1.0, 0.72, 0.3), vec3(0.35, 0.5, 1.0), smoothstep(0.4, 0.65, f3(vec3(l * 20.0, b * 20.0, 3.0)))) * (0.4 + 0.8 * f3(vec3(l * 30.0, b * 30.0, 6.0))) + vec3(0.9, 0.2, 0.25) * smoothstep(0.6, 0.8, f3(vec3(l * 40.0, b * 40.0, 1.0))) : vec3(0.0);
  vec3 tint = mix(vec3(0.62, 0.6, 0.72), vec3(0.46, 0.55, 0.85), smoothstep(0.35, 0.7, f3(p * vec3(0.7, 0.3, 1.0) + 13.0))) * (1.0 + 0.25 * exp(-l * l / 0.4));   /* warm old star clouds, cooler arms */
  vec3 col = (tint * band * clouds + vec3(1.0, 0.74, 0.48) * bulge * (0.55 + 0.4 * clouds)) * (1.0 - 0.9 * dust) + vec3(0.9, 0.3, 0.34) * hii * 0.3 + rhoC * rho * 0.5;
  return vec4(col, dust); }`;
// the Milky Way as a band of light: unresolved star clouds (grainy, brightest toward the galactic centre, where
// the bulge swells warm), cut by dark dust lanes (a great rift) and dark clouds, with small pink emission nebulae;
// under an atmosphere it dims toward the horizon, where the airglow lies — a faint green layer (oxygen 557.7 nm,
// ~95 km) and a red one above it (630 nm). With `resolved`, it is also built of its stars: a few hundred thousand
// points crowded into the band, each hidden by the dust in front of it — the way a photograph of it looks
function milkyWay(stage, pole, gc, o = {}) {
  const U = { uScreen:stage.shared.uRes, uML: o.lens || { value: new THREE.Vector4() }, uCam: stage.shared.uCam, uTime: stage.shared.uTime, uPole: { value: pole.clone().normalize() }, uGC: { value: gc.clone().normalize() }, uGain: { value: o.gain ?? 0.3 }, uAir: { value: o.airglow ? 1 : 0 }, uGround: { value: o.ground ? 1 : 0 } };
  const m = new THREE.Mesh(new THREE.SphereGeometry(840, 96, 48), new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: U,
    vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
    fragmentShader: /* glsl */`uniform float uGain, uAir, uGround; uniform vec4 uML; varying vec3 vD;
${NOISE3}
${MW_GLSL}
void main() { vec3 d = normalize(vD); if (uGround > 0.5 && d.y < -0.03) discard;
  float lk = 1.0;
  if (uML.w > 1e-5) { vec3 b = uML.xyz; float c = clamp(dot(d, b), -1.0, 1.0), th = acos(c);     /* seen at θ, the sky truly at β = θ − θE²/θ (the inner image beyond it) */
    if (th < 0.9) { vec3 t = d - b * c; t = dot(t, t) > 1e-10 ? normalize(t) : vec3(1.0, 0.0, 0.0); float E = uML.w, be = th - E * E / max(th, 1e-4), w = smoothstep(0.55, 0.9, th);
      be = mix(be, th, w); d = normalize(b * cos(be) + t * sin(be)); lk = mix(smoothstep(0.35, 0.8, th / E), 1.0, w); } }      /* surface brightness is kept by a lens; deep inside, the inner image fades out */
  float cl; vec4 g = galaxy(d, cl); g.rgb *= lk;
  float grain = 0.7 + 0.6 * n3(d * 260.0) * n3(d * 90.0 + 3.0);
  vec3 col = g.rgb * grain * uGain;
  if (uGround > 0.5) col *= smoothstep(-0.02, 0.3, d.y);
  if (uAir > 0.5) { float az = atan(d.z, d.x);
    float waves = 0.65 + 0.35 * sin(az * 26.0 + d.y * 40.0 + 2.0 * n3(vec3(az * 3.0, d.y * 8.0, 0.0))) * (0.6 + 0.4 * n3(vec3(az * 6.0, d.y * 20.0, 4.0)));   /* gravity waves ripple the airglow layer into faint bands */
    col += (vec3(0.05, 0.16, 0.07) * exp(-((d.y - 0.07) / 0.045) * ((d.y - 0.07) / 0.045)) * 0.35 * waves + vec3(0.14, 0.035, 0.03) * exp(-((d.y - 0.16) / 0.07) * ((d.y - 0.16) / 0.07)) * 0.3 * (0.8 + 0.4 * waves)); }
  gl_FragColor = vec4(col, 1.0); }` }));
  m.frustumCulled = false; m.renderOrder = -9.6; stage.world.add(m);
  if (o.resolved) {
    const N = o.resolved, r = rng(1977), P = pole.clone().normalize(), C = gc.clone().normalize(), E = new THREE.Vector3().crossVectors(P, C).normalize();
    const aS = new Float32Array(N * 4), aT = new Float32Array(N * 2), aG = new Float32Array(N * 2); let n = 0;
    while (n < N) { const l = (r() * 2 - 1) * Math.PI, gs = () => { let a = 0; for (let k = 0; k < 4; k++) a += r(); return (a - 2) / 0.577; };
      const wdt = 0.15 + 0.08 * Math.exp(-l * l / 0.5), core = Math.exp(-l * l / 1.4);
      if (r() > 0.25 + 0.75 * core) continue;
      const b = gs() * wdt * (r() < 0.3 ? 1.8 : 0.75);
      const d = new THREE.Vector3().addScaledVector(C, Math.cos(b) * Math.cos(l)).addScaledVector(E, Math.cos(b) * Math.sin(l)).addScaledVector(P, Math.sin(b));
      if (o.ground && d.y < -0.02) continue;
      const m2 = 8 * Math.pow(r(), 0.45), br = Math.pow(10, -0.22 * m2);
      const gj = galaxyJS(l, b); aG[n * 2] = gj.dust; aG[n * 2 + 1] = gj.clouds;
      aS.set([d.x, d.y, d.z, br], n * 4); aT.set([3000 + 7000 * Math.pow(r(), 2.0), r()], n * 2); n++; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aS', new THREE.BufferAttribute(aS, 4)); g.setAttribute('aT', new THREE.BufferAttribute(aT, 2)); g.setAttribute('aG', new THREE.BufferAttribute(aG, 2));
    const pts = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...U, uStarG: { value: o.starGain ?? 1 } },
      vertexShader: /* glsl */`attribute vec4 aS; attribute vec2 aT, aG; uniform vec3 uCam; uniform vec2 uScreen; uniform float uTime, uStarG, uGround; varying float vB; varying vec3 vC;
${BB_GLSL}
${MLENS_GLSL}
void main() { float lmu; vec3 d = mlens(aS.xyz, lmu);
  float b = lmu * aS.w * uStarG * (1.0 - 0.96 * aG.x) * (0.4 + 0.6 * aG.y);                       /* stars behind the dust are gone; star clouds are crowded */
  if (uGround > 0.5) { b *= smoothstep(-0.02, 0.2, d.y); b *= 1.0 + 0.35 * sin(uTime * (10.0 + 12.0 * aT.y) + aT.y * 50.0) * (1.0 - smoothstep(0.0, 0.5, d.y)); }
  vec3 c = bbody(aT.x); vC = mix(vec3(dot(c, vec3(0.33))), c, 0.7);
  float sz = 1.0 + 1.6 * sqrt(max(b - 0.08, 0.0)); vB = b / (sz * sz) * 1.6;
  gl_Position = vB > 0.003 ? projectionMatrix * viewMatrix * vec4(uCam + d * 835.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = min(sz, 2.6);
  if(uGround<.5){
   float res=clamp(uScreen.y/1080.,.65,2.);
   gl_PointSize=max(2.5,(2.7+sqrt(b)*1.4)*res);
   vB=b*.71*min(1.,res*res);
   vC*=vec3(.78,.93,1.28);
  } }`,
      fragmentShader: /* glsl */`uniform float uGround; varying float vB; varying vec3 vC; void main() { float dd = length(gl_PointCoord - 0.5) * 2.0;
  if(uGround<.5){gl_FragColor=vec4(vC*min(vB,1.5)*exp(-dd*dd*5.7),1.);return;} gl_FragColor = vec4(vC * min(vB, 2.0) * (1.0 - smoothstep(0.6, 1.0, dd)), 1.0); }` }));
    pts.frustumCulled = false; pts.renderOrder = -9.5; stage.world.add(pts); m.userData.stars = pts;
  }
  return m;
}
// the zodiacal light: sunlight scattered by interplanetary dust, a faint tilted cone rising from the horizon along
// the ecliptic after dusk, brightest at its base
function zodiacalLight(stage, gp) {
  const az = Math.atan2(gp.z, gp.x) + 1.9, h0 = new THREE.Vector3(Math.cos(az), 0.0, Math.sin(az)), t0 = new THREE.Vector3(0, 1, 0).multiplyScalar(0.87).addScaledVector(new THREE.Vector3(-Math.sin(az), 0, Math.cos(az)), 0.5).normalize();
  const U = { uCam: stage.shared.uCam, uH0: { value: h0 }, uT0: { value: t0 } };
  const m = new THREE.Mesh(new THREE.SphereGeometry(838, 48, 24), new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: U,
    vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
    fragmentShader: /* glsl */`uniform vec3 uH0, uT0; varying vec3 vD;
void main() { vec3 d = normalize(vD); if (d.y < -0.01) discard; vec3 B = normalize(cross(uH0, uT0));
  float perp = asin(clamp(dot(d, B), -1.0, 1.0)), along = atan(dot(d, uT0), dot(d, uH0));
  if (along < 0.0) discard; float w = 0.12 + 0.22 * along;
  float I = exp(-perp * perp / (w * w)) * exp(-along * 2.4) * smoothstep(-0.01, 0.12, d.y);
  gl_FragColor = vec4(vec3(0.95, 0.88, 0.75) * I * 0.05, 1.0); }` }));
  m.frustumCulled = false; m.renderOrder = -9.55; stage.world.add(m); return m;
}
// the Magellanic Clouds: two satellite galaxies, far from the band — soft grainy glows of unresolved stars with a
// sprinkling of resolved ones, the large one with its bar and a pink star-forming knot
function magellanic(stage, gp) {
  const e1 = new THREE.Vector3().crossVectors(gp, new THREE.Vector3(0, 1, 0)).normalize();
  const L = gp.clone().multiplyScalar(-0.55).addScaledVector(e1, 0.6).add(new THREE.Vector3(0, 0.55, 0)).normalize(), Sm = L.clone().applyAxisAngle(gp, 0.38).add(new THREE.Vector3(0, -0.06, 0)).normalize();
  const U = { uCam: stage.shared.uCam, uL: { value: L }, uS: { value: Sm } };
  const m = new THREE.Mesh(new THREE.SphereGeometry(836, 64, 32), new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: U,
    vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
    fragmentShader: /* glsl */`uniform vec3 uL, uS; varying vec3 vD;
${NOISE3}
void main() { vec3 d = normalize(vD); float cl = dot(d, uL), cs = dot(d, uS); if (cl < 0.97 && cs < 0.99) discard;
  vec3 col = vec3(0.0);
  if (cl > 0.97) { vec3 a = normalize(cross(uL, vec3(0.0, 1.0, 0.0))), b = cross(uL, a); vec2 q = vec2(dot(d, a), dot(d, b)) / 0.09;
    vec2 qb = mat2(0.8, -0.6, 0.6, 0.8) * q; float bar = exp(-(qb.x * qb.x / 0.5 + qb.y * qb.y / 0.05)), disk = exp(-dot(q, q) * 2.2);
    float g = 0.6 + 0.8 * f3(d * 140.0) * n3(d * 420.0);
    col += vec3(0.75, 0.78, 0.9) * (disk * 0.6 + bar * 0.7) * g + vec3(0.95, 0.35, 0.5) * exp(-dot(q - vec2(0.45, 0.25), q - vec2(0.45, 0.25)) * 60.0) * 0.5; }
  if (cs > 0.99) { vec3 a = normalize(cross(uS, vec3(0.0, 1.0, 0.0))), b = cross(uS, a); vec2 q = vec2(dot(d, a), dot(d, b)) / 0.045;
    float g = 0.6 + 0.8 * f3(d * 160.0) * n3(d * 460.0); col += vec3(0.75, 0.8, 0.92) * exp(-(q.x * q.x * 1.6 + q.y * q.y * 3.0)) * 0.55 * g; }
  col *= smoothstep(0.0, 0.2, d.y) * 0.09;
  gl_FragColor = vec4(col, 1.0); }` }));
  m.frustumCulled = false; m.renderOrder = -9.55; stage.world.add(m); return m;
}
// a planet at infinity (it keeps its place against the stars as the eye moves). Types: 1 ice giant (cyan, faint
// banded haze, a dark storm, bright methane streaks), 2 a living world (oceans with the sun's glint, continents,
// ice caps, its own weather turning faster than the ground, city lights on the night side, a blue rim of air and
// a red-orange ring of sunset along the terminator), 3 an airless cratered moon, 4 a rust desert world with polar
// caps and a thin pink sky at the limb. Each turns on its axis
function planetBody(stage, uSun, type, R, pole, spin) {
  const CRATER = /* glsl */`
float crater(vec3 p, float fill) { vec3 i = floor(p), f = fract(p); float h = 0.0;
  for (int k = 0; k < 27; k++) { vec3 o = vec3(float(k - (k / 3) * 3), float((k / 3) - (k / 9) * 3), float(k / 9)) - 1.0;
    float hs = h3(i + o + 0.37); if (hs > fill) continue;
    vec3 c = o + vec3(h3(i + o + 1.1), h3(i + o + 2.3), h3(i + o + 3.7)); float rr = 0.18 + 0.3 * h3(i + o + 5.9), d = length(f - c) / rr;
    if (d < 1.6) h += d < 1.0 ? (d * d - 1.0) * 0.8 + 0.3 * smoothstep(0.7, 1.0, d) : 0.3 * exp(-(d - 1.0) * (d - 1.0) / 0.05); }
  return h; }`;
  const U = { ...stage.shared, uSun, uC: { value: new THREE.Vector3() }, uR: { value: R }, uPole: { value: pole.clone().normalize() }, uType: { value: type }, uSpin: { value: spin }, uWake: { value: 1 } };
  const m = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 64), new THREE.ShaderMaterial({ uniforms: U, vertexShader: WORLD_VERT,
    fragmentShader: /* glsl */`uniform vec3 uCam, uC, uPole, uSun; uniform float uR, uTime, uType, uSpin, uWake; varying vec3 vW;
${NOISE3}
${BB_GLSL}
${CRATER}
vec3 rotA(vec3 v, vec3 k, float a) { return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }
void main() { vec3 N = normalize(vW - uC), V = normalize(uCam - vW), L = uSun; float nv = max(dot(N, V), 0.0), dl = dot(N, L);
  vec3 sp = rotA(N, uPole, -uTime * uSpin); float lat = asin(clamp(dot(N, uPole), -1.0, 1.0));
  vec3 col; float rim = pow(1.0 - nv, 3.0);
  if (uType < 1.5) {                                   // ice giant
    float band = sin(lat * 11.0 + f3(sp * vec3(3.0, 12.0, 3.0)) * 1.6);
    vec3 alb = mix(vec3(0.1, 0.26, 0.6), vec3(0.22, 0.45, 0.78), 0.5 + 0.5 * band);
    vec3 so = sp - normalize(vec3(0.6, -0.35, 0.7)); alb = mix(alb, vec3(0.04, 0.1, 0.3), exp(-dot(so, so) * 18.0) * 0.85);
    alb = mix(alb, vec3(0.95), smoothstep(0.72, 0.86, f3(sp * vec3(6.0, 24.0, 6.0) + 3.0)) * 0.6);
    col = alb * smoothstep(-0.05, 0.35, dl) * max(dl * 0.7 + 0.3, 0.0) * pow(nv, 0.45) + vec3(0.4, 0.7, 1.0) * rim * smoothstep(-0.05, 0.4, dl) * 0.4;
  } else if (uType < 2.5) {                            // living world
    float cont = f5(sp * 2.2) + 0.08 * f3(sp * 9.0) + 0.03 * n3(sp * 40.0);                  /* continents, with ragged coasts */
    float land = smoothstep(0.5, 0.505, cont), shelf = smoothstep(0.46, 0.5, cont) * (1.0 - land);
    float alat = abs(lat), ice = smoothstep(1.08, 1.16, alat + 0.1 * f3(sp * 6.0));
    float rid = 1.0 - abs(2.0 * f3(sp * 7.0 + 5.0) - 1.0), mtn = land * smoothstep(0.55, 0.9, rid) * smoothstep(0.54, 0.64, cont) * smoothstep(0.35, 0.6, f3(sp * 16.0));   /* mountain chains */
    float dry = smoothstep(0.3, 0.12, abs(alat - 0.42) + 0.3 * (f3(sp * 4.0 + 9.0) - 0.5)) * smoothstep(0.53, 0.6, cont);       /* subtropical deserts, inland */
    float fine = f3(sp * 26.0);
    vec3 forest = mix(vec3(0.05, 0.11, 0.04), vec3(0.11, 0.16, 0.06), fine), steppe = vec3(0.3, 0.27, 0.15), desert = mix(vec3(0.58, 0.44, 0.27), vec3(0.72, 0.58, 0.38), fine);
    vec3 lnd = mix(mix(forest, steppe, smoothstep(0.5, 0.8, alat) * 0.6), desert, dry);
    lnd = mix(lnd, vec3(0.2, 0.18, 0.15), mtn * 0.6); lnd = mix(lnd, vec3(0.8, 0.82, 0.86), mtn * mtn * smoothstep(0.62, 0.7, cont) * 0.5);
    vec3 sea = mix(vec3(0.008, 0.03, 0.09), vec3(0.02, 0.1, 0.15), shelf * shelf);
    vec3 ground = mix(sea, lnd, land); ground = mix(ground, vec3(0.86, 0.9, 0.95), ice);
    // weather: fronts and a cyclone spiralling round its eye, drifting faster than the ground turns
    vec3 csp = rotA(N, uPole, -uTime * uSpin * 1.6);
    vec3 ce = normalize(vec3(0.5, 0.3, 0.8)); float cd = length(csp - ce), cang = atan(dot(cross(ce, csp), uPole), dot(csp, ce));
    vec3 cw = csp + 0.35 * exp(-cd * 5.0) * vec3(sin(cang * 2.0 + cd * 18.0), 0.0, cos(cang * 2.0 + cd * 18.0));
    float cl = f5(cw * 3.4 + vec3(0.0, uTime * 0.01, 0.0) + 0.5 * vec3(f3(cw * 7.0), f3(cw * 7.0 + 3.0), 0.0));
    float cloud = smoothstep(0.52, 0.7, cl + 0.1 * cos(lat * 6.0)) * 0.92 * (1.0 - smoothstep(0.03, 0.0, cd) * 0.9);
    float cshadow = smoothstep(0.52, 0.7, f5((cw - L * 0.012) * 3.4 + vec3(0.0, uTime * 0.01, 0.0) + 0.5 * vec3(f3(cw * 7.0), f3(cw * 7.0 + 3.0), 0.0)));
    float day = smoothstep(-0.048, 0.15, dl);
    float cirrus = smoothstep(.51,.72,f3(cw*vec3(16.,49.,16.)+cl*2.))*smoothstep(.41,.6,cl);
    cloud += (1.-cloud)*cirrus*.36;
    ground += vec3(.006,.047,.054)*shelf*(1.-ice)*day;
    vec3 H = normalize(L + V); float wave = 0.85 + 0.3 * n3(sp * 90.0);
    float glint = (1.0 - land) * (1.0 - ice) * pow(max(dot(N, H), 0.0), 700.0 * wave) * 5.0 + (1.0 - land) * (1.0 - ice) * pow(max(dot(N, H), 0.0), 60.0) * 0.08;
    col = mix(ground * (1.0 - 0.57 * cshadow * (1.0 - cloud)), vec3(0.92), cloud) * max(dl, 0.0) * 1.15 + vec3(1.0, 0.9, 0.75) * glint * (1.0 - cloud) * day;
    float city = land * (1.0 - ice) * (1.0 - mtn) * step(0.8, n3(sp * 150.0)) * smoothstep(0.55, 0.72, f3(sp * 18.0)) * (1.0 - day) * (1.0 - cloud * 0.85);
    col += bbody(2700.0) * city * 0.45;                                                       /* the lights of the night side */
    /* the air seen through: blue haze thickening toward the limb on the day side, warm at the terminator */
    float air = pow(max(0.,1.0 - nv), 2.2);
    col += vec3(.036,.17,.48)*pow(max(0.,1.-nv),5.)*smoothstep(-.21,.32,dl);
    col += vec3(.22,.061,.013)*exp(-abs(dl)*23.)*(.17+.55*cloud);
    col = mix(col, vec3(0.32, 0.55, 1.0) * max(dl + 0.15, 0.0) * 0.75, air * smoothstep(-0.2, 0.25, dl) * 0.85);
    col += vec3(1.0, 0.42, 0.15) * exp(-((dl / 0.07) * (dl / 0.07))) * air * 0.35;
  } else if (uType < 3.5) {                            // airless moon
    /* craters of every size: a bowl with a raised rim, at random places, few large and many small; the light picks
       out their relief (bump from the height field), so the rims catch the sun and the bowls hold shadow */
    float hgt = crater(sp * 3.0, 0.35) * 1.0 + crater(sp * 8.0, 0.5) * 0.45 + crater(sp * 20.0, 0.6) * 0.2;
    float mare = smoothstep(0.5, 0.62, f3(sp * 2.0));
    vec3 dpx = dFdx(vW), dpy = dFdy(vW), r1 = cross(dpy, N), r2 = cross(N, dpx); float det = dot(dpx, r1);
    vec3 grd = sign(det) * (dFdx(hgt) * r1 + dFdy(hgt) * r2), Nb = normalize(abs(det) * N - grd * uR * 0.04);
    vec3 alb = vec3(0.45, 0.44, 0.42) * (1.0 - 0.45 * mare) * (0.8 + 0.3 * f3(sp * 20.0)) * (1.0 + 0.25 * clamp(hgt, -0.5, 0.6));
    col = alb * max(dot(Nb, L), 0.0) * smoothstep(-0.02, 0.05, dl) * 1.25;                    /* no air: a hard terminator */
  } else {                                             // rust desert world
    float dk = smoothstep(0.45, 0.65, f5(sp * 2.5));
    /* old cratered highlands, a great rift canyon with branching side canyons, wind-streaked plains */
    float hgt = crater(sp * 4.0, 0.22) * 0.6 + crater(sp * 11.0, 0.3) * 0.22;
    float cv = n3(sp * vec3(1.0, 3.5, 1.0) + 4.0) + 0.06 * f3(sp * 6.0), rift = smoothstep(0.045, 0.012, abs(cv - 0.5)) * smoothstep(0.6, 0.25, abs(lat + 0.15));
    float side = 0.0;
    hgt -= rift * 1.0;
    vec3 dpx = dFdx(vW), dpy = dFdy(vW), r1 = cross(dpy, N), r2 = cross(N, dpx); float det = dot(dpx, r1);
    vec3 grd = sign(det) * (dFdx(hgt) * r1 + dFdy(hgt) * r2), Nb = normalize(abs(det) * N - grd * uR * 0.018);
    vec3 alb = mix(vec3(0.72, 0.36, 0.18), vec3(0.32, 0.16, 0.1), dk) * (0.85 + 0.3 * f3(sp * 24.0));
    alb = mix(alb, vec3(0.38, 0.2, 0.12), (rift + side * 0.5) * 0.6);
    alb = mix(alb, vec3(0.92, 0.9, 0.88), smoothstep(1.2, 1.3, abs(lat) + 0.1 * f3(sp * 8.0)));
    col = alb * smoothstep(-0.03, 0.25, dl) * max(dot(Nb, L) * 0.8 + 0.2, 0.0) + vec3(0.9, 0.55, 0.45) * rim * smoothstep(-0.02, 0.5, dl) * 0.3;
  }
  col *= 0.3 + 0.7 * min(uWake, 1.0); col += vec3(0.55, 0.75, 1.0) * rim * max(uWake - 1.0, 0.0) * 1.2;   /* a program: a section playing wakes its world; leading, its air glows */
  gl_FragColor = vec4(col, 1.0); }` }));
  m.frustumCulled = false; m.renderOrder = -8.5; stage.world.add(m); m.userData.U = U;
  const air = { 1: [[0.35, 0.62, 1.0], 0.022], 2: [[0.3, 0.55, 1.0], 0.016], 4: [[0.95, 0.6, 0.45], 0.008] }[type];
  if (air) m.add(atmosphereShell(U, R, air[0], air[1]));
  return m;
}
// the air beyond a planet's limb, against space: light scattered along a ray that passes above the surface, falling
// off with the height of its closest approach; only where that air is sunlit, brighter looking toward the sun
function atmosphereShell(U, R, rgb, Hf) {
  const AU = { ...U, uAirC: { value: new THREE.Vector3(...rgb) }, uH: { value: R * Hf } };
  const m = new THREE.Mesh(new THREE.SphereGeometry(R * (1 + Hf * 7), 96, 48), new THREE.ShaderMaterial({ uniforms: AU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: WORLD_VERT,
    fragmentShader: /* glsl */`uniform vec3 uCam, uC, uSun, uAirC; uniform float uR, uH, uWake; varying vec3 vW;
void main() { vec3 rd = normalize(vW - uCam); float tca = dot(uC - uCam, rd); vec3 cp = uCam + rd * tca; float p = length(cp - uC);
  vec3 n = normalize(cp - uC); float sl = dot(n, uSun);
  float h = (p - uR) / uH, I = p > uR ? exp(-h) : exp((p - uR) / (uH * 0.6));               /* inside the disc it fades into the surface's own haze */
  float lit = smoothstep(-0.3, 0.35, sl), fwd = 1.0 + 2.5 * pow(max(dot(rd, uSun), 0.0), 6.0);
  vec3 col = uAirC * I * lit * fwd * 0.42 + vec3(1.0, 0.45, 0.2) * I * exp(-((sl / 0.12) * (sl / 0.12))) * 0.1;   /* sunset-red where the limb meets the night */
  col *= 0.3 + 0.7 * min(uWake, 1.0);
  gl_FragColor = vec4(col, 1.0); }` }));
  m.renderOrder = -8.45; m.frustumCulled = false; return m;
}
// an asteroid: a lumpy, elongated body with a few craters pressed into it
function asteroidGeometry(seed) {
  const g = new THREE.SphereGeometry(1, 56, 36), p = g.attributes.position, r = rng(seed), o = [r() * 50, r() * 50, r() * 50];   /* indexed: smooth normals, no facets */
  const sx = 0.7 + 0.6 * r(), sy = 0.55 + 0.4 * r(), sz = 0.8 + 0.5 * r();
  const cr = []; for (let k = 0; k < 7; k++) { const v = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize(); cr.push([v, 0.15 + 0.3 * r()]); }
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.set(p.getX(i), p.getY(i), p.getZ(i));
    let k = 0.75 + 0.5 * fbm(v.x * 1.6 + o[0] + v.y, v.z * 1.6 + o[1] + v.y * 0.7) + 0.12 * fbm(v.x * 5 + o[2], v.z * 5 + v.y * 5);
    for (const [c, rad] of cr) { const d = v.distanceTo(c); if (d < rad) { const t = d / rad; k -= 0.12 * rad * (1 - t * t) - 0.05 * rad * Math.exp(-((t - 1) ** 2) / 0.02); } }
    p.setXYZ(i, v.x * sx * k, v.y * sy * k, v.z * sz * k); }
  g.computeVertexNormals(); return g;
}
// a plain star field at infinity: few bright stars, many faint, each the colour of its temperature
function starField(stage, N, seed, minY = -0.05) {
  const r = rng(seed), aS = new Float32Array(N * 4), aT = new Float32Array(N);
  for (let i = 0; i < N; i++) { let z; do z = r() * 2 - 1; while (z < minY); const ph = r() * 6.2832, s = Math.sqrt(1 - z * z);
    aS.set([s * Math.cos(ph), z, s * Math.sin(ph), 0.12 + 0.88 * Math.pow(r(), 6)], i * 4); aT[i] = 2800 + 9000 * Math.pow(r(), 1.8); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aS', new THREE.BufferAttribute(aS, 4)); g.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
  const m = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uCam: stage.shared.uCam, uDim: { value: 1 } },
    vertexShader: /* glsl */`attribute vec4 aS; attribute float aT; uniform vec3 uCam; uniform float uDim; varying float vB; varying vec3 vC;
${BB_GLSL}
void main() { vB = aS.w * uDim * smoothstep(-0.02, 0.08, aS.y); vC = bbody(aT); gl_Position = projectionMatrix * viewMatrix * vec4(uCam + aS.xyz * 820.0, 1.0); gl_PointSize = clamp(1.0 + 1.8 * aS.w, 1.0, 3.0); }`,
    fragmentShader: /* glsl */`varying float vB; varying vec3 vC; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; if (vB < 0.01) discard; gl_FragColor = vec4(vC * vB * (1.0 - smoothstep(0.55, 1.0, d)) * 0.9, 1.0); }` }));
  m.frustumCulled = false; m.renderOrder = -9; stage.world.add(m); return m;
}

// ============================================================================================== 冰湖极光 Aurora Ice
// An arctic lake frozen clear, ringed by snow mountains, under the aurora. The ice is a mirror (the real
// reflection of the sky, the peaks and the curtains), with snow drifts and the cracks of old frosts frozen in;
// every strong hit cracks it again — a fracture front runs out from where the stage was and the new cracks
// stay. Pressure ridges of upthrust slabs cross the lake. The curtains of the aurora carry the 16 bands along
// their length: green oxygen light (557.7 nm) with a sharp lower edge, faint red oxygen (630 nm) above, a pink
// nitrogen fringe below when they flare. At the drop they surge overhead, and the rays seem to converge (corona).
class IceWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef;
    const fy = this.floorY = pathFloor(stage) - 3;
    this.rf = routeField(stage);
    this.lvU = { value: new Float32Array(16) };
    this.u = { uT: { value: 0 }, uFloor: { value: fy }, uLv: this.lvU, uAurL: { value: new THREE.Color(0, 0, 0) }, uHits: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -99, 0)) },
      uSurge: { value: 0 }, uFlare: { value: 0 }, uDim: { value: 1 }, uBg: { value: new THREE.Color(S.fog[0]) }, uWind: { value: 0.5 } };
    { const gp = new THREE.Vector3(-0.5, 0.45, 0.74).normalize(); this.stars = starSky(stage, 30000, 12, gp, { twinkle: true, gain: 1.4 });
      this.milky = milkyWay(stage, gp, new THREE.Vector3().crossVectors(gp, new THREE.Vector3(0, 1, 0)), { gain: 0.1, ground: true, airglow: false }); }
    this.meteors = new Meteors(stage, new THREE.Vector3(0.3, 0.75, -0.6), 61);
    this.buildIce(stage); this.buildRidges(stage); this.buildPeaks(stage); this.buildAuroraSky(stage);
    this.hitSlot = 0; this._lastHit = -99;
  }
  buildIce(stage) {
    this.mirror = new Mirror(0.5);
    const U = { ...stage.shared, ...this.u, ...this.mirror.u };
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, depthWrite: false, uniforms: U, fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}

uniform vec3 uCam, uAurL, uBg; uniform float uT, uTime, uWind; uniform vec4 uHits[8]; varying vec3 vW;
${NOISE}
${BB_GLSL}
${MIRROR_GLSL}
float edgeL(vec2 c, float w) { float e = c.y - c.x, aw = fwidth(e) * 1.3 + 1e-4; return (1.0 - smoothstep(w, w + aw, e)) * (1.0 - smoothstep(0.25, 0.6, aw * 6.0)); }
void main() {
  vec3 V = normalize(uCam - vW); float nv = clamp(V.y, 0.0, 1.0), d = length(uCam - vW);
  vec2 q = vW.xz;
  // snow: drifts combed into sastrugi, and a thin spindrift streaming across the ice with the wind (it moves)
  vec2 wd = normalize(vec2(0.8, 0.35)), wp = vec2(-wd.y, wd.x);
  float drift = fbm(q * 0.018) + 0.18 * fbm(vec2(dot(q, wd) * 0.05, dot(q, wp) * 0.6));
  float snow = smoothstep(0.66, 0.78, drift);
  float spin = smoothstep(0.5, 0.95, vnoise(vec2(dot(q, wd) * 0.3 - uTime * 2.4, dot(q, wp) * 1.4)) * (0.4 + 1.2 * vnoise(vec2(dot(q, wd) * 0.06 - uTime * 0.7, dot(q, wp) * 0.2) + 3.0))) * smoothstep(90.0, 12.0, d) * uWind;
  // clear lake ice, seen into: the view refracts into it (n = 1.31) and old fracture planes hang at three depths,
  // shifting against each other as the eye moves (parallax): the ice has thickness. White where they scatter light
  vec3 Rt = refract(-V, vec3(0.0, 1.0, 0.0), 1.0 / 1.31); vec2 slant = Rt.xz / max(-Rt.y, 0.25);
  float old = 0.0;
  if (d < 160.0) for (int k = 0; k < 3; k++) { float fk = float(k), dk = 0.25 + 0.7 * fk + 0.6 * fk * fk;
    vec2 qk = q + slant * dk; float sc = 0.11 / (1.0 + fk * 0.7);
    float e = edgeL(cells(qk * sc + fk * 7.3), 0.018 + 0.008 * fk) * (0.45 + 0.55 * vnoise(qk * 0.21 + fk)) * smoothstep(0.38, 0.62, vnoise(qk * 0.05 + fk * 5.0));   /* fragments of planes, not a net */
    old += e * exp(-dk * 0.45) * (0.6 + 0.4 * (1.0 - nv)); }
  old += edgeL(cells(q * 0.04), 0.01) * 0.16 * smoothstep(0.35, 0.65, vnoise(q * 0.02 + 3.0));   /* the long old cracks, broken off here and there */
  // ice stars: where a stone or a hole once broke the young ice, a handful of thin cracks radiate from a point,
  // a little below the surface (they shift against the surface as the eye moves); few and far between
  float star = 0.0;
  if (d < 70.0) { vec2 sq = (q + slant * 0.35) / 9.0, sid = floor(sq); float sh = hash(sid + 31.0);
    if (sh < 0.16) { vec2 c = sid + 0.35 + 0.3 * vec2(hash(sid + 7.0), hash(sid + 13.0)), pl = (sq - c) * 9.0; float r = length(pl), N = 5.0 + floor(hash(sid + 19.0) * 3.0);
      float u = atan(pl.y, pl.x) / 6.2832 * N + hash(sid + 23.0) + 0.15 * sin(r * 1.7 + sh * 40.0), da = (fract(u) - 0.5) / N * 6.2832;
      float armL = (1.8 + 1.4 * hash(vec2(floor(u), sh * 99.0))), dd = r * abs(sin(da)), aw = fwidth(dd) * 1.2 + 1e-4;
      star = (1.0 - smoothstep(0.012, 0.012 + aw, dd)) * smoothstep(armL, armL * 0.3, r) * (1.0 - smoothstep(0.3, 0.8, aw * 8.0)); } }
  old = max(old, star * 1.2);
  float fresh = 0.0, glow = 0.0;
  for (int i = 0; i < 8; i++) { float a = uT - uHits[i].z; if (a < 0.0) continue;
    float r = length(q - uHits[i].xy), R = min(a * 70.0, 12.0 + 40.0 * uHits[i].w);
    if (r > R) continue;
    float l = edgeL(cells(q * 0.07 + uHits[i].xy * 0.37 + (vec2(vnoise(q * 0.9), vnoise(q * 0.9 + 4.0)) - 0.5) * 0.25), 0.006) * (1.0 - smoothstep(R * 0.7, R, r) * step(a * 70.0, R + 1.0) * 0.0);
    float c = l;
    fresh = max(fresh, c * 0.14); glow = max(glow, c * exp(-max(a - r / 70.0, 0.0) * 1.6)); }
  float F = 0.018 + 0.982 * pow(1.0 - nv, 5.0);
  vec2 warp = (vec2(vnoise(q * 0.9), vnoise(q * 0.9 + 9.0)) - 0.5) * 0.002;
  float frost=smoothstep(.25,.78,vnoise(q*.74+vnoise(q*2.3)));
  warp+=.009*frost*(vec2(vnoise(q*4.),vnoise(q*3.7+4.))-.5);
  vec3 ref = mirrorAt(vW, warp, 0.002 + 0.005*frost + 0.003 * (1.0 - nv));
  ref *= (1.-.36*frost)/(1.+.41*max(ref.r,max(ref.g,ref.b)));
  vec3 lit = vec3(0.03, 0.04, 0.058) + uAurL * 0.3;                                                 // starlight and the aurora's light on white
  vec3 deep = mix(vec3(0.01, 0.06, 0.075), vec3(0.003, 0.015, 0.03), 1.0 - nv) + vec3(0.05, 0.3, 0.28) * uAurL * (0.5 + 0.5 * nv);   // turquoise: light that went into the ice and came back
  vec3 ice = deep + ref * mix(F, 1.0, 0.115) * 1.24;
  vec4 rimeNote=acousticAt(.016*length(vW.xz-uEmitter.xz));
  vec2 buried=q+normalize(uCam-vW).xz*.43;
  float inclusions=smoothstep(.71,.92,vnoise(buried*3.6+vnoise(q*.53)))*(1.-smoothstep(14.,66.,d));
  vec2 deepQ=q+normalize(uCam-vW).xz*.79;
  float deepFrost=smoothstep(.64,.89,vnoise(deepQ*1.9+vnoise(q*.42)));
  ice*=exp(-vec3(.39,.128,.064)*(.2+.45*deepFrost)*(1.-frost));
  float pathIce=(1.-exp(-.044*d))*(1.-smoothstep(65.,176.,d));
  ice+=vec3(.012,.063,.081)*pathIce*(.28+.72*deepFrost)*(1.-.67*frost);
  ice+=vec3(.026,.088,.103)*deepFrost*nv*(1.-smoothstep(18.,72.,d));
  ice+=vec3(.022,.09,.116)*inclusions*(.4+rimeNote.z)*(.3+.7*frost);
  float trapped=vnoise(q*1.8+vnoise(q*0.7));
  ice+=vec3(.01,.072,.088)*trapped*trapped*(.26+.74*nv);
  vec3 crackC = lit * 1.6 + vec3(0.5, 0.75, 0.8) * 0.03 + vec3(0.75, 0.9, 1.0) * glow * 0.7;
  crackC+=vec3(.08,.31,.39)*(.48*rimeNote.x+.62*rimeNote.w)*(.42+.58*trapped);
  ice=mix(ice,crackC,clamp(max(max(old*.55,fresh),glow),0.,1.)*(1.-snow));
  vec3 sn = lit * (0.85 + 0.3 * vnoise(q * 3.0));
  vec3 col = mix(ice, sn, max(snow, spin * 0.55));
  col = mix(col, uBg, smoothstep(250.0, 800.0, d));
  gl_FragColor = vec4(col, 1.0);
}` }));
    m.scale.set(1800, 1, 1800); m.frustumCulled = false; m.renderOrder = -7; stage.world.add(m); this.ice = m;
    this.mirror.hide = [m];
    for (const r of stage.ribbons || []) this.mirror.hide.push(r);
  }
  // pressure ridges: where two floes pushed together the ice broke into slabs and stood up on edge
  buildRidges(stage) {
    const r = rng(616), slabs = [], RF = this.rf;
    for (let k = 0; k < 30; k++) {
      let x = RF.x0 + r() * (RF.x1 - RF.x0), z = RF.z0 + r() * (RF.z1 - RF.z0), a = r() * 6.28;
      for (let s = 0; s < 120; s++) { a += (r() - 0.5) * 0.25; x += Math.cos(a) * 2.2; z += Math.sin(a) * 2.2;
        const d = RF.dist(x, z); if (d < 16 || d > 230) continue;
        const n = 1 + Math.floor(r() * 3);
        for (let j = 0; j < n; j++) slabs.push({ x: x + (r() - 0.5) * 3, z: z + (r() - 0.5) * 3, w: 1.5 + r() * 3.5, h: 0.6 + r() * (d < 40 ? 1.5 : 3.5), t: 0.25 + r() * 0.35, yaw: a + (r() - 0.5) * 1.2, tilt: (r() - 0.5) * 1.3 }); } }
    const N = slabs.length, M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler();
    // a broken slab of lake ice: a thick plate, its top edge snapped off unevenly, its faces flat (fracture planes)
    const g = new THREE.BoxGeometry(1, 1, 1, 3, 2, 1).toNonIndexed(); { const pp = g.attributes.position, rr = rng(9); const off = new Map();
      for (let i = 0; i < pp.count; i++) { const x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i), k = x.toFixed(3) + y.toFixed(3);
        if (!off.has(k)) off.set(k, [rr() - 0.5, rr() - 0.5]);
        const o = off.get(k), top = y > 0.4 ? 1 : 0; pp.setXYZ(i, x + o[0] * 0.12, y + (top ? o[1] * 0.55 : y > -0.1 ? o[1] * 0.18 : 0), z); }
      g.computeVertexNormals(); }
    const mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`varying vec3 vW, vN, vP; void main() { vP = position; vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix * instanceMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uAurL, uBg; varying vec3 vW, vN, vP;
${NOISE}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); float nv = abs(dot(N, V)), d = length(uCam - vW);
  float edge = clamp(length(fwidth(N)) * 3.0, 0.0, 1.0) * 0.6;                                       // where facets meet, the fracture scatters light
  float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  /* clear lake ice in section: blue-green body, and the winter's growth layers — bands of fine white bubbles
     frozen in parallel to the old surface — running across each slab */
  float lay = vP.y * 9.0 + 0.6 * vnoise(vP.xz * 3.0 + vW.xz), lb = fract(lay), lw = fwidth(lay) + 1e-4;
  float bub = smoothstep(0.5, 0.0, abs(lb - 0.5) * 2.0 - 0.75) * (0.4 + 0.6 * vnoise(vec2(lay * 0.7, vP.x * 30.0))) * (1.0 - smoothstep(0.3, 0.9, lw * 3.0));
  vec3 body = mix(vec3(0.012, 0.065, 0.085), vec3(0.002, 0.014, 0.026), nv) * (0.7 + 0.3 * vnoise(vW.xz * 0.8 + vW.y));   // thick ice: blue-green, darker looking straight through
  vec3 sky = vec3(0.05, 0.07, 0.1) + uAurL * 0.8;
  float cap = smoothstep(0.15, 0.45, vP.y) * smoothstep(0.35, 0.75, N.y);
  vec3 col = body + (vec3(0.03, 0.045, 0.06) + uAurL * 0.35) * bub * 0.5 + sky * F * 0.8 + (vec3(0.04, 0.055, 0.07) + uAurL * 0.3) * edge * 0.6;
  col = mix(col, vec3(0.055, 0.065, 0.085) + uAurL * 0.3, cap * 0.9);
  col = mix(col, uBg, smoothstep(220.0, 700.0, d));
  gl_FragColor = vec4(col, 1.0); }` }), N);
    for (let i = 0; i < N; i++) { const s = slabs[i]; E.set(s.tilt, s.yaw, (r() - 0.5) * 0.4, 'YXZ'); Q.setFromEuler(E);
      M.compose(new THREE.Vector3(s.x, this.floorY + s.h * 0.35, s.z), Q, new THREE.Vector3(s.w, s.h, s.t)); mesh.setMatrixAt(i, M); }
    mesh.frustumCulled = false; mesh.renderOrder = -4; stage.world.add(mesh); this.ridges = mesh;
  }
  // a ring of snow peaks round the horizon (far enough to stand still against the sky)
  buildPeaks(stage) {
    // a real range: ridged multifractal relief (sharp crests, branching spurs, couloirs between them) on a ~3 m grid,
    // under a massif envelope that rises and falls round the horizon
    const NA = 1440, NY = 84, pos = [], idx = [], R = 740;
    const ridged = (x, y) => { let s = 0, a = 0.55, f = 1, w = 1; for (let k = 0; k < 6; k++) { let n = 1 - Math.abs(2 * vnoise(x * f + k * 17.3, y * f - k * 9.1) - 1); n *= n; n *= w; w = Math.min(1, n * 2.2); s += n * a; f *= 2.07; a *= 0.44; } return s; };
    for (let i = 0; i <= NA; i++) { const ii = i % NA, a = ii / NA * 6.2832, ca = Math.cos(a), sa = Math.sin(a), arc = a * R;
      const mass = 55 + 190 * Math.pow(fbm(ii * 0.0175, 3.1), 2.0) * 1.9;                                       // how high this stretch of the range stands
      for (let j = 0; j <= NY; j++) { const t2 = j / NY * 2 - 1, env = Math.pow(Math.max(1 - t2 * t2, 0), 0.75);
        const wx = arc / 95 + 0.6 * fbm(arc / 300, t2 * 2), wy = t2 * 1.45 + 0.6 * fbm(arc / 260 + 5, t2 * 1.7);   // warped, so the ridges branch and bend
        const rel = ridged(wx, wy), y = mass * env * (0.28 + 1.05 * rel) - 40 * t2 * t2, rr = R + t2 * 130 + 20 * fbm(ii * 0.03, j * 0.15);
        pos.push(ca * rr, y, sa * rr); } }
    for (let i = 0; i < NA; i++) for (let j = 0; j < NY; j++) { const a = i * (NY + 1) + j, b = a + NY + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    { const n = g.attributes.normal; for (let j = 0; j <= NY; j++) { const a = j, b = NA * (NY + 1) + j;   // the ring closes on itself: share the normal across the seam
        const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b), l = Math.hypot(x, y, z) || 1; n.setXYZ(a, x / l, y / l, z / l); n.setXYZ(b, x / l, y / l, z / l); } }
    this.pkU = { ...stage.shared, ...this.u, uOff: { value: new THREE.Vector3() } };
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.pkU, side: THREE.DoubleSide,
      vertexShader: /* glsl */`uniform vec3 uOff; varying vec3 vW, vN, vL; void main() { vL = position; vN = normal; vec3 p = position + uOff; vW = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uAurL, uBg; varying vec3 vW, vN, vL;
${NOISE}
${NOISE3}
void main() { vec3 N = normalize(vN); if (dot(N, cameraPosition - vW) < 0.0) N = -N; float az = atan(vL.z, vL.x), steep = 1.0 - abs(N.y);
  float rock = smoothstep(0.58, 0.74, steep + 0.12 * (f3(vL * 0.06) - 0.5) + 0.12 * (f3(vL * 0.15) - 0.5));   // snow holds on the gentle slopes, rock shows on the steep (now the real relief's slope)
  float gul = smoothstep(0.62, 0.78, f3(vec3(vL.x, vL.y * 0.25, vL.z) * 0.08)) * smoothstep(0.3, 0.6, steep);   // ribs and couloirs down the faces
  vec3 snow = vec3(0.085, 0.1, 0.13) + uAurL * 0.45, stone = vec3(0.02, 0.022, 0.027) + uAurL * 0.08;
  float lit = max(dot(N, normalize(vec3(-0.3, 0.6, 0.7))), 0.0), sky = 0.5 + 0.5 * N.y;
  /* the rock is bedded: tilted strata, each bed a slightly different stone, ledges holding thin lines of snow */
  float bed = vL.y * 0.09 + vL.x * 0.007 + vL.z * 0.005 + 1.2 * f3(vL * 0.01), bf = fract(bed), bw = fwidth(bed) + 1e-4;
  float ledge = (1.0 - smoothstep(0.0, 0.1 + bw, bf)) * smoothstep(0.35, 0.6, f3(vL * 0.05)) * (1.0 - smoothstep(0.3, 0.8, bw * 4.0));
  vec3 stoneB = stone * (0.55 + 0.9 * hash(vec2(floor(bed), 3.0)));
  float rk = max(rock, gul * 0.6 * steep);
  vec3 col = mix(snow * (0.45 + 0.4 * sky + 0.45 * lit), stoneB * (0.7 + 0.6 * lit), rk);   // snow faces turned to the sky catch the aurora; rock stays dark
  col = mix(col, snow * (0.35 + 0.3 * lit), ledge * rk * 0.55);
  col = mix(col*vec3(1.15,1.36,1.48)+vec3(0.008,0.035,0.045)*sky, uBg * 1.4, 0.16);
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -8; stage.world.add(m); this.peaks = m;
  }
  // the aurora as a volume filling the sky. An auroral curtain is a thin vertical sheet of glowing air 100–300 km
  // up, standing along a line on the ground plan (the field line footprints). So the sky is ray-marched through
  // altitude: at each altitude the ray's plan position is tested against sheets that lie along the level lines of
  // a slowly warping field; folds travel along them, they curl and drift. Each sheet has a sharp bright lower border
  // (the electrons' stopping depth) and fades upward from green oxygen (557.7 nm) to red oxygen (630 nm); fine rays
  // run along it, racing and flickering. Perspective does the rest: overhead they converge (a corona), far away
  // they stack into arcs on the horizon. The 16 bands light the sky by azimuth
  buildAuroraSky(stage) {
    this.auU = { ...stage.shared, ...this.u, uHead: { value: 0 }, uLay: { value: new THREE.Vector3() }, uLayOn: { value: 0 }, uUnf: { value: new THREE.Vector3(0, 0, 0) } };
    const m = new THREE.Mesh(new THREE.SphereGeometry(828, 64, 32), new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.auU,
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uLay, uUnf; uniform float uTime, uLv[16], uFlare, uDim, uSurge, uEnergy, uLayOn, uHead; varying vec3 vD;
${NOISE}
float n2(vec2 p) { return vnoise(p) * 0.65 + vnoise(p * 2.1 + 3.7) * 0.35; }
float sheetAt(vec2 p, float t, float wx) { return p.x * 0.0015 + p.y * 0.0006 + 1.4 * wx + 0.22 * sin(p.y * 0.005 - t * 0.33) + 0.07 * sin(p.y * 0.019 - t * 1.25) + 0.03 * sin(p.x * 0.05 + t * 2.1); }
// the running integral of the train of sheets (one per unit of s), each a gaussian of width w normalised to 1
// the running integral of the train of sheets (one per unit of s), each a bell of width w normalised to 1
float sheetI(float s, float w) { return floor(s) + 0.5 * (1.0 + tanh(1.2 * (fract(s) - 0.5) / w)); }
// one curtain's light where the view ray meets it: plan position p, height fraction fi, curtain id
vec3 curtain(vec2 p, float fi, float id, float t, float da) {
  float along = p.y * 0.025 + p.x * 0.012;
  /* where one step spans many rays (a curtain seen edge-on, or far off), their mean stands in for them */
  float kA = clamp(da * 13.0 - 0.3, 0.0, 1.0), kB = clamp(da * 47.0 - 0.3, 0.0, 1.0);
  float rA = kA < 1.0 ? pow(vnoise(vec2(along * 13.0 + t * 2.2, id * 7.0 + t * 0.6)), 4.0) : 0.13, rB = kB < 1.0 ? pow(vnoise(vec2(along * 47.0 - t * 3.1, id * 3.0 + t * 1.1)), 7.0) : 0.07;
  float ray = 0.06 + 0.94 * (mix(rA, 0.13, kA) * 1.2 + mix(rB, 0.07, kB) * 0.9) * (0.7 + 0.6 * sin(along * 1.3 - t * 0.5 + id));   /* fine, distinct rays: broad ones and needle-thin ones racing the other way */
  float base = 0.1 + 0.05 * sin(along * 0.4 + t * 0.05 + id * 3.0);
  float above = fi - base;
  float prof = smoothstep(0.0, 0.012, above) * (exp(-above * 3.2) + 1.3 * exp(-above * 30.0));          /* a hard, bright lower hem */
  vec3 c = mix(vec3(0.16, 1.0, 0.46), vec3(0.8, 0.14, 0.3), smoothstep(0.3, 0.85, fi));
  c = mix(c, vec3(0.95, 0.32, 0.75), uFlare * exp(-max(above, 0.0) / 0.04) * 0.8);
  if (uLayOn > 0.5) { float lo = 1.0 - smoothstep(0.12, 0.3, fi), hi = smoothstep(0.55, 0.75, fi), mid = 1.0 - lo - hi;
    c = mix(c, vec3(0.75, 0.12, 0.22), lo * 0.85);
    prof *= (uLay.x * lo * 1.5 + uLay.y * mid * 1.1 + uLay.z * hi * (0.4 + 1.6 * pow(vnoise(vec2(along * 3.0, t * 2.5 + id)), 3.0)) * 1.6); }   /* each layer keeps the curtain's sharp form; only its brightness follows its voice */
  return c * ray * prof; }
void main() {
  vec3 rd = normalize(vD); if (rd.y < 0.012) discard;
  float az = atan(rd.z, rd.x), bf = (az / 6.2832 + 0.5) * 16.0; int b0 = int(floor(bf)); float l0 = 0.0, l1 = 0.0;
  for (int i = 0; i < 16; i++) { if (i == b0) l0 = uLv[i]; if (i == b0 + 1 || (b0 == 15 && i == 0)) l1 = uLv[i]; }
  float lv = mix(l0, l1, smoothstep(0.0, 1.0, fract(bf)));
  float t = uTime, jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 acc = vec3(0.0);
  // the large-scale warp of the sheets, taken once where the ray crosses mid-height (it changes slowly along a ray)
  vec2 pm = uCam.xz * 0.25 + rd.xz * (170.0 / rd.y);
  vec2 w = vec2(n2(pm * 0.0011 + vec2(t * 0.012, 0.0)), n2(pm * 0.0011 + vec2(5.2, t * 0.01)));
  float wid = 0.032 + 0.018 * w.y, W = 28.0 / 16.0 * 1.35;
  /* the sheets are thin, so instead of sampling them at fixed heights (which stripes them), the march finds where the
     ray crosses each sheet's mid-plane between two steps and shades the curtain at exactly that point, weighted by
     the path length through it. Where the ray runs along a sheet (crossing slowly) it is sampled as a volume */
  float fiP = (jit - 1.0) / 16.0; vec2 pP = uCam.xz * 0.25 + rd.xz * ((90.0 + 260.0 * fiP * abs(fiP)) / rd.y); float sP = sheetAt(pP, t, w.x), dP = (90.0 + 260.0 * fiP * abs(fiP)) / rd.y;
  for (int i = 0; i < 16; i++) {
    float fi = (float(i) + jit) / 16.0, h = 90.0 + 260.0 * fi * fi;
    float dist = h / rd.y; if (dist > 5200.0) break;
    vec2 p = uCam.xz * 0.25 + rd.xz * dist;
    float s = sheetAt(p, t, w.x), ds = s - sP;
    /* the sheets' mean density over this stretch of ray (exact, from the running integral: no stepping), shaded where
       the ray crosses a sheet's mid-plane if it does in this stretch, else at the stretch's middle */
    float lo = min(sP, s), hi = max(sP, s), f = fract(s) - 0.5;
    float dens = abs(ds) < wid * 0.05 ? exp(-f * f / (wid * wid)) : (sheetI(hi, wid) - sheetI(lo, wid)) / abs(ds) * wid * 1.7725;
    if (abs(ds) > 0.5) {                                                         /* far off: many sheets per stretch, every ray averaged — only the mean light */
      float fm = 0.5 * (fi + fiP), am = fm - 0.1; acc += mix(vec3(0.16, 1.0, 0.46), vec3(0.8, 0.14, 0.3), smoothstep(0.3, 0.85, fm)) * 0.27 * smoothstep(0.0, 0.012, am) * (exp(-am * 3.2) + 1.3 * exp(-am * 30.0)) * dens * W; }
    else if (dens > 0.01) {
      float k0 = ceil(lo - 0.5), k1 = floor(hi - 0.5), n = k1 - k0 + 1.0, u, kc;
      if (n > 0.5) { kc = floor(0.5 * (k0 + k1) + 0.5); u = (kc + 0.5 - sP) / ds; } else { kc = floor(0.5 * (s + sP)); u = 0.5; }
      float dc = mix(dP, dist, u), da = max(abs(dot(p - pP, vec2(0.012, 0.025))) * min(1.0, wid * 1.7725 / max(abs(ds), 1e-4)) + smoothstep(0.2, 0.5, abs(ds)) * 0.2, dc * 2.2e-5);   /* the stretch of curtain the ray passes through, or a pixel's footprint: rays finer are averaged */
      acc += curtain(mix(pP, p, u), mix(fiP, fi, u), kc, t, da) * dens * W; }
    sP = s; pP = p; fiP = fi; dP = dist;
  }
  float I = (uLayOn > 0.5 ? 0.62 : 0.05 + 0.7 * pow(lv, 1.2) + 0.6 * uFlare) * uDim * smoothstep(0.012, 0.09, rd.y) * mix(1.0, 1.0 + 1.6 * rd.y, uSurge);
  vec3 o = acc * I * 0.2;
  // 高潮奇观: the whole aurora unrolls. A front rises from the horizon ahead, over the zenith and down behind (uUnf.x is
  // its angle along that great circle); behind it the sky is filled and bright, ahead of it still dark, and on it a
  // rolling hem of fine rays, white-green, the brightest light of the night
  if (uUnf.y > 0.001) { vec2 hd = vec2(cos(uHead), sin(uHead)); float psi = atan(rd.y, dot(rd.xz, hd)), sd = dot(rd.xz, vec2(-hd.y, hd.x));
    float x = psi - uUnf.x, behind = 1.0 - smoothstep(-0.05, 0.06, x), ahead = smoothstep(0.0, 0.25, x);
    float hemR = pow(vnoise(vec2(sd * 46.0 + uTime * 1.4, uTime * 0.7)), 3.0) * 0.8 + pow(vnoise(vec2(sd * 140.0 - uTime * 2.3, 3.0)), 6.0) * 1.4;
    float hx = (x + 0.012) / 0.03, hem = exp(-hx * hx);
    float tail = exp(-max(-x, 0.0) / 0.22) * behind;                                                        /* the rays drawn out behind the hem */
    o *= mix(1.0, 1.0 + 1.5 * uUnf.y, behind) * mix(1.0, 1.0 - 0.85 * uUnf.z, ahead);
    o += (vec3(0.55, 1.0, 0.7) * hem * (0.35 + hemR) + vec3(0.18, 0.95, 0.45) * tail * hemR * 0.35) * uUnf.z * 0.22 * smoothstep(0.012, 0.06, rd.y) * uDim; }
  if (any(isnan(o))) o = vec3(0.0);
  gl_FragColor = vec4(min(o, vec3(3.0)), 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -8.6; stage.world.add(m); this.aurora = m; m.visible = false;
    // the march is costly and the aurora is soft and far behind everything, so it is drawn at half resolution
    // into its own target before the frame and laid into the sky from there (the mirror draws it directly)
    this.auScene = new THREE.Scene(); this.auMesh = new THREE.Mesh(m.geometry, m.material); this.auMesh.frustumCulled = false; this.auScene.add(this.auMesh);
    this.auRT = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
    const c = new THREE.Mesh(m.geometry, new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { ...stage.shared, tAu: { value: this.auRT.texture } },
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec4 vC; void main() { gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); vC = gl_Position; }`,
      fragmentShader: /* glsl */`uniform sampler2D tAu; varying vec4 vC; void main() { gl_FragColor = vec4(texture2D(tAu, vC.xy / vC.w * 0.5 + 0.5).rgb, 1.0); }` }));
    c.frustumCulled = false; c.renderOrder = -8.6; stage.world.add(c); this.auComp = c;
  }
  // the aurora, as it really moves: seven curtains, each three thin sheets deep (so it has body), hanging along
  // the magnetic field. Folds travel along them at different speeds and curl; the fine rays race sideways and
  // flicker; brightness surges run along the arcs; the rays stretch upward where the band is loud. Oxygen green
  // (557.7 nm) with a sharp lower edge, red oxygen (630 nm) high up, a pink nitrogen fringe below when it flares
  buildAurora(stage) {
    const C = 5, LY = 3, NS = 420, pos = [], aU = [], idx = [];
    let v = 0;
    for (let c = 0; c < C; c++) for (let l = 0; l < LY; l++) { for (let i = 0; i <= NS; i++) { const u = i / NS; for (let e = 0; e < 2; e++) { pos.push(0, 0, 0); aU.push(u, e, c, l); }
        if (i < NS) { const a = v + i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } } v += (NS + 1) * 2; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 4)); g.setIndex(idx);
    this.auU = { ...stage.shared, ...this.u, uHead: { value: 0 } };
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.auU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec4 aU; uniform vec3 uCam; uniform float uTime, uSurge, uHead, uEnergy, uLv[16]; varying vec2 vQ; varying float vC, vLv, vL;
${NOISE}
void main() { float u = aU.x, c = aU.z, ly = aU.w; vQ = vec2(u, aU.y); vC = c; vL = ly;
  float bf = u * 15.0; int b0 = int(floor(bf)); float l0 = 0.0, l1 = 0.0; for (int i = 0; i < 16; i++) { if (i == b0) l0 = uLv[i]; if (i == b0 + 1) l1 = uLv[i]; }
  float lv = mix(l0, l1, smoothstep(0.0, 1.0, fract(bf))); vLv = lv;
  float ang = uHead + (c - 2.0) * 0.55 + (u - 0.5) * 2.3;
  float dist = mix(360.0 + 70.0 * c, 120.0 + 28.0 * c, uSurge) + ly * 8.0;
  float t = uTime;
  float fold = 36.0 * sin(u * 6.5 + c * 1.7 + t * 0.22) + (14.0 + 26.0 * uEnergy) * sin(u * 21.0 - t * (1.0 + 0.25 * c)) + 7.0 * sin(u * 57.0 + t * 2.4 + c)
             + 30.0 * (vnoise(vec2(u * 3.0 + t * 0.09, c * 7.0)) - 0.5);
  float curl = 26.0 * exp(-(((fract(u * 1.3 + t * 0.03 + c * 0.37) - 0.5) / 0.08) * ((fract(u * 1.3 + t * 0.03 + c * 0.37) - 0.5) / 0.08)));             /* an S-fold wandering along the arc */
  vec3 dir = vec3(cos(ang), 0.0, sin(ang)), side = vec3(-dir.z, 0.0, dir.x);
  vec3 p = uCam + dir * (dist + fold) + side * (fold * 0.35 + curl);
  float bottom = 125.0 + 30.0 * sin(u * 5.0 + t * 0.2 + c) + 12.0 * sin(u * 17.0 - t * 0.7) + 25.0 * c;
  float tall = (150.0 + 110.0 * vnoise(vec2(u * 4.0 + t * 0.12, c)) ) * (0.75 + 0.7 * lv);
  p.y = uCam.y + (bottom + tall * aU.y) * mix(1.0, 0.8, uSurge);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`uniform float uTime, uFlare, uDim; varying vec2 vQ; varying float vC, vLv, vL;
${NOISE}
void main() { float u = vQ.x, h = vQ.y, t = uTime;
  float rx = u * 1100.0 + vC * 31.0 + vL * 13.0 + t * (18.0 + 30.0 * vLv), rw = fwidth(rx) + 1e-4;
  float r1 = vnoise(vec2(rx, t * 1.3 + vC + h * 1.5)), r2 = vnoise(vec2(rx * 0.37 + 5.0, t * 0.6 + vC));
  float rays = mix(0.08 + 0.92 * pow(r1, 3.5) * (0.4 + 1.2 * r2), 0.35, smoothstep(0.6, 2.0, rw));           /* fine rays racing sideways, flickering */
  float surge = 0.55 + 0.45 * pow(0.5 + 0.5 * sin(u * 13.0 - t * 2.6 + vC * 1.9), 3.0);               /* brightness running along the arc */
  float lower = smoothstep(0.0, 0.025, h) * (exp(-h * 3.0) + 0.6 * exp(-h * 18.0));   /* the bright, sharp lower border */
  vec3 green = vec3(0.22, 1.0, 0.5), red = vec3(0.85, 0.14, 0.24), pink = vec3(0.95, 0.3, 0.7);
  vec3 col = green * lower + red * 0.28 * smoothstep(0.35, 0.8, h) * (1.0 - smoothstep(0.85, 1.0, h)) + pink * uFlare * exp(-h / 0.03) * 0.9;
  float I = (0.03 + 0.55 * pow(vLv, 1.3) + 0.5 * uFlare) * rays * surge * smoothstep(0.0, 0.05, u) * smoothstep(1.0, 0.95, u) * uDim;
  vec3 o = col * I * 0.16; if (any(isnan(o)) || any(isinf(o))) o = vec3(0.0);
  gl_FragColor = vec4(min(o, vec3(4.0)), 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -8.6; stage.world.add(m); this.aurora = m;   // drawn before the mountains: it is ~100 km away, behind them
  }
  update(t, dt, fr) {
    const st = this.stage, F = features(st, t), en = st.energy, U = this.u, rel = st.release || 0, ch = st.charge || 0;
    const lv = this.lvU.value; let sum = 0;
    for (let b = 0; b < 16; b++) { const tgt = Math.min(1, Math.max(F.spec[b] * (0.5 + 0.7 * en), 0.8 * rel)); lv[b] += (tgt - lv[b]) * (1 - Math.exp(-dt * (tgt > lv[b] ? 6 : 1.5))); sum += lv[b]; }
    U.uT.value = t; U.uDim.value = 1 - 0.8 * ch;
    // the drop: a substorm — the curtains flare and surge overhead, then slowly settle back
    const dl = lastDrop(st, t), age = dl ? t - dl.t : 99, big = dl && dl.moment ? 1 : 0.6;
    U.uFlare.value = age < 12 ? big * Math.exp(-age / 4) : 0;
    const surgeT = age < 20 ? big * ss(0, 1.5, age) * (1 - ss(8, 20, age)) : 0; U.uSurge.value += (surgeT - U.uSurge.value) * (1 - Math.exp(-dt * 1.2));
    U.uAurL.value.setRGB(0.05, 0.22, 0.12).multiplyScalar(Math.min(0.22, (0.05 + 0.015 * sum) * U.uDim.value * (1 + 0.8 * U.uFlare.value)));
    if (t < (this._pt ?? 0) - 0.5) { for (const h of U.uHits.value) h.z = -99; this._lastHit = -99; }
    this._pt = t;
    if (F.hitT > this._lastHit && t - F.hitT < 0.25) { this._lastHit = F.hitT;
      if (F.hitA > 0.45 && F.hitT - (this._lastCrack ?? -99) > 0.5) { this._lastCrack = F.hitT; const p = st.frameAt(F.hitT).p; U.uHits.value[this.hitSlot++ % 8].set(p.x, p.z, F.hitT, F.hitA); } }
    const cam = st.camera.position;
    this.ice.position.set(cam.x, this.floorY, cam.z); this.mirror.y = this.floorY;
    this.pkU.uOff.value.set(cam.x, this.floorY - 6, cam.z);
    // the curtains sit where the camera looks, a little to the side, turning slowly
    const fw = new THREE.Vector3(0, 0, -1).applyQuaternion(st.camera.quaternion); const hd = Math.atan2(fw.z, fw.x);
    if (this._hd == null) this._hd = hd; let dd = hd - this._hd; dd = Math.atan2(Math.sin(dd), Math.cos(dd)); this._hd += dd * (1 - Math.exp(-dt * 0.08));
    this.auU.uHead.value = this._hd;
    { const a = momentAge(st, t), V = this.auU.uUnf.value;                     // the unfurl: ~4.5 s from the horizon ahead over the top, then it stays full and slowly settles
      if (a == null || a < -0.2 || a > 16) V.set(0, 0, 0);
      else { const e = Math.min(1, Math.max(0, a / 4.5)), f = 1 - Math.pow(1 - e, 1.6); V.set(-0.08 + 3.3 * f, ss01(-0.2, 0.4, a) * (1 - ss01(7, 16, a)), ss01(-0.2, 0.2, a) * (1 - ss01(3.8, 5.2, a))); } }
    { const P = st.prog && st.prog.update(t), on = P && P.prog.id === 'ambient'; this.auU.uLayOn.value = on ? 1 : 0;
      if (on) { const L = i => Math.min(1.2, P.lv[i] * 1.1 + P.on[i] * 0.4); this._lay = this._lay || new THREE.Vector3(); this._lay.lerp(new THREE.Vector3(L(0), L(1), L(2)), 1 - Math.exp(-dt * 2)); this.auU.uLay.value.copy(this._lay); } }
    this.stars.material.uniforms.uDim.value = 1 - 0.3 * U.uFlare.value;
    U.uWind.value += (Math.min(1, 0.35 + 0.5 * F.high + 0.4 * en) - U.uWind.value) * (1 - Math.exp(-dt * 1.5));
    this.meteors.update(t, F, 3.0);
  }
}
IceWorld.prototype.preRender = function (r, sc, cam) {
  this.aurora.visible = true; this.auComp.visible = false; this.mirror.render(r, sc, cam); this.aurora.visible = false; this.auComp.visible = true;
  const sz = r.getDrawingBufferSize(this._dbs || (this._dbs = new THREE.Vector2())), w = Math.max(2, Math.round(sz.x * 0.5)), h = Math.max(2, Math.round(sz.y * 0.5));
  if (this.auRT.width !== w || this.auRT.height !== h) this.auRT.setSize(w, h);
  const prev = r.getRenderTarget(), cc = r.getClearColor(this._cc || (this._cc = new THREE.Color())), ca = r.getClearAlpha();
  r.setRenderTarget(this.auRT); r.setClearColor(0x000000, 0); r.clear(); r.render(this.auScene, cam); r.setRenderTarget(prev); r.setClearColor(cc, ca);
};

// ============================================================================================== 沙丘天文台 Dune Array
// A sand sea at night under the Milky Way. The dunes are built the way wind builds them: long gentle windward
// (stoss) slopes and short lee slip faces standing at sand's angle of repose (34°, so a dune H high has a slip
// face H / tan 34° long); wind ripples comb the stoss slopes and creep downwind with the bass; when the treble
// and loudness are high, sand streams off the crests. Along the route stands an array of radio dishes (one per
// band), all slewing together, at a real slew rate, to point where the melody is: elevation from the pitch.
// At the drop the slip faces avalanche (grain flows run down them) and the array snaps to a new source.
class DuneWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef, A = stage.A, F = stage.path.frames;
    this.baseY = pathFloor(stage) - 4; this.rf = routeField(stage, 620, 5, 300);
    this.wind = new THREE.Vector2(Math.cos(0.7), Math.sin(0.7));
    this.lvU = { value: new Float32Array(16) };
    this.u = { uT: { value: 0 }, uMig: { value: 0 }, uWind: { value: 0 }, uAval: { value: -99 }, uAvP: { value: new THREE.Vector3() }, uLv: this.lvU, uWd: { value: this.wind }, uBg: { value: new THREE.Color(S.fog[0]) }, uMW: { value: 1 }, uKey: { value: new THREE.Vector3(0, 0.25, 1) } };
    // pitch, held where unreliable and normalised to this song's range (as the route does)
    const lp = A.pitch.map(p => Math.log2(Math.max(p, 40))), rel = []; for (let f = 0; f < A.nFrames; f++) if (A.pitchReliable[f]) rel.push(lp[f]); rel.sort((a, b) => a - b);
    const p5 = rel.length ? rel[Math.floor(rel.length * 0.05)] : 7, p95 = rel.length ? rel[Math.floor(rel.length * 0.95)] : 9; let last = 0.5;
    this.pitch = new Float32Array(A.nFrames); for (let f = 0; f < A.nFrames; f++) { if (A.pitchReliable[f]) last = Math.min(1, Math.max(0, (lp[f] - p5) / (p95 - p5 + 1e-6))); this.pitch[f] = last; }
    this.placeDishes(stage);
    this._noPads = true; for (const D of this.dishes) { let m = 1e9; for (let k = 0; k < 12; k++) { const a = k * 0.5236; m = Math.min(m, this.height(D.x + Math.cos(a) * 14, D.z + Math.sin(a) * 14)); } D.hy = Math.min(m, this.height(D.x, D.z)); } this._noPads = false;
    this.buildTerrain(stage);
    { const gp = new THREE.Vector3(0.5, 0.58, -0.64).normalize(), gc = new THREE.Vector3().crossVectors(gp, new THREE.Vector3(0, 1, 0)).normalize().applyAxisAngle(gp, -0.45);   // the band arches high across the sky, the centre at mid-height
      this.milky = milkyWay(stage, gp, gc, { gain: 0.8, ground: true, airglow: true, resolved: 480000, starGain: 1.25 }); this.stars = starSky(stage, 85000, 77, gp, { twinkle: true, gain: 1.6 });
      const core = gc.clone(); if (core.y < 0.12) { core.y = 0.12; } this.u.uKey.value.copy(core.normalize());   // the sand's key light: the bright core of the galaxy
      this.zodi = zodiacalLight(stage, gp); this.clouds = magellanic(stage, gp); }
    this.meteors = new Meteors(stage, new THREE.Vector3(-0.4, 0.7, 0.55), 88);
    // the moment: a meteor storm, its radiant low ahead over the route, so the meteors stream up over the array toward the eye
    if (stage.moment) { const fm = stage.frameAt(stage.moment.t + 4), rd = fm.tan.clone().setY(0).normalize().multiplyScalar(0.94).add(new THREE.Vector3(0, 0.34, 0));
      this.storm = new Meteors(stage, rd, 89, { n: 64, base: false }); this.storm.maxAng = 0.75; this.storm.storm = { t0: stage.moment.t + 0.2, dur: 10, rate: 40 }; }
    this.buildDishes(stage);
  }
  placeDishes(stage) {
    const F = stage.path.frames, n = F.length, r = rng(808); this.dishes = [];
    const L = []; let acc = 0; for (let i = 1; i < n; i++) { acc += F[i].p.distanceTo(F[i - 1].p); L.push(acc); }
    const step = Math.max(16, acc / 22);
    for (let s = 30, k = 0; s < acc && this.dishes.length < 24; s += step, k++) { const i = L.findIndex(v => v >= s); if (i < 0) break;
      const fr = F[i], bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).setY(0).normalize();
      for (const side of (k % 2 ? [1, -1] : [-1, 1])) {
        for (const off of [70, 100, 135, 175, 220]) { const p = fr.p.clone().addScaledVector(bin, side * (off + r() * 10));
          if (this.rf.dist(p.x, p.z) < 48 || this.dishes.some(D => (D.x - p.x) ** 2 + (D.z - p.z) ** 2 < 46 * 46)) continue;
          this.dishes.push({ x: p.x, z: p.z, band: this.dishes.length % 16, az: 0, el: 1.2 }); break; } } }
  }
  height(x, z) {
    const d = this.rf.dist(x, z), w = this.wind, s = x * w.x + z * w.y, n = -x * w.y + z * w.x;
    const H = 5 + 7 * fbm(x * 0.004 + 3, z * 0.004), lam = 95, Lee = H / Math.tan(34 * Math.PI / 180), Ls = lam - Lee;
    const ph = s / lam + 0.22 * Math.sin(n / 160 + fbm(x * 0.003, z * 0.003) * 4) + 0.35 * fbm(x * 0.006, z * 0.006);
    const xx = (ph - Math.floor(ph)) * lam;
    let y = xx < Ls ? H * (1 - Math.pow(1 - xx / Ls, 1.7)) : H * (1 - (xx - Ls) / Lee);
    y += 14 * fbm(x * 0.0025 + 9, z * 0.0025) + 2.5 * vnoise(x * 0.03, z * 0.03);
    { const s2 = x * 0.82 + z * 0.57, n2 = -x * 0.57 + z * 0.82, ph2 = s2 / 26 + 0.3 * Math.sin(n2 / 40) + 0.4 * fbm(x * 0.02, z * 0.02), f2 = ph2 - Math.floor(ph2);   // smaller dunes riding on the big ones, oblique to them
      y += (0.6 + 0.9 * fbm(x * 0.008 + 5, z * 0.008)) * (f2 < 0.75 ? Math.pow(f2 / 0.75, 1.5) : (1 - f2) / 0.25) * ss(0.2, 0.9, y / Math.max(H, 1)); }
    let h = this.baseY + y * ss(22, 60, d);                                                            // a flat corridor (an interdune playa) under the route
    if (this._noPads) return h;
    for (const D of this.dishes) { const dd = Math.hypot(x - D.x, z - D.z); if (dd < 36) { const k = ss(16, 36, dd); h = h * k + D.hy * (1 - k); } }   // each dish on a levelled pad at its own height
    return h;
  }
  // the dunes: a 3 m height grid (crest lines stay sharp); the surface normal is taken per pixel from the height
  // field, so the slopes shade smoothly. Night with no moon: the sand is lit by the sky — the whole dome (so crests
  // see more of it than troughs) and, most, by the bright core of the Milky Way low over the horizon. Wind ripples
  // (~22 cm) comb only the gentle windward slopes: sinuous, forking where two crests merge, fading toward the brink
  // and absent on the smooth slip faces, where faint grain-flow tongues run down from the crest
  buildTerrain(stage) {
    const RF = this.rf, cs = 3, nx = Math.ceil((RF.x1 - RF.x0) / cs) + 1, nz = Math.ceil((RF.z1 - RF.z0) / cs) + 1;
    const pos = new Float32Array(nx * nz * 3), idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const x = RF.x0 + i * cs, z = RF.z0 + j * cs, k = (j * nx + i) * 3; pos[k] = x; pos[k + 1] = this.height(x, z); pos[k + 2] = z; }
    let q = 0; for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + nx; idx[q++] = a; idx[q++] = b; idx[q++] = a + 1; idx[q++] = b; idx[q++] = b + 1; idx[q++] = a + 1; }
    const hd = new Float32Array(nx * nz); for (let k = 0; k < nx * nz; k++) hd[k] = pos[k * 3 + 1] - this.baseY;
    this.hTex = heightTex(hd, nx, nz);
    this.hBox = new THREE.Vector4(RF.x0, RF.z0, cs * (nx - 1), cs * (nz - 1)); this.hN = new THREE.Vector2(nx, nz);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u, tH: { value: this.hTex }, uHBox: { value: this.hBox }, uHN: { value: this.hN } },
      vertexShader: /* glsl */`varying vec3 vW; void main() { vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}
uniform vec3 uCam, uBg, uKey; uniform vec2 uWd, uHN; uniform vec4 uHBox; uniform sampler2D tH; varying vec3 vW;
${NOISE}
float hAt(vec2 p) { return texture2D(tH, (p - uHBox.xy) / uHBox.zw * (uHN - 1.0) / uHN + 0.5 / uHN).r; }   /* hardware-filtered float grid */
void main() {
  vec2 q = vW.xz; vec3 V = normalize(uCam - vW); float d = length(uCam - vW), e = 1.2;
  float hc = hAt(q), hx0 = hAt(q - vec2(e, 0.0)), hx1 = hAt(q + vec2(e, 0.0)), hz0 = hAt(q - vec2(0.0, e)), hz1 = hAt(q + vec2(0.0, e));
  vec3 N = normalize(vec3(hx0 - hx1, 2.0 * e, hz0 - hz1));
  float curv = (hx0 + hx1 + hz0 + hz1 - 4.0 * hc) / (e * e);                                       /* < 0 on a crest, > 0 in a trough */
  vec2 wd = uWd, wp = vec2(-wd.y, wd.x); float s = dot(q, wd), n = dot(q, wp);
  vec2 gsl = N.xz / max(N.y, 0.2); float down = dot(gsl, wd), steep = length(gsl);
  float lee = smoothstep(0.42, 0.62, steep) * smoothstep(0.15, 0.45, down);                       /* a slip face at the angle of repose */
  float brink = smoothstep(-0.05, -0.25, curv);
  // the sky a point can see: the hollows and the foot of a slope see less of it (a cheap ambient occlusion from the
  // height field: how far the point lies below its surroundings 9 m around)
  float r9 = 9.0, around = 0.25 * (hAt(q + vec2(r9, 0.0)) + hAt(q - vec2(r9, 0.0)) + hAt(q + vec2(0.0, r9)) + hAt(q - vec2(0.0, r9)));
  float occ = clamp(1.0 - (around - hc) * 0.16, 0.45, 1.15);
  // ripples: sinuous crests that fork, on gentle windward ground; their troughs collect the dark heavy-mineral grains,
  // so close by they read as fine light and dark lines; a second set crosses them in the hollows
  vec4 gustNote=acousticAt(.024*abs(dot(q-uEmitter.xz,wd)));
  float gust=.34*gustNote.x+.47*gustNote.z+.19*gustNote.w;
  float ph = s / 0.22 + .19*gust*(1.-lee) + 2.6 * vnoise(q * 0.32) + 1.1 * vnoise(q * 1.05 + 3.0) + 0.4 * vnoise(q * 3.1);
  float fr = fract(ph), rw = fwidth(ph), fade = 1.0 - smoothstep(0.18, 0.5, rw);
  float ramp = fade * (1.0 - lee) * (1.0 - brink * 0.8) * smoothstep(0.55, 0.15, steep) * (0.55 + 0.45 * smoothstep(0.3, 0.7, vnoise(q * 0.06)));
  float grainW=clamp(rw*.52,.006,.135);
  float rs=.7-2.5*smoothstep(.72-grainW,.72+grainW,fr)*(1.-smoothstep(1.-grainW,1.,fr));                                                                /* long stoss, short lee on every ripple */
  float ph2 = dot(q, vec2(-wd.y, wd.x) * 0.6 + wd * 0.8) / 0.31 + 1.8 * vnoise(q * 0.5 + 7.0), fr2 = fract(ph2), rw2 = fwidth(ph2);
  float ramp2 = (1.0 - smoothstep(0.18, 0.5, rw2)) * smoothstep(0.98, 0.8, occ) * (1.0 - lee) * 0.7;   /* only in the hollows */
  vec3 Nr = normalize(N + vec3(wd.x, 0.0, wd.y) * rs * 0.26 * ramp + vec3(-wd.y * 0.6 + wd.x * 0.8, 0.0, wd.x * 0.6 + wd.y * 0.8) * (fr2 < 0.7 ? 0.5 : -1.2) * 0.15 * ramp2);
  // light: the sky dome (scaled by what the point sees), and the galaxy's bright core low in one direction
  vec3 K = normalize(uKey); float kd = mix(max(dot(N, K) * 0.85 + 0.15, 0.0), max(dot(Nr, K) * 0.85 + 0.15, 0.0), 0.6);   /* the core is one light among a whole lit sky: ripples shade, never go black */
  float sky = (0.55 + 0.45 * Nr.y) * occ;
  vec3 sand = mix(vec3(0.62, 0.47, 0.32), vec3(0.74, 0.58, 0.41), vnoise(q * 0.015)) * (0.92 + 0.08 * vnoise(q * 0.21));
  sand*=.95+.10*lee+.06*brink+.13*gust*(1.-lee);
  sand*=mix(vec3(1.),vec3(.73,.82,1.),smoothstep(35.,215.,d));
  sand+=vec3(.14,.097,.052)*gust*brink*max(N.y,0.);                                                          /* fresh fine sand on the slip faces and brinks */
  float trough = smoothstep(0.78, 0.95, fr) * ramp, heavy = trough * (0.35 + 0.4 * vnoise(q * 1.7));
  sand = mix(sand, vec3(0.3, 0.24, 0.2), heavy * 0.6);                                              /* magnetite and other heavy grains in the ripple troughs */
  float sandAA=1.-smoothstep(.021,.12,length(fwidth(q)));
  sand*=.95+.16*(vnoise(q*9.)-.5)*sandAA;
  sand+=vec3(.082,.053,.026)*brink*kd*(1.-lee)*occ;
  sand*=1.-.14*lee*(1.-kd);
  if (d < 8.0) { vec2 gp = q * 260.0, gq = floor(gp); float gv = fract(sin(dot(gq, vec2(41.3, 289.1))) * 43758.5), fw = length(fwidth(gp)), gf = 1.0 - smoothstep(0.15, 0.4, fw);   /* the grains themselves: clear quartz, pink feldspar, dark lithics */
    if (gf > 0.0) { vec2 gj = vec2(fract(gv * 31.7), fract(gv * 57.3)) - 0.5; float rg = 0.36 + 0.1 * fract(gv * 91.1), dg = length(fract(gp) - 0.5 - gj * 0.25);
      float disc = 1.0 - smoothstep(rg - fw, rg + fw, dg), dome = sqrt(max(1.0 - dg * dg / (rg * rg), 0.0));
      vec3 gc = gv < 0.08 ? vec3(0.42, 0.36, 0.32) : gv < 0.2 ? vec3(1.08, 0.94, 0.86) : gv > 0.93 ? vec3(1.15, 1.12, 1.08) : vec3(0.92 + 0.16 * fract(gv * 17.0));
      sand *= mix(vec3(1.0), mix(vec3(0.55), gc * (0.8 + 0.3 * dome), disc), gf * 0.75); } }
  float tongue = lee * smoothstep(0.55, 0.85, vnoise(vec2(n * 0.4, s * 0.05))) * 0.07;              /* old grain-flow tongues down the slip face */
  float mott = mix(1.0, 0.86 + 0.28 * vnoise(q * 0.9) * vnoise(q * 2.3 + 5.0), smoothstep(0.15, 0.6, rw));   /* where the ripples are finer than a pixel: their mottled mean, not a flat tone */
  vec3 col = sand * mott * (vec3(0.085, 0.09, 0.13) * sky + vec3(0.34, 0.31, 0.27) * pow(kd, 1.25) * mix(0.75, 1.0, occ)) * (1.0 + tongue);
  col += vec3(0.6, 0.65, 0.8) * pow(max(dot(reflect(-V, Nr), K), 0.0), 30.0) * 0.015 * ramp;          /* the faint sheen of the ripple crests */
  if (d < 14.0) { vec2 gq = floor(q * 70.0); float gl = step(0.9965, fract(sin(dot(gq, vec2(12.9898, 78.233))) * 43758.5453));   /* single quartz grains catching the starlight */
    col += vec3(0.85, 0.9, 1.0) * gl * pow(max(dot(reflect(-V, N), K), 0.0), 6.0) * 0.25 * smoothstep(14.0, 3.0, d); }
  col*=vec3(1.54,1.14,0.92);
  col+=vec3(.25,.082,.019)*pow(kd,3.)*(.31+.69*occ);
  col=mix(col,vec3(.133,.069,.063),.46*smoothstep(32.,230.,d));
  col = mix(col, uBg, smoothstep(220.0, 950.0, d));
  gl_FragColor = vec4(col, 1.0);
}` }));
    m.frustumCulled = false; m.renderOrder = -6; stage.world.add(m); this.terrain = m;
  }

  buildSky(stage) {
    const pole = new THREE.Vector3(0.45, 0.35, -0.82).normalize(), c0 = new THREE.Vector3().crossVectors(pole, new THREE.Vector3(0, 1, 0)).normalize();
    this.mwU = { ...stage.shared, ...this.u, uPole: { value: pole }, uGC: { value: c0 } };
    const m = new THREE.Mesh(new THREE.SphereGeometry(830, 64, 32), new THREE.ShaderMaterial({ uniforms: this.mwU, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uPole, uGC; uniform float uMW; varying vec3 vD;
${NOISE}
void main() { vec3 d = normalize(vD); if (d.y < -0.02) discard;
  float b = asin(clamp(dot(d, uPole), -1.0, 1.0)); vec3 e2 = cross(uPole, uGC); float l = atan(dot(d, e2), dot(d, uGC));
  float band = exp(-b * b / 0.018) * (0.55 + 0.45 * cos(l)), bulge = exp(-(b * b / 0.012 + l * l / 0.12));
  if (band + bulge < 0.01) discard;                                                                /* the noise only where the band is */
  vec2 g = vec2(l * 6.0, b * 30.0);
  float clouds = 0.35 + 0.65 * fbm(g * 1.3 + 3.0) * (0.6 + 0.4 * vnoise(g * 5.0));
  float dust = abs(b) < 0.16 ? smoothstep(0.42, 0.7, fbm(vec2(l * 9.0, b * 55.0) + vec2(vnoise(vec2(l * 20.0, b * 90.0)) * 0.7, 0.0))) * exp(-b * b / 0.004) : 0.0;   /* the Great Rift */
  vec3 col = (vec3(0.42, 0.45, 0.6) * band * clouds + vec3(0.9, 0.7, 0.45) * bulge * 0.9) * (1.0 - 0.85 * dust);
  col *= smoothstep(-0.02, 0.18, d.y) * 0.11 * uMW;
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -9; stage.world.add(m); this.milky = m;
  }
  // blowing sand: grains hop downwind in saltation (parabolic hops ~1 m long, a hand's height up) in a layer that
  // hugs the dunes; over the crests the wind lifts them higher and streams them off the lee as a banner. How much
  // sand moves follows the wind (treble + loudness above the threshold). Each grain is drawn as the short path it
  // travelled in the last 50 ms
  buildSand(stage) {
    const N = 30000, r = rng(4), a = new Float32Array(N * 2 * 4);
    for (let i = 0; i < N; i++) { const x = r(), z = r(), sd = r(); for (let e = 0; e < 2; e++) a.set([x, z, sd, e], (i * 2 + e) * 4); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3)); g.setAttribute('aP', new THREE.BufferAttribute(a, 4));
    this.sandU = { ...stage.shared, ...this.u, tH: { value: this.hTex }, uHBox: { value: this.hBox }, uBase: { value: this.baseY } };
    const m = new THREE.LineSegments(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: this.sandU,
      vertexShader: /* glsl */`attribute vec4 aP; uniform vec3 uCam, uMoonDir; uniform vec2 uWd; uniform vec4 uHBox; uniform float uTime, uWind, uBase; uniform sampler2D tH; varying float vA; varying vec3 vC;
float hAt(vec2 p) { return texture2D(tH, (p - uHBox.xy) / uHBox.zw).r + uBase; }
void main() { float sd = aP.z, tt = uTime - aP.w * 0.08;
  float U = (3.0 + 7.0 * uWind) * (0.6 + 0.8 * sd);
  vec2 B = vec2(150.0), c = uCam.xz - B * 0.5, p0 = aP.xy * B + uWd * U * tt;
  vec2 p = c + mod(p0 - c, B);
  float h = hAt(p), crest = h - 0.5 * (hAt(p - uWd * 7.0) + hAt(p + uWd * 7.0));                       /* above its neighbours along the wind: a crest */
  float hL = 0.5 + 1.5 * sd, ph = fract(U * tt / hL + sd * 17.0);
  float hop = (0.08 + 0.35 * sd) * (0.5 + uWind) * 4.0 * ph * (1.0 - ph);
  float banner = smoothstep(0.3, 1.4, crest) * (0.8 + 2.8 * sd * sd) * uWind * (1.0 + 0.6 * sin(tt * 3.0 + sd * 20.0));
  vec3 P = vec3(p.x, h + 0.04 + hop + banner, p.y);
  float d = length(P - uCam);
  vA = smoothstep(0.35, 0.75, uWind + sd * 0.25) * smoothstep(2.0, 6.0, d) * (1.0 - smoothstep(45.0, 75.0, d)) * (0.5 + 0.5 * smoothstep(0.0, 1.0, banner + hop * 2.0));
  vec3 L = normalize(uMoonDir + vec3(0.0, 0.12, 0.0)); vC = vec3(0.62, 0.48, 0.32) * (0.25 + 0.75 * max(L.y, 0.0)) * vec3(0.6, 0.66, 0.82) * 1.3;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0); }`,
      fragmentShader: /* glsl */`varying float vA; varying vec3 vC; void main() { if (vA < 0.01) discard; gl_FragColor = vec4(vC * 1.25, vA * 0.8); }` }));
    m.frustumCulled = false; m.renderOrder = 6; stage.world.add(m); this.sand = m;
  }
  // a 25 m alt-azimuth radio telescope, built like the real ones: a paraboloid of panels (f/D = 0.4) with depth
  // behind it — a back-up truss of 24 radial ribs and two hoops tapering to a hub; a quadripod holding the
  // subreflector at the focus, a tall feed cone at the vertex; the elevation axis behind the dish with its gear
  // sector; a yoke of two braced arms on a turntable; a concrete pier. A red obstruction light on the apex
  buildDishes(stage) {
    const R = 12.5, f = 0.4 * 2 * R, y0 = 1.6, ys = r => y0 + r * r / (4 * f), parts = [];
    const _up = new THREE.Vector3(0, 1, 0), _q = new THREE.Quaternion(), _A = new THREE.Vector3(), _B = new THREE.Vector3();
    const bar = (a, b, rad, id, P = parts, seg = 5) => { _A.set(...a); _B.set(...b); const L = _A.distanceTo(_B); if (L < 1e-3) return;
      const g = new THREE.CylinderGeometry(rad, rad, L, seg, 1, true); g.translate(0, L / 2, 0); g.applyQuaternion(_q.setFromUnitVectors(_up, _B.clone().sub(_A).normalize())); g.translate(_A.x, _A.y, _A.z); P.push([g, id]); };
    { const prof = []; for (let i = 0; i <= 32; i++) { const r = R * i / 32; prof.push(new THREE.Vector2(r, ys(r))); } parts.push([new THREE.LatheGeometry(prof, 128), 0]); }
    { const rim = new THREE.CylinderGeometry(R + 0.05, R + 0.05, 0.3, 128, 1, true); rim.translate(0, ys(R) - 0.12, 0); parts.push([rim, 3]); }
    // the back-up structure as real steelwork, open so the stars show through it: 24 radial trusses (top chord under
    // the panels, deeper bottom chord, verticals and alternating diagonals), hoop chords, and X-bracing in every bay
    { const NB = 6, rI = i => 1.9 + (R - 0.4 - 1.9) * i / NB, top = r => ys(r) - 0.3, bot = r => ys(r) - 0.3 - 1.7 * (1 - r / R) * (1 - r / R) - 0.9 * (1 - r / R);
      const pt = (k, r, h) => { const a = k / 24 * 6.2832; return [Math.cos(a) * r, h, Math.sin(a) * r]; };
      for (let k = 0; k < 24; k++) for (let i = 0; i < NB; i++) { const r0 = rI(i), r1 = rI(i + 1);
        bar(pt(k, r0, top(r0)), pt(k, r1, top(r1)), 0.09, 3); bar(pt(k, r0, bot(r0)), pt(k, r1, bot(r1)), 0.13, 3);
        bar(pt(k, r0, top(r0)), pt(k, r0, bot(r0)), 0.07, 3);
        if (i % 2) bar(pt(k, r0, top(r0)), pt(k, r1, bot(r1)), 0.06, 3); else bar(pt(k, r0, bot(r0)), pt(k, r1, top(r1)), 0.06, 3);
        if (i % 2 === 1 && i < NB - 1) { const r2 = rI(i + 1); bar(pt(k, r0, bot(r0)), pt(k + 1, r2, bot(r2)), 0.055, 3); bar(pt(k + 1, r0, bot(r0)), pt(k, r2, bot(r2)), 0.055, 3); } }
      for (const i of [1, 3, 5]) { const r = rI(i), t = new THREE.TorusGeometry(r, 0.12, 5, 120); t.rotateX(Math.PI / 2); t.translate(0, bot(r), 0); parts.push([t, 3]); }
      for (const i of [2, 4]) { const r = rI(i), t = new THREE.TorusGeometry(r, 0.08, 5, 120); t.rotateX(Math.PI / 2); t.translate(0, top(r), 0); parts.push([t, 3]); }
      // the cone of struts from the hub to the inner hoop, which carries the whole surface on the elevation axis
      for (let k = 0; k < 12; k++) { const a = k / 12 * 6.2832, r = rI(1); bar([Math.cos(a) * 1.6, y0 - 2.4, Math.sin(a) * 1.6], [Math.cos(a + 0.26) * r, bot(r), Math.sin(a + 0.26) * r], 0.11, 3); } }
    { const hub = new THREE.CylinderGeometry(2.0, 1.4, 2.2, 32); hub.translate(0, y0 - 1.6, 0); parts.push([hub, 4]); }
    // quadripod and subreflector at the focus; the feed cone rising from the vertex
    const apex = y0 + f - 0.35;
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4, p0 = new THREE.Vector3(Math.cos(a) * R * 0.88, ys(R * 0.88), Math.sin(a) * R * 0.88), p1 = new THREE.Vector3(0, apex - 0.4, 0);
      const L = p0.distanceTo(p1), cg = new THREE.CylinderGeometry(0.12, 0.17, L, 8); cg.translate(0, L / 2, 0);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), p1.clone().sub(p0).normalize()); cg.applyQuaternion(q); cg.translate(p0.x, p0.y, p0.z); parts.push([cg, 1]); }
    { const prof = []; for (let i = 0; i <= 10; i++) { const r = 1.3 * i / 10; prof.push(new THREE.Vector2(r, apex - 0.25 * (r / 1.3) * (r / 1.3))); } const sub = new THREE.LatheGeometry(prof, 48); parts.push([sub, 2]);
      const cap = new THREE.CylinderGeometry(0.6, 0.9, 0.5, 24); cap.translate(0, apex + 0.25, 0); parts.push([cap, 4]);
      const lamp = new THREE.SphereGeometry(0.16, 10, 8); lamp.translate(0, apex + 0.62, 0); parts.push([lamp, 7]); }
    { const cone = new THREE.CylinderGeometry(0.55, 1.25, 4.2, 32); cone.translate(0, y0 + 2.0, 0); parts.push([cone, 2]);
      for (let j = 0; j < 6; j++) { const yy = y0 + 0.3 + j * 0.7, rr = 1.25 - (1.25 - 0.55) * (yy - y0 + 0.1) / 4.2 + 0.06; const t = new THREE.TorusGeometry(rr, 0.05, 4, 40); t.rotateX(Math.PI / 2); t.translate(0, yy, 0); parts.push([t, 4]); } }
    // elevation bearings and the gear sector behind
    { const ax = new THREE.CylinderGeometry(0.55, 0.55, 10.2, 20); ax.rotateZ(Math.PI / 2); parts.push([ax, 4]);
      // the elevation gear sector: a toothed arc under the axis, in the plane the dish tips in, braced back to the axis
      const arc = (r, th) => { const P = []; for (let j = 0; j <= 14; j++) { const u = -0.62 + 1.24 * j / 14; P.push([0, -r * Math.cos(u), r * Math.sin(u)]); } for (let j = 0; j < 14; j++) bar(P[j], P[j + 1], th, 4); return P; };
      const o = arc(4.9, 0.2), n = arc(4.2, 0.12); for (let j = 0; j <= 14; j += 2) bar(o[j], n[j], 0.07, 4); for (let j = 0; j < 14; j += 2) bar(n[j], o[j + 2], 0.05, 4);
      for (const j of [0, 7, 14]) bar([0, 0, 0], n[j], 0.16, 4); }
    const elev = mergeParts(parts);
    const yokeP = [];
    for (const sx of [-1, 1]) { const arm = new THREE.CylinderGeometry(0.55, 0.95, 7.5, 4, 1); arm.rotateY(Math.PI / 4); arm.scale(0.9, 1, 2.2); arm.translate(sx * 4.9, 3.75, 0); yokeP.push([arm, 4]);
      const br = new THREE.CylinderGeometry(0.14, 0.14, 7.2, 6); br.rotateZ(sx * 0.62); br.translate(sx * 2.6, 3.0, 0); yokeP.push([br, 1]); }
    { const base = new THREE.BoxGeometry(11, 1.3, 5.0); base.translate(0, 0.0, 0); yokeP.push([base, 4]);
      const house = new THREE.BoxGeometry(4.2, 2.6, 4.2); house.translate(0, 1.9, -0.4); yokeP.push([house, 4]);
      // walkway guardrail round the turntable deck (posts, mid and top rails), a ladder up one arm, cable trays
      const hx = 5.4, hz = 2.4, yd = 0.65, C = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
      for (let e = 0; e < 4; e++) { const [ax, az] = C[e], [bx, bz] = C[(e + 1) % 4], L = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(L / 1.4));
        for (let j = 0; j < n; j++) { const u = j / n; bar([ax + (bx - ax) * u, yd, az + (bz - az) * u], [ax + (bx - ax) * u, yd + 1.1, az + (bz - az) * u], 0.035, 1, yokeP, 4); }
        for (const h of [0.55, 1.1]) bar([ax, yd + h, az], [bx, yd + h, bz], 0.03, 1, yokeP, 4); }
      for (const dz of [-0.25, 0.25]) bar([5.95, yd, 1.3 + dz], [5.95, 7.4, 1.3 + dz], 0.035, 1, yokeP, 4);
      for (let yy = yd + 0.3; yy < 7.3; yy += 0.32) bar([5.95, yy, 1.05], [5.95, yy, 1.55], 0.022, 1, yokeP, 4);
      for (let j = 0; j < 7; j++) { const yy = 2.8 + j * 0.62; bar([6.0, yy, 1.05], [6.4, yy, 1.05], 0.02, 1, yokeP, 3); bar([6.4, yy, 1.05], [6.4, yy, 1.55], 0.02, 1, yokeP, 3); bar([6.4, yy, 1.55], [6.0, yy, 1.55], 0.02, 1, yokeP, 3); }   // cage
      for (const sx of [-1, 1]) { const tray = new THREE.BoxGeometry(0.35, 6.4, 0.18); tray.translate(sx * 4.35, 3.8, -1.25); yokeP.push([tray, 1]); } }
    const yoke = mergeParts(yokeP);
    const door = new THREE.BoxGeometry(1.1, 2.2, 0.3); door.translate(0, 1.6, 2.6); const stp = new THREE.BoxGeometry(1.6, 0.25, 1.0); stp.translate(0, 0.55, 3.3);
    const ped = mergeParts([[door, 6], [stp, 5], [new THREE.CylinderGeometry(2.4, 2.9, 4.4, 48).translate(0, 2.2, 0), 5], [new THREE.CylinderGeometry(3.4, 3.4, 0.6, 48).translate(0, 4.7, 0), 4], [new THREE.CylinderGeometry(6.5, 7.0, 0.5, 48).translate(0, 0.25, 0), 5]]);
    const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { ...stage.shared, ...this.u, uLvl: { value: 0 }, uBeat: { value: 0 }, uAx: { value: new THREE.Vector3(0, 1, 0) }, uO: { value: new THREE.Vector3() } },
      vertexShader: /* glsl */`attribute vec2 aQ; varying vec3 vW, vN, vL; varying float vId, vH; void main() { vId = aQ.x; vH = aQ.y; vL = position; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uKey, uBg, uAx, uO; uniform float uLvl, uTime, uBeat; varying vec3 vW, vN, vL; varying float vId, vH;
${NOISE}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); if (dot(N, V) < 0.0) N = -N; float d = length(uCam - vW), id = vId;
  vec3 K = normalize(uKey);
  // the bowl shades what lies behind it: a ray toward the light that crosses the rim disc meets the panels
  vec3 rel = vW - uO; float ha = dot(rel, uAx), ra = length(rel - uAx * ha);
  bool behind = id > 0.5 && id < 6.5 && ra < 13.0 && ha < 1.6 + ra * ra / 40.0 - 0.05;
  float lit = 1.0, occ = 1.0;
  if (behind) { vec3 C = uO + uAx * 5.5; float dn = dot(K, uAx);
    if (dn > 1e-3) { float tt = dot(C - vW, uAx) / dn; if (tt > 0.0) lit = smoothstep(11.8, 13.2, length(vW + K * tt - C)); }
    occ = 0.45 + 0.55 * smoothstep(12.5, 22.0, length(rel)); }
  vec3 paint = vec3(0.72, 0.73, 0.72);
  if (id < 0.5) {                                                    // panels: 8 rings × 64 sectors, hairline gaps, each panel a touch different
    float r = length(vL.xz) / 12.5, a = atan(vL.z, vL.x) / 6.2832 * 64.0, rr = r * 8.0;
    float gw = fwidth(rr) * 1.2 + 1e-4, aw = fwidth(a) * 1.2 + 1e-4;
    float seam = max(1.0 - smoothstep(0.0, gw, abs(fract(rr + 0.5) - 0.5)), (1.0 - smoothstep(0.0, aw, abs(fract(a + 0.5) - 0.5))) * step(0.12, r));
    paint *= (1.0 - 0.3 * seam * (1.0 - smoothstep(0.3, 0.7, max(gw, aw) * 4.0))) * (0.95 + 0.05 * fract(sin(dot(floor(vec2(rr, a)), vec2(12.9, 78.2))) * 43758.5));
    vec2 pc = floor(vec2(rr, a)); N = normalize(N + (vec3(hash(pc), hash(pc + 3.1), hash(pc + 7.7)) - 0.5) * 0.05);   // each panel set a hair off true: a mosaic of slightly different glints
  } else if (id < 1.5) paint = vec3(0.6);
  else if (id < 2.5) paint = vec3(0.78);
  else if (id < 3.5) paint = vec3(0.62, 0.63, 0.64);
  else if (id < 4.5) paint = vec3(0.66, 0.67, 0.66);
  else if (id < 5.5) {                                                // concrete: board-form lifts, rain streaks, sand-scoured and darker at the foot
    float ang = atan(vL.z, vL.x) * 9.55, st = fract(sin(floor(ang * 3.0) * 91.7) * 4375.5);
    float lift = 1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.03, abs(fract(vL.y / 1.1) - 0.5) - 0.47));
    paint = vec3(0.36, 0.345, 0.32) * lift * (0.9 + 0.1 * st * smoothstep(0.2, 1.0, vH)) * (0.72 + 0.28 * smoothstep(0.0, 0.45, vH)) + vec3(0.05, 0.035, 0.015) * (1.0 - smoothstep(0.0, 0.25, vH)); }
  else if (id < 6.5) paint = vec3(0.09, 0.095, 0.1);                 // steel door
  if (id > 0.5 && id < 5.5) {                                         // weathering: rain-run streaks down the steel, wind-blown sand settled on what faces up
    float stk = fbm(vec2((vL.x + vL.z) * 2.3, vL.y * 0.18)); paint *= 0.86 + 0.18 * stk;
    paint = mix(paint, vec3(0.5, 0.41, 0.29), 0.3 * smoothstep(0.55, 0.95, normalize(vN).y) * (0.6 + 0.4 * fbm(vW.xz * 1.7))); }
  float kd = max(dot(N, K) * 0.8 + 0.2, 0.0), sky = 0.55 + 0.45 * N.y;
  vec3 col = paint * (vec3(0.06, 0.065, 0.09) * sky * occ + vec3(0.16, 0.15, 0.14) * kd * lit + vec3(0.05, 0.04, 0.03) * (0.5 - 0.5 * N.y));   /* sky, the galactic core, starlight back off the sand */
  col += vec3(0.6, 0.65, 0.8) * pow(max(dot(reflect(-V, N), K), 0.0), 60.0) * 0.07 * step(id, 0.5);
  col += vec3(0.55, 0.6, 0.75) * pow(max(dot(reflect(-V, N), K), 0.0), 24.0) * 0.05 * lit * step(0.5, id) * step(id, 4.5);   /* painted steel: a soft sheen on the edges that face the core */
  if (id > 1.5 && id < 2.5) col += vec3(1.0, 0.75, 0.45) * 0.12 * uLvl * step(vL.y, 4.5);          /* the receiver cabin: its band's level */
  if (id > 2.5 && id < 3.5) col += vec3(1.0, 0.72, 0.4) * 0.08 * max(uLvl - 0.3, 0.0);               /* (a program) the whole back-up truss glows when its beat lands */
  if (uBeat > 0.0) {                                                 /* (hip-hop) this dish's step of the 8-step loop: the feed cabin flares, warm light falls into the bowl */
    if (id > 1.5 && id < 2.5) col += vec3(1.0, 0.66, 0.36) * 2.4 * uBeat;
    if (id < 0.5) { float r = length(vL.xz) / 12.5; col += vec3(1.0, 0.7, 0.42) * 0.16 * uBeat * (1.0 - r * r) * max(N.y * 0.5 + 0.5, 0.2); }
    if (id > 2.5 && id < 3.5) col += vec3(1.0, 0.72, 0.4) * 0.3 * uBeat; }
  if (id > 6.5) col = vec3(1.0, 0.08, 0.04) * (0.4 + 2.6 * step(0.5, fract(uTime * 0.5 + vW.x * 0.013)));   /* obstruction light */
  col = mix(col, uBg, smoothstep(220.0, 950.0, d));
  gl_FragColor = vec4(col, 1.0); }` });
    this.ant = [];
    for (const D of this.dishes) { const y = this.height(D.x, D.z);
      const u0 = mat.uniforms; mat.uniforms = {}; const m = mat.clone(); mat.uniforms = u0;   // shared uniforms (render-target textures can't be cloned and would only warn)
      m.uniforms = { ...u0, uLvl: { value: 0 }, uBeat: { value: 0 }, uAx: { value: new THREE.Vector3(0, 1, 0) }, uO: { value: new THREE.Vector3() } };
      const P = new THREE.Mesh(ped, m), Yk = new THREE.Group(), Ym = new THREE.Mesh(yoke, m), El = new THREE.Group(), Em = new THREE.Mesh(elev, m);
      P.position.set(D.x, y, D.z); Yk.position.set(D.x, y + 5.0, D.z); El.position.set(0, 7.5, 0);
      Yk.add(Ym); El.add(Em); Yk.add(El); for (const o of [P, Yk]) stage.world.add(o);
      for (const o of [P, Ym, Em]) { o.frustumCulled = true; o.renderOrder = -5; }
      this.ant.push({ D, Yk, El, m }); }
  }
  update(t, dt, fr) {
    const st = this.stage, A = st.A, Fe = features(st, t), en = st.energy, U = this.u, ch = st.charge || 0, rel = st.release || 0;
    U.uT.value = t;
    U.uMig.value += dt * (0.25 + 1.6 * Fe.low * (0.5 + en));                                              // the ripples creep with the bass
    U.uWind.value += (0.32 + 0.68 * Math.min(1, Math.max(0, Fe.high * 0.9 + Fe.loud * 0.6 - 0.45) * 2) - U.uWind.value) * (1 - Math.exp(-dt * 2));
    const dl = lastDrop(st, t); U.uAval.value = dl ? dl.t : -99; if (dl && this._avD !== dl) { this._avD = dl; U.uAvP.value.copy(st.frameAt(dl.t).p); }
    const lv = this.lvU.value; for (let b = 0; b < 16; b++) { const tg = Math.min(1, Fe.spec[b] * (0.55 + 0.7 * en)); lv[b] += (tg - lv[b]) * (1 - Math.exp(-dt * (tg > lv[b] ? 10 : 2))); }
    this.milky.material.uniforms.uGain.value = 0.75 * (1 - 0.4 * ch + 0.4 * rel);
    this.meteors.update(t, Fe, 2.2); if (this.storm) this.storm.update(t, null, 1);
    // where the array points: azimuth drifts slowly round the sky with the song, elevation follows the melody
    const f = Math.max(0, Math.min(A.nFrames - 1, Math.round(t * A.fps))), pc = this.pitch[f];
    if (t < (this._pt ?? 0) - 0.5 || this._pt == null) { for (const a of this.ant) { a.az = 0.3 * t; a.el = 0.5; } } this._pt = t;
    const tgtAz = 0.9 + 0.06 * t + (dl ? (dl.t * 1.7) % 6.28 : 0), tgtEl = ch > 0.05 ? 1.5 : 0.25 + 1.05 * pc;
    const rate = (ch > 0.05 || rel > 0.2 ? 0.9 : 0.22) * dt;                                              // rad/s: a real slew limit, fast only at the drop
    // 高潮奇观: in the last seconds before the moment the whole array swings round as one onto the membrane, holds it
    // through the drop, and lets go again; on the moment every receiver lights at once
    const ma = momentAge(st, t), aimW = ma == null ? 0 : ss01(-6, -1.4, ma) * (1 - ss01(8, 11, ma)), mp = st.frameAt(t).p;
    if (ma == null || ma < -6.2 || ma > 11.5) this._aim0 = null;
    for (const a of this.ant) { const az0 = tgtAz + a.D.x * 0.0004, el0 = tgtEl;
      if (aimW > 0) { if (!this._aim0) this._aim0 = new Map(); if (!this._aim0.has(a)) this._aim0.set(a, { az: a.D.az, el: a.D.el });
        const s0 = this._aim0.get(a), y0 = (a.D.hy ?? this.height(a.D.x, a.D.z)) + 12.5, dx = mp.x - a.D.x, dy = mp.y + 2 - y0, dz = mp.z - a.D.z, L = Math.hypot(dx, dy, dz) || 1;
        const azA = Math.atan2(dx, -dz), elA = Math.max(-0.12, Math.min(1.45, Math.asin(dy / L)));
        const w = aimW;
        if (ma < 0) { let dA = azA - s0.az; dA = Math.atan2(Math.sin(dA), Math.cos(dA)); a.D.az = s0.az + dA * w; a.D.el = s0.el + (elA - s0.el) * w; }
        else if (ma < 8) { a.D.az = azA; a.D.el = elA; }
        else { let da = az0 - a.D.az; da = Math.atan2(Math.sin(da), Math.cos(da)); a.D.az += Math.max(-rate, Math.min(rate, da)) * 0.5; a.D.el += Math.max(-rate * 0.3, Math.min(rate * 0.3, el0 - a.D.el)); } }
      else {
      let da = az0 - a.D.az; da = Math.atan2(Math.sin(da), Math.cos(da)); a.D.az += Math.max(-rate, Math.min(rate, da));
      a.D.el += Math.max(-rate * 0.6, Math.min(rate * 0.6, el0 - a.D.el)); }
      a.Yk.rotation.y = -a.D.az; a.El.rotation.x = -(Math.PI / 2 - a.D.el);
      a.Yk.updateMatrixWorld(true); const u = a.m.uniforms; a.El.getWorldPosition(u.uO.value); u.uAx.value.set(0, 1, 0).applyQuaternion(a.El.getWorldQuaternion(this._q || (this._q = new THREE.Quaternion())));
      a.m.uniforms.uLvl.value = lv[a.D.band]; }
    { const P = st.prog && st.prog.update(t);
      if (P && P.prog.id === 'hiphop') { const beat = 60 / (P.prog.bpm || 88); this._step = this._step || new Float32Array(8);
        for (let k = 0; k < 8; k++) this._step[k] *= Math.exp(-dt * 2.2);
        for (const e of P.fresh) if (e.s === 2 && (e.m === 36 || e.m === 38)) { const k = Math.floor(e.t / beat + 0.25) % 8; this._step[k] = Math.max(this._step[k], e.m === 36 ? 1.6 : 1.1); }
        const now = Math.floor(t / beat) % 8;
        this.ant.forEach((a, i) => { const v = this._step[i % 8] + (i % 8 === now ? 0.25 : 0); a.m.uniforms.uLvl.value = v; a.m.uniforms.uBeat.value = Math.min(1.2, v * 0.75); }); }
      else if (this._step) { this._step = null; for (const a of this.ant) a.m.uniforms.uBeat.value = 0; } }
    { const lit = ma != null && ma >= 0 && ma < 9;                              // the signal arrives: every cabin and bowl at once, then a slow fade
      if (lit) { const k = Math.min(1, ma / 0.08) * (0.35 + 1.05 * Math.exp(-ma / 1.6)) * (1 - ss01(6, 9, ma)); for (const a of this.ant) { const u = a.m.uniforms; u.uBeat.value = Math.max(u.uBeat.value, k); u.uLvl.value = Math.max(u.uLvl.value, 0.9 * k); } this._lit = true; }
      else if (this._lit) { this._lit = false; if (!this._step) for (const a of this.ant) a.m.uniforms.uBeat.value = 0; } }
  }
}

// ---- 穿梭 gates: open-air points the weave shot may fly through, each with the moment the stage passes it
function pairGates(stage, items, maxD, minGap, yOf, rnd) {
  const out = [];
  for (let i = 0; i < items.length; i++) { const A = items[i]; let best = null, bd = 1e9;
    for (let j = 0; j < items.length; j++) { if (j === i) continue; const B = items[j], d = Math.hypot(A.x - B.x, A.z - B.z); if (d < bd) { bd = d; best = B; } }
    if (!best || bd > maxD || bd - A.r - best.r < minGap) continue;
    const p = new THREE.Vector3((A.x + best.x) / 2, 0, (A.z + best.z) / 2); p.y = yOf(p, A, best, rnd);
    if (!clearOfPath(stage, p, 9)) continue;
    out.push({ p, t: nearestTime(stage, p) }); }
  return out; }
CyberWorld.prototype.weavePoints = function () {        // the alleys between neighbouring towers, below the cables
  if (!this._wp) { const r = rng(91); this._wp = pairGates(this.stage, this.towers.map(T => ({ x: T.x, z: T.z, r: T.r })), 90, 9, (p) => this.floorY + 12 + 14 * r(), r); }
  return this._wp; };
GlassWorld.prototype.weavePoints = function () {        // between the crystal clusters, at half their height
  if (!this._wp) { const it = []; for (const { L } of this.clMesh) for (const q of L) if (!q.far) it.push({ x: q.p.x, z: q.p.z, r: 3 + 2.5 * q.s, y: q.p.y });
    const r = rng(92); this._wp = pairGates(this.stage, it, 40, 5, (p, A) => A.y + 4 + 3 * r(), r); }
  return this._wp; };
JadeWorld.prototype.weavePoints = function () {         // between the palace towers, low over the cloud sea
  if (!this._wp) { const it = this.tops.filter(q => !q.far).map(q => ({ x: q.p.x, z: q.p.z, r: 9 })), r = rng(93);
    this._wp = pairGates(this.stage, it, 75, 8, () => this.cloudY + 13 + 8 * r(), r); }
  return this._wp; };
DuneWorld.prototype.weavePoints = function () {         // between the dishes of the array, below their rims
  if (!this._wp) { const r = rng(94); this._wp = pairGates(this.stage, this.dishes.map(D => ({ x: D.x, z: D.z, r: 14 })), 120, 12, (p) => this.height(p.x, p.z) + 7 + 5 * r(), r); }
  return this._wp; };
// tide: the flight goes up into the fireworks — shells are fired so that each blooms just as the camera reaches it,
// so it passes through the open shells of stars, one far out over the bay and one as it swings back over the route
TideWorld.prototype.weavePlan = function (t0, D, dir) {
  const st = this.stage, T = st.A.duration, at = x => st.frameAt(Math.max(0, Math.min(T, x)));
  const f1 = at(t0 + 3.4), f2 = at(t0 + 6.2), f3 = at(t0 + 8.6);
  const p1 = f1.p.clone().addScaledVector(f1.bin, dir * 40).addScaledVector(f1.up, 26);
  const p2 = f2.p.clone().addScaledVector(f2.bin, dir * 78).addScaledVector(f2.up, 52).addScaledVector(f2.tan, 10);
  const p3 = f3.p.clone().addScaledVector(f3.bin, -dir * 18).addScaledVector(f3.up, 38);
  this.fireAt(t0 + 3.9, p1.clone().addScaledVector(f1.bin, dir * 16).addScaledVector(f1.up, 8), 0.8, 0);
  this.fireAt(t0 + 5.9, p2.clone().addScaledVector(f2.tan, 6), 1, 1);
  this.fireAt(t0 + 6.4, p2.clone().addScaledVector(f2.bin, dir * 26).addScaledVector(f2.up, 10), 0.9, 3);
  this.fireAt(t0 + 8.3, p3.clone().addScaledVector(f3.tan, 8), 1, 2);
  return [{ t: t0 + 3.4, p: p1 }, { t: t0 + 6.2, p: p2 }, { t: t0 + 8.6, p: p3 }];
};
TideWorld.prototype.fireAt = function (tb, P, s, type) {          // one shell bursting at P at time tb, launched from the sea below
  const r = this.fwRnd, U = this.fwU, i = this.fwK++ % this.NS, rise = 1.8;
  U.uSL.value[i].set(P.x + (r() - 0.5) * 8, this.level, P.z + (r() - 0.5) * 8, tb - rise); U.uSP.value[i].set(P.x, P.y, P.z, tb);
  U.uSQ.value[i].set(type, (type === 2 ? 26 : 34) + 26 * Math.min(1, s), 0.55 + 0.6 * Math.min(1, s), r() * 6.28);
};
// solids the weave must not fly through (a little margin round each)
CyberWorld.prototype.blocked = function (p) { for (const T of this.towers) { const dx = p.x - T.x, dz = p.z - T.z, R = Math.max(T.w, T.d) * 0.5 + 3; if (dx * dx + dz * dz < R * R && p.y < T.top + 4) return true; } return false; };
JadeWorld.prototype.blocked = function (p) { for (const q of this.tops) { const dx = p.x - q.p.x, dz = p.z - q.p.z; if (dx * dx + dz * dz < 12 * 12 && p.y < q.p.y + q.h + 3) return true; } return false; };
DuneWorld.prototype.blocked = function (p) { for (const D of this.dishes) { const dx = p.x - D.x, dz = p.z - D.z; if (dx * dx + dz * dz < 17 * 17 && p.y < (D.hy || 0) + 30) return true; } return false; };


// ============================================================================================== 春日桃花溪 Peach Stream
// A clear spring stream winds along the route through a meadow; peach orchards stand on both banks, blue hills
// fold away behind them. Every tree is grown branch by branch (a short trunk, three or four scaffold limbs, then
// finer and finer twigs, the way an open-centre peach is pruned), and its blossoms are set along the young wood:
// each one a five-petal flower that opens from a bud. The melody lets the petals go: every note shakes a few loose
// and pushes the wind, so phrases drift through the air and settle on the grass and the water, where each note
// lands as a ring. Through the song the orchards open further; at the climax the full bloom runs out from the stage
// across both banks in a wave, and a gust lifts the fallen petals into a slow spiral round the stage.
const PEACH_RATE_HZ = 20, PEACH_RATE_W = 1024;
function peachTree(seed) {
  const r = rng(seed), parts = [], flowers = [], _up = new THREE.Vector3(0, 1, 0), _q = new THREE.Quaternion();
  const seg = (a, b, r0, r1) => { const L = a.distanceTo(b); if (L < 1e-3) return; const g = new THREE.CylinderGeometry(r1, r0, L, r0 > 0.05 ? 7 : 5, 1, true); g.translate(0, L / 2, 0);
    g.applyQuaternion(_q.setFromUnitVectors(_up, b.clone().sub(a).normalize())); g.translate(a.x, a.y, a.z); parts.push([g, r0 > 0.06 ? 0 : 1]); };
  const perp = d => { const t = Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0); return new THREE.Vector3().crossVectors(d, t).normalize(); };
  const H0 = 0.7 + 0.5 * r();
  const grow = (p, d, len, rad, depth) => {
    // a limb in three slightly kinked pieces, drooping a little under its own weight as it thins
    let a = p.clone(), dir = d.clone(); const n = 3;
    for (let i = 0; i < n; i++) { dir.add(perp(dir).applyAxisAngle(dir, r() * 6.28).multiplyScalar(0.18 * r())).add(new THREE.Vector3(0, -0.04 * depth, 0)).normalize();
      const b = a.clone().addScaledVector(dir, len / n), r0 = rad * (1 - 0.25 * i / n), r1 = rad * (1 - 0.25 * (i + 1) / n);
      seg(a, b, r0, r1);
      if (depth >= 2) { const nf = Math.floor((len / n) * (depth >= 5 ? 24 : depth === 4 ? 17 : depth === 3 ? 8 : 3) + r());   // blossoms crowd along the young wood
        for (let k = 0; k < nf; k++) { const u = r(), q = a.clone().lerp(b, u), o = perp(dir).applyAxisAngle(dir, r() * 6.28);
          q.addScaledVector(o, r1 + 0.02 + 0.05 * r()); flowers.push([q.x, q.y, q.z, o.x, o.y + 0.35, o.z, depth]); } }
      a = b; }
    if (depth >= 5 || rad < 0.005) { for (let k = 0; k < 4; k++) { const o = perp(dir).applyAxisAngle(dir, r() * 6.28), q = a.clone().addScaledVector(dir, 0.03 * k); flowers.push([q.x, q.y, q.z, o.x * 0.6 + dir.x, o.y * 0.6 + dir.y, o.z * 0.6 + dir.z, 6]); } return; }
    const nc = depth === 0 ? 3 + (r() < 0.5 ? 1 : 0) : depth >= 3 ? 2 + (r() < 0.35 ? 1 : 0) : 3, a0 = r() * 6.28;
    for (let c = 0; c < nc; c++) {
      let cd;
      if (depth === 0) { const az = a0 + c * 6.2832 / nc + (r() - 0.5) * 0.5, el = 0.62 + 0.25 * r(); cd = new THREE.Vector3(Math.cos(az) * Math.sin(el), Math.cos(el), Math.sin(az) * Math.sin(el)); }   // the open vase: limbs spread 35–50° from vertical
      else { const ang = 0.35 + 0.45 * r(); cd = dir.clone().applyAxisAngle(perp(dir).applyAxisAngle(dir, a0 + c * 6.2832 / nc + r()), ang); cd.y += 0.12; cd.normalize(); }
      grow(a, cd, len * (depth === 0 ? 0.9 + 0.25 * r() : 0.6 + 0.14 * r()), rad * (depth === 0 ? 0.62 : 0.62), depth + 1); } };
  const base = new THREE.Vector3(0, -0.3, 0), top = new THREE.Vector3((r() - 0.5) * 0.2, H0, (r() - 0.5) * 0.2);
  seg(base, top, 0.2, 0.15);
  grow(top, new THREE.Vector3(0, 1, 0), 1.25 + 0.4 * r(), 0.12, 0);
  const g = mergeParts(parts);
  // how deep inside the crown each blossom sits (crown centre ≈ 2.4 m up): the inner ones are shaded by the outer
  let cy = 0; for (const f of flowers) cy += f[1]; cy /= Math.max(1, flowers.length);
  let rmax = 0; for (const f of flowers) rmax = Math.max(rmax, Math.hypot(f[0], (f[1] - cy) * 1.4, f[2]));
  for (const f of flowers) f.push(Math.min(0.999, Math.hypot(f[0], (f[1] - cy) * 1.4, f[2]) / (rmax || 1)));
  let top2 = 0; g.computeBoundingBox(); top2 = g.boundingBox.max.y;
  return { g, flowers, top: top2, R: Math.max(g.boundingBox.max.x, -g.boundingBox.min.x, g.boundingBox.max.z, -g.boundingBox.min.z) };
}
// rounded river stones: a Voronoi field; x = distance to the gap between stones, y = the stone's id, z = from its centre
const COBBLE_GLSL = /* glsl */`
vec3 cobble(vec2 p) { vec2 i = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0, id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(float(x), float(y));
    vec2 h = fract(sin(vec2(dot(i + g, vec2(127.1, 311.7)), dot(i + g, vec2(269.5, 183.3)))) * 43758.5453);
    vec2 r = g + 0.15 + 0.7 * h - f; float d = dot(r, r); if (d < d1) { d2 = d1; d1 = d; id = h.x; } else if (d < d2) d2 = d; }
  return vec3(sqrt(d2) - sqrt(d1), id, sqrt(d1)); }
vec3 stoneCol(float id) { vec3 c = mix(vec3(0.50, 0.46, 0.38), vec3(0.34, 0.35, 0.33), fract(id * 7.0));
  c = mix(c, vec3(0.58, 0.48, 0.36), step(0.78, fract(id * 13.0))); return mix(c, vec3(0.26, 0.24, 0.22), step(0.88, fract(id * 29.0))); }`;
class PeachWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef;
    this.wy = pathFloor(stage) - 2.2;
    this.rf = routeField(stage, 560, 4, 320);
    this.flow = routeFlow(stage, 80, 2, 40);
    this.landU = Array.from({ length: 16 }, () => new THREE.Vector4(0, -1e4, 0, -99));
    this.u = { uBloom: { value: 0.3 }, uBloomT: { value: -99 }, uBloomP: { value: new THREE.Vector3(0, -1e4, 0) }, uWy: { value: this.wy }, uSun: { value: new THREE.Vector3(...(S.light || [-0.5, 0.45, 0.6])).normalize() },
      uBg: { value: new THREE.Color(S.fog[0]) }, uLand: { value: this.landU }, uSwirl: { value: 0 }, uPT: { value: 0 }, tS: { value: null } };
    this.buildRate(stage);
    this.buildTerrain(stage); this.buildSky(stage); this.buildWater(stage);
    this.placeTrees(stage); this.buildRocks(stage); this.buildTrees(stage); this.buildForest(stage); this.bakeShade(); this.buildPetals(stage); this.buildTide(stage);
    this.landK = 0; this._ln = 0;
  }
  // the melody, read once: how many petals let go at each moment (r), the wind run so far (g, metres) and the
  // melody's own envelope (b). Notes of the melodic voices where the piece has a score; the onsets elsewhere.
  buildRate(stage) {
    const A = stage.A, T = A.duration, n = Math.ceil(T * PEACH_RATE_HZ) + 2, rows = Math.ceil(n / PEACH_RATE_W), D = new Float32Array(PEACH_RATE_W * rows * 4);
    const notes = [];
    if (A.score && A.tracks) { for (const e of A.score) { const tr = A.tracks[e.s]; if (!tr || ['drums', 'cymbals', 'timpani', 'bass'].includes(tr.role)) continue; notes.push([e.t, Math.min(1, e.v * 6)]); } }
    else for (const t of A.onsets || []) notes.push([t, Math.max(0.25, A.onsetStrength[Math.min(A.nFrames - 1, Math.round(t * A.fps))] || 0.5)]);
    notes.sort((a, b) => a[0] - b[0]); this.notes = notes;
    const M = stage.moment || (stage.drops && stage.drops[0]) || null; this.tm = M ? M.t : -1;
    let env = 0, W = 0, j = 0; const dt = 1 / PEACH_RATE_HZ;
    for (let i = 0; i < n; i++) { const t = i * dt; env *= Math.exp(-dt / 0.9);
      while (j < notes.length && notes[j][0] <= t) { env = Math.min(2.2, env + notes[j][1] * 0.32); j++; }
      const f = Math.max(0, Math.min(A.nFrames - 1, Math.round(t * A.fps))), lo = A.loud[f];
      const after = this.tm >= 0 && t >= this.tm ? Math.exp(-(t - this.tm) / 7) : 0, held = this.tm >= 0 && t < this.tm && t > this.tm - 3 ? (this.tm - t) / 3 : 1;   // the breath before the climax: the petals hold still
      const rate = Math.min(1, (0.26 + 0.34 * Math.min(1, env) + 0.14 * lo) * held + 0.8 * after + (this.tm >= 0 && t >= this.tm ? 0.18 : 0));
      const wind = (0.3 + 0.9 * Math.min(1.5, env) + 0.4 * lo) * held + 2.4 * after;
      W += wind * dt; D.set([rate, W, Math.min(1, env), 0], i * 4); }
    this.rateN = n;
    this.rTex = new THREE.DataTexture(D, PEACH_RATE_W, rows, THREE.RGBAFormat, THREE.FloatType); this.rTex.minFilter = this.rTex.magFilter = THREE.NearestFilter; this.rTex.needsUpdate = true;
    Object.assign(this.u, { tR: { value: this.rTex }, uRN: { value: n }, uRRows: { value: rows } });
  }
  height(x, z) {
    const d = this.rf.dist(x, z), wob = 3 * vnoise(x * 0.05, z * 0.05);
    let y = this.wy - 1.9 + 3.1 * ss(7, 19, d + wob);                                                    // the stream bed, the banks
    y += ss(18, 70, d) * (4.5 * fbm(x * 0.011, z * 0.011) - 1.2);                                        // the meadow's swells
    y += ss(90, 320, d) * (70 * Math.pow(fbm(x * 0.0035 + 7, z * 0.0035 + 3), 1.6) + 10 * fbm(x * 0.012, z * 0.012));   // the hills
    return y;
  }
  buildTerrain(stage) {
    const RF = this.rf, cs = 4, nx = Math.ceil((RF.x1 - RF.x0) / cs) + 1, nz = Math.ceil((RF.z1 - RF.z0) / cs) + 1;
    const pos = new Float32Array(nx * nz * 3), idx = new Uint32Array((nx - 1) * (nz - 1) * 6), hd = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const x = RF.x0 + i * cs, z = RF.z0 + j * cs, k = j * nx + i, y = this.height(x, z); pos.set([x, y, z], k * 3); hd[k] = y; }
    let q = 0; for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + nx; idx[q++] = a; idx[q++] = b; idx[q++] = a + 1; idx[q++] = b; idx[q++] = b + 1; idx[q++] = a + 1; }
    this.hTex = heightTex(hd, nx, nz);
    Object.assign(this.u, { tH: { value: this.hTex }, uHBox: { value: new THREE.Vector4(RF.x0, RF.z0, cs * (nx - 1), cs * (nz - 1)) }, uHN: { value: new THREE.Vector2(nx, nz) } });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`varying vec3 vW; void main() { vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uBg, uSun; uniform vec2 uHN; uniform vec4 uHBox; uniform sampler2D tH, tS; uniform float uWy, uBloom, uTime; varying vec3 vW;
${NOISE}
${COBBLE_GLSL}
float hAt(vec2 p) { return texture2D(tH, (p - uHBox.xy) / uHBox.zw * (uHN - 1.0) / uHN + 0.5 / uHN).r; }
void main() {
  vec2 q = vW.xz; vec3 V = normalize(uCam - vW); float d = length(uCam - vW), e = 1.5;
  vec3 N = normalize(vec3(hAt(q - vec2(e, 0.0)) - hAt(q + vec2(e, 0.0)), 2.0 * e, hAt(q - vec2(0.0, e)) - hAt(q + vec2(0.0, e))));
  float wet = 1.0 - smoothstep(uWy - 0.05, uWy + 0.35, vW.y);                                           /* the bank darkens where the water wets it */
  // spring grass: fresh yellow-green on the sunny slopes, deeper green in the hollows; clover patches; on the
  // stream bed under the water, sand and pebbles
  float n1 = vnoise(q * 0.07), n2 = vnoise(q * 0.31 + 4.0), n3 = vnoise(q * 1.7 + 9.0);
  vec3 grass = mix(vec3(0.17, 0.29, 0.09), vec3(0.37, 0.47, 0.16), n1) * (0.78 + 0.32 * n2) * (0.88 + 0.18 * n3);
  { vec2 bq = mat2(0.8, -0.6, 0.6, 0.8) * q; float bf = 1.0 - smoothstep(0.02, 0.12, fwidth(bq.x * 9.0));   /* blades: fine streaks of light and shade, only where they resolve */
    float bl = vnoise(bq * vec2(9.0, 1.6)) * 0.6 + vnoise(bq * vec2(23.0, 3.5)) * 0.4; grass *= mix(1.0, 0.72 + 0.5 * bl, bf); }
  float hill = smoothstep(20.0, 60.0, vW.y - uWy);                                                      /* far hills: woods, bluer */
  grass = mix(grass, vec3(0.16, 0.27, 0.13) * (0.8 + 0.4 * vnoise(q * 0.05 + 2.0)), hill);
  vec3 bed = mix(vec3(0.42, 0.38, 0.30), vec3(0.30, 0.29, 0.25), vnoise(q * 0.9)) * (0.8 + 0.3 * step(0.6, vnoise(q * 3.3)));
  vec3 alb = mix(grass, bed, smoothstep(uWy + 0.15, uWy - 0.25, vW.y));
  { float band = smoothstep(uWy + 1.25, uWy + 0.45, vW.y) * (1.0 - hill);                             /* the stony margin of the stream, moss between */
    if (band > 2.0) { vec3 cb = cobble(q * 1.4 + 0.35 * vec2(vnoise(q * 0.6), vnoise(q * 0.6 + 5.0))); float af = 1.0 - smoothstep(0.08, 0.45, fwidth(q.x) * 1.4), big = step(1.0 - 0.45 * band, fract(cb.y * 5.3)), Rr = 0.3 + 0.15 * fract(cb.y * 11.3), st = smoothstep(0.0, 0.08, cb.x) * (1.0 - smoothstep(Rr - 0.05, Rr, cb.z)) * big;
      vec3 stn = mix(alb * vec3(0.8, 0.85, 0.7) * (0.8 + 0.2 * smoothstep(Rr, Rr + 0.2, cb.z + (1.0 - big))), stoneCol(cb.y) * (1.1 - 0.36 * (cb.z / Rr) * (cb.z / Rr)), st);
      stn = mix(stn, vec3(0.22, 0.32, 0.11), smoothstep(0.55, 0.8, vnoise(q * 0.8 + cb.y)) * 0.7 * st);     /* moss on the stones */
      alb = mix(alb, mix(alb * 0.9, stn, af), smoothstep(0.0, 0.3, band)); }
    vec3 marg = mix(vec3(0.36, 0.34, 0.27), vec3(0.24, 0.30, 0.12), smoothstep(0.35, 0.7, vnoise(q * 0.45))) * (0.8 + 0.3 * vnoise(q * 3.1));   /* damp gravel and moss at the margin */
    alb = mix(alb, marg, band * smoothstep(0.3, 0.7, vnoise(q * 0.25 + 3.0) + 0.3 * band)); }
  alb *= 1.0 - 0.45 * wet * step(uWy - 0.05, vW.y);
  if (d < 40.0) {                                                                                       /* close by: wildflowers and fallen petals on the grass */
    vec2 g = q * 3.0, gi = floor(g); float hv = fract(sin(dot(gi, vec2(12.9898, 78.233))) * 43758.5453), r = length(fract(g) - 0.5 - (vec2(fract(hv * 7.3), fract(hv * 3.1)) - 0.5) * 0.5);
    float fw = fwidth(g.x), on = (1.0 - smoothstep(0.09 - fw, 0.09 + fw, r)) * (1.0 - smoothstep(0.15, 0.4, fw)) * step(uWy + 0.3, vW.y);
    vec3 fc = hv < 0.04 ? vec3(0.95, 0.93, 0.85) : hv < 0.06 ? vec3(0.95, 0.82, 0.25) : hv < 0.06 + 0.16 * uBloom ? vec3(0.96, 0.7, 0.78) : alb;
    alb = mix(alb, fc, on); }
  float sh = texture2D(tS, (q - uHBox.xy) / uHBox.zw).r;                                               /* the trees' shade, dappled */
  float fleck = smoothstep(0.58, 0.72, vnoise(q * 2.4 + vec2(sin(uTime * 0.5), cos(uTime * 0.37)) * 0.18) * 0.7 + vnoise(q * 0.9) * 0.3);   /* sun flecks through gaps in the blossom */
  float ndl = max(dot(N, uSun), 0.0) * (1.0 - 0.66 * sh * (1.0 - 0.85 * fleck)), sky = (0.5 + 0.5 * N.y) * (1.0 - 0.3 * sh);
  vec3 col = alb * (vec3(1.0, 0.96, 0.88) * 1.25 * ndl + vec3(0.48, 0.58, 0.72) * 0.42 * sky);
  // aerial perspective: the far hills fade blue into the haze of a spring morning (never within the stage's reach)
  float fa = pow(smoothstep(50.0, 950.0, d), 0.75) * 0.9; col = mix(col,vec3(dot(col,vec3(.27,.61,.12))),.29*smoothstep(18.,102.,d));
  col = mix(col, uBg * vec3(0.97, 0.99, 1.02), fa);   /* aerial perspective: the far orchards and hills paler and bluer, fold behind fold */
  gl_FragColor = vec4(col, 1.0);
}` }));
    m.frustumCulled = false; m.renderOrder = -6; stage.world.add(m); this.terrain = m;
  }
  // the sky of a spring morning: deep azure overhead, warm and pale at the horizon, the sun high to one side with
  // its glow, slow fair-weather clouds; ranges of blue hills fold away on the horizon, each farther one paler
  buildSky(stage) {
    const U = { ...stage.shared, ...this.u };
    const m = new THREE.Mesh(new THREE.SphereGeometry(840, 64, 32), new THREE.ShaderMaterial({ uniforms: U, side: THREE.BackSide, depthWrite: false,
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uSun, uBg; uniform float uTime; varying vec3 vD;
${NOISE}
float ridge(float az, float s, float h, float o) { return h * (0.55 * fbm(vec2(az * s + o, o)) + 0.45 * abs(sin(az * s * 0.7 + o))); }
void main() { vec3 d = normalize(vD); float y = d.y, az = atan(d.z, d.x);
  vec3 zen = vec3(0.16, 0.34, 0.70), hor = vec3(0.80, 0.84, 0.90);
  vec3 col = mix(hor, zen, pow(clamp(y, 0.0, 1.0), 0.45));
  float sd = max(dot(d, normalize(uSun)), 0.0);
  col += vec3(1.0, 0.92, 0.78) * (pow(sd, 6.0) * 0.18 + pow(sd, 60.0) * 0.4) + vec3(1.0, 0.98, 0.92) * smoothstep(0.9993, 0.9997, sd) * 3.0;
  if (y > 0.02) { vec2 c = d.xz / (y + 0.12) * 1.4 + vec2(uTime * 0.004, 0.0);                       /* cumulus: lit tops, soft grey bases */
    float cl = smoothstep(0.6, 0.82, fbm(c * 1.1) * 0.75 + vnoise(c * 4.0) * 0.25) * smoothstep(0.02, 0.16, y) * (1.0 - smoothstep(0.55, 0.9, y));
    float lit = 0.75 + 0.35 * fbm(c * 1.3 + normalize(uSun).xz * 0.15);
    col = mix(col, mix(vec3(0.72, 0.74, 0.80), vec3(1.0, 0.99, 0.96), lit) * (0.9 + 0.2 * sd), cl * 0.85); }
  // the folds of distant hills (远山): three ranges, the nearest darkest and greenest
  // the mountains of the gorge: forested ranges, and the tall rock pillars rising out of them (as along the
  // streams of Wuyi), each range paler with distance, mist lying white in the valleys at their feet
  for (int i = 0; i < 3; i++) { float fi = 2.0 - float(i);
    float top = 0.014 + ridge(az, 3.0 + fi * 2.0, 0.085 - fi * 0.02, fi * 7.3);
    float cell = az * (7.0 + fi * 4.0) + fi * 3.7, ci = floor(cell), cx = fract(cell) - 0.5, hv = fract(sin(ci * 12.9898 + fi * 78.233) * 43758.5453);
    float w = 0.1 + 0.13 * fract(hv * 7.1), u = clamp(abs(cx) / w + 0.25 * (fbm(vec2(y * 70.0, ci)) - 0.5), 0.0, 1.0);
    float pil = hv < 0.42 ? (0.09 + 0.12 * fract(hv * 3.3)) * (1.0 - fi * 0.22) * (1.0 - pow(u, 3.0)) * step(u, 0.999) : 0.0;
    float isP = step(top, 0.012 + pil); top = max(top, 0.012 + pil * (0.94 + 0.06 * fbm(vec2(az * 60.0, fi))));
    if (y < top) { float hh = clamp(y / top, 0.0, 1.0), fn = fbm(vec2(az * 45.0 + fi * 3.0, y * 60.0));
      vec3 green = mix(vec3(0.13, 0.22, 0.13), vec3(0.27, 0.37, 0.20), fn);
      vec3 rock = mix(vec3(0.46, 0.38, 0.31), vec3(0.32, 0.29, 0.26), fbm(vec2(az * 90.0, y * 25.0)));
      vec3 hc = mix(green, rock, isP * smoothstep(0.4, 0.65, fbm(vec2(az * 70.0, y * 14.0 + fi))) * 0.5);   /* bare cliff on the pillars, trees clinging */
      hc *= 0.9 + 0.25 * smoothstep(0.3, 1.0, hh);                                                       /* lit tops */
      hc = mix(hc, hor, 0.04 + 0.2 * fi);
      hc = mix(hc, vec3(0.9, 0.92, 0.94), (1.0 - smoothstep(0.0, 0.3 + 0.1 * fi, hh)) * (0.55 - 0.12 * fi));   /* mist at their feet */
      col = mix(col, hc, 1.0 - smoothstep(top - 0.0025, top, y)); } }
  col = mix(col, uBg, smoothstep(0.03, -0.02, y));
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -9.5; stage.world.add(m); this.sky = m;
  }
  // the stream: clear spring water over sand and pebbles — it mirrors the trees and the sky (Fresnel), the bed shows
  // through where it is shallow, wind ripples run on it, petals float down on the current, and each note lands
  // on it as a spreading ring
  buildWater(stage) {
    this.mirror = new Mirror(0.5); this.mirror.y = this.wy; this.level = this.wy;
    const FL = this.flow, U = { ...stage.shared, ...this.u, ...this.mirror.u, tFlow: { value: FL.tex }, uFlowBox: { value: FL.box }, uFlowN: { value: FL.size } };
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: U, transparent: false, depthWrite: true,
      vertexShader: /* glsl */`uniform float uWy; varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); w.y = uWy; vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}
uniform vec3 uCam, uSun, uBg; uniform float uTime, uWy, uBloom; uniform vec4 uLand[16]; uniform vec2 uHN; uniform vec4 uHBox; uniform sampler2D tH; varying vec3 vW;
${NOISE}
${MIRROR_GLSL}
${FLOW_GLSL}
${COBBLE_GLSL}
float hAt(vec2 p) { return texture2D(tH, (p - uHBox.xy) / uHBox.zw * (uHN - 1.0) / uHN + 0.5 / uHN).r; }
void main() {
  vec2 q = vW.xz; float depth = uWy - hAt(q); if (depth < -0.02) discard;
  vec3 V = normalize(uCam - vW); float d = length(uCam - vW);
  vec4 fl = flowAt(q); float s = fl.y, n = fl.z;                                                       /* along / across the stream */
  float sp = 0.55 * (1.0 - smoothstep(4.0, 11.0, abs(n)));                                              /* the current: fastest mid-stream */
  // ripples: wavelets carried on the current and stirred by the wind, finer ones on top
  vec2 rp = vec2(s - uTime * sp * 1.4, n);
  vec2 gr = vec2(vnoise(rp * 1.3 + vec2(0.0, uTime * 0.3)) - vnoise(rp * 1.3 + vec2(0.6, uTime * 0.3)), vnoise(rp * 1.3 + vec2(3.0, 0.0)) - vnoise(rp * 1.3 + vec2(3.0, 0.6)));
  gr += 0.5 * vec2(vnoise(q * 4.1 + uTime * 0.7) - 0.5, vnoise(q * 4.1 - uTime * 0.6 + 7.0) - 0.5);
  vec4 streamNote=acousticAt(.04*length(q-uEmitter.xz));
  gr*=.81+.38*streamNote.y+.27*streamNote.z;
  vec2 gr0 = gr;   // the wavelets alone: the sun's glint follows these, not the note rings (see below)
  // the rings where notes land: a wave packet running outward, fading as it spreads
  for (int i = 0; i < 16; i++) { vec4 L = uLand[i]; float a = uTime - L.w; if (a < 0.0 || a > 4.0) continue;
    vec2 dv = q - L.xz; float r = length(dv), x = r - a * 0.9; float w = exp(-x * x / 0.03) * exp(-a * 0.8) * L.y;
    gr += dv / max(r, 1e-3) * cos(x * 28.0) * w * 1.6; }
  float fade = 1.0 - smoothstep(0.1, 0.8, fwidth(q.x) * 6.0);
  vec3 N = normalize(vec3(gr.x * 0.08 * fade, 1.0, gr.y * 0.08 * fade));
  float nv = max(dot(N, V), 0.0), F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  vec3 R = reflect(-V, N), R0 = reflect(-V, normalize(vec3(gr0.x * 0.08 * fade, 1.0, gr0.y * 0.08 * fade)));
  vec3 skyR = mix(vec3(0.86, 0.85, 0.86), vec3(0.22, 0.4, 0.72), pow(clamp(R.y, 0.0, 1.0), 0.55)) + vec3(1.0, 0.95, 0.85) * pow(max(dot(R0, normalize(uSun)), 0.0), 400.0) * 4.0;
  vec2 grM = gr0 + 0.35 * (gr - gr0);   // the rings bend the mirrored world only gently: fully, they swept the sun's image on and off
  vec3 mir = mirrorAt(vW, vec2(grM.x, grM.y) * 0.08 * fade * 0.03, 0.002 + 0.006 * length(grM));
  vec3 refl = uRefOn > 0.5 ? mir : skyR;
  // what shows through: the bed (seen through the water, greener and darker with depth), a faint caustic net
  // the bed: rounded stones of every size and colour, clear to see, wavering under the ripples (refraction)
  vec2 bq = q + gr * 0.06 * depth - V.xz / max(V.y, 0.25) * depth * 0.25;
  vec2 wq = bq + 0.35 * vec2(vnoise(bq * 0.7), vnoise(bq * 0.7 + 5.0));                                 /* irregular, not a pavement */
  vec3 cb = cobble(wq * 0.75), cb2 = cobble(wq * 3.7 + 11.0); float af = 1.0 - smoothstep(0.08, 0.45, fwidth(bq.x) * 2.2);
  float big = step(0.5, fract(cb.y * 3.7)), Rr = 0.22 + 0.32 * fract(cb.y * 11.3);                       /* only some cells hold a stone, each rounded; gravel between */
  float fw = fwidth(cb.z) * 1.5 + 0.06, st = smoothstep(0.0, 0.12, cb.x) * (1.0 - smoothstep(Rr - fw, Rr, cb.z)) * big * 0.75;
  float gv = vnoise(wq * 9.0), gv2 = vnoise(wq * 23.0);
  vec3 small = vec3(0.43, 0.39, 0.31) * (0.8 + 0.3 * gv) * (0.9 + 0.15 * gv2);
  vec3 bed = mix(small * (0.75 + 0.25 * smoothstep(Rr, Rr + 0.15, cb.z + (1.0 - big))), stoneCol(cb.y) * (1.1 - 0.9 * (cb.z / Rr) * (cb.z / Rr) * 0.4), st);   /* a soft shadow round each stone's foot */   /* a soft shadow at each stone's foot */
  bed = mix(vec3(0.33, 0.31, 0.26), bed, af) * (0.9 + 0.15 * vnoise(q * 0.3));
  float cau = pow(1.0 - abs(vnoise(q * 1.6 + vec2(uTime * 0.25, 0.0)) - vnoise(q * 1.6 + vec2(0.0, uTime * 0.21) + 4.0)), 8.0);
  float path = depth / max(nv, 0.15);
  vec3 trans = exp(-path * vec3(0.42, 0.1, 0.13));                                                     /* clear spring water: red goes first — turquoise */
  vec3 under = bed * (1.0 + 0.7 * cau * exp(-depth * 0.7) * fade) * trans * vec3(0.9, 1.0, 1.0) + vec3(0.03, 0.2, 0.2) * (1.0 - trans.g);
  float bedAA=1.-smoothstep(.015,.086,length(fwidth(wq)));
  under*=1.-.24*af*big*smoothstep(Rr*.64,Rr,cb.z)*(1.-smoothstep(Rr,Rr+.17,cb.z));
  under+=vec3(.12,.092,.051)*st*bedAA*cau*trans;
  float mineral=mix(.45,smoothstep(.36,.74,gv2),bedAA)*af;
  under*=mix(vec3(1.),vec3(.68,.88,.91),smoothstep(.45,2.7,path));
  under+=vec3(.16,.185,.117)*mineral*cau*streamNote.z*fade*trans;
  vec3 col=mix(under,refl,F);
  // sun glints on the wavelets. Taken off the wavelets only: with the note rings in the normal, the sun's mirror image
  // snapped on and off with every landing note — a bloom-sized patch of light strobing at the tempo (photosensitivity)
  col += vec3(1.0, 0.96, 0.85) * pow(max(dot(R0, normalize(uSun)), 0.0), 900.0) * 2.4 * fade;
  // Broken reflections of the flowering canopy crossing the moving stream.
  float dap=fbm(vec2(s*0.42-uTime*0.046,n*.68)+0.41*R0.xz);
  col*=mix(vec3(.56,.73,.77),vec3(1.17,1.07,.92),smoothstep(.32,.69,dap));
  col+=vec3(.26,.18,.09)*smoothstep(.61,.82,dap)*fade;
  // petals floating down the stream, more as the trees open
  if (d < 70.0) { vec2 pq = vec2(s - uTime * sp, n) * 2.2; vec2 pi = floor(pq); float hv = fract(sin(dot(pi, vec2(41.3, 289.1))) * 43758.5453);
    if (hv < (0.015 + 0.06 * uBloom) * (1.0 + 2.5 * smoothstep(6.0, 12.0, abs(n))) * (1.0 - smoothstep(25.0, 45.0, d))) { vec2 c = fract(pq) - 0.5 - (vec2(fract(hv * 13.1), fract(hv * 31.7)) - 0.5) * 0.4; float an = hv * 40.0 + uTime * 0.1 * (hv - 0.1);
      vec2 r2 = mat2(cos(an), -sin(an), sin(an), cos(an)) * c; r2.y += 0.03;
      float pw = 0.07 * (1.0 - smoothstep(-0.12, 0.13, r2.y)) * smoothstep(-0.16, -0.08, r2.y) + 0.02, fw = fwidth(pq.x) * 1.2;
      float pet = (1.0 - smoothstep(pw - fw, pw + fw, abs(r2.x))) * (1.0 - smoothstep(0.12, 0.14 + fw, abs(r2.y))) * (1.0 - smoothstep(0.2, 0.6, fw));
      col = mix(col, vec3(0.98, 0.78, 0.82) * (0.75 + 0.35 * max(uSun.y, 0.0)), pet * 0.95); } }
  col = mix(col,vec3(dot(col,vec3(.27,.61,.12))),.29*smoothstep(18.,102.,d));
  col = mix(col, uBg * vec3(0.97, 0.99, 1.02), pow(smoothstep(50.0, 950.0, d), 0.75) * 0.9);
  gl_FragColor = vec4(col, 1.0);
}` }));
    m.frustumCulled = false; m.renderOrder = -5; m.scale.set(900, 1, 900); stage.world.add(m); this.water = m;
    this.mirror.hide = [m];
  }
  // boulders at the water's edge and a few out in the stream: rounded by the water, mossy on top, dark and wet where
  // the stream touches them; scattered singly, never heaped
  buildRocks(stage) {
    const F = stage.path.frames, r = rng(808), L = []; let acc = 0; for (let i = 1; i < F.length; i++) { acc += F[i].p.distanceTo(F[i - 1].p); L.push(acc); }
    const tpl = [3, 7, 13].map(sd => { const g = new THREE.IcosahedronGeometry(1, 2), p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { const v = new THREE.Vector3().fromBufferAttribute(p, i), k = 1 + 0.45 * (fbm(v.x * 1.1 + sd, v.z * 1.1 + v.y * 0.9) - 0.5) + 0.12 * (vnoise(v.x * 3 + sd, v.y * 3 + v.z * 2) - 0.5);
        v.multiplyScalar(k); v.y = v.y > 0 ? Math.min(v.y, 0.75) * 0.55 : v.y * 0.4; p.setXYZ(i, v.x, v.y, v.z * 0.85); }
      g.computeVertexNormals(); return g; });
    const rocks = [];
    for (let sd = 0; sd < acc; sd += 2.6) { const i = L.findIndex(v => v >= sd); if (i < 0) break; const fr = F[i], bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).setY(0).normalize();
      for (const side of [-1, 1]) { const mid = r() < 0.06, roll = r(); if (!mid && roll > 0.55) continue;
        const p = fr.p.clone().addScaledVector(bin, side * (mid ? 4 + 5 * r() : 11.5 + 5.5 * r())).addScaledVector(fr.tan, (r() - 0.5) * 2.5), sz = (mid ? 0.7 : 0.5) + (mid ? 0.6 : 1.1) * Math.pow(r(), 1.4);
        if (rocks.some(q => (q.x - p.x) ** 2 + (q.z - p.z) ** 2 < (q.s + sz + 1.6) ** 2)) continue;
        rocks.push({ x: p.x, z: p.z, s: sz, y: this.height(p.x, p.z) - 0.2 * sz, rot: r() * 6.28, k: rocks.length % 3, tilt: (r() - 0.5) * 0.3 }); } }
    this.rocks = rocks;
    const mat = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`varying vec3 vW, vN, vL; void main() { mat4 M = modelMatrix * instanceMatrix; vL = position + vec3(M[3][0], 0.0, M[3][2]) * 0.37; vec4 w = M * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(M) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uSun, uBg; uniform float uWy; uniform vec4 uHBox; uniform sampler2D tS; varying vec3 vW, vN, vL;
${NOISE}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); float d = length(uCam - vW);
  float n1 = fbm(vL.xz * 2.2 + vL.y * 1.7), n2 = vnoise(vL.xy * 9.0 + vL.z * 5.0);
  vec3 alb = mix(vec3(0.44, 0.41, 0.36), vec3(0.30, 0.30, 0.29), n1) * (0.85 + 0.25 * n2);                  /* weathered granite, flecked */
  float moss = smoothstep(0.72, 0.95, N.y + 0.4 * (n1 - 0.5)) * smoothstep(uWy + 0.15, uWy + 0.45, vW.y);
  alb = mix(alb, mix(vec3(0.20, 0.26, 0.10), vec3(0.32, 0.36, 0.15), n2), moss * 0.55);
  float wet = 1.0 - smoothstep(uWy - 0.02, uWy + 0.25, vW.y); alb *= 1.0 - 0.45 * wet;
  float sh = texture2D(tS, (vW.xz - uHBox.xy) / uHBox.zw).r;
  float ndl = max(dot(N, uSun), 0.0) * (1.0 - 0.6 * sh), sky = (0.55 + 0.45 * N.y) * (1.0 - 0.3 * sh);
  vec3 col = alb * (vec3(1.0, 0.96, 0.88) * 1.25 * ndl + vec3(0.48, 0.58, 0.72) * 0.42 * sky);
  col += vec3(0.9, 0.95, 1.0) * pow(max(dot(reflect(-V, N), uSun), 0.0), 40.0) * 0.25 * wet * (1.0 - sh);   /* wet sheen */
  col = mix(col,vec3(dot(col,vec3(.27,.61,.12))),.29*smoothstep(18.,102.,d));
  col = mix(col, uBg * vec3(0.97, 0.99, 1.02), pow(smoothstep(50.0, 950.0, d), 0.75) * 0.9);
  gl_FragColor = vec4(col, 1.0); }` });
    const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), Sc = new THREE.Vector3();
    tpl.forEach((g, k) => { const list = rocks.filter(q => q.k === k); if (!list.length) return; const im = new THREE.InstancedMesh(g, mat, list.length);
      list.forEach((q, j) => im.setMatrixAt(j, M4.compose(P.set(q.x, q.y, q.z), Q.setFromEuler(E.set(q.tilt, q.rot, q.tilt * 0.6)), Sc.set(q.s * 1.15, q.s, q.s))));
      im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; im.renderOrder = -4; stage.world.add(im); });
  }
  placeTrees(stage) {
    const F = stage.path.frames, r = rng(717), L = []; let acc = 0; for (let i = 1; i < F.length; i++) { acc += F[i].p.distanceTo(F[i - 1].p); L.push(acc); }
    this.trees = [];
    const tryAt = (p, s, far, lean, toward) => { const d = this.rf.dist(p.x, p.z); if (d < 16.5 || d > (far ? 220 : 80)) return;
      if (this.trees.some(T => (T.x - p.x) ** 2 + (T.z - p.z) ** 2 < (far ? 196 : 90))) return; this.trees.push({ x: p.x, z: p.z, s, far, lean, toward }); };
    for (let sd = 0; sd < acc && this.trees.length < 330; sd += 5) { const i = L.findIndex(v => v >= sd); if (i < 0) break; const fr = F[i], bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).setY(0).normalize();
      for (const side of [-1, 1]) { const tw = bin.clone().multiplyScalar(-side);
        if (r() < 0.92) tryAt(fr.p.clone().addScaledVector(bin, side * (17.5 + 3 * r())).addScaledVector(fr.tan, (r() - 0.5) * 5), 2.05 + 0.6 * r(), false, 0.2 + 0.14 * r(), tw);   // the row on the bank, leaning out over the water
        if (r() < 0.97) tryAt(fr.p.clone().addScaledVector(bin, side * (28 + 14 * r())).addScaledVector(fr.tan, (r() - 0.5) * 8), 1.75 + 0.5 * r(), false, 0.08 * r(), tw);
        if (r() < 0.9) tryAt(fr.p.clone().addScaledVector(bin, side * (46 + 30 * r())).addScaledVector(fr.tan, (r() - 0.5) * 8), 1.6 + 0.4 * r(), false, 0.05 * r(), tw);
        if (r() < 0.35) tryAt(fr.p.clone().addScaledVector(bin, side * (80 + 120 * r())), 1.5 + 0.4 * r(), true, 0, tw); } }
    const Yax = new THREE.Vector3(0, 1, 0);
    for (const T of this.trees) { T.y = this.height(T.x, T.z); T.rot = r() * 6.28; T.t = nearestTime(stage, T);
      const ax = new THREE.Vector3(T.toward.z, 0, -T.toward.x); T.q = new THREE.Quaternion().setFromAxisAngle(ax, T.lean).multiply(new THREE.Quaternion().setFromAxisAngle(Yax, T.rot)); }
  }
  buildTrees(stage) {
    const tpl = [11, 23, 37, 41, 53].map(s => peachTree(s));
    this.tpl = tpl;
    const barkM = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec2 aQ; varying vec3 vW, vN, vL; varying float vId; void main() { vId = aQ.x; vL = position; mat4 M = modelMatrix;
  #ifdef USE_INSTANCING
  M = M * instanceMatrix;
  #endif
  vec4 w = M * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(M) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uSun, uBg; varying vec3 vW, vN, vL; varying float vId;
${NOISE}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); if (dot(N, V) < 0.0) N = -N; float d = length(uCam - vW);
  // peach bark: dark red-brown, glossy, ringed with horizontal lenticels; the young twigs redder
  float len = smoothstep(0.75, 0.95, vnoise(vec2(vL.y * 60.0, atan(vL.z, vL.x) * 2.0)));
  vec3 alb = mix(vec3(0.16, 0.09, 0.07), vec3(0.33, 0.14, 0.11), vId) * (0.85 + 0.25 * vnoise(vL.xz * 9.0 + vL.y * 3.0)) * (1.0 - 0.3 * len);
  float ndl = max(dot(N, uSun), 0.0);
  vec3 col = alb * (vec3(1.0, 0.95, 0.86) * 0.95 * ndl + vec3(0.5, 0.58, 0.7) * 0.4 * (0.6 + 0.4 * N.y)) + vec3(0.9, 0.9, 1.0) * pow(max(dot(reflect(-V, N), uSun), 0.0), 30.0) * 0.06;
  col = mix(col,vec3(dot(col,vec3(.27,.61,.12))),.29*smoothstep(18.,102.,d));
  col = mix(col, uBg * vec3(0.97, 0.99, 1.02), pow(smoothstep(50.0, 950.0, d), 0.75) * 0.9);
  gl_FragColor = vec4(col, 1.0); }` });
    // the trees, one instanced mesh per template
    const byT = tpl.map(() => []); this.trees.forEach((T, i) => { T.k = i % tpl.length; byT[T.k].push(T); T.top = T.y + tpl[T.k].top * T.s * Math.cos(T.lean); T.R = tpl[T.k].R * T.s;
      const sh = Math.sin(T.lean) * tpl[T.k].top * T.s * 0.6; T.cx = T.x + T.toward.x * sh; T.cz = T.z + T.toward.z * sh; });   // where the crown is, leaning
    const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), Sc = new THREE.Vector3(), P = new THREE.Vector3(), Yax = new THREE.Vector3(0, 1, 0);
    this.barks = tpl.map((tp, k) => { const list = byT[k]; if (!list.length) return null; const im = new THREE.InstancedMesh(tp.g, barkM, list.length);
      list.forEach((T, j) => { im.setMatrixAt(j, M4.compose(P.set(T.x, T.y, T.z), T.q, Sc.setScalar(T.s))); });
      im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; im.renderOrder = -4; stage.world.add(im); return im; });
    // the blossoms: one quad each, set along the young wood of every tree
    let n = 0; for (const T of this.trees) n += T.far ? Math.ceil(tpl[T.k].flowers.length / 2) : tpl[T.k].flowers.length;
    const aP = new Float32Array(n * 4), aN = new Float32Array(n * 4), o = new THREE.Vector3(), nn = new THREE.Vector3(); let c = 0; const r = rng(5);
    for (const T of this.trees) { Q.copy(T.q);
      for (let fi = 0; fi < tpl[T.k].flowers.length; fi += T.far ? 2 : 1) { const f = tpl[T.k].flowers[fi]; o.set(f[0], f[1], f[2]).multiplyScalar(T.s).applyQuaternion(Q); nn.set(f[3], f[4], f[5]).normalize().applyQuaternion(Q);
        aP.set([T.x + o.x, T.y + o.y, T.z + o.z, r()], c * 4); aN.set([nn.x, nn.y, nn.z, f[7] + (f[6] >= 6 ? 2 : 0)], c * 4); c++; } }
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aP', new THREE.InstancedBufferAttribute(aP, 4)); g.setAttribute('aN', new THREE.InstancedBufferAttribute(aN, 4)); g.instanceCount = n;
    const fm = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, transparent: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec4 aP, aN; uniform vec3 uCam, uSun, uBloomP; uniform float uTime, uBloom, uBloomT, uPixel; varying vec2 vUv; varying float vO, vSd, vDeep, vLit, vTip, vSz;
void main() {
  vec3 p = aP.xyz, V = normalize(uCam - p); float d = length(uCam - p), sd = aP.w, deep = fract(aN.w), tip = step(1.5, aN.w);
  // how far open: the orchard's state, each blossom a little ahead or behind; the climax's wave of full bloom
  float wave = smoothstep(0.0, 9.0, (uTime - uBloomT) * 26.0 - length(p.xz - uBloomP.xz));
  float o = clamp(mix(uBloom, 1.0, wave) * 1.35 - 0.35 * sd - 0.15 * tip, 0.0, 1.0);
  // facing: each looks out from its twig, turned partly toward the eye so the five petals read
  vec3 n = normalize(mix(normalize(aN.xyz), V, 0.45));
  vec3 a = normalize(cross(n, abs(n.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), b = cross(n, a);
  float an = sd * 6.2832; vec3 a2 = a * cos(an) + b * sin(an), b2 = cross(n, a2);
  float size = mix(0.08, 0.22, smoothstep(0.0, 0.7, o)) * (0.85 + 0.3 * fract(sd * 7.7));
  float px = size * uPixel * 900.0 / max(d, 0.5); float grow = max(1.0, 1.6 / max(px, 1e-3));              /* never smaller than ~1.6 px: it dims instead */
  vSz = px;
  vec3 w = p + (a2 * position.x + b2 * position.y) * size * grow;
  vUv = position.xy; vO = o; vSd = sd; vDeep = deep; vTip = tip;
  float ndl = dot(normalize(aN.xyz), uSun);
  vLit = (0.55 + 0.45 * max(ndl, 0.0)) * (1.0 - 0.45 * (1.0 - deep)) + 0.35 * pow(max(dot(-V, uSun), 0.0), 3.0);   /* backlit petals glow: light comes through them */
  vLit /= grow * grow;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`,
      fragmentShader: /* glsl */`uniform vec3 uBg, uCam; varying vec2 vUv; varying float vO, vSd, vDeep, vLit, vTip, vSz;
void main() {
  vec2 q = vUv; float r = length(q), th = atan(q.y, q.x);
  // five petals: each a rounded, slightly cupped obovate shape with a tiny notch at its tip; a bud is a closed pink drop
  float k = fract(th / 1.2566 + 0.5) - 0.5, pr = cos(k * 3.1416 * mix(1.6, 1.0, vO));
  float notch = 1.0 - 0.12 * exp(-k * k * 200.0);
  float R = mix(0.42, 0.98, vO) * mix(1.0, pr * notch, smoothstep(0.15, 0.6, vO));
  float fw = max(fwidth(r), 1e-3) * 1.2;
  float a = 1.0 - smoothstep(R - fw, R + fw, r);
  if (vSz < 2.5) a = 1.0 - smoothstep(0.55, 0.75, r);                                                    /* far: the mean of the flower, no pattern to alias */
  if (a < 0.4) discard;
  vec3 pale = vec3(1.0, 0.86, 0.9), deep = vec3(0.93, 0.45, 0.6), bud = vec3(0.86, 0.3, 0.45);
  vec3 col = mix(deep, pale, smoothstep(0.1, 0.8, r));                                                   /* petals deepen to the heart */
  col = mix(bud, col, smoothstep(0.1, 0.55, vO));
  float vein = 0.06 * smoothstep(0.6, 1.0, abs(sin(th * 20.0))) * smoothstep(0.2, 0.8, r);
  col *= 1.0 - vein;
  if (vO > 0.5 && vSz > 4.0) { float st = smoothstep(0.32, 0.28, r) * smoothstep(0.7, 1.0, abs(sin(th * 9.0 + vSd * 20.0)));   /* the stamens: a ring of fine filaments, gold-tipped */
    col = mix(col, vec3(0.95, 0.75, 0.3), st * 0.8); col = mix(col, vec3(0.8, 0.2, 0.35), smoothstep(0.1, 0.0, r)); }
  col *= vLit * 1.15 * (0.92 + 0.16 * vSd);
  gl_FragColor = vec4(col, 1.0);
}` });
    const fl = new THREE.Mesh(g, fm); fl.frustumCulled = false; fl.renderOrder = -3; stage.world.add(fl); this.flowers = fl;
    this.barkM = barkM;
  }
  // the orchard beyond: peach trees over the whole meadow and up the hills, in groves with clearings between; and
  // in every crown, near or far, the mass of blossom — clusters of florets (one card each, turned to the eye) set
  // inside the crown, so a tree reads as a full pink cloud and the single flowers of the near trees sit on it
  buildForest(stage) {
    const RF = this.rf, r = rng(4242), F = [], near = this.trees.filter(T => !T.far);
    for (let z = RF.z0; z < RF.z1; z += 7.5) for (let x = RF.x0; x < RF.x1; x += 7.5) {
      const px = x + (r() - 0.5) * 6, pz = z + (r() - 0.5) * 6, d = RF.dist(px, pz); if (d < 27 || d > 520) continue; if (d > 260 && r() < 0.45) continue;
      if (vnoise(px * 0.011 + 3, pz * 0.011) < (d > 110 ? 0.2 : 0.32) + 0.15 * r()) continue;                              // groves, with clearings of meadow between
      const y = this.height(px, pz); if (y < this.wy + 0.6) continue;
      if (d < 95 && near.some(T => (T.x - px) ** 2 + (T.z - pz) ** 2 < 49)) continue;
      const sc = 1.35 + 0.6 * r(); F.push({ x: px, z: pz, y, s: sc, cx: px, cz: pz, R: 2.1 * sc, top: y + 3.9 * sc, rot: r() * 6.28, d }); }
    for (let i = F.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [F[i], F[j]] = [F[j], F[i]]; }   // thin evenly if there are too many
    F.sort((a, b) => a.d - b.d); F.length = Math.min(F.length, 15000);
    this.forest = F; this.forestNear = F.filter(T => T.d < 80);
    // their wood: a short trunk and four limbs in an open vase
    { const parts = [], _up = new THREE.Vector3(0, 1, 0), _q = new THREE.Quaternion();
      const seg = (a, b, r0, r1, id) => { const L = a.distanceTo(b), g = new THREE.CylinderGeometry(r1, r0, L, 5, 1, true); g.translate(0, L / 2, 0); g.applyQuaternion(_q.setFromUnitVectors(_up, b.clone().sub(a).normalize())); g.translate(a.x, a.y, a.z); parts.push([g, id]); };
      const t0 = new THREE.Vector3(0, -0.3, 0), t1 = new THREE.Vector3(0, 1.0, 0); seg(t0, t1, 0.16, 0.12, 0);
      for (let k = 0; k < 4; k++) { const a = k * 1.57 + 0.4, m = new THREE.Vector3(Math.cos(a) * 0.9, 2.1, Math.sin(a) * 0.9), e = new THREE.Vector3(Math.cos(a + 0.3) * 1.7, 3.0, Math.sin(a + 0.3) * 1.7);
        seg(t1, m, 0.1, 0.06, 0); seg(m, e, 0.06, 0.025, 1); }
      const FT = F.filter(T => T.d < 230), im = new THREE.InstancedMesh(mergeParts(parts), this.barkM, FT.length), M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3(), Yax = new THREE.Vector3(0, 1, 0);
      FT.forEach((T, j) => im.setMatrixAt(j, M4.compose(P.set(T.x, T.y, T.z), Q.setFromAxisAngle(Yax, T.rot), Sc.setScalar(T.s))));   // far off, the wood is hidden under the blossom
      im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; im.renderOrder = -4; stage.world.add(im); this.forestBark = im; }
    // the blossom clusters
    const C = [], tpl = this.tpl, o = new THREE.Vector3(), c0 = new THREE.Vector3();
    const cyOf = tp => { if (tp._cy == null) { let cy = 0; for (const f of tp.flowers) cy += f[1]; tp._cy = cy / Math.max(1, tp.flowers.length); } return tp._cy; };
    for (const T of this.trees) { const tp = tpl[T.k], cy = cyOf(tp), step = T.far ? 40 : 22;
      c0.set(0, cy, 0).multiplyScalar(T.s).applyQuaternion(T.q).add(new THREE.Vector3(T.x, T.y, T.z));
      for (let i = Math.floor(r() * step); i < tp.flowers.length; i += step) { const f = tp.flowers[i]; o.set(f[0], f[1], f[2]).multiplyScalar(T.s).applyQuaternion(T.q).add(new THREE.Vector3(T.x, T.y, T.z));
        const n = o.clone().sub(c0); const L = n.length() || 1; n.divideScalar(L); o.addScaledVector(n, -0.25);
        C.push(o.x, o.y, o.z, (0.38 + 0.3 * r()) * T.s, n.x, n.y, n.z, r()); } }
    for (const T of F) { const cy = T.y + 2.75 * T.s, rx = 1.75 * T.s, ry = 1.0 * T.s, n = T.d > 230 ? 7 : 13 + Math.floor(r() * 5);
      for (let k = 0; k < n; k++) { const z = r() * 1.6 - 0.6, ph = r() * 6.28, q = Math.sqrt(Math.max(0, 1 - z * z)), nn = new THREE.Vector3(q * Math.cos(ph), z, q * Math.sin(ph)), rr = 0.65 + 0.35 * r();
        C.push(T.x + nn.x * rx * rr, cy + nn.y * ry * rr, T.z + nn.z * rx * rr, (0.75 + 0.35 * r()) * T.s * (T.d > 230 ? 1.35 : 1), nn.x, nn.y, nn.z, r()); } }
    const N = C.length / 8, aC = new Float32Array(N * 4), aD = new Float32Array(N * 4); for (let i = 0; i < N; i++) { aC.set(C.slice(i * 8, i * 8 + 4), i * 4); aD.set(C.slice(i * 8 + 4, i * 8 + 8), i * 4); }
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aC', new THREE.InstancedBufferAttribute(aC, 4)); g.setAttribute('aD', new THREE.InstancedBufferAttribute(aD, 4)); g.instanceCount = N;
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec4 aC, aD; uniform vec3 uCam, uSun, uBloomP; uniform float uTime, uBloom, uBloomT, uPixel; varying vec2 vUv; varying float vSd, vLit, vPx, vD, vO;
void main() {
  vec3 p = aC.xyz, n = aD.xyz; float d = length(uCam - p);
  float wave = smoothstep(0.0, 9.0, (uTime - uBloomT) * 26.0 - length(p.xz - uBloomP.xz));
  float o = clamp(mix(uBloom, 1.0, wave) * 1.25 - 0.25 * aD.w, 0.0, 1.0); vO = o;
  float size = aC.w * mix(0.6, 1.0, o);
  vec3 R = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), U = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float an = aD.w * 6.2832; vec2 c = mat2(cos(an), -sin(an), sin(an), cos(an)) * position.xy;
  p += sin(uTime * 1.1 + aD.w * 30.0 + p.x * 0.2) * 0.04 * size * vec3(1.0, 0.3, 0.6);                     /* the crowns stir in the breeze */
  vec3 w = p + (R * c.x + U * c.y) * size;
  vUv = position.xy; vSd = aD.w; vD = d; vPx = size * uPixel * 900.0 / max(d, 0.5);
  if (d < 2.5 + 2.0 * size) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 V = normalize(uCam - p);
  vLit = (0.42 + 0.62 * max(dot(n, uSun), 0.0)) * (0.72 + 0.28 * smoothstep(-0.6, 0.8, n.y)) + 0.38 * pow(max(dot(-V, uSun), 0.0), 3.0) * (0.6 + 0.4 * (1.0 - abs(n.y)));
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uBg; varying vec2 vUv; varying float vSd, vLit, vPx, vD, vO;
${NOISE}
float hh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 q = vUv; float r = length(q), th = atan(q.y, q.x);
  float edge = 0.78 + 0.2 * vnoise(vec2(th * 2.5 + vSd * 20.0, vSd * 7.0)) + 0.08 * vnoise(q * 6.0 + vSd * 9.0);   /* a ragged cluster, never a disc */
  if (r > edge) discard;
  vec3 pale = vec3(1.0, 0.88, 0.92), deep = vec3(0.96, 0.55, 0.68), shade = vec3(0.86, 0.5, 0.62);
  vec3 col;
  if (vPx > 14.0) {                                                                                       /* near: the single florets of the cluster */
    vec2 g = q * mix(5.0, 6.5, vSd) + vSd * 17.0, gi = floor(g), gf = fract(g) - 0.5; float h = hh(gi);
    vec2 jc = (vec2(hh(gi + 3.1), hh(gi + 7.7)) - 0.5) * 0.35; float fd = length(gf - jc), fr = mix(0.3, 0.44, h) * mix(0.75, 1.0, vO);
    float pth = atan(gf.y - jc.y, gf.x - jc.x) + h * 6.28, pk = fract(pth / 1.2566 + 0.5) - 0.5, pr = fr * mix(1.0, cos(pk * 3.1416), 0.35);
    if (fd < pr) { col = mix(deep, pale, smoothstep(0.05, pr, fd)); col = mix(col, vec3(0.85, 0.25, 0.4), smoothstep(0.07, 0.0, fd)); }
    else { if (fd > 0.5 + 0.1 * h || h < 0.3 + 0.45 * smoothstep(0.4, 0.9, r / edge)) discard; col = shade * (0.72 + 0.2 * h); }   /* round shadows of florets deeper in, never a square cell */   /* gaps: the shaded blossom deeper in, or sky */
  } else { col = mix(shade, mix(deep, pale, 0.6), 0.55 + 0.45 * vnoise(q * 3.0 + vSd * 11.0)); }
  col *= vLit * 1.1 * (1.0 - 0.18 * r) * (0.92 + 0.16 * vSd);
  col = mix(col,vec3(dot(col,vec3(.27,.61,.12))),.29*smoothstep(18.,102.,vD));
  col = mix(col, uBg * vec3(0.97, 0.99, 1.02), pow(smoothstep(50.0, 950.0, vD), 0.75) * 0.9);
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -3; stage.world.add(m); this.clumps = m;
  }
  // where each tree's crown shades the grass: a soft ellipse cast away from the sun, baked once on a 2 m grid
  bakeShade() {
    const B = this.u.uHBox.value, cs = 2, nx = Math.ceil(B.z / cs) + 1, nz = Math.ceil(B.w / cs) + 1, D = new Uint8Array(nx * nz), L = this.u.uSun.value;
    for (const T of [...this.trees, ...(this.forest || [])]) { const h = 3.2 * T.s, cx = T.cx - L.x / L.y * h, cz = T.cz - L.z / L.y * h, R = T.R * 0.95, ex = 1 + 0.6 * (1 - L.y);
      for (let j = Math.max(0, Math.floor((cz - R * ex - B.y) / cs)); j <= Math.min(nz - 1, Math.ceil((cz + R * ex - B.y) / cs)); j++)
        for (let i = Math.max(0, Math.floor((cx - R * ex - B.x) / cs)); i <= Math.min(nx - 1, Math.ceil((cx + R * ex - B.x) / cs)); i++) {
          const x = B.x + i * cs, z = B.y + j * cs, dx = x - cx, dz = z - cz, al = (dx * L.x + dz * L.z) / Math.hypot(L.x, L.z), pe = (-dx * L.z + dz * L.x) / Math.hypot(L.x, L.z);
          const d = Math.hypot(al / ex, pe) / R, v = Math.max(0, Math.min(1, (1 - d) / 0.45)), k = j * nx + i; D[k] = Math.max(D[k], Math.round(255 * v * v * (3 - 2 * v))); } }
    const tx = new THREE.DataTexture(D, nx, nz, THREE.RedFormat, THREE.UnsignedByteType); tx.minFilter = tx.magFilter = THREE.LinearFilter; tx.needsUpdate = true; this.u.tS.value = tx;
  }
  // the falling petals: each one lets go of a tree, flutters and tumbles down on the wind, and settles. Stateless:
  // every petal relives a ten-second cycle; whether it falls in a given cycle is read from the melody at the moment
  // it lets go, and how far the wind has carried it since is the wind run between then and now
  buildPetals(stage) {
    const N = 42000, r = rng(29), aS = new Float32Array(N * 4); for (let i = 0; i < N; i++) aS.set([r(), r(), r(), r()], i * 4);
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aS', new THREE.InstancedBufferAttribute(aS, 4)); g.instanceCount = N;
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec4 aS; uniform vec3 uCam, uSun, uBloomP; uniform float uTime, uWy, uPixel, uBloomT, uRN, uRRows, uSwirl; uniform sampler2D tR, tH; uniform vec4 uHBox; uniform vec2 uHN;
varying vec2 vUv; varying float vA, vLit;
float h1(float n) { return fract(sin(n) * 43758.5453); }
vec4 tex1(float i) { return texture2D(tR, (vec2(mod(i, ${PEACH_RATE_W}.0), floor(i / ${PEACH_RATE_W}.0)) + 0.5) / vec2(${PEACH_RATE_W}.0, uRRows)); }
vec4 rt(float t) { float i = clamp(t * ${PEACH_RATE_HZ}.0, 0.0, uRN - 2.0), i0 = floor(i); return mix(tex1(i0), tex1(i0 + 1.0), i - i0); }
float hAt(vec2 p) { return texture2D(tH, (p - uHBox.xy) / uHBox.zw * (uHN - 1.0) / uHN + 0.5 / uHN).r; }
vec3 rot(vec3 v, vec3 k, float a) { return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }
void main() {
  vA = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  float P = 11.0, sd = aS.z, ph = uTime + sd * P, k = floor(ph / P), age = ph - k * P, ts = uTime - age, id = floor(aS.x * 4096.0) + floor(aS.y * 4096.0) * 4096.0 + k * 7.31;
  vec4 R0 = rt(ts), R1 = rt(uTime);
  if (h1(id * 0.001 + 0.37) > R0.r) return;
  vec2 B = vec2(120.0), s0 = vec2(h1(id * 0.0013 + 1.1), h1(id * 0.0017 + 2.3)) * B;
  float drift = (R1.g - R0.g) * (0.7 + 0.6 * h1(id * 0.0019 + 5.1));
  vec2 wd = normalize(vec2(0.82, 0.35) + 0.45 * vec2(sin(ts * 0.11), cos(ts * 0.083)));
  vec2 p0 = s0 + wd * drift + 0.45 * vec2(sin(age * 1.7 + sd * 20.0), cos(age * 1.3 + sd * 13.0));   /* side-to-side flutter */
  vec2 c = uCam.xz - B * 0.5, p = c + mod(p0 - c, B);
  float gnd = max(hAt(p), uWy), y0 = max(hAt(c + mod(s0 - c, B)), uWy) + 2.0 + 10.0 * pow(h1(id * 0.0023 + 7.7), 1.4);
  float vf = 0.55 + 0.35 * h1(id * 0.0029 + 3.3), y = y0 - vf * age + 0.18 * sin(age * 2.3 + sd * 40.0);
  // the climax's gust: round the stage the petals are swept into a slow rising spiral
  float sa = uTime - uBloomT;
  if (sa > 0.0 && sa < 16.0) { float tau = uTime - max(ts, uBloomT); vec2 rv = p - uBloomP.xz; float rr = length(rv), fall = exp(-rr / 28.0) * exp(-sa / 9.0);
    float an = tau * 0.55 * fall; p = uBloomP.xz + mat2(cos(an), -sin(an), sin(an), cos(an)) * rv; y += 2.6 * tau * fall * exp(-tau / 6.0) * 1.8; }
  float landed = 0.0; if (y < gnd + 0.02) { landed = (gnd + 0.02 - y) / vf; y = gnd + 0.02; }
  vec3 W = vec3(p.x, y, p.y);
  // tumbling, then lying flat once it lands
  vec3 ax = normalize(vec3(h1(id * 0.0031) - 0.5, h1(id * 0.0037) - 0.5, h1(id * 0.0041) - 0.5) + 1e-3);
  float spin = (1.6 + 2.4 * h1(id * 0.0043)) * age + sd * 6.0;
  vec3 ea = rot(vec3(1.0, 0.0, 0.0), ax, spin), eb = rot(vec3(0.0, 0.0, 1.0), ax, spin);
  float fl = smoothstep(0.0, 0.4, landed); ea = normalize(mix(ea, vec3(1.0, 0.0, 0.0), fl)); eb = normalize(mix(eb, vec3(0.0, 0.0, 1.0), fl));
  vec3 n = normalize(cross(ea, eb)); float d = length(uCam - W);
  float size = 0.065 + 0.03 * h1(id * 0.0047), px = size * uPixel * 900.0 / max(d, 0.5), grow = max(1.0, 1.4 / max(px, 1e-3));
  vec3 Wq = W + (ea * position.x * 0.62 + eb * position.y) * size * grow;
  vUv = position.xy;
  vec3 V = normalize(uCam - W);
  vLit = 0.45 + 0.6 * abs(dot(n, uSun)) + 0.55 * pow(max(dot(-V, uSun), 0.0), 2.0) * (1.0 - fl);       /* sunlit, and glowing when the sun is behind it */
  vec2 e = abs(p - uCam.xz) / (B * 0.5);
  vA = smoothstep(0.0, 0.25, age) * (1.0 - smoothstep(P - 1.2, P, age)) * (1.0 - smoothstep(2.5, 5.0, landed)) * smoothstep(2.0, 4.0, d) * (1.0 - smoothstep(0.8, 1.0, max(e.x, e.y))) / (grow * grow);
  gl_Position = projectionMatrix * viewMatrix * vec4(Wq, 1.0);
}`,
      fragmentShader: /* glsl */`uniform vec3 uBg; varying vec2 vUv; varying float vA, vLit;
void main() { if (vA < 0.01) discard;
  vec2 q = vUv; float y = q.y * 0.5 + 0.5;                                                                /* 0 at the claw, 1 at the tip */
  float w = 0.95 * sqrt(max(y, 0.0)) * (1.0 - 0.55 * y * y) + 0.05;                                     /* an obovate petal */
  float notch = 0.1 * exp(-q.x * q.x * 60.0);
  float fw = fwidth(q.x) * 1.5 + 1e-3;
  float a = (1.0 - smoothstep(w - fw, w + fw, abs(q.x))) * (1.0 - smoothstep(1.0 - notch - fw, 1.0 - notch + fw, y + 0.0));
  if (a < 0.02) discard;
  vec3 col = mix(vec3(0.93, 0.5, 0.63), vec3(1.0, 0.88, 0.91), smoothstep(0.0, 0.55, y)) * vLit;
  gl_FragColor = vec4(col, a * vA);
}` }));
    m.frustumCulled = false; m.renderOrder = 5; stage.world.add(m); this.petals = m;
  }
  update(t, dt, fr) {
    const st = this.stage, A = st.A, U = this.u, cam = st.camera.position;
    if (this.tide) { const a = t - this.tm; this.tide.visible = a > -0.2 && a < 21; }
    this.water.position.set(Math.round(cam.x / 8) * 8, 0, Math.round(cam.z / 8) * 8);
    // the orchard opens through the song toward its climax (and fully after it)
    const tm = this.tm, T = A.duration;
    const prog = tm > 0 ? Math.min(1, t / tm) : Math.min(1, t / Math.max(1, T * 0.85));
    U.uBloom.value = 0.22 + 0.5 * prog + 0.08 * st.energy;
    if (tm >= 0) { U.uBloomT.value = tm; if (!this._bp) this._bp = st.frameAt(tm).p.clone(); U.uBloomP.value.copy(this._bp); }
    // each melody note that lands drops a petal on the water near the stage: a ring
    const N = this.notes; if (t < (this._lt ?? 0) - 0.3 || this._lt == null) { let lo = 0, hi = N.length; while (lo < hi) { const m = (lo + hi) >> 1; if (N[m][0] < t) lo = m + 1; else hi = m; } this._ln = lo; for (const v of this.landU) v.w = -99; }
    this._lt = t; const r = this._r || (this._r = rng(3));
    while (this._ln < N.length && N[this._ln][0] <= t) { const e = N[this._ln++]; if (t - e[0] > 0.3) continue;
      const fa = st.frameAt(Math.min(T, e[0] + 1.6 + 1.5 * r())), k = this.landK++ % 16, side = (r() - 0.5) * 12;
      const p = fa.p.clone().addScaledVector(fa.bin, side);
      if (this.height(p.x, p.z) < this.wy - 0.1) this.landU[k].set(p.x, 0.4 + 0.6 * e[1], p.z, e[0] + 0.9); }
  }
}
PeachWorld.prototype.preRender = function (r, sc, cam) { this.mirror.render(r, sc, cam); };
// 高潮奇观 · 花潮: the song's moment sends a wave out across the whole orchard. Where the front passes, the crowns let go
// all at once — row after row of trees, nearest first, out to the hills — and the petals are flung up and outward in a
// pink surge that rolls away from the stage, hangs, and drifts down over the meadow and the stream. Every petal is a
// pure function of time (its crown, the moment the front reaches it, the flight since)
PeachWorld.prototype.buildTide = function (stage) {
  if (!(this.tm >= 0)) return;
  // the petals come off the crowns themselves: every tree round the stage gives up a share by the size of its crown,
  // so the tide runs through the orchard tree by tree, row by row
  const C = stage.frameAt(this.tm).p, r = rng(4242), crowns = [];
  for (const T of [...this.trees, ...(this.forest || [])]) { const dd = Math.hypot(T.cx - C.x, T.cz - C.z); if (dd < 150 && !T.far) crowns.push(T); }
  let area = 0; for (const T of crowns) area += T.R * T.R; const N = Math.min(150000, Math.round(area * 22)), aP = new Float32Array(N * 4), aS = new Float32Array(N * 4); let n = 0;
  for (const T of crowns) { const k = Math.round(N * T.R * T.R / Math.max(1, area));
    for (let j = 0; j < k && n < N; j++) { const rr0 = T.R * 0.95 * Math.sqrt(r()), an = r() * 6.2832, x = T.cx + Math.cos(an) * rr0, z = T.cz + Math.sin(an) * rr0;
      const dome = Math.sqrt(Math.max(0, 1 - (rr0 / T.R) ** 2)), y = T.top + 0.3 - T.R * 0.55 * (1 - dome) - 0.4 * r(), rr = Math.hypot(x - C.x, z - C.z);
      aP.set([x, y, z, this.tm + Math.max(0, rr - 12) / 30 + (r() - 0.5) * 0.18], n * 4); aS.set([r(), r(), r(), r()], n * 4); n++; } }
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('aP', new THREE.InstancedBufferAttribute(aP.subarray(0, n * 4), 4)); g.setAttribute('aS', new THREE.InstancedBufferAttribute(aS.subarray(0, n * 4), 4)); g.instanceCount = n;
  this.tideU = { uC: { value: C.clone() } };
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u, ...this.tideU }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: /* glsl */`attribute vec4 aP, aS; uniform vec3 uCam, uSun, uC; uniform float uTime, uPixel;
varying vec2 vUv; varying float vA, vLit;
vec3 rot(vec3 v, vec3 k, float a) { return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }
void main() {
  vA = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  float age = uTime - aP.w; if (age < 0.0 || age > 15.0) return;
  vec2 out2 = aP.xz - uC.xz; out2 /= max(length(out2), 1e-3);
  float sp = 0.75 + 0.5 * aS.x;
  // flung up and outward by the front, then carried on the wind, hanging, and slowly settling
  vec2 hz = out2 * (13.0 * sp * (1.0 - exp(-age / 0.9)) + 1.1 * age) + normalize(vec2(0.82, 0.35)) * 0.9 * age
          + 0.6 * vec2(sin(age * 1.7 + aS.y * 30.0), cos(age * 1.3 + aS.z * 20.0)) * min(age, 1.0);
  float y = aP.y + 13.0 * sp * (1.0 - exp(-age / 0.7)) + 1.2 * age * exp(-age / 5.0) - 0.08 * age * age * smoothstep(3.0, 8.0, age) + 0.25 * sin(age * 2.3 + aS.w * 40.0);
  vec3 W = vec3(aP.x + hz.x, y, aP.z + hz.y);
  vec3 ax = normalize(vec3(aS.y - 0.5, aS.z - 0.5, aS.w - 0.5) + 1e-3);
  float spin = (2.0 + 3.0 * aS.x) * age + aS.w * 6.0;
  vec3 ea = rot(vec3(1.0, 0.0, 0.0), ax, spin), eb = rot(vec3(0.0, 0.0, 1.0), ax, spin), n = normalize(cross(ea, eb));
  float d = length(uCam - W), size = (0.09 + 0.04 * aS.z) * (1.0 + 2.2 * smoothstep(18.0, 110.0, d)), px = size * uPixel * 900.0 / max(d, 0.5), grow = max(1.0, 1.6 / max(px, 1e-3));   /* far off, each stands for a little flurry */
  vec3 Wq = W + (ea * position.x * 0.62 + eb * position.y) * size * grow;
  vUv = position.xy; vec3 V = normalize(uCam - W);
  vLit = 0.5 + 0.6 * abs(dot(n, uSun)) + 0.6 * pow(max(dot(-V, uSun), 0.0), 2.0);
  // far off, a petal is less than a pixel: drawn at ~1.6 px with its light spread over it, but kept a little stronger in
  // the first seconds (a whole crown lifting at once reads as one bright puff, which is what the eye sees of it)
  vA = smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(10.0, 15.0, age)) * smoothstep(1.5, 3.5, d) * min(1.0, (1.0 + 1.4 * exp(-age / 2.5)) / (grow * grow));
  gl_Position = projectionMatrix * viewMatrix * vec4(Wq, 1.0); }`,
    fragmentShader: /* glsl */`varying vec2 vUv; varying float vA, vLit;
void main() { if (vA < 0.004) discard;
  vec2 q = vUv; float y = q.y * 0.5 + 0.5, w = 0.95 * sqrt(max(y, 0.0)) * (1.0 - 0.55 * y * y) + 0.05, notch = 0.1 * exp(-q.x * q.x * 60.0), fw = fwidth(q.x) * 1.5 + 1e-3;
  float a = (1.0 - smoothstep(w - fw, w + fw, abs(q.x))) * (1.0 - smoothstep(1.0 - notch - fw, 1.0 - notch + fw, y)); if (a < 0.02) discard;
  vec3 col = mix(vec3(0.97, 0.72, 0.8), vec3(1.0, 0.95, 0.96), smoothstep(0.0, 0.5, y)) * vLit * 1.15;   /* lifted into the sun, paler than the crowns they left: the white crest of the tide */
  gl_FragColor = vec4(col, a * min(1.0, vA)); }` }));
  m.frustumCulled = false; m.renderOrder = 5; stage.world.add(m); this.tide = m;
};
// the day through the song: a cool, fresh morning haze at the start, clear noon in the middle, the warm gold of late
// afternoon at the end (the air itself changes colour: the far orchards, the sky's horizon and the light on the water)
PeachWorld.prototype.arc = function (t, a) {
  const B = this._bg0 || (this._bg0 = this.u.uBg.value.clone()), p = a.p * a.p * (3 - 2 * a.p);
  const m = [0.95, 0.99, 1.06], n = [1.0, 1.0, 1.0], g = [1.07, 0.97, 0.86], w = p < 0.45 ? p / 0.45 : (p - 0.45) / 0.55, A0 = p < 0.45 ? m : n, A1 = p < 0.45 ? n : g;
  this.u.uBg.value.setRGB(B.r * (A0[0] + (A1[0] - A0[0]) * w), B.g * (A0[1] + (A1[1] - A0[1]) * w), B.b * (A0[2] + (A1[2] - A0[2]) * w));
};
PeachWorld.prototype.weavePoints = function () {        // over the orchard, just above the blossoms, between neighbouring trees
  if (!this._wp) { const r = rng(95); this._wp = pairGates(this.stage, this.trees.filter(T => !T.far).map(T => ({ x: T.cx, z: T.cz, r: T.R, top: T.top })), 30, 3, (p, A, B) => Math.max(A.top, B.top) + 1.6 + 1.5 * r(), r); }
  return this._wp; };
PeachWorld.prototype.blocked = function (p) { for (const T of this.forestNear || []) { const dx = p.x - T.x, dz = p.z - T.z, R = T.R + 1.2; if (dx * dx + dz * dz < R * R && p.y < T.top + 1.0) return true; }
  for (const T of this.trees) { if (T.far) continue; const dx = p.x - T.cx, dz = p.z - T.cz, R = T.R + 1.2; if (dx * dx + dz * dz < R * R && p.y < T.top + 1.0) return true; } return false; };


// ============================================================================================== 深海珊瑚礁 Coral Deep
// A reef in the blue dusk forty metres down: a sand channel under the route between walls of rock grown over with
// coral — staghorn thickets, sea fans set across the current, sea whips that sway with the bass. Down here colour
// is blue; what else there is, is made by the reef itself: each coral's polyps fluoresce with one of the 16 bands.
// Every sound wave that leaves the membrane becomes a swarm of jellyfish: they bloom out of the wave front round
// the stage, beat their bells in time with the music (a quick contraction, a slow relaxation, a push forward each
// stroke, a light that runs round the rim) and drift away up into the blue trailing their tentacles. The low notes
// make large slow bells, the high ones small quick ones. At the climax the whole water column fills with them.
const JELLY_GLSL = /* glsl */`
attribute vec4 aA, aB, aC; uniform float uTime;
float jAge, jC, jPh, jSz, jA, jRate;
vec3 jAx, jP;
float jCon(float fp) { return smoothstep(0.0, 0.17, fp) * (1.0 - smoothstep(0.17, 0.86, fp)); }   /* a quick contraction, a slow relaxation */
// where the jelly was, and how it leaned, at age a: each stroke pushes it on along its axis; the axis rocks a little
// with every stroke and wanders slowly; a faint current carries it sideways. The tentacles sample this at earlier
// ages, so they trail along the path the bell actually took.
void jState(float a, out vec3 P, out vec3 ax) {
  float ph = max(a, 0.0) * jRate + aC.y * 7.0, fp = fract(ph);
  float jet = floor(ph) + smoothstep(0.03, 0.62, fp);
  vec3 v = aB.xyz;
  ax = normalize(vec3(0.0, 1.0, 0.0) + v * 0.55 + 0.3 * vec3(sin(a * 0.31 + aC.y * 20.0), 0.0, cos(a * 0.27 + aC.y * 13.0))
                 + 0.07 * vec3(cos(ph * 6.2832 + aC.y * 9.0), 0.0, sin(ph * 6.2832 + aC.y * 9.0)));
  P = aA.xyz + v * 3.2 * (1.0 - exp(-max(a, 0.0) / 3.2)) + ax * jet * jSz * 0.32
    + 0.3 * jSz * vec3(sin(a * 0.23 + aC.y * 31.0) - sin(aC.y * 31.0), 0.0, cos(a * 0.19 + aC.y * 17.0) - cos(aC.y * 17.0));
}
void jelly() {
  jAge = uTime - aA.w; jSz = aB.w; jRate = aC.z;
  jPh = max(jAge, 0.0) * jRate + aC.y * 7.0; jC = jCon(fract(jPh));
  jState(jAge, jP, jAx);
  float life = aC.w;
  jA = (jAge < 0.0 || jAge > life) ? 0.0 : smoothstep(0.0, 0.7, jAge) * (1.0 - smoothstep(life - 3.0, life, jAge));
}
mat3 jBasisOf(vec3 ax, float spin) { vec3 a = abs(ax.y) < 0.95 ? normalize(cross(ax, vec3(0.0, 1.0, 0.0))) : vec3(1.0, 0.0, 0.0), b = cross(ax, a);
  vec3 a2 = a * cos(spin) + b * sin(spin); return mat3(a2, ax, cross(ax, a2)); }
float jSpin(float a) { return aC.y * 6.2832 + a * 0.16 * (aC.y - 0.5); }   /* each turns slowly about its own axis */
mat3 jBasis() { return jBasisOf(jAx, jSpin(jAge)); }
vec3 jPal(float h) { return h < 0.2 ? vec3(0.35, 0.95, 1.0) : h < 0.4 ? vec3(0.62, 0.48, 1.0) : h < 0.6 ? vec3(1.0, 0.42, 0.78) : h < 0.8 ? vec3(0.45, 1.0, 0.7) : vec3(1.0, 0.72, 0.35); }`;
function staghorn(seed) {
  const r = rng(seed), parts = [], _up = new THREE.Vector3(0, 1, 0), _q = new THREE.Quaternion();
  const seg = (a, b, r0, r1, id) => { const L = a.distanceTo(b); if (L < 1e-3) return; const g = new THREE.CylinderGeometry(r1, r0, L, 6, 1, true); g.translate(0, L / 2, 0);
    g.applyQuaternion(_q.setFromUnitVectors(_up, b.clone().sub(a).normalize())); g.translate(a.x, a.y, a.z); parts.push([g, id]); };
  const grow = (p, d, len, rad, depth) => {
    let a = p.clone(), dir = d.clone();
    for (let i = 0; i < 2; i++) { dir.add(new THREE.Vector3(r() - 0.5, 0.25, r() - 0.5).multiplyScalar(0.35)).normalize(); const b = a.clone().addScaledVector(dir, len / 2); seg(a, b, rad, rad * 0.88, 0); a = b; }
    if (depth >= 3) { const tip = new THREE.SphereGeometry(rad * 0.95, 6, 4); tip.translate(a.x, a.y, a.z); parts.push([tip, 1]); return; }
    const nc = 2 + (r() < 0.4 ? 1 : 0);
    for (let c = 0; c < nc; c++) { const cd = dir.clone().add(new THREE.Vector3(r() - 0.5, 0.15, r() - 0.5).multiplyScalar(1.3)).normalize(); grow(a, cd, len * (0.7 + 0.15 * r()), rad * 0.78, depth + 1); } };
  const n = 4 + Math.floor(r() * 3);
  for (let k = 0; k < n; k++) { const az = r() * 6.28, el = 0.3 + 0.7 * r(); grow(new THREE.Vector3(Math.cos(az) * 0.2, 0, Math.sin(az) * 0.2), new THREE.Vector3(Math.cos(az) * Math.sin(el), Math.cos(el), Math.sin(az) * Math.sin(el)), 0.55 + 0.3 * r(), 0.09, 0); }
  return mergeParts(parts);
}
// the water itself: daylight from the surface twenty-odd metres up, its red taken first and its green last
// (Beer–Lambert, per channel), the caustic net the waves focus on everything that faces up, and the blue-green
// veil the water lays over distance (absorption and in-scattering) — the same model in every reef shader
const REEF_WATER_GLSL = /* glsl */`
uniform float uSy, uSunK;
vec3 dayAt(float y) { return uSunK * vec3(1.0, 0.98, 0.94) * exp(-max(uSy - y, 0.0) * vec3(0.06, 0.028, 0.026)); }
vec3 waterCol(float y) { return vec3(0.022, 0.17, 0.22) * (0.6 + 0.55 * clamp((y - uSy + 20.0) / 20.0, 0.0, 1.2)); }
float caustic(vec2 xz, float t) {
  vec2 p = mod(xz * 0.42, 6.28318) - 250.0, i = p; float c = 1.0, inten = 0.005;
  for (int n = 0; n < 4; n++) { float tt = t * (1.0 - (3.5 / float(n + 1))); i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten))); }
  c /= 4.0; c = 1.17 - pow(c, 1.4); return clamp(pow(abs(c), 7.0), 0.0, 3.0); }
vec3 caustic3(vec2 xz, float t) { return vec3(caustic(xz + 0.035, t), caustic(xz, t), caustic(xz - 0.035, t)); }   /* the net splits a little into colour, as real caustics do */
vec3 underwater(vec3 col, float d, float yv, float ye) { vec3 tr = exp(-d * vec3(0.034, 0.012, 0.0105)); return col * tr + waterCol(0.5 * (yv + ye)) * (1.0 - tr); }`;
// a brain coral: a low dome, grooved in meanders (ids 2)
function brainCoral(seed) {
  const g = new THREE.IcosahedronGeometry(1, 3), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const v = new THREE.Vector3().fromBufferAttribute(p, i), k = 1 + 0.18 * (fbm(v.x * 1.2 + seed, v.z * 1.2 + v.y) - 0.5);
    v.multiplyScalar(k); v.y = v.y > 0 ? v.y * 0.6 : Math.max(v.y * 0.3, -0.12); v.x *= 1 + 0.25 * (vnoise(seed, 1) - 0.5); p.setXYZ(i, v.x, v.y, v.z); }
  g.computeVertexNormals(); return mergeParts([[g, 2]]);
}
// a table coral (Acropora): plates on a short trunk, their rims ragged with growing tips (ids 3 plate, 4 trunk)
function tableCoral(seed) {
  const r = rng(seed), parts = [];
  const plate = (R, y, ox, oz) => { const g = new THREE.CylinderGeometry(R, R * 0.92, 0.07 * R, 40, 1, false), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), rr = Math.hypot(x, z); if (rr < 0.3 * R) continue; const th = Math.atan2(z, x), k = 1 + 0.16 * (vnoise(th * 2.2 + seed, seed) - 0.5) + 0.05 * Math.sin(th * 23 + seed);
      p.setX(i, x * k); p.setZ(i, z * k); p.setY(i, p.getY(i) + 0.08 * R * (rr / R) ** 2); }   /* dished a little upward */
    g.computeVertexNormals(); g.translate(ox, y, oz); parts.push([g, 3]); };
  { const t = new THREE.CylinderGeometry(0.09, 0.16, 0.75, 7); t.translate(0, 0.37, 0); parts.push([t, 4]); }
  plate(1.0, 0.75, 0, 0);
  if (r() < 0.7) { const a = r() * 6.28; const t = new THREE.CylinderGeometry(0.06, 0.1, 0.42, 6); t.translate(Math.cos(a) * 0.7, 0.21, Math.sin(a) * 0.7); parts.push([t, 4]); plate(0.55, 0.43, Math.cos(a) * 0.7, Math.sin(a) * 0.7); }
  return mergeParts(parts);
}
// a soft coral / anemone: a crown of soft tubes from a common base, each tipped with a polyp (ids 5 tube, 6 tip)
function softCoral(seed) {
  const r = rng(seed), parts = [], _up = new THREE.Vector3(0, 1, 0), _q = new THREE.Quaternion(), n = 26 + Math.floor(r() * 16);
  for (let k = 0; k < n; k++) { const a = r() * 6.28, rr = 0.28 * Math.sqrt(r()), el = 0.15 + 0.85 * rr / 0.28 * 0.9 + 0.1 * r(), L = 0.35 + 0.45 * r();
    const d = new THREE.Vector3(Math.cos(a) * Math.sin(el), Math.cos(el), Math.sin(a) * Math.sin(el));
    const g = new THREE.CylinderGeometry(0.022, 0.05, L, 5, 3, true); g.translate(0, L / 2, 0); g.applyQuaternion(_q.setFromUnitVectors(_up, d)); g.translate(Math.cos(a) * rr, 0, Math.sin(a) * rr); parts.push([g, 5]);
    const t = new THREE.SphereGeometry(0.035, 5, 3), e = d.clone().multiplyScalar(L); t.translate(Math.cos(a) * rr + e.x, e.y, Math.sin(a) * rr + e.z); parts.push([t, 6]); }
  return mergeParts(parts);
}
class ReefWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef;
    this.fy = pathFloor(stage) - 9;
    this.rf = routeField(stage, 420, 4, 300);
    this.lvU = { value: new Float32Array(16) };
    this.u = { uSunK: { value: 0.9 }, uSy: { value: this.fy + 11 }, uFy: { value: this.fy }, uBg: { value: new THREE.Color(S.fog[0]) }, uLv: this.lvU, uSurge: { value: 0 }, uGlow: { value: new THREE.Vector4(0, -1e4, 0, 0) }, uLamp: { value: new THREE.Vector3(0, -1e4, 0) } };
    this.buildTerrain(stage); this.buildSky(stage); this.buildCorals(stage); this.buildWhips(stage); this.buildJellies(stage); this.buildRays(stage); this.buildMoment(stage);
  }
  height(x, z) {
    const d = this.rf.dist(x, z);
    let y = this.fy + 0.6 * fbm(x * 0.05, z * 0.05);
    const wall = ss(18, 60, d + 10 * fbm(x * 0.02 + 3, z * 0.02));
    y += wall * (9 + 12 * fbm(x * 0.012 + 5, z * 0.012) + 3 * vnoise(x * 0.12, z * 0.12) + 1.2 * vnoise(x * 0.4, z * 0.4));   // the reef walls, knobbly with coral heads
    y += ss(80, 300, d) * 35 * fbm(x * 0.004, z * 0.004);
    return y;
  }
  buildTerrain(stage) {
    const RF = this.rf, cs = 3, nx = Math.ceil((RF.x1 - RF.x0) / cs) + 1, nz = Math.ceil((RF.z1 - RF.z0) / cs) + 1;
    const pos = new Float32Array(nx * nz * 3), idx = new Uint32Array((nx - 1) * (nz - 1) * 6), hd = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const x = RF.x0 + i * cs, z = RF.z0 + j * cs, k = j * nx + i, y = this.height(x, z); pos.set([x, y, z], k * 3); hd[k] = y; }
    let q = 0; for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + nx; idx[q++] = a; idx[q++] = b; idx[q++] = a + 1; idx[q++] = b; idx[q++] = b + 1; idx[q++] = a + 1; }
    this.hTex = heightTex(hd, nx, nz);
    Object.assign(this.u, { tH: { value: this.hTex }, uHBox: { value: new THREE.Vector4(RF.x0, RF.z0, cs * (nx - 1), cs * (nz - 1)) }, uHN: { value: new THREE.Vector2(nx, nz) } });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`varying vec3 vW; void main() { vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}
uniform vec3 uCam, uBg, uLamp; uniform vec2 uHN; uniform vec4 uHBox, uGlow; uniform sampler2D tH; uniform float uFy, uTime; varying vec3 vW;
${NOISE}
float hAt(vec2 p) { return texture2D(tH, (p - uHBox.xy) / uHBox.zw * (uHN - 1.0) / uHN + 0.5 / uHN).r; }
${REEF_WATER_GLSL}
void main() {
  vec2 q = vW.xz; float d = length(uCam - vW), e = 1.2;
  vec3 N = normalize(vec3(hAt(q - vec2(e, 0.0)) - hAt(q + vec2(e, 0.0)), 2.0 * e, hAt(q - vec2(0.0, e)) - hAt(q + vec2(0.0, e))));
  float rock = smoothstep(0.8, 3.0, vW.y - uFy) + smoothstep(0.75, 0.55, N.y);
  // the sand of the channel, sculpted by the swell into ripples (asymmetric: a gentle stoss face, a steep lee),
  // fine grain, bits of broken coral and shell; the ripples tilt the normal so the light and the caustics model them
  float fw = fwidth(q.x * 5.0), rf = 1.0 - smoothstep(0.3, 1.0, fw);
  vec2 rd = normalize(vec2(0.6, 0.8) + 0.25 * vec2(vnoise(q * 0.05), vnoise(q * 0.05 + 7.0)) - 0.125);
  float ph = dot(q, rd) * 5.0 + 3.0 * vnoise(q * 0.3), fr = fract(ph / 6.2832);
  float ripH = (fr < 0.7 ? fr / 0.7 : (1.0 - fr) / 0.3), dR = (fr < 0.7 ? 1.0 / 0.7 : -1.0 / 0.3) * 5.0 / 6.2832 * 0.06;
  vec2 gn = rd * dR * rf + 0.05 * rf * vec2(vnoise(q * 6.0) - 0.5, vnoise(q * 6.0 + 3.0) - 0.5);
  if (rock < 0.5) N = normalize(N - vec3(gn.x, 0.0, gn.y) * (1.0 - rock * 2.0));
  float grain = vnoise(q * 40.0) * 0.5 + vnoise(q * 13.0) * 0.5;
  vec3 sand = vec3(0.78, 0.74, 0.64) * (0.8 + 0.2 * mix(ripH, 0.5, 1.0 - rf)) * (0.88 + 0.14 * mix(grain, 0.5, smoothstep(0.1, 0.5, fwidth(q.x * 13.0))));
  { vec2 g = q * 2.2, gi = floor(g); float h = fract(sin(dot(gi, vec2(41.3, 289.1))) * 43758.5453), dd = length(fract(g) - 0.5 - (vec2(fract(h * 7.1), fract(h * 3.7)) - 0.5) * 0.6);
    float bit = (1.0 - smoothstep(0.05 + 0.08 * fract(h * 11.0), 0.07 + 0.08 * fract(h * 11.0), dd)) * step(h, 0.22) * rf;   /* rubble: coral fragments, shells, a dark pebble */
    sand = mix(sand, h < 0.08 ? vec3(0.32, 0.3, 0.28) : h < 0.15 ? vec3(0.92, 0.88, 0.8) : vec3(0.75, 0.55, 0.5), bit); }
  float cr = vnoise(q * 0.7 + vW.y * 0.3), sp = smoothstep(0.62, 0.72, vnoise(q * 2.3 + 9.0));
  if (rock > 0.5) { vec2 rq = q * 1.7 + vW.y * 0.6; float e2 = 0.15; vec2 rg = vec2(fbm(rq + vec2(e2, 0.0)) - fbm(rq - vec2(e2, 0.0)), fbm(rq + vec2(0.0, e2)) - fbm(rq - vec2(0.0, e2))) / (2.0 * e2);
    N = normalize(N - vec3(rg.x, 0.0, rg.y) * 0.5 * (1.0 - smoothstep(25.0, 60.0, d))); }                         /* knobbly, pitted rock */
  vec3 rk = mix(vec3(0.16, 0.14, 0.18), vec3(0.32, 0.18, 0.28), cr) * (0.7 + 0.5 * vnoise(q * 6.0)) + vec3(0.25, 0.12, 0.05) * sp;
  float en = vnoise(q * 0.9 + vW.y * 0.5 + 21.0);                                                        /* encrusting sponges and coralline algae, in patches */
  rk = mix(rk, en < 0.5 ? vec3(0.6, 0.22, 0.35) : vec3(0.55, 0.4, 0.15), smoothstep(0.62, 0.7, abs(en - 0.5) * 2.0 * vnoise(q * 0.3 + 4.0) + 0.3) * 0.6);
  vec3 alb = mix(sand, rk, clamp(rock, 0.0, 1.0));
  // light: what is left of the sun comes straight down, blue; faint caustics still wander on the sand
  float cf = 1.0 - smoothstep(0.08, 0.5, fwidth(q.x) * 0.6); vec3 cau = mix(vec3(0.35), caustic3(q + N.xz * 0.8, uTime * 0.55), cf);
  float sunN = max(dot(N, normalize(vec3(0.15, 1.0, 0.1))), 0.0);
  vec4 reefNote=acousticAt(.032*length(q-uEmitter.xz));
  float sheltered=clamp(1.-N.y,0.,1.);
  float reefAA=1.-smoothstep(.04,.32,length(fwidth(q)));
  float polyp=vnoise(q*3.6+vW.y*.4);
  alb*=1.-.36*sheltered;
  alb*=.97+.18*(polyp-.5)*reefAA;
  cau*=1.-.46*sheltered;
  float causticGain=1.64+1.3*reefNote.y+.71*reefNote.z;
  vec3 col = alb * dayAt(vW.y) * ((0.14 + 0.5 * sunN) + causticGain * cau * sunN) + alb * waterCol(vW.y) * 0.8 * (0.5 + 0.5 * N.y);
  { vec3 l = uLamp - vW; float l2 = dot(l, l); col += alb * vec3(1.0, 0.94, 0.86) * 18.0 / (l2 + 40.0) * max(dot(N, l * inversesqrt(l2 + 1e-3)), 0.0); }
  float scatterDepth=1.-exp(-.055*d);
  col+=alb*vec3(.08,.31,.29)*cau*sunN;
  col+=waterCol(vW.y)*scatterDepth*(.045+.14*sunN*cau)*(1.-.74*sheltered);
  col*=exp(-vec3(.23,.065,.028)*scatterDepth*sheltered);
  col+=alb*vec3(.014,.046,.054)*sheltered;
  // the glow of the jellyfish near the stage, cast on the floor
  vec3 gl = uGlow.xyz - vW; float g2 = dot(gl, gl); col += alb * vec3(0.3, 0.8, 1.0) * uGlow.w * 60.0 / (g2 + 40.0) * max(dot(N, gl * inversesqrt(g2 + 1e-3)), 0.0);
  col = underwater(col, d, vW.y, uCam.y);
  gl_FragColor = vec4(col, 1.0);
}` }));
    m.frustumCulled = false; m.renderOrder = -6; stage.world.add(m); this.terrain = m;
  }
  // the open water all round: the blue-green veil at the eye's own depth, darker below, brightening upward to the
  // surface — Snell's window, a rippling bright disc overhead with the sun in it, the shafts of light round it
  buildSky(stage) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(840, 48, 24), new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, side: THREE.BackSide, depthWrite: false,
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uCam; uniform float uTime; varying vec3 vD;
${NOISE}
${REEF_WATER_GLSL}
void main() { vec3 d = normalize(vD); float y = d.y;
  vec3 hz = waterCol(uCam.y);
  vec3 col = mix(hz, hz * 0.18, smoothstep(0.0, -0.7, y));
  col = mix(col, waterCol(uSy) * 1.5 + vec3(0.0, 0.05, 0.07), smoothstep(0.0, 0.75, y));
  float win = smoothstep(0.64, 0.7, y);                                                                  /* Snell's window, 48.6° round the zenith */
  vec2 c = d.xz / max(y, 0.1) * 3.0; float rip = vnoise(c * 2.0 + uTime * 0.25) * 0.6 + vnoise(c * 5.0 - uTime * 0.35) * 0.4;
  col += vec3(0.17, 0.36, 0.42) * win * (0.45 + 0.55 * rip) * exp(-max(uSy - uCam.y, 0.0) * 0.03);
  col += vec3(1.0, 0.98, 0.9) * pow(max(dot(d, normalize(vec3(0.15, 1.0, 0.1))), 0.0), 400.0) * 0.8;   /* the sun, broken by the waves */
  float az = atan(d.z, d.x), ray = pow(vnoise(vec2(az * 14.0, uTime * 0.07)), 4.0) * smoothstep(0.05, 0.6, y) * (1.0 - win);
  col += vec3(0.1, 0.29, 0.33) * ray * .48;
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -9.5; stage.world.add(m); this.sky = m;
  }
  // light shafts: the surface focuses the sun into slanting beams that sway with the waves. Faint, never near the
  // eye or over the stage — they belong to the water round about
  buildRays(stage) {
    const N = 26, r = rng(55), aR = new Float32Array(N * 4); for (let i = 0; i < N; i++) aR.set([r(), r(), 1.2 + 3.5 * r(), r()], i * 4);
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aR', new THREE.InstancedBufferAttribute(aR, 4)); g.instanceCount = N;
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec4 aR; uniform vec3 uCam, uLamp; uniform float uTime, uFy, uSy; varying vec2 vUv; varying float vA;
void main() { vec2 B = vec2(120.0), c = uCam.xz - B * 0.5, s0 = aR.xy * B + vec2(sin(uTime * 0.05 + aR.w * 6.0), cos(uTime * 0.04 + aR.w * 4.0)) * 3.0;
  vec2 b = c + mod(s0 - c, B);
  vec3 ax = normalize(vec3(-0.15, 1.0, -0.1)), base = vec3(b.x, uFy - 1.0, b.y); float L = (uSy - uFy + 1.0) / ax.y;
  vec3 mid = base + ax * L * 0.5, V = normalize(uCam - mid), sd = normalize(cross(ax, V));
  float wd = aR.z * (1.0 + 0.25 * sin(uTime * 0.6 + aR.w * 20.0));
  vec3 w = base + ax * L * position.y + sd * position.x * wd * (0.6 + 0.6 * position.y);
  vUv = position.xy; float dc = length((uCam - w).xz), ds = length((uLamp - w).xz);
  vA = smoothstep(8.0, 18.0, dc) * smoothstep(7.0, 16.0, ds) * (1.0 - smoothstep(45.0, 60.0, dc)) * (0.5 + 0.5 * sin(uTime * 0.35 + aR.w * 30.0));
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`varying vec2 vUv; varying float vA;
void main() { float x = 1.0 - abs(vUv.x); float a = x * x * smoothstep(0.0, 0.7, vUv.y) * (1.0 - smoothstep(0.9, 1.0, vUv.y)) * vA;
  gl_FragColor = vec4(vec3(0.35, 0.7, 0.72) * a * 0.07, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = 4; stage.world.add(m); this.rays = m;
  }
  place(n, dmin, dmax, seed, minGap) {
    const r = rng(seed), out = [], RF = this.rf; let tries = 0;
    while (out.length < n && tries++ < n * 40) { const x = RF.x0 + r() * (RF.x1 - RF.x0), z = RF.z0 + r() * (RF.z1 - RF.z0), d = RF.dist(x, z);
      if (d < dmin || d > dmax || r() > Math.pow(1 - (d - dmin) / (dmax - dmin), 1.5)) continue;
      if (minGap && out.some(p => (p.x - x) ** 2 + (p.z - z) ** 2 < minGap * minGap)) continue;
      out.push({ x, z, y: this.height(x, z), r: r(), band: out.length % 16 }); }
    return out;
  }
  // the reef: branching staghorn, brain corals, table corals, soft corals and anemones, in their own colours —
  // seen as a diver sees them: blue from far off, their true colours where the stage's light reaches them; their
  // polyps fluoresce each with its band of the sound
  buildCorals(stage) {
    const tpl = [...[3, 7, 19, 31].map(staghorn), brainCoral(5), brainCoral(9), tableCoral(4), tableCoral(8), softCoral(2), softCoral(6), softCoral(12)];
    const kind = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 3], M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3(), Yax = new THREE.Vector3(0, 1, 0);
    const mat = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec2 aQ; attribute vec4 aI; uniform float uLv[16]; uniform float uTime, uSurge; varying vec3 vW, vN, vL; varying float vId, vH, vG, vHue, vSd;
void main() { vId = aQ.x; vH = aQ.y; vL = position; vHue = aI.y; vSd = aI.z; vG = uLv[int(aI.x)];
  vec3 p = position; float soft = step(4.5, vId);
  p.xz += vec2(sin(uTime * 0.9 + aI.z * 20.0), cos(uTime * 0.7 + aI.z * 13.0)) * (0.03 + 0.12 * soft) * p.y * (0.5 + uSurge);
  mat4 M = modelMatrix * instanceMatrix; vec4 w = M * vec4(p, 1.0); vW = w.xyz; vN = normalize(mat3(M) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uBg, uLamp; uniform vec4 uGlow; uniform float uTime; varying vec3 vW, vN, vL; varying float vId, vH, vG, vHue, vSd;
${NOISE}
${REEF_WATER_GLSL}
vec3 pal(float h) { return h < 0.2 ? vec3(1.0, 0.3, 0.5) : h < 0.4 ? vec3(1.0, 0.5, 0.2) : h < 0.6 ? vec3(0.7, 0.32, 0.95) : h < 0.8 ? vec3(1.0, 0.82, 0.3) : vec3(0.3, 0.8, 0.72); }
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); if (dot(N, V) < 0.0) N = -N; float d = length(uCam - vW);
  vec3 alb, fl = pal(fract(vHue + 0.5)) * 1.2; float pm = 0.0;
  if (vId < 0.5) { float cl = vnoise(vec2(atan(vL.z, vL.x) * 6.0, vL.y * 38.0) + vSd * 30.0); alb = pal(vHue) * mix(0.5, 1.0, vH) * (0.75 + 0.35 * cl); pm = smoothstep(0.5, 0.8, vnoise(vL.xz * 40.0 + vL.y * 30.0));
    N = normalize(N + 0.35 * vec3(dFdx(cl), dFdy(cl), dFdx(cl) - dFdy(cl))); }   /* the cups of the corallites roughen each branch */                 /* staghorn: paler toward the growing tips */
  else if (vId < 1.5) { alb = mix(pal(vHue), vec3(1.0), 0.45); pm = 1.0; }
  else if (vId < 2.5) { float m = abs(sin(fbm(vL.xz * 2.2 + vSd * 9.0) * 26.0 + vL.y * 4.0));                                          /* brain coral: meandering ridges and valleys */
    alb = mix(vec3(0.42, 0.45, 0.22), vec3(0.7, 0.62, 0.32), fract(vHue * 3.0)) * (0.55 + 0.5 * smoothstep(0.2, 0.9, m)); pm = smoothstep(0.85, 1.0, m) * 0.6;
    N = normalize(N + 0.25 * vec3(dFdx(m), 0.0, dFdy(m))); }
  else if (vId < 3.5) { float rr = length(vL.xz); alb = mix(vec3(0.45, 0.42, 0.28), vec3(0.4, 0.55, 0.6), fract(vHue * 5.0)) * (0.8 + 0.3 * vnoise(vL.xz * 18.0));   /* table: ochre or blue-grey, rims pale */
    alb = mix(alb, pal(vHue) * 1.1, smoothstep(0.75, 0.98, rr) * 0.7); pm = smoothstep(0.6, 0.85, vnoise(vL.xz * 30.0)) * 0.5; }
  else if (vId < 4.5) alb = vec3(0.3, 0.27, 0.22);
  else if (vId < 5.5) { alb = mix(pal(vHue) * 0.8, pal(vHue), vH); pm = 0.3 * vH; }                                                     /* soft coral tubes */
  else { alb = mix(pal(vHue), vec3(1.0), 0.5); pm = 1.0; }
  // light: the blue from above, and the stage's own light — a diver's lamp — which shows the true colours
  vec3 cau = mix(vec3(0.35), caustic3(vW.xz + N.xz * 0.5 + vW.y * 0.2, uTime * 0.55), 1.0 - smoothstep(20.0, 60.0, d));
  float ao = 0.5 + 0.5 * vH, wrap = max(N.y * 0.7 + 0.3, 0.0);                                           /* the heart of each colony is shaded by itself */
  vec3 col = alb * ao * (dayAt(vW.y) * ((0.18 + 0.55 * wrap) + 1.6 * cau * max(N.y, 0.0)) * 1.25 + waterCol(vW.y) * 0.45 * (0.5 + 0.5 * N.y));
  col += alb * dayAt(vW.y) * 0.25 * pow(1.0 - abs(dot(N, V)), 3.0) * (0.4 + vH);                          /* light through the thin translucent tissue at the edges */
  vec3 l = uLamp - vW; float l2 = dot(l, l); col += alb * vec3(1.0, 0.94, 0.86) * 45.0 / (l2 + 70.0) * (0.25 + 0.75 * max(dot(N, l * inversesqrt(l2 + 1e-3)), 0.0));
  col += vec3(0.6, 0.85, 0.9) * pow(max(dot(reflect(-V, N), vec3(0.0, 1.0, 0.0)), 0.0), 24.0) * 0.06 * dayAt(vW.y).g;   /* the wet sheen of living tissue */
  vec3 gl = uGlow.xyz - vW; float g2 = dot(gl, gl); col += alb * vec3(0.3, 0.8, 1.0) * uGlow.w * 50.0 / (g2 + 40.0) * max(dot(N, gl * inversesqrt(g2 + 1e-3)), 0.0);
  col += fl * pm * (0.01 + 0.4 * vG) * (0.6 + 0.4 * pow(1.0 - abs(dot(N, V)), 2.0));
  col = underwater(col, d, vW.y, uCam.y);
  gl_FragColor = vec4(col, 1.0); }`, extensions: { derivatives: true } });
    const spots = this.place(1700, 6, 75, 41, 1.5), sc = [[1.4, 1.9], [0.7, 1.3], [1.0, 1.6], [0.9, 1.2]];
    this.corals = tpl.map((g, k) => { const list = spots.filter((_, i) => i % tpl.length === k); if (!list.length) return null;
      const gi = g.clone(), aI = new Float32Array(list.length * 4); list.forEach((p, j) => aI.set([p.band, (p.r * 7.3) % 1, p.r, 0], j * 4)); gi.setAttribute('aI', new THREE.InstancedBufferAttribute(aI, 4));
      const im = new THREE.InstancedMesh(gi, mat, list.length), [s0, s1] = sc[kind[k]];
      list.forEach((p, j) => im.setMatrixAt(j, M4.compose(P.set(p.x, p.y - 0.15, p.z), Q.setFromAxisAngle(Yax, p.r * 40), Sc.setScalar(s0 + s1 * ((p.r * 13.7) % 1)))));
      im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; im.renderOrder = -4; stage.world.add(im); return im; });
    // sea fans: lace held across the current, a lattice of fine branches with glowing polyps
    const fans = this.place(150, 16, 110, 43, 5), aF = new Float32Array(fans.length * 4), aG = new Float32Array(fans.length * 4);
    fans.forEach((p, i) => { aF.set([p.x, p.y - 0.1, p.z, 1.6 + 2.6 * ((p.r * 11.3) % 1)], i * 4); aG.set([p.band, (p.r * 5.1) % 1, p.r, 0.6 + p.r * 0.5], i * 4); });
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aF', new THREE.InstancedBufferAttribute(aF, 4)); g.setAttribute('aG', new THREE.InstancedBufferAttribute(aG, 4)); g.instanceCount = fans.length;
    const fm = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec4 aF, aG; uniform float uLv[16]; uniform float uTime, uSurge; varying vec2 vUv; varying float vG, vHue, vD, vSd, vY;
void main() { vUv = position.xy + vec2(0.5, 0.0); vG = uLv[int(aG.x)]; vHue = aG.y; vSd = aG.z;
  float a = aG.w * 3.0; vec3 ax = vec3(cos(a), 0.0, sin(a));
  vec3 w = aF.xyz + ax * position.x * aF.w * 1.3 + vec3(0.0, position.y * aF.w, 0.0);
  w += cross(ax, vec3(0.0, 1.0, 0.0)) * sin(uTime * 0.8 + aG.z * 30.0) * 0.12 * position.y * position.y * aF.w * (0.6 + uSurge);   /* it leans and recovers with the surge */
  vD = length(cameraPosition - w); vY = w.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uBg, uCam; varying vec2 vUv; varying float vG, vHue, vD, vSd, vY;
${NOISE}
${BB_GLSL}
${REEF_WATER_GLSL}
void main() {
  vec2 p = vUv - vec2(0.5, 0.0); p.x *= 1.3; float r = length(p), th = atan(p.x, p.y);
  float outline = 0.48 + 0.06 * vnoise(vec2(th * 6.0, vSd * 10.0));
  if (r > outline || vUv.y < 0.0) discard;
  // the lattice: branches fan out from the holdfast and fuse into a net (cell edges), main ribs radiating
  vec2 c = cells(vec2(th * 9.0, r * 22.0 - th * 2.0) + vSd * 30.0); float e = c.y - c.x, fw = fwidth(e) * 1.2 + 1e-3;
  float net = 1.0 - smoothstep(0.06, 0.06 + fw, e);
  float rib = 1.0 - smoothstep(0.0, 0.03 + fwidth(th) * 2.0, abs(fract(th * 3.2 + 0.5 + 0.3 * vnoise(vec2(r * 3.0, vSd))) - 0.5) / 3.2 * 6.0);
  float a = max(net * smoothstep(0.03, 0.12, r), rib * (1.0 - smoothstep(0.35, 0.5, r)));
  if (vD > 40.0) a = max(a, 0.35);
  if (a < 0.5) discard;
  vec3 tint = vHue < 0.5 ? vec3(0.5, 0.18, 0.35) : vec3(0.55, 0.32, 0.12);
  vec3 col = tint * 1.4 * (dayAt(vY) * 0.45 + waterCol(vY) * 0.9) * (0.7 + 0.6 * r);
  vec3 fl = vHue < 0.5 ? vec3(1.0, 0.4, 0.8) : vec3(1.0, 0.75, 0.3);
  float rimg = smoothstep(outline - 0.08, outline, r);
  col += fl * (0.03 + 0.6 * vG) * (0.25 * net + 0.8 * rimg);
  col = underwater(col, vD, vY, uCam.y);
  gl_FragColor = vec4(col, 1.0); }` }));
    fm.frustumCulled = false; fm.renderOrder = -4; stage.world.add(fm); this.fans = fm;
  }
  // sea whips: long thin soft corals in meadows on the sand and the ledges; they lean with the surge of the bass
  buildWhips(stage) {
    const sp = this.place(1400, 10, 70, 47, 0), NS = 8, pos = new Float32Array(sp.length * NS * 2 * 3), aW = new Float32Array(sp.length * NS * 2 * 4);
    let o = 0; for (const p of sp) for (let i = 0; i < NS; i++) for (const e of [i, i + 1]) { aW.set([p.x, p.y, p.z, e / NS], o * 4); pos.set([p.band, p.r, 0], o * 3); o++; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aW', new THREE.BufferAttribute(aW, 4));
    const m = new THREE.LineSegments(g, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */`attribute vec4 aW; uniform float uLv[16]; uniform float uTime, uSurge; uniform vec3 uCam; varying float vA; varying vec3 vC;
void main() { float s = aW.w, sd = position.y, L = 1.2 + 2.2 * fract(sd * 7.7);
  vec2 lean = vec2(sin(uTime * 0.7 + sd * 30.0 + aW.x * 0.05), cos(uTime * 0.6 + sd * 17.0 + aW.z * 0.05)) * (0.25 + 0.9 * uSurge);
  vec3 w = aW.xyz + vec3(lean.x * s * s * L * 0.5, s * L, lean.y * s * s * L * 0.5);
  float g = uLv[int(position.x)], d = length(uCam - w);
  vC = mix(vec3(0.9, 0.45, 0.2), vec3(1.0, 0.8, 0.4), s) * (0.03 + 0.5 * g * s * s);
  vA = smoothstep(1.5, 4.0, d) * (1.0 - smoothstep(45.0, 75.0, d));
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`varying float vA; varying vec3 vC; void main() { gl_FragColor = vec4(vC * vA, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -3; stage.world.add(m); this.whips = m;
  }
  buildJellies(stage) {
    const NJ = 260; this.NJ = NJ; this.jk = 0;
    this.aA = new THREE.InstancedBufferAttribute(new Float32Array(NJ * 4).fill(0), 4); this.aB = new THREE.InstancedBufferAttribute(new Float32Array(NJ * 4), 4); this.aC = new THREE.InstancedBufferAttribute(new Float32Array(NJ * 4), 4);
    for (let i = 0; i < NJ; i++) { this.aA.array[i * 4 + 3] = -999; this.aC.array[i * 4 + 3] = 1; }
    for (const a of [this.aA, this.aB, this.aC]) a.setUsage(THREE.DynamicDrawUsage);
    // the bell: a lathe from the apex to the margin, which curls in a little
    // a moon jelly's bell: a low saucer, its thin margin turned down a little
    const prof = []; for (let i = 0; i <= 32; i++) { const s = i / 32, rr = Math.pow(Math.sin(s * Math.PI * 0.5), 0.85) + 0.03 * Math.max(0, s - 0.8) / 0.2, y = 0.36 * Math.pow(Math.cos(s * Math.PI * 0.5), 1.15) - 0.07 * Math.pow(Math.max(0, s - 0.78) / 0.22, 2); prof.push(new THREE.Vector2(Math.max(rr, 1e-3), y)); }
    const lg = new THREE.LatheGeometry(prof, 80), bg = new THREE.InstancedBufferGeometry();
    bg.index = lg.index; for (const k of ['position', 'normal', 'uv']) bg.setAttribute(k, lg.attributes[k]); bg.setAttribute('aA', this.aA); bg.setAttribute('aB', this.aB); bg.setAttribute('aC', this.aC); bg.instanceCount = NJ;
    const U = { ...stage.shared, ...this.u };
    const bell = new THREE.Mesh(bg, new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */`${JELLY_GLSL}
uniform vec3 uCam; varying vec3 vN, vV; varying vec2 vUv; varying float vA, vHue, vC, vPh;
void main() { jelly(); vA = jA; if (jA <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // the contraction runs as a wave from the apex down to the margin (the margin lags), so the bell flexes instead of
  // scaling; the thin margin flicks in last and flares out as it relaxes; a slight uneven wobble keeps it alive
  float sv = uv.y, th = uv.x * 6.2832, c = jCon(fract(jPh - 0.13 * sv)), cm = jCon(fract(jPh - 0.13));
  float lap = 1.0 - 0.075 * smoothstep(0.8, 1.0, sv) * (1.0 - abs(cos(th * 8.0)));                         /* eight shallow lappets round the margin */
  float wob = 1.0 + 0.03 * sv * sin(th * 3.0 + jPh * 6.2832 + aC.y * 10.0) + 0.02 * sv * sin(th * 5.0 - jPh * 4.0 + aC.y * 4.0);
  float sq = 1.0 - 0.27 * c * smoothstep(0.15, 1.0, sv);
  vec3 lp = position; lp.xz *= lap * wob * sq * jSz; lp.y *= jSz * (0.9 + 0.26 * c);
  float mg = smoothstep(0.72, 1.0, sv); lp.y -= jSz * mg * (0.07 * cm - 0.035 * (1.0 - cm)); lp.xz *= 1.0 + 0.05 * mg * (1.0 - cm);
  mat3 B = jBasis(); vec3 w = jP + B * lp;
  vN = normalize(B * vec3(normal.x * (0.9 + 0.26 * c), normal.y * sq, normal.z * (0.9 + 0.26 * c))); vV = normalize(uCam - w);
  float d = length(uCam - w); vA *= exp(-.017*max(d-7.,0.)) * smoothstep(2.5, 5.0, d) * smoothstep(1.5 + 2.0 * jSz, 4.0 + 4.5 * jSz, length(uCam - jP));   /* a jellyfish drifting at the lens fades out whole instead of covering the picture */
  vUv = uv; vHue = aC.x; vC = c; vPh = jPh;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}
varying vec3 vN, vV; varying vec2 vUv; varying float vA, vHue, vC, vPh;
vec3 jPal(float h) { return h < 0.2 ? vec3(0.35, 0.95, 1.0) : h < 0.4 ? vec3(0.62, 0.48, 1.0) : h < 0.6 ? vec3(1.0, 0.42, 0.78) : h < 0.8 ? vec3(0.45, 1.0, 0.7) : vec3(1.0, 0.72, 0.35); }
void main() { if (vA < 0.005) discard;
  // nearly invisible jelly: what shows is where light grazes the thin bell (Fresnel), the four pale horseshoe
  // gonads seen through the top, the fine radial canals and the ring canal at the margin
  float s = vUv.y, th = vUv.x * 6.2832, nv = abs(dot(normalize(vN), normalize(vV)));
  float rim = pow(1.0 - nv, 3.0);
  float q = mod(th, 1.5708) - 0.7854; vec2 gp = vec2(q * max(s, 0.05) * 2.2, s - 0.3);
  float gx = (length(gp) - 0.09) / 0.022, gon = exp(-gx * gx) * smoothstep(-0.02, 0.06, gp.y + 0.06);
  float fwx = fwidth(vUv.x) * 16.0 + 1e-3, can = (1.0 - smoothstep(0.0, 0.03 + fwx, abs(fract(vUv.x * 16.0) - 0.5) * 0.4)) * smoothstep(0.2, 0.45, s) * (1.0 - smoothstep(0.92, 0.98, s));
  float rgx = (s - 0.95) / 0.012, ring = exp(-rgx * rgx);
  // finer structure: branching canals in the outer bell, the fine coronal muscle rings that drive the stroke, a
  // soft sheen of the light from above on the curved top
  float fwy = fwidth(s) * 150.0 + 1e-3, mus = (0.5 + 0.5 * cos(s * 150.0)) * smoothstep(0.62, 0.75, s) * (1.0 - smoothstep(0.9, 0.95, s)) * (1.0 - smoothstep(0.4, 1.2, fwy));
  float fwb = fwidth(vUv.x) * 32.0 + 1e-3, br = (1.0 - smoothstep(0.0, 0.03 + fwb, abs(fract(vUv.x * 32.0 + 0.5) - 0.5) * 0.4)) * smoothstep(0.55, 0.75, s) * (1.0 - smoothstep(0.92, 0.98, s));
  vec3 Nn = normalize(vN); if (dot(Nn, vV) < 0.0) Nn = -Nn;
  float sh = pow(max(dot(reflect(-normalize(vV), Nn), vec3(0.0, 1.0, 0.0)), 0.0), 24.0) * (1.0 - s * 0.6);
  vec3 P = mix(jPal(vHue), vec3(0.85, 0.92, 1.0), 0.5);
  vec3 col = P * (0.012 + 0.36 * rim + 0.1 * can + 0.05 * br + 0.035 * mus + 0.14 * ring) + vec3(0.8, 0.92, 1.0) * sh * 0.1 + mix(P, vec3(1.0, 0.75, 0.85), 0.5) * gon * 0.5;
  vec4 bellNote=acousticAt(.48*vHue+.32*s);
  col*=.69+.45*vC+.21*bellNote.y;
  col+=P*(.12*can+.056*mus)*smoothstep(.12,.85,s)*(.42+.58*vC);
  col+=P*(.11*can+.08*mus+.06*ring)*bellNote.z;
  gl_FragColor = vec4(col * vA * (1.0 - 0.6 * smoothstep(0.97, 1.0, s)), 1.0); }` }));
    bell.frustumCulled = false; bell.renderOrder = 6; stage.world.add(bell); this.bell = bell;
    // tentacles: fourteen marginal ones and four frilled oral arms, each a chain that waves behind the bell
    const NT = 60, NS = 26, tp = []; for (let k = 0; k < NT; k++) for (let i = 0; i < NS; i++) for (const e of [i, i + 1]) tp.push(k, e / NS, 0);
    const tg = new THREE.InstancedBufferGeometry(); tg.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3)); tg.setAttribute('aA', this.aA); tg.setAttribute('aB', this.aB); tg.setAttribute('aC', this.aC); tg.instanceCount = NJ;
    const ten = new THREE.LineSegments(tg, new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */`${JELLY_GLSL}
uniform vec3 uCam; varying float vA, vS; varying vec3 vCol;
void main() { jelly(); float k = position.x, s = position.y; vS = s;
  if (jA <= 0.0) { vA = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  bool oral = k < 12.0; float arm = floor(k / 3.0), strand = mod(k, 3.0) - 1.0, h = fract(sin(k * 12.9 + aC.y * 40.0) * 43758.5);
  float th = oral ? arm * 1.5708 + 0.4 + strand * 0.12 : (k - 12.0 + 0.35 * h) / 48.0 * 6.2832;
  float cm = jCon(fract(jPh - 0.13));                                                                     /* the margin's own stroke */
  float r0 = oral ? 0.1 + 0.03 * strand : 0.97 * (1.0 - 0.27 * cm), L = jSz * (oral ? 1.3 + 0.4 * fract(sin(arm * 7.1 + aC.y * 30.0) * 43758.5) : 1.0 + 1.9 * h * h);
  // each point of a tentacle hangs from where the bell was a moment earlier (further down = longer ago), along the
  // axis it had then: the tentacles trail the bell's path and swing after it, a heavy oral arm less than a fine thread
  float lag = s * (oral ? 0.55 : 1.1) * (0.8 + 0.4 * h);
  vec3 Pl, Al; jState(jAge - lag, Pl, Al); mat3 Bl = jBasisOf(Al, jSpin(jAge - lag));
  float cl = jCon(fract(jPh - 0.13 - lag * jRate));                                                         /* the stroke travels down the thread */
  vec3 rd = vec3(cos(th), 0.0, sin(th)), tg = vec3(-sin(th), 0.0, cos(th));
  vec3 lp = rd * r0 * jSz + vec3(0.0, (oral ? 0.05 : -0.02) * jSz, 0.0);
  float wv = sin(s * 7.0 - jPh * 6.2832 + th * 2.0 + h * 6.0) * 0.12 * s * jSz;                              /* a slow wave runs down each one */
  float fr = oral ? sin(s * 28.0 + strand * 2.0 + arm - jPh * 3.0) * 0.065 * jSz * (0.4 + s) : 0.0;           /* the oral arms are frilled */
  float spread = (oral ? 0.18 : 0.34) * s * jSz * (1.0 - cl) * (0.6 + 0.4 * h);                               /* pulled in on the stroke, spread as the bell relaxes */
  float curl = oral ? 0.0 : 0.05 * jSz * sin(s * 12.0 + h * 20.0 + jAge * 0.7) * s;                           /* fine threads never hang quite straight */
  lp += tg * (wv + fr + curl) + rd * spread;
  lp.y -= s * L * (1.0 - 0.1 * cl);
  vec3 w = Pl + Bl * lp;
  float d = length(uCam - w);
  vA = jA * exp(-.021*max(d-7.,0.)) * smoothstep(2.5, 5.0, d) * smoothstep(1.5 + 2.0 * jSz, 4.0 + 4.5 * jSz, length(uCam - jP)) * pow(1.0 - s, oral ? 0.9 : 1.4) * (oral ? 0.3 : 0.15);
  vCol = mix(jPal(aC.x), vec3(0.9, 0.95, 1.0), oral ? 0.35 : 0.55);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`varying float vA, vS; varying vec3 vCol; void main() { if (vA < 0.004) discard; gl_FragColor = vec4(vCol * vA, 1.0); }` }));
    ten.frustumCulled = false; ten.renderOrder = 6; stage.world.add(ten); this.tent = ten;
    this._last = -99; this._sec = 0; this._amb = 0; this._t = 0; this.r = rng(77);
  }
  spawn(t, P, dir, size, hue, rate, life) {
    const i = this.jk++ % this.NJ, A = this.aA.array, B = this.aB.array, C = this.aC.array;
    A.set([P.x, P.y, P.z, t], i * 4); B.set([dir.x, dir.y, dir.z, size], i * 4); C.set([hue, this.r(), rate, life], i * 4);
    this._dirty = true;
  }
  // a sound wave becomes a swarm: jellies appear on a shell round the stage, never between the camera and the
  // membrane, and drift outward as the wave front would
  swarm(t, n, big, hue) {
    const st = this.stage, fr = st.frameAt(Math.min(st.A.duration, t + 0.2)), toCam = st.camera.position.clone().sub(fr.p).normalize(), r = this.r, A = st.A;
    const rate = Math.max(0.35, Math.min(1.4, A.tempo / 60 / 2));
    for (let k = 0; k < n; k++) { let dir = null;
      for (let tries = 0; tries < 8; tries++) { const z = r() * 1.3 - 0.4, ph = r() * 6.28, q = Math.sqrt(Math.max(0, 1 - z * z)); const c = new THREE.Vector3(q * Math.cos(ph), z, q * Math.sin(ph)); if (c.dot(toCam) < 0.35) { dir = c; break; } }
      if (!dir) continue;
      const rr = 6 + 9 * r(), P = fr.p.clone().addScaledVector(dir, rr), sz = big ? 0.6 + 0.8 * r() : 0.25 + 0.4 * r();
      this.spawn(t + k * 0.04, P, dir.clone().multiplyScalar(0.25 + 0.35 * r()), sz, (hue + 0.18 * (r() - 0.5) + 1) % 1, rate * (big ? 1 : 2) * (0.9 + 0.2 * r()), 12 + 8 * r()); }
  }
  update(t, dt, fr) {
    const st = this.stage, A = st.A, Fe = features(st, t), en = st.energy, U = this.u, r = this.r;
    const lv = this.lvU.value; for (let b = 0; b < 16; b++) { const tg = Math.min(1, Fe.spec[b] * (0.55 + 0.7 * en)); lv[b] += (tg - lv[b]) * (1 - Math.exp(-dt * (tg > lv[b] ? 10 : 2))); }
    { const a = momentAge(st, t); if (this.trail) this.trail.visible = a != null && a > -0.2 && a < 17; if (this.column) this.column.visible = a != null && a > -0.2 && a < 13.5;
      // the column stands where the eye is when the moment comes: ahead, to the side of the stage (never over it), from the floor to the light
      if (a == null || a < -0.3) this._colSet = false;
      else if (!this._colSet && this.column && a < 13.5) { this._colSet = a > 0.5;   /* follows the eye until the column has started, then stands */ const cam = st.camera, c = cam.position, fw = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).setY(0);
        if (fw.lengthSq() < 1e-4) fw.set(1, 0, 0); fw.normalize(); const rt = new THREE.Vector3(-fw.z, 0, fw.x), pr = st.frameAt(t).p.clone().project(cam), side = pr.x > 0 ? -1 : 1;
        const x = c.x + fw.x * 52 + rt.x * 17 * side, z = c.z + fw.z * 52 + rt.z * 17 * side, y0 = this.height(x, z); this.colU.uC.value.set(x, y0, z, Math.max(this.colU.uC.value.w, c.y + 34)); } }
    U.uSurge.value += (Math.min(1, Fe.low * (0.6 + en)) - U.uSurge.value) * (1 - Math.exp(-dt * 1.5));
    if (t < this._t - 0.5) { for (let i = 0; i < this.NJ; i++) this.aA.array[i * 4 + 3] = -999; this._dirty = true; this._last = -99; this._sec = 0; while (this._sec < A.sections.length && A.sections[this._sec] <= t) this._sec++; }
    const el = Math.min(1, Math.max(0, t - this._t)); this._t = t;
    let cen = 0, tot = 0; for (let b = 0; b < 16; b++) { cen += b * Fe.spec[b]; tot += Fe.spec[b]; } const hue = tot > 0 ? (cen / tot) / 15 : 0.3;
    if (Fe.hitT > this._last && t - Fe.hitT < 0.25 && Fe.hitA > 0.25 && Fe.hitT - this._last > 0.35) { this._last = Fe.hitT;
      const big = Fe.low > Fe.high; this.swarm(Fe.hitT, Math.round(2 + 6 * Fe.hitA * (0.5 + en)), big, (hue * 0.5 + r() * 0.5) % 1); }
    while (this._sec < A.sections.length && A.sections[this._sec] <= t) { const ts = A.sections[this._sec++]; if (ts > 0.5 && t - ts < 0.5) this.swarm(t, 12, true, r()); }
    // and always a few drifting far off in the blue
    this._amb += el * (0.8 + 1.5 * en); while (this._amb >= 1) { this._amb -= 1; const fa = st.frameAt(Math.min(A.duration, t + 3 + 6 * r())), side = r() < 0.5 ? -1 : 1;
      const P = fa.p.clone().addScaledVector(fa.bin, side * (16 + 30 * r())).addScaledVector(fa.up, -2 + 12 * r());
      this.spawn(t, P, new THREE.Vector3((r() - 0.5) * 0.2, 0.1, (r() - 0.5) * 0.2), 0.4 + 0.9 * r(), r(), 0.4 + 0.3 * r(), 20 + 10 * r()); }
    if (this._dirty) { for (const a of [this.aA, this.aB, this.aC]) a.needsUpdate = true; this._dirty = false; }
    // the swarm's light near the stage
    U.uLamp.value.set(fr.p.x, fr.p.y + 1.5, fr.p.z);
    U.uGlow.value.set(fr.p.x, fr.p.y + 2, fr.p.z, Math.min(1.2, 0.15 + 0.9 * Math.exp(-(t - this._last) * 0.6) * (0.4 + en)));
  }
}
// the sun above the water follows the music: a dim, blue reef in the quiet, sunlight and dancing caustics pouring
// down as the music swells, and brightest once the song's moment has passed
ReefWorld.prototype.arc = function (t, a) { const want = 0.72 + 0.5 * a.e + 0.12 * a.post; this.u.uSunK.value += (want - this.u.uSunK.value) * 0.04; };
// the climax: the water column fills — two hundred jellies rise round the stage in rings, from the floor upward
// 高潮奇观 · 光的航迹: at the song's moment the plankton all along the stage's route light up — outward from where the
// membrane is, along the road it came by and the road it will take, a wave of blue-green sparks running for hundreds of
// metres in a few seconds, then glowing on and twinkling out. Beside the stage, from the reef floor, a column of light
// shoots up toward the surface: a bright core rising in under a second, a stream of light rising round it, spreading
// as it reaches the bright window overhead
ReefWorld.prototype.buildMoment = function (stage) {
  const M = stage.moment; if (!M) return;
  const T = stage.A.duration, tm = M.t, r = rng(5150), gs = () => { let a = 0; for (let k = 0; k < 4; k++) a += r(); return (a - 2) / 0.577; };
  // the plankton: a loose tube round the route, 40 s of it either side of the moment
  { const N = 30000, aP = new Float32Array(N * 4), aS = new Float32Array(N * 2); let n = 0, guard = 0;
    while (n < N && guard++ < N * 4) { const dt = (r() * 2 - 1) * 40, ts = Math.max(0, Math.min(T, tm + dt)), f = stage.frameAt(ts);
      const p = f.p.clone().addScaledVector(f.bin, gs() * 10).addScaledVector(f.up, 1.5 + gs() * 5).addScaledVector(f.tan, gs() * 3);
      if (p.y < this.height(p.x, p.z) + 0.4) continue;
      aP.set([p.x, p.y, p.z, tm + Math.abs(ts - tm) * 0.11 + 0.05 * r()], n * 4); aS.set([r(), r()], n * 2); n++; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); g.setAttribute('aP', new THREE.BufferAttribute(aP.subarray(0, n * 4), 4)); g.setAttribute('aS', new THREE.BufferAttribute(aS.subarray(0, n * 2), 2));
    const m = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...stage.shared },
      vertexShader: /* glsl */`attribute vec4 aP; attribute vec2 aS; uniform float uTime, uPixel; uniform vec3 uCam; varying float vB; varying vec3 vC;
void main() { float age = uTime - aP.w; vB = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); if (age < 0.0 || age > 12.0) return;
  float flash = exp(-age / 0.35) * (1.0 - exp(-age * 40.0)), glow = (1.0 - exp(-age * 6.0)) * exp(-age / 4.5) * (0.55 + 0.45 * sin(uTime * (3.0 + 5.0 * aS.x) + aS.y * 40.0));
  vec3 p = aP.xyz + vec3(sin(uTime * 0.4 + aS.x * 20.0), sin(uTime * 0.3 + aS.y * 9.0) * 0.6 + 0.12 * age, cos(uTime * 0.35 + aS.y * 17.0)) * 0.35;
  float d = length(uCam - p); vB = (1.6 * flash + 0.55 * glow) * smoothstep(2.0, 5.0, d) * (1.0 - smoothstep(110.0, 160.0, d));
  vC = mix(vec3(0.3, 0.95, 1.0), vec3(0.35, 1.0, 0.7), aS.x);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); gl_PointSize = clamp((1.6 + 1.6 * aS.y) * uPixel * 30.0 / max(d, 1.0), 1.2, 4.0) * (1.0 + 0.6 * flash); }`,
      fragmentShader: /* glsl */`varying float vB; varying vec3 vC; void main() { if (vB < 0.004) discard; float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vC * vB * (exp(-d * d * 4.0) + 0.15 * exp(-d * 1.5)), 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = 6; stage.world.add(m); this.trail = m; }
  // the column: beside the stage (to the side away from the camera's usual side), from the reef floor upward
  { const f = stage.frameAt(Math.min(T, tm + 1.5)), c = f.p.clone().addScaledVector(f.bin, 22).addScaledVector(f.tan, 10), y0 = this.height(c.x, c.z), y1 = f.p.y + 48;
    const N = 9000, aS = new Float32Array(N * 4); for (let i = 0; i < N; i++) aS.set([r(), r(), r(), r()], i * 4);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aS', new THREE.BufferAttribute(aS, 4));
    this.colU = { uC: { value: new THREE.Vector4(c.x, y0, c.z, y1) }, uT0: { value: tm } };
    const m = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...stage.shared, ...this.colU },
      vertexShader: /* glsl */`attribute vec4 aS; uniform float uTime, uT0, uPixel; uniform vec3 uCam; uniform vec4 uC; varying float vB; varying vec3 vC;
void main() { vB = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  float a = uTime - uT0, H = uC.w - uC.y; if (a < 0.0 || a > 13.0) return;
  float core = aS.w < 0.35 ? 1.0 : 0.0, born, h, rad, ang;
  if (core > 0.5) { born = aS.x * 0.25; float age = a - born; if (age < 0.0) return;                   // the core: shoots up in under a second
    h = min(1.0, age / 0.85) * aS.y; rad = 1.3 * sqrt(aS.z) * (0.7 + 0.6 * h); ang = aS.x * 80.0 + age * 1.5;
    vB = 0.8 * exp(-age / 2.6) * (1.0 - smoothstep(0.92, 1.0, h)) * (0.4 + 0.6 * exp(-aS.z * 2.0)); }
  else { born = aS.x * 6.0; float age = a - born; if (age < 0.0) return;                              // the stream: rising light round it, for six seconds
    float sp = 0.45 + 0.4 * aS.y; h = fract(aS.z + age * sp * 0.22); if (age * sp * 0.22 > 1.0 - aS.z) return;
    rad = (1.2 + 2.2 * aS.y) * (1.0 + 1.8 * h * h); ang = aS.w * 6.2832 + age * (1.0 + aS.y) + h * 4.0;
    vB = 0.7 * (1.0 - smoothstep(0.75, 1.0, h)) * smoothstep(0.0, 0.05, h) * (1.0 - smoothstep(7.0, 12.0, a)); }
  vec3 p = vec3(uC.x + cos(ang) * rad, uC.y + h * H, uC.z + sin(ang) * rad);
  float d = length(uCam - p); vB *= smoothstep(2.0, 6.0, d);
  vC = mix(vec3(0.35, 1.0, 0.8), vec3(0.3, 0.8, 1.0), h);                              /* the reef's own living light: green-cyan, bluer as it rises */
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); gl_PointSize = clamp((core > 0.5 ? 3.2 : 2.2) * uPixel * 40.0 / max(d, 1.0), 1.3, 6.0); }`,
      fragmentShader: /* glsl */`varying float vB; varying vec3 vC; void main() { if (vB < 0.004) discard; float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vC * vB * exp(-d * d * 3.5), 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = 6; stage.world.add(m); this.column = m; }
};
ReefWorld.prototype.onDrop = function (d, t) {
  if (!d.moment) { this.swarm(t, 24, true, this.r()); return; }
  const st = this.stage, f0 = st.frameAt(Math.min(st.A.duration, d.t + 1.5)), r = this.r, rate = Math.max(0.35, Math.min(1.2, st.A.tempo / 60 / 2));
  for (let k = 0; k < 150; k++) { const a = r() * 6.2832, rr = 6 + 26 * Math.sqrt(r()), P = f0.p.clone().addScaledVector(f0.bin, Math.cos(a) * rr).addScaledVector(f0.tan, Math.sin(a) * rr);
    P.y = this.fy + 2 + 22 * r(); if (P.distanceTo(st.camera.position) < 5) continue;
    this.spawn(t + r() * 3.5, P, new THREE.Vector3(Math.cos(a) * 0.15, 0.35, Math.sin(a) * 0.15), 0.35 + 0.9 * r(), (k % 5) / 5 + 0.1, rate * (0.8 + 0.5 * r()), 16 + 8 * r()); }
};


// ============================================================================================== 火树银花 · 打铁花 Iron Flowers
// 打铁花 on the water, as the river towns stage it at the blue hour: performers stand on old wooden boats and on
// tall scissor-frame platforms out on the river; beside each a little furnace (化铁炉) melts iron at some 1600 °C.
// A performer scoops a ladle and strikes it upward with a stick, hard — the iron bursts high over the water into a
// tree of fire (火树): thousands of droplets that burn as they fly, white-gold needles arcing out and down, cooling
// to amber (their blackbody colour), many bursting again as the carbon in them boils out, a glitter of fine sparks
// hanging in the crown. Where they reach the river they die. The rippled water doubles everything, broken into
// streaks of gold; along both banks the pavilions of the old town stand on their stone footings, rows of red
// lanterns under the eaves. The drums strike the iron: every hit flings a ladle on a platform ahead, a new section
// fires a salvo down the river, the climax sets every platform near the stage going at once — 火树银花不夜天.
// The light of a burst falls on the water and the buildings near it only: never a flash of the whole frame.
const IRON_NS = 28;
const IRON_GLSL = /* glsl */`
uniform vec4 uKP[${IRON_NS}], uKL[${IRON_NS}], uKQ[${IRON_NS}]; uniform float uTime, uGy; uniform vec2 uRes;
float h1(float n) { return fract(sin(n) * 43758.5453); }
// a droplet thrown from P with velocity v under linear drag k and gravity: the exact path
vec3 fly(vec3 P, vec3 v, float k, float t) { float e = exp(-k * t); return P + v * (1.0 - e) / k - vec3(0.0, 9.8, 0.0) * (t / k - (1.0 - e) / (k * k)); }
vec3 flyV(vec3 v, float k, float t) { float e = exp(-k * t); return v * e - vec3(0.0, 9.8, 0.0) * (1.0 - e) / k; }
// a needle on the screen from a (head) to b (tail): a quad wpx wide, its corner chosen by c
vec4 needle(vec3 a, vec3 b, vec2 c, float wpx, out float ok) {
  vec4 A = projectionMatrix * viewMatrix * vec4(a, 1.0), B = projectionMatrix * viewMatrix * vec4(b, 1.0);
  ok = (A.w > 0.1 && B.w > 0.1) ? 1.0 : 0.0; if (ok < 0.5) return vec4(2.0, 2.0, 2.0, 1.0);
  // Keep the luminous area of overlapping sparks stable on small framebuffers.
  float coverage=clamp(uRes.y/1080.,.18,1.);
  wpx*=mix(.44,1.,coverage);
  ok*=mix(.16,1.,coverage);
  vec2 sa = A.xy / A.w, sb = B.xy / B.w, d = (sa - sb) * uRes; float L = length(d);
  vec2 dir = L > 0.5 ? d / L : vec2(0.0, 1.0), nrm = vec2(-dir.y, dir.x);
  vec4 P = mix(A, B, c.x); vec2 ext = dir * (c.x < 0.5 ? 1.0 : -1.0) * wpx * 0.5;                      /* rounded ends: a little past each point */
  P.xy += (nrm * c.y * wpx * 0.5 + ext) / uRes * 2.0 * P.w; return P; }
// the river: a droplet that reaches it is quenched (a short fade just above the surface)
float above(vec3 p) { return smoothstep(uGy - 0.05, uGy + 0.35, p.y); }`;
// a riverside pavilion (水阁): stone footing rising out of the water, a timber ground floor with lattice windows and
// red columns, an upper storey, upturned eaves; ids 0 lattice walls, 1 tiles, 2 stone, 3 red timber
function riverHouse(W, D, H, rnd) {
  const parts = [], add = (g, m, x, y, z) => { g.translate(x, y, z); parts.push([g, m]); };
  add(new THREE.BoxGeometry(W + 1.2, 2.4, D + 1.2), 2, 0, -0.6, 0);                                         // the footing, its foot in the river
  add(new THREE.BoxGeometry(W, H, D), 0, 0, 0.6 + H / 2, 0);
  for (const sx of [-1, 1]) for (let k = 0; k <= Math.round(W / 2.2); k++) { const x = -W / 2 + k * W / Math.round(W / 2.2); add(new THREE.CylinderGeometry(0.16, 0.18, H, 8), 3, x, 0.6 + H / 2, sx * (D / 2 + 0.45)); }   // the veranda columns
  const R = Math.max(W, D) / 2 + 1.3, roof = roofGeometry(R, 0.42 * R, 1.1, 16); roof.scale((W / 2 + 1.3) / R, 1, (D / 2 + 1.3) / R); add(roof, 1, 0, 0.6 + H + 0.05, 0);
  if (rnd() < 0.7) { const H2 = H * 0.85, W2 = W * 0.7, D2 = D * 0.7, R2 = Math.max(W2, D2) / 2 + 1.0;     // the upper storey
    add(new THREE.BoxGeometry(W2, H2, D2), 0, 0, 0.6 + H + 0.42 * R * 0.45 + H2 / 2, 0);
    const r2 = roofGeometry(R2, 0.45 * R2, 1.0, 14); r2.scale((W2 / 2 + 1.0) / R2, 1, (D2 / 2 + 1.0) / R2); add(r2, 1, 0, 0.6 + H + 0.42 * R * 0.45 + H2 + 0.05, 0); }
  return mergeParts(parts);
}
// a performer seen against the fire: legs, a padded jacket, a broad straw hat; one arm raised with the stick
function performer(parts, x, z, ry, deck, raise, id = 6) {
  const add = (g, px, py, pz) => { g.rotateY(ry); const v = new THREE.Vector3(px, py, pz).applyAxisAngle(new THREE.Vector3(0, 1, 0), ry); g.translate(x + v.x, deck + v.y, z + v.z); parts.push([g, id]); };
  add(new THREE.CylinderGeometry(0.09, 0.08, 0.85, 6), -0.12, 0.43, 0); add(new THREE.CylinderGeometry(0.09, 0.08, 0.85, 6), 0.12, 0.43, 0);
  add(new THREE.CylinderGeometry(0.2, 0.25, 0.75, 8), 0, 1.22, 0);
  add(new THREE.SphereGeometry(0.13, 8, 6), 0, 1.72, 0);
  add(new THREE.ConeGeometry(0.42, 0.22, 14), 0, 1.86, 0);
  { const a = new THREE.CylinderGeometry(0.05, 0.05, 0.7, 5); a.rotateZ(raise ? -2.6 : 0.25); add(a, raise ? 0.28 : -0.28, raise ? 1.72 : 1.1, 0); }
  { const a = new THREE.CylinderGeometry(0.05, 0.05, 0.7, 5); a.rotateZ(raise ? 0.5 : -0.25); add(a, raise ? -0.25 : 0.28, 1.1, 0); }
  if (raise) { const s = new THREE.CylinderGeometry(0.025, 0.025, 1.6, 4); s.rotateZ(-2.75); add(s, 0.62, 2.45, 0); }   // the stick
}
// an old river boat: a long hull with raised ends and a low cabin aft, a mast; two performers and the furnace on deck
function ironBoat() {
  const parts = [], g = new THREE.BoxGeometry(12, 1.8, 3.4, 24, 2, 4), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), u = x / 6, w = Math.sqrt(Math.max(0.0, 1 - Math.pow(Math.abs(u), 3.2))), y = p.getY(i);
    p.setZ(i, p.getZ(i) * (0.25 + 0.75 * w) * (y < 0 ? 0.8 : 1)); p.setY(i, y + 0.9 * Math.pow(Math.abs(u), 2.4) * (y > 0 ? 1 : 0.4)); }
  g.computeVertexNormals(); g.translate(0, 0.3, 0); parts.push([g, 4]);
  { const c = new THREE.BoxGeometry(3.6, 1.5, 2.6); c.translate(-3.2, 1.95, 0); parts.push([c, 4]); const cr = new THREE.CylinderGeometry(1.45, 1.45, 3.8, 14, 1, false, 0, Math.PI); cr.rotateZ(Math.PI / 2); cr.rotateY(Math.PI / 2); cr.rotateY(Math.PI / 2); cr.scale(1, 0.35, 1); cr.translate(-3.2, 2.7, 0); parts.push([cr, 5]); }
  { const m = new THREE.CylinderGeometry(0.09, 0.12, 7.5, 6); m.translate(0.8, 4.9, 0); parts.push([m, 4]); }
  { const f = new THREE.CylinderGeometry(0.45, 0.55, 0.9, 12); f.translate(3.4, 1.65, 0.4); parts.push([f, 7]); const mo = new THREE.CylinderGeometry(0.33, 0.33, 0.05, 12); mo.translate(3.4, 2.12, 0.4); parts.push([mo, 8]); }
  performer(parts, 2.2, -0.4, 0.3, 1.2, true); performer(parts, 3.9, -0.6, -0.4, 1.2, false);
  return { g: mergeParts(parts), deck: 1.2, launch: new THREE.Vector3(2.5, 3.6, -0.4) };
}
// a scissor-frame platform (as in the river shows): a pontoon, crossed legs, a small deck high over the water
function ironStand() {
  const parts = [], _up = new THREE.Vector3(0, 1, 0), _q = new THREE.Quaternion(), H = 4.6;
  const bar = (a, b, rad, id) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), L = A.distanceTo(B); const g = new THREE.CylinderGeometry(rad, rad, L, 6, 1, true); g.translate(0, L / 2, 0); g.applyQuaternion(_q.setFromUnitVectors(_up, B.clone().sub(A).normalize())); g.translate(A.x, A.y, A.z); parts.push([g, id]); };
  { const pn = new THREE.BoxGeometry(6, 0.7, 5); pn.translate(0, 0.1, 0); parts.push([pn, 4]); }
  for (const z of [-1.8, 1.8]) { bar([-2.4, 0.45, z], [2.4, H, z], 0.1, 5); bar([2.4, 0.45, z], [-2.4, H, z], 0.1, 5); bar([0, H / 2 + 0.2, z - 0.1], [0, H / 2 + 0.2, z + 0.1], 0.14, 5); }
  for (const x of [-2.4, 2.4]) bar([x, 0.45, -1.8], [x, 0.45, 1.8], 0.08, 5);
  { const dk = new THREE.BoxGeometry(5.6, 0.22, 4.4); dk.translate(0, H + 0.11, 0); parts.push([dk, 4]); }
  for (const z of [-2.2, 2.2]) bar([-2.8, H + 1.0, z], [2.8, H + 1.0, z], 0.04, 5);
  for (const [x, z] of [[-2.8, -2.2], [2.8, -2.2], [-2.8, 2.2], [2.8, 2.2]]) bar([x, H + 0.2, z], [x, H + 1.0, z], 0.04, 5);
  { const f = new THREE.CylinderGeometry(0.42, 0.5, 0.8, 12); f.translate(1.6, H + 0.62, 1.2); parts.push([f, 7]); const mo = new THREE.CylinderGeometry(0.3, 0.3, 0.05, 12); mo.translate(1.6, H + 1.04, 1.2); parts.push([mo, 8]); }
  performer(parts, -0.4, 0.2, 0.2, H + 0.22, true); performer(parts, 0.9, -0.6, -0.5, H + 0.22, false);
  return { g: mergeParts(parts), deck: H + 0.22, launch: new THREE.Vector3(-0.1, H + 2.6, 0.2) };
}
class IronWorld {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef;
    this.gy = pathFloor(stage) - 2.4; this.level = this.gy;
    this.rf = routeField(stage, 320, 4, 280);
    this.fireU = Array.from({ length: 4 }, () => new THREE.Vector4(0, -1e4, 0, 0));
    this.u = { uLampN: { value: 0.35 }, uGy: { value: this.gy }, uBg: { value: new THREE.Color(S.fog[0]) }, uFire: { value: this.fireU }, uVol: { value: new THREE.Vector4(0, 0, 1, 0) },
      uKP: { value: Array.from({ length: IRON_NS }, () => new THREE.Vector4(0, -1e4, 0, -99)) }, uKL: { value: Array.from({ length: IRON_NS }, () => new THREE.Vector4(0, -1e4, 0, -99)) },
      uKQ: { value: Array.from({ length: IRON_NS }, () => new THREE.Vector4(0, 0, 0, 4)) } };
    { const gp = new THREE.Vector3(0.2, 0.7, -0.68).normalize(); this.stars = starSky(stage, 5000, 515, gp, { twinkle: true, gain: 0.3 }); }
    this.tplB = ironBoat(); this.tplS = ironStand();
    this.placeSheds(stage); this.buildWater(stage); this.buildSky(stage); this.buildTown(stage); this.buildSheds(stage); this.buildRiverLamps(stage); this.buildSparks(stage);
    this.k = 0; this._t = 0; this._last = -99; this._sec = 0; this._acc = 0; this.r = rng(1212); this.big = null;
  }
  // the platforms out on the river: boats and scissor stands in turn, alternating sides, 22–32 m apart along it
  placeSheds(stage) {
    const F = stage.path.frames, L = []; let acc = 0; for (let i = 1; i < F.length; i++) { acc += F[i].p.distanceTo(F[i - 1].p); L.push(acc); }
    const r = rng(616); this.sheds = []; let side = 1;
    for (let s = 10; s < acc && this.sheds.length < 40; s += 22 + 10 * r()) { const i = L.findIndex(v => v >= s); if (i < 0) break; const fr = F[i], bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).setY(0).normalize();
      for (let tries = 0; tries < 8; tries++) { const sd = tries % 2 ? -side : side, p = fr.p.clone().addScaledVector(bin, sd * (24 + 5 * r() + Math.floor(tries / 2) * 6));
        if (this.rf.dist(p.x, p.z) < 19 || this.sheds.some(S => (S.x - p.x) ** 2 + (S.z - p.z) ** 2 < 30 * 30)) continue;
        const boat = this.sheds.length % 2 === 0, tp = boat ? this.tplB : this.tplS;
        const rot = boat ? Math.atan2(-fr.tan.z, fr.tan.x) + (r() - 0.5) * 0.5 : r() * 6.28;                 // a boat lies along the current
        const Lw = tp.launch.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), rot);
        this.sheds.push({ x: p.x, z: p.z, R: boat ? 6.5 : 3.6, boat, rot, deck: this.gy + tp.deck, fx: p.x + Lw.x, fz: p.z + Lw.z, ly: this.gy + tp.launch.y,
          top: this.gy + tp.deck + (boat ? 9.5 : 8.5), t: nearestTime(stage, p), seed: r() }); break; }
      side = -side; }
  }
  // the river at the blue hour: dark water with wind ripples that break every reflection into streaks; it mirrors
  // the sky, the lanterns, the platforms and above all the fire
  buildWater(stage) {
    this.mirror = new Mirror(0.5); this.mirror.y = this.gy; this.mirror.hideThin = false;
    const U = { ...stage.shared, ...this.u, ...this.mirror.u };
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: U,
      vertexShader: /* glsl */`uniform float uGy; varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); w.y = uGy; vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
${ACOUSTIC_GLSL}
uniform vec3 uCam, uBg; uniform vec4 uFire[4], uVol; uniform float uTime; varying vec3 vW;
${NOISE}
${MIRROR_GLSL}
vec2 rip(vec2 q, float s, vec2 v) { vec2 p = q * s + uTime * v; float e = 0.35; return vec2(vnoise(p + vec2(e, 0.0)) - vnoise(p - vec2(e, 0.0)), vnoise(p + vec2(0.0, e)) - vnoise(p - vec2(0.0, e))) / (2.0 * e); }
void main() {
  vec2 q = vW.xz; vec3 V = normalize(uCam - vW); float d = length(uCam - vW);
  // wind ripples on a slow current: three scales, the finer ones fading out with distance before they alias
  float f1 = 1.0 - smoothstep(0.15, 0.6, fwidth(q.x) * 1.6), f2 = 1.0 - smoothstep(0.15, 0.6, fwidth(q.x) * 5.0);
  vec2 g = rip(q, 0.22, vec2(0.05, 0.03)) * 0.7 + rip(q, 0.9, vec2(-0.12, 0.07)) * 0.5 * f1 + rip(q, 3.1, vec2(0.25, -0.2)) * 0.28 * f2;
  vec3 N = normalize(vec3(g.x * 0.09, 1.0, g.y * 0.09));
  float nv = max(dot(N, V), 0.0), F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  // the reflection: displaced mostly up and down the screen, so each light is drawn out into a broken vertical
  // streak on the water (as ripples do to a far light), sharp where the water is calm
  vec2 warp = vec2(g.x * 0.006, g.y * 0.03) * (0.4 + 0.6 * f1) / (1.0 + d * 0.004);
  vec3 refl = mirrorAt(vW, warp, 0.0015);
  vec3 sky = mix(vec3(0.05, 0.05, 0.08), vec3(0.012, 0.025, 0.07), clamp(reflect(-V, N).y * 2.0, 0.0, 1.0));
  vec3 R = uRefOn > 0.5 ? refl : sky;
  vec4 cinderNote=acousticAt(.024*length(q-uEmitter.xz));
  vec3 body=vec3(.004,.009,.014);                                                                 /* the river itself: nearly black, a little green */
  // the climax volley: the whole field of fire doubles in the river, the reflections lifted and a warm sheen on the ripples under it
  float vr = length(vW.xz - uVol.xy), vk = uVol.w * (1.0 - smoothstep(uVol.z * 0.55, uVol.z * 1.25, vr));
  R *= 1.0 + 1.1 * vk;
  float streak=pow(max(0.,1.-abs(g.y)*2.7),5.)*f1;
  float amber=max(0.,R.r-R.b);
  float flickerAA=1.-smoothstep(.07,.38,length(fwidth(q)));
  float glints=.5+.5*cos(q.y*18.+g.x*12.+q.x*3.);
  streak*=1.+.63*(glints-.5)*flickerAA;
  R*=exp(-vec3(.06,.19,.32)*smoothstep(8.,94.,d));
  R/=1.+.36*max(vec3(0.),R-.5);
  vec3 col=body+R*mix(.4,1.12,F);
  col+=vec3(1.,.47,.13)*min(amber,1.3)*(.19+.58*cinderNote.z+.42*cinderNote.w)*streak;
  col*=1.-.2*smoothstep(35.,170.,d);
  col+=vec3(.019,.027,.068)*F+vec3(.055,.012,.004)*pow(1.-abs(dot(N,V)),3.0);
  col += vec3(1.0, 0.6, 0.26) * vk * 0.5 * pow(max(dot(N, normalize(vec3(uVol.x, uCam.y + 30.0, uVol.y) - vW + V * 40.0)), 0.0), 90.0) * f1;
  // the bursts light the ripples round them: each glint of fire on the water
  for (int i = 0; i < 3; i++) { vec4 L = uFire[i]; if (L.w <= 0.0) continue; vec3 l = L.xyz - vW; float r2 = dot(l, l); vec3 H = normalize(normalize(l) + V);
    col += vec3(1.0, 0.68, 0.3) * L.w * 160.0 / (r2 + 90.0) * pow(max(dot(N, H), 0.0), 260.0) * f1;
    float rr = length(vW.xz - L.xz); if (rr < 16.0 && f1 > 0.05) {                                                /* the iron raining on the river: each drop a hiss of light and a ring */
      vec2 g = vW.xz * 1.6, gi = floor(g), gf = fract(g); float h = fract(sin(dot(gi + float(i) * 17.0, vec2(127.1, 311.7))) * 43758.5453);
      float ag = fract(uTime * (0.7 + 0.6 * h) + h * 9.0), live = step(0.55, fract(h * 13.7 + floor(uTime * (0.7 + 0.6 * h) + h * 9.0) * 0.37));
      vec2 c = vec2(fract(h * 7.3), fract(h * 3.1)) * 0.6 + 0.2; float dd = length(gf - c) / 1.6, fw = fwidth(g.x) / 1.6 + 1e-3;
      float spark = (1.0 - smoothstep(0.0, 0.03 + fw, dd)) * exp(-ag * 18.0), rx = (dd - ag * 0.3) / (0.012 + fw), ring = exp(-rx * rx) * (1.0 - ag) * 0.35;
      col += vec3(1.0, 0.62, 0.25) * L.w * (spark * 6.0 + ring) * live * (1.0 - smoothstep(6.0, 16.0, rr)) * f1; } }
  col = mix(col, uBg, smoothstep(90.0, 460.0, d));
  gl_FragColor = vec4(col, 1.0);
}` }));
    m.frustumCulled = false; m.renderOrder = -6; m.scale.set(1100, 1, 1100); stage.world.add(m); this.ground = m;
    this.mirror.hide = [m];
  }
  // the blue hour: deep blue overhead, the last light low in the west, the town's glow on the haze over the roofs,
  // dark hills behind
  buildSky(stage) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(840, 48, 24), new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, side: THREE.BackSide, depthWrite: false,
      vertexShader: /* glsl */`uniform vec3 uCam; varying vec3 vD; void main() { vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * vec4(position + uCam, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uBg; varying vec3 vD;
${NOISE}
void main() { vec3 d = normalize(vD); float y = d.y, az = atan(d.z, d.x);
  vec3 col = mix(vec3(0.05, 0.055, 0.1), vec3(0.008, 0.02, 0.065), smoothstep(0.0, 0.5, y));
  col = mix(col, vec3(0.003, 0.007, 0.03), smoothstep(0.4, 1.0, y));
  col += vec3(0.09, 0.05, 0.03) * exp(-max(y, 0.0) * 14.0) * (0.5 + 0.5 * fbm(vec2(az * 2.0, 0.5)));   /* the town's glow low on the haze */
  col += vec3(0.05, 0.035, 0.05) * exp(-max(y, 0.0) * 6.0) * pow(max(dot(normalize(d.xz + 1e-4), normalize(vec2(-0.8, 0.6))), 0.0), 3.0);   /* the last light in the west */
  float hills = 0.025 + 0.04 * fbm(vec2(az * 3.0, 1.0)) + 0.02 * abs(sin(az * 2.0));
  col = mix(col, vec3(0.006, 0.008, 0.016), 1.0 - smoothstep(hills - 0.003, hills, y));
  col = mix(col, uBg, smoothstep(0.02, -0.03, y));
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -9.5; stage.world.add(m); this.sky = m;
  }
  // the old town along both banks: pavilions on stone footings, lattice windows lit behind paper, red lanterns
  buildTown(stage) {
    const F = stage.path.frames, r = rng(818), L = []; let acc = 0; for (let i = 1; i < F.length; i++) { acc += F[i].p.distanceTo(F[i - 1].p); L.push(acc); }
    const spots = [];
    for (let s = 0; s < acc; s += 8) { const i = L.findIndex(v => v >= s); if (i < 0) break; const fr = F[i], bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).setY(0).normalize();
      for (const side of [-1, 1]) for (const off of [50, 64, 80]) { if (r() < (off === 50 ? 0.05 : 0.18)) continue; const p = fr.p.clone().addScaledVector(bin, side * (off + 4 * r()));
        if (this.rf.dist(p.x, p.z) < 46 || this.sheds.some(S => (S.x - p.x) ** 2 + (S.z - p.z) ** 2 < 16 * 16) || spots.some(q => (q.x - p.x) ** 2 + (q.z - p.z) ** 2 < 10.5 * 10.5)) continue;
        spots.push({ x: p.x, z: p.z, rot: Math.atan2(fr.tan.x, fr.tan.z), k: spots.length % 4 }); } }
    const dims = [[10, 6, 3.6], [12, 7, 3.9], [8, 7, 3.4], [14, 6, 3.8]];
    const tpl = dims.map(([W, D, H], i) => riverHouse(W, D, H, rng(900 + i)));
    const mat = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec2 aQ; varying vec3 vW, vN, vL; varying float vId, vSd; void main() { vId = aQ.x; vL = position; mat4 M = modelMatrix * instanceMatrix;
  vSd = fract(M[3][0] * 0.137 + M[3][2] * 0.071); vec4 w = M * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(M) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uBg; uniform vec4 uFire[4]; uniform float uGy, uTime; varying vec3 vW, vN, vL; varying float vId, vSd;
${NOISE}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); if (dot(N, V) < 0.0) N = -N; float d = length(uCam - vW);
  vec3 alb; float win = 0.0, hy = vW.y - uGy;
  if (vId < 0.5) {                                                       /* timber lattice: bays of paper windows, most lit warm from inside */
    vec2 w = vec2(vL.x + vL.z, vL.y); float bx = fract(w.x / 2.2), by = fract((w.y - 0.6) / 1.9);
    float fx = abs(bx - 0.5), fy = abs(by - 0.5);
    float frame = 1.0 - step(fx, 0.4) * step(fy, 0.36);
    float lat = step(0.93, max(abs(sin(w.x * 6.2832 / 0.9)), abs(sin(w.y * 6.2832 / 1.1))));   /* a few slender mullions */
    float lit = step(0.3, fract(sin(floor(w.x / 2.2) * 31.7 + floor((w.y - 0.6) / 1.9) * 7.1 + vSd * 91.0) * 43758.5));
    win = (1.0 - frame) * lit * (1.0 - 0.7 * lat) * (0.75 + 0.25 * vnoise(w * 1.7 + vSd * 9.0)) * (1.0 - 0.5 * smoothstep(0.0, 1.0, fy * 2.0));
    alb = mix(vec3(0.16, 0.09, 0.06), vec3(0.07, 0.04, 0.03), frame);
  } else if (vId < 1.5) { float rows = abs(sin(vL.x * 9.0)); alb = vec3(0.05, 0.055, 0.06) * (0.7 + 0.3 * rows); }   /* grey tiles */
  else if (vId < 2.5) { alb = vec3(0.2, 0.19, 0.17) * (0.75 + 0.4 * vnoise(vW.xz * 1.3 + vW.y * 2.0)) * (1.0 - 0.5 * smoothstep(0.8, -0.4, hy)); }   /* stone footing, dark and wet at the waterline */
  else alb = vec3(0.34, 0.07, 0.05);                                       /* red lacquered columns */
  vec3 col = alb * vec3(0.025, 0.035, 0.07) * (0.6 + 0.4 * N.y);           /* the blue of the sky */
  col += alb * vec3(1.0, 0.45, 0.2) * 0.55 * smoothstep(1.2, 3.5, hy) * (1.0 - smoothstep(4.5, 7.0, hy)) * (0.5 + 0.5 * max(-N.y, 0.0) + 0.3);   /* the lanterns' red glow under the eaves */
  for (int i = 0; i < 4; i++) { vec4 L = uFire[i]; if (L.w <= 0.0) continue; vec3 l = L.xyz - vW; float r2 = dot(l, l);
    col += alb * vec3(1.0, 0.66, 0.3) * L.w * 520.0 / (r2 + 120.0) * max(dot(N, l * inversesqrt(r2 + 1e-3)), 0.0); }
  col += vec3(1.0, 0.6, 0.28) * win * 0.5;                                /* paper windows */
  col = mix(col, uBg, smoothstep(90.0, 460.0, d));
  gl_FragColor = vec4(col, 1.0); }` });
    const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3(1, 1, 1), Yax = new THREE.Vector3(0, 1, 0);
    this.town = tpl.map((g, k) => { const list = spots.filter(s => s.k === k); if (!list.length) return null; const im = new THREE.InstancedMesh(g, mat, list.length);
      list.forEach((s, j) => im.setMatrixAt(j, M4.compose(P.set(s.x, this.gy, s.z), Q.setFromAxisAngle(Yax, s.rot), Sc)));
      im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; im.renderOrder = -4; stage.world.add(im); return im; });
    this.houses = spots;
    // red lanterns: a row under each eave on the river side, a second under the upper eave; each glows from a hot
    // core to a deep red rim (a paper globe lit inside), swaying a little
    const lp = []; for (const s of spots) { const [W, D, H] = dims[s.k], c = Math.cos(s.rot), sn = Math.sin(s.rot), n = Math.max(3, Math.round(W / 1.7));
      for (const side of [-1, 1]) for (let j = 0; j < n; j++) { const lx = -W / 2 + (j + 0.5) * W / n, lz = side * (D / 2 + 0.95);
        lp.push(s.x + lx * c + lz * sn, this.gy + 0.6 + H - 0.55, s.z - lx * sn + lz * c, r()); } }
    const lg = new THREE.SphereGeometry(0.3, 12, 8); lg.scale(1, 1.2, 1);
    const ig = new THREE.InstancedBufferGeometry(); ig.index = lg.index; ig.setAttribute('position', lg.attributes.position); ig.setAttribute('normal', lg.attributes.normal);
    ig.setAttribute('aL', new THREE.InstancedBufferAttribute(new Float32Array(lp), 4)); ig.instanceCount = lp.length / 4;
    const lm = new THREE.Mesh(ig, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u },
      vertexShader: /* glsl */`attribute vec4 aL; uniform float uTime; uniform vec3 uCam; varying vec3 vN, vV; varying float vS, vD;
void main() { vec3 p = position; float sw = 0.06 * sin(uTime * 1.3 + aL.w * 20.0); p.x += sw * (0.3 - p.y); vec3 w = aL.xyz + p; vN = normal; vV = normalize(uCam - w); vS = aL.w; vD = length(uCam - w);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uBg; varying vec3 vN, vV; varying float vS, vD;
void main() { float nv = abs(dot(normalize(vN), normalize(vV)));
  vec3 col = mix(vec3(0.55, 0.05, 0.02), vec3(1.0, 0.42, 0.12), pow(nv, 1.6)) * (1.2 + 0.25 * vS) + vec3(1.0, 0.75, 0.4) * pow(nv, 8.0) * 0.6;
  float ribs = 0.85 + 0.15 * smoothstep(0.6, 1.0, abs(sin(atan(vN.z, vN.x) * 6.0)));
  col *= ribs; col = mix(col, uBg, smoothstep(90.0, 460.0, vD) * 0.8);
  gl_FragColor = vec4(col, 1.0); }` }));
    lm.frustumCulled = false; lm.renderOrder = -3; stage.world.add(lm); this.lanterns = lm;
  }
  // the platforms: boats and scissor stands, the performers on them black against the fire
  buildSheds(stage) {
    const mat = new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec2 aQ; varying vec3 vW, vN, vL; varying float vId; void main() { vId = aQ.x; vL = position;
  mat4 M = modelMatrix * instanceMatrix; vec4 w = M * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(M) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`uniform vec3 uCam, uBg; uniform vec4 uFire[4]; uniform float uTime, uGy; varying vec3 vW, vN, vL; varying float vId;
${NOISE}
void main() { vec3 N = normalize(vN), V = normalize(uCam - vW); if (dot(N, V) < 0.0) N = -N; float d = length(uCam - vW);
  vec3 alb, em = vec3(0.0); float rimK = 0.0;
  if (vId < 4.5) { float pl = smoothstep(0.4, 0.6, fract(vL.y * 4.0 + vnoise(vL.xz * 3.0) * 0.3));        /* old planking, tarred dark */
    alb = vec3(0.075, 0.05, 0.035) * (0.75 + 0.35 * vnoise(vec2(vL.x * 0.8, vL.y * 9.0))) * (0.85 + 0.15 * pl) * (1.0 - 0.5 * smoothstep(0.6, -0.3, vW.y - uGy)); }
  else if (vId < 5.5) alb = vec3(0.05, 0.045, 0.04);                                                     /* the stand's iron, the cabin's mat roof */
  else if (vId < 6.5) { alb = vec3(0.008); rimK = 1.0; }                                                 /* the performers: silhouettes */
  else if (vId < 7.5) { alb = vec3(0.12, 0.1, 0.09); em = vec3(1.0, 0.35, 0.08) * 0.3 * smoothstep(0.2, 0.45, vL.y - floor(vL.y)); }   /* the clay furnace */
  else { float f = vnoise(vL.xz * 6.0 + uTime * 0.8); em = vec3(1.0, 0.55, 0.15) * (1.8 + 0.8 * f); alb = vec3(0.0); }   /* molten iron */
  vec3 col = alb * vec3(0.03, 0.04, 0.08) * (0.5 + 0.5 * N.y) + em;
  for (int i = 0; i < 4; i++) { vec4 L = uFire[i]; if (L.w <= 0.0) continue; vec3 l = L.xyz - vW; float r2 = dot(l, l); vec3 ln = l * inversesqrt(r2 + 1e-3);
    vec3 lc = i == 3 ? vec3(1.0, 0.42, 0.12) : vec3(1.0, 0.66, 0.3);
    col += alb * lc * L.w * 420.0 / (r2 + 70.0) * (0.3 + 0.7 * max(dot(N, ln), 0.0));
    col += lc * L.w * 30.0 / (r2 + 40.0) * rimK * pow(1.0 - abs(dot(N, V)), 3.0) * max(dot(-V, ln) + 0.3, 0.0); }   /* a thin rim of fire round the figures */
  col = mix(col, uBg, smoothstep(90.0, 460.0, d));
  gl_FragColor = vec4(col, 1.0); }` });
    const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3(1, 1, 1), Yax = new THREE.Vector3(0, 1, 0);
    for (const [tp, boat] of [[this.tplB, true], [this.tplS, false]]) { const list = this.sheds.filter(S => S.boat === boat); if (!list.length) continue;
      const im = new THREE.InstancedMesh(tp.g, mat, list.length); list.forEach((S, j) => im.setMatrixAt(j, M4.compose(P.set(S.x, this.gy, S.z), Q.setFromAxisAngle(Yax, S.rot), Sc)));
      im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; im.renderOrder = -4; stage.world.add(im); }
  }
  // river lanterns (河灯): little lotus lamps set on the water, each a candle in a cup of paper petals, drifting
  // slowly down the current and turning, scattered singly, their light doubled by the river
  // the evening's arc: the river fills with lamps as the night goes on (a third at the start, all of them by the end,
  // and a few more set out once the song's moment has passed)
  arc(t, a) { const want = Math.min(1, 0.32 + 0.6 * a.p * a.p * (3 - 2 * a.p) + 0.12 * a.post); this.u.uLampN.value += (want - this.u.uLampN.value) * 0.05; }
  buildRiverLamps(stage) {
    const F = stage.path.frames, r = rng(929), L = []; let acc = 0; for (let i = 1; i < F.length; i++) { acc += F[i].p.distanceTo(F[i - 1].p); L.push(acc); }
    const lamps = [];
    for (let sd = 4; sd < acc && lamps.length < 360; sd += 1.6) { const i = L.findIndex(v => v >= sd); if (i < 0) break; const fr = F[i], bin = new THREE.Vector3().crossVectors(fr.tan, fr.up).setY(0).normalize();
      if (r() < 0.2) continue; const off = (r() < 0.5 ? -1 : 1) * (6 + 34 * Math.pow(r(), 0.8)), p = fr.p.clone().addScaledVector(bin, off);
      if (this.sheds.some(S => (S.x - p.x) ** 2 + (S.z - p.z) ** 2 < 100) || this.rf.dist(p.x, p.z) > 44 || lamps.some(q => (q[0] - p.x) ** 2 + (q[1] - p.z) ** 2 < 6.25)) continue;
      lamps.push([p.x, p.z, Math.atan2(fr.tan.z, fr.tan.x), r()]); }
    // the lotus: eight pointed petals rising round a cup, a stub of candle in the middle
    const parts = [];
    for (let k = 0; k < 8; k++) { const a = k / 8 * 6.2832, g = new THREE.PlaneGeometry(0.16, 0.22, 1, 2), p = g.attributes.position;
      for (let j = 0; j < p.count; j++) { const y = p.getY(j) + 0.11; p.setX(j, p.getX(j) * (1 - 0.85 * Math.pow(y / 0.22, 2))); p.setY(j, y); p.setZ(j, 0.02 * Math.pow(y / 0.22, 2)); }
      g.rotateX(-0.5); g.translate(0, 0, 0.1); g.rotateY(-a); parts.push([g, 0]); }
    { const c = new THREE.CylinderGeometry(0.15, 0.11, 0.06, 12); c.translate(0, 0.03, 0); parts.push([c, 1]); const cd = new THREE.CylinderGeometry(0.025, 0.025, 0.08, 6); cd.translate(0, 0.09, 0); parts.push([cd, 2]); }
    const geo = mergeParts(parts), ig = new THREE.InstancedBufferGeometry(); for (const k of ['position', 'normal', 'aQ']) ig.setAttribute(k, geo.attributes[k]);
    ig.setAttribute('aL', new THREE.InstancedBufferAttribute(new Float32Array(lamps.flat()), 4)); ig.instanceCount = lamps.length;
    const m = new THREE.Mesh(ig, new THREE.ShaderMaterial({ uniforms: { ...stage.shared, ...this.u }, side: THREE.DoubleSide,
      vertexShader: /* glsl */`attribute vec4 aL; attribute vec2 aQ; uniform float uTime, uGy; uniform vec3 uCam; varying vec3 vN, vL; varying float vId, vS, vD;
uniform float uLampN;
void main() { float sd = aL.w, Lp = 26.0, s = mod(uTime * (0.18 + 0.12 * sd) + sd * Lp, Lp) - Lp * 0.5;   /* drifting down the current, the stretch looping out of sight */
  float ord = fract(sd * 7.31 + 0.13), lit = smoothstep(ord - 0.035, ord, uLampN);   /* lamps are set on the water one by one as the evening goes on */
  vec2 dir = vec2(cos(aL.z), sin(aL.z)), nrm = vec2(-dir.y, dir.x);
  vec2 xz = aL.xy + dir * s + nrm * sin(uTime * 0.13 + sd * 20.0) * 0.8;
  float rot = uTime * (0.1 + 0.15 * sd) * (sd < 0.5 ? -1.0 : 1.0) + sd * 6.28, c = cos(rot), sn = sin(rot);
  vec3 p = position * (2.3 + 0.7 * sd) * smoothstep(Lp * 0.5, Lp * 0.5 - 2.5, abs(s)) * lit; p.xz = mat2(c, -sn, sn, c) * p.xz;
  if (lit <= 0.0) { vN = normal; vL = position; vId = 0.0; vS = sd; vD = 1e4; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float bob = 0.02 * sin(uTime * 1.3 + sd * 30.0); p.xy += vec2(p.y * 0.04 * sin(uTime * 0.9 + sd * 9.0), 0.0);
  vec3 w = vec3(xz.x, uGy + 0.01 + bob, xz.y) + p;
  vN = normal; vL = position; vId = aQ.x; vS = sd; vD = length(uCam - w);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: /* glsl */`uniform vec3 uBg; uniform float uTime; varying vec3 vN, vL; varying float vId, vS, vD;
void main() { float fl = 0.85 + 0.1 * sin(uTime * 11.0 + vS * 40.0) + 0.05 * sin(uTime * 23.0 + vS * 13.0);   /* the candle flickers */
  vec3 col;
  if (vId < 0.5) { float y = clamp(vL.y / 0.22, 0.0, 1.0); col = mix(vec3(1.0, 0.5, 0.18), vec3(0.95, 0.28, 0.32), y) * (1.9 - 1.2 * y) * fl;   /* paper petals lit from inside: brightest at the heart */
    col = mix(col, vec3(0.9, 0.2, 0.3) * 0.5, smoothstep(0.85, 1.0, y)); }
  else if (vId < 1.5) col = vec3(1.0, 0.6, 0.3) * 0.9 * fl;
  else col = vec3(1.0, 0.85, 0.55) * 2.6 * fl;
  col = mix(col, uBg, smoothstep(90.0, 460.0, vD) * 0.8);
  gl_FragColor = vec4(col, 1.0); }` }));
    m.frustumCulled = false; m.renderOrder = -3; stage.world.add(m); this.riverLamps = m;
  }
  // the sparks of each strike: the burst's droplets arcing out and down (the boughs of the fire tree), the forks
  // where droplets burst again, the glitter hanging in the crown, and the stick's throw rising to the burst
  buildSparks(stage) {
    const quad = [0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], U = { ...stage.shared, ...this.u };
    const mk = (count, vs, order) => { const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
      const a = new Float32Array(count * 2); let o = 0; for (let s = 0; s < IRON_NS; s++) for (let j = 0; j < count / IRON_NS; j++) { a[o++] = s; a[o++] = j; }
      g.setAttribute('aI', new THREE.InstancedBufferAttribute(a, 2)); g.instanceCount = count;
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, vertexShader: vs,   /* the needle's screen winding flips with its direction */
        fragmentShader: /* glsl */`varying vec3 vC; varying float vA; varying vec2 vQ; void main() { if (vA < 0.003) discard; float e = 1.0 - smoothstep(0.3, 1.0, abs(vQ.y)); float tl = mix(1.0, 0.35, vQ.x); gl_FragColor = vec4(vC * vA * e * tl / (1.+.27*max(0.,vC.r*vA-.5)), 1.0); }` }));
      m.frustumCulled = false; m.renderOrder = order; stage.world.add(m); return m; };
    const NP = 1400, NC = 2, NK = 1800;
    const head = /* glsl */`${IRON_GLSL}
${BB_GLSL}
attribute vec2 aI; varying vec3 vC; varying float vA; varying vec2 vQ;
// the iron's colour as it cools: white-gold at the burst, through gold to amber; dimming as T falls (Stefan–Boltzmann, softened)
vec3 ironCol(float T) { return bbody(T) * clamp(pow(T / 1750.0, 3.0), 0.06, 2.4); }
// a primary droplet j of strike s: launch direction, speed, drag, life
void prim(float sd, float Qx, out vec3 v, out float k, out float life) {
  float z = h1(sd + 1.0) * 2.0 - 1.0, ph = h1(sd + 2.0) * 6.2832, q = sqrt(1.0 - z * z);
  vec3 dir = normalize(vec3(q * cos(ph), z * 0.85 + 0.3, q * sin(ph)));                                   /* every way, a little more up: the crown of the tree */
  v = dir * (9.0 + 15.0 * pow(h1(sd + 3.0), 0.7)) * (0.6 + 0.5 * Qx); k = 1.1 + 1.3 * h1(sd + 4.0); life = 1.3 + 1.9 * pow(h1(sd), 1.3); }`;
    this.sparks = mk(IRON_NS * NP, /* glsl */`${head}
void main() { int s = int(aI.x); vec4 P = uKP[s], Q = uKQ[s]; float j = aI.y, sd = Q.y * 91.7 + j * 1.713;
  vA = 0.0; vQ = position.xy; gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec3 v; float k, life; prim(sd, Q.x, v, k, life); float age = uTime - P.w;
  if (Q.x <= 0.0 || age < 0.0 || age > life) return;
  float tl = 0.045 + 0.05 * h1(sd + 6.0);
  vec3 a = fly(P.xyz, v, k, age), b = fly(P.xyz, v, k, max(age - tl, 0.0));
  float T = mix(3150.0, 1400.0, pow(age / life, 0.75)) * (0.93 + 0.14 * h1(sd + 5.0));
  float d = length(cameraPosition - a), ok;
  vC = ironCol(T) * (1.0 + 0.5 * exp(-age * 7.0)) * Q.x * 2.2;
  vA = (1.0 - smoothstep(life * 0.7, life, age)) * smoothstep(0.0, 0.12, age) * smoothstep(2.0, 6.0, d) * above(a) * (0.72 + 0.28 * sin(uTime * 63.0 + sd * 40.0));
  gl_Position = needle(a, b, position.xy, clamp(3.2 * 30.0 / max(d, 1.0), 1.3, 3.2), ok); vA *= ok; }`, 3);
    this.forks = mk(IRON_NS * NP * NC, /* glsl */`${head}
void main() { int s = int(aI.x); vec4 P = uKP[s], Q = uKQ[s]; float j = floor(aI.y / ${NC}.0), c = mod(aI.y, ${NC}.0), sd = Q.y * 91.7 + j * 1.713;
  vA = 0.0; vQ = position.xy; gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (Q.x <= 0.0 || h1(sd + 9.0) > 0.5) return;
  vec3 v; float k, life; prim(sd, Q.x, v, k, life);
  float tb = life * (0.2 + 0.55 * h1(sd + 10.0)), age = uTime - P.w - tb, cs = sd * 3.1 + c * 7.7, cl = 0.15 + 0.3 * h1(cs);
  if (age < 0.0 || age > cl) return;
  vec3 B0 = fly(P.xyz, v, k, tb), V0 = flyV(v, k, tb);
  if (B0.y < uGy + 0.2) return;
  vec3 cd = normalize(vec3(h1(cs + 1.0) - 0.5, h1(cs + 2.0) - 0.5, h1(cs + 3.0) - 0.5) + 1e-3);
  vec3 w = V0 * 0.4 + cd * (5.0 + 7.0 * h1(cs + 4.0));
  vec3 a = fly(B0, w, 4.0, age), b = fly(B0, w, 4.0, max(age - 0.035, 0.0));
  float d = length(cameraPosition - a), ok;
  vC = ironCol(mix(3600.0, 2100.0, age / cl)) * 1.6 * Q.x;
  vA = (1.0 - age / cl) * smoothstep(2.0, 6.0, d) * above(a);
  gl_Position = needle(a, b, position.xy, clamp(2.0 * 30.0 / max(d, 1.0), 1.0, 2.2), ok); vA *= ok; }`, 3);
    // the glitter in the crown: fine sparks born through the burst's sphere as it opens, drifting down and twinkling
    this.curtain = mk(IRON_NS * NK, /* glsl */`${head}
void main() { int s = int(aI.x); vec4 P = uKP[s], Q = uKQ[s]; float j = aI.y, sd = Q.y * 53.1 + j * 2.37;
  vA = 0.0; vQ = position.xy; gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (Q.x <= 0.0) return;
  float t0 = 0.08 + 1.3 * pow(h1(sd), 1.5), age = uTime - P.w - t0, life = 0.5 + 1.0 * h1(sd + 1.0);
  if (age < 0.0 || age > life) return;
  /* where it is born: on the expanding shell of the burst at t0 (the primaries' reach then), filled in a little */
  float z = h1(sd + 2.0) * 2.0 - 1.0, ph = h1(sd + 3.0) * 6.2832, q = sqrt(1.0 - z * z); vec3 dir = normalize(vec3(q * cos(ph), z * 0.85 + 0.3, q * sin(ph)));
  float reach = (9.0 + 15.0 * h1(sd + 4.0)) * (0.6 + 0.5 * Q.x) * (1.0 - exp(-1.6 * t0)) / 1.6 * pow(h1(sd + 7.0), 0.4);
  vec3 S = P.xyz + dir * reach - vec3(0.0, 4.9 * t0 * t0 * 0.6, 0.0), w = dir * (1.0 + 2.5 * h1(sd + 5.0));
  vec3 a = fly(S, w, 2.6, age), b = fly(S, w, 2.6, max(age - 0.03, 0.0));
  float d = length(cameraPosition - a), ok, tw = smoothstep(0.55, 1.0, sin(uTime * (20.0 + 30.0 * h1(sd + 8.0)) + sd * 17.0));
  vC = ironCol(mix(2900.0, 1800.0, age / life)) * 1.5 * Q.x * (0.35 + 1.3 * tw);
  vA = sin(3.1416 * age / life) * smoothstep(2.0, 6.0, d) * above(a);
  gl_Position = needle(a, b, position.xy, clamp(1.8 * 30.0 / max(d, 1.0), 0.9, 1.8), ok); vA *= ok; }`, 4);
    this.throw = mk(IRON_NS * 8, /* glsl */`${head}
void main() { int s = int(aI.x); vec4 P = uKP[s], L = uKL[s], Q = uKQ[s]; float j = aI.y;
  vA = 0.0; vQ = position.xy; gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  float rise = P.w - L.w, age = uTime - L.w - j * 0.012; if (Q.x <= 0.0 || rise <= 0.0 || age < 0.0 || uTime > P.w + 0.02) return;
  float f = clamp(age / rise, 0.0, 1.0), f0 = clamp((age - 0.05) / rise, 0.0, 1.0);
  vec3 a = mix(L.xyz, P.xyz, f), b = mix(L.xyz, P.xyz, f0);
  float d = length(cameraPosition - a), ok;
  vC = bbody(3000.0) * 2.4 * Q.x; vA = (1.0 - j / 8.0) * smoothstep(2.0, 6.0, d);
  gl_Position = needle(a, b, position.xy, clamp(3.0 * 30.0 / max(d, 1.0), 1.4, 3.2), ok); vA *= ok; }`, 3);
  }
  // one strike on platform S, the iron reaching the top of its flight at tb
  strike(S, tb, s) {
    const i = this.k++ % IRON_NS, U = this.u, r = this.r;
    U.uKL.value[i].set(S.fx, S.ly, S.fz, tb - 0.3);
    U.uKP.value[i].set(S.x + (r() - 0.5) * 3, S.top + (r() - 0.5) * 2.4, S.z + (r() - 0.5) * 3, tb);
    U.uKQ.value[i].set(Math.min(1.5, s), r() * 100, 0, 0);
  }
  volley(tm) {
    const st = this.stage, p = st.frameAt(tm).p, r = rng(4417);
    const by = this.sheds.map(S => [Math.hypot(S.x - p.x, S.z - p.z), S]).sort((a, b) => a[0] - b[0]);
    const use = by.slice(0, Math.max(1, Math.min(by.length, 18)));
    let R = 0; for (const [d] of use) R = Math.max(R, d); this.volC = { x: p.x, z: p.z, R: Math.max(40, R + 20) };
    const save = this.r; this.r = r;
    for (let k = 0; k < IRON_NS; k++) { const [d, S] = use[k % use.length], lap = Math.floor(k / use.length);
      this.strike(S, tm + 0.3 + d / 450 + lap * 0.09 + r() * 0.04, (lap ? 1.2 : 1.45) * (0.92 + 0.08 * r()));   // all at once: the light runs out over the river in a third of a second
      if (lap) { const P = this.u.uKP.value[(this.k - 1) % IRON_NS], an = lap * 2.1 + r() * 1.2, rad = (S.R || 6) * (0.9 + 0.5 * r()) + 4;   // the second and third off the same platform open beside it, over the water
        P.x = S.x + Math.cos(an) * rad; P.z = S.z + Math.sin(an) * rad; P.y = S.top + 2 + 4 * r(); } }
    this.r = save; this.big = { n: tm + 2.4, t1: tm + 8 };
  }
  // platforms the stage can see now or soon (the one the camera waits by, most of all)
  pick(t) { if (this.focus && t < this.focusT1 && this.r() < 0.6) return this.focus;
    const st = this.stage, r = this.r, c = this.sheds.filter(S => S.t > t - 2 && S.t < t + 6); if (!c.length) { let b = null, bd = 1e9; const p = st.frameAt(t).p; for (const S of this.sheds) { const d = (S.x - p.x) ** 2 + (S.z - p.z) ** 2; if (d < bd) { bd = d; b = S; } } return b; } return c[Math.floor(r() * c.length)]; }
  update(t, dt, fr) {
    const st = this.stage, A = st.A, F = features(st, t), en = st.energy, r = this.r, cam = st.camera.position, U = this.u;
    this.ground.position.set(Math.round(cam.x / 8) * 8, 0, Math.round(cam.z / 8) * 8);
    if (t < this._t - 0.5) { for (const q of U.uKQ.value) q.x = 0; this._last = -99; this._sec = 0; while (this._sec < A.sections.length && A.sections[this._sec] <= t) this._sec++; this.big = null; this._vol = null; }
    const el = Math.min(1, Math.max(0, t - this._t)); this._t = t;
    if (!this.sheds.length) return;
    // 高潮奇观: on the moment every platform round the stage fires at once, a rolling wall of fire across the river
    const ma = momentAge(st, t), tm = st.moment ? st.moment.t : null;
    if (ma != null && ma >= 0 && ma < 1.5 && !(this._vol === tm)) { this._vol = tm; this.volley(tm); }
    if (ma != null && ma < 0) this._vol = null;
    const hold = ma != null && ma > -0.2 && ma < 2.6;
    { const V = U.uVol.value, a = ma == null ? -1 : ma; V.w = this.volC && a > 0 ? Math.min(1, a / 0.5) * (1 - ss01(4, 9, a)) * 1.0 : 0; if (this.volC) V.set(this.volC.x, this.volC.z, this.volC.R, V.w); }
    if (hold) { this._last = Math.max(this._last, F.hitT); this._acc = 0; }
    // the drums strike the iron
    if (F.hitT > this._last && t - F.hitT < 0.25 && F.hitA > 0.3 && F.hitT - this._last > 0.22) { this._last = F.hitT; const S = this.pick(t); if (S) this.strike(S, t + 0.3, 0.5 + 0.6 * F.hitA); }
    while (this._sec < A.sections.length && A.sections[this._sec] <= t) { const ts = A.sections[this._sec++]; if (ts > 0.5 && t - ts < 0.5) for (let k = 0; k < 4; k++) { const S = this.pick(t); if (S) this.strike(S, t + 0.3 + k * 0.2, 0.95); } }
    this._acc += el * (0.25 + 1.2 * en + (this.focus && t < this.focusT1 ? 0.9 : 0)); while (this._acc >= 1) { this._acc -= 1; const S = this.pick(t); if (S) this.strike(S, t + 0.3, 0.5 + 0.4 * r()); }
    // the climax: every platform near the stage, again and again
    if (this.big && t < this.big.t1 && !hold) { while (this.big.n <= t) { const near = this.sheds.filter(S => Math.abs(S.t - t) < 14); const S = near.length ? near[Math.floor(r() * near.length)] : this.pick(t); if (S) this.strike(S, this.big.n + 0.3, 1.1); this.big.n += 0.11 + 0.12 * r(); } }
    // the light: the three brightest bursts now, and the nearest furnace
    const L = []; for (let i = 0; i < IRON_NS; i++) { const P = U.uKP.value[i], Q = U.uKQ.value[i], a = t - P.w; if (Q.x > 0 && a > 0 && a < 3) L.push([Q.x * Math.exp(-a * 1.3) * (1 - Math.exp(-a * 30)), P]); }
    L.sort((x, y) => y[0] - x[0]);
    for (let k = 0; k < 3; k++) { const l = L[k]; if (l) this.fireU[k].set(l[1].x, l[1].y - 3, l[1].z, Math.min(1.1, l[0])); else this.fireU[k].w = 0; }
    { let b = null, bd = 1e9; for (const S of this.sheds) { const d = (S.fx - cam.x) ** 2 + (S.fz - cam.z) ** 2; if (d < bd) { bd = d; b = S; } }
      this.fireU[3].set(b.fx, b.ly - 1.2, b.fz, 0.22 + 0.05 * Math.sin(t * 7.3) + 0.03 * Math.sin(t * 13.1)); }
  }
}
IronWorld.prototype.preRender = function (r, sc, cam) { this.mirror.render(r, sc, cam); };
IronWorld.prototype.onDrop = function (d, t) {
  if (d.moment) return;                                                    // the volley is driven from update(), so seeks and exports get it too
  for (let k = 0; k < 6; k++) { const S = this.pick(t); if (S) this.strike(S, t + 0.3 + k * 0.12, 1.0); }
};
IronWorld.prototype.weavePoints = function () {          // low over the water between neighbouring platforms, under the bursts
  if (!this._wp) { const r = rng(96); this._wp = pairGates(this.stage, this.sheds.map(S => ({ x: S.x, z: S.z, r: S.R + 2 })), 60, 8, () => this.gy + 2.2 + 2.5 * r(), r); }
  return this._wp; };
IronWorld.prototype.blocked = function (p) { for (const S of this.sheds) { const dx = p.x - S.x, dz = p.z - S.z, R = S.R + 2.5; if (dx * dx + dz * dz < R * R && p.y < S.deck + 3.5) return true; }
  for (const h of this.houses || []) { const dx = p.x - h.x, dz = p.z - h.z; if (dx * dx + dz * dz < 10 * 10 && p.y < this.gy + 14) return true; } return false; };

// 136: fixed landmarks sampled around the entire route, not attached to the lens.
// Palette: shadow, masonry, sunlit edge, practical lamps, atmospheric scattering.
function landmarks(stage,w){
 const st=stage.sceneDef.style, R=rng(501+st),PI=Math.PI,TAU=2*PI;
 // The original suspended kinetic bars and antenna array already describe these horizons.
 if(st===0||st===9)return;
 const colors=[
 [0x09111e,0x66879b,0xe1f9ff,0x94ddff,0x183553],
 [0x201f1b,0x77695b,0xc9bca5,0x9f3520,0xefe0cd],
 [0x131931,0x5560ad,0x84e9ff,0xa7eeff,0x163f67],
 [0x16132d,0x47726b,0xc28739,0xffbd63,0x4c456d],
 [0x040914,0x253047,0x719ace,0xffc378,0x284565],
 [0x080d1b,0x323656,0x689aba,0xff357d,0x241b48],
 [0x100b0c,0x51281e,0xaa5331,0xff6517,0x581810],
 [0x0a0a1f,0x353960,0xbca8e4,0xffbf84,0x28163b],
 [0x061229,0x346388,0xa4eeff,0x52edeb,0x335675],
 [0x24151c,0xa95534,0xf8ad69,0xffdf94,0xca7950],
 [0x36252b,0x895341,0xe5c7a1,0xff8e54,0xffe2d3],
 [0x03152a,0x166572,0x71eedc,0x59fff1,0x08618b],
 [0x131323,0x4b2925,0xd47738,0xffb44d,0x36274b]
 ][st].map(x=>new THREE.Color(x));
 const floor=w.floorY??w.gy??w.wy??w.fy??w.baseY??w.cloudY??w.y??(pathFloor(stage)-5);
 const parts=[],P=(g,m,x,y,z)=>{g.translate(x,y,z);parts.push([g,m]);return g;};
 const box=(x,y,z,a,b,c,m=1,az=0)=>P(new THREE.BoxGeometry(a,b,c).rotateY(az),m,x,y,z);
 const cyl=(x,y,z,r,h,m=1,k=1,n=16)=>P(new THREE.CylinderGeometry(r*k,r,h,n),m,x,y,z);
 const ball=(x,y,z,r,m=3)=>P(new THREE.SphereGeometry(r,9,6),m,x,y,z);
 const link=(a,b,r,m=1,k=1)=>{
  const v=new THREE.Vector3(...b).sub(new THREE.Vector3(...a)),g=new THREE.CylinderGeometry(r*k,r,v.length(),6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),v.normalize()));
  P(g,m,...a.map((x,i)=>(x+b[i])/2));
 };
 const hoop=(x,y,z,r,b,m=2,tilt=0,arc=TAU)=>P(new THREE.TorusGeometry(r,b,6,72,arc).rotateX(tilt),m,x,y,z);
 const stone=(x,y,z,r,h,b,m=1)=>P(rockGeometry(r,h,b,Math.floor(R()*4000),2),m,x,y,z);
 const lantern=(x,y,z,r)=>{link([x,y,z],[x,y+2.6*r,z],r*.06,0);P(new THREE.SphereGeometry(r,8,5).scale(.82,1.18,.82),3,x,y,z);cyl(x,y-r,z,r*.46,.16,2);cyl(x,y+r,z,r*.55,.14,2)};
 const pavilion=(x,y,z,n,b)=>{
  for(let k=0;k<n;k++){
   const a=b*(1-k*.112),h=a*1.07;
   box(x,y,z,a*1.73,.32,a*1.73,0);
   box(x,y+h*.48,z,a*1.16,h*.92,a*1.16,1);
   for(let s of [-1,1]){
    for(let q of [-1,1]){
     cyl(x+s*a*.65,y+h*.5,z+q*a*.65,a*.064,h,2,1,8);
     if(st!==1)lantern(x+s*a*.92,y+h*.735,z+q*a*.92,a*.093);
    }
    for(let j=-2;j<=2;j++){
     box(x+a*j*.2,y+.56*h,z+s*a*.59,a*.116,h*.4,.06,st===1?0:3);
     box(x+s*a*.59,y+.56*h,z+a*j*.2,.06,h*.4,a*.116,st===1?0:3);
    }
   }
   P(roofGeometry(a*1.15,.71*a,.33*a,16),0,x,y+h,z);
   // Eave fascia and the horizontal beams under each swept roof.
   for(const side of [-1,1]){
    box(x,y+h-.11,z+side*a*.68,1.72*a,.18,.15,2);
    box(x+side*a*.68,y+h-.11,z,.15,.18,1.72*a,2);
    for(let k=-4;k<4;k++){
     const point=t=>[x+t*a*1.15,y+h+.33*a*Math.abs(t)**3.5,z+side*a*1.15];
     const u=point(k/4),v=point((k+1)/4);
     link(u,v,.052,2);link([x+u[2]-z,u[1],z+u[0]-x],[x+v[2]-z,v[1],z+v[0]-x],.052,2);
    }
   }
   for(const sx of [-1,1])for(const sz of [-1,1]){
    const ridge=t=>[x+a*1.15*sx*t,y+h+a*(.71*(1-t)**1.8+.33*t**9.5)+.04,z+a*1.15*sz*t];
    for(let k=0;k<6;k++)link(ridge(k/6),ridge((k+1)/6),.052,2);
   }
   y+=h+.4*a;
  }
  cyl(x,y+b*.55,z,.16,b*1.22,2,.1);ball(x,y+b*.58,z,.24,2);
 };
 if([3,10,12].includes(st)){
  // Crescent bridge, curved deck, pierced parapets and paired sentry pavilions.
  const rise=st===10?3.25:5.6,deck=x=>1+rise*(1-(x/14)**2);
  for(let j=-14;j<14;j++){
   const x=j+.5,y=deck(x);
   const slope=-2*rise*x/196;
   P(new THREE.BoxGeometry(Math.hypot(1,slope)+.018,.47,3.7).rotateZ(Math.atan(slope)),1,x,y,0);
   const inner=t=>-2.1+(rise+2.22)*Math.sqrt(Math.max(0,1-(t/12.6)**2));
   const ashlar=new THREE.BoxGeometry(.996,1,3.34),ap=ashlar.attributes.position;
   for(let k=0;k<ap.count;k++){
    const t=x+ap.getX(k);
    ap.setY(k,ap.getY(k)>0?deck(t)-.18:inner(t));
   }
   ashlar.computeVertexNormals();P(ashlar,1,x,0,0);
   if(Math.abs(x)<12)for(const z of [-1.68,1.68])
     link([j,inner(j)+.11,z],[j+1,inner(j+1)+.11,z],.155,2);
   for(const s of [-1,1]){
    const z=s*1.73;
    link([j,deck(j)+1.21,z],[j+1,deck(j+1)+1.21,z],.105,2);
    link([j,deck(j)-.42,z],[j+1,deck(j+1)-.42,z],.13,2);
    if(!(j%2)){cyl(j,deck(j)+.56,z,.13,1.5,1,1,8);ball(j,deck(j)+1.4,z,.16,2)}
    if(j%4===0&&st!==10)lantern(j,deck(j)-1.03,z,.24);
   }
   if(Math.abs(x)>12)box(x,-3.9,0,1.01,4,3.32,0);
  }
  for(const s of [-1,1]){stone(s*14,-.6,0,4,3,5);pavilion(s*13,deck(13)+.22,0,st===3?3:1,2.46)}
 }else if(st===1){
  for(let j=-4;j<=4;j++)stone(j*2.4,-1,R()*2,3.4,3+6*Math.exp(-j*j*.24)+R()*2,4,j%2?1:0);
  pavilion(0,7,0,5,2.34);
  for(let j=0;j<18;j++){const x=R()*18-9,h=3+R()*4;
   cyl(x,h/2,-2,.13,h,0,.42,6);for(let k=0;k<3;k++)P(new THREE.ConeGeometry(1.35-.3*k,1.9,7),0,x,h+k*.6,-2)}
 }else if(st===4){
  // Wave-cut, tilted basalt pillars. Individual column tops form a broken arch.
  for(let j=0;j<30;j++){
   const a=PI*j/29,x=11*Math.cos(a),y=7*Math.sin(a);
   const h=2.35+R()*2.4+(Math.abs(x)>8?4:0);
   P(new THREE.CylinderGeometry(.95+R(),1.35,h,6).rotateZ(.15-.3*R()),j%5?1:0,x,y+.6,R()*1.5);
   if(j%3===0)stone(x,y+h*.43,0,1.6,R()*1.7+.35,1.4);
  }
  for(const s of [-1,1])for(let j=0;j<18;j++){
   const h=2+R()*8,x=s*(8+R()*7);
   cyl(x,h/2-2,R()*6-3,1.75,h+4,1,.48+R()*.4,6);
  }
  for(let j=0;j<10;j++)stone(R()*36-18,-.33,4+R()*4,2.7,R()*1.5+.2,1.8);
  cyl(11,8,0,.71,4.8,2,.66);cyl(11,10.43,0,.82,.25,0);cyl(11,10.84,0,.51,.68,3);cyl(11,11.48,0,.79,.69,0,.02);
 }else if(st===8 || st===2){
  for(let j=0;j<32;j++){
   const x=R()*24-12,z=R()*9-4.5,h=(2+R()**2*(st===8?11:19))*(1-.042*Math.abs(x)),r=.74+R()*1.83;
   // A broken ice slab or a prism with an offset, bevelled six-face termination.
   const sides=st===8?5:6;
   const levels=st===8?[[0,1],[.9,.81],[1,.72]]:[[0,1],[.73,.95],[.79,.91],[.965,.21],[1,.032]];
   const points=[],faces=[],rot=j*2.4,lean=st===8?.29:.16;
   for(const [t,scale] of levels)for(let a=0;a<sides;a++){
    const angle=a*TAU/sides+rot,dx=Math.cos(angle)*r*scale,dz=Math.sin(angle)*r*scale;
    points.push(dx+t*lean*x,-3+(h+3)*t+t*(.52*dx+.26*dz),dz+t*.36*z);
    if(t>0){const q=points.length/3-1,r1=a===sides-1?q+1-sides:q+1;
      faces.push(q-sides,q,r1,r1,r1-sides,q-sides);}
   }
   const end=points.length/3-sides;
   for(let k=1;k<sides-1;k++)faces.push(end,end+k+1,end+k,0,k,k+1);
   const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(points,3));g.setIndex(faces);
   const facets=g.toNonIndexed();facets.computeVertexNormals();P(facets,j%4===0?2:1,x,0,z);
  }

 }else if(st===7){
  const y=10;
  for(let j=0;j<60;j++){
    const x=R()*35-17,v=y+R()*14-7,z=R()*16-8;
    const a=R()+.2,b=R()+.1,c=R()+.1,phase=R()*27;
    const g=new THREE.IcosahedronGeometry(1,j%4?2:3),p=g.attributes.position;
    for(let k=0;k<p.count;k++){
      const u=p.getX(k),h=p.getY(k),r=p.getZ(k);
      const scale=.92+.15*Math.sin(3*u+phase)*Math.cos(4*h-2*r)+.11*Math.sin(7*r+3*h+phase);
      p.setXYZ(k,u*a*scale,h*b*scale,r*c*scale);
    }
    g.computeVertexNormals();P(g.rotateZ(phase).rotateY(phase*.56),1,x,v,z);
  }
 }else if(st===6||st===5){
  for(let j=-1;j<=1;j++){
   const x=j*7,h=j?13+R()*6:24;
   if(st===6){
    cyl(x,h*.45,0,3.26,h*1.1,1,.54,12);
    for(let k=0;k<10;k++){const r=3.1-k*.149;cyl(x,h*k*.106,0,r,.19,k%3?0:3,1,12)}
    for(let s of [-1,1]){cyl(x+s*2.3,h*.36,2,.39,h*.82,2);hoop(x+s*2.3,h*.77,1,.99,.34,2,0,PI)}
    // Open lip with the hot surface recessed below the rim.
    cyl(x,h-.24,0,1.96,.32,3);
    hoop(x,h+.035,0,1.92,.21,0,PI*.5);
    for(let a=0;a<8;a++){const phi=TAU*a/8;
      link([x+3.24*Math.cos(phi),0,3.24*Math.sin(phi)],[x+1.86*Math.cos(phi),h,1.86*Math.sin(phi)],.113,2);}

   }else{
    box(x,h*.47,0,4.6,h*.94,5,1);
    box(x,h*.955,0,3.84,h*.08,4.2,0);
    box(x,h,0,2.46,.54,2.9,1);
    for(const side of [-1,1])for(const k of [-1,1])box(x+side*2.28,h*.47,k*2.45,.24,.95*h,.26,0);
    for(let k=0;k<16;k++)for(let s of [-1,1])box(x,h*(.07+k*.057),s*2.51,R()*3+.8,.14,.06,k%5?2:3);
    cyl(x,h+2,0,.14,5,2);ball(x,h+4.5,0,.23);
   }
  }
  for(let k=0;k<2;k++){
   const y=6+k*5;box(0,y,3,26,.51,2,0);
   for(let j=-12;j<12;j+=2)link([j,y,4],[j+2,y+1.8,4],.115,2);
   box(0,y+1.8,4,26,.12,.12,3);
  }
 }else if(st===11){
  for(let j=-3;j<=3;j++){
   const h=(Math.abs(j)===2?3:5.6)+R()*1.6,x=j*3.9;
   cyl(x,h*.5-1,0,1.15,h+2,1,.8,14);
   for(let k=0;k<12;k++){const a=k*TAU/12;link([x+1.06*Math.cos(a),0,1.06*Math.sin(a)],[x+.84*Math.cos(a),h,.84*Math.sin(a)],.103,2)}
   cyl(x,h,0,1.35,.63,2);stone(x,-.5,0,3,2,3);
   for(let k=0;k<9;k++){const a=TAU*R();link([x,h,0],[x+Math.cos(a)*1.55,h+R()*1.6,Math.sin(a)],.114,3,.2)}
  }
  // Fallen member set into the reef, rather than bridging open water.
  P(new THREE.CylinderGeometry(.82,1.06,9,14).rotateZ(1.37).rotateY(.46),1,-6,.4,3);
  stone(-9,.1,4,5,4,2);
 }
 const F=stage.path.frames,sites=[],freq=[8,6,9,8,6,12,10,5,14,6,6,10,7][st];
 const center=new THREE.Vector3();for(const f of F)center.add(f.p);center.multiplyScalar(1/F.length);
 // Take supporting points on the convex hull at several azimuths.
 const count=Math.min(38,freq+Math.floor(stage.A.duration/67));
 for(let j=0;j<count;j++){
  const a=(j+.16+.18*R())*TAU/count,x=Math.sin(a),z=Math.cos(a);
  let edge=-Infinity,anchor=center;
  for(let k=0;k<F.length;k+=6){const p=F[k].p,q=p.x*x+p.z*z;if(q>edge){anchor=p;edge=q}}
  const dist=(st===5?62:st===4?46:st===7?64:st===3?29:st===10?24:st===11?26:36)+R()*17;
  const p=anchor.clone();p.x+=x*dist;p.z+=z*dist;
  const scale=(.66+R()*.55)*(st===10?.76:st===5?.75:st===1?1.08:st===7?1.32:st===4?1.38:st===12?.95:1);
  p.y=floor+(st===7?R()*14:st===1?0:st===3?3:0);
  if(st===11)p.y=Math.min(w.height(p.x,p.z)-.85,floor+3);
  if(sites.some(s=>s.p.distanceTo(p)<13*(s.scale+scale)))continue;
  sites.push({p,scale,a:a+PI+(R()-.5)*(st===4?.31:.84)});
 }
 const g=mergeParts(parts),stamp={value:0},power={value:0};
 const material=new THREE.ShaderMaterial({side:st===2?THREE.FrontSide:THREE.DoubleSide,transparent:st===2,depthWrite:st!==2,uniforms:{stamp,power,paint:{value:colors}},
 defines:{LAND:st},vertexShader:`
 attribute vec2 aQ;varying vec3 N,P,L;varying float kind,top;
 void main(){
  N=normalize(mat3(instanceMatrix)*normal); P=(instanceMatrix*vec4(position,1.)).xyz;L=position;
  kind=aQ.x;top=aQ.y;
  gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
 }`,fragmentShader:`
 uniform float stamp,power;uniform vec3 paint[5];varying vec3 N,P,L;varying float kind,top;
 float hash31(vec3 p){p=fract(p*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
 float vein(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
  vec2 t=vec2(1.,0.);
  return mix(mix(mix(hash31(i),hash31(i+t.xyy),f.x),mix(hash31(i+t.yxy),hash31(i+t.xxy),f.x),f.y),
  mix(mix(hash31(i+t.yyx),hash31(i+t.xyx),f.x),mix(hash31(i+t.yxx),hash31(i+1.),f.x),f.y),f.z);}
 void main(){
 vec3 n=normalize(N),v=normalize(cameraPosition-P);if(dot(n,v)<0.)n=-n;
 float d=length(cameraPosition-P),sun=max(0.,dot(n,normalize(vec3(-.53,.8,.22))));
 float edge=pow(1.-max(0.,dot(n,v)),3.);
 float footprint=length(fwidth(P));
 float textureA=mix(.5,vein(P*vec3(.86,3.2,.86)),1.-smoothstep(.12,.65,footprint))*.6+
 mix(.5,vein(P*5.),1.-smoothstep(.04,.23,footprint))*.4;
 float ao=mix(.52,1.,smoothstep(-1.,4.,L.y))*(.74+.26*top);
 vec3 c=paint[int(kind+.2)]*ao*(.19+.68*sun+.12*n.y)*(.66+.56*textureA);
 c+=paint[2]*(.14*edge+.06*pow(max(0.,reflect(-v,n).y),12.));
 #if LAND==8 || LAND==2
  vec3 facet=normalize(cross(dFdx(P),dFdy(P)));
  c+=paint[2]*(.037+.23*edge+.13*abs(facet.x))*(.44+.56*textureA);
  c+=paint[3]*.15*exp(-abs(L.y-.42)*.74);
 #elif LAND==4 || LAND==1
  c*=.67+.61*textureA;
 #elif LAND==6
  c*=1.63;c+=paint[3]*(.54+.4*power)*exp(-abs(L.y)*.4);
 #elif LAND==5
  c+=paint[3]*.05*(1.-sun);
 #elif LAND==11
  c+=paint[2]*.31*pow(max(0.,sin(P.x*2.+sin(P.z*2.+stamp)+P.z+stamp*.65)),8.);
 #endif
 if(kind>2.5)c=paint[3]*(1.04+.92*power+.28*sin(L.x*.6+stamp*1.7));
 #if LAND==0
 c*=(.48-.25*smoothstep(30.,105.,d))*(.75+.4*power);
 #elif LAND==3 || LAND==12
 c*=mix(.84,.23,smoothstep(24.,115.,d));
 #elif LAND==5
 c*=.67;
 #elif LAND==7
 c*=(.52+.4*sun)*(.83+.29*power);
 #endif
 // Local low mist falls off above the foot of each structure.
 float openSky=clamp(.48+.52*n.y,0.,1.);
 float lowMist=exp(-max(0.,L.y)*.24);
 float haze=1.-exp(-max(0.,d-18.)*(.0068+.0058*lowMist));
 #if LAND!=7 && LAND!=1 && LAND!=10
   float contact=(1.-smoothstep(-.3,2.4,L.y))*(1.-.65*openSky);
   c*=1.-.29*contact;
   c+=paint[2]*(.023+.063*edge)*openSky*(1.-sun)*ao;
   c+=paint[4]*.084*lowMist*(.45+.55*ao)*smoothstep(8.,95.,d);
 #endif
 #if LAND==1
  c=mix(c,paint[4],clamp(.11+haze*.42+.18*exp(-max(0.,L.y)*.38),0.,.99));
 #elif LAND==10
  c=mix(c,paint[4],.1+.62*haze);
 #else
  #if LAND==7
   c*=1.-.16*haze;
  #else
   c=mix(c,paint[4]*.72,haze*.82);
  #endif
 #endif
 #if LAND==2
 // Silvered facet edges and thinner optical paths toward the tips.
 float grazing=pow(clamp(1.-dot(n,v),0.,1.),2.5);
 vec3 reflected=reflect(-v,n);
 float gleam=exp(-18.*abs(reflected.y+.27*reflected.x-.46));
 vec3 face=mix(vec3(.045,.124,.19),vec3(.42,.74,.92),.36+grazing*.4);
 float path=(.13+.36*(1.-top))/max(.3,abs(dot(n,v)));
 face*=exp(-path*vec3(.48,.19,.08));
 float band=dot(P,vec3(.72,1.78,.19));
 float fault=pow(.5+.5*cos(band*13.+textureA*2.),9.)*(1.-smoothstep(.03,.24,fwidth(band)));
 face+=.54*gleam*vec3(.74,.89,1.)+.14*c+vec3(.09,.17,.19)*fault*(.24+grazing);
 gl_FragColor=vec4(face,(.19+.45*grazing+.13*gleam)*smoothstep(-2.,1.5,L.y));
 #else
 gl_FragColor=vec4(c,1.);
 #endif
 }`});
 const mesh=new THREE.InstancedMesh(g,material,sites.length),dummy=new THREE.Object3D();
 sites.forEach(({p,scale,a},j)=>{dummy.position.copy(p);dummy.scale.setScalar(scale);dummy.rotation.set(st===7?Math.sin(j*12)*.49:0,a,st===7?.41*Math.cos(j*7):0);dummy.updateMatrix();mesh.setMatrixAt(j,dummy.matrix)});
 mesh.frustumCulled=false;stage.world.add(mesh);

 // No flat fly-by models over the asteroid belt or in the city.
 if(st===7||st===5){
  const tick=w.update.bind(w);
  w.update=(t,dt,fr)=>{tick(t,dt,fr);stamp.value=stage.reduceMotion?0:t;power.value=stage.energy??0;};
  return;
 }
 // Three independently phased schools, built from a single segmented mesh.
 const bird=[1,4,8,10,11].includes(st),ray=st===11,lamp=[3,12].includes(st),ember=st===6;
 parts.length=0;
 if(bird){
  const wing=new THREE.SphereGeometry(1,20,10).rotateZ(Math.PI/2),p=wing.attributes.position;
  for(let k=0;k<p.count;k++){
   const x=p.getX(k),a=Math.abs(x),v=p.getY(k),z=p.getZ(k);
   const chord=ray?.7*(1-.65*a):.15*(1-.54*a);
   const thickness=(ray?.098:.029)*(1-.76*a)*(1-.32*z);
   p.setXYZ(k,x,v*thickness+.064*(1-z*z)-.095*a,z*chord+(ray?.18*a:.27*a*a));
  }
  wing.computeVertexNormals();P(wing,1,0,0,0);
  P(new THREE.SphereGeometry(1,14,10).scale(ray?.255:.078,ray?.119:.083,ray?.66:.34),1,0,.035,0);
  if(!ray){
   P(new THREE.SphereGeometry(.081,9,6),1,0,.09,-.269);
   link([0,.087,-.312],[0,.067,-.434],.039,1,.025);
   for(const side of [-1,1])link([0,.042,.19],[side*.12,.056,.49],.056,1,.22);
  }
  if(ray){link([0,0,.29],[0,-.23,2.2],.039,1,.09);for(const side of [-1,1])link([.16*side,0,-.36],[.21*side,.04,-.77],.06,1,.63)}
 }else if(lamp){
  cyl(0,0,0,.27,.74,3,1.3,8);cyl(0,-.38,0,.28,.043,1);cyl(0,.36,0,.35,.039,1);
 }else P(new THREE.OctahedronGeometry(1).scale(.075,ember?.21:.1,.075),3,0,0,0);
 const per=ray?6:bird?13:lamp?(st===12?9:18):96,schools=Math.min(15,Math.max(4,Math.ceil(stage.A.duration/12)));
 const m=new THREE.ShaderMaterial({side:THREE.DoubleSide,transparent:true,depthWrite:false,
 uniforms:{stamp,power,lite:{value:colors[3]},edgeC:{value:colors[2]}},defines:{K:st},
 vertexShader:`
 attribute vec2 aQ; uniform float stamp,power;varying vec3 nn;varying float mat,fade,alt;
 void main(){
  vec3 p=position;float id=float(gl_InstanceID);
  #if K==1 || K==4 || K==8 || K==10 || K==11
   float wing=abs(p.x);
   float cycle=stamp*(K==11?1.35:3.85)+id*2.47-wing*.91;
   p.y+=wing*wing*(.22+.48*sin(cycle));p.z+=wing*.07*cos(cycle);
  #endif
  vec4 v=viewMatrix*instanceMatrix*vec4(p,1.);
  nn=normalize(mat3(instanceMatrix)*normal);mat=aQ.x;alt=position.y;
  fade=smoothstep(7.,16.,-v.z)*(1.-smoothstep(48.,94.,-v.z));
  gl_Position=projectionMatrix*v;
 }`,fragmentShader:`
 uniform vec3 lite,edgeC;uniform float power;varying vec3 nn;varying float mat,fade,alt;
 void main(){
  vec3 c=edgeC*(.18+.64*abs(normalize(nn).y));
  if(mat>2.5)c=lite*(1.25+.83*power);
  #if K==1 || K==10
    c=vec3(.04,.023,.018);
  #elif K==11
    c=mix(vec3(.009,.04,.08),vec3(.11,.65,.74),.05+.43*smoothstep(.25,1.,abs(nn.x)));
  #elif K==3 || K==12
    c*=(.37+1.2*exp(-4.*abs(alt+.19)))*(K==12?.24:.68);
  #elif K==4 || K==8
    c*=.42;
  #endif
  gl_FragColor=vec4(c,fade*.92);
 }`});
 const flock=new THREE.InstancedMesh(mergeParts(parts),m,per*schools);
 flock.frustumCulled=false;flock.renderOrder=2;stage.world.add(flock);
 const groups=Array.from({length:schools},(_,j)=>F[Math.min(F.length-1,Math.floor((j+.5)*F.length/schools))].p.clone());
 const seeds=Array.from({length:per*schools},()=>[R(),R(),R(),R()]);
 function fly(t){
  const speed=ray?.102:bird?.162:.039;
  seeds.forEach(([r,s,h,o],id)=>{
   const j=Math.floor(id/per),i=id%per,base=groups[j];
   const a=2.4*j+speed*t+(bird?i*.052:r*TAU);
   const rad=bird?22+4*r+(i%2?1:-1)*i*.41:13+24*s;
   const q=(h+t*(ember?.149:.029))%1;
   const y=bird?(ray?2.7:5.5)+s*2.3+Math.sin(a*2.1)+.4*Math.sin(t*.7+o*6):q*17-3;
   dummy.position.set(base.x+Math.sin(a)*rad,base.y+y,base.z+Math.cos(a)*rad);
   dummy.rotation.set(.07*Math.sin(a),bird?a-PI/2:a,.14*Math.sin(a*2));
   const size=ray?1.62:bird?.37:lamp?(st===12?.39:.66):1;
   dummy.scale.setScalar(size*(.6+o*.71)*(bird?1:Math.min(1,q*8,(1-q)*7)));
   dummy.updateMatrix();flock.setMatrixAt(id,dummy.matrix);
  });
  flock.instanceMatrix.needsUpdate=true;
 }
 const tick=w.update.bind(w);
 w.update=(t,dt,fr)=>{tick(t,dt,fr);stamp.value=stage.reduceMotion?0:t;power.value=stage.energy??0;fly(stamp.value);};
}
