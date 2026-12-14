// 乐器化身 — each family of the band gets one fixed figure in the world, so the viewer can tell who is playing:
//   钢琴 (keys, plucked guitar)  → rings landing on the water / floor beside the stage, one ring set per note
//   鼓   (drums, timpani)         → no figure of its own: a row of lanterns hung in every world did not belong in most of
//                                    them. Worlds with lanterns of their own (琼楼玉宇) still let the drums breathe through them
//   弦乐 (strings)                → two silk ribbons trailing above the stage (aurora in the ice world)
//   人声 / 主旋律                  → the existing voice line (a light walking the melody), drawn by the stage
// All of it is read from the analysed stems when the piece has them, else estimated from the mix.
import * as THREE from 'three';
import { pickStrikes } from './audio.js';

const RATE = 30;   // level curves resampled to 30 a second

// ------------------------------------------------------------------------------------------------ the band's voices
function norm(arr) {
  const s = Array.from(arr).filter(v => v > 0).sort((a, b) => a - b), p = s.length ? s[Math.floor(0.97 * (s.length - 1))] : 1;
  const k = 1 / Math.max(1e-6, p); return arr.map(v => Math.min(1.2, v * k));
}
function resample(loud, fps, dur) {
  const n = Math.ceil(dur * RATE) + 2, out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = Math.min(loud.length - 1, (i / RATE) * fps), j = Math.floor(x), f = x - j; out[i] = j + 1 < loud.length ? loud[j] * (1 - f) + loud[j + 1] * f : loud[j] || 0; }
  return out;
}
function smoothArr(a, w) { const o = new Float32Array(a.length); let s = 0; const q = []; for (let i = 0; i < a.length; i++) { s += a[i]; q.push(a[i]); if (q.length > w) s -= q.shift(); o[i] = s / q.length; } return o; }
function strikesFromLoud(loud, fps) {
  const fl = new Float32Array(loud.length); for (let f = 1; f < loud.length; f++) fl[f] = Math.max(0, loud[f] - loud[f - 1]);
  const raw = pickStrikes(fl, 0.3, 0.1); return fps === 60 ? raw : raw.map(o => ({ t: o.t * 60 / fps, s: o.s }));
}
export function bandVoices(A) {
  if (A._band) return A._band;
  const dur = A.duration, fps = A.fps || 60, tracks = A.tracks || A.vTracks || [];
  const pick = roles => tracks.filter(x => roles.includes(x.role) && x.loud && x.loud.length);
  const merge = list => { const all = []; for (const x of list) for (const o of (x.onsets || strikesFromLoud(x.loud, fps))) all.push({ t: o.t, s: (o.s ?? 0.6) * (typeof x.share === 'number' ? Math.min(1, 0.5 + x.share) : 1) }); all.sort((a, b) => a.t - b.t);
    const out = []; for (const o of all) { const l = out[out.length - 1]; if (l && o.t - l.t < 0.07) { l.s = Math.max(l.s, o.s); continue; } out.push({ ...o }); } return out; };
  const sumLoud = list => { const n = list[0].loud.length, s = new Float32Array(n); for (const x of list) for (let i = 0; i < n; i++) s[i] += x.loud[i]; return s; };
  let piano, drums, strings;
  const kT = pick(['keys', 'guitar']), dT = pick(['drums', 'timpani']), sT = pick(['strings']);
  if (kT.length) piano = merge(kT);
  if (dT.length) drums = merge(dT);
  if (sT.length) strings = smoothArr(norm(resample(sumLoud(sT), fps, dur)), 8);
  // no stems: estimated from the mix — low-heavy hits are the drums, bright pitched ones the keys, sustained tone the strings
  if (!drums || !piano) {
    const os = (A.onsets || []).map(t => { const f = Math.min(A.nFrames - 1, Math.round(t * fps)); return { t, s: A.onsetStrength ? A.onsetStrength[f] : 0.6, lo: A.low ? A.low[f] : 0.5, hi: (A.mid ? A.mid[f] : 0.5) + (A.high ? A.high[f] : 0.5) }; });
    if (!drums) drums = os.filter(o => o.lo > 0.55 * o.hi).map(o => ({ t: o.t, s: o.s }));
    if (!piano) piano = os.filter(o => o.lo <= 0.55 * o.hi && (!A.pitchConf || A.pitchConf[Math.round(o.t * fps)] > 1.5)).map(o => ({ t: o.t, s: o.s * 0.8 }));
  }
  if (!strings) { const n = A.nFrames, s = new Float32Array(n); for (let i = 0; i < n; i++) s[i] = (A.sustain ? A.sustain[i] : 0) * (A.loud ? A.loud[i] : 0); strings = smoothArr(norm(resample(s, fps, dur)), 12).map(v => v * 0.75); }
  return (A._band = { piano, drums, strings, hasStems: !!tracks.length });
}
const lvAt = (a, t) => { const x = Math.max(0, Math.min(a.length - 1, t * RATE)), i = Math.floor(x), f = x - i; return i + 1 < a.length ? a[i] * (1 - f) + a[i + 1] * f : a[i]; };
const lowerBound = (list, t) => { let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].t < t) lo = m + 1; else hi = m; } return lo; };
// how lit a drum-driven light is at time t: each hit flares and dies away in ~0.4 s, reaching a light `lag` s late
// a lantern's breath: each hit swells in over ≈0.1 s and fades over ≈0.4 s (a difference of exponentials, peak 1 at
// 0.19 s). An instant rise lit a lantern from dark to full on every sixteenth: a bright light strobing (photosensitivity)
export function drumEnv(D, t, lag = 0) { let env = 0; const tt = t - lag; for (let i = lowerBound(D, tt - 1.6); i < D.length && D[i].t <= tt; i++) { const a = tt - D[i].t; env += D[i].s * (Math.exp(-a / 0.42) - Math.exp(-a / 0.1)) * 2.053; } return Math.min(1.25, env); }
const hash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

// each world's figures: ring / lantern / ribbon colours, and whether they are drawn as light (dark worlds) or as
// pigment (paper and blossom, where light would wash out)
const LOOK = {
  silver: { ring: 0xd8e6f6, lamp: 0xffc27a, rib: [0xdfe9f7, 0x9fb6d6] },
  ink: { ring: 0x2b2f33, lamp: 0xb3322a, rib: [0x2a2d31, 0x6a6f76], paper: true, ribW: 0.8 },
  glass: { ring: 0xaee9ff, lamp: 0xffd39a, rib: [0x9fe3ff, 0xe8c6ff] },
  lacquer: { ring: 0xe9be6c, lamp: 0xff9a4a, rib: [0xffd27a, 0xff6a3a], ownLamps: true, ribI: 1.15, ribW: 0.95 },
  tide: { ring: 0xcfe2f2, lamp: 0xffb866, rib: [0xe8f0fa, 0x8fb4cf] },
  cyber: { ring: 0x2fd8cc, lamp: 0xff4fa0, rib: [0x2fd8cc, 0xb26bff], ribI: 1.2 },
  forge: { ring: 0xffb347, lamp: 0xff8a3a, rib: [0xffd08a, 0xff6a2a], ribI: 1.3, ribW: 1.2 },
  void: { ring: 0xd6c08a, lamp: 0xffcf8a, rib: [0xc9a764, 0x9a8cff] },
  ice: { ring: 0xbff4e6, lamp: 0xffd6a0, rib: [0x7dffb8, 0x5fd0ff], aurora: true },
  dune: { ring: 0xf0c27a, lamp: 0xffa54d, rib: [0xffe0a8, 0xe08a4a] },
  peach: { ring: 0xc24a6e, lamp: 0xc8323c, rib: [0xc23a64, 0xe8849f], paper: true, ribW: 0.8 },
  reef: { ring: 0x8ff0ff, lamp: 0x7affd8, rib: [0x6fe6ff, 0xc08aff] },
  ironflower: { ring: 0xffc066, lamp: 0xff7a2e, rib: [0xffd9a0, 0xff8a3a], ribI: 1.3, ribW: 1.2 },
};

// ------------------------------------------------------------------------------------------------ 钢琴: rings on water
const RING_VERT = /* glsl */`
attribute vec4 iP; attribute vec3 iD;   // iP: centre xyz, birth time; iD: strength, reach, seed
uniform float uT; uniform vec3 uCam; varying vec2 vQ; varying vec3 vD; varying float vAge;
void main() {
  vQ = position.xz; vD = iD; vAge = uT - iP.w;
  float reach = min(iD.y, 0.1 * length(uCam - iP.xyz));             // never more than a small angle across, however near the lens it lands
  vec3 p = iP.xyz + vec3(position.x, 0.0, position.z) * reach;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`;
const RING_FRAG = /* glsl */`
uniform vec3 uCol; uniform float uLife, uPaper, uI; varying vec2 vQ; varying vec3 vD; varying float vAge;
void main() {
  if (vAge < 0.0 || vAge > uLife) discard;
  float r = length(vQ), k = vAge / uLife, fade = pow(max(0.0, 1.0 - k), 1.6) * smoothstep(0.0, 0.04, vAge);
  float a = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i), age = vAge - fi * 0.22; if (age <= 0.0) continue;
    float front = 1.0 - exp(-age * 1.35);                             // a ring slows as it spreads, like a real one
    float w = 0.006 + 0.012 * front;                                  // thin, sharpening only by its own spread
    float aa = fwidth(r) * 1.0;
    float d = abs(r - front * 0.96);
    a += (1.0 - smoothstep(w, w + aa, d)) * (1.0 - 0.3 * fi) * (1.0 - 0.45 * front);
  }
  a *= fade * vD.x * (1.0 - smoothstep(0.92, 1.0, r));
  if (a < 0.003) discard;
  if (uPaper > 0.5) { gl_FragColor = vec4(uCol, min(0.85, a * 1.2) * uI); return; }
  gl_FragColor = vec4(uCol * a * uI, 1.0); }`;

// ------------------------------------------------------------------------------------------------ 鼓: palace lanterns
const LAMP_VERT = /* glsl */`
attribute vec4 iP; attribute vec4 iD;   // iP: xyz, size; iD: glow, alpha, seed, sway
uniform vec3 uCam; uniform vec4 uMem; uniform float uAsp; varying vec2 vUv; varying vec4 vD; varying float vMem;
void main() {
  vUv = position.xy; vD = iD;
  vec4 c0 = projectionMatrix * modelViewMatrix * vec4(iP.xyz, 1.0); vec2 s0 = c0.xy / max(c0.w, 1e-3);
  float dc = length(uCam - iP.xyz), ds = length(vec2((s0.x - uMem.x) * uAsp, s0.y - uMem.y));
  vMem = smoothstep(iP.w * 7.0, iP.w * 14.0, dc) * mix(1.0, smoothstep(uMem.z * 0.9, uMem.z * 1.5, ds), step(dc, uMem.w + 2.0));   // never in the lens, never over the membrane
  vec3 up = vec3(0.0, 1.0, 0.0), f = uCam - iP.xyz; f.y = 0.0; f = normalize(f + 1e-5);
  vec3 rt = normalize(cross(up, f));
  float s = sin(iD.w), c = cos(iD.w);                                 // a hanging lantern sways about its cord
  vec2 q = vec2(c * position.x - s * (position.y - 1.0), s * position.x + c * (position.y - 1.0) + 1.0);
  vec3 p = iP.xyz + (rt * q.x * 0.62 + up * q.y) * iP.w * (1.0 + 0.05 * iD.x);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`;
const LAMP_FRAG = /* glsl */`
uniform vec3 uCol; uniform float uPaper; varying vec2 vUv; varying vec4 vD; varying float vMem;
float band(float x, float a, float b, float aa) { return smoothstep(a - aa, a + aa, x) * (1.0 - smoothstep(b - aa, b + aa, x)); }
void main() {
  vec2 q = vec2(vUv.x * 0.62, vUv.y);                                // lantern space: 1.24 wide, 2 tall
  float aa = fwidth(q.y) * 1.2, glow = vD.x, alpha = vD.y;
  // the body: a barrel cut flat at top and bottom
  float hw = 0.4 * sqrt(max(0.0, 1.0 - (q.y / 0.66) * (q.y / 0.66)));
  float body = band(q.y, -0.48, 0.48, aa) * (1.0 - smoothstep(hw - aa, hw + aa, abs(q.x)));
  // ribs: the frame seen on a turning barrel, closer together toward its edges
  float th = asin(clamp(q.x / max(hw, 1e-3), -1.0, 1.0)) * 6.0 / 3.14159, rb = abs(fract(th + 0.5) - 0.5);
  float rib = (1.0 - smoothstep(0.02, 0.02 + fwidth(th) * 1.5, rb)) * body;
  float girdle = (1.0 - smoothstep(0.012, 0.012 + aa, abs(abs(q.y) - 0.3))) * body;
  float cap = band(q.y, 0.47, 0.58, aa) * (1.0 - smoothstep(0.17 - aa, 0.17 + aa, abs(q.x))) + band(q.y, -0.58, -0.47, aa) * (1.0 - smoothstep(0.2 - aa, 0.2 + aa, abs(q.x)));
  float cord = band(q.y, 0.58, 1.0, aa) * (1.0 - smoothstep(0.008, 0.008 + aa * 1.5, abs(q.x)));
  float ty = clamp((-q.y - 0.6) / 0.38, 0.0, 1.0), tw = 0.03 + 0.05 * ty;    // the tassel: fine strands fanning out
  float tas = band(q.y, -0.98, -0.6, aa) * (1.0 - smoothstep(tw - aa, tw + aa, abs(q.x))) * (0.55 + 0.45 * step(0.5, fract(q.x / tw * 3.0 + 0.5)));
  float knot = band(q.y, -0.64, -0.58, aa) * (1.0 - smoothstep(0.045 - aa, 0.045 + aa, abs(q.x)));
  float frame = max(cap, max(cord, knot));
  float paperL = body * (1.0 - 0.75 * max(rib, girdle));
  float core = 1.0 - (q.x * q.x) / max(hw * hw, 1e-4) * 0.65;
  if (uPaper > 0.5) {   // on paper and blossom: a red lantern of silk with a dark frame, lit warmer from within on a hit
    // painted like 工笔: vermilion wash, paler at the heart and deeper toward the edges, ribs drawn in thin ink
    vec3 silk = mix(uCol * 0.7, uCol * 1.08 + vec3(0.06, 0.04, 0.02), core * core);
    silk = mix(silk, uCol * 1.1 + vec3(0.05, 0.03, 0.0), 0.2 * min(glow, 1.0) * core);   // a hit warms the silk a shade: pigment, not a light (a pale flare bloomed into a pulsing halo)
    vec3 ink = vec3(0.13, 0.1, 0.09);
    vec3 c = mix(silk, ink, 0.7 * max(rib, girdle) * body);
    float a = body * (0.9 + 0.08 * core);
    c = mix(c, ink, frame * (1.0 - body)); a = max(a, frame * 0.9);
    c = mix(c, uCol * 0.9, tas * (1.0 - body) * (1.0 - frame)); a = max(a, tas * 0.9);
    a *= alpha * vMem; if (a < 0.004) discard; gl_FragColor = vec4(min(c, vec3(0.6)), a); return; }   /* pigment stays below the glow threshold */
  // in the dark: the silk glows from within; frame and tassel are only caught by that light
  float lit = paperL * (0.34 + 0.8 * glow) * (0.55 + 0.45 * core);   // lit between ≈1× and 3×, never dark-to-blazing on a hit
  float rim = (frame * 0.12 + tas * 0.2) * (0.3 + glow);
  float r = length(vec2(q.x / 0.42, q.y / 0.55)), halo = (1.0 - body) * exp(-max(r - 1.0, 0.0) * 9.0) * step(r, 1.6) * 0.12 * glow;
  vec3 c = uCol * (lit + rim + halo) + vec3(1.0, 0.9, 0.75) * paperL * glow * 0.18 * core;
  c *= alpha * vMem; if (max(c.r, max(c.g, c.b)) < 0.002) discard;
  gl_FragColor = vec4(c, 1.0); }`;

// ------------------------------------------------------------------------------------------------ 弦乐: silk ribbons
const RIB_VERT = /* glsl */`
attribute float aSg, aA, aU; uniform vec3 uCam; varying float vSg, vA, vU, vFace; varying vec3 vW;
void main() { vSg = aSg; vA = aA; vU = aU; vW = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; }`;
const RIB_FRAG = /* glsl */`
uniform vec3 uColA, uColB, uCam; uniform float uPaper, uAur, uI, uT; uniform vec2 uRes; uniform vec4 uMem;
varying float vSg, vA, vU; varying vec3 vW;
void main() {
  if (vA < 0.002) discard;
  vec3 dx = dFdx(vW), dy = dFdy(vW), cr = cross(dx, dy), n = cr / max(length(cr), 1e-12), v = normalize(uCam - vW);
  float face = abs(dot(n, v));                                         // silk: bright where it turns toward the eye
  float x = abs(vSg), aa = fwidth(vSg) * 1.2;
  float edge = 1.0 - smoothstep(1.0 - aa - 0.05, 1.0, x);
  float sheen = 0.45 + 0.55 * (1.0 - face) * (1.0 - face) + 0.25 * pow(clamp(face, 0.0, 1.0), 8.0);
  vec3 c = mix(uColA, uColB, smoothstep(0.0, 1.0, vU));
  if (uAur > 0.5) {   // aurora: a curtain, bright along its lower hem and fading upward, with fine vertical rays
    float hem = clamp(vSg * 0.5 + 0.5, 0.0, 1.0), ray = 0.75 + 0.25 * sin(vU * 260.0 + uT * 0.8) * sin(vU * 97.0 - uT * 0.5);
    edge = smoothstep(0.0, 0.08, hem) * pow(1.0 - hem, 1.4) * ray; c = mix(uColA, uColB, pow(hem, 0.8)); sheen = 1.0; }
  vec2 q = gl_FragCoord.xy / uRes * 2.0 - 1.0; q.x = (q.x - uMem.x) * (uRes.x / uRes.y); q.y -= uMem.y;
  float veil = 1.0 - smoothstep(uMem.z * 0.95, uMem.z * 1.35, length(q));   // never across the membrane
  float a = max(0.0, vA * edge * (1.0 - veil)) * smoothstep(9.0, 18.0, length(uCam - vW));   // never a smear across the lens
  if (a < 0.002) discard;
  if (uPaper > 0.5) { gl_FragColor = vec4(c, min(0.95, a * 1.4)); return; }
  gl_FragColor = vec4(c * sheen * a * uI, 1.0); }`;

const N_RING = 48, N_LAMP = 14, N_RIB = 110, RIB_BACK = 4.6, RIB_FWD = 0.35, LAMP_DT = 1.35;

export class BandAvatars {
  constructor(stage) {
    this.stage = stage; this.group = new THREE.Group(); this.group.name = 'band'; stage.scene.add(this.group);
    this.on = true; this.fade = 0;
    // rings
    const rg = new THREE.InstancedBufferGeometry(); rg.copy(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2)); rg.instanceCount = N_RING;
    this.ringP = new Float32Array(N_RING * 4).fill(-1e4); this.ringD = new Float32Array(N_RING * 3);
    rg.setAttribute('iP', new THREE.InstancedBufferAttribute(this.ringP, 4)); rg.setAttribute('iD', new THREE.InstancedBufferAttribute(this.ringD, 3));
    this.ringU = { uCam: { value: new THREE.Vector3() }, uT: { value: 0 }, uCol: { value: new THREE.Color() }, uLife: { value: 2.8 }, uPaper: { value: 0 }, uI: { value: 1 } };
    this.rings = new THREE.Mesh(rg, new THREE.ShaderMaterial({ uniforms: this.ringU, vertexShader: RING_VERT, fragmentShader: RING_FRAG, transparent: true, depthWrite: false, toneMapped: false }));
    this.rings.frustumCulled = false; this.rings.renderOrder = 12; this.group.add(this.rings);
    this.ringK = 0; this.ringNext = 0;
    // lanterns
    const lg = new THREE.InstancedBufferGeometry(); lg.copy(new THREE.PlaneGeometry(2, 2)); lg.instanceCount = N_LAMP;
    this.lampP = new Float32Array(N_LAMP * 4); this.lampD = new Float32Array(N_LAMP * 4);
    lg.setAttribute('iP', new THREE.InstancedBufferAttribute(this.lampP, 4)); lg.setAttribute('iD', new THREE.InstancedBufferAttribute(this.lampD, 4));
    this.lampU = { uCam: { value: new THREE.Vector3() }, uCol: { value: new THREE.Color() }, uPaper: { value: 0 }, uMem: { value: new THREE.Vector4(0, 0, 0.2, 10) }, uAsp: { value: 1 } };
    this.lamps = new THREE.Mesh(lg, new THREE.ShaderMaterial({ uniforms: this.lampU, vertexShader: LAMP_VERT, fragmentShader: LAMP_FRAG, transparent: true, depthWrite: false, toneMapped: false }));
    this.lamps.frustumCulled = false; this.lamps.renderOrder = 13; this.group.add(this.lamps);
    // ribbons: two strips, rebuilt on the CPU every frame along the road just travelled
    const n = 2 * N_RIB * 2; this.ribPos = new Float32Array(n * 3); this.ribA = new Float32Array(n); const sg = new Float32Array(n), u = new Float32Array(n), idx = [];
    for (let r = 0; r < 2; r++) for (let i = 0; i < N_RIB; i++) { const o = (r * N_RIB + i) * 2; sg[o] = -1; sg[o + 1] = 1; u[o] = u[o + 1] = i / (N_RIB - 1);
      if (i) { const a = o - 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(this.ribPos, 3)); bg.setAttribute('aA', new THREE.BufferAttribute(this.ribA, 1));
    bg.setAttribute('aSg', new THREE.BufferAttribute(sg, 1)); bg.setAttribute('aU', new THREE.BufferAttribute(u, 1)); bg.setIndex(idx);
    this.ribU = { uColA: { value: new THREE.Color() }, uColB: { value: new THREE.Color() }, uCam: { value: new THREE.Vector3() }, uPaper: { value: 0 }, uAur: { value: 0 }, uI: { value: 0.8 }, uT: { value: 0 },
      uRes: { value: new THREE.Vector2(1, 1) }, uMem: { value: new THREE.Vector4(0, 0, 0.2, 10) } };
    this.ribs = new THREE.Mesh(bg, new THREE.ShaderMaterial({ uniforms: this.ribU, vertexShader: RIB_VERT, fragmentShader: RIB_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.ribs.frustumCulled = false; this.ribs.renderOrder = 14; this.group.add(this.ribs);
    this._v = new THREE.Vector3(); this._w = new THREE.Vector3();
  }
  restyle(def) {
    const L = LOOK[def.id] || LOOK.silver, paper = !!L.paper || def.ui === 'light';
    this.look = L; this.paper = paper; this.R = def.width / 2;
    this.ringU.uCol.value.set(L.ring); this.ringU.uPaper.value = paper ? 1 : 0; this.ringU.uI.value = def.id === 'void' ? 0.7 : 0.85;
    this.lampU.uCol.value.set(L.lamp); this.lampU.uPaper.value = paper ? 1 : 0;
    this.ribU.uColA.value.set(L.rib[0]); this.ribU.uColB.value.set(L.rib[1]); this.ribU.uPaper.value = paper ? 1 : 0; this.ribU.uAur.value = L.aurora ? 1 : 0; this.ribU.uI.value = (L.aurora ? 0.9 : 0.75) * (L.ribI || 1);
    for (const m of [this.rings, this.lamps, this.ribs]) { m.material.blending = paper ? THREE.NormalBlending : THREE.AdditiveBlending; m.material.needsUpdate = true; }
    this.ringK = 0; this.ringP.fill(-1e4); this.rings.geometry.attributes.iP.needsUpdate = true; this._lastT = null;
  }
  // the surface a note lands on: the world's water or floor when it lies near the stage, else a still plane just below it
  surfaceY(x, z, py) {
    const W = this.stage.worldFx, plane = py - 0.32 * this.R; if (!W) return plane;
    let g = -1e9; if (typeof W.height === 'function') { const h = W.height(x, z); if (Number.isFinite(h)) g = h + 0.06; }
    for (const k of ['wy', 'gy', 'floorY', 'baseY']) if (Number.isFinite(W[k])) g = Math.max(g, W[k] + 0.04);
    if (this.stage.sceneDef.id === 'tide' && Number.isFinite(W.y)) g = Math.max(g, W.y + 3.5);
    return g > py - 0.05 ? -1e9 : g > plane - 4.5 ? Math.max(g, plane - 4.5) : plane;
  }
  update(t, dt, playing) {
    const st = this.stage, A = st.A; if (!A || !this.look) return;
    const B = bandVoices(A), R = this.R, fr = st.frameAt(t), cam = st.camera;
    const want = this.on && !(st.show && st.show.mode === 'finale') ? 1 : 0;
    this.fade += (want - this.fade) * (1 - Math.exp(-(dt || 0.016) * 2.5)); const F = this.fade;
    this.group.visible = F > 0.003;
    // --- rings: every note since the last frame lands; a seek clears them
    if (this._A !== A) { this._A = A; this._lastT = null; }
    const seek = this._lastT == null || t < this._lastT - 0.01 || t - this._lastT > 0.6;
    if (seek) { this.ringP.fill(-1e4); this.ringK = 0; this.ringNext = lowerBound(B.piano, t - 2.8); }
    const L = B.piano; let changed = seek;
    while (this.ringNext < L.length && L[this.ringNext].t <= t) {
      const o = L[this.ringNext++]; if (o.s < 0.18) continue;
      const fo = st.frameAt(o.t), f = Math.min(A.nFrames - 1, Math.round(o.t * A.fps)), pz = A.pitch && A.pitch[f] > 60 ? Math.max(0, Math.min(1, Math.log2(A.pitch[f] / 110) / 3)) : hash(o.t);
      const side = hash(o.t * 3.7) < 0.5 ? -1 : 1, along = (hash(o.t * 1.3) - 0.3) * 1.6 * R, lat = side * (1.3 + 0.75 * pz) * R;
      const p = this._v.copy(fo.p).addScaledVector(fo.bin, lat).addScaledVector(fo.tan, along);
      const y = this.surfaceY(p.x, p.z, fo.p.y); if (y < -1e8) continue;
      if (Math.hypot(p.x - cam.position.x, y - cam.position.y, p.z - cam.position.z) < 1.8 * R) continue;
      const k = this.ringK++ % N_RING; this.ringP.set([p.x, y, p.z, o.t], k * 4); this.ringD.set([Math.min(1, 0.35 + 0.8 * o.s), R * (0.32 + 0.38 * o.s), hash(o.t)], k * 3); changed = true;
    }
    if (changed) { this.rings.geometry.attributes.iP.needsUpdate = true; this.rings.geometry.attributes.iD.needsUpdate = true; }
    this.ringU.uCam.value.copy(cam.position); this.ringU.uT.value = t; this.ringU.uI.value = (this.paper ? 1 : this.stage.sceneDef.id === 'void' ? 0.7 : 0.85) * F;
    // --- lanterns: fixed slots along the road, alternating sides; each breathes with the drum hits that reach it
    const D = B.drums, k0 = Math.ceil((t - 4) / LAMP_DT), lampY = 1.05 * R;
    this.lampU.uCam.value.copy(cam.position); let n = 0;
    this.lamps.visible = false;   // the road lanterns are retired (see the header): nothing is placed
    for (let k = k0; false && n < N_LAMP && k * LAMP_DT <= t + 10; k++) {   // a world with palace lanterns of its own: those breathe instead
      const tk = k * LAMP_DT; if (tk < 0.5 || tk > A.duration) continue;
      const fk = st.frameAt(tk), side = (k & 1) ? 1 : -1, lat = side * (2.35 + 0.35 * hash(k)) * R;
      const p = this._w.copy(fk.p).addScaledVector(fk.bin, lat); p.y += lampY + 0.35 * R * hash(k * 2.1);
      if (st.worldFx && st.worldFx.blocked && st.worldFx.blocked(p)) continue;
      const env = drumEnv(D, t, p.distanceTo(fr.p) / 45);
      const vis = Math.min(1, (tk - (t - 4)) / 1.2) * Math.min(1, (t + 10 - tk) / 2.5) * F;
      this.lampP.set([p.x, p.y, p.z, 0.2 * R], n * 4);
      this.lampD.set([env, Math.max(0, vis), hash(k), 0.06 * Math.sin(t * 0.9 + k * 1.7) + 0.05 * env * side], n * 4); n++;
    }
    for (let i = n; i < N_LAMP; i++) this.lampD[i * 4 + 1] = 0;
    this.lamps.geometry.attributes.iP.needsUpdate = true; this.lamps.geometry.attributes.iD.needsUpdate = true;
    // --- ribbons: the road just travelled, lifted above the stage; width and brightness are the strings' level
    const S = B.strings, aur = !!this.look.aurora; let any = 0;
    for (let r = 0; r < 2; r++) {
      const side = r ? 1 : -1, ph = r * 2.1;
      for (let i = 0; i < N_RIB; i++) {
        const u = i / (N_RIB - 1), tau = t - RIB_BACK + (RIB_BACK + RIB_FWD) * u, tc = Math.max(0, tau), f = st.frameAt(tc);
        const lv = Math.min(1, lvAt(S, tc)), lift = aur ? 2.2 : 1.3;
        const c = this._v.copy(f.p).addScaledVector(f.up, R * (lift + 0.14 * Math.sin(0.7 * tau + ph))).addScaledVector(f.bin, side * R * (aur ? 1.6 : 1.4) + R * 0.2 * Math.sin(0.9 * tau + ph));
        const th = aur ? 0.25 * Math.sin(0.4 * tau + ph) + Math.PI / 2 : 1.25 * tau + ph + 0.6 * Math.sin(0.5 * tau);
        const wide = Math.max(1, c.distanceTo(cam.position) / 20), hw = R * (aur ? 0.35 + 0.65 * lv : this.paper ? (0.012 + 0.04 * lv) * Math.min(1.4, wide) : (0.03 + 0.17 * lv) * (this.look.ribW || 1) * Math.min(1.4, wide));   // paper: a brush stroke, its thickness changing as it turns   // a far shot: a little broader, so the silk still reads
        const w = this._w.copy(f.bin).multiplyScalar(Math.cos(th)).addScaledVector(f.up, Math.sin(th));
        const o = (r * N_RIB + i) * 2, a = Math.pow(Math.max(0, (lv - 0.08) / 0.92), 0.8) * Math.pow(u, 1.3) * Math.min(1, (1 - u) / 0.12 + 0.2) * F * (tau < 0 ? 0 : 1);
        if (aur) { this.ribPos.set([c.x, c.y, c.z], o * 3); this.ribPos.set([c.x + w.x * hw * 2, c.y + w.y * hw * 2, c.z + w.z * hw * 2], o * 3 + 3); }
        else { this.ribPos.set([c.x - w.x * hw, c.y - w.y * hw, c.z - w.z * hw], o * 3); this.ribPos.set([c.x + w.x * hw, c.y + w.y * hw, c.z + w.z * hw], o * 3 + 3); }
        this.ribA[o] = this.ribA[o + 1] = a; any = Math.max(any, a);
      }
    }
    this.ribs.visible = any > 0.002;
    this.ribs.geometry.attributes.position.needsUpdate = true; this.ribs.geometry.attributes.aA.needsUpdate = true;
    this.ribU.uCam.value.copy(cam.position); this.ribU.uT.value = t; this.ribU.uRes.value.copy(st.res);
    const d = cam.position.distanceTo(fr.p), pr = fr.p.clone().project(cam);
    this.ribU.uMem.value.set(pr.x, pr.y, (R / Math.max(0.1, d)) / Math.tan(cam.fov * Math.PI / 360), d);
    this.lampU.uMem.value.copy(this.ribU.uMem.value); this.lampU.uAsp.value = st.res.x / Math.max(1, st.res.y);
    this._lastT = t;
  }
  dispose() { this.stage.scene.remove(this.group); for (const m of [this.rings, this.lamps, this.ribs]) { m.geometry.dispose(); m.material.dispose(); } }
}
