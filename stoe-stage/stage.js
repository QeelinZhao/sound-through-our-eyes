// STOE · 3D stage.
// One motion process drives everything you see: the membrane field is baked along the
// trajectory, and every particle (and every line) is a point that rides that same field.
// A line is never drawn on its own: it is the recent path of a particle.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { at, beatPos } from './audio.js';
import { hz } from './tracks.js';
import { createWorld, DUSK_GLSL, BB_GLSL, GPUCAPS } from './world.js';
import { BandAvatars } from './band.js';
import { buildSculpture, sculpturePose } from './sculpture.js';

const PACK = 64;                 // frames per row in the per-frame textures
const COLS = 145;                // samples across the field
const ROW_DT = 0.055;            // field rows along the trajectory (seconds)
const PATH_DT = 0.04;
const H_ROWS = 2048;             // height texture rows per column block
const PATH_W = 1024;             // path texture width
const VIS_HZ = 0.45;             // visual oscillation of the fundamental (slowed so the eye can follow)
const TRAIL_CAP = 7000, DOT_CAP = 40000, SEG = 18;   // room for big bursts; the resting density is set by the emission rates, not these caps
let P_LAG = 0;                 // speed ramp: how far the released particles' clock has fallen behind the song (s)
const SNAP_KEYS = ['sceneDef', 'world', 'shared', 'sky', 'ribbons', 'disks', 'instruments', 'gates', 'scope', 'nodal', 'shells', 'air', 'worldFx', 'prog', 'trailPool', 'dotPool', 'trailMat', 'trailDt0', 'laserN', 'laserGeo', 'laserPts', 'laser', 'laserScale', 'sandPos', 'sandPts'];
const SNAP_SET = new Set(SNAP_KEYS);
let GROUND_Y = null;           // the stage plane (world y) at this moment: released particles land on it
const SAND = 6500;
const H_GAIN = 1.35;          // membrane displacement shown 35 % deeper: the whole shape visibly rises, falls and twists
const SAND_VTH = 0.056, SAND_HOP = 60;     // sand: velocity at which Γ = 1 (visual units) and hop-height scale
const RING_C = 0.8, RING_LIFE = 6, RING_SLOTS = 8;
// membrane wavefronts move on the same visual clock as the modes: a wave crosses c / R = 2π f₀₁ / α₀₁ radii per cycle
// of the fundamental, so K_FRONT = 2π / 2.405 radii per visual cycle; they decay as e^(−π Δτ / Q) per cycle
const K_FRONT = 2 * Math.PI / 2.40483, Q_FRONT = 4, TAU_LIFE = 3.6;

// ------------------------------------------------------------------ GLSL building blocks
const FRAMES_GLSL = `uniform float uFrames; uniform float uFps;`;
const FEAT_GLSL = /* glsl */`
uniform sampler2D uFeat;
vec4 featAt(float t) {
  float x = clamp(t * uFps, 0.0, uFrames - 1.0);
  int i0 = int(floor(x)); int i1 = min(i0 + 1, int(uFrames) - 1); float fr = x - float(i0);
  return mix(texelFetch(uFeat, ivec2(i0 % 64, i0 / 64), 0), texelFetch(uFeat, ivec2(i1 % 64, i1 / 64), 0), fr);
}`;
const FIELD_GLSL = /* glsl */`
#define K_MODES NUM_MODES
uniform sampler2D uAmp; uniform sampler2D uRad;
uniform float uModeM[K_MODES]; uniform float uModeS[K_MODES]; uniform float uModeW[K_MODES];
float ampAt(int k, float t) {
  float x = clamp(t * uFps, 0.0, uFrames - 1.0);
  int i0 = int(floor(x)); int i1 = min(i0 + 1, int(uFrames) - 1); float fr = x - float(i0);
  return mix(texelFetch(uAmp, ivec2(k * 64 + i0 % 64, i0 / 64), 0).r, texelFetch(uAmp, ivec2(k * 64 + i1 % 64, i1 / 64), 0).r, fr);
}
float radialAt(int k, float r) {
  float x = clamp(r, 0.0, 1.0) * 255.0; int i = int(floor(x)); float fr = x - float(i);
  return mix(texelFetch(uRad, ivec2(i, k), 0).r, texelFetch(uRad, ivec2(min(i + 1, 255), k), 0).r, fr);
}
vec2 field(float t, float r, float th, float tv) {
  float h = 0.0, env = 0.0;
  for (int k = 0; k < K_MODES; k++) {
    float a = ampAt(k, t); if (a < 2e-4) continue;
    float ang = uModeS[k] > 0.5 ? sin(uModeM[k] * th) : cos(uModeM[k] * th);
    float s = a * radialAt(k, r) * ang;
    h += s * cos(uModeW[k] * tv + float(k) * 1.7); env += abs(s);
  }
  return vec2(h, env);
}
// the same field with its gradient: (h, env, ∂h/∂r, ∂h/∂θ) for smooth shading normals
vec4 fieldG(float t, float r, float th, float tv) {
  float h = 0.0, env = 0.0, hr = 0.0, ht = 0.0, dr = 1.5 / 255.0;
  for (int k = 0; k < K_MODES; k++) {
    float a = ampAt(k, t); if (a < 2e-4) continue;
    float m = uModeM[k], sn = sin(m * th), cs = cos(m * th);
    float ang = uModeS[k] > 0.5 ? sn : cs, dang = uModeS[k] > 0.5 ? m * cs : -m * sn;
    float rad = radialAt(k, r), r0 = max(r - dr, 0.0), r1 = min(r + dr, 1.0);
    float drad = (radialAt(k, r1) - radialAt(k, r0)) / max(r1 - r0, 1e-4);
    float c = cos(uModeW[k] * tv + float(k) * 1.7);
    h += a * rad * ang * c; env += abs(a * rad * ang); hr += a * drad * ang * c; ht += a * rad * dang * c;
  }
  return vec4(h, env, hr, ht);
}`;
// the baked field along the trajectory and the trajectory frame itself
const PATHFIELD_GLSL = /* glsl */`
uniform sampler2D uPathP; uniform sampler2D uPathU; uniform sampler2D uPathB; uniform sampler2D uHeight;
uniform float uPathN, uPathDt, uRows, uRowDt, uCols, uHalfW, uH;
vec3 pfetch(sampler2D T, int i) { return texelFetch(T, ivec2(i % 1024, i / 1024), 0).xyz; }
void pathAt(float s, out vec3 P, out vec3 U, out vec3 B) {
  float x = clamp(s / uPathDt, 0.0, uPathN - 1.001); int i = int(floor(x)); float f = x - float(i);
  P = mix(pfetch(uPathP, i), pfetch(uPathP, i + 1), f);
  U = normalize(mix(pfetch(uPathU, i), pfetch(uPathU, i + 1), f));
  B = normalize(mix(pfetch(uPathB, i), pfetch(uPathB, i + 1), f));
}
vec2 hfetch(int i, int j) { int c = int(uCols); return texelFetch(uHeight, ivec2((i / 2048) * c + j, i % 2048), 0).rg; }
vec2 heightAt(float s, float v) {
  float x = clamp(s / uRowDt, 0.0, uRows - 1.001), y = clamp((v + 1.0) * 0.5 * (uCols - 1.0), 0.0, uCols - 1.001);
  int i = int(floor(x)), j = int(floor(y)); float fx = x - float(i), fy = y - float(j);
  return mix(mix(hfetch(i, j), hfetch(i + 1, j), fx), mix(hfetch(i, j + 1), hfetch(i + 1, j + 1), fx), fy);
}`;
// the one motion function shared by particle heads and their lines
const MOTION_GLSL = /* glsl */`
attribute vec4 aP0;   // birth, s0, v0, seed
attribute vec4 aP1;   // life, kind, flow, colour mix
attribute vec3 aO;    // origin (kind 1)
attribute vec3 aVel;  // initial velocity (kind 1)
uniform float uTime, uDrag, uGrav, uFlutter, uRest, uLag;
uniform vec4 uGather;   // build-up before a drop: released particles are drawn back toward this point (w = strength)
uniform vec2 uRes;
vec3 posAt(float t, vec3 o, vec3 v0, float c, vec3 vt) { return o + (v0 - vt) * (1.0 - exp(-c * t)) / c + vt * t; }
vec3 velAt(float t, vec3 v0, float c, vec3 vt) { return vt + (v0 - vt) * exp(-c * t); }
float gH; float gLand = -1.0, gVn = 0.0;     // time since landing, normal speed at contact
vec3 motion(float age) {
  float seed = aP0.w;
  if (aP1.y < 0.5) {            // rides the membrane field, flowing back along the trajectory
    float s = aP0.y - aP1.z * age;
    float v = clamp(aP0.z + 0.05 * sin(seed * 31.0 + age * 0.8) * min(age, 3.0), -0.985, 0.985);
    vec3 P, U, B; pathAt(s, P, U, B); vec2 h = heightAt(s, v); gH = h.x;
    return P + B * v * uHalfW + U * (h.x * uH + 0.035);
  }
  gH = 0.3;                     // released: linear (Stokes) drag c and gravity g, solved exactly —
  // x(t) = x₀ + (v₀ − v_T)(1 − e^(−ct))/c + v_T t with terminal velocity v_T = g/c; turbulence grows like √t (Brownian)
  float c = max(uDrag, 0.05);
  vec3 vt = vec3(0.0, uGrav / c, 0.0);
  vec3 sw = vec3(sin(seed * 17.0 + age * 1.3), cos(seed * 23.0 + age * 0.9), sin(seed * 31.0 + age * 1.1)) * 0.3 * sqrt(age);
  vec3 fl = uFlutter * vec3(sin(age * 3.1 + seed * 40.0), 0.0, cos(age * 2.3 + seed * 29.0)) * (1.0 - exp(-age));   // falling leaves side-slip
  vec3 p = posAt(age, aO, aVel, c, vt) + sw + fl;
  // landing on the stage plane: find the moment of contact (bisection), reflect the normal velocity with the scene's
  // restitution e and keep 70 % of the tangential (friction), then fly on; at the second contact it comes to rest
  float gy = aP0.y;
  if (aP0.z > 0.5 && aO.y > gy + 0.005 && p.y < gy) {
    float lo = 0.0, hi = age;
    for (int i = 0; i < 10; i++) { float m = 0.5 * (lo + hi); if (posAt(m, aO, aVel, c, vt).y + sw.y * sqrt(m / max(age, 1e-3)) > gy) lo = m; else hi = m; }
    vec3 p1 = posAt(hi, aO, aVel, c, vt); p1.y = gy; vec3 v1 = velAt(hi, aVel, c, vt); gLand = age - hi; gVn = abs(v1.y);
    v1 = vec3(v1.x * 0.7, -v1.y * uRest, v1.z * 0.7);
    p = posAt(age - hi, p1, v1, c, vt) + vec3(sw.x, 0.0, sw.z) + fl; p.y = max(p.y, gy);
  }
  // build-up: the cloud is inhaled toward the stage (radius shrinks to 22 %), and springs back out on the drop
  if (uGather.w > 0.0) { vec3 d = p - uGather.xyz; p = uGather.xyz + d * mix(1.0, 0.4 + 0.1 * sin(seed * 13.0), uGather.w * smoothstep(0.0, 0.5, age)); }
  return p;
}
float pxPerWorld(vec4 clip) { return projectionMatrix[1][1] * uRes.y * 0.5 / max(clip.w, 1e-3); }
// keep a line point in front of the camera: slide it toward its neighbour instead of letting the
// segment cross the near plane (which would smear it across the whole screen)
vec4 keepFront(vec4 c, vec4 ca, vec4 cb) {
  const float NEAR_W = 0.3;
  if (c.w >= NEAR_W) return c;
  vec4 n = ca.w > cb.w ? ca : cb;
  if (n.w <= NEAR_W) return vec4(0.0, 0.0, 2.0, 1.0);
  return mix(c, n, (NEAR_W - c.w) / (n.w - c.w));
}`;

const NOISE_GLSL = /* glsl */`
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }
float fbm3(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s * 1.143; }   /* three octaves: for layers seen through a medium */`;

// ------------------------------------------------------------------ journey passages: one per pair of worlds
// Each change of world has its own passage, chosen by where the journey comes from and where it goes. The old world
// is drawn over the new one through a mask (and, for some passages, pieces of it lift off as particles):
//   墨点化花瓣 (→ peach): the old picture tears open from the membrane; pieces lift off as ink blots that open into
//                        petals and drift away on the wind
//   穿出水面 (reef →):    the camera rises through the water surface: the waterline sweeps down the frame
//   沉入海底 (→ reef):    the waterline climbs up the frame as the camera sinks under
//   沙粒升空成星 (→ void): grains of the old picture are drawn up into the sky and settle there as stars
//   墨色晕开 (→ ink):     the new world bleeds in like ink on wet paper, a darker edge where it spreads
//   冰霜蔓延 (→ ice):     a frost front of needle crystals
//   余烬燃尽 (→ forge, ironflower): the old picture burns away behind a thin ember edge, embers rising
//   潮水漫过 (→ tide):    a wave washes up the frame with a lace of foam
//   霓虹碎块 (→ cyber):   the old picture switches off block by block, rows slipping just before
//   吹散 (others):        the old picture blown outward from the membrane
export const TSTYLE = {
  blow: { m: 0, f: 1.0, name: '吹散' }, petal: { m: 1, f: 1.4, name: '化作花瓣' }, surface: { m: 2, f: 1.45, cam: 'dip', name: '穿出水面' },
  ascend: { m: 3, f: 1.55, name: '升空成星' }, dive: { m: 4, f: 1.35, cam: 'dip', name: '沉入海底' }, ink: { m: 5, f: 1.25, name: '墨色晕开' },
  frost: { m: 6, f: 1.2, name: '冰霜蔓延' }, ember: { m: 7, f: 1.25, name: '余烬燃尽' }, tide: { m: 8, f: 1.3, name: '潮水漫过' }, glitch: { m: 9, f: 0.9, name: '霓虹碎块' } };
export function transStyle(from, to) {
  let k = 'blow';
  if (from === 'reef' && to !== 'reef') k = 'surface';
  else if (to === 'reef') k = 'dive';
  else if (to === 'peach') k = 'petal';
  else if (to === 'void') k = 'ascend';
  else if (to === 'ink') k = 'ink';
  else if (to === 'ice') k = 'frost';
  else if (to === 'forge' || to === 'ironflower') k = 'ember';
  else if (to === 'tide') k = 'tide';
  else if (to === 'cyber') k = 'glitch';
  const s = { key: k, ...TSTYLE[k] };
  if (k === 'petal' && from === 'ink') s.name = '墨点化花瓣';
  if (k === 'ascend' && from === 'dune') s.name = '沙粒升空成星';
  return s;
}
const TRANS_FRAG = /* glsl */`uniform sampler2D tOld; uniform float uK, uAsp, uRmax, uT, uMode, uDur, uOldInk, uPx; uniform vec2 uC; varying vec2 vUv;
${NOISE_GLSL}
float E; vec2 CA;
float ease(float k) { return k < 0.5 ? 4.0 * k * k * k : 1.0 - pow(-2.0 * k + 2.0, 3.0) * 0.5; }
float frontR() { return E * (uRmax + 0.5) - 0.24; }
float nDir(vec2 dir) { return vnoise(dir * 1.9 + vec2(uT * 0.12, 3.0)) * 0.65 + vnoise(dir * 4.6 + 11.0 + uT * 0.2) * 0.35; }
vec3 oldAt(vec2 q) { return texture2D(tOld, clamp(q / vec2(uAsp, 1.0), 0.001, 0.999)).rgb; }
// when (in eased progress) the front reaches a point
float relOf(int m, vec2 q) {
  if (m == 3) { float yy = q.y + (vnoise(vec2(q.x * 4.0, uT * 0.2)) - 0.5) * 0.18; return (yy + 0.2) / 1.4; }
  vec2 d = q - CA; float r = length(d); float rr = r + (nDir(d / max(r, 1e-4)) - 0.5) * 0.3 * smoothstep(0.02, 0.45, r); return (rr + 0.24) / (uRmax + 0.5);
}
// how far a piece has travelled since it lifted off (smooth in where it started, so neighbours travel together)
vec2 dispOf(int m, vec2 q, float a, float lay) {
  float s = a * uDur; vec2 d = q - CA; vec2 dir = d / max(length(d), 1e-4);
  if (m == 1) { float f = 0.75 + 0.5 * vnoise(q * 3.0 + lay * 7.0) + 0.18 * lay;
    return (dir * 0.3 + vec2(0.42, 0.22)) * s * 0.2 * f + vec2(sin(s * 2.1 + q.y * 9.0 + lay * 2.0), cos(s * 1.7 + q.x * 7.0)) * 0.016 * min(s, 1.0); }
  if (m == 7) return vec2(sin(s * 2.4 + q.y * 11.0 + lay * 3.0) * 0.018 * min(s, 1.0), (0.05 + 0.02 * lay) * s * (0.8 + 0.4 * vnoise(q * 4.0)) + 0.018 * s * s) + dir * 0.015 * s;
  float hg = 0.16 + 0.6 * vnoise(q * 2.6 + lay * 5.0);
  return vec2(sin(s * 1.5 + q.x * 13.0) * 0.01 * min(s, 1.0), hg * (1.0 - exp(-s * 1.3)));
}
vec4 shape(int m, vec2 d, float cs, float s, float h2, float h3, float h4, vec3 oc) {
  if (m == 1) {
    float m1 = smoothstep(0.0, 0.55, s), sz = cs * (0.3 + 0.16 * h3);
    float th = h2 * 6.2832 + s * (1.0 + 1.6 * h4) * (h3 > 0.5 ? 1.0 : -1.0), c = cos(th), sn = sin(th);
    vec2 l = vec2(c * d.x - sn * d.y, sn * d.x + c * d.y) / sz; float aa = 1.5 * uPx / sz;
    if (dot(l, l) > 2.0) return vec4(0.0);
    vec2 lb = l * vec2(1.0, 1.9) * 1.5;                                                 // a small splash of wash, drawn out along its path, ragged
    float db = length(lb) * (0.75 + 0.55 * vnoise(lb * 2.2 + h4 * 50.0) + 0.2 * vnoise(lb * 6.0 + h2 * 30.0));
    float ab = smoothstep(0.8 + aa, 0.45 - aa, db) * 0.7;
    float fl = max(0.22, abs(cos(s * 2.6 + h2 * 9.0)));                                 // a petal turning over in the air
    vec2 pl = vec2(l.x, l.y / fl);
    float w = 0.46 * sqrt(max(0.0, 1.0 - pl.x * pl.x)) * (0.5 + 0.5 * smoothstep(-1.0, 0.6, pl.x));
    float ap = smoothstep(aa, -aa, abs(pl.y) - w) * smoothstep(0.13, 0.13 + 2.0 * aa, length(vec2(pl.x - 0.98, pl.y)));   // notched at the tip
    vec3 petal = mix(vec3(0.92, 0.6, 0.69), vec3(1.0, 0.87, 0.9), smoothstep(-0.9, 0.5, pl.x)) * (0.93 + 0.07 * h4) * (0.88 + 0.12 * fl);
    vec3 st = mix(oc, vec3(0.2, 0.2, 0.22), uOldInk * 0.6);
    return vec4(mix(st, petal, m1), 1.0) * mix(ab, ap, m1) * 0.95;
  }
  if (m == 7) {
    float sz = (1.0 + 1.4 * h3) * uPx * 1.6 * (1.0 - 0.4 * clamp(s / uDur, 0.0, 1.0)), dd = length(d) / sz;
    if (dd > 4.0) return vec4(0.0);
    vec3 col = mix(vec3(1.0, 0.72, 0.32), vec3(0.92, 0.3, 0.08), clamp(s / uDur * 1.3, 0.0, 1.0));
    return vec4(col, 1.0) * exp(-dd * dd) * (0.55 + 0.45 * sin(s * 17.0 + h2 * 30.0)) * 0.9;
  }
  float m3 = smoothstep(0.4, 1.8, s), sz = mix(1.9 + 1.7 * h3, 0.8 + 0.7 * h3, m3) * uPx, dd = length(d) / sz;
  if (dd > 9.0) return vec4(0.0);
  float tw = mix(0.75 + 0.25 * sin(s * 9.0 + h2 * 40.0), 0.6 + 0.4 * sin(s * (5.0 + 4.0 * h4) + h2 * 40.0), m3);   // a grain glints as it turns; a star twinkles
  float al = min(1.0, (exp(-dd * dd) + 0.22 * exp(-dd * dd / 9.0)) * tw);
  vec3 grain = min(vec3(1.0), oc * 1.6 + vec3(0.16, 0.11, 0.04));                      // sunlit sand: brighter than the dune it leaves
  return vec4(mix(grain, vec3(0.86, 0.91, 1.0), m3), 1.0) * al;
}
vec4 parts(int m, vec2 P) {
  vec4 acc = vec4(0.0);
  for (int L = 0; L < 3; L++) {
    float lay = float(L);
    float cs = m == 1 ? 0.078 - 0.016 * lay : m == 7 ? 0.04 - 0.006 * lay : 0.024 - 0.0045 * lay;
    float prob = m == 1 ? 0.28 : m == 7 ? 0.3 : 0.45;
    vec2 q = P;                                                                          // where did a piece now at P start?
    for (int it = 0; it < 3; it++) { float ag = max(0.0, E - relOf(m, q)); q = P - dispOf(m, q, ag, lay); }
    vec2 base = floor(q / cs);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 cid = base + vec2(float(i), float(j)), sv = cid + lay * vec2(57.0, 113.0);
      float h1 = hash(sv), h2 = hash(sv + 17.3), h3 = hash(sv + 41.1), h4 = hash(sv + 73.7);
      if (h1 > prob) continue;
      vec2 cc = (cid + 0.5 + (vec2(h2, h3) - 0.5) * 0.7) * cs;
      if (length(cc - CA) < 0.12) continue;                                              // the membrane itself never comes apart
      float ag = E - relOf(m, cc); if (ag <= 0.0) continue;
      vec2 pos = cc + dispOf(m, cc, ag, lay);
      vec4 pc = shape(m, P - pos, cs, ag * uDur, h2, h3, h4, oldAt(cc));
      pc *= smoothstep(0.0, 0.02, ag) * (1.0 - smoothstep(0.84, 1.0, uK)) * smoothstep(0.05, 0.16, length(pos - CA));
      acc = pc + acc * (1.0 - pc.a);
    }
  }
  return acc;
}
void main() {
  E = ease(uK); CA = uC * vec2(uAsp, 1.0);
  int m = int(uMode + 0.5);
  vec2 P = vUv * vec2(uAsp, 1.0), da = P - CA; float r = length(da); vec2 dir = da / max(r, 1e-4);
  float a = 1.0, front = frontR(); vec2 uvo = vUv; vec4 rim = vec4(0.0); vec3 tint = vec3(1.0); float darken = 0.0; vec3 dcol = vec3(0.0);
  if (m == 0) {                                                                          // 吹散
    float bell = sin(3.14159 * uK);
    float n = fbm(dir * 1.7 + vec2(uT * 0.12, 3.0 - uT * 0.05)) * 0.7 + fbm(dir * 4.3 + 11.0 + uT * 0.2) * 0.3;
    float rr = r + (n - 0.5) * 0.4 * (0.3 + 0.7 * bell) + (vnoise(P * 120.0) - 0.5) * 0.03;
    a = smoothstep(front - 0.004, front + 0.026, rr);
    float push = exp(-pow((rr - front) / 0.08, 2.0)) * 0.014 * bell; uvo = vUv - dir / vec2(uAsp, 1.0) * push;
  } else if (m == 1 || m == 7) {                                                         // 化作花瓣 / 余烬燃尽: a torn edge, pieces lifting off it
    float rr = r + (nDir(dir) - 0.5) * 0.3 * smoothstep(0.02, 0.45, r) + (vnoise(P * 70.0) - 0.5) * 0.012;
    if (m == 1) { a = smoothstep(front - 0.004, front + 0.03, rr);
      darken = exp(-pow((rr - front - 0.03) / 0.028, 2.0)) * (0.1 + 0.3 * uOldInk); dcol = vec3(0.08, 0.08, 0.1); }
    else { rr += (fbm3(P * 9.0) - 0.5) * 0.05; a = smoothstep(front - 0.003, front + 0.006, rr);
      darken = exp(-pow((rr - front - 0.02) / 0.025, 2.0)) * 0.85; dcol = vec3(0.03, 0.015, 0.01);   // charred just beyond the edge
      float g = exp(-pow((rr - front - 0.002) / 0.0045, 2.0)) * (0.55 + 0.45 * vnoise(P * 50.0 + uT * 3.0)) * 0.85;
      rim = vec4(vec3(1.0, 0.5, 0.15) * g, g); }
  } else if (m == 2 || m == 4 || m == 8) {                                               // a water line crossing the frame
    float wave = m == 8 ? 0.024 * sin(P.x * 7.0 + uT * 1.6) + 0.012 * sin(P.x * 17.0 - uT * 2.3)
                        : 0.01 * sin(P.x * 16.0 + uT * 2.6) + 0.006 * sin(P.x * 37.0 - uT * 3.9) + (vnoise(vec2(P.x * 6.0, uT * 0.8)) - 0.5) * 0.02;
    float yw = (m == 2 ? 1.12 - E * 1.3 : -0.15 + E * 1.32) + wave, dy = vUv.y - yw;
    if (m == 2) {                                                                        // rising out: the old (under water) world below the line
      a = smoothstep(0.003, -0.003, dy);
      float under = exp(min(dy, 0.0) / 0.05);
      uvo.y += 0.01 * under * sin(P.x * 30.0 + uT * 4.0);                                // refracted just under the surface
      tint = vec3(1.0) + vec3(0.18, 0.24, 0.26) * exp(min(dy, 0.0) / 0.03);              // the underside of the surface catching light
    } else {                                                                             // sinking in / a wave: the new world below the line
      a = smoothstep(-0.003, 0.003, dy);
      if (m == 8) { float band = exp(min(dy, 0.0) / 0.02) * step(dy, 0.0);
        float lace = smoothstep(0.52, 0.72, fbm3(vec2(P.x * 22.0, vUv.y * 40.0) + uT * 0.6)) * band * 0.55;
        rim = vec4(vec3(0.92, 0.96, 1.0) * lace, lace); }
    }
    float ln = exp(-pow(dy / 0.0025, 2.0)) * (m == 8 ? 0.45 : 0.5);
    vec3 lc = m == 8 ? vec3(0.92, 0.96, 1.0) : vec3(0.82, 0.94, 1.0) * 0.75;
    rim = vec4(lc * ln, ln) + rim * (1.0 - ln);
  } else if (m == 3) {                                                                   // 升空成星: the front climbs from the bottom
    float yy = vUv.y + (vnoise(vec2(P.x * 4.0, uT * 0.2)) - 0.5) * 0.18 + (vnoise(P * 30.0) - 0.5) * 0.02, yF = E * 1.4 - 0.2;
    a = smoothstep(yF - 0.004, yF + 0.02, yy);
    tint = vec3(1.0 + 0.25 * exp(-pow((yy - yF - 0.02) / 0.02, 2.0)));
  } else if (m == 5) {                                                                   // 墨色晕开
    float rr = r + (fbm3(dir * 2.0 + uT * 0.08) - 0.5) * 0.35 * smoothstep(0.02, 0.45, r) + (fbm3(P * 14.0) - 0.5) * 0.06 + (vnoise(P * 60.0) - 0.5) * 0.015;
    a = smoothstep(front - 0.002, front + 0.012 + 0.01 * vnoise(P * 140.0), rr);          // a fibrous edge, like paper taking up the water
    float e = exp(-pow((rr - front + 0.005) / 0.006, 2.0)) * 0.42 + smoothstep(front - 0.07, front, rr) * step(rr, front) * 0.1;   // pigment gathers at the wet edge
    rim = vec4(vec3(0.12, 0.12, 0.14) * e, e);
  } else if (m == 6) {                                                                   // 冰霜蔓延
    // ice ferns: ridged noise in the plane of the picture, so the front grows along branching veins
    float f1 = 1.0 - abs(vnoise(P * 6.0 + 3.0) * 2.0 - 1.0), f2 = 1.0 - abs(vnoise(P * 17.0 + 7.0) * 2.0 - 1.0), f3 = 1.0 - abs(vnoise(P * 45.0 + 1.0) * 2.0 - 1.0);
    float rr = r - (0.075 * f1 * f1 * f1 * f1 + 0.035 * f2 * f2 * f2 * f2 + 0.012 * f3 * f3) * smoothstep(0.02, 0.3, r);
    a = smoothstep(front - 0.003, front + 0.012, rr);
    float band = smoothstep(front + 0.06, front, rr) * a;
    float cry = 1.0 - abs(vnoise(P * 70.0) * 2.0 - 1.0); cry = cry * cry; cry = cry * cry * cry;
    float f = band * (0.16 + 0.42 * cry);
    rim = vec4(vec3(0.88, 0.96, 1.0) * f, f);
    tint = mix(vec3(1.0), vec3(0.85, 0.97, 1.12), band);
  } else {                                                                               // 霓虹碎块
    vec2 big = floor(P / 0.08); float bs = hash(big + 3.1) > 0.55 ? 0.04 : 0.08;
    vec2 bid = floor(P / bs), bc = (bid + 0.5) * bs; float hb = hash(bid * 1.37 + bs * 100.0);
    float rel = (length(bc - CA) + 0.24 + (hb - 0.5) * 0.35) / (uRmax + 0.5), ag = E - rel;
    a = 1.0 - step(0.0, ag);
    float pre = clamp(1.0 - (rel - E) / 0.08, 0.0, 1.0) * (1.0 - step(0.0, ag));
    uvo.x += (hash(vec2(floor(vUv.y * 90.0), floor(uT * 8.0))) - 0.5) * 0.02 * pre * pre;
    vec2 lp = fract(P / bs); float ed = min(min(lp.x, 1.0 - lp.x), min(lp.y, 1.0 - lp.y)) * bs;
    float e = (1.0 - smoothstep(0.0, uPx * 1.5, ed)) * exp(-max(ag, 0.0) * 25.0) * step(0.0, ag) * 0.45;
    rim = vec4(vec3(0.4, 1.0, 0.9) * e, e);
  }
  vec3 c = texture2D(tOld, clamp(uvo, 0.0, 1.0)).rgb * tint;
  c = mix(c, c * 0.25 + dcol, darken);
  vec4 o = vec4(c * a, a);
  o = rim + o * (1.0 - rim.a);
  if (m == 1 || m == 3 || m == 7) { vec4 pp = parts(m, P); o = pp + o * (1.0 - pp.a); }
  gl_FragColor = o; }`;

// ------------------------------------------------------------------ surfaces
const SURFACE_FRAG = /* glsl */`
uniform float uStyle, uTime, uTrail, uEnergy, uValence, uLayer, uAlpha, uBeat, uLobe; uniform sampler2D uJN;
// baked jade noise: r = 5-octave, g/b/a = 3-octave fields, 16 lattice units per tile (see Stage.jadeNoise)
vec4 jn(vec2 p) { return texture2D(uJN, p / 16.0); }
uniform vec3 uColA, uColB, uColC, uFogColor, uCam, uMoonDir, uLight;
uniform vec2 uFog;
uniform vec4 uLampM[4], uHitL; uniform vec3 uHitC;
uniform float uPulse[4]; uniform float uHalfW;
varying float vH, vEnv, vAge, vV, vT; varying vec2 vLoc;
varying vec3 vWorld, vNrm;
${NOISE_GLSL}
${BB_GLSL}
// harmonic tension (audio.js roughnessCurve) per frame, read at the row's own time so the trail keeps its history.
// Every style draws its contour lines from vH; here vH is the field height plus a crinkle that grows with tension,
// so consonance draws smooth round contours and dissonance jagged, creased ones — the round/angular correspondence
// found for smooth vs harsh sounds (Köhler's bouba/kiki; Adeli, Rouat & Molotchnikoff 2014 for timbre and shape).
// Only the drawn lines change: the surface itself (normals, lighting, height) stays the computed membrane.
uniform sampler2D uTens; uniform float uTensOn, uTensA, uTensK, uFrames, uFps;
float rawH() { return vH; }
float vHt, gTens;
#define vH vHt
// what a glossy surface mirrors: a large soft key light (the window the key light comes through), a long thin strip
// light behind-opposite (rim), a faint glow along the horizon and the dark room; roughness widens their edges.
// Reflections of real light sources, not a painted highlight, are what make a lacquer or metal surface read as real.
vec3 envLight(vec3 R, float rough, vec3 tint) {
  vec3 L = normalize(uLight), up = abs(L.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 T1 = normalize(cross(L, up)), T2 = cross(T1, L);
  float a = dot(R, L), key = 0.0, strip = 0.0, sw = rough * 1.6 + 0.015;
  if (a > 0.05) { vec2 q = vec2(dot(R, T1), dot(R, T2)) / a;
    key = (1.0 - smoothstep(0.42, 0.42 + sw, abs(q.x))) * (1.0 - smoothstep(0.26, 0.26 + sw, abs(q.y)));
    key *= 0.8 + 0.2 * smoothstep(0.0, 0.3, abs(q.x - 0.14));  }                                         // the frame bar of the box
  vec3 Lr = normalize(vec3(-L.x, 0.3, -L.z)), S1 = normalize(cross(Lr, vec3(0.0, 1.0, 0.0))), S2 = cross(S1, Lr);
  float b = dot(R, Lr);
  if (b > 0.05) { vec2 q = vec2(dot(R, S1), dot(R, S2)) / b;
    strip = (1.0 - smoothstep(1.6, 1.6 + 2.0 * sw, abs(q.x))) * (1.0 - smoothstep(0.035, 0.035 + sw, abs(q.y))); }
  float hor = exp(-abs(R.y - 0.02) * mix(18.0, 4.0, rough)), sky = smoothstep(-0.1, 1.0, R.y);
  return tint * (key * 2.4 + strip * 1.3) + mix(uFogColor, tint, 0.35) * (hor * 0.22 + sky * 0.05);
}
void main() {
  {
    float te = 0.0;
    if (uTensOn > 0.5) { float x = clamp(vT * uFps, 0.0, uFrames - 1.0); int i0 = int(x); te = texelFetch(uTens, ivec2(i0 % 64, i0 / 64), 0).r; }
    // the crinkle moves each contour sideways by a bounded distance (value offset = distance × |∇h|), so a line
    // stays one line with a creased edge instead of breaking into islands where the field is nearly flat
    float h0 = rawH(), gh = length(vec2(dFdx(h0), dFdy(h0))), gl = length(vec2(length(dFdx(vLoc)), length(dFdy(vLoc)))) * 0.7071;
    vec2 q = vLoc * uTensK + vec2(vT * 0.23, -vT * 0.17);
    float r1 = 1.0 - abs(2.0 * vnoise(q) - 1.0), r2 = 1.0 - abs(2.0 * vnoise(q * 2.6 + 11.0) - 1.0);
    float dh = te * te * uTensA * ((r1 - 0.5) + 0.45 * (r2 - 0.5)) * gh / max(gl, 1e-5);
    vHt = h0 + clamp(dh, -0.35 * vEnv, 0.35 * vEnv); gTens = te;
  }
  // (rows ahead of the playhead are collapsed in the vertex shader: no discard here, so the GPU keeps its early depth test)
  float fade = exp(-max(vAge, 0.0) / uTrail);
  vec3 cr = cross(dFdx(vWorld), dFdy(vWorld));
  vec3 N = dot(vNrm, vNrm) > 0.25 ? normalize(vNrm) : (dot(cr, cr) > 1e-20 ? normalize(cr) : vec3(0.0, 1.0, 0.0));   // smooth normal from the field; facets only as a fallback
  vec3 V = normalize(uCam - vWorld + vec3(0.0, 1e-6, 0.0));
  if (dot(N, V) < 0.0) N = -N;
  float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
  float edge = 1.0 - smoothstep(0.86, 1.0, abs(vV));
  float pulse = 0.0;
  for (int i = 0; i < 4; i++) { float a = uTime - uPulse[i]; if (a > 0.0 && a < 4.0) { float x = vAge - a * 2.2; pulse += exp(-x * x / 0.02) * exp(-a * 1.2); } }
  vec3 col; float alpha;
  vec3 L = normalize(uLight);
  float diff = 0.55 + 0.45 * max(dot(N, L), 0.0);
  float gAA = clamp(1.0 - 1.4 * length(fwidth(N)), 0.25, 1.0);   // specular anti-aliasing: where the normal turns faster than a pixel, a sharp highlight would only sparkle
  float spec = pow(max(dot(N, normalize(L + V)), 0.0), 90.0) * gAA;
  if (uStyle < 0.5) {                       // silver: turned metal under a measuring dial; iso-lines of the field, light on the crests
    float onHead = 1.0 - step(0.02, vAge);
    float hv = vH * 9.0, hv2 = vH * 36.0;
    float iso = abs(fract(hv + 0.5) - 0.5) / max(fwidth(hv), 1e-4), iso2 = abs(fract(hv2 + 0.5) - 0.5) / max(fwidth(hv2), 1e-4);
    float live = smoothstep(0.02, 0.12, vEnv);
    float line = (1.0 - smoothstep(0.0, 1.2, iso)) * live, fine = (1.0 - smoothstep(0.0, 1.0, iso2)) * live * smoothstep(0.08, 0.3, vEnv) * 0.35;
    // turned (lathe) finish: concentric grooves give an anisotropic highlight that runs radially across the head
    vec2 rd = length(vLoc) > 1e-4 ? normalize(vLoc) : vec2(1.0, 0.0);
    vec3 Tg = normalize(cross(N, vec3(rd.x, 0.0, rd.y)) + 1e-5);
    vec3 Hh = normalize(L + V); float th = dot(Tg, Hh);
    float aniso = pow(sqrt(max(1.0 - th * th, 0.0)), 140.0) * (0.75 + 0.25 * sin(length(vLoc) * 260.0)) * onHead;
    // the dial: 120 minor and 24 major ticks round the rim, a degree ring, dashed range circles and a faint crosshair
    float rr = abs(vV) / 0.9, ang = atan(vLoc.y, vLoc.x + 1e-5), aw = fwidth(rr) * 1.2 + 1e-4;
    float tk = fract(ang * 19.0986 + 0.5) - 0.5, tkw = fwidth(ang * 19.0986) * 1.2 + 1e-4;
    float minor = (1.0 - smoothstep(0.0, tkw, abs(tk))) * step(0.955, rr) * step(rr, 0.985);
    float tk5 = fract(ang * 3.8197 + 0.5) - 0.5, tkw5 = fwidth(ang * 3.8197) * 1.2 + 1e-4;
    float major = (1.0 - smoothstep(0.0, tkw5 * 1.5, abs(tk5))) * step(0.915, rr) * step(rr, 0.985);
    float ringL = (1.0 - smoothstep(0.0, aw, abs(rr - 0.95))) + 0.6 * (1.0 - smoothstep(0.0, aw, abs(rr - 0.99)));
    float dash = step(0.5, fract(ang * 9.549 * 2.0));
    float range = 0.0; for (int i = 1; i < 4; i++) range += (1.0 - smoothstep(0.0, aw, abs(rr - 0.25 * float(i)))) * dash;
    float cross_ = (1.0 - smoothstep(0.0, aw * 1.5, abs(vLoc.x) / max(length(vLoc), 1e-3) * rr)) + (1.0 - smoothstep(0.0, aw * 1.5, abs(vLoc.y) / max(length(vLoc), 1e-3) * rr));
    float dial = (minor * 0.5 + major + ringL * 0.7 + range * 0.22 + cross_ * step(0.06, rr) * step(rr, 0.9) * 0.12) * onHead;
    col = uColA * (0.015 + 0.13 * fres) * diff + uColA * (line + fine) * (0.10 + 0.7 * min(vEnv * 1.6, 1.2)) * diff;   /* lit by the amplitude, not the phase: |h| pumped the whole head twice per cycle */
    col += mix(uColB, uColA, 0.5) * dial * (0.55 + 0.35 * uBeat) + uColA * aniso * 0.22;
    vec3 Fm = mix(uColA * 0.55, vec3(1.0), pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0));               // metal: tinted, whiter at grazing angles
    vec3 mir = envLight(reflect(-V, N), 0.05 + 0.3 * smoothstep(0.1, 0.5, vEnv), uColC) * Fm * 0.22 * onHead;
    col += mir; float mirA = dot(mir, vec3(0.3333));
    col += uColC * pulse * 0.35 + uColC * spec * 0.2;
    col *= uAlpha;
    alpha = (0.04 + 0.42 * (line + fine) + 0.18 * fres + pulse * 0.3 + dial * 0.7 + aniso * 0.12 + mirA * 0.8) * fade * edge;
  } else if (uStyle < 1.5) {                // ink: wash that bleeds and fades with age
    float n = fbm(vWorld.xz * 0.45 + vec2(vT * 0.07, 0.0));
    float wash = clamp(0.16 + abs(vH) * 2.2 + vEnv * 0.7, 0.0, 1.0);      // a pale wash even where the sheet is still, so the membrane is always there
    // the wash bleeds as it ages, but its edge stays the edge of ink on paper: crisp, frayed by the fibres, never a soft blur
    float blur = 1.0 + min(max(vAge, 0.0), 12.0) * 0.06, fib = (vnoise(vWorld.xz * 6.0) - 0.5) * 0.12;
    float bleed = smoothstep(0.3, 0.3 + 0.1 * blur, wash + (n - 0.5) * 0.55 * blur + fib);
    vec3 ink = mix(uColB, uColA, clamp(wash * 1.25, 0.0, 1.0));
    ink = mix(ink, uColC, 0.18 * smoothstep(0.55, 1.0, uValence) * wash);
    col = ink * (0.85 + 0.15 * diff);
    alpha = bleed * 0.62 * fade * edge * (1.0 - 0.35 * smoothstep(0.0, 1.0, vAge / uTrail));
  } else if (uStyle < 2.5) {                // glass: thin-film iridescence, fresnel, sharp highlights
    vec3 irid = 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + fres * 1.3 + vH * 1.6 + uLayer * 0.21));
    vec3 base = mix(uColA, uColB, clamp(uValence * 0.8 + vH * 0.4, 0.0, 1.0));
    float fr5 = fres * fres;
    float Fg = 0.04 + 0.96 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);                                // glass, n ≈ 1.5
    vec3 refl = envLight(reflect(-V, N), 0.01, uColC) * Fg * (1.0 - 0.3 * uLayer);
    col = (base * (0.05 + 0.22 * abs(vH)) * diff + irid * 0.24 * fr5 + uColC * spec * 0.5 + refl * 0.9 + uColC * pulse * 0.25) * uAlpha;
    alpha = (0.03 + 0.22 * fr5 + spec * 0.3 + dot(refl, vec3(0.3333)) * 0.6 + pulse * 0.25) * fade * edge * (1.0 - uLayer * 0.25);
    // harmonic tension as photoelastic stress fringes: glass under strain between crossed polarisers shows isochromatic
    // bands, fringe order ∝ strain, coloured in the Michel-Lévy sequence. Consonance: clear glass; tension: fringes
    float Nf = abs(vH) * 6.0, isoF = abs(fract(Nf + 0.5) - 0.5) / max(fwidth(Nf), 1e-4);
    float kF = smoothstep(0.25, 0.8, gTens) * smoothstep(0.04, 0.2, vEnv) * (1.0 - uLayer * 0.5);
    float bandF = (1.0 - smoothstep(0.0, 1.6, isoF)) * kF;
    vec3 ml = 0.5 + 0.5 * cos(6.2831 * (Nf * 0.5 + vec3(0.0, 0.2, 0.45)));
    col += ml * uColA * bandF * 0.75 * uAlpha; alpha += bandF * 0.3 * fade * edge;
  } else if (uStyle < 3.5) {                // white jade inlaid with gold (金镶玉): a polished stone you see a little way into, gold leaf on
                                            // the nodal lines, fine gold contours of the field and a gold-traced rim band
    vec3 H = normalize(L + V); float nh = max(dot(N, H), 0.0), ndl = dot(N, L), nv = clamp(dot(N, V), 0.0, 1.0);
    float onHead = 1.0 - step(0.02, vAge);
    // cloudy inclusions at three depths, displaced by the view (parallax): the stone reads as translucent, not painted
    vec2 off = V.xz / max(nv, 0.3) * 0.35;
    bool sat = uLobe > 0.5;   // a satellite plate (mostly under the head): the same stone, without the fine work the eye cannot find there
    float fine = sat ? 0.0 : 1.0 - smoothstep(0.8, 2.5, vAge);   // the finest detail lives on the head and fades along the trail (computed only where it shows) (mostly under the head): the same stone, without the fine work the eye cannot find there
    float cloud = sat ? jn(vLoc * 0.32 + 2.0).g : 0.5 * jn(vLoc * 0.32 + 2.0).r + 0.3 * jn((vLoc - off) * 0.32 + 11.0).g + 0.2 * jn((vLoc - 2.2 * off) * 0.18 + 23.0).b;
    // real jade is a translucent aggregate: light enters, scatters among the fibres and comes back out tinted by the
    // path it took. Thin and grazing paths stay milky; deep ones turn celadon (Beer–Lambert along the view path).
    // Fibrous 'cotton' clouds float inside at different depths. The lustre is waxy (油脂光泽): broad and soft.
    vec3 milk = vec3(0.86, 0.91, 0.76), deep = vec3(0.13, 0.33, 0.2);
    float mott = fine > 0.01 ? mix(0.5, jn(vLoc * 1.1 - off * 1.4 + 31.0).a, fine) : 0.5;                                    // mid-scale mottling a little below the surface
    float path = (0.25 + 1.5 * cloud + 0.5 * mott) / max(nv, 0.22), tint = 1.0 - exp(-0.85 * path);
    vec3 jade = mix(milk, deep, tint * 0.92);
    float cotton = smoothstep(0.52, 0.8, cloud) * (fine > 0.01 ? 0.8 + fine * (0.4 * jn(vLoc * 1.3 + 5.0 - off * 2.0).b - 0.2) : 0.8);          // white fibre clouds inside
    jade = mix(jade, vec3(0.95, 0.96, 0.9), cotton * 0.5);
    float vein = fine < 0.01 ? 0.0 : fine * (1.0 - smoothstep(0.0, 0.035, abs(jn(vLoc * 0.6 + vec2(17.0, 3.0) - off * 0.8).a - 0.5))) * smoothstep(0.3, 0.7, jn(vLoc * 0.25 + 41.0).g);
    jade = mix(jade, deep * 0.75, vein * 0.45);                                                      // fine fibrous veins (筋) deeper in the stone
    float wrap = clamp((ndl + 0.9) / 1.9, 0.0, 1.0);                                                   // scattering inside softens the folds
    vec3 sss = mix(milk, vec3(1.0, 0.82, 0.55), 0.35) * (0.07 + 0.16 * pow(1.0 - nv, 2.0)) * (0.55 + 0.45 * (1.0 - tint));   // light glowing back out of the stone, warm from the lanterns
    vec3 body = (jade * (0.05 + 0.26 * wrap) + sss * 0.8) * (sat ? 0.5 : 1.0);   // the instrument rings stay quieter than the head
    float Fj = 0.05 + 0.95 * pow(1.0 - nv, 5.0);                                                     // polished jade, n ≈ 1.62
    vec2 op = sat ? vec2(0.0) : vec2(vnoise(vLoc * 7.0), vnoise(vLoc * 7.0 + 7.3)) - 0.5;                               // hand polish is never optically flat
    vec3 Np = normalize(N + 0.018 * (op.x * normalize(cross(N, vec3(0.0, 0.0, 1.0)) + 1e-5) + op.y * normalize(cross(N, vec3(1.0, 0.0, 0.0)) + 1e-5)));
    vec3 refl = envLight(reflect(-V, Np), 0.12 + 0.2 * smoothstep(0.1, 0.5, vEnv), vec3(0.92, 0.96, 1.0)) * Fj * 0.8;
    float scr = sat ? 0.0 : smoothstep(0.82, 1.0, vnoise(vec2(dot(vLoc, vec2(0.8, 0.6)) * 70.0, dot(vLoc, vec2(-0.6, 0.8)) * 1.2)));   // fine polishing scratches, seen only in the highlight
    float sheen = (pow(nh, 110.0) * 0.12 * gAA + pow(nh, 18.0) * 0.045) * (1.0 + 0.6 * scr * onHead);   // waxy: a broad soft gleam, never a pin-point
    // gold leaf: raised inlay along the nodal lines; each leaf flake tilts a little, so it sparkles as the view moves
    float rel = abs(vH) / (vEnv + 1e-4), lit = smoothstep(0.02, 0.18, vEnv);
    // only near a real crossing: when the dominant mode passes through zero, h/env is small over the whole head at once,
    // and a test by value alone gilded the entire sheet for a frame (a large-area flash, twice per cycle)
    lit *= 1.0 - smoothstep(6.0, 14.0, rel / max(fwidth(rel), 1e-4));
    float nodal = (1.0 - smoothstep(0.015, 0.055, rel)) * lit * (0.45 + 0.55 * onHead);
    float bevel = (1.0 - smoothstep(0.0, 0.02, abs(rel - 0.045))) * lit * onHead;
    vec2 fl = floor(vLoc * 16.0); vec3 tilt = normalize(N + 0.35 * (vec3(hash(fl), 0.5, hash(fl + 3.7)) - 0.5));
    float flake = sat ? 0.0 : pow(max(dot(tilt, H), 0.0), 60.0) * (0.3 + 0.5 * hash(fl + 9.1)) * gAA;
    vec3 goldLeaf = uColB * (0.4 + 0.5 * max(ndl, 0.0) + 0.5 * pow(nh, 14.0)) + uColC * flake * 0.8;
    float hv = vH * 7.0, iso = abs(fract(hv + 0.5) - 0.5) / max(fwidth(hv), 1e-4);
    float contour = (1.0 - smoothstep(0.0, 1.0, iso)) * smoothstep(0.06, 0.3, vEnv) * 0.4;
    // the rim: two gold fillets with a row of cloud scrolls (云纹) between them
    float rr = abs(vV) / 0.9, ang = atan(vLoc.y, vLoc.x + 1e-5), aw = fwidth(rr) * 1.5 + 1e-4;
    float fillet = (1.0 - smoothstep(0.0, 0.004 + aw, abs(rr - 0.915))) + (1.0 - smoothstep(0.0, 0.004 + aw, abs(rr - 0.975)));
    float sc = fract(ang * 9.549), scroll = (1.0 - smoothstep(0.0, 0.006 + aw, abs(length(vec2((sc - 0.5) * 0.099, rr - 0.945)) - 0.018))) * step(0.9, rr) * step(rr, 0.99);
    float trace = (fillet + scroll * 0.8) * (1.0 - 0.6 * smoothstep(0.86, 1.0, abs(vV))) * onHead;
    float gm = clamp(nodal * 1.25 + contour + trace * 0.7, 0.0, 1.5), gk = 1.0 - 0.75 * min(gm, 1.0);
    vec3 goldRefl = sat ? uColB * 0.12 : envLight(reflect(-V, N), 0.18, uColB) * uColB * 0.55;
    col = body * gk + refl * 0.75 * gk + vec3(0.92, 0.96, 1.0) * sheen * 0.5
        + (goldLeaf + goldRefl) * gm + uColC * bevel * 0.5 * (0.4 + pow(nh, 8.0)) + uColC * pulse * 0.3;
    // sky lanterns close by light the jade and glint in the gold: warm, falling off as 1/d², each with its own highlight
    for (int i = 0; i < 4; i++) { if (sat) break; vec3 Lv = uLampM[i].xyz - vWorld; float d2 = dot(Lv, Lv), E = uLampM[i].w * 3.0 / (1.0 + d2);
      if (E < 1e-4) continue; vec3 Ll = Lv * inversesqrt(d2 + 1e-6), Hl = normalize(Ll + V); float nl = max(dot(N, Ll) * 0.6 + 0.4, 0.0);
      col += vec3(1.0, 0.6, 0.28) * E * (jade * nl * 0.14 * gk + pow(max(dot(N, Hl), 0.0), 160.0) * 1.2 * gAA + uColB * gm * pow(max(dot(N, Hl), 0.0), 20.0) * 0.8); }
    col *= 0.3 + 0.7 * exp(-max(vAge, 0.0) / 3.0);          // the field carved behind sinks into the night, the live head stays lit
    col = min(col, vec3(1.1));
    alpha = 0.95 * fade * edge * (0.3 + 0.7 * exp(-max(vAge, 0.0) / 6.0));   // and thins, so the cloud sea shows through it
  } else if (uStyle > 4.5 && uStyle < 5.5) {   // 霓虹深井: black wet chrome; the field is drawn as crisp contour lines (a survey of the
                                            // membrane's real height), the nodal lines as one red hairline, a segmented rim
    float onHead = 1.0 - step(0.02, vAge), nv = clamp(dot(N, V), 0.0, 1.0);
    float live = smoothstep(0.015, 0.1, vEnv);
    // the survey is drawn on the vibration's amplitude map (log-spaced contours of the envelope), steady from frame to
    // frame; the instantaneous height adds a fainter moving set. Contours of the height alone came and went twice per
    // cycle of the slow modes (1–8 Hz) over the whole head: a large area flashing (photosensitivity, WCAG 2.3.1)
    float he = log(max(vEnv, 1e-3)) * 3.0, isoE = abs(fract(he + 0.5) - 0.5) / max(fwidth(he), 1e-4);
    float hv = vH * 6.0, iso = abs(fract(hv + 0.5) - 0.5) / max(fwidth(hv), 1e-4);
    float major = ((1.0 - smoothstep(0.0, 1.1, isoE)) + 0.3 * (1.0 - smoothstep(0.0, 1.1, iso))) * live;
    float sg = vH / (vEnv + 1e-4), nodal = (1.0 - smoothstep(0.0, 1.3, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);
    float k = exp(-max(vAge, 0.0) / 2.2);                                                              // the carved field behind cools from acid to teal, and dims (the road behind stays calm)
    vec3 lc = mix(uColB, uColA, k), red = vec3(1.0, 0.1, 0.07);
    col = vec3(0.006, 0.007, 0.008) * diff + lc * major * (0.45 + 0.9 * min(vEnv * 1.6, 1.0)) * (0.1 + 0.9 * k);
    col += red * nodal * (0.9 + 0.5 * uBeat) * k * k;
    if (onHead > 0.5) {                     // the live head only: the fine work (the trail behind skips it entirely)
      float hv2 = vH * 24.0, iso2 = abs(fract(hv2 + 0.5) - 0.5) / max(fwidth(hv2), 1e-4);
      float minor = (1.0 - smoothstep(0.0, 0.9, iso2)) * live * smoothstep(0.06, 0.25, vEnv) * 0.2;
      float rr = abs(vV) / 0.9, ang = atan(vLoc.y, vLoc.x + 1e-5), aw = fwidth(rr) * 1.2 + 1e-4;
      float seg = step(0.3, fract(ang * 7.6394));                                                      // 48 rim segments
      float rim = (1.0 - smoothstep(0.0, aw, abs(rr - 0.955) - 0.007)) * seg + 0.6 * (1.0 - smoothstep(0.0, aw, abs(rr - 0.99)));
      vec2 gq = vLoc / 0.5; vec2 gw = fwidth(gq) * 1.2 + 1e-4;
      float grid = max(1.0 - smoothstep(0.0, gw.x, abs(fract(gq.x + 0.5) - 0.5)), 1.0 - smoothstep(0.0, gw.y, abs(fract(gq.y + 0.5) - 0.5))) * step(rr, 0.93);
      float Fm = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
      vec3 refl = envLight(reflect(-V, N), 0.012, uColB * 0.6 + uColC * 0.4) * (0.2 + 0.8 * Fm);   /* crisp-edged, dim: a soft bright reflection would veil the lines */
      col += refl * 0.1 + uColC * pow(max(dot(N, normalize(L + V)), 0.0), 900.0) * gAA * 0.25;      /* a pin-point glint, never a soft blob */
      col += lc * minor * 0.6 + uColA * rim * 0.8 + uColB * grid * 0.07 + uColA * pulse * 0.3;
    }
    alpha = (0.9 + 0.1 * major) * fade * edge;
  } else if (uStyle > 5.5 && uStyle < 6.5) {   // 熔炉: liquid metal under a cooling crust. Heat is made by the motion (the power a
                                            // vibrating sheet dissipates grows with the square of its amplitude) and the carved field
                                            // behind cools by Newton's law; every colour is the blackbody colour of its temperature
    float onHead = 1.0 - step(0.02, vAge), nv = clamp(dot(N, V), 0.0, 1.0), age = max(vAge, 0.0);
    float amp = clamp(vEnv * 1.35 + abs(vH) * 0.45, 0.0, 1.3);
    float sg = vH / (vEnv + 1e-4), seam = (1.0 - smoothstep(0.0, 1.4, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);   // the nodal line never moves: it is where the crust freezes first
    float Tk = 650.0 + 2000.0 * amp * amp * exp(-age / 2.4);                                            // kelvin
    vec2 c1 = cells(vWorld.xz * 2.2 + vec2(0.0, uTime * 0.05)), c2 = Tk > 1150.0 ? cells(vWorld.xz * 7.0 + 3.1) : vec2(0.0, 1.0);   /* fine cracks only where it is hot enough to show them */
    float e1 = c1.y - c1.x, e2 = c2.y - c2.x;
    float w1 = 0.012 + 0.06 * smoothstep(1000.0, 2500.0, Tk), w2 = 0.012 + 0.035 * smoothstep(1500.0, 2600.0, Tk);   // the hotter, the wider the plates part
    float crack = 1.0 - smoothstep(w1, w1 + fwidth(e1) * 1.3, e1);
    float fineC = (1.0 - smoothstep(w2, w2 + fwidth(e2) * 1.3, e2)) * smoothstep(1200.0, 2000.0, Tk) * 0.7;
    float melt = smoothstep(2350.0, 2800.0, Tk);                                                      // hot enough and the crust is gone
    float open = clamp(max(max(crack, fineC), melt), 0.0, 1.0) * (1.0 - seam);
    float mid = clamp(1.0 - e1 / max(w1, 1e-3), 0.0, 1.0);                                            // a crack is hottest in its middle; a skin forms toward its lips
    float rope = vH * 16.0 + fbm3(vLoc * 0.9) * 1.4, rw = fwidth(rope) + 1e-4;                          // the molten skin wrinkles into ropes along the field's contours
    float wrinkle = (1.0 - smoothstep(0.0, 0.16 + rw, abs(fract(rope) - 0.5))) * (1.0 - smoothstep(0.3, 0.8, rw)) * melt;
    float Ti = Tk * (0.86 + 0.14 * open) * (0.94 + 0.06 * max(mid, melt)) * (1.0 - 0.07 * wrinkle);   // a crack shows the hotter metal below
    vec3 glow = bbody(Ti) * clamp(pow(Ti / 1900.0, 4.0), 0.0, 2.2) * (0.62 + 0.38 * max(mid, melt));
    float Fm = 0.05 + 0.95 * pow(1.0 - nv, 5.0), lip = 1.0 - smoothstep(w1, w1 + 0.2, e1);
    vec3 crust = vec3(0.02, 0.018, 0.017) * diff * (0.7 + 0.5 * vnoise(vWorld.xz * 9.0)) + bbody(Tk) * clamp(pow(Tk / 1900.0, 4.0), 0.0, 2.2) * (0.05 + 0.3 * lip * (0.2 + 0.8 * Fm));   // black glassy slag: lit from within at its edges, an orange sheen at grazing
    vec3 refl = envLight(reflect(-V, N), mix(0.35, 0.02, open), vec3(1.0, 0.86, 0.7)) * Fm * mix(0.05, 0.25, melt) * onHead;   // molten metal is a mirror, slag is rough
    col = mix(crust, glow, open) + refl;
    if (onHead > 0.5) {                     // the crucible's lip: a dark iron ring with a hot inner edge
      float rr = abs(vV) / 0.9, aw = fwidth(rr) * 1.2 + 1e-4;
      float lip = 1.0 - smoothstep(0.0, aw, abs(rr - 0.975) - 0.012), inner = 1.0 - smoothstep(0.0, aw, abs(rr - 0.955));
      col = mix(col, vec3(0.02, 0.016, 0.014), lip * 0.9) + bbody(1500.0) * inner * 0.35;
      col += vec3(1.0, 0.9, 0.75) * pow(max(dot(N, normalize(L + V)), 0.0), 700.0) * gAA * 0.3 * (1.0 - open);
    }
    col += uColB * pulse * 0.2;
    alpha = 0.96 * fade * edge;
  } else if (uStyle > 6.5 && uStyle < 7.5) {   // 引力深空: the membrane is the sheet of spacetime. Its own coordinate grid is drawn on it,
                                            // so the lines bend with the displacement; wells (u < 0) gold, crests blue (the shift of
                                            // light climbing out of a well or falling into it)
    float onHead = 1.0 - step(0.02, vAge), live = smoothstep(0.015, 0.1, vEnv);
    vec2 gq = vLoc / 0.55, gw = fwidth(gq) * 1.2 + 1e-4;
    float gx = 1.0 - smoothstep(0.0, gw.x, abs(fract(gq.x + 0.5) - 0.5)), gy = 1.0 - smoothstep(0.0, gw.y, abs(fract(gq.y + 0.5) - 0.5));
    float far = smoothstep(0.25, 0.6, max(gw.x, gw.y));                                                // finer than a pixel: the average, never moiré
    float grid = mix(max(gx, gy), 0.12, far);
    float strain = clamp(abs(vH) * 2.2 + vEnv * 0.8, 0.0, 1.2), k = exp(-max(vAge, 0.0) / 4.0);
    vec3 tint = mix(uColB, uColA, smoothstep(0.08, -0.08, vH));
    col = tint * grid * (0.16 + 0.9 * strain) * (0.4 + 0.6 * k);
    float sg = vH / (vEnv + 1e-4), node = (1.0 - smoothstep(0.0, 1.3, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.05, 0.2, vEnv);
    col += uColC * node * 0.35 * k;
    if (onHead > 0.5) {
      vec2 g2 = vLoc / 0.1375, w2 = fwidth(g2) * 1.2 + 1e-4;
      float sub = max(1.0 - smoothstep(0.0, w2.x, abs(fract(g2.x + 0.5) - 0.5)), 1.0 - smoothstep(0.0, w2.y, abs(fract(g2.y + 0.5) - 0.5))) * (1.0 - smoothstep(0.2, 0.5, max(w2.x, w2.y)));
      float rr = abs(vV) / 0.9, aw = fwidth(rr) * 1.2 + 1e-4;
      float rim = (1.0 - smoothstep(0.0, aw, abs(rr - 0.97))) + 0.4 * (1.0 - smoothstep(0.0, aw, abs(rr - 0.935)));
      col += tint * sub * 0.08 * (0.3 + strain) + uColA * rim * 0.55 + uColC * pow(max(dot(N, normalize(L + V)), 0.0), 600.0) * gAA * 0.25;
    }
    col += uColC * pulse * 0.3;
    alpha = (0.06 + 0.8 * grid * (0.45 + strain) + 0.3 * node) * fade * edge;
  } else if (uStyle > 7.5 && uStyle < 8.5) {   // 冰湖: clear lake ice. Where the strain passes what ice can take it cracks, and the
                                            // cracks stay in the carved field; the nodal lines, which never move, grow frost
    float onHead = 1.0 - step(0.02, vAge), nv = clamp(dot(N, V), 0.0, 1.0);
    float strain = clamp(vEnv * 1.4 + abs(vH) * 0.5, 0.0, 1.5);
    vec2 c1 = cells(vLoc * 1.6), c2 = cells(vLoc * 4.3 + 7.0);
    float e1 = c1.y - c1.x, e2 = c2.y - c2.x;
    float crack = (1.0 - smoothstep(0.015, 0.015 + fwidth(e1) * 1.3, e1)) * smoothstep(0.35, 0.55, strain);
    float fineC = (1.0 - smoothstep(0.02, 0.02 + fwidth(e2) * 1.3, e2)) * smoothstep(0.6, 0.9, strain) * 0.6;
    float sg = vH / (vEnv + 1e-4), frost = (1.0 - smoothstep(0.0, 2.2, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);
    float path = 1.0 / max(nv, 0.2);                                                                    // the deeper the view goes, the bluer
    vec3 body = mix(vec3(0.05, 0.12, 0.16), vec3(0.004, 0.02, 0.05), 1.0 - exp(-0.9 * path)) * (0.6 + 0.4 * diff);
    float Fi = 0.018 + 0.982 * pow(1.0 - nv, 5.0);                                                    // ice, n ≈ 1.31
    vec3 refl = envLight(reflect(-V, N), 0.01, vec3(0.8, 0.95, 1.0)) * Fi * 0.55;
    float hv = vH * 8.0, iso = abs(fract(hv + 0.5) - 0.5) / max(fwidth(hv), 1e-4), cont = (1.0 - smoothstep(0.0, 1.0, iso)) * smoothstep(0.04, 0.2, vEnv) * 0.22;
    col = body + refl + uColA * (crack * 0.85 + fineC * 0.45) * (0.6 + 0.4 * diff) + vec3(0.9, 0.97, 1.0) * frost * 0.5 + uColA * cont * 0.5;
    if (onHead > 0.5) { float rr = abs(vV) / 0.9, aw = fwidth(rr) * 1.2 + 1e-4;
      col += uColA * ((1.0 - smoothstep(0.0, aw, abs(rr - 0.97))) * 0.5 + (1.0 - smoothstep(0.0, aw, abs(rr - 0.94))) * 0.2);
      col += uColC * pow(max(dot(N, normalize(L + V)), 0.0), 800.0) * gAA * 0.35; }
    col *= 0.45 + 0.55 * exp(-max(vAge, 0.0) / 4.0);
    col += uColB * pulse * 0.2;
    alpha = 0.93 * fade * edge;
  } else if (uStyle > 8.5 && uStyle < 9.5) {   // 沙丘: a sheet of fine sand. Wind ripples run across it (their crests bend over the relief
                                            // and creep downwind with the bass); the moon rakes across them at a low angle
    float onHead = 1.0 - step(0.02, vAge);
    vec2 wd = normalize(vec2(0.8, 0.6));
    float ph = dot(vLoc, wd) * 5.0 + vH * 3.0 + fbm3(vLoc * 0.6) * 1.6 - uTime * 0.05;
    float fr = fract(ph), prof = fr < 0.78 ? fr / 0.78 : (1.0 - fr) / 0.22;                         // ripple profile: long gentle stoss, short steep lee
    float slope = fr < 0.78 ? 1.0 : -2.6;
    float rw = fwidth(ph), rAA = 1.0 - smoothstep(0.15, 0.45, rw);                                     // ripples too fine for the pixel fade to their mean
    vec3 Nr = normalize(N + vec3(wd.x, 0.0, wd.y) * slope * 0.12 * rAA);
    float ndl = max(dot(Nr, L), 0.0), wrap = clamp((dot(Nr, L) + 0.35) / 1.35, 0.0, 1.0);
    vec3 albedo = mix(vec3(0.42, 0.29, 0.16), vec3(0.62, 0.45, 0.27), fbm3(vLoc * 0.35 + 4.0));
    float crest = (1.0 - smoothstep(0.0, rw * 1.2 + 1e-4, abs(fr - 0.78))) * rAA * 0.25;                // the sharp crest line catches the light
    col = albedo * (0.06 + 0.5 * wrap * (0.65 + 0.35 * ndl)) + uColC * crest * ndl * 0.35;
    float sg = vH / (vEnv + 1e-4), node = (1.0 - smoothstep(0.0, 1.8, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);
    col = mix(col, albedo * 0.35, node * 0.5);                                                          // the sand settles in the still lines
    if (onHead > 0.5) { vec2 cg = floor(vLoc * 40.0); float gl = step(0.985, hash(cg)) * pow(max(dot(N, normalize(L + V)), 0.0), 40.0);   /* quartz grains catching the moon */
      float rr = abs(vV) / 0.9, aw = fwidth(rr) * 1.2 + 1e-4;
      col += uColC * gl * 0.6 + uColA * (1.0 - smoothstep(0.0, aw, abs(rr - 0.97))) * 0.35; }
    col *= 0.5 + 0.5 * exp(-max(vAge, 0.0) / 5.0);
    col += uColA * pulse * 0.15;
    alpha = 0.95 * fade * edge;
  } else if (uStyle > 9.5 && uStyle < 10.5) {   // 桃花溪: a sheet of pale silk (素绢) under the spring sun. Its weave gives the sheen a
                                            // direction (it slides along the warp as the cloth bends); the nodal lines are a fine rose thread
    float onHead = 1.0 - step(0.02, vAge), nv = clamp(dot(N, V), 0.0, 1.0);
    vec3 Tw = normalize(cross(N, vec3(0.0, 0.0, 1.0)) + vec3(1e-4)), Hh = normalize(L + V);
    float th = dot(Tw, Hh), aniso = pow(sqrt(max(1.0 - th * th, 0.0)), 70.0) * gAA, broad = pow(sqrt(max(1.0 - th * th, 0.0)), 8.0);
    float weave = 0.0;
    float wrap = clamp((dot(N, L) + 0.4) / 1.4, 0.0, 1.0), back = pow(clamp(dot(-V, L), 0.0, 1.0), 2.0) * (1.0 - nv) * 0.35;   /* thin silk: light through it from behind */
    vec3 silk = uColA * 0.78 * (0.3 + 0.55 * wrap) * (1.0 + weave) + uColA * back;
    col = silk + vec3(1.0, 0.97, 0.95) * aniso * 0.22 * onHead + uColA * broad * 0.05;
    float sg = vH / (vEnv + 1e-4), node = (1.0 - smoothstep(0.0, 1.6, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);
    col = mix(col, uColB * 0.85, node * 0.75 * exp(-max(vAge, 0.0) / 0.6));                 /* the still lines embroidered in rose (on the live sheet; faint in its wake) */
    float crest = smoothstep(0.35, 1.0, vH) * 0.12; col += uColB * crest * 0.35;
    { float Fs = 0.03 + 0.97 * pow(1.0 - nv, 5.0); col = mix(col, vec3(0.86, 0.9, 0.96) * (0.8 + 0.2 * wrap), Fs * 0.6); }   /* it takes the sky's light like the stream beside it */
    col *= 0.7 + 0.3 * exp(-max(vAge, 0.0) / 5.0);
    col += uColB * pulse * 0.15;
    float soft = 1.0 - smoothstep(0.12, 0.92, abs(vV));                                                 /* no rim: the silk thins away into the air at its edge */
    alpha = 0.6 * fade * soft * soft * (0.03 + 0.97 * exp(-max(vAge, 0.0) / 1.0)) * (0.75 + 0.25 * node);   /* the wake melts away quickly: nothing veils the stream */
  } else if (uStyle > 10.5 && uStyle < 11.5) {   // 深海珊瑚礁: the membrane as the bell of a great jellyfish — clear jelly that shows only at
                                            // its edges, radial canals, a light running on the still lines
    float onHead = 1.0 - step(0.02, vAge), nv = clamp(dot(N, V), 0.0, 1.0);
    float rim = pow(1.0 - nv, 2.4);
    float sg = vH / (vEnv + 1e-4), node = (1.0 - smoothstep(0.0, 1.8, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);
    float ang = atan(vLoc.y, vLoc.x) / 6.2832 * 16.0, aw = fwidth(ang) * 1.2 + 1e-4;
    float canal = (1.0 - smoothstep(0.0, aw, abs(fract(ang) - 0.5) * 0.3)) * onHead * smoothstep(0.1, 0.4, length(vLoc) / max(uHalfW, 1e-3));
    col = uColA * 0.02 + uColB * 0.08 * smoothstep(0.0, 0.7, abs(vH)) + uColA * rim * 0.45 + uColC * node * 0.9 * (0.3 + 0.7 * exp(-max(vAge, 0.0) / 1.2)) + uColA * canal * 0.3;
    col += uColB * smoothstep(0.4, 1.0, vH) * 0.35;
    col *= 0.4 + 0.6 * exp(-max(vAge, 0.0) / 4.0);
    col += uColC * pulse * 0.25;
    float soft = 1.0 - smoothstep(0.12, 0.92, abs(vV));                                                  /* the bell has no hard rim: clear jelly thinning to nothing */
    alpha = clamp(0.18 + 0.5 * rim + 0.6 * node, 0.0, 1.0) * fade * soft * soft * (0.12 + 0.88 * exp(-max(vAge, 0.0) / 1.5));
  } else if (uStyle > 11.5 && uStyle < 12.5) {   // 火树银花: a hammered bronze gong. Hammer dimples catch the firelight one by one, the
                                            // lathe left fine rings, the still lines are dark patina
    float onHead = 1.0 - step(0.02, vAge), nv = clamp(dot(N, V), 0.0, 1.0);
    vec2 hc = cells(vLoc * 2.6); float dim = hc.x, dfw = fwidth(dim);
    float rr = length(vLoc) / max(uHalfW, 1e-3), ring = 0.5 + 0.5 * sin(rr * 260.0), rAA = 1.0 - smoothstep(0.3, 1.0, fwidth(rr * 260.0));
    vec3 bronze = uColA * (0.82 + 0.18 * smoothstep(0.0, 0.5, dim)) * (0.96 + 0.04 * ring * rAA);
    float wk = exp(-max(vAge, 0.0) / 1.5);   /* the wake behind the head calms and fades so it never reads as a slab */
    float facet = smoothstep(0.15, 0.55, dim) * (1.0 - smoothstep(0.0, 0.6, dfw * 10.0)) * wk;
    vec3 Rf = reflect(-V, normalize(N + vec3(hash(floor(vLoc * 2.6)) - 0.5, 0.0, hash(floor(vLoc * 2.6) + 3.7) - 0.5) * 0.18 * facet));
    float F = 0.6 + 0.4 * pow(1.0 - nv, 5.0);
    col = bronze * 0.05 * diff + envLight(Rf, 0.22, vec3(1.0, 0.72, 0.42)) * bronze * F * 0.9;
    float sg = vH / (vEnv + 1e-4), node = (1.0 - smoothstep(0.0, 1.8, abs(sg) / max(fwidth(sg), 1e-4))) * smoothstep(0.04, 0.2, vEnv);
    col = mix(col, vec3(0.03, 0.05, 0.04), node * 0.7);
    col += uColB * smoothstep(0.45, 1.0, vH) * 0.18;
    col *= 0.3 + 0.7 * wk;
    col += uColB * pulse * 0.2;
    float soft = 1.0 - smoothstep(0.2, 0.95, abs(vV));                                                 /* no lip: the bronze dims into the dark water round it */
    col *= 0.55 + 0.45 * soft;
    alpha = 0.92 * fade * soft * soft * (0.1 + 0.9 * wk);
  } else {                                  // night water: moon reflection, foam on crests
    // harmonic tension roughens the water into short choppy facets: the moon's path breaks into scattered glints
    // (consonance leaves a long smooth sheen). Only the reflected highlight uses the chop; the wave itself is the field
    vec2 cq = vWorld.xz * 3.2 + vec2(uTime * 0.4, -uTime * 0.3);
    vec2 cg = vec2(vnoise(cq + vec2(0.37, 0.0)) - vnoise(cq - vec2(0.37, 0.0)), vnoise(cq + vec2(0.0, 0.37)) - vnoise(cq - vec2(0.0, 0.37)));
    vec3 Nw = normalize(N + vec3(cg.x, 0.0, cg.y) * 1.1 * gTens * gTens * smoothstep(0.03, 0.2, vEnv));
    float glint = pow(max(dot(reflect(-V, Nw), uMoonDir), 0.0), 90.0) * 1.1;
    float sheen = pow(max(dot(reflect(-V, Nw), uMoonDir), 0.0), 24.0) * 0.22;
    float foam = smoothstep(0.75, 1.2, abs(vH)) * smoothstep(0.35, 0.7, fbm(vWorld.xz * 2.0 + uTime * 0.2)) * 0.8;   // only the highest crests break, in patches
    // the drumhead is a lit patch of the same sea: mostly transparent, so the particle sea shows through it
    float Fw = 0.02 + 0.98 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
    col = uColA * (0.3 + 0.5 * fres) * diff + envLight(reflect(-V, N), 0.08, uColC) * Fw * 0.5 + uColC * (glint + sheen) + uColB * foam * 0.7;
    alpha = clamp(0.42 + 0.45 * fres + glint + 0.5 * foam + 0.4 * smoothstep(0.05, 0.4, vEnv), 0.0, 0.92) * fade * edge;
    alpha *= exp(-max(vAge, 0.0) / 2.5);      // behind the stage the drumhead gives way to the open sea, which carries the wake

  }
  // a hit's burst is a light: it rises with the particle cloud and lights the membrane and its relief from above
  if (uHitL.w > 0.002 && (uStyle < 0.5 || (uStyle > 1.5 && uStyle < 4.5) || uStyle > 7.5)) {   /* not on the neon chrome, the forge or the spacetime grid: it would veil their lines */
    vec3 Lh = uHitL.xyz - vWorld; float d2 = dot(Lh, Lh), E = uHitL.w * 2.0 / (1.0 + d2 * 0.25) * exp(-max(vAge, 0.0) / 1.2);   // mostly the live head
    vec3 lh = Lh * inversesqrt(d2 + 1e-4); float ndh = max(dot(N, lh), 0.0), sph = pow(max(dot(N, normalize(lh + V)), 0.0), 110.0) * gAA;
    vec3 add = uHitC * E * (0.16 * ndh + 0.8 * sph);
    if (uStyle > 9.5) { float sE = 1.0 - smoothstep(0.12, 0.92, abs(vV)); add *= sE * sE; }   /* the last three: the burst's light fades out with the sheet, no lit rim */
    col += add; alpha = min(1.0, alpha + dot(add, vec3(0.3333)) * 0.6);
  }
  if (uStyle > 0.5 && (uStyle < 1.5 || uStyle > 2.5)) alpha *= min(uAlpha, 1.0);   // opaque-looking styles: uAlpha thins satellites
  if (uLobe > 0.5) {          // instrument plates: the sign of each lobe shades it, and the nodal lines (u ≈ 0 inside a moving region) glow
    float rel = vH / (vEnv + 1e-4), lit = smoothstep(0.02, 0.15, vEnv);
    float node = (1.0 - smoothstep(0.03, 0.14, abs(rel))) * lit * (1.0 - smoothstep(5.0, 12.0, abs(rel) / max(fwidth(rel), 1e-4)));   // near a real crossing only: at a zero of the motion the whole plate is ≈ 0
    if (uStyle > 9.5) { float sE = 1.0 - smoothstep(0.12, 0.92, abs(vV)); node *= 0.45 * sE * sE; lit *= sE; }   /* the last three: no glowing lines out at the plate's edge */
    col *= 1.0 + 0.35 * clamp(rel, -1.0, 1.0) * lit;
    col += uColC * node * 0.9; alpha = max(alpha, node * 0.75);
  }
  float d = length(uCam - vWorld);
  alpha *= smoothstep(0.6, 4.5, d);           // a surface at the lens fades instead of filling the frame with a blur
  float f = smoothstep(uFog.x, uFog.y, d);
  if (uStyle < 0.5 || (uStyle > 1.5 && uStyle < 2.5)) { col *= (1.0 - f); }
  else { col = mix(col, uFogColor, f); alpha *= (1.0 - 0.6 * f); }
  if (any(isnan(col)) || isnan(alpha)) { col = vec3(0.0); alpha = 0.0; }
  gl_FragColor = vec4(clamp(col, 0.0, 8.0), clamp(alpha, 0.0, 1.0));
}`;

const RIBBON_VERT = /* glsl */`
${FRAMES_GLSL}
${FEAT_GLSL}
${PATHFIELD_GLSL}
uniform float uTime, uLayer, uStyle, uRipple;
attribute vec3 aUp; attribute float aT0; attribute float aV;
varying float vH, vEnv, vAge, vV, vT; varying vec2 vLoc;
varying vec3 vWorld, vNrm;
void main() {
  float aT = min(aT0, uTime);   // a row not yet reached sits on the playhead (zero-area): nothing to discard per pixel
  vec2 fe = heightAt(aT, aV);
  float h = fe.x;
  if (uStyle > 3.5 && uStyle < 4.5) {   // Faraday-like ripples: only where the bass of that moment is strong
    vec4 ft = featAt(aT); float ex = max(ft.g - 0.55, 0.0) * 2.2;
    h += uRipple * ex * ex * sin(46.0 * abs(aV) + 3.0 * cos(5.0 * aV)) * cos(9.0 * aT);
  }
  vec3 pos0 = position, up0 = aUp;
  if (aT0 > uTime) { vec3 Pp, Up, Bp; pathAt(uTime, Pp, Up, Bp); pos0 = Pp + Bp * aV * uHalfW; up0 = Up; }
  vec3 p = pos0 + up0 * (h * uH * (1.0 + uLayer * 0.35) + uLayer * 0.9);
  vH = h; vEnv = fe.y; vAge = uTime - aT; vV = aV; vT = aT; vLoc = vec2(aT * 2.0, aV * 6.0);
  // smooth normal of the displaced sheet (central differences of the field and of the path), so the surface is lit
  // as one continuous membrane instead of flat facets
  float e = uRowDt, dv = 2.0 / (uCols - 1.0), sc = uH * (1.0 + uLayer * 0.35);
  float hs = (heightAt(aT + e, aV).x - heightAt(aT - e, aV).x) / (2.0 * e);
  float hv = (heightAt(aT, aV + dv).x - heightAt(aT, aV - dv).x) / (2.0 * dv);
  vec3 P0, U0, B0, P1, U1, B1; pathAt(aT - e, P0, U0, B0); pathAt(aT + e, P1, U1, B1);
  vec3 Uf = normalize(U0 + U1), Bf = normalize(B0 + B1);
  vNrm = normalize(mat3(modelMatrix) * cross((P1 - P0) / (2.0 * e) + Uf * sc * hs, Bf * uHalfW + Uf * sc * hv));
  vec4 w = modelMatrix * vec4(p, 1.0); vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const TAU_LIFE_GLSL = '3.6', K_FRONT_GLSL = (2 * Math.PI / 2.40483).toFixed(5), Q_FRONT_GLSL = '4';
const DISK_VERT = /* glsl */`
${FRAMES_GLSL}
${FIELD_GLSL}
uniform float uTime, uH, uRadius, uTh, uLayer, uBeat, uRingC, uVisT, uLive;
uniform vec3 uCenter, uBx, uBy, uUp;
uniform vec4 uRings[${RING_SLOTS}];
attribute float aR; attribute float aPhi;
varying float vH, vEnv, vAge, vV, vT; varying vec2 vLoc;
varying vec3 vWorld, vNrm;
// a hit spreads from the centre as a wavefront (Ricker pulse, 2-D spreading 1/√r, damping) on top of the modes
// the front travels K_FRONT radii per visual cycle; at the clamped rim (u = 0) it reflects inverted and runs back in
float ricker(float x) { return (1.0 - 2.0 * x * x) * exp(-x * x); }
float rickerD(float x) { return (4.0 * x * x * x - 6.0 * x) * exp(-x * x); }
float gRingR;   // ∂h/∂r of the wavefronts
vec2 rings(float r) {
  float h = 0.0, e = 0.0; gRingR = 0.0;
  for (int i = 0; i < ${RING_SLOTS}; i++) {
    vec4 R = uRings[i]; float dt = uVisT - R.w;
    if (R.y <= 0.0 || dt < 0.0 || dt > ${TAU_LIFE_GLSL}) continue;
    float d = dt * ${K_FRONT_GLSL}, amp = R.y * exp(-3.14159 * dt / ${Q_FRONT_GLSL}.0) * sqrt(0.3 / (r + 0.3));
    float g = amp * (ricker((r - d) / R.z) - ricker((r - (2.0 - d)) / R.z));
    h += g; e += abs(g);
    gRingR += amp * (rickerD((r - d) / R.z) - rickerD((r - (2.0 - d)) / R.z)) / R.z;
  }
  return vec2(h, e);
}
void main() {
  vec4 fg = fieldG(uTime, aR, aPhi + uTh, uVisT);
  vec2 fe = fg.xy;
  vec2 rg = rings(aR); fe.x += rg.x; fe.y += 0.5 * rg.y;
  float R = uRadius * (1.0 + 0.025 * uBeat), S = uH * uLive * (1.0 + 0.45 * uBeat) * (1.0 + uLayer * 0.35);
  vec3 radial = uBx * cos(aPhi) + uBy * sin(aPhi), tang = -uBx * sin(aPhi) + uBy * cos(aPhi);
  vec3 p = uCenter + radial * aR * R + uUp * (fe.x * S + uLayer * 0.9);
  vNrm = normalize(cross(radial * R + uUp * S * (fg.z + gRingR), tang * R + uUp * S * fg.w / max(aR, 0.02)));
  vH = fe.x; vEnv = fe.y; vAge = 0.0; vV = aR * 0.9; vT = uTime; vLoc = vec2(cos(aPhi), sin(aPhi)) * aR * uRadius;
  vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

// instrument bodies (timpani head, cymbal plate): heights computed on the CPU from the exported modes
const INSTR_VERT = /* glsl */`
uniform float uTime;
attribute float aH; attribute float aEnv; attribute float aR;
varying float vH, vEnv, vAge, vV, vT; varying vec2 vLoc;
varying vec3 vWorld, vNrm;
void main() {
  vNrm = vec3(0.0);
  vH = aH; vEnv = aEnv; vAge = 0.0; vV = aR * 0.9; vT = uTime; vWorld = position; vLoc = vec2(aR * 6.0, aR * 3.7);
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const SHELL_VERT = /* glsl */`varying vec3 vN; varying vec3 vW; void main() { vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const SHELL_FRAG = /* glsl */`
uniform vec3 uColor, uCam, uFogColor; uniform vec2 uFog; uniform float uAdd, uAlpha;
varying vec3 vN; varying vec3 vW;
void main() {
  vec3 V = normalize(uCam - vW); float fr = pow(1.0 - abs(dot(normalize(vN), V)), 2.5);
  float a = (0.06 + 0.55 * fr) * uAlpha; vec3 col = uColor * (0.35 + 0.9 * fr);
  float f = smoothstep(uFog.x, uFog.y, length(uCam - vW));
  if (uAdd > 0.5) col *= (1.0 - f); else { col = mix(col, uFogColor, f); a *= 1.0 - 0.6 * f; }
  gl_FragColor = vec4(col, a);
}`;

// ------------------------------------------------------------------ one instrument, many voices
// Every voice of the band is part of the same membrane system at the playhead, never a separate object:
//   drum and timpani hits → wavefronts that run across the membrane itself (and are frozen into the field behind)
//   cymbal               → the metal crown around the membrane's rim
//   timpani head         → under the membrane, inside its kettle, on the same axis
//   strings, keys, bass  → strung across the membrane as chords of the circle (shorter chord = higher note)
//   voice, winds         → an air column bent into a ring that floats above the membrane, open end facing forward

// several tapered polylines in one geometry (strings, air-column outline, gates)
function multiStripGeometry(nStrips, n) {
  const g = new THREE.BufferGeometry(), V = nStrips * n * 2, idx = [];
  const side = new Float32Array(V), u = new Float32Array(V);
  for (let s = 0; s < nStrips; s++) for (let i = 0; i < n; i++) { const v = (s * n + i) * 2; side[v] = -1; side[v + 1] = 1; u[v] = u[v + 1] = i / (n - 1);
    if (i < n - 1) idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
  const dyn = (k, s) => g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(V * s), s).setUsage(THREE.DynamicDrawUsage));
  dyn('position', 3); dyn('aPrev', 3); dyn('aNext', 3); dyn('aT', 1);
  g.setAttribute('aSide', new THREE.BufferAttribute(side, 1)); g.setAttribute('aU', new THREE.BufferAttribute(u, 1)); g.setIndex(idx); return g;
}
function setMultiStrip(g, nStrips, n, P, I) {
  const Pa = g.getAttribute('position').array, Pr = g.getAttribute('aPrev').array, Nx = g.getAttribute('aNext').array, T = g.getAttribute('aT').array;
  for (let s = 0; s < nStrips; s++) for (let i = 0; i < n; i++) {
    const p = (s * n + i) * 3, a = (s * n + Math.max(0, i - 1)) * 3, b = (s * n + Math.min(n - 1, i + 1)) * 3;
    for (let k = 0; k < 2; k++) { const o = ((s * n + i) * 2 + k) * 3;
      Pa[o] = P[p]; Pa[o + 1] = P[p + 1]; Pa[o + 2] = P[p + 2]; Pr[o] = P[a]; Pr[o + 1] = P[a + 1]; Pr[o + 2] = P[a + 2]; Nx[o] = P[b]; Nx[o + 1] = P[b + 1]; Nx[o + 2] = P[b + 2];
      T[(s * n + i) * 2 + k] = I[s * n + i]; }
  }
  for (const k of ['position', 'aPrev', 'aNext', 'aT']) g.getAttribute(k).needsUpdate = true;
}
function stripMaterial(stage, color, width, alpha) {
  const S = stage.sceneDef, add = S.blending === 'add';
  return new THREE.ShaderMaterial({ vertexShader: STRIP_VERT, fragmentShader: STRIP_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: add ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { ...stage.shared, uFogColor: { value: new THREE.Color(S.fog[0]) }, uFog: { value: new THREE.Vector2(S.fog[1], S.fog[2]) },
      uColor: { value: new THREE.Color(color) }, uWidth: { value: width }, uMode: { value: 2 }, uAdd: { value: add ? 1 : 0 }, uAlpha: { value: alpha } } });
}
const frameIndex = (A, t) => Math.max(0, Math.min(A.nFrames - 1, Math.round(t * A.fps)));
const put3 = (arr, o, v) => { arr[o] = v.x; arr[o + 1] = v.y; arr[o + 2] = v.z; };

class InstrumentBody {
  // kind: 'timpani' | 'cymbal'. Heights = Σ_k a_k(t)·shape_k(r, φ)·cos(ω_vis,k t + phase): the same visual rule as the membrane.
  // mount 'crown': the cymbal as an annulus around the membrane's rim; mount 'under': the timpani head beneath it.
  constructor(stage, kind, src = stage.A[kind], track = null) {
    this.stage = stage; this.kind = kind; this.track = track; this.mount = kind === 'cymbal' ? 'crown' : 'under';
    const S = stage.sceneDef, Rm = S.width / 2, model = src.model;
    this.src = src; this.K = src.K;
    let rings, NS;
    if (kind === 'timpani') {
      rings = Array.from({ length: 23 }, (_, i) => i / 22); NS = 96;
      this.r0 = 0; this.r1 = 0.55 * Rm; this.H = 0.5;
      this.wvis = model.modes.map(m => 2 * Math.PI * 0.45 * (m.f * src.tune) / src.fTuned);
    } else {
      const G = model.grid; rings = [0, ...Array.from({ length: G.NR }, (_, i) => (i + 0.5) / G.NR), 1]; NS = G.NT;
      this.r0 = 1.03 * Rm; this.r1 = 1.2 * Rm; this.H = 0.3;
      const fRef = model.modes[0].f;
      this.wvis = model.modes.map(m => 2 * Math.PI * 0.45 * Math.sqrt(m.f / fRef));   // √: the plate's spread of frequencies is compressed for the eye
    }
    const NR = rings.length, nv = NR * (NS + 1);
    this.nv = nv; this.rings = rings; this.NS = NS;
    // the crown rises gently outward, like the bow of a cymbal turned around the drum
    this.base = rings.map(r => (kind === 'cymbal' ? 0.04 + 0.22 * r * r : 0));
    this.shape = new Float32Array(this.K * nv);
    for (let k = 0; k < this.K; k++) {
      const md = model.modes[k];
      for (let i = 0; i < NR; i++) for (let j = 0; j <= NS; j++) {
        const r = rings[i], ph = (j % NS) / NS * 2 * Math.PI, o = k * nv + i * (NS + 1) + j;
        let val;
        if (kind === 'timpani') {
          const rt = Math.min(md.radial.length - 1, Math.round(r * (md.radial.length - 1)));
          val = md.radial[rt] * (md.orient === 's' ? Math.sin(md.m * ph) : Math.cos(md.m * ph)) / src.dispMax;
        } else {
          const G = model.grid; let gi = i - 1; if (i === 0) { this.shape[o] = 0; continue; } if (gi >= G.NR) gi = G.NR - 1;
          val = md.shape[gi * G.NT + (j % NS)] * md.shapeMax / src.dispMax;
        }
        this.shape[o] = val;
      }
    }
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(nv * 3); this.h = new Float32Array(nv); this.env = new Float32Array(nv);
    const aR = new Float32Array(nv); for (let i = 0; i < NR; i++) for (let j = 0; j <= NS; j++) aR[i * (NS + 1) + j] = kind === 'cymbal' ? 0.3 + 0.6 * rings[i] : rings[i];
    const idx = [];
    for (let i = 0; i < NR - 1; i++) for (let j = 0; j < NS; j++) { const a = i * (NS + 1) + j, b = a + 1, c = a + NS + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aH', new THREE.BufferAttribute(this.h, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aEnv', new THREE.BufferAttribute(this.env, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aR', new THREE.BufferAttribute(aR, 1)); g.setIndex(idx);
    const add = S.blending === 'add';
    const u = { ...stage.shared, uFogColor: { value: new THREE.Color(S.fog[0]) }, uFog: { value: new THREE.Vector2(S.fog[1], S.fog[2]) },
      // a satellite of the membrane: same material, its highlights held below the membrane's so it never outshines it
      uColA: { value: new THREE.Color(S.colA) }, uColB: { value: new THREE.Color(S.colB).multiplyScalar(0.6) }, uColC: { value: new THREE.Color(S.colC).multiplyScalar(0.6) },
      uStyle: { value: S.style }, uTrail: { value: S.trail }, uLayer: { value: 0 }, uAlpha: { value: add ? 0.75 : 0.8 }, uLobe: { value: 1 } };
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: INSTR_VERT, fragmentShader: SURFACE_FRAG, uniforms: u,
      transparent: true, depthWrite: !add && S.style !== 1, side: THREE.DoubleSide, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 6;
    // the kettle under the timpani head (the membrane above is its lid)
    this.shell = null;
    if (kind === 'timpani') {
      const shellU = { uColor: { value: new THREE.Color(S.thread) }, uCam: stage.shared.uCam, uFogColor: u.uFogColor, uFog: u.uFog, uAdd: { value: add ? 1 : 0 }, uAlpha: { value: S.style === 1 ? 0.4 : 0.32 } };
      const pts = []; for (let i = 0; i <= 24; i++) { const a = i / 24 * Math.PI / 2; pts.push(new THREE.Vector2(Math.cos(a) * this.r1 * 1.02, -Math.sin(a) * this.r1 * 0.85)); }
      this.shell = new THREE.Mesh(new THREE.LatheGeometry(pts, 72), new THREE.ShaderMaterial({ vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG, uniforms: shellU,
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending }));
      this.shell.matrixAutoUpdate = false; this.shell.frustumCulled = false; this.shell.renderOrder = 4; stage.world.add(this.shell);
    }
    // the outer edge as a line, so the crown reads as one ring even when still
    const rimG = new THREE.BufferGeometry(); this.rimPos = new Float32Array((NS + 1) * 3);
    rimG.setAttribute('position', new THREE.BufferAttribute(this.rimPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rim = new THREE.Line(rimG, new THREE.LineBasicMaterial({ color: S.thread, transparent: true, opacity: S.style === 1 ? 0.6 : 0.45, depthWrite: false,
      blending: add ? THREE.AdditiveBlending : THREE.NormalBlending }));
    this.rim.frustumCulled = false;
    if (S.style >= 10) this.rim.visible = false;   // peach / reef / ironflower: the sheet thins into the water round it, no drawn ring
    stage.world.add(this.mesh); stage.world.add(this.rim);
    this.si = 0;
  }
  frame(fr) {
    const c = this.mount === 'under' ? fr.p.clone().addScaledVector(fr.up, -1.15) : fr.p.clone();
    return { c, ex: fr.bin.clone(), ey: fr.tan.clone().negate(), n: fr.up.clone() };
  }
  update(t, fr) {
    const L = this.frame(fr), src = this.src, A = this.stage.A, K = this.K, f = frameIndex(A, t);
    const amps = src.amp.subarray(f * K, f * K + K), cosv = this.wvis.map((w, k) => Math.cos(w * t + k * 1.7));
    const NS = this.NS;
    for (let i = 0; i < this.rings.length; i++) for (let j = 0; j <= NS; j++) {
      const v = i * (NS + 1) + j; let h = 0, env = 0;
      for (let k = 0; k < K; k++) { const a = amps[k]; if (a === 0) continue; const s = a * this.shape[k * this.nv + v]; h += s * cosv[k]; env += Math.abs(s); }
      const r = this.r0 + this.rings[i] * (this.r1 - this.r0), ph = (j % NS) / NS * 2 * Math.PI, hz = h * this.H + this.base[i];
      const cx = Math.cos(ph) * r, cy = Math.sin(ph) * r;
      this.pos[v * 3] = L.c.x + L.ex.x * cx + L.ey.x * cy + L.n.x * hz;
      this.pos[v * 3 + 1] = L.c.y + L.ex.y * cx + L.ey.y * cy + L.n.y * hz;
      this.pos[v * 3 + 2] = L.c.z + L.ex.z * cx + L.ey.z * cy + L.n.z * hz;
      this.h[v] = h; this.env[v] = env;
    }
    const g = this.mesh.geometry; for (const k of ['position', 'aH', 'aEnv']) g.getAttribute(k).needsUpdate = true;
    const last = (this.rings.length - 1) * (NS + 1);
    this.rimPos.set(this.pos.subarray(last * 3, (last + NS + 1) * 3)); this.rim.geometry.getAttribute('position').needsUpdate = true;
    if (this.shell) this.shell.matrix.copy(new THREE.Matrix4().makeBasis(L.ex, L.n, L.ey).setPosition(L.c));
    this.L = L;
  }
  surfacePoint(t, minR = 0) {   // a point on the surface, more likely where it moves most
    const NS = this.NS, nr = this.rings.length;
    for (let tries = 0; tries < 8; tries++) {
      const i = Math.floor(minR * (nr - 1) + Math.random() * (nr - minR * (nr - 1))), j = Math.floor(Math.random() * NS), v = Math.min(nr - 1, i) * (NS + 1) + j;
      if (Math.random() < Math.min(1, this.env[v] * 2 + 0.05)) return new THREE.Vector3(this.pos[v * 3], this.pos[v * 3 + 1], this.pos[v * 3 + 2]);
    }
    return this.L ? this.L.c.clone() : new THREE.Vector3();
  }
  emit(st, t, t0, f, now, calm, fr) {
    const up = this.L.n, src = this.src;
    if (this.kind === 'timpani') {
      // the head under the membrane breathes particles up through it when its motion grows
      const tot = src.total, rise = Math.max(0, (tot[f] - tot[Math.max(0, f - 4)]) / src.dispMax);
      const n = poisson(rise * 260 * calm * ((t - t0) * 60));
      for (let i = 0; i < n; i++) {
        const o = this.surfacePoint(t);
        st.dotPool.push({ birth: now, life: 1.6 + Math.random() * 1.4, kind: 1, mix: Math.random(), o, v: up.clone().multiplyScalar(1.6 + 2.4 * Math.random()).addScaledVector(fr.tan, 0.3 + 0.6 * Math.random()) });
      }
      return;
    }
    // strikes: spray from the crown outward, with lines; then the shimmer: motes in proportion to the energy in high modes
    const strikes = src.strikes; let si = this.si;
    while (si < strikes.length && strikes[si].t <= t0) si++;
    while (si < strikes.length && strikes[si].t <= t) {
      const s = strikes[si].s, n = Math.round((50 + 200 * s) * calm);
      for (let i = 0; i < n; i++) {
        const o = this.surfacePoint(t, 0.4), radial = o.clone().sub(this.L.c); radial.addScaledVector(up, -radial.dot(up)).normalize();
        (i % 4 ? st.dotPool : st.trailPool).push({ birth: now, life: 1.0 + Math.random() * 1.3, kind: 1, mix: 0.6 + 0.4 * Math.random(), o,
          v: radial.multiplyScalar(1.5 + 3.5 * s * Math.random()).addScaledVector(up, 0.3 + Math.random() * 1.2).addScaledVector(fr.tan, 0.5) });
      }
      si++;
    }
    this.si = si;
    const shimmer = src.share[f] * Math.min(1, src.deflection[f] / 3);
    const nm = poisson(shimmer * 260 * calm * (t - t0));
    for (let i = 0; i < nm; i++) {
      const o = this.surfacePoint(t, 0.2);
      st.dotPool.push({ birth: now, life: 0.5 + Math.random() * 0.7, kind: 1, mix: 0.95, o, v: up.clone().multiplyScalar(0.3 + Math.random() * 0.8) });
    }
  }
}

// chordophones strung across the membrane: one chord of the circle per semitone, the lowest through the centre
// (longest) and higher notes further out (shorter), as string length falls with pitch. Several string sections
// cross at small angles, so a band's strings weave one lattice over the drumhead. The string follows the
// membrane under it and vibrates as y(u) = Σ_n a_n sin(nπu)·cos(n ω_vis t + φ).
class ChordStrings {
  constructor(stage, track, idx, count) {
    this.stage = stage; this.track = track; this.kind = 'harp';
    const S = stage.sceneDef, sim = track.sim; this.src = sim;
    this.S = sim.S; this.Hn = sim.H; this.NP = 42;
    const notes = sim.model.notes, lo = notes[0];
    const alpha = Math.PI / 2 + (idx - (count - 1) / 2) * 0.5;
    this.u = [Math.cos(alpha), Math.sin(alpha)]; this.nrm = [-Math.sin(alpha), Math.cos(alpha)];
    this.half = []; this.off = [];
    notes.forEach((m, k) => { const h = 0.97 * Math.pow(hz(lo) / hz(m), 0.5); this.half.push(h); this.off.push((k % 2 ? -1 : 1) * Math.sqrt(Math.max(0, 0.97 * 0.97 - h * h))); });
    this.lift = 0.12 + 0.07 * idx;
    this.wv = notes.map(m => 2 * Math.PI * 0.75 * Math.pow(2, (m - lo) / 12 * 0.3));
    this.sinTab = new Float32Array(this.Hn * this.NP);
    for (let n = 0; n < this.Hn; n++) for (let i = 0; i < this.NP; i++) this.sinTab[n * this.NP + i] = Math.sin((n + 1) * Math.PI * i / (this.NP - 1));
    this.geo = multiStripGeometry(this.S, this.NP); this.P = new Float32Array(this.S * this.NP * 3); this.I = new Float32Array(this.S * this.NP);
    this.mesh = new THREE.Mesh(this.geo, stripMaterial(stage, idx % 2 ? S.particle.a : S.laser, 0.032, S.style === 1 ? 0.95 : 0.9));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 9;
    stage.world.add(this.mesh);
    // nodes of each ringing string's strongest partial n: the points u = j/n where that standing wave never moves
    this.NN = 320; const ng = new THREE.BufferGeometry(); this.nodePos = new Float32Array(this.NN * 3); const nseed = Float32Array.from({ length: this.NN }, () => Math.random());
    ng.setAttribute('position', new THREE.BufferAttribute(this.nodePos, 3).setUsage(THREE.DynamicDrawUsage)); ng.setAttribute('aSeed', new THREE.BufferAttribute(nseed, 1));
    const padd = S.particle.blending === 'add';
    this.nodes = new THREE.Points(ng, new THREE.ShaderMaterial({ vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG, transparent: true, depthWrite: false, blending: padd ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { ...stage.shared, uFogColor: { value: new THREE.Color(S.fog[0]) }, uFog: { value: new THREE.Vector2(S.fog[1], S.fog[2]) }, uColor: { value: new THREE.Color(S.sand) }, uSize: { value: 0.75 }, uAdd: { value: padd ? 1 : 0 }, uShape: { value: 0 }, uGain: { value: 1.2 } } }));
    this.nodes.frustumCulled = false; this.nodes.renderOrder = 10; stage.world.add(this.nodes);
    this.oi = 0;
  }
  update(t, fr) {
    const st = this.stage, A = st.A, sim = this.src, f = frameIndex(A, t), S = this.S, H = this.Hn, NP = this.NP, P = this.P, I = this.I, R = st.sceneDef.width / 2;
    // only the six strongest strings of this instrument are drawn fully; the rest stay a faint hint (no thicket of lines)
    const amps = this._amps || (this._amps = new Float32Array(S)); for (let si = 0; si < S; si++) amps[si] = sim.strAmp[f * S + si];
    let thr = 0; if (S > 6) { const so = Array.from(amps).sort((a, b) => b - a); thr = so[5]; }
    const scale = 0.4 / sim.dispMax, cosn = new Float32Array(H), up = fr.up;   // (shown smaller, and the upper partials tapered below: a ringing string reads as a clean arc, not a scribble)
    for (let si = 0; si < S; si++) {
      const base = (f * S + si) * H, inten = Math.min(1, Math.sqrt(sim.strAmp[f * S + si] / sim.dispMax) * 1.15) * (amps[si] >= thr ? 1 : 0.3);
      for (let n = 0; n < H; n++) cosn[n] = Math.cos((n + 1) * this.wv[si] * t + si * 2.399 * (n + 1)) * sim.amp[base + n] * scale / (1 + 0.45 * n) * (amps[si] >= thr ? 1 : 0.3);
      const d = this.off[si], h = this.half[si];
      for (let i = 0; i < NP; i++) {
        let y = 0; for (let n = 0; n < H; n++) y += cosn[n] * this.sinTab[n * NP + i];
        const s = -h + 2 * h * i / (NP - 1), x = d * this.nrm[0] + s * this.u[0], z = d * this.nrm[1] + s * this.u[1];
        const r = Math.min(0.999, Math.hypot(x, z)), ph = Math.atan2(z, x);
        const q = st.diskPoint(fr, t, r, ph, this.lift + y);
        put3(P, (si * NP + i) * 3, q);
        I[si * NP + i] = 0.025 + 0.975 * inten * inten;   // silent strings almost vanish: only what sounds is drawn
      }
    }
    setMultiStrip(this.geo, S, NP, P, I);
    let c = 0; const N = this.nodePos;
    for (let si = 0; si < S && c < this.NN; si++) {
      const sa = sim.strAmp[f * S + si] / sim.dispMax; if (sa < 0.18) continue;
      let bn = 0, bv = 0; for (let n = 0; n < H; n++) { const v = sim.amp[(f * S + si) * H + n]; if (v > bv) { bv = v; bn = n; } }
      for (let j = 1; j <= bn && c < this.NN; j++) { const x = j / (bn + 1) * (NP - 1), i0 = Math.floor(x), fr0 = x - i0, o0 = (si * NP + i0) * 3, o1 = (si * NP + Math.min(NP - 1, i0 + 1)) * 3;
        for (let k = 0; k < 3; k++) N[c * 3 + k] = P[o0 + k] * (1 - fr0) + P[o1 + k] * fr0; c++; }
    }
    for (let k = c; k < this.NN; k++) N[k * 3 + 1] = -1e4;
    this.nodes.geometry.getAttribute('position').needsUpdate = true;
  }
  stringPoint(f) {
    const sim = this.src, S = this.S;
    for (let tries = 0; tries < 10; tries++) {
      const si = Math.floor(Math.random() * S), w = sim.strAmp[f * S + si] / sim.dispMax;
      if (Math.random() < w * 1.5) { const i = 2 + Math.floor(Math.random() * (this.NP - 4)), o = (si * this.NP + i) * 3; return new THREE.Vector3(this.P[o], this.P[o + 1], this.P[o + 2]); }
    }
    return null;
  }
  emit(st, t, t0, f, now, calm, fr) {
    const sim = this.src, tr = this.track, up = fr.up, pulse = st.pulseNow;
    // onsets of the stem pluck the strings: motes leave the strings that ring
    let oi = this.oi; while (oi < tr.onsets.length && tr.onsets[oi].t <= t0) oi++;
    while (oi < tr.onsets.length && tr.onsets[oi].t <= t) {
      const s = tr.onsets[oi].s, n = Math.round((20 + 60 * s) * calm * (0.5 + 0.7 * pulse));
      for (let i = 0; i < n; i++) { const o = this.stringPoint(f); if (!o) break;
        (i % 4 ? st.dotPool : st.trailPool).push({ birth: now, life: 1.2 + Math.random() * 1.6, kind: 1, mix: Math.random(), o,
          v: up.clone().multiplyScalar(0.6 + Math.random() * 1.6).addScaledVector(fr.tan, 0.2 + Math.random() * 0.9) }); }
      oi++;
    }
    this.oi = oi;
    // sustained ringing sheds a slow drift — more of it when the music flows than when it pulses
    const ring = Math.min(1, sim.total[f] / (sim.dispMax * 4));
    const nm = poisson(ring * 55 * calm * (1.4 - 0.8 * pulse) * (t - t0));
    for (let i = 0; i < nm; i++) { const o = this.stringPoint(f); if (!o) break;
      st.dotPool.push({ birth: now, life: 1.2 + Math.random() * 1.4, kind: 1, mix: 0.8, o, v: up.clone().multiplyScalar(0.15 + Math.random() * 0.4).addScaledVector(fr.tan, 0.2) }); }
  }
}

// aerophones and the voice: the closed–open air column bent into a ring above the membrane, its open end at the
// gap facing forward. The outline breathes with p(x,t) = Σ a_n cos((2n−1)πx/2L)·cos(ω_vis t); Kundt powder along
// its floor drifts to the velocity nodes (|u|² smallest) and dances where the air moves; breath leaves the open end.
const TUBE_POWDER = 1400;
class BreathRing {
  constructor(stage, track, idx) {
    this.stage = stage; this.track = track; this.kind = 'tube';
    const S = stage.sceneDef, sim = track.sim, Rm = S.width / 2; this.src = sim; this.K = sim.K;
    this.rho = Rm * Math.max(0.35, 0.76 - 0.17 * idx); this.y0 = 1.05 + 0.5 * idx; this.rv = sim.model.vocal ? 0.3 : 0.22;
    this.gap = 0.75; this.th0 = -Math.PI / 2 + this.gap / 2; this.span = 2 * Math.PI - this.gap;
    this.NP = 140; this.NL = 7; this.NRING = 33;
    this.wv = sim.model.modes.map(m => 2 * Math.PI * 0.45 * Math.pow(2 * m.n - 1, 0.7));
    this.geo = multiStripGeometry(this.NL, this.NP); this.P = new Float32Array(this.NL * this.NP * 3); this.I = new Float32Array(this.NL * this.NP);
    this.mesh = new THREE.Mesh(this.geo, stripMaterial(stage, S.thread, 0.04, S.style === 1 ? 0.9 : S.style >= 10 ? 0.45 : 0.85)); this.mesh.frustumCulled = false; this.mesh.renderOrder = 8;
    this.ringGeo = multiStripGeometry(2, this.NRING); this.RP = new Float32Array(2 * this.NRING * 3); this.RI = new Float32Array(2 * this.NRING);
    this.rings = new THREE.Mesh(this.ringGeo, stripMaterial(stage, S.thread, 0.05, S.style >= 10 ? 0.5 : 0.95)); this.rings.frustumCulled = false; this.rings.renderOrder = 8;
    this.pu = new Float32Array(TUBE_POWDER); this.pang = new Float32Array(TUBE_POWDER); this.prho = new Float32Array(TUBE_POWDER);
    const seed = new Float32Array(TUBE_POWDER);
    for (let i = 0; i < TUBE_POWDER; i++) { this.pu[i] = 0.02 + 0.96 * Math.random(); this.pang[i] = (Math.random() - 0.5) * 1.3; this.prho[i] = 0.72 + 0.22 * Math.random(); seed[i] = Math.random(); }
    this.seed = seed;
    const pg = new THREE.BufferGeometry(); this.powPos = new Float32Array(TUBE_POWDER * 3);
    pg.setAttribute('position', new THREE.BufferAttribute(this.powPos, 3).setUsage(THREE.DynamicDrawUsage)); pg.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    const padd = S.particle.blending === 'add';
    this.powder = new THREE.Points(pg, new THREE.ShaderMaterial({ vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG, transparent: true, depthWrite: false,
      blending: padd ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { ...stage.shared, uFogColor: { value: new THREE.Color(S.fog[0]) }, uFog: { value: new THREE.Vector2(S.fog[1], S.fog[2]) },
        uColor: { value: new THREE.Color(S.sand) }, uSize: { value: S.style === 1 ? 0.5 : S.style >= 10 ? 0.3 : 0.4 }, uAdd: { value: padd ? 1 : 0 }, uShape: { value: S.style === 1 ? 1 : 0 }, uGain: { value: S.style >= 10 ? 0.35 : 0.95 } } }));
    this.powder.frustumCulled = false; this.powder.renderOrder = 9;
    stage.world.add(this.mesh); stage.world.add(this.rings); stage.world.add(this.powder);
    this.oi = 0; this.V = new Float32Array(this.NP); this.a = new Float32Array(this.K);
  }
  axis(fr, c, u) {      // point on the ring axis, outward radial and tangent directions
    const th = this.th0 + u * this.span, cs = Math.cos(th), sn = Math.sin(th);
    const er = fr.bin.clone().multiplyScalar(cs).addScaledVector(fr.tan, -sn);
    const et = fr.bin.clone().multiplyScalar(-sn).addScaledVector(fr.tan, -cs);
    return [c.clone().addScaledVector(er, this.rho), er, et];
  }
  update(t, fr) {
    const A = this.stage.A, f = frameIndex(A, t), K = this.K, NP = this.NP, NL = this.NL, modes = this.src.model.modes, up = fr.up;
    for (let k = 0; k < K; k++) this.a[k] = this.src.amp[f * K + k] / this.src.dispMax;
    const a = this.a, c = fr.p.clone().addScaledVector(up, this.y0), rv = this.rv;
    const cw = this.wv.map((w, k) => Math.cos(w * t + k * 1.3));
    for (let i = 0; i < NP; i++) {
      const u = i / (NP - 1); let p = 0, env = 0, v2 = 0;
      for (let k = 0; k < K; k++) { const kx = (2 * modes[k].n - 1) * Math.PI * u / 2, cs = Math.cos(kx), sn = Math.sin(kx); p += a[k] * cs * cw[k]; env += a[k] * Math.abs(cs); v2 += a[k] * a[k] * sn * sn; }
      this.V[i] = v2;
      const [ax, er] = this.axis(fr, c, u), r = rv * (1 + 0.35 * p);
      for (let j = 0; j < NL; j++) { const ph = j / NL * 2 * Math.PI, q = ax.clone().addScaledVector(er, Math.cos(ph) * r).addScaledVector(up, Math.sin(ph) * r);
        put3(this.P, (j * NP + i) * 3, q); this.I[j * NP + i] = 0.1 + 0.9 * Math.min(1, env); }
    }
    setMultiStrip(this.geo, NL, NP, this.P, this.I);
    for (let e = 0; e < 2; e++) { const [ax, er] = this.axis(fr, c, e), rr = rv * (e ? 1.08 : 1);
      for (let i = 0; i < this.NRING; i++) { const ph = i / (this.NRING - 1) * 2 * Math.PI, q = ax.clone().addScaledVector(er, Math.cos(ph) * rr).addScaledVector(up, Math.sin(ph) * rr);
        put3(this.RP, (e * this.NRING + i) * 3, q); this.RI[e * this.NRING + i] = e ? 0.5 : 1; } }
    setMultiStrip(this.ringGeo, 2, this.NRING, this.RP, this.RI);
    let vmax = 1e-6; for (let i = 0; i < NP; i++) vmax = Math.max(vmax, this.V[i]);
    for (let i = 0; i < TUBE_POWDER; i++) {
      const u = this.pu[i], vi = this.V[Math.min(NP - 1, Math.round(u * (NP - 1)))], lift = 0.55 * Math.min(1, vi / Math.max(vmax, 0.15)) * Math.abs(Math.sin(t * 17 + this.seed[i] * 50));
      const [ax, er] = this.axis(fr, c, u), rr = rv * this.prho[i] * (1 - lift), ph = -Math.PI / 2 + this.pang[i];
      put3(this.powPos, i * 3, ax.addScaledVector(er, Math.cos(ph) * rr).addScaledVector(up, Math.sin(ph) * rr));
    }
    this.powder.geometry.getAttribute('position').needsUpdate = true;
    this.c = c;
  }
  emit(st, t, t0, f, now, calm, fr) {
    const dt = t - t0, a = this.a, K = this.K, modes = this.src.model.modes;
    for (let i = 0; i < TUBE_POWDER; i++) {          // Kundt drift: du/dt = −D ∂|u|²/∂x, agitation where the air moves
      const u = this.pu[i]; let g = 0, v2 = 0;
      for (let k = 0; k < K; k++) { const m = 2 * modes[k].n - 1; g += a[k] * a[k] * m * Math.PI / 2 * Math.sin(m * Math.PI * u); v2 += a[k] * a[k] * Math.sin(m * Math.PI * u / 2) ** 2; }
      this.pu[i] = Math.min(0.995, Math.max(0.005, u - 0.06 * g * dt + Math.sqrt(2 * 0.0015 * v2 * dt) * gauss()));
    }
    const [open, er, et] = this.axis(fr, this.c, 1), tr = this.track;
    let va = 0; for (let k = 0; k < K; k++) va += a[k];
    const n0 = poisson(Math.min(1, va) * 60 * calm * (1.4 - 0.7 * st.pulseNow) * dt);
    let oi = this.oi; while (oi < tr.onsets.length && tr.onsets[oi].t <= t0) oi++;
    let burst = 0; while (oi < tr.onsets.length && tr.onsets[oi].t <= t) { burst += Math.round((16 + 44 * tr.onsets[oi].s) * calm); oi++; }
    this.oi = oi;
    for (let i = 0; i < n0 + burst; i++) {
      const th = Math.random() * 2 * Math.PI, rr = this.rv * Math.sqrt(Math.random());
      const o = open.clone().addScaledVector(er, Math.cos(th) * rr).addScaledVector(fr.up, Math.sin(th) * rr);
      (i < n0 || i % 5 ? st.dotPool : st.trailPool).push({ birth: now, life: 1.2 + Math.random() * 1.4, kind: 1, mix: Math.random(), o,
        v: et.clone().multiplyScalar(0.8 + Math.random() * (i < n0 ? 1.2 : 2.8)).addScaledVector(fr.tan, 0.6).addScaledVector(fr.up, (Math.random() - 0.3) * 0.7) });
    }
  }
}

// silver: an oscilloscope under the membrane — polar rings and spokes, a scan line that turns once per bar
// (at the tempo of the piece) and rings that flash on the beat; it measures the music like an instrument.
class ScopeGrid {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef; this.NR = 7; this.NS = 36; this.NP = 97;
    this.geo = multiStripGeometry(this.NR + this.NS, this.NP); this.P = new Float32Array((this.NR + this.NS) * this.NP * 3); this.I = new Float32Array((this.NR + this.NS) * this.NP);
    this.mesh = new THREE.Mesh(this.geo, stripMaterial(stage, S.thread, 0.022, 0.8)); this.mesh.frustumCulled = false; this.mesh.renderOrder = 3;
    stage.world.add(this.mesh);
  }
  update(t, fr) {
    const st = this.stage, A = st.A, Rm = st.sceneDef.width / 2, NP = this.NP, P = this.P, I = this.I;
    const c = fr.p.clone().addScaledVector(fr.up, -0.5), bx = fr.bin, by = fr.tan.clone().negate();
    const ph = (beatPos(A, t) / 4) % 1;
    const scan = 2 * Math.PI * (ph < 0 ? ph + 1 : ph), pz = st.pulseNow ?? 0.5, beat = st.shared.uBeat.value, en = st.energy;
    const near = a => { let d = Math.abs(((a - scan) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI); return d; };
    const put = (k, i, x, y, inten) => { const o = (k * NP + i) * 3; P[o] = c.x + bx.x * x + by.x * y; P[o + 1] = c.y + bx.y * x + by.y * y; P[o + 2] = c.z + bx.z * x + by.z * y; I[k * NP + i] = inten; };
    for (let r = 0; r < this.NR; r++) { const rad = Rm * (0.22 + 0.2 * r);
      for (let i = 0; i < NP; i++) { const a = 2 * Math.PI * i / (NP - 1), d = near(a);
        put(r, i, Math.cos(a) * rad, Math.sin(a) * rad, 0.06 + 0.1 * en + (0.3 * beat + 0.65 * Math.exp(-d * d / 0.08) * (0.3 + 0.7 * pz)) * (r % 2 ? 0.7 : 1)); } }
    for (let s = 0; s < this.NS; s++) { const a = 2 * Math.PI * s / this.NS, d = near(a), lit = Math.exp(-d * d / 0.015) * (0.35 + 0.65 * pz), k = this.NR + s;
      for (let i = 0; i < NP; i++) { const rad = Rm * (0.12 + 1.32 * i / (NP - 1)); put(k, i, Math.cos(a) * rad, Math.sin(a) * rad, (s % 3 ? 0.03 : 0.07) + 0.9 * lit * (1 - i / NP * 0.5)); } }
    setMultiStrip(this.geo, this.NR + this.NS, NP, P, I);
  }
}

// the nodal lines of the mode that dominates this moment, drawn on the membrane: circles where J_m(α r / R) = 0
// (the zeros of the lower overtones of the same m) and m diameters where its angular factor vanishes. This is
// where the Chladni sand collects — the physics made visible.
// 和弦罗盘: the chord heard now, as a short arc of light just outside the membrane's rim, placed on the circle of
// fifths of the piece's key. The key's home chord sits at the far side of the rim as seen from the camera (the top of
// the ellipse, marked by a faint tick); each step round the circle of fifths is 30° — the dominant one step to the
// right, the subdominant one to the left — so a cadence is seen travelling home. Major chords ride the outer track,
// minor chords the inner one beside their relative major. The arc glides to each new chord (shortest way round) and
// flares briefly on the change; it fades out where there is no clear chord (drums, noise, silence).
class ChordCompass {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef; this.NP = 28; this.NT = 6; this.Rm = S.width / 2;
    this.geo = multiStripGeometry(2, this.NP); this.P = new Float32Array(2 * this.NP * 3); this.I = new Float32Array(2 * this.NP);
    this.mesh = new THREE.Mesh(this.geo, stripMaterial(stage, S.thread, 0.1, 0.95)); this.mesh.frustumCulled = false; this.mesh.renderOrder = 9;
    stage.world.add(this.mesh);
    this.pos = 0; this.rad = 1; this.vis = 0; this.flare = 0; this.last = -2; this.phi = null;
  }
  update(t, fr, dt) {
    const A = this.stage.A, ch = A.chord; if (!ch || !A.key) { this.mesh.visible = false; return; }
    const k = Math.max(0, Math.min(ch.length - 1, Math.floor(t * (A.harmRate || 10)))), c = ch[k], conf = A.chordConf ? A.chordConf[k] : 1;
    dt = Math.min(0.1, Math.max(0, dt || 0.016));
    const cam = this.stage.camera, c0 = fr.p, d = c0.clone().sub(cam.position);
    const phiT = Math.atan2(d.dot(fr.tan), d.dot(fr.bin));
    if (this.phi == null) this.phi = phiT; else { let e = phiT - this.phi; e -= 2 * Math.PI * Math.round(e / (2 * Math.PI)); this.phi += e * Math.min(1, dt * 4); }
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), tng = fr.bin.clone().multiplyScalar(-Math.sin(this.phi)).addScaledVector(fr.tan, Math.cos(this.phi));
    const sgn = tng.dot(right) >= 0 ? 1 : -1;
    const want = c >= 0 && conf > 0.05 ? Math.min(1, 0.6 + 0.6 * conf) : 0;
    this.vis += (want - this.vis) * Math.min(1, dt * (want > this.vis ? 5 : 2.5));
    if (c >= 0) {
      const root = c % 12, rel = c >= 12 ? (root + 3) % 12 : root, tonic = A.key.mode ? (A.key.tonic + 3) % 12 : A.key.tonic;
      let p = ((rel - tonic) * 7) % 12; p = (p + 12) % 12; if (p > 6) p -= 12;
      if (c !== this.last) { if (this.last >= 0) this.flare = 1; this.last = c; }
      let e = p - this.pos; e -= 12 * Math.round(e / 12); this.pos += e * Math.min(1, dt * 7);
      this.rad += ((c >= 12 ? 0 : 1) - this.rad) * Math.min(1, dt * 7);
    }
    this.flare = Math.max(0, this.flare - dt * 2.2);
    if (this.vis < 0.02) { this.mesh.visible = false; return; }
    this.mesh.visible = true;
    const up = fr.up, R = this.Rm * (1.2 + 0.08 * this.rad), y = this.stage.sceneDef.id === 'tide' || this.stage.sceneDef.id === 'reef' ? 0.35 : 0.12, span = 0.34 + 0.08 * this.flare, NP = this.NP, P = this.P, I = this.I;
    const at = (th, r, o) => { const q = c0.clone().addScaledVector(fr.bin, Math.cos(th) * r).addScaledVector(fr.tan, Math.sin(th) * r).addScaledVector(up, y); put3(P, o, q); };
    const th0 = this.phi + sgn * this.pos * Math.PI / 6, inten = this.vis * (0.55 + 0.45 * this.flare);
    for (let i = 0; i < NP; i++) { const u = i / (NP - 1), w = Math.sin(Math.PI * u); at(th0 + (u - 0.5) * span, R, i * 3); I[i] = inten * (0.25 + 0.75 * w); }
    // the home tick: a short faint radial mark at the top of the rim
    for (let i = 0; i < NP; i++) { const u = i / (NP - 1); at(this.phi, this.Rm * (1.16 + 0.16 * u), (NP + i) * 3); I[NP + i] = this.vis * 0.28 * Math.sin(Math.PI * u) * (A.key.conf > 0.15 ? 1 : 0.4); }
    setMultiStrip(this.geo, 2, NP, P, I);
  }
}
class NodalLines {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef; this.NS = 11; this.NP = 97;
    this.geo = multiStripGeometry(this.NS, this.NP); this.P = new Float32Array(this.NS * this.NP * 3); this.I = new Float32Array(this.NS * this.NP);
    this.mesh = new THREE.Mesh(this.geo, stripMaterial(stage, S.style === 1 ? S.colC : S.sand, 0.03, 0.85)); this.mesh.frustumCulled = false; this.mesh.renderOrder = 9;
    stage.world.add(this.mesh); this.level = 0; this.key = -1;
  }
  update(t, fr) {
    const st = this.stage, A = st.A, M = A.modal, K = M.K, f = Math.max(0, Math.min(A.nFrames - 1, Math.round(t * A.fps)));
    let best = -1, bv = 0, sum = 0;
    // the strongest overtone: the fundamental (0,1) has no node inside the rim, so it is left out of the choice
    for (let k = 0; k < K; k++) { const md = M.modes[k], v = M.amp[f * K + k] * md.amp * md.radialMax; sum += v; if (md.m === 0 && md.n === 1) continue; if (v > bv) { bv = v; best = k; } }
    const share = sum > 0 ? bv / sum : 0, strength = Math.min(1, bv / (M.dispMax * 0.12));
    if (best !== this.key) { this.key = best; this.level *= 0.3; }
    const target = Math.max(0, Math.min(1, (share - 0.1) / 0.25)) * strength;
    this.level += (target - this.level) * 0.12;
    const P = this.P, I = this.I, NP = this.NP; let s = 0; I.fill(0);
    const md = best >= 0 ? M.modes[best] : null, slice = st.sliceAngle(t);
    if (md && this.level > 0.01) {
      const circles = M.modes.filter(o => o.m === md.m && o.n < md.n && o.orient === md.orient).map(o => o.alpha / md.alpha);
      for (const rc of circles.slice(0, 5)) { for (let i = 0; i < NP; i++) { const ph = 2 * Math.PI * i / (NP - 1); const q = st.diskPoint(fr, t, rc, ph, 0.035); P.set([q.x, q.y, q.z], (s * NP + i) * 3); I[s * NP + i] = this.level; } s++; }
      for (let j = 0; j < Math.min(md.m, 6); j++) {
        const ph0 = (md.orient === 's' ? j * Math.PI : Math.PI / 2 + j * Math.PI) / md.m - slice;
        for (let i = 0; i < NP; i++) { const u = -0.98 + 1.96 * i / (NP - 1), r = Math.abs(u), ph = ph0 + (u < 0 ? Math.PI : 0);
          const q = st.diskPoint(fr, t, r, ph, 0.035); P.set([q.x, q.y, q.z], (s * NP + i) * 3); I[s * NP + i] = this.level * (0.35 + 0.65 * Math.min(1, r * 4)); }
        s++;
      }
    }
    for (let k = s; k < this.NS; k++) for (let i = 0; i < NP; i++) P.set([fr.p.x, fr.p.y, fr.p.z], (k * NP + i) * 3);
    setMultiStrip(this.geo, this.NS, NP, P, I);
  }
}

// sound in the air: every onset leaves the stage as a pressure shell. Air carries sound c_air / c_membrane ≈ 343 / 25.5
// ≈ 13.5 times faster than the drumhead carries its waves, so on the same visual clock a shell grows 13.5 × 2π/2.405
// stage radii per cycle; its amplitude falls as 1/r (spherical spreading). Drawn where it meets the stage plane.
const AIR_RATIO = 343 / 25.5, NSHELL = 10, SHELL_NP = 129;
class SoundShells {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef, A = stage.A;
    this.list = []; for (const t of A.onsets) { const f = Math.round(t * A.fps), s = A.onsetStrength[f]; if (s > 0.15) this.list.push({ t, s, tau: stage.visAt(t) }); }
    this.geo = multiStripGeometry(NSHELL, SHELL_NP); this.P = new Float32Array(NSHELL * SHELL_NP * 3); this.I = new Float32Array(NSHELL * SHELL_NP);
    this.mesh = new THREE.Mesh(this.geo, stripMaterial(stage, S.thread, 0.06, S.style === 1 ? 0.55 : 0.5)); this.mesh.frustumCulled = false; this.mesh.renderOrder = 2;
    stage.world.add(this.mesh);
  }
  update(t, fr) {
    const st = this.stage, Rm = st.sceneDef.width / 2, tau = st.visAt(t), perCycle = K_FRONT * AIR_RATIO * Rm, rMax = 240;
    let lo = 0, hi = this.list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.list[m].t <= t) lo = m + 1; else hi = m; }
    const P = this.P, I = this.I, c = fr.p, y = GROUND_Y ?? c.y; let k = 0; I.fill(0);
    for (let i = lo - 1; i >= 0 && k < NSHELL; i--) {
      const sh = this.list[i], r = Rm + (tau - sh.tau) * perCycle; if (r > rMax) break;
      const amp = sh.s * Math.min(1, 2 * Rm / r) * (1 - r / rMax);
      for (let j = 0; j < SHELL_NP; j++) { const a = 2 * Math.PI * j / (SHELL_NP - 1), o = (k * SHELL_NP + j) * 3;
        P[o] = c.x + Math.cos(a) * r; P[o + 1] = y; P[o + 2] = c.z + Math.sin(a) * r; I[k * SHELL_NP + j] = amp; }
      k++;
    }
    for (let q = k; q < NSHELL; q++) for (let j = 0; j < SHELL_NP; j++) { const o = (q * SHELL_NP + j) * 3; P[o] = c.x; P[o + 1] = y; P[o + 2] = c.z; }
    setMultiStrip(this.geo, NSHELL, SHELL_NP, P, I);
  }
}

// the air itself: several hundred thousand motes fixed in space around the route (the camera moves through them).
// Every onset leaves the stage as a spherical sound wave at the air speed of the visual clock (13.5× the membrane's
// wave speed); a passing front pushes each mote outward and back (longitudinal displacement, Gaussian pulse) and
// the compressed shell lights up. Amplitude falls as 1/r (spherical spreading). Alone a mote is a speck; together
// they draw the sound field of the whole piece in the air.
const AIR_SH = 6;
class AirField {
  constructor(stage) {
    this.stage = stage; const S = stage.sceneDef, A = stage.A;
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const N = coarse ? 70000 : 200000;
    this.list = []; for (const t of A.onsets) { const f = Math.round(t * A.fps), s = A.onsetStrength[f]; if (s > 0.4) this.list.push({ t, s, tau: stage.visAt(t), c: null }); }   // only strong hits send a wave you can see
    const seed = new Float32Array(N * 4), rnd = mulberry(77);
    for (let i = 0; i < N; i++) { seed[i * 4] = rnd(); seed[i * 4 + 1] = rnd(); seed[i * 4 + 2] = rnd(); seed[i * 4 + 3] = rnd(); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    const ink = S.style === 1, add = !ink;
    this.u = { ...stage.shared, uSh: { value: Array.from({ length: AIR_SH }, () => new THREE.Vector4(0, 0, 0, -1)) }, uShA: { value: new Float32Array(AIR_SH) },
      uY0: { value: 0 }, uColA: { value: new THREE.Color(S.particle.a) }, uColB: { value: new THREE.Color(S.particle.b) }, uRm: { value: S.width / 2 },
      uBase: { value: 0 }, uHgt: { value: S.id === 'tide' ? 14 : ink ? 26 : 46 }, uInk: { value: ink ? 1 : 0 } };
    this.pts = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: /* glsl */`
attribute vec4 aSeed; uniform vec3 uCam; uniform float uTime, uEnergy, uBeat, uPixel, uY0, uRm, uBase, uHgt; uniform vec4 uSh[${AIR_SH}]; uniform float uShA[${AIR_SH}];
varying float vB, vMix, vR;
void main() {
  const float BOX = 400.0;
  vec2 w = uCam.xz + (fract((aSeed.xz * BOX - uCam.xz) / BOX) - 0.5) * BOX;          // world-fixed, wrapped round the camera
  vec3 p = vec3(w.x, uY0 - 3.0 + uHgt * pow(aSeed.y, 2.4), w.y);                   // densest near the stage plane
  float s = aSeed.w * 40.0;
  p += vec3(sin(uTime * 0.11 + s), 0.35 * sin(uTime * 0.07 + s * 1.7), cos(uTime * 0.09 + s * 1.3)) * 0.9;   // the air never stands still
  float lit = 0.0;
  for (int i = 0; i < ${AIR_SH}; i++) { vec4 S = uSh[i]; if (S.w < 0.0) continue;
    vec3 d = p - S.xyz; float D = length(d) + 1e-3, W = 1.4 + 0.018 * S.w, x = (D - S.w) / W;
    if (abs(x) > 3.5) continue;
    float g = exp(-x * x), a = uShA[i];
    p += d / D * a * g * (3.2 + 0.03 * S.w);                                        // pushed outward as the front passes
    lit += a * g * g * (1.0 + 0.8 * max(-x, 0.0)) * 3.0;   // a thin bright front, dark before and after                                      // the compressed shell glows
  }
  vec4 mv = viewMatrix * vec4(p, 1.0); float dist = -mv.z;
  vB = (uBase + lit * 2.6) * smoothstep(1.5, 7.0, dist) * exp(-dist / 260.0);
  vMix = aSeed.z; vR = aSeed.w;
  if (vB < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }   // at rest a mote is not drawn at all
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.0, uPixel * (1.0 + 1.3 * aSeed.w + 1.5 * min(lit, 1.0)) * 1.25);    // fine specks: a pixel or two
}`,
      fragmentShader: /* glsl */`
uniform vec3 uColA, uColB; uniform float uInk; varying float vB, vMix, vR;
void main() { vec2 c = gl_PointCoord - 0.5; float r = dot(c, c) * 4.0; if (r > 1.0 || vB < 0.004) discard;
  float a = (1.0 - r) * min(vB, 2.5);
  vec3 col = mix(uColA, uColB, vMix);
  if (uInk > 0.5) gl_FragColor = vec4(col, min(a * 0.3, 0.6));
  else gl_FragColor = vec4(col * a * 0.55, 1.0); }` }));
    this.pts.frustumCulled = false; this.pts.renderOrder = 3; stage.world.add(this.pts);
    this.n = N; this.frac = 1;
  }
  setFrac(f) { this.frac = f; this.pts.geometry.setDrawRange(0, Math.round(this.n * f)); }   // seeds are random: any prefix is a uniform sample
  update(t, fr) {
    const st = this.stage, Rm = st.sceneDef.width / 2, tau = st.visAt(t), perCycle = K_FRONT * AIR_RATIO * Rm, rMax = 380;
    let lo = 0, hi = this.list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.list[m].t <= t) lo = m + 1; else hi = m; }
    const U = this.u.uSh.value, A = this.u.uShA.value; let k = 0;
    for (let i = lo - 1; i >= 0 && k < AIR_SH; i--) {
      const sh = this.list[i], r = Rm * 0.6 + (tau - sh.tau) * perCycle; if (r > rMax) break;
      const c = sh.c || (sh.c = st.frameAt(sh.t).p.clone());                        // the wave leaves from where the stage was
      U[k].set(c.x, c.y + 0.5, c.z, r); A[k] = sh.s * Math.min(1, 1.6 * Rm / r) * (1 - r / rMax) * (st.reduceMotion ? 0.5 : 1); k++;
    }
    for (; k < AIR_SH; k++) U[k].w = -1;
    this.u.uY0.value = GROUND_Y ?? fr.p.y;
  }
}

// beats you can see: an arch over the field at every beat of the tempo grid (brighter on accents and downbeats),
// lit as the playhead passes through it; and tall faint arches at section boundaries. The beat arches follow the
// local pulse, so flowing music keeps only its phrase arches.
const GATE_MAX = 44, GATE_NP = 41;
class BeatGates {
  constructor(stage) {
    this.stage = stage; const A = stage.A, S = stage.sceneDef;
    const acc = t => { const f = Math.round(t * A.fps); let m = 0; for (let g = Math.max(0, f - 4); g <= Math.min(A.nFrames - 1, f + 4); g++) m = Math.max(m, A.onsetStrength[g]); return m; };
    const beats = A.beats.map((t, i) => ({ t, i, a: acc(t) }));
    const ph = [0, 0, 0, 0]; beats.forEach(b => { ph[b.i % 4] += b.a; });
    const down = ph.indexOf(Math.max(...ph));
    this.list = beats.map(b => ({ t: b.t, a: b.a, down: b.i % 4 === down, kind: 0 }))
      .concat(A.sections.slice(1).map(t => ({ t, a: 1, down: true, kind: 1 }))).sort((x, y) => x.t - y.t);
    this.beatOk = A.beatReliable ? 1 : 0.45;
    this.geo = multiStripGeometry(GATE_MAX, GATE_NP); this.P = new Float32Array(GATE_MAX * GATE_NP * 3); this.I = new Float32Array(GATE_MAX * GATE_NP);
    this.mesh = new THREE.Mesh(this.geo, stripMaterial(stage, S.thread, 0.045, S.style === 1 ? 0.85 : 0.75)); this.mesh.frustumCulled = false; this.mesh.renderOrder = 7;
    stage.world.add(this.mesh);
  }
  update(t) {
    const st = this.stage, A = st.A, Rm = st.sceneDef.width / 2; let g = 0;
    this.I.fill(0);
    for (const b of this.list) {
      if (b.t < t - 1.2) continue; if (b.t > t + 7.5 || g >= GATE_MAX) break;
      const pulse = at(A.pulse, b.t), dtb = b.t - t;
      const fade = dtb >= 0 ? Math.exp(-dtb / 3.2) : Math.exp(dtb / 0.45), flash = Math.exp(-Math.abs(dtb) * 7);
      let I;
      if (b.kind === 1) I = 0.35 * fade + 0.6 * flash;
      else I = (0.25 + 0.75 * Math.min(1, b.a * 1.4)) * (b.down ? 1 : 0.6) * pulse * this.beatOk * (0.55 * fade + 0.9 * flash);
      if (I < 0.015) continue;
      const fr = st.frameAt(b.t), wR = Rm * (b.kind ? 1.32 : 1.12), hR = Rm * (b.kind ? 1.05 : b.down ? 0.62 : 0.42);
      for (let i = 0; i < GATE_NP; i++) {
        const a = Math.PI * i / (GATE_NP - 1), o = (g * GATE_NP + i) * 3;
        put3(this.P, o, fr.p.clone().addScaledVector(fr.bin, Math.cos(a) * wR).addScaledVector(fr.up, Math.sin(a) * hR - 0.05));
        this.I[g * GATE_NP + i] = Math.min(1, I) * (0.35 + 0.65 * Math.sin(a));
      }
      g++;
    }
    for (let k = g; k < GATE_MAX; k++) for (let i = 0; i < GATE_NP; i++) put3(this.P, (k * GATE_NP + i) * 3, st.frameAt(t).p);
    setMultiStrip(this.geo, GATE_MAX, GATE_NP, this.P, this.I);
  }
}

// ------------------------------------------------------------------ particle heads & their lines
const HEAD_VERT = /* glsl */`
${PATHFIELD_GLSL}
${MOTION_GLSL}
attribute vec2 aCorner;
uniform float uSize, uBeat, uDustA, uBurstA, uFocusD, uAper, uShut, uNeedle;
varying vec2 vUv; varying float vA, vMix, vSeed, vH, vDepth, vBok, vNd, vL;
void main() {
  float age = uTime - (aP1.y > 0.5 ? uLag : 0.0) - aP0.x, life = aP1.x;
  if (age < 0.0 || age > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }
  // motion blur: where the particle was half a frame earlier (a 180° shutter, on the particle's own clock)
  float shT = uShut > 0.0 ? uShut : uNeedle;   // a needle spark is oriented along its own path: a shape, not a blur
  vec3 pPrev = (aP1.y > 0.5 && shT > 0.0) ? motion(max(age - shT, 0.0)) : vec3(0.0);
  gLand = -1.0; gVn = 0.0;
  vec3 p = motion(age);
  vec4 c = projectionMatrix * viewMatrix * vec4(p, 1.0);
  float dust = (aP1.y < 0.5 && aP1.z < 0.05) ? 0.5 : 1.0;      // particles that make up the membrane itself are finer
  // at contact the kinetic energy lost, ½(1 − e²) v_n², flashes as light; an ink drop that soaks in spreads like
  // a diffusing blot, radius ∝ √t, and pales as it spreads
  float flash = gLand >= 0.0 ? exp(-gLand * 7.0) * min(1.0, gVn * 0.35) * (1.0 - uRest * uRest) * 0.8 : 0.0;
  float blot = (gLand >= 0.0 && uRest < 0.01) ? 1.0 + 1.3 * sqrt(gLand) : 1.0;
  float r = uSize * dust * blot * (0.6 + 0.8 * fract(aP0.w * 7.13)) * (1.0 + 0.12 * uBeat) * pxPerWorld(c);
  float vis = smoothstep(0.35, 0.9, r) * (dust < 1.0 ? uDustA : (aP1.y > 0.5 ? uBurstA : 1.0));   // sub-pixel particles fade instead of smearing
  r = clamp(r, 0.8, 5.5);
  // depth of field: the lens is focused on the membrane; nearer and farther particles spread into soft discs
  // (circle of confusion ∝ |d − f| / d) that keep their total light, so they dim as they grow — bokeh
  float coc = uAper * abs(c.w - uFocusD) / max(c.w, 0.5) * uRes.y * 0.018, rb = max(r, min(coc, 26.0));
  vBok = smoothstep(r + 0.5, r + 4.0, rb);
  vis *= clamp(pow(r / rb, 1.5) * 1.5, 0.06, 1.0);
  r = rb;
  // the disc is drawn out along its own path on screen (object motion; the camera's is the temporal AA's job), its
  // light spread over the streak so a fast particle is not brighter, only longer
  vec2 sd = vec2(0.0);
  if (aP1.y > 0.5 && shT > 0.0) { vec4 c0 = projectionMatrix * viewMatrix * vec4(pPrev, 1.0); if (c0.w > 0.05) sd = (c.xy / c.w - c0.xy / c0.w) * 0.5 * uRes; }
  float sl = min(length(sd), 90.0), ext = uNeedle > 0.0 ? 0.0 : 0.5 * sl;
  vec2 dir = sl > 0.5 ? sd / max(length(sd), 1e-4) : vec2(1.0, 0.0), perp = vec2(-dir.y, dir.x);
  vNd = (uNeedle > 0.0 && sl > 0.6) ? 1.0 : 0.0;   // hard-edged needle: fixed length and width, its light not spread
  vec2 off = (dir * aCorner.x * (r * (1.0 + 2.4 * vNd) + ext) + perp * aCorner.y * r * (1.0 - 0.62 * vNd)) - dir * ext;   // centred between the two positions
  vis *= r / (r + ext);
  c.xy += off * 2.0 / uRes * c.w;
  gl_Position = c;
  vUv = aCorner; vMix = aP1.w; vSeed = aP0.w; vH = gH; vDepth = c.w;
  float l = age / life; vL = l;
  vA = smoothstep(0.0, 0.05, age) * pow(1.0 - l, 1.2) * vis * smoothstep(0.5, 2.0, c.w) * (1.0 + flash) / (blot * blot * 0.6 + 0.4);
}`;
const HEAD_FRAG = /* glsl */`
uniform vec3 uColA, uColB, uFogColor; uniform vec2 uFog; uniform float uShape, uAdd, uEnergy, uGain, uHeat;
varying vec2 vUv; varying float vA, vMix, vSeed, vH, vDepth, vBok, vNd, vL;
${NOISE_GLSL}
${BB_GLSL}
void main() {
  float d = length(vUv), a;
  if (uShape > 4.5) { float ang = vSeed * 6.28 + vL * (2.0 + 5.0 * vSeed); vec2 q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * vUv;   // a peach petal, tumbling: it turns face and edge to the eye
    float y = q.y * 0.5 + 0.5, w = (0.95 * sqrt(max(y, 0.0)) * (1.0 - 0.55 * y * y) + 0.05) * 0.62;
    a = (1.0 - smoothstep(w - 0.06, w + 0.03, abs(q.x))) * (1.0 - smoothstep(0.93, 1.0, abs(q.y))) * (0.55 + 0.45 * abs(cos(vSeed * 20.0 + vL * 14.0))); }
  else if (uShape > 3.5) a = vNd > 0.5 ? (1.0 - smoothstep(0.45, 1.0, abs(vUv.y))) * (1.0 - smoothstep(0.15, 1.0, abs(vUv.x))) * (1.0 + 0.6 * exp(-vUv.x * vUv.x * 30.0)) : smoothstep(1.0, 0.62, d);   // needle spark: hot core, hard edges
  else if (uShape < 0.5) a = smoothstep(1.0, 0.62, d) + 0.12 * exp(-d * d * 2.0);            // crisp core, faint rim
  else if (uShape < 1.5) { float n = vnoise(vUv * 3.4 + vSeed * 13.0); a = smoothstep(0.98, 0.78, d + (n - 0.5) * 0.22) * (0.72 + 0.28 * smoothstep(0.75, 0.15, d)); } // ink: a crisp brush-tip dot, denser at its heart
  else if (uShape < 2.5) a = smoothstep(1.0, 0.5, d) + 0.3 * smoothstep(0.14, 0.0, abs(vUv.x)) * smoothstep(1.0, 0.0, abs(vUv.y));
  else { float ang = vSeed * 6.28; vec2 q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * vUv;   // gold leaf: a torn, tumbling flake
    vec2 e = abs(q) - vec2(0.42, 0.78) + 0.12 * (vnoise(q * 4.0 + vSeed * 7.0) - 0.5);
    float shape = 1.0 - smoothstep(-0.08, 0.04, max(e.x, e.y));
    float glint = pow(abs(sin(vSeed * 40.0 + vDepth * 0.15 + uEnergy * 3.0)), 6.0);            // it catches the light as it turns
    a = shape * (0.35 + 0.65 * glint) + 0.25 * glint * exp(-d * d * 1.5); }
  float bokeh = smoothstep(1.0, 0.86, d) * (0.7 + 0.3 * smoothstep(0.55, 0.92, d)) * (0.92 + 0.08 * vnoise(vUv * 3.0 + vSeed * 9.0));   // a lens disc: flat, a brighter rim
  a = mix(a, bokeh, vBok);
  float shade = 0.78 + 0.5 * clamp(vH * 2.0, -0.45, 0.45);        // same light as the surface: crests brighter
  vec3 col = mix(uColA, uColB, vMix) * shade * uGain;
  if (uHeat > 0.5) { float T = mix(2900.0, 950.0, pow(vL, 0.6)) * (0.9 + 0.2 * vSeed); col = bbody(T) * clamp(pow(T / 1700.0, 4.0), 0.05, 1.2) * uGain; }   // a spark cools as it flies: white, yellow, orange, red, out
  float f = smoothstep(uFog.x, uFog.y, vDepth), alpha = a * vA;
  if (uAdd > 0.5) col *= 1.0 - f; else { col = mix(col, uFogColor, f); alpha *= 1.0 - 0.7 * f; }
  if (alpha < 0.02 || any(isnan(col)) || isnan(alpha)) discard;
  gl_FragColor = vec4(clamp(col, 0.0, 8.0), min(alpha, 1.0));
}`;
const TRAIL_VERT = /* glsl */`
#define SEG_F ${SEG}.0
${PATHFIELD_GLSL}
${MOTION_GLSL}
attribute float aK; attribute float aSide;
uniform float uSeg, uTrailDt, uWidth;
varying float vA, vMix, vSeed, vH, vDepth, vEdge, vU;
void main() {
  float age = uTime - (aP1.y > 0.5 ? uLag : 0.0) - aP0.x, life = aP1.x;
  if (age < 0.0 || age - SEG_F * uTrailDt > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }   // whole line hidden
  // points of the line outside the particle's lifetime collapse onto its ends (zero width), never off-screen
  float rawTau = age - aK * uTrailDt;
  float tau = clamp(rawTau, 0.0, life);
  float inside = step(0.0, rawTau) * step(rawTau, life);
  float e = uTrailDt * 0.5;
  vec3 p = motion(tau); float h = gH;
  vec3 pa = motion(max(tau - e, 0.0)), pb = motion(min(tau + e, age));
  mat4 vp = projectionMatrix * viewMatrix;
  vec4 c = vp * vec4(p, 1.0), ca = vp * vec4(pa, 1.0), cb = vp * vec4(pb, 1.0);
  float wRaw = c.w;
  c = keepFront(c, ca, cb); ca = keepFront(ca, c, cb); cb = keepFront(cb, ca, c);
  vec2 dir = (cb.xy / cb.w - ca.xy / ca.w) * uRes; float dl = length(dir);
  dir = dl > 1e-5 ? dir / dl : vec2(1.0, 0.0);
  vec2 n = vec2(-dir.y, dir.x);
  float u = aK / uSeg;
  float taper = pow(1.0 - u, 1.35);                      // thick near the particle, a fine natural end
  float wpx = uWidth * taper * pxPerWorld(c);
  float vis = smoothstep(0.15, 0.8, wpx);
  wpx = clamp(wpx, 0.7, 5.0) * inside;
  c.xy += n * aSide * wpx / uRes * c.w;
  gl_Position = c;
  vEdge = aSide; vU = u; vMix = aP1.w; vSeed = aP0.w; vH = h; vDepth = c.w;
  vA = smoothstep(0.0, 0.05, tau) * pow(1.0 - tau / life, 1.2) * (1.0 - u) * vis * inside * smoothstep(0.6, 2.5, wRaw);
}`;
const TRAIL_FRAG = /* glsl */`
uniform vec3 uColA, uColB, uFogColor; uniform vec2 uFog; uniform float uAdd, uShape, uGain, uLineGain;
varying float vA, vMix, vSeed, vH, vDepth, vEdge, vU;
${NOISE_GLSL}
void main() {
  float a = vA * smoothstep(1.0, 0.3, abs(vEdge));
  if (uShape > 0.5 && uShape < 1.5) a *= 0.45 + 0.55 * smoothstep(0.25, 0.7, vnoise(vec2(vU * 16.0, vSeed * 37.0)));  // dry brush
  float shade = 0.78 + 0.5 * clamp(vH * 2.0, -0.45, 0.45);
  vec3 col = mix(uColA, uColB, vMix) * shade * uGain * uLineGain;
  float f = smoothstep(uFog.x, uFog.y, vDepth);
  if (uAdd > 0.5) col *= 1.0 - f; else { col = mix(col, uFogColor, f); a *= 1.0 - 0.7 * f; }
  if (a < 0.01 || any(isnan(col)) || isnan(a)) discard;
  gl_FragColor = vec4(clamp(col, 0.0, 8.0), min(a, 1.0));
}`;

// explicit polylines (trajectory, light thread) drawn with the same tapered-width rule
const STRIP_VERT = /* glsl */`
attribute vec3 aPrev; attribute vec3 aNext; attribute float aSide; attribute float aU; attribute float aT;
uniform vec2 uRes; uniform float uWidth, uTime, uMode, uAhead;
varying float vA, vEdge, vDepth, vU;
float pxPerWorld(vec4 clip) { return projectionMatrix[1][1] * uRes.y * 0.5 / max(clip.w, 1e-3); }
// keep a line point in front of the camera: slide it toward its neighbour instead of letting the
// segment cross the near plane (which would smear it across the whole screen)
vec4 keepFront(vec4 c, vec4 ca, vec4 cb) {
  const float NEAR_W = 0.3;
  if (c.w >= NEAR_W) return c;
  vec4 n = ca.w > cb.w ? ca : cb;
  if (n.w <= NEAR_W) return vec4(0.0, 0.0, 2.0, 1.0);
  return mix(c, n, (NEAR_W - c.w) / (n.w - c.w));
}
void main() {
  mat4 vp = projectionMatrix * viewMatrix;
  vec4 c = vp * vec4(position, 1.0), ca = vp * vec4(aPrev, 1.0), cb = vp * vec4(aNext, 1.0);
  float wRaw = c.w;
  c = keepFront(c, ca, cb); ca = keepFront(ca, c, cb); cb = keepFront(cb, ca, c);
  vec2 dir = (cb.xy / cb.w - ca.xy / ca.w) * uRes; float dl = length(dir);
  dir = dl > 1e-5 ? dir / dl : vec2(1.0, 0.0);
  vec2 n = vec2(-dir.y, dir.x);
  float w, a;
  if (uMode < 0.5) {                     // light thread: head bright and wide, tail thins out
    w = uWidth * (0.25 + 0.75 * aU); a = pow(aU, 1.6);
  } else if (uMode < 1.5) {              // trajectory: the future is a bright dashed lead, the past a faint guide
    float age = uTime - aT;
    if (age < 0.0) { float ahead = -age; a = 0.85 * exp(-ahead / uAhead) * (0.5 + 0.5 * step(0.45, fract(ahead * 2.5))); w = uWidth * (0.6 + 0.6 * exp(-ahead / 2.0)); }
    else { a = 0.25 * exp(-age / 24.0) + 0.05; w = uWidth * 0.55; }
  } else {                               // body outline (strings, air column): brightness and width follow the local motion aT
    w = uWidth * (0.45 + 0.9 * aT); a = aT;
  }
  float wpx = w * pxPerWorld(c);
  // a thin far line fades out, except a body outline, which stays a crisp hairline so the instrument keeps its shape
  a *= (uMode > 1.5 ? 1.0 : smoothstep(0.15, 0.8, wpx)) * smoothstep(0.6, 2.5, wRaw);
  wpx = clamp(wpx, uMode > 1.5 ? 0.9 : 0.7, 6.0);
  c.xy += n * aSide * wpx / uRes * c.w;
  gl_Position = c; vA = a; vEdge = aSide; vDepth = c.w; vU = aU;
}`;
const STRIP_FRAG = /* glsl */`
uniform vec3 uColor, uFogColor; uniform vec2 uFog; uniform float uAdd, uAlpha;
varying float vA, vEdge, vDepth, vU;
void main() {
  float a = vA * uAlpha * smoothstep(1.0, 0.3, abs(vEdge));
  float f = smoothstep(uFog.x, uFog.y, vDepth);
  vec3 col = uColor;
  if (uAdd > 0.5) col *= 1.0 - f; else { col = mix(col, uFogColor, f); a *= 1.0 - 0.7 * f; }
  if (a < 0.01 || isnan(a)) discard;
  gl_FragColor = vec4(clamp(col, 0.0, 8.0), min(a, 1.0));
}`;

// distant dust and Chladni sand: plain points with a crisp core
const POINTS_VERT = /* glsl */`
uniform float uPixel, uSize;
attribute float aSeed;
varying float vSeed, vDepth;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vSeed = aSeed; vDepth = -mv.z;
  gl_PointSize = clamp(uSize * uPixel * (0.5 + fract(aSeed * 3.7)) * (40.0 / max(-mv.z, 1.0)), 1.0, 7.0);
}`;
const POINTS_FRAG = /* glsl */`
uniform vec3 uColor, uFogColor; uniform vec2 uFog; uniform float uAdd, uTime, uShape, uGain;
varying float vSeed, vDepth;
${NOISE_GLSL}
void main() {
  vec2 c = gl_PointCoord - 0.5; float d = length(c) * 2.0;
  float a = uShape > 0.5 && uShape < 1.5 ? smoothstep(1.0, 0.6, d + (vnoise(c * 5.0 + vSeed * 9.0) - 0.5) * 0.4) : smoothstep(1.0, 0.55, d);
  float tw = 0.7 + 0.3 * sin(uTime * (0.6 + fract(vSeed * 5.1) * 1.4) + vSeed * 40.0);
  float f = smoothstep(uFog.x, uFog.y * 1.6, vDepth);
  vec3 col = uColor * uGain; float alpha = a * tw * (uShape > 0.5 && uShape < 1.5 ? 0.6 : 0.85);
  if (uAdd > 0.5) col *= 1.0 - f; else { col = mix(col, uFogColor, f); alpha *= 1.0 - f; }
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
}`;

const SKY_VERT = /* glsl */`varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const SKY_FRAG = /* glsl */`
uniform vec3 uTop, uHorizon, uBottom, uMoonDir, uAurA, uAurB; uniform float uMountains, uMoon, uAurora, uTime, uEnergy, uCirrus, uNeb;
varying vec3 vDir;
${NOISE_GLSL}
${DUSK_GLSL}
void main() {
  float y = vDir.y;
  vec3 col = y > 0.0 ? mix(uHorizon, uTop, pow(y, 0.6)) : mix(uHorizon, uBottom, pow(-y, 0.5));
  if (uDusk > 0.0) col = duskSky(normalize(vDir), col);          // ink: the evening glow and clouds (落霞)
  col *= paperTex();
  if (uMountains > 0.5 && y < 0.16 && y > -0.09) {   /* the ridges never rise above 0.12: skip the noise elsewhere */
    float az = atan(vDir.z, vDir.x), wS = smoothstep(-3.1416, -2.3, az), az2 = az + 6.2832;   // blended across the ±π wrap: no step in the ridge
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float ridge = 0.02 + 0.10 * mix(fbm(vec2(az2 * (2.2 + fi * 1.4) + fi * 7.0, fi * 3.1)), fbm(vec2(az * (2.2 + fi * 1.4) + fi * 7.0, fi * 3.1)), wS) - fi * 0.025;
      float m = smoothstep(ridge + 0.004, ridge - 0.004, y) * smoothstep(-0.08, 0.02, y);
      vec3 inkc = mix(vec3(0.09, 0.10, 0.11), col, 0.55 + 0.15 * fi + 0.3 * fbm(vec2(az * 9.0, y * 30.0)));
      col = mix(col, inkc, m * (0.55 - 0.18 * fi));
    }
  }
  if (uMountains > 0.5) col = mix(col, uHorizon, smoothstep(0.0, -0.05, y) * 0.6);
  if (uAurora > 0.5 && y > 0.03 && y < 0.62) {             // glass: aurora curtains that brighten and ripple with the music
    float az = atan(vDir.z, vDir.x), wS = smoothstep(-3.1416, -2.3, az), az2 = az + 6.2832;
    for (int i = 0; i < 2; i++) {
      float fi = float(i);
      float band = mix(fbm(vec2(az2 * (2.6 + fi) + uTime * (0.025 + 0.01 * fi) + fi * 5.0, fi * 1.7)), fbm(vec2(az * (2.6 + fi) + uTime * (0.025 + 0.01 * fi) + fi * 5.0, fi * 1.7)), wS);
      float fold = mix(fbm(vec2(az2 * 14.0 + uTime * 0.12, y * 3.0 + fi)), fbm(vec2(az * 14.0 + uTime * 0.12, y * 3.0 + fi)), wS);
      float curtain = smoothstep(0.42, 0.75, band) * smoothstep(0.04, 0.16, y) * smoothstep(0.62 - 0.12 * fi, 0.22, y) * (0.55 + 0.45 * fold);
      vec3 c = mix(uAurA, uAurB, clamp(y * 2.2 + 0.25 * sin(az * 3.0 + fi), 0.0, 1.0));
      col += c * curtain * (0.16 + 0.42 * uEnergy) * (1.0 - 0.35 * fi);
    }
  }
  if (uCirrus > 0.5 && y > -0.02) {          // jade palace: faint stars, and thin cirrus drifting across the moon, lit from behind
    vec3 sd = normalize(vDir) * 420.0; vec3 ci = floor(sd); float h = fract(sin(dot(ci, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    vec3 cf = fract(sd) - 0.5; col += vec3(0.75, 0.82, 1.0) * step(0.9975, h) * smoothstep(0.32, 0.0, length(cf)) * (0.5 + 0.5 * sin(uTime * (1.0 + 3.0 * h) + h * 40.0)) * smoothstep(0.03, 0.25, y) * 0.9;
    float az = atan(vDir.z, vDir.x), md = max(dot(vDir, uMoonDir), 0.0);
    float cir = 0.0;
    // (the azimuth wraps from +π to −π: the noise is blended across that line, so the sky has no seam)
    float wS = smoothstep(-3.1416, -2.3, az), az2 = az + 6.2832;
    if (y < 0.55) { float c = mix(fbm(vec2(az2 * 3.0 + uTime * 0.006, y * 26.0) + vec2(fbm(vec2(az2 * 9.0, y * 60.0)) * 0.6, 0.0)), fbm(vec2(az * 3.0 + uTime * 0.006, y * 26.0) + vec2(fbm(vec2(az * 9.0, y * 60.0)) * 0.6, 0.0)), wS);
      cir = smoothstep(0.5, 0.78, c) * smoothstep(0.0, 0.08, y) * smoothstep(0.55, 0.12, y); }
    col = mix(col, uHorizon * 1.15, cir * 0.55) + vec3(0.55, 0.62, 0.8) * cir * (pow(md, 12.0) * 0.6 + pow(md, 200.0) * 1.2);
    float neb = uNeb > 0.0 && y > 0.03 && y < 0.9 ? smoothstep(0.42, 0.82, mix(fbm(vec2(az2 * 1.7 + 9.0, y * 4.5) + vec2(fbm(vec2(az2 * 5.0, y * 12.0)) * 0.8, 0.0)), fbm(vec2(az * 1.7 + 9.0, y * 4.5) + vec2(fbm(vec2(az * 5.0, y * 12.0)) * 0.8, 0.0)), wS)) : 0.0;   // a violet glow of high haze, lit by the city and the moon
    col += uNeb * vec3(0.28, 0.12, 0.30) * neb * smoothstep(0.03, 0.25, y) * smoothstep(0.9, 0.3, y) * (0.18 + 0.25 * md);
  }
  if (uMoon > 0.5) {
    vec3 vN1 = normalize(vDir); float d = dot(vN1, uMoonDir);   // (normalised per pixel: the interpolated direction is short between the sky's vertices, which made the disc a polygon)
    // the moon's face: dark maria and limb darkening on the disc, not a flat white circle
    vec3 m1 = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0))), m2 = cross(m1, uMoonDir); vec2 mq = vec2(dot(vN1, m1), dot(vN1, m2)) / 0.075;
    float maria = d > 0.996 ? smoothstep(0.42, 0.68, fbm(mq * 1.6 + 4.0)) * 0.32 + smoothstep(0.55, 0.8, fbm(mq * 5.0 + 9.0)) * 0.08 : 0.0, limb = sqrt(max(1.0 - dot(mq, mq), 0.0));   /* the face only on the disc */
    col += vec3(0.95, 0.97, 1.0) * (0.72 + 0.28 * limb) * (1.0 - maria) * smoothstep(0.9968, 0.9974, d) + vec3(0.35, 0.45, 0.6) * pow(max(d, 0.0), 90.0) * 0.55;
    col += vec3(0.25, 0.32, 0.45) * pow(max(d, 0.0), 12.0) * 0.35;   // the wide halo of moonlight in the haze
  }
  gl_FragColor = vec4(col, 1.0);
}`;

// ------------------------------------------------------------------ particle pools
class Pool {
  constructor(cap) {
    this.cap = cap; this.head = 0; this.dirty = [];
    this.P0 = new Float32Array(cap * 4); this.P1 = new Float32Array(cap * 4); this.O = new Float32Array(cap * 3); this.V = new Float32Array(cap * 3);
    for (let i = 0; i < cap; i++) { this.P0[i * 4] = -1e6; this.P1[i * 4] = 1; this.P0[i * 4 + 3] = Math.random(); }
    this.attrSets = [];
  }
  bind(geo) {
    const set = { aP0: new THREE.InstancedBufferAttribute(this.P0, 4), aP1: new THREE.InstancedBufferAttribute(this.P1, 4),
      aO: new THREE.InstancedBufferAttribute(this.O, 3), aVel: new THREE.InstancedBufferAttribute(this.V, 3) };
    for (const [k, a] of Object.entries(set)) { a.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(k, a); }
    geo.instanceCount = this.cap; this.attrSets.push(set);
  }
  // p: {birth, s0, v0, life, kind, flow, mix, o:[x,y,z], v:[x,y,z]}
  push(p) {
    const j = this.head; this.head = (this.head + 1) % this.cap;
    const g = p.kind === 1 ? (p.ground ?? GROUND_Y) : null;
    this.P0[j * 4] = p.kind === 1 ? p.birth - P_LAG : p.birth;   /* released particles live on the speed-ramped clock */ this.P0[j * 4 + 1] = g !== null ? g : (p.s0 || 0); this.P0[j * 4 + 2] = g !== null ? 1 : (p.v0 || 0);
    this.P1[j * 4] = p.life; this.P1[j * 4 + 1] = p.kind; this.P1[j * 4 + 2] = p.flow || 0; this.P1[j * 4 + 3] = p.mix;
    if (p.o) { this.O[j * 3] = p.o.x; this.O[j * 3 + 1] = p.o.y; this.O[j * 3 + 2] = p.o.z; }
    if (p.v) { this.V[j * 3] = p.v.x; this.V[j * 3 + 1] = p.v.y; this.V[j * 3 + 2] = p.v.z; }
    this.dirty.push(j);
  }
  clear() {
    for (let i = 0; i < this.cap; i++) this.P0[i * 4] = -1e6;
    this.head = 0; this.dirty = [];
    for (const set of this.attrSets) for (const a of Object.values(set)) { a.clearUpdateRanges?.(); a.needsUpdate = true; }
  }
  flush() {
    if (!this.dirty.length) return;
    // merge into contiguous ranges
    const d = this.dirty.sort((a, b) => a - b), ranges = []; let s = d[0], e = d[0];
    for (let i = 1; i < d.length; i++) { if (d[i] === e + 1) e = d[i]; else { ranges.push([s, e]); s = e = d[i]; } }
    ranges.push([s, e]);
    for (const set of this.attrSets) for (const a of Object.values(set)) {
      if (a.addUpdateRange) { a.clearUpdateRanges(); for (const [r0, r1] of ranges) a.addUpdateRange(r0 * a.itemSize, (r1 - r0 + 1) * a.itemSize); }
      a.needsUpdate = true;
    }
    this.dirty = [];
  }
}

function quadGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
  g.setAttribute('aCorner', new THREE.Float32BufferAttribute([-1, -1, 1, -1, 1, 1, -1, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]); return g;
}
function trailGeometry(seg) {
  const g = new THREE.InstancedBufferGeometry(), n = seg + 1, k = [], side = [], idx = [];
  for (let i = 0; i < n; i++) { k.push(i, i); side.push(-1, 1); }
  for (let i = 0; i < seg; i++) { const a = 2 * i; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 2 * 3), 3));
  g.setAttribute('aK', new THREE.Float32BufferAttribute(k, 1)); g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  g.setIndex(idx); return g;
}
function stripGeometry(n, dynamic) {
  const g = new THREE.BufferGeometry(), idx = [];
  const pos = new Float32Array(n * 2 * 3), prev = new Float32Array(n * 2 * 3), next = new Float32Array(n * 2 * 3);
  const side = new Float32Array(n * 2), u = new Float32Array(n * 2), t = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { side[2 * i] = -1; side[2 * i + 1] = 1; u[2 * i] = u[2 * i + 1] = i / (n - 1); }
  for (let i = 0; i < n - 1; i++) { const a = 2 * i; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const mk = (arr, s) => { const at_ = new THREE.BufferAttribute(arr, s); if (dynamic) at_.setUsage(THREE.DynamicDrawUsage); return at_; };
  g.setAttribute('position', mk(pos, 3)); g.setAttribute('aPrev', mk(prev, 3)); g.setAttribute('aNext', mk(next, 3));
  g.setAttribute('aSide', mk(side, 1)); g.setAttribute('aU', mk(u, 1)); g.setAttribute('aT', mk(t, 1));
  g.setIndex(idx); return g;
}
function setStripPoints(g, pts, times) {
  const n = pts.length, P = g.getAttribute('position').array, Pr = g.getAttribute('aPrev').array, Nx = g.getAttribute('aNext').array, T = g.getAttribute('aT').array;
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    for (let s = 0; s < 2; s++) { const o = (2 * i + s) * 3;
      P[o] = p.x; P[o + 1] = p.y; P[o + 2] = p.z; Pr[o] = a.x; Pr[o + 1] = a.y; Pr[o + 2] = a.z; Nx[o] = b.x; Nx[o + 1] = b.y; Nx[o + 2] = b.z;
      if (times) T[2 * i + s] = times[i]; }
  }
  for (const k of ['position', 'aPrev', 'aNext', 'aT']) g.getAttribute(k).needsUpdate = true;
}

// ------------------------------------------------------------------ impact pass (screen space, after bloom)
// strong hits send a refractive shockwave across the image from the membrane's centre; the climb into a climax
// pulls the image toward the centre (rush blur); glass splits colour at the edges; ink gets paper fibre.
// Nothing here raises overall brightness, so no flashes (photosensitivity).
const IMPACT_SHADER = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uCenter: { value: new THREE.Vector2(0.5, 0.5) }, uAspect: { value: 1 },
    uHits: { value: Array.from({ length: 4 }, () => new THREE.Vector4(-99, 0, 0, 0)) }, uRes: { value: new THREE.Vector2(1, 1) },
    uGrade: { value: new THREE.Vector3(1, 1, 1) }, uSat: { value: 1 }, uAberr: { value: 0 }, uRipple: { value: 0 }, uGrain: { value: 0 }, uPaper: { value: 0 }, uZoom: { value: 0 }, uVig: { value: 0 }, uVigCol: { value: new THREE.Color(0) }, uShock: { value: 0 }, uRays: { value: 0 }, uStreak: { value: 0 }, uStreakCol: { value: new THREE.Color(1, 1, 1) }, uFocus: { value: 0 }, uHal: { value: 0 }, uGhost: { value: 0 }, uGhostCol: { value: new THREE.Color(1, 1, 1) } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
uniform sampler2D tDiffuse; uniform float uTime, uAspect, uAberr, uRipple, uGrain, uPaper, uZoom, uVig, uShock, uRays, uStreak; uniform vec3 uStreakCol;
uniform vec2 uCenter, uRes; uniform vec4 uHits[4]; uniform vec3 uVigCol, uGrade, uGhostCol; uniform float uSat, uFocus, uHal, uGhost;
varying vec2 vUv;
${NOISE_GLSL}
float grainHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 bright(vec2 uv, float thr) { vec3 s = texture2D(tDiffuse, clamp(uv, 0.0, 1.0)).rgb; s = (any(isnan(s)) || any(isinf(s))) ? vec3(0.0) : min(s, vec3(16.0)); return max(s - thr, 0.0); }
vec3 tap(vec2 uv, vec2 dir, float ca) {
  vec3 c = texture2D(tDiffuse, uv).rgb;
  if (ca > 0.0) { c.r = texture2D(tDiffuse, uv + dir * ca).r; c.b = texture2D(tDiffuse, uv - dir * ca).b; }
  return (any(isnan(c)) || any(isinf(c))) ? vec3(0.0) : min(c, vec3(32.0));   // half-float overflow must not smear
}
void main() {
  vec2 d = vUv - uCenter; d.x *= uAspect; float r = length(d); vec2 dir = r > 1e-4 ? d / r : vec2(0.0);
  float off = 0.0;
  for (int i = 0; i < 4; i++) {
    float age = uTime - uHits[i].x; if (age < 0.0 || age > 1.4 || uHits[i].y <= 0.0) continue;
    float x = (r - age * 0.95) / (0.045 + 0.05 * age);
    off += uHits[i].y * x * exp(-x * x) * exp(-age * 2.2);
  }
  vec2 sdir = vec2(dir.x / uAspect, dir.y);
  vec2 uv = vUv + sdir * off * (0.022 + 0.02 * uShock) * uRipple;
  float ca = uAberr * (0.0012 + 0.0055 * r * r + 0.01 * abs(off)) + 0.006 * uShock * r;
  vec3 col;
  float jit = grainHash(vUv * uRes + fract(uTime * 7.13) * 91.0);
  if (uZoom > 0.002) { col = vec3(0.0); for (int k = 0; k < 8; k++) { float s = 1.0 - uZoom * 0.0045 * (float(k) + jit); col += tap(uCenter + (uv - uCenter) * s, sdir, ca); } col /= 8.0; }
  else col = tap(uv, sdir, ca);
  // light shafts: the bright stage scatters through the air toward the lens (radial march toward the stage centre)
  if (uRays > 0.002) { vec3 rs = vec3(0.0); vec2 dv = (uCenter - vUv) / 32.0; vec2 sp = vUv + dv * grainHash(vUv * uRes) ; float w = 1.0;
    int nr = uRays > 0.45 ? 32 : 12; dv *= 32.0 / float(nr); float wd = pow(0.95, 32.0 / float(nr));   // at rest a short march; full length only on hits
    for (int k = 0; k < 32; k++) { if (k >= nr) break; rs += bright(sp, 0.55) * w * 32.0 / float(nr); sp += dv; w *= wd; }
    col += min(rs * uRays * 0.07, vec3(0.3)); }
  // anamorphic streak: very bright points smear sideways, as through a cinema lens
  if (uStreak > 0.002) { vec3 st = vec3(0.0); float px = 1.0 / uRes.x;
    int ns = uStreak > 0.6 ? 12 : 7;
    for (int k = 1; k <= 12; k++) { if (k > ns) break; float kk = float(k) - 0.5 + jit, o = kk * kk * 1.6 * px, w = exp(-kk * 0.32); st += (bright(vUv + vec2(o, 0.0), 1.1) + bright(vUv - vec2(o, 0.0), 1.1)) * w; }
    col += dot(st, vec3(0.3333)) * uStreakCol * uStreak * 0.09; }
  // halation: on film, light that passes the emulsion reflects off the base and comes back as a tight warm
  // fringe around the brightest highlights — lanterns, moon, sparks get a red-orange rim, everything else is untouched
  if (uHal > 0.002) { vec3 hl = vec3(0.0); vec2 px = 1.0 / uRes;
    for (int k = 0; k < 8; k++) { float a = float(k) * 0.7854 + jit * 0.785; vec2 o = vec2(cos(a), sin(a)) * px;
      hl += bright(vUv + o * (3.0 + 2.5 * fract(jit + float(k) * 0.618)), 0.9); }   /* one jittered ring covers 3–5.5 px */
    col += dot(hl, vec3(0.3333)) / 8.0 * vec3(1.0, 0.34, 0.12) * uHal * 0.16; }
  // lens ghosts: reflections between the elements of a real lens throw faint, colour-fringed copies of a very bright
  // source along the line through the image centre, plus a thin halo ring; threshold high, so only the moon, a
  // firework or a hit light ever produces them
  if (uGhost > 0.002) { vec3 gh = vec3(0.0); vec2 cv = vec2(0.5) - vUv;
    for (int k = 0; k < 2; k++) { float sc = k == 0 ? 0.55 : -0.42; vec2 g = vUv + cv * (1.0 + sc);
      float w = smoothstep(0.62, 0.0, length((g - 0.5) * vec2(uAspect, 1.0))) * step(abs(g.x - 0.5), 0.47) * step(abs(g.y - 0.5), 0.47);   /* never sample past the frame: clamped edges make hard shapes */
      vec2 cs = cv * 0.004;
      gh += vec3(bright(g + cs, 1.6).r, bright(g, 1.6).g, bright(g - cs, 1.6).b) * w; }
    vec2 hd = length(cv) > 1e-4 ? normalize(cv) : vec2(0.0); vec2 hu = vUv + hd * 0.33;
    gh += bright(hu, 1.8) * smoothstep(0.55, 0.0, length((hu - 0.5) * vec2(uAspect, 1.0))) * step(abs(hu.x - 0.5), 0.47) * step(abs(hu.y - 0.5), 0.47) * 0.6;
    col += min(gh * uGhostCol * uGhost * 0.022, vec3(0.04)); }
  // a hit tightens the image: contrast up and the edges darken for an instant (no rise in overall brightness)
  col = mix(col, col * col * 1.6 / (col + 0.6), 0.5 * uShock);
  col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, uSat) * uGrade;     // each section has its own grade
  float v = smoothstep(0.38, 1.15, length((vUv - 0.5) * vec2(uAspect, 1.0)));
  col = mix(col, uVigCol, min(1.0, v * (uVig + 0.6 * uShock)));
  // balance: the membrane carries the physics, the world around it is context. Away from the membrane the picture
  // gives up a little saturation and moves a little toward the ground tone — more while the membrane is being struck —
  // so the eye reads the physics first and the world second, without the world going dull
  float fo = smoothstep(0.2, 0.8, r) * uFocus, lf = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(col, mix(mix(col, vec3(lf), 0.35), uVigCol, 0.16), fo);
  float gn = grainHash(floor(vUv * uRes) + floor(fract(uTime * 0.71) * 997.0)) + grainHash(floor(vUv * uRes) * 1.37 + 17.0 + floor(fract(uTime * 0.53) * 613.0));
  col += (gn - 1.0) * 0.7 * uGrain * (0.4 + 0.6 * sqrt(max(dot(col, vec3(0.3333)), 0.0)));   // fine film grain, finer in the dark
  if (uPaper > 0.0) {
    // 晕染: on raw xuan paper wet ink runs along the fibres, so every dark stroke grows a soft, ragged fringe a few
    // pixels wide — darkest nearest the stroke, broken where the fibres don't carry it
    vec2 px = 1.0 / uRes; float l0 = dot(col, vec3(0.2126, 0.7152, 0.0722)), dk = l0, sum = 0.0;
    for (int k = 0; k < 6; k++) { float a = float(k) * 1.0472 + jit * 1.0472, rr = 2.5 + 4.0 * grainHash(vUv * uRes + float(k) * 7.1);
      float lk = dot(tap(vUv + vec2(cos(a), sin(a)) * px * rr, vec2(0.0), 0.0), vec3(0.2126, 0.7152, 0.0722)); dk = min(dk, lk); sum += lk; }
    float fib = 0.55 + 0.45 * vnoise(vec2(dot(vUv * uRes, vec2(0.8, 0.6)) * 0.03, dot(vUv * uRes, vec2(-0.6, 0.8)) * 0.5));
    float bleed = clamp((l0 - dk) * 0.42 * fib + max(0.0, l0 - sum / 6.0) * 0.25, 0.0, 0.3);
    col *= 1.0 - bleed * uPaper;
    // the paper itself: a slow cloudy formation, long pale fibres, and a few dark flecks of bark in the pulp
    col *= 1.0 - uPaper * 0.07 * (fbm(vUv * uRes / 90.0) - 0.5);
    vec2 fp = vUv * uRes; float fibre = smoothstep(0.78, 0.97, vnoise(vec2(dot(fp, vec2(0.94, 0.34)) * 0.012, dot(fp, vec2(-0.34, 0.94)) * 0.9)));
    col += uPaper * 0.025 * fibre * (1.0 - smoothstep(0.3, 0.8, 1.0 - l0));
    col *= 1.0 - uPaper * 0.35 * step(0.9994, grainHash(floor(fp / 2.0) + 3.7)) * smoothstep(0.5, 0.8, l0);
  }
  gl_FragColor = vec4(col, 1.0);
}` };

const LENS_SHADER = {
  uniforms: { tDiffuse: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 }, uFringe: { value: 1 }, uFall: { value: 1 }, uSharp: { value: 1 }, uShT: { value: new THREE.Vector3(1, 1, 1) }, uHiT: { value: new THREE.Vector3(1, 1, 1) }, uFilm: { value: 0 }, uLook: { value: new THREE.Vector4(1, 0, 0, 0) }, uLook2: { value: new THREE.Vector2(0, 1) }, uP3: { value: 0 }, tMask: { value: null }, uDim: { value: 0 }, uDimPaper: { value: 0 }, uDimCol: { value: new THREE.Color() } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
uniform sampler2D tDiffuse, tMask; uniform vec2 uRes; uniform float uTime, uFringe, uFall, uSharp, uFilm, uP3, uDim, uDimPaper; uniform vec3 uDimCol; uniform vec3 uShT, uHiT; uniform vec4 uLook; uniform vec2 uLook2; varying vec2 vUv;
// tone mapping (ACES) and the sRGB transfer happen here, on each tap, instead of in a pass of their own: one full-
// screen write and read less per frame
vec3 tmo(vec3 x) { x = max(x, vec3(0.0));
#ifdef TONE_MAPPING
  x = toneMapping(x);
#endif
  return linearToOutputTexel(vec4(x, 1.0)).rgb; }
vec3 tap(vec2 uv) { return tmo(texture2D(tDiffuse, uv).rgb); }
float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec2 d = vUv - 0.5; float asp = uRes.x / uRes.y; vec2 da = d * vec2(asp, 1.0); float r2 = dot(da, da);
  vec2 sh = d * r2 * 0.0018 * uFringe;                                         // lateral colour: grows with the square of the field radius
  vec3 c = tap(vUv); if (dot(sh * uRes, sh * uRes) > 0.04) c = vec3(tap(vUv + sh).r, c.g, tap(vUv - sh).b);   // under a fifth of a pixel the split is invisible: two taps saved over most of the frame
  // contrast-adaptive sharpening: restores the edge contrast that bloom, multisampling and the upscale soften;
  // weaker where the local contrast is already high, so no halos
  vec2 px1 = 1.0 / uRes; vec3 n = tap(vUv + vec2(0.0, px1.y)), s_ = tap(vUv - vec2(0.0, px1.y)),
       e = tap(vUv + vec2(px1.x, 0.0)), w_ = tap(vUv - vec2(px1.x, 0.0));
  vec3 mn = min(c, min(min(n, s_), min(e, w_))), mx = max(c, max(max(n, s_), max(e, w_)));
  vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-3), 0.0, 1.0));
  c = clamp(c + (c * 4.0 - (n + s_ + e + w_)) * amp * 0.3 * uSharp * uLook2.y, 0.0, 1.0);
  // print-film grade: shadows lean toward the scene's cool tone, highlights toward its warm tone (split toning),
  // and a gentle print S-curve deepens the blacks and rolls the top — the 'cinema' density of the reference
  { float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c *= mix(vec3(1.0), uShT, uFilm * (1.0 - smoothstep(0.0, 0.45, l)));
    c *= mix(vec3(1.0), uHiT, uFilm * smoothstep(0.35, 0.95, l));
    c = clamp(mix(c, c * c * (3.0 - 2.0 * c), 0.22 * uFilm), 0.0, 1.0); }
  // each world's own look: saturation with vibrance (muted colours lifted more than vivid ones, so neon never
  // clips), a contrast curve about mid-grey, a black point (how deep the shadows go) and a highlight shoulder
  { float l = dot(c, vec3(0.2126, 0.7152, 0.0722)), sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    c = max(mix(vec3(l), c, uLook.x + uLook.y * (1.0 - sat)), 0.0);
    c = clamp(0.42 * pow(max(c, vec3(1e-4)) / 0.42, vec3(1.0 + uLook.z)), 0.0, 1.0);   /* contrast as a power about mid-grey: shadows keep their faint detail */
    c = max(c - uLook.w, 0.0) / (1.0 - uLook.w);
    c = mix(c, 1.0 - (1.0 - c) * (1.0 - c), uLook2.x * smoothstep(0.6, 1.0, c)); }
  float ct = 1.0 / (1.0 + r2 * 0.55); c *= mix(1.0, ct * ct, 0.55 * uFall);    // cos⁴ fall-off of a wide lens
  // the curtain call: once the sculpture stands, the world around it sinks back (night darkens, paper returns to
  // clean paper) and only the sculpture keeps its full light
  if (uDim > 0.0) { float m = texture2D(tMask, vUv).r; float lc = dot(c, vec3(0.2126, 0.7152, 0.0722)); vec3 back = uDimPaper > 0.5 ? mix(c, uDimCol, 0.6) : c * (0.24 / (1.0 + 4.0 * lc)); c = mix(c, back, uDim * (1.0 - m)); }
  // wide gamut (Display P3 screens): the picture is re-expressed in P3 so every colour looks exactly as before, then
  // only the vivid ones — fire, aurora, neon — are let out into the extra gamut the screen has; greys and soft
  // colours are untouched (same white point, so a grey is the same grey in both)
  if (uP3 > 0.0) {
    vec3 lin = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
    vec3 p3 = mat3(0.8225, 0.0332, 0.0171, 0.1774, 0.9669, 0.0724, 0.0, 0.0, 0.9108) * lin;
    float mxl = max(lin.r, max(lin.g, lin.b)), sat = (mxl - min(lin.r, min(lin.g, lin.b))) / max(mxl, 1e-4);
    lin = clamp(mix(p3, lin, uP3 * smoothstep(0.35, 0.95, sat)), 0.0, 1.0);
    c = mix(lin * 12.92, 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, lin)); }
  vec2 px = floor(vUv * uRes) + fract(uTime) * vec2(37.0, 91.0);
  c += (h12(px) + h12(px + 13.7) - 1.0) / 255.0;                                // triangular dither, ±1 LSB
  gl_FragColor = vec4(c, 1.0);
}` };


// temporal anti-aliasing: the camera is shifted by a different sub-pixel amount every frame (Halton 2,3), and each
// frame is blended with the last ones, re-projected through the depth buffer to where they now are. History is
// clipped to the 3×3 neighbourhood's colour range (in YCoCg, on a tone-mapped copy) so moving things leave no ghost.
// Thin lines, wires, roof edges and grid lines stop crawling; works on the HDR image before bloom.
const TAA_FRAG = /* glsl */`
uniform sampler2D tCur, tDepth, tHist; uniform mat4 uPrevVP, uInvVP; uniform vec2 uRes; uniform float uValid, uFeed; varying vec2 vUv;
vec3 toY(vec3 c) { return vec3(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b); }
vec3 fromY(vec3 y) { return vec3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z); }
vec3 tm(vec3 c) { c = clamp(c, 0.0, 64.0); return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 itm(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1.0 / 65.0); }
void main() {
  vec2 px = 1.0 / uRes; vec3 c = texture2D(tCur, vUv).rgb;
  if (any(isnan(c))) c = vec3(0.0);
  vec3 m1 = vec3(0.0), m2 = vec3(0.0), cT = toY(tm(c));
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec3 q = toY(tm(texture2D(tCur, vUv + vec2(float(x), float(y)) * px).rgb)); m1 += q; m2 += q * q; }
  m1 /= 9.0; m2 /= 9.0; vec3 sd = sqrt(max(m2 - m1 * m1, 0.0)), lo = m1 - 1.1 * sd, hi = m1 + 1.1 * sd;
  float d = texture2D(tDepth, vUv).r;
  vec4 wp = uInvVP * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); wp /= wp.w;
  vec4 pc = uPrevVP * wp; vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  if (uValid < 0.5 || pc.w <= 0.0 || any(lessThan(puv, vec2(0.0))) || any(greaterThan(puv, vec2(1.0)))) { gl_FragColor = vec4(c, 1.0); return; }
  vec3 h = toY(tm(texture2D(tHist, puv).rgb));
  vec3 hc = clamp(h, lo, hi);
  float mv = length((puv - vUv) * uRes);                                          // fast-moving pixels keep less history (no smear)
  float fb = uFeed * (1.0 - smoothstep(4.0, 40.0, mv) * 0.35);
  gl_FragColor = vec4(itm(fromY(mix(cT, hc, fb))), 1.0);
}`;
class TAAPass extends Pass {
  constructor() {
    super(); this.needsSwap = true; this.k = 0; this.valid = false;
    this.hist = [0, 1].map(() => new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false }));
    this.prevVP = new THREE.Matrix4(); this.invVP = new THREE.Matrix4();
    const vs = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    this.mat = new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader: TAA_FRAG, depthTest: false, depthWrite: false, uniforms: { tCur: { value: null }, tDepth: { value: null }, tHist: { value: null },
      uPrevVP: { value: this.prevVP }, uInvVP: { value: this.invVP }, uRes: { value: new THREE.Vector2(1, 1) }, uValid: { value: 0 }, uFeed: { value: 0.88 } } });
    this.quad = new FullScreenQuad(this.mat);
    this.copy = new FullScreenQuad(new THREE.ShaderMaterial({ vertexShader: vs, depthTest: false, depthWrite: false, uniforms: { t: { value: null } }, fragmentShader: 'uniform sampler2D t; varying vec2 vUv; void main() { gl_FragColor = texture2D(t, vUv); }' }));
  }
  setSize(w, h) { for (const r of this.hist) r.setSize(w, h); this.valid = false; this.mat.uniforms.uRes.value.set(w, h); }
  render(renderer, writeBuffer, readBuffer) {
    const u = this.mat.uniforms, out = this.hist[this.k], prev = this.hist[1 - this.k];
    const depth = (this.src && this.src.enabled && this.src.depth) || readBuffer.depthTexture;
    if (!depth) { this.copy.material.uniforms.t.value = readBuffer.texture; renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer); this.copy.render(renderer); return; }
    this.depth = depth;   // later passes (light in the air) read the depth through here: the buffers swap after each pass
    u.tCur.value = readBuffer.texture; u.tDepth.value = depth; u.tHist.value = prev.texture; u.uValid.value = this.valid ? 1 : 0;
    renderer.setRenderTarget(out); this.quad.render(renderer);
    this.copy.material.uniforms.t.value = out.texture; renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer); this.copy.render(renderer);
    this.k = 1 - this.k; this.valid = true;
  }
}


// light in the air: single scattering in height fog, marched along each view ray to the first surface (depth).
// Moonlight follows a forward-peaked Henyey–Greenstein phase (g ≈ 0.7: haze glows toward the moon); the lanterns
// near the camera are point lights (1/d², isotropic). Only the in-scattered light is added; the scenes' own fog
// stays as it was. 10 dithered steps per pixel — the temporal AA averages the dither away.
const VOL_FRAG = /* glsl */`
uniform sampler2D tDiffuse, tDepth; uniform mat4 uInvVP; uniform vec3 uCam, uMoonDir, uMoonC, uLampC; uniform vec4 uLampM[4];
uniform float uDens, uH, uY0, uFrame, uOn, uLampK, uLampR; varying vec2 vUv;
float hgp(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
void main() {
  vec3 col = texture2D(tDiffuse, vUv).rgb;
  if (uOn < 0.5) { gl_FragColor = vec4(col, 1.0); return; }
  float d = texture2D(tDepth, vUv).r;
  vec4 wp = uInvVP * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); wp /= wp.w;
  vec3 rd = wp.xyz - uCam; float len = min(length(rd), d >= 0.9999 ? 160.0 : 380.0); rd = normalize(rd);
  float ph = hgp(dot(rd, normalize(uMoonDir)), 0.7) * 6.0 + 0.25;
  float j = fract(sin(dot(gl_FragCoord.xy + uFrame * 7.31, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 acc = vec3(0.0); float T = 1.0, dt = len / 10.0;
  for (int i = 0; i < 10; i++) {
    vec3 x = uCam + rd * dt * (float(i) + j);
    float dens = uDens * exp(-max(x.y - uY0, 0.0) / uH);
    vec3 Ls = uMoonC * ph;
    for (int k = 0; k < 4; k++) { vec3 q = uLampM[k].xyz - x; Ls += uLampC * uLampM[k].w * uLampK / (uLampR * uLampR + dot(q, q)); }
    acc += Ls * dens * T * dt; T *= exp(-dens * dt * 0.6);
  }
  gl_FragColor = vec4(col + acc, 1.0);
}`;


// contact shadows (ambient occlusion) from the depth buffer alone: for each pixel, 8 samples on a disc of ~1 m
// (rotated every frame, so the temporal AA averages them to a smooth result) — where nearby surfaces rise above
// this one's tangent plane, less sky light reaches it. Corners, eaves, footings and the folds of the cloud sea
// darken; nothing that floats does. Off for ink (paper) and glass (translucent).
const AO_FRAG = /* glsl */`
uniform sampler2D tDiffuse, tDepth; uniform mat4 uPInv, uProj; uniform vec2 uRes; uniform float uStr, uR, uFrame; varying vec2 vUv;
vec3 vp(vec2 uv, float d) { vec4 q = uPInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return q.xyz / q.w; }
void main() {
  vec3 col = texture2D(tDiffuse, vUv).rgb; float d = texture2D(tDepth, vUv).r;
  if (uStr <= 0.0 || d >= 0.9999) { gl_FragColor = vec4(col, 1.0); return; }
  vec2 px = 1.0 / uRes; vec3 P = vp(vUv, d);
  vec3 Pr = vp(vUv + vec2(px.x, 0.0), texture2D(tDepth, vUv + vec2(px.x, 0.0)).r), Pu = vp(vUv + vec2(0.0, px.y), texture2D(tDepth, vUv + vec2(0.0, px.y)).r);
  vec3 N = normalize(cross(Pr - P, Pu - P)); if (dot(N, -P) < 0.0) N = -N;
  float rs = clamp(uR * uProj[1][1] * 0.5 * uRes.y / max(-P.z, 0.1), 2.0, 64.0);
  float rot = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2832 + uFrame * 2.399, ao = 0.0;
  for (int i = 0; i < 8; i++) { float fi = float(i), a = rot + fi * 2.39996, r = rs * sqrt((fi + 0.5) / 8.0);
    vec2 uv = vUv + vec2(cos(a), sin(a)) * r * px; vec3 S = vp(uv, texture2D(tDepth, uv).r), v = S - P; float dist = length(v);
    ao += max(dot(N, v / max(dist, 1e-4)) - 0.12, 0.0) * (1.0 - smoothstep(uR * 0.6, uR * 1.6, dist)); }
  ao = clamp(1.0 - uStr * ao / 8.0 * 1.6, 0.35, 1.0);
  gl_FragColor = vec4(col * ao, 1.0);
}`;
class AOPass extends ShaderPass {
  constructor() { super({ uniforms: { tDiffuse: { value: null }, tDepth: { value: null }, uPInv: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() }, uRes: { value: new THREE.Vector2(1, 1) }, uStr: { value: 0 }, uR: { value: 1 }, uFrame: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: AO_FRAG }); }
  setSize(w, h) { this.uniforms.uRes.value.set(w, h); }
  render(renderer, writeBuffer, readBuffer, dt, mask) { this.depth = readBuffer.depthTexture; this.uniforms.tDepth.value = this.depth; super.render(renderer, writeBuffer, readBuffer, dt, mask); }
}

// eye adaptation: every few frames the linear (pre-tone-mapping) image is sampled on a 32×18 grid and its
// log-mean luminance kept, as the eye integrates the light it receives
// what this GPU can render into: phones (iPhone Safari among them) often lack 32-bit float blending, and some lack
// 32-bit float targets altogether; half floats are the fallback that every WebGL2 device can draw and blend into
const GPU = { floatRT: true, floatBlend: true };
class LumaProbe extends Pass {
  constructor() {
    super(); this.needsSwap = false; this.rt = new THREE.WebGLRenderTarget(32, 18, { type: GPU.floatRT ? THREE.FloatType : THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tSrc: { value: null } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D tSrc; varying vec2 vUv; void main() { vec3 c = texture2D(tSrc, vUv).rgb; float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); gl_FragColor = vec4(log(max(l, 0.0) + 1e-3), 0.0, 0.0, 1.0); }' }));
    this.buf = new Float32Array(32 * 18 * 4); this.n = 0; this.logL = null;
  }
  // the read-back is asynchronous (a pixel-pack buffer and a fence): a plain readPixels makes the CPU wait for the
  // GPU to finish the whole frame, a hitch every few frames; this way the value arrives a frame or two later, free
  render(renderer, writeBuffer, readBuffer) {
    const gl = renderer.getContext();
    if (this.fence) {
      if (!this.seen) { if (gl.getSyncParameter(this.fence, gl.SYNC_STATUS) === gl.SIGNALED || ++this.wait > 30) this.seen = true; return; }   // seen signalled: read on the next frame (the browser's fast read-back path)
      this.seen = false;
      gl.deleteSync(this.fence); this.fence = null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.buf); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      let s = 0; for (let i = 0; i < 576; i++) s += this.buf[i * 4]; const v = s / 576; if (Number.isFinite(v)) this.logL = v; this.reads = (this.reads || 0) + 1;
      return;
    }
    if ((this.n++ % 6) !== 0) return;
    this.quad.material.uniforms.tSrc.value = readBuffer.texture; renderer.setRenderTarget(this.rt); this.quad.render(renderer);
    try {
      if (!this.pbo) { this.pbo = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.buf.byteLength, gl.STREAM_READ); }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.readPixels(0, 0, 32, 18, gl.RGBA, gl.FLOAT, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); this.wait = 0; gl.flush();
    } catch { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); }
  }
}

// ------------------------------------------------------------------ stage
export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    { const ex = this.renderer.extensions; GPU.floatRT = ex.has('EXT_color_buffer_float'); GPU.floatBlend = GPU.floatRT && ex.has('EXT_float_blend'); GPUCAPS.floatLinear = ex.has('OES_texture_float_linear');
      if (/[?&]lowgpu\b/.test(location.search)) { GPU.floatRT = GPU.floatBlend = GPUCAPS.floatLinear = false; } }   // ?lowgpu: try the phone fallbacks on any machine
    this.renderer.setPixelRatio(1); this._prInit = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.05, 900);
    // multisampled half-float targets: lines, strings and membrane edges stay smooth through bloom and the impact pass
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });   // 4× multisampling at every density: clean silhouettes on the membrane, roofs and lines
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // the finale's sculpture is drawn in a pass of its own over the world (depth cleared first): no mountain, tower or
    // cloud can ever stand between it and the eye, and it still shades itself correctly
    this.overlay = new THREE.Scene(); { const op = new RenderPass(this.overlay, this.camera); op.clear = false; op.clearDepth = true; this.composer.addPass(op); }
    // (no temporal AA, no motion blur, no haze pass: every frame stands sharp on its own — the user's rule)
    this.ao = null; this.taa = null; this.vol = null; this._taaN = 0; this._taaN = 0; this._vpPrev = new THREE.Matrix4(); this._camPrev = new THREE.Vector3(); this._vp = new THREE.Matrix4();
    this.probe = new LumaProbe(); this.composer.addPass(this.probe); this.eyeAdapt = 1;
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 1, 0.5, 0.2);
    this.composer.addPass(this.bloom);
    this.impact = new ShaderPass(IMPACT_SHADER); this.composer.addPass(this.impact);
    this.lens = new ShaderPass(LENS_SHADER); this.composer.addPass(this.lens);
    this.setP3(true);
    this.hits = [];
    // free look: one finger / mouse drag orbits, two fingers or wheel zoom
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enabled = false; this.controls.enableDamping = true; this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.55; this.controls.zoomSpeed = 0.8; this.controls.minDistance = 1.5; this.controls.maxDistance = 70;
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.mode = 'follow'; this.onModeChange = () => {};
    const grab = () => { if (this.mode === 'follow') this.enterFree(); };
    canvas.addEventListener('pointerdown', grab, { capture: true });
    canvas.addEventListener('wheel', grab, { capture: true, passive: true });
    this.reduceMotion = false; this.ultra = false;   // 极致画质: see setUltra
    this.cam = { pos: new THREE.Vector3(0, 3, 10), look: new THREE.Vector3(), sideS: 1, fov: 50, kick: 0 };
    this.blend = null;
    this.energy = 0; this.hitT = -99; this.hitS = 0; this.hitEnv = 0; this.lastEmitT = -1; this.pulses = [-99, -99, -99, -99];
    this.res = new THREE.Vector2(1, 1);
    window.addEventListener('resize', () => { this._prInit = true; this.resize(); }); this.resize();
  }

  resize() {
    if (this._prInit) { this._prInit = false; this.renderer.setPixelRatio(this.prCap().max); }
    const w = this._fixed ? this._fixed.W : (this.canvas.clientWidth || window.innerWidth), h = this._fixed ? this._fixed.H : (this.canvas.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h, false); this.composer.setSize(w, h);
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) if (rt.depthTexture) rt.depthTexture.dispose();   // reallocated at the new size
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio(); this.res.set(w * pr, h * pr);
    this.pixel = pr * h / 900;
    if (this.impact) { this.impact.uniforms.uAspect.value = w / h; this.impact.uniforms.uRes.value.set(w * pr, h * pr); }
    if (this.lens) this.lens.uniforms.uRes.value.set(w * pr, h * pr);
  }

  // ------------------------------------------------------------------ data → textures
  load(A) {
    this.A = A; const M = A.modal, K = M.K, F = A.nFrames;
    this.liveInit = false; this.liveDirty = null;
    this.lastEmitT = 0;
    this.disposeWorld();
    // the previous song's tables (mode amplitudes, features, path, height field) go with it: each new song used to
    // leave its own set on the GPU. Data textures keep their arrays, so anything still holding one simply re-uploads it
    if (this.common) for (const k in this.common) { const v = this.common[k] && this.common[k].value; if (v && v.isTexture && !v.isRenderTargetTexture) v.dispose(); }
    const rows = Math.ceil(F / PACK);
    const amp = new Float32Array(K * PACK * rows);
    for (let f = 0; f < F; f++) for (let k = 0; k < K; k++)
      amp[(Math.floor(f / PACK)) * K * PACK + k * PACK + (f % PACK)] = M.amp[f * K + k] * M.modes[k].amp / M.dispMax;
    this.ampN = amp;
    this.ampTex = tex(amp, K * PACK, rows, THREE.RedFormat);
    const rad = new Float32Array(256 * K); for (let k = 0; k < K; k++) rad.set(M.modes[k].radial, k * 256);
    this.radTex = tex(rad, 256, K, THREE.RedFormat);
    const feat = new Float32Array(4 * PACK * rows);
    for (let f = 0; f < F; f++) { const o = 4 * f; feat[o] = A.loud[f]; feat[o + 1] = A.low[f]; feat[o + 2] = A.brightness[f]; feat[o + 3] = A.onsetStrength[f]; }
    this.featTex = tex(feat, PACK, rows, THREE.RGBAFormat);
    // harmonic tension per frame (sensory dissonance, audio.js roughnessCurve); the live microphone path has none
    const feat2 = new Float32Array(PACK * rows); if (A.tension) feat2.set(A.tension.subarray ? A.tension.subarray(0, F) : A.tension.slice(0, F));
    this.tensTex = tex(feat2, PACK, rows, THREE.RedFormat);
    // loudness relative to this song's own range: a mastered pop song sits near full level almost all the time, so the
    // level is blended with its rank within the song — only the song's own loudest passages reach the top
    const rankMap = arr => { const srt = Float32Array.from(arr).sort(), n = srt.length, out = new Float32Array(n);
      for (let f = 0; f < n; f++) { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (srt[m] < arr[f]) lo = m + 1; else hi = m; } out[f] = 0.45 * arr[f] + 0.55 * Math.pow(lo / n, 1.3); } return out; };
    this.loudS = rankMap(smoothArr(A.loud, 0.04)); this.loudSlow = rankMap(smoothArr(A.loud, 0.008));
    // onsets per second around each moment (3 s window): dense, busy mixes release fewer particles per onset
    this.onRate = new Float32Array(F); { const W = Math.round(1.5 * A.fps), cnt = new Float32Array(F + 1);
      for (const t of A.onsets) { const f = Math.min(F - 1, Math.round(t * A.fps)); cnt[f + 1] += 1; } for (let f = 0; f < F; f++) cnt[f + 1] += cnt[f];
      for (let f = 0; f < F; f++) this.onRate[f] = (cnt[Math.min(F, f + W)] - cnt[Math.max(0, f - W)]) / (2 * W / A.fps); }
    this.slope = new Float32Array(F); for (let f = 1; f < F; f++) this.slope[f] = (this.loudSlow[f] - this.loudSlow[Math.max(0, f - 30)]) * 2;
    this.buildDrops();
    this.buildPath();
    this.buildShow();
    this.buildVisClock();
    this.buildRings();
    this.bakeField();
    this.common = {
      uFrames: { value: F }, uFps: { value: A.fps }, uFeat: { value: this.featTex }, uTens: { value: this.tensTex }, uTensOn: { value: A.tension ? 1 : 0 }, uTensA: { value: 0.32 }, uTensK: { value: 2.6 },
      uAmp: { value: this.ampTex }, uRad: { value: this.radTex },
      uModeM: { value: M.modes.map(m => m.m) }, uModeS: { value: M.modes.map(m => (m.orient === 's' ? 1 : 0)) },
      uModeW: { value: M.modes.map(m => 2 * Math.PI * m.ratio) },
      uPathP: { value: this.pathTex.P }, uPathU: { value: this.pathTex.U }, uPathB: { value: this.pathTex.B }, uHeight: { value: this.heightTex },
      uPathN: { value: this.path.n }, uPathDt: { value: PATH_DT }, uRows: { value: this.hRows }, uRowDt: { value: ROW_DT }, uCols: { value: COLS },
    };
    this.defines = { NUM_MODES: K };
    this.sandInit();
    this.buildVoiceLine();
    if (this.sceneDef) this.applyScene(this.sceneDef);
  }

  buildPath() {
    const A = this.A, n = Math.ceil(A.duration / PATH_DT) + 2;
    const loudS = smoothArr(A.loud, 0.02), brS = smoothArr(A.brightness, 0.01), densS = smoothArr(A.density, 0.02), chS = smoothArr(A.specChange, 0.02);
    // pitch only shapes the height where it is reliable; elsewhere the last reliable value is held
    const lp = A.pitch.map(p => Math.log2(Math.max(p, 40)));
    const rel = []; for (let f = 0; f < A.nFrames; f++) if (A.pitchReliable[f]) rel.push(lp[f]); rel.sort((a, b) => a - b);
    const p5 = rel.length ? rel[Math.floor(rel.length * 0.05)] : 7, p95 = rel.length ? rel[Math.floor(rel.length * 0.95)] : 9;
    const pitchHeld = new Float32Array(A.nFrames), pitchW = new Float32Array(A.nFrames); let last = 0.5;
    for (let f = 0; f < A.nFrames; f++) { if (A.pitchReliable[f]) last = Math.min(1, Math.max(0, (lp[f] - p5) / (p95 - p5 + 1e-6))); pitchHeld[f] = last; pitchW[f] = A.pitchReliable[f]; }
    const pitchS = smoothArr(pitchHeld, 0.02), relS = smoothArr(pitchW, 0.02);
    const pts = [], up = [];
    let p = new THREE.Vector3(0, 0, 0), yaw = 0, y = 0, prevBr = at(brS, 0);
    const secs = A.sections.slice(1);
    for (let i = 0; i < n; i++) {
      const t = i * PATH_DT, ld = at(loudS, t), br = at(brS, t), dn = Math.min(1, at(densS, t) / 5);
      const speed = A.live ? 3.2 + 0.6 * Math.sin(0.05 * t) : 1.9 + 3.4 * ld + 0.8 * dn;
      let turn = 0.16 * Math.sin(0.13 * t + 1.3) + 0.08 * Math.sin(0.31 * t) + 0.22 * at(chS, t) * Math.sin(2.1 * t);
      secs.forEach((s, j) => { const z = (t - s) / 1.1; turn += (j % 2 ? -1 : 1) * 0.62 * Math.exp(-0.5 * z * z); });
      turn += 0.5 * (br - prevBr) / PATH_DT; prevBr = br;
      yaw += turn * PATH_DT;
      const w = Math.min(1, at(relS, t) * 1.5), elev = (1 - 0.5 * w) * br + 0.5 * w * at(pitchS, t);
      const yT = 7.5 * (elev - 0.5) + 2.0 * (ld - 0.5);
      y += (yT - y) * (1 - Math.exp(-PATH_DT * 0.8));
      const dir = new THREE.Vector3(Math.sin(yaw), 0, -Math.cos(yaw));
      p = p.clone().addScaledVector(dir, speed * PATH_DT); p.y = y;
      pts.push(p);
      const b = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
      up.push(new THREE.Vector3(0, 1, 0).addScaledVector(b, -0.55 * turn).normalize());   // bank into turns
    }
    const tan = []; for (let i = 0; i < n; i++) tan.push(pts[Math.min(n - 1, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize());
    this.path = { pts, tan, up, n };
    // orthonormal frames, exactly as the CPU uses them, into textures for the GPU
    const rowsP = Math.ceil(n / PATH_W), P = new Float32Array(PATH_W * rowsP * 4), U = new Float32Array(PATH_W * rowsP * 4), B = new Float32Array(PATH_W * rowsP * 4);
    this.path.frames = [];
    for (let i = 0; i < n; i++) {
      const fr = this.frameRaw(i); this.path.frames.push(fr);
      P.set([fr.p.x, fr.p.y, fr.p.z, 1], i * 4); U.set([fr.up.x, fr.up.y, fr.up.z, 0], i * 4); B.set([fr.bin.x, fr.bin.y, fr.bin.z, 0], i * 4);
    }
    this.pathTex = { P: tex(P, PATH_W, rowsP, THREE.RGBAFormat), U: tex(U, PATH_W, rowsP, THREE.RGBAFormat), B: tex(B, PATH_W, rowsP, THREE.RGBAFormat) };
  }
  frameRaw(i) {
    const P = this.path, tan = P.tan[i].clone(), up0 = P.up[i];
    const bin = new THREE.Vector3().crossVectors(tan, up0).normalize(), up = new THREE.Vector3().crossVectors(bin, tan).normalize();
    return { p: P.pts[i].clone(), tan, up, bin };
  }
  frameAt(t) {
    const P = this.path, x = Math.max(0, Math.min(P.n - 1.001, t / PATH_DT)), i = Math.floor(x), f = x - i;
    const a = P.frames[i], b = P.frames[i + 1];
    const tan = a.tan.clone().lerp(b.tan, f).normalize(), up0 = a.up.clone().lerp(b.up, f).normalize();
    const bin = new THREE.Vector3().crossVectors(tan, up0).normalize(), up = new THREE.Vector3().crossVectors(bin, tan).normalize();
    return { p: a.p.clone().lerp(b.p, f), tan, up, bin };
  }
  sliceAngle(t) { return 0.55 * t; }

  // ------------------------------------------------------------------ 人声之线 (the singer's line)
  // The voice drawn as a band of light in the air above the stage: its height is the sung pitch (within this
  // singer's range), its thickness the strength of the voice, and it breaks wherever the singer breathes. It is
  // written at the membrane — the head, where the voice is now, floats just above and to one side of it — and the
  // sung line flows away across the view and fades over five and a half seconds, so a phrase can be read like a line of music,
  // its rises and falls, its held notes, its vibrato. The line lives in the stage's space at the membrane's depth and
  // turns with the camera so it is always seen side-on. It never veils the membrane: where it passes in front of it,
  // it thins to a trace. One object for every world (the journey's worlds too); each world gives it its own colour.
  buildVoiceLine() {
    if (this.voiceLine) { this.scene.remove(this.voiceLine); this.voiceLine.geometry.dispose(); this.voiceLine.material.dispose(); this.voiceLine = null; }
    const V = this.A && this.A.voice; if (!V || !V.present) return;
    const span = V.hi - V.lo, H = [], Dh = [], Tau = [], W = [], End = [], Pn = [], Sg = [], idx = [];
    const STEP = 2;   // 50 points a second: smooth enough for vibrato
    const hOf = f => { let m = 0, n = 0; for (let d = -2; d <= 2; d++) { const x = f + d; if (x >= 0 && x < V.n && V.voiced[x]) { m += V.midi[x]; n++; } } return 0.85 * Math.max(-0.12, Math.min(1.12, ((n ? m / n : V.midi[f]) - V.lo) / span)); };
    for (const ph of V.phrases) {
      const base = Tau.length, pts = [];
      for (let f = ph.i0; f <= ph.i1; f += STEP) pts.push(f); if (pts[pts.length - 1] !== ph.i1) pts.push(ph.i1);
      if (pts.length < 2) continue;
      const t0 = ph.i0 / V.fps, t1 = ph.i1 / V.fps;
      for (let j = 0; j < pts.length; j++) {
        const f = pts[j], tau = f / V.fps, h = hOf(f), fa = pts[Math.max(0, j - 1)], fb = pts[Math.min(pts.length - 1, j + 1)];
        const dh = (hOf(fb) - hOf(fa)) / Math.max(1e-3, (fb - fa) / V.fps), end = Math.min(tau - t0, t1 - tau);
        for (const sg of [-1, 1]) { H.push(h); Dh.push(dh); Tau.push(tau); W.push(V.amp[f]); End.push(end); Pn.push(h / 0.85); Sg.push(sg); }
        if (j > 0) { const a = base + (j - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      }
    }
    if (!idx.length) return;
    const g = new THREE.BufferGeometry(), f1 = (n, a) => g.setAttribute(n, new THREE.Float32BufferAttribute(a, 1));
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(Tau.length * 3), 3));
    f1('aH', H); f1('aDh', Dh); f1('aTau', Tau); f1('aW', W); f1('aEnd', End); f1('aPn', Pn); f1('aSg', Sg);
    g.setIndex(idx); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.voiceU = { uT: { value: 0 }, uR: { value: 5 }, uLife: { value: 5.5 }, uSpeed: { value: 0.62 }, uXK: { value: 1 }, uCam: { value: new THREE.Vector3() }, uHead: { value: new THREE.Vector3() },
      uAx: { value: new THREE.Vector3(1, 0, 0) }, uUp: { value: new THREE.Vector3(0, 1, 0) }, uBack: { value: new THREE.Vector3(0, 0, -1) },
      uCol: { value: new THREE.Color(1, 1, 1) }, uI: { value: 0.9 }, uInk: { value: 0 }, uOn: { value: 1 }, uPxW: { value: 0.002 }, uRes: { value: new THREE.Vector2(1, 1) }, uMem: { value: new THREE.Vector4(0, 0, 0.2, 10) } };
    const m = new THREE.ShaderMaterial({ uniforms: this.voiceU, transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
      vertexShader: /* glsl */`uniform float uT, uR, uLife, uSpeed, uPxW, uXK, uInk; uniform vec3 uCam, uHead, uAx, uUp, uBack;
attribute float aH, aDh, aTau, aW, aEnd, aPn, aSg;
varying float vSg, vA, vPn, vDepth, vHead;
void main() {
  float age = uT - aTau, ag = max(age, 0.0);
  // the head floats above the membrane's near-right edge; the sung line flows away across the view, drifting a
  // little away from the camera and swaying gently as it goes (游走)
  float x = (-0.9 + uSpeed * ag) * uXK, sway = 0.07 * sin(0.9 * aTau + 0.6 * ag) * min(1.0, ag);
  vec3 p = uHead + uAx * (uR * x) + uUp * (uR * (0.45 + aH + sway)) + uBack * (uR * (0.05 * ag + 0.18 * sin(0.37 * aTau)));
  vec3 T = normalize(uAx * uSpeed * uXK + uUp * aDh), view = normalize(uCam - p), n = normalize(cross(T, view));
  float dist = length(uCam - p);
  float life = clamp(1.0 - age / uLife, 0.0, 1.0), taper = smoothstep(0.0, 0.08, aEnd);
  float w = uR * (0.011 + 0.04 * max(aW, 0.12)) * (0.45 + 0.55 * pow(life, 0.7)) * (0.3 + 0.7 * taper);
  w *= 1.0 + 0.5 * uInk;                                            // a brush stroke on paper is broader than a line of light
  w = max(w, 1.15 * uPxW * dist);                                    // never thinner than about a pixel
  p += n * aSg * w;
  vSg = aSg; vPn = aPn; vHead = smoothstep(0.3, 0.0, age);
  vA = age < 0.0 ? 0.0 : pow(life, 1.3) * (0.55 + 0.45 * taper);
  vec4 mv = modelViewMatrix * vec4(p, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */`uniform vec3 uCol; uniform float uI, uInk, uOn; uniform vec2 uRes; uniform vec4 uMem;
varying float vSg, vA, vPn, vDepth, vHead;
void main() {
  if (vA <= 0.001) discard;
  float x = abs(vSg), aa = fwidth(vSg) * 1.2;
  float edge = 1.0 - smoothstep(1.0 - aa - 0.12, 1.0, x), core = exp(-x * x * 7.0);
  // over the membrane (and in front of it) the line thins to a trace
  vec2 q = gl_FragCoord.xy / uRes * 2.0 - 1.0; q.x = (q.x - uMem.x) * (uRes.x / uRes.y); q.y -= uMem.y;
  float veil = (1.0 - smoothstep(uMem.z * 0.85, uMem.z * 1.25, length(q))) * (1.0 - smoothstep(uMem.w - 1.0, uMem.w + 1.5, vDepth));
  float a = vA * uOn * edge * (1.0 - 0.9 * veil);
  if (uInk > 0.5) { gl_FragColor = vec4(uCol * (1.0 - 0.6 * core), min(1.0, a * 1.6) * (0.85 + 0.15 * core)); return; }    // paper: a stroke of ink, not light
  vec3 c = mix(uCol, vec3(1.0), 0.2 * clamp(vPn, 0.0, 1.0) + 0.45 * core);
  gl_FragColor = vec4(c * uI * (0.55 + 0.6 * core + 0.35 * vHead) * a, 1.0); }` });
    const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.renderOrder = 20; this.voiceLine = mesh; this.scene.add(mesh);
    this._vAx = null; this._vHof = hOf;
    if (this.sceneDef) this.voiceLook(this.sceneDef);
  }
  setVoice(V) { if (!this.A) return; this.A.voice = V; this.buildVoiceLine(); }
  // where the vocal line drew the moment τ, as seen at time t, in pixels of a W × H frame (sung lyrics fly to it):
  // the line's own vertex formula, evaluated on the CPU with this frame's uniforms. null when the line is off
  voicePoint(tau, t, W, H) {
    const U = this.voiceU, V = this.A && this.A.voice, ag = t - tau;
    if (!U || !this.voiceLine || !this._vHof || !V || U.uOn.value < 0.2 || ag < 0) return null;
    const f = Math.max(0, Math.min(V.n - 1, Math.round(tau * V.fps))), R = U.uR.value;
    const x = (-0.9 + U.uSpeed.value * ag) * U.uXK.value, sway = 0.07 * Math.sin(0.9 * tau + 0.6 * ag) * Math.min(1, ag);
    const p = this._vPt || (this._vPt = new THREE.Vector3());
    p.copy(U.uHead.value).addScaledVector(U.uAx.value, R * x).addScaledVector(U.uUp.value, R * (0.45 + this._vHof(f) + sway))
      .addScaledVector(U.uBack.value, R * (0.05 * ag + 0.18 * Math.sin(0.37 * tau)));
    p.project(this.camera); if (!(p.z > -1 && p.z < 1)) return null;
    return { x: (p.x * 0.5 + 0.5) * W, y: (0.5 - p.y * 0.5) * H };
  }
  // the viewer's lyrics: line starts the camera may cut on (null: none, or lyrics kept out of the picture)
  setLyricTimes(ts) { const L = ts && ts.length ? ts : null; if (String(L) === String(this.lyrT || null)) return; this.lyrT = L; this._shots = null; }
  // each world's voice: a colour of its own light (ink: a line of ink on the paper)
  voiceLook(def) {
    if (!this.voiceU || !this.voiceLine) return; const U = this.voiceU, id = def.id;
    const C = { silver: 0xeef4ff, ink: 0x141416, glass: 0xc6ecff, lacquer: 0xffd79e, tide: 0xfff0d8, cyber: 0xffe36a, forge: 0xfff2cc, void: 0xdcd0ff, ice: 0xbffff2, dune: 0xffd6a8, peach: 0xa8325a, reef: 0xbff6ff, ironflower: 0xffe2a8 }[id] ?? 0xffffff;
    U.uCol.value.set(C); U.uR.value = def.width / 2; U.uInk.value = id === 'ink' || id === 'peach' ? 1 : 0; U.uI.value = { silver: 0.8, glass: 0.85, cyber: 0.95, forge: 0.9, void: 0.95 }[id] ?? 0.9;
    this.voiceLine.material.blending = id === 'ink' || id === 'peach' ? THREE.NormalBlending : THREE.AdditiveBlending;
  }
  updateVoiceLine(t, dt) {
    if (!this.voiceLine) return; const U = this.voiceU, cam = this.camera, fr = this.frameAt(t);
    U.uT.value = t; U.uCam.value.copy(cam.position); U.uHead.value.copy(fr.p); U.uUp.value.copy(fr.up);
    // the line's axis: the camera's leftward direction, level with the stage, eased so a change of shot turns it smoothly
    cam.updateMatrixWorld(); const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), ax = right.negate().addScaledVector(fr.up, -right.dot(fr.up)).normalize();
    if (!this._vAx || !(dt > 0) || dt > 0.5) this._vAx = ax.clone(); else this._vAx.lerp(ax, 1 - Math.exp(-dt * 2.5)).normalize();
    U.uAx.value.copy(this._vAx); U.uBack.value.crossVectors(fr.up, this._vAx).normalize();
    if (U.uBack.value.dot(new THREE.Vector3().subVectors(fr.p, cam.position)) < 0) U.uBack.value.negate();   // away from the camera
    U.uOn.value += ((this.voiceOn === false ? 0 : 1) - U.uOn.value) * (1 - Math.exp(-(dt || 0.016) * 5));
    this.voiceLine.visible = U.uOn.value > 0.004;
    U.uXK.value = Math.max(0.5, Math.min(1, 1.05 * this.res.x / Math.max(1, this.res.y)));   // a tall frame (a phone, a vertical video): the line is written closer
    U.uRes.value.copy(this.res); U.uPxW.value = 2 * Math.tan(cam.fov * Math.PI / 360) / Math.max(1, this.res.y);
    const d = cam.position.distanceTo(fr.p), pr = fr.p.clone().project(cam);
    U.uMem.value.set(pr.x, pr.y, (U.uR.value / Math.max(0.1, d)) / Math.tan(cam.fov * Math.PI / 360), d);
  }


  // the membrane field along the trajectory, evaluated once: row = moment, column = position across the diameter
  bakeField() {
    this.disposeSculpture();
    const A = this.A, M = A.modal, K = M.K, rows = Math.ceil(A.duration / ROW_DT) + 1;
    this.hRows = rows;
    const data = new Float32Array(rows * COLS * 2);
    this.hBake = data;
    if (!A.live) for (let i = 0; i < rows; i++) this.bakeRow(i);
    const blocks = Math.ceil(rows / H_ROWS), texData = new Float32Array(blocks * COLS * H_ROWS * 2);
    for (let i = 0; i < rows; i++) for (let j = 0; j < COLS; j++) {
      const x = Math.floor(i / H_ROWS) * COLS + j, y = i % H_ROWS, o = (y * blocks * COLS + x) * 2;
      texData[o] = data[(i * COLS + j) * 2]; texData[o + 1] = data[(i * COLS + j) * 2 + 1];
    }
    this.heightTex = tex(texData, blocks * COLS, H_ROWS, THREE.RGFormat);
  }
  bakeRow(i) {
    const A = this.A, M = A.modal, K = M.K, data = this.hBake;
    const t = i * ROW_DT, f = Math.min(A.nFrames - 1, Math.round(t * A.fps)), th0 = this.sliceAngle(t), tau = this.visAt(t);
    for (let j = 0; j < COLS; j++) {
      const v = -1 + 2 * j / (COLS - 1), r = Math.abs(v), th = th0 + (v < 0 ? Math.PI : 0), ri = Math.min(255, Math.round(r * 255));
      let h = 0, env = 0;
      for (let k = 0; k < K; k++) {
        const a = M.amp[f * K + k] * M.modes[k].amp / M.dispMax; if (a < 2e-4) continue;
        const md = M.modes[k], ang = md.orient === 's' ? Math.sin(md.m * th) : Math.cos(md.m * th), s = a * md.radial[ri] * ang;
        h += s * Math.cos(2 * Math.PI * md.ratio * tau + k * 1.7); env += Math.abs(s);
      }
      const [rh, re] = this.ringAt(t, r); h += 0.6 * rh; env += 0.2 * re;   // the beat wavefronts, frozen (softened) into the field
      data[(i * COLS + j) * 2] = h; data[(i * COLS + j) * 2 + 1] = env;
    }
  }
  // ------------------------------------------------------------------ live: the tape fills as the room is heard
  // called for every analysed frame: the derived timelines are extended causally (the offline versions look both ways)
  liveFrame(f) {
    const A = this.A, fps = A.fps;
    const p = f ? f - 1 : 0;
    const lv = 0.85 * Math.pow(A.loud[f], 1.2);   // headroom: the loudest moment heard so far is not yet the loudest of the night
    this.loudS[f] = this.loudS[p] + 0.06 * (lv - this.loudS[p]); this.loudSlow[f] = this.loudSlow[p] + 0.01 * (lv - this.loudSlow[p]);
    this.slope[f] = (this.loudSlow[f] - this.loudSlow[Math.max(0, f - 30)]) * 2;
    let c = 0; for (let i = A.onsets.length - 1; i >= 0 && A.onsets[i] > (f - 3 * fps) / fps; i--) c++; this.onRate[f] = c / 3;
    const beatRate = 1.0, pz = A.pulse[f];
    this.visClock[f] = (f ? this.visClock[f - 1] : 0) + ((1 - pz) * (0.26 + 0.12 * this.loudS[f]) + pz * beatRate) / fps;
    // a low, strong onset is a drum hit: a wavefront on the head (merged within 0.15 s, lowered when dense)
    const g = f - 1, s = g >= 0 ? A.onsetStrength[g] * Math.min(1, A.low[g] * 1.4) : 0;
    if (s > 0.12) { const t = g / fps, L = this.ringList, m = L[L.length - 1];
      if (m && t - m.t < 0.15) m.a = Math.max(m.a, 0.42 * s * (0.3 + 0.7 * pz));
      else { let dense = 0; for (let j = L.length - 1; j >= 0 && t - L[j].t < 0.8; j--) dense++;
        L.push({ t, a: 0.42 * Math.min(1, s) * (0.3 + 0.7 * pz) / Math.sqrt(1 + 0.6 * dense), w: 0.075, tau: this.visClock[Math.max(0, g)] }); } }
    // per-frame textures: write the texels now, upload the touched rows once per drawn frame
    const M = A.modal, K = M.K, row = Math.floor(f / PACK);
    for (let k = 0; k < K; k++) this.ampN[row * K * PACK + k * PACK + (f % PACK)] = M.amp[f * K + k] * M.modes[k].amp;
    const o = 4 * f, fd = this.featTex.image.data; fd[o] = A.loud[f]; fd[o + 1] = A.low[f]; fd[o + 2] = A.brightness[f]; fd[o + 3] = A.onsetStrength[f];
    if (g >= 0) fd[4 * g + 3] = A.onsetStrength[g];
    (this.liveDirty ||= new Set()).add(row); if (g >= 0) this.liveDirty.add(Math.floor(g / PACK));
  }
  liveUpload(t) {
    const R = this.renderer, A = this.A, M = A.modal, K = M.K;
    if (!this.liveInit) { R.initTexture(this.ampTex); R.initTexture(this.featTex); R.initTexture(this.heightTex); this.liveInit = true; this.liveRow = 0;
      this.ampRowTex = new THREE.DataTexture(new Float32Array(K * PACK), K * PACK, 1, THREE.RedFormat, THREE.FloatType);
      this.featRowTex = new THREE.DataTexture(new Float32Array(4 * PACK), PACK, 1, THREE.RGBAFormat, THREE.FloatType);
      this.hRowTex = new THREE.DataTexture(new Float32Array(COLS * 2), COLS, 1, THREE.RGFormat, THREE.FloatType); }
    const pos = new THREE.Vector2();
    if (this.liveDirty) { for (const row of this.liveDirty) {
        this.ampRowTex.image.data.set(this.ampN.subarray(row * K * PACK, (row + 1) * K * PACK)); this.ampRowTex.needsUpdate = true;
        R.copyTextureToTexture(pos.set(0, row), this.ampRowTex, this.ampTex);
        this.featRowTex.image.data.set(this.featTex.image.data.subarray(row * 4 * PACK, (row + 1) * 4 * PACK)); this.featRowTex.needsUpdate = true;
        R.copyTextureToTexture(pos.set(0, row), this.featRowTex, this.featTex); }
      this.liveDirty.clear(); }
    // bake the field rows that are now in the past and upload each as a short strip of the height texture
    const last = Math.min(this.hRows - 1, Math.floor(((A.fDone - 2) / A.fps) / ROW_DT));
    for (; this.liveRow <= last; this.liveRow++) { const i = this.liveRow; this.bakeRow(i);
      this.hRowTex.image.data.set(this.hBake.subarray(i * COLS * 2, (i + 1) * COLS * 2)); this.hRowTex.needsUpdate = true;
      R.copyTextureToTexture(pos.set(Math.floor(i / H_ROWS) * COLS, i % H_ROWS), this.hRowTex, this.heightTex); }
  }
  // ------------------------------------------------------------------ the show: opening, sections, finale
  buildShow() {
    const A = this.A, P = this.path, lo = new THREE.Vector3(1e9, 1e9, 1e9), hi = new THREE.Vector3(-1e9, -1e9, -1e9);
    for (const fr of P.frames) { lo.min(fr.p); hi.max(fr.p); }
    this.overview = { c: lo.clone().add(hi).multiplyScalar(0.5), R: Math.max(12, hi.clone().sub(lo).length() * 0.5) };
    // sections: loudness relative to the other sections → label and colour grade
    const b = [...A.sections, A.duration], means = [];
    for (let i = 0; i < b.length - 1; i++) { let s = 0, n = 0; for (let f = Math.floor(b[i] * A.fps); f < Math.min(A.nFrames, b[i + 1] * A.fps); f++) { s += A.loud[f]; n++; } means.push(n ? s / n : 0); }
    const mn = Math.min(...means), mx = Math.max(...means);
    this.secInfo = means.map((m, i) => { const q = mx > mn ? (m - mn) / (mx - mn) : 0.5;
      const label = i === 0 ? '开场' : (i === means.length - 1 && q < 0.6) ? '尾声' : q > 0.72 ? '高潮' : q < 0.3 ? '静处' : '展开';
      return { t: b[i], end: b[i + 1], q, label, pulse: at(A.pulse, (b[i] + b[i + 1]) / 2) }; });
    this.grade = new THREE.Vector3(1, 1, 1); this.sat = 1;
  }
  sectionAt(t) { let k = 0; for (let i = 0; i < this.secInfo.length; i++) if (t >= this.secInfo[i].t) k = i; return k; }
  // whole = true: the whole route (finale); false: the start of the route, the stage large in frame (opening)
  overviewPose(spin, whole) {
    const o = this.overview, a = 0.7 + spin;
    const look = whole ? o.c.clone() : this.path.frames[0].p.clone().lerp(o.c, 0.3);
    const d = whole ? o.R * 1.15 : Math.max(14, o.R * 0.45), hz = whole ? 0.42 : 1, up = whole ? 1.05 : 0.5;
    const pos = look.clone().add(new THREE.Vector3(Math.cos(a) * d * hz, d * up, Math.sin(a) * d * hz));
    return { pos, look, fov: whole ? 44 : 48 };
  }
  // waiting before the first note: an establishing shot of the whole route, slowly turning
  enterAwait() { this.show = { mode: 'await', k: 0 }; this.mode = 'follow'; this.controls.enabled = false; this.onModeChange('follow'); }
  // play: dive from wherever the camera is onto the trajectory, while the membrane gathers out of dust
  startDive(t) {
    const look = this.controls.enabled ? this.controls.target.clone() : this.show ? this.overviewPose(0, this.show.mode === 'finale').look : (this.cam.l2 || this.cam.look).clone();
    this.show = { mode: 'dive', k: 0, from: { pos: this.camera.position.clone(), look, fov: this._fovRaw ?? this.camera.fov } };
    this.mode = 'follow'; this.controls.enabled = false; this.blend = null; this.onModeChange('follow'); this.cam.init = false;
    if (!this.dotPool) return;
    const fr = this.frameAt(t), drag = this.sceneDef.particle.drag, T = 1.9, now = t, g = (1 - Math.exp(-drag * T)) / drag;
    for (let i = 0; i < 2600; i++) {
      const target = this.diskPoint(fr, t, Math.sqrt(Math.random()) * 0.97, Math.random() * Math.PI * 2, 0.05);
      const dir = new THREE.Vector3(gauss(), Math.abs(gauss()) * 0.8 + 0.2, gauss()).normalize(), o = target.clone().addScaledVector(dir, 5 + 10 * Math.random());
      const v = target.clone().sub(o).multiplyScalar(1 / g); v.y -= 0.5 * this.sceneDef.particle.gravity * T * T / g;
      (i % 9 ? this.dotPool : this.trailPool).push({ birth: now + Math.random() * 0.4, life: T + 0.5, kind: 1, mix: Math.random(), o, v });
    }
  }
  // the end: rise above the stage and let the whole piece's field come into view
  // at: build the sculpture over that moment of the route instead of the end (the highlight clip's closing card)
  enterFinale(at = null) {
    if (this.show && this.show.mode === 'finale') return;
    if (this.sculpt && (this.sculpt.tEnd ?? null) !== at) this.disposeSculpture();
    if (this.mode === 'free') { this.mode = 'follow'; this.controls.enabled = false; this.onModeChange('follow'); }
    this.show = { mode: 'finale', k: 0, w0: this.wall || 0, from: { pos: this.camera.position.clone(), look: (this.cam.l2 || this.cam.look).clone(), fov: this._fovRaw ?? this.camera.fov } };
    { // no seam: the camera keeps the way it was moving (eased off) and its exact aim (the bank and framing it had,
      // which a plain look-at would drop in one frame), handing both over to the closing shot
      const F = this.show.from, m = new THREE.Matrix4().lookAt(F.pos, F.look, new THREE.Vector3(0, 1, 0)), q0 = new THREE.Quaternion().setFromRotationMatrix(m);
      F.dq = this.camera.quaternion.clone().multiply(q0.invert()); F.vel = this._camVel ? this._camVel.clone() : new THREE.Vector3(); if (F.vel.length() > 15) F.vel.setLength(15); }   // (a seek is not a motion)
    // 声场雕塑: the whole piece, frozen into one object above the place where it ended
    if (!this.sculpt && this.A && !this.A.live) { try { this.sculpt = buildSculpture(this, at ?? undefined); if (this.sculpt) this.overlay.add(this.sculpt.mesh); } catch (e) { console.warn(e); this.sculpt = null; } }
    if (this.sculpt) this.sculpt.a0 = null;
  }
  // 广色域: on a wide-gamut screen the canvas is a Display P3 surface (exports switch it off: files stay standard sRGB)
  setP3(on) {
    const gl = this.renderer.getContext(), can = 'drawingBufferColorSpace' in gl && typeof matchMedia === 'function' && matchMedia('(color-gamut: p3)').matches;
    const p3 = !!(on && can); this.p3 = p3;
    if ('drawingBufferColorSpace' in gl) gl.drawingBufferColorSpace = p3 ? 'display-p3' : 'srgb';
    if (this.lens) this.lens.uniforms.uP3.value = p3 ? 0.8 : 0;
  }
  // keeps `target` inside the picture seen from `cp` looking at `lt` (lt is turned in place): its angle off the axis is
  // held within kx of the half-width and ky of the half-height; `knee` (radians) rounds the limit off
  frameGuard(cp, lt, target, kx, ky, knee) {
    const f = lt.clone().sub(cp), dl = f.length(); if (dl < 1e-3) return; f.multiplyScalar(1 / dl);
    const Y = new THREE.Vector3(0, 1, 0), m = target.clone().sub(cp), vH = this.camera.fov * Math.PI / 360, hH = Math.atan(Math.tan(vH) * Math.max(0.5, this.camera.aspect));
    const soft = (a, lim) => { const e = Math.abs(a) - (lim - knee); if (e <= 0) return 0; const over = knee > 0 ? (e < 2 * knee ? e * e / (4 * knee) : e - knee) : e; return Math.sign(a) * over; };
    let r = f.clone().cross(Y); if (r.lengthSq() < 1e-6) return; r.normalize(); let u = r.clone().cross(f);
    const ax = Math.atan2(m.dot(r), m.dot(f)), tx = soft(ax, kx * hH); if (tx) f.applyAxisAngle(u, -tx);
    r = f.clone().cross(Y).normalize(); u = r.clone().cross(f);
    const ay = Math.atan2(m.dot(u), m.dot(f)), ty = soft(ay, ky * vH); if (ty) f.applyAxisAngle(r, ty);
    lt.copy(cp).addScaledVector(f, dl);
  }
  disposeSculpture() { if (!this.sculpt) return; this.overlay.remove(this.sculpt.mesh); this.sculpt.mesh.geometry.dispose(); this.sculpt.mesh.material.dispose(); this.sculpt = null; }
  updateSculpture() {
    const S = this.sculpt; if (!S) return; const sh = this.show, on = !!(sh && sh.mode === 'finale');
    S.mesh.visible = on; if (!on) return;
    const tw = (this.wall || 0) - (sh.w0 || 0), k = Math.max(0, Math.min(1, (tw - 0.8) / 3.6));
    S.U.uReveal.value = sh.card ? sh.card.rev : sh.still ? 1 : k < 1 ? 1 - (1 - k) ** 2.2 : 1.001; S.U.uCam.value.copy(this.camera.position);
    const kd = sh.still ? 1 : Math.max(0, Math.min(1, (tw - 4.6) / 3.5)); S.dim = sh.card ? sh.card.dim : kd * kd * (3 - 2 * kd);   // after it has grown, never while it grows
  }
  // the sculpture's silhouette, for the curtain call (drawn alone, white on black, at the picture's own size)
  renderSculptMask() {
    const L = this.lens.uniforms, S = this.sculpt, on = !!(S && S.mesh.visible && S.dim > 0.001);
    L.uDim.value = on ? S.dim : 0; if (!on) return;
    const r = this.renderer, sz = r.getDrawingBufferSize(new THREE.Vector2()).multiplyScalar(0.5).round();   // half size: a silhouette, filtered up
    if (!this.maskRT || this.maskRT.width !== sz.x || this.maskRT.height !== sz.y) { if (this.maskRT) this.maskRT.dispose(); this.maskRT = new THREE.WebGLRenderTarget(sz.x, sz.y, { samples: 4 }); }
    if (!this._maskMat) this._maskMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, fog: false, toneMapped: false });
    const sc = this.overlay, cam = this.camera, cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha();
    sc.overrideMaterial = this._maskMat; r.setRenderTarget(this.maskRT); r.setClearColor(0x000000, 1); r.clear(); r.render(sc, cam);
    sc.overrideMaterial = null; r.setClearColor(cc, ca); r.setRenderTarget(null);
    L.tMask.value = this.maskRT.texture; const paper = this.sceneDef.ui === 'light'; L.uDimPaper.value = paper ? 1 : 0; L.uDimCol.value.set(this.sceneDef.bg);
  }
  cancelShow() { this.show = null; }
  // a section boundary passed: the section arch bursts outward as the stage flies through it
  sectionBurst(ts) {
    const fr = this.frameAt(ts), Rm = this.sceneDef.width / 2, now = this.shared.uTime.value, calm = this.reduceMotion ? 0.5 : 1;
    for (let i = 0; i < Math.round(1800 * calm); i++) {
      const a = Math.PI * Math.random(), o = fr.p.clone().addScaledVector(fr.bin, Math.cos(a) * Rm * 1.32).addScaledVector(fr.up, Math.sin(a) * Rm * 1.05);
      const out = o.clone().sub(fr.p).normalize();
      (i % 4 ? this.dotPool : this.trailPool).push({ birth: now + Math.random() * 0.08, life: 1.4 + Math.random() * 1.6, kind: 1, mix: Math.random(), o,
        v: out.multiplyScalar(4 + 9 * Math.random()).addScaledVector(fr.tan, 1.5 + 4 * Math.random()) });
    }
  }
  updateShow(t, dtWall, playing) {
    const U = this.shared, sh = this.show;
    // future route: visible end to end in the establishing shots, only a few seconds ahead while playing
    const aheadT = this.A && this.A.live ? 0.3 : sh && sh.mode !== 'dive' ? 60 : 3.5;   // live: the future is not known yet
    U.uAhead.value += (aheadT - U.uAhead.value) * (1 - Math.exp(-dtWall * (aheadT > 10 ? 1.2 : 2.5)));
    if (sh && !this._ghost && !sh.card) sh.k = Math.min(1, sh.k + dtWall / (sh.mode === 'dive' ? 3.4 : sh.mode === 'finale' ? 4.5 : 1));
    if (sh && sh.mode === 'dive' && sh.k >= 1) this.show = null;
    // sections: burst on the boundary, colour grade eases to the new section's
    const last = this._showT ?? t; this._showT = t;
    if (playing && !this._ghost && t > last && t - last < 0.5) for (const s of this.secInfo.slice(1)) if (s.t > last && s.t <= t) this.sectionBurst(s.t);
    const si = this.secInfo[this.sectionAt(t)], q = si.q;
    const tg = new THREE.Vector3(0.93, 0.98, 1.07).lerp(new THREE.Vector3(1.08, 1.0, 0.91), q), sat = 0.8 + 0.34 * q;
    const e = 1 - Math.exp(-dtWall / 1.2); this.grade.lerp(tg, e); this.sat += (sat - this.sat) * e;
    const IU = this.impact.uniforms; IU.uGrade.value.copy(this.grade); IU.uSat.value = this.sat;
    // finale: the whole field stays visible
    const fin = this.show && this.show.mode === 'finale' ? this.show.k : 0;
    for (const r of this.ribbons) r.material.uniforms.uTrail.value = this.sceneDef.trail * (1 + 60 * fin * fin);
    return fin;
  }

  // the visual clock: how fast the membrane is seen to oscillate. Flowing music: slow, 0.3 cycles/s of the
  // fundamental. Rhythmic music: one cycle per two beats of this piece's tempo, so a fast song moves fast.
  // The frequency ratios between modes are kept; only the common slow-down factor follows the music.
  // drops: the moments where the music, after holding back, jumps to one of its loudest passages. Before each one
  // the picture inhales (charge), on it everything is let go (release). The song's biggest drop is its "moment",
  // which each world answers once with its own transformation. Known in advance because the whole song is analysed.
  buildDrops() {
    const A = this.A, F = A.nFrames, fps = A.fps, L = this.loudS, T = A.duration, drops = [];
    this.drops = drops; this.moment = null;
    if (A.live || T < 30) return;
    const cs = new Float64Array(F + 1); for (let f = 0; f < F; f++) cs[f + 1] = cs[f] + L[f];
    const mean = (a, b) => { a = Math.max(0, Math.round(a * fps)); b = Math.min(F, Math.round(b * fps)); return b > a ? (cs[b] - cs[a]) / (b - a) : 0; };
    let srt = Float32Array.from(L).sort(); const p70 = srt[Math.floor(0.7 * F)];
    const cand = [];
    for (let t = 6; t < T - 4; t += 0.1) {
      const pre = mean(t - 4, t - 0.3), post = mean(t + 0.05, t + 3), jump = post - pre;
      if (post > Math.max(0.5, p70) && jump > 0.1) cand.push({ t, sc: jump * post * (0.8 + 0.4 * t / T) });
    }
    cand.sort((a, b) => b.sc - a.sc);
    const maxN = Math.max(2, Math.min(6, Math.round(T / 32)));
    for (const c of cand) { if (drops.length >= maxN) break; if (drops.every(d => Math.abs(d.t - c.t) > 18)) drops.push({ ...c }); }
    // land each drop on the hit that opens it (strongest onset within ±0.35 s)
    for (const d of drops) { let bt = d.t, bs = -1; for (const o of A.onsets) { if (o < d.t - 0.35) continue; if (o > d.t + 0.35) break; const s = A.onsetStrength[Math.round(o * fps)]; if (s > bs) { bs = s; bt = o; } } d.t = bt;
      d.bl = Math.max(2.4, Math.min(4.5, 8 * 60 / Math.max(60, A.tempo))); }   // two bars of inhale
    drops.sort((a, b) => a.t - b.t);
    for (let i = 1; i < drops.length; i++) drops[i].bl = Math.min(drops[i].bl, (drops[i].t - drops[i - 1].t) * 0.4);
    if (drops.length) { let m = drops[0]; for (const d of drops) if (d.sc > m.sc) m = d; m.moment = true; this.moment = m; }
  }
  dropState(t) {
    let c = 0, r = 0, k = 0, d0 = null;
    for (const d of this.drops || []) {
      const a = t - (d.t - d.bl);
      if (a >= 0 && t < d.t) { const x = a / d.bl; c = Math.max(c, x * x * (3 - 2 * x) * (0.6 + 0.4 * x)); d0 = d; }
      else if (t >= d.t && t - d.t < 6) { const e = t - d.t; c = Math.max(c, Math.exp(-e / 0.1)); r = Math.max(r, Math.exp(-e / 2.4) * (d.moment ? 1 : 0.75)); k = Math.max(k, smooth01(e / 0.5) * Math.exp(-e / 3.2) * (d.moment ? 1 : 0.7)); d0 = d; }
    }
    if (this.reduceMotion) { c *= 0.5; r *= 0.5; k *= 0.5; }
    return { c, r, k, d: d0 };
  }
  dropBurst(d) {
    const fr = this.frameAt(d.t), now = this.shared.uTime.value, calm = this.reduceMotion ? 0.4 : 1, Rm = this.sceneDef.width / 2;
    const N = Math.round((d.moment ? 2000 : 1300) * calm * ({ glass: 0.7, tide: 0.8 }[this.sceneDef.id] ?? 1));
    for (let i = 0; i < N; i++) {
      const pick = { p: this.diskPoint(fr, d.t, Math.sqrt(Math.random()) * 0.35, Math.random() * 6.2832, 0.1) };   // from the centre: the shell starts small
      const u = Math.random() * 2 - 1, ph = Math.random() * 2 * Math.PI, sq = Math.sqrt(1 - u * u);
      const dir = fr.bin.clone().multiplyScalar(sq * Math.cos(ph)).addScaledVector(fr.tan, sq * Math.sin(ph)).addScaledVector(fr.up, Math.abs(u) * 1.3 + 0.25).normalize();
      // one speed for all: a thin expanding shell (a shock front), not a filled ball of light. With Stokes drag c the
      // shell coasts to rest at radius v₀/c, so v₀ is chosen to stop it about two membrane radii out, short of the camera
      const sp = Math.max(0.3, this.sceneDef.particle.drag) * Rm * (d.moment ? 2.3 : 1.9) * (1 + 0.08 * Math.random());
      (i % 8 ? this.dotPool : this.trailPool).push({ birth: now + Math.random() * 0.04, life: 2.2 + 2.6 * Math.random() + (this.sceneDef.style === 1 ? 1.5 : 0), kind: 1, mix: Math.random(), o: pick.p, v: dir.multiplyScalar(sp) });
    }
  }
  // inhale: motes drawn in from all around toward the stage, so the gathering is visible as motion, not only as a dimming
  inhale(t, dt, c, fr) {
    const n = poisson(420 * c * c * dt * (this.reduceMotion ? 0.4 : 1)); if (!n) return;
    const now = this.shared.uTime.value, drag = Math.max(0.05, this.sceneDef.particle.drag), g = this.sceneDef.particle.gravity, Rm = this.sceneDef.width / 2;
    const tgt = fr.p.clone().addScaledVector(fr.up, 0.9);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 1.6 - 0.6, ph = Math.random() * 2 * Math.PI, sq = Math.sqrt(1 - u * u), R = Rm * (2.2 + 2.5 * Math.random());
      const o = tgt.clone().addScaledVector(fr.bin, R * sq * Math.cos(ph)).addScaledVector(fr.tan, R * sq * Math.sin(ph)).addScaledVector(fr.up, R * u);
      const life = 0.9 + 0.7 * Math.random(), k = 1 - Math.exp(-drag * life);
      const v = tgt.clone().sub(o).multiplyScalar(0.92 * drag / k); v.y -= g / drag * 0.5;   // arrives near the centre as it fades
      const sw = fr.bin.clone().multiplyScalar(-Math.sin(ph)).addScaledVector(fr.tan, Math.cos(ph)).multiplyScalar(R * 0.35);   // with a swirl
      (i % 3 ? this.dotPool : this.trailPool).push({ birth: now, life, kind: 1, mix: Math.random(), o, v: v.add(sw) });
    }
  }
  buildVisClock() {
    const A = this.A, F = A.nFrames, beatRate = Math.min(1.6, Math.max(0.35, A.tempo / 120)), tau = new Float32Array(F);
    for (let f = 1; f < F; f++) { const p = A.pulse[f], ld = this.loudS[f];
      tau[f] = tau[f - 1] + ((1 - p) * (0.26 + 0.12 * ld) + p * beatRate) / A.fps; }
    this.visClock = tau;
  }
  visAt(t) { return at(this.visClock, t); }
  // wavefronts from the hits of the drums (their stems in multitrack, the low-band onsets of the mix otherwise);
  // their height follows the local pulse, so rhythmic music rings the membrane and flowing music barely does
  buildRings() {
    const A = this.A, list = [];
    if (A.tracks) { for (const tr of A.tracks) { const k = tr.sim.kind; if (k !== 'drum' && k !== 'timpani') continue;
      for (const o of tr.onsets) list.push({ t: o.t, s: o.s, w: k === 'timpani' ? 0.12 : 0.07 }); } }
    else for (const t of A.onsets) { const f = Math.round(t * A.fps), s = A.onsetStrength[f] * Math.min(1, A.low[f] * 1.4); if (s > 0.12) list.push({ t, s, w: 0.075 }); }
    list.sort((a, b) => a.t - b.t);
    // a roll is one swelling wave, not dozens: hits closer than 0.15 s merge, and dense hitting lowers each wave
    const merged = [];
    for (const r of list) { const m = merged[merged.length - 1]; if (m && r.t - m.t < 0.15) { m.s = Math.max(m.s, r.s); m.n++; } else merged.push({ ...r, n: 1 }); }
    this.ringList = merged.map((r, i) => { let dense = 0; for (let j = i - 1; j >= 0 && r.t - merged[j].t < 0.8; j--) dense++;
      return { t: r.t, a: 0.55 * Math.min(1, r.s * (1 + 0.1 * (r.n - 1))) * (0.3 + 0.7 * at(A.pulse, r.t)) / Math.sqrt(1 + 0.6 * dense), w: r.w }; });
    // a section boundary is a deep, wide wave whatever the character of the music
    for (const ts of A.sections.slice(1)) this.ringList.push({ t: ts, a: 0.55, w: 0.17 });
    for (const d of this.drops || []) this.ringList.push({ t: d.t + 0.001, a: d.moment ? 0.75 : 0.65, w: 0.22 });   // the drop throws the deepest wave of the song
    this.ringList.sort((a, b) => a.t - b.t);
    for (const R of this.ringList) R.tau = this.visAt(R.t);
  }
  ringAt(t, r) {
    const L = this.ringList; if (!L || !L.length) return [0, 0];
    let lo = 0, hi = L.length; const t0 = t - RING_LIFE; while (lo < hi) { const m = (lo + hi) >> 1; if (L[m].t < t0) lo = m + 1; else hi = m; }
    const tau = this.visAt(t), rk = x => (1 - 2 * x * x) * Math.exp(-x * x); let h = 0, e = 0;
    for (let i = lo; i < L.length && L[i].t <= t; i++) { const R = L[i], dt = tau - R.tau; if (dt < 0 || dt > TAU_LIFE) continue;
      const d = dt * K_FRONT, amp = R.a * Math.exp(-Math.PI * dt / Q_FRONT) * Math.sqrt(0.3 / (r + 0.3));
      const g = amp * (rk((r - d) / R.w) - rk((r - (2 - d)) / R.w)); h += g; e += Math.abs(g); }
    return [h, e];
  }
  visRate(t) { return (this.visAt(t + 0.05) - this.visAt(t)) / 0.05; }
  bakedAt(t, v) {
    const i = Math.max(0, Math.min(this.hRows - 1, Math.round(t / ROW_DT))), j = Math.max(0, Math.min(COLS - 1, Math.round((v + 1) / 2 * (COLS - 1))));
    const o = (i * COLS + j) * 2; return [this.hBake[o], this.hBake[o + 1]];
  }

  // ------------------------------------------------------------------ world
  disposeWorld() {
    if (!this.world) return;
    this.scene.remove(this.world);
    this.freeGroup(this.world, this.worldFx);
    this.world = null;
  }
  // a world's GPU memory: geometry and materials, and also the textures its materials own (baked maps, data tables)
  // and the render targets its landscape keeps (reflections, offscreen layers). material.dispose() frees neither, so
  // every scene change used to leave a few behind. Textures every world shares (the song's tables, the baked jade
  // noise, the frame buffers) are kept
  freeGroup(group, fx) {
    const keep = new Set(), addU = U => { for (const k in U || {}) { const v = U[k] && U[k].value; if (v && v.isTexture) keep.add(v); } };
    addU(this.common); if (this._jn) keep.add(this._jn.texture);
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) { keep.add(rt.texture); if (rt.depthTexture) keep.add(rt.depthTexture); }
    const tex = new Set();
    group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      for (const m of [].concat(o.material || [])) { if (!m) continue; for (const k in m.uniforms || {}) { const v = m.uniforms[k].value;
        for (const x of Array.isArray(v) ? v : [v]) if (x && x.isTexture && !keep.has(x)) tex.add(x); }
        for (const k of ['map', 'alphaMap', 'normalMap', 'envMap']) if (m[k] && !keep.has(m[k])) tex.add(m[k]); m.dispose?.(); }
    });
    if (fx) for (const k of Object.keys(fx)) { const v = fx[k]; if (!v || typeof v !== 'object' || k === 'stage') continue;
      const rt = v.isWebGLRenderTarget ? v : v.rt && v.rt.isWebGLRenderTarget ? v.rt : null;   // its own targets, and a reflection's
      if (rt && !keep.has(rt.texture)) { tex.delete(rt.texture); if (rt.depthTexture) { tex.delete(rt.depthTexture); rt.depthTexture.dispose(); } rt.dispose(); } }
    for (const t of tex) if (!t.isRenderTargetTexture) t.dispose();   // a target's own texture goes with the target
  }

  // ------------------------------------------------------------------ journey (旅程模式)
  // One song travels through several worlds, a chapter each. Every chapter's world is built whole before the music
  // starts (the path is the song's, not the scene's, so every world lies along the same road) and its shaders are
  // compiled then, so a change of world mid-song costs nothing: the stage swaps which world is shown — scenery,
  // membrane, particles, light and grade together — exactly at a section boundary, while the old picture is blown
  // outward from the membrane and tears open onto the new one
  snapScene() { const o = {}; for (const k of SNAP_KEYS) o[k] = this[k]; return o; }
  async buildJourney(plan, onProgress) {
    this.endJourney(false); this.disposeWorld(); this._building = true; const ch = [];
    try {
      for (let i = 0; i < plan.length; i++) {
        if (onProgress) onProgress(i, plan.length, plan[i].def);
        await new Promise(r => requestAnimationFrame(() => r()));
        this.world = null; this.applyScene(plan[i].def);
        try { this.renderer.compile(this.scene, this.camera); const t = this.lastEmitT >= 0 ? this.lastEmitT : 0; this.update(t, 0, false); this.render(); } catch {}   // drawn once through the whole pipeline: buffers and textures are on the GPU before the music reaches it
        ch.push({ t0: plan[i].t0, def: plan[i].def, s: this.snapScene() }); this.world.visible = false;
      }
    } finally { this._building = false; }
    this.ensureTrans(); try { this.renderer.compile(this.transScene, this.transCam); this.renderer.setRenderTarget(null); this.renderer.copyFramebufferToTexture(new THREE.Vector2(0, 0), this.transTex); } catch {}   // ready before the music needs it: no hitch at the first passage
    this.journey = { ch, cur: -1 }; this.enterChapter(0, this.lastEmitT >= 0 ? this.lastEmitT : 0);
  }
  chapterAt(t) { const J = this.journey; let k = 0; for (let i = 0; i < J.ch.length; i++) if (t >= J.ch[i].t0) k = i; return k; }
  enterChapter(i, t) {
    const J = this.journey, c = J.ch[i];
    for (const x of J.ch) x.s.world.visible = false;
    Object.assign(this, c.s); this.world.visible = true; this.applyLook(c.def);
    J.cur = i; this._shots = null; this.prefill(t);
    if (this.onChapter) this.onChapter(i, c.def);
  }
  endJourney(keepCurrent) {
    const J = this.journey; if (!J) return; this.journey = null; this.trans = null;
    for (const x of J.ch) { if (keepCurrent && x.s.world === this.world) continue; const w = x.s.world; this.scene.remove(w); this.freeGroup(w, x.s.worldFx); }
    if (!keepCurrent) this.world = null;
  }
  // a change of world is a live passage, not a cut over a frozen picture: for a few beats both worlds run — the
  // music, the membrane, the particles, every light of each — seen through the same camera, so the membrane of
  // the old world is exactly where the new one's is. The new world opens out from the membrane along a soft,
  // living front and the old one is carried away beyond it. It starts just before the section boundary so the
  // front is passing the membrane's surroundings as the new section lands, and it lasts four beats of the song
  transStyleAt(k) { const J = this.journey; return J && k > 0 && k < J.ch.length ? transStyle(J.ch[k - 1].def.id, J.ch[k].def.id) : TSTYLE.blow; }
  transDur(k) { const b = this.A && this.A.tempo > 40 ? 60 / this.A.tempo : 0.62; return Math.min(4.8, Math.max(2.0, Math.min(3.2, 4 * b)) * this.transStyleAt(k).f); }
  transLead(k) { return 0.42 * this.transDur(k); }
  // the stage's own per-moment numbers (energy, eye adaptation, emit clocks…): each world keeps its own set while both run
  savePrims() { const o = {}; for (const k of Object.keys(this)) { if (SNAP_SET.has(k) || k === 'journey' || k === 'trans' || k === '_ghost') continue; const v = this[k], ty = typeof v; if (v == null || ty === 'number' || ty === 'boolean' || ty === 'string') o[k] = v; } return o; }
  savePost() {
    const grab = U => { const o = {}; for (const k in U) { const v = U[k].value; if (v == null || typeof v === 'number' || typeof v === 'boolean') o[k] = v; else if (!v.isTexture && v.clone && v.copy) o[k] = v.clone(); } return o; };
    return { exp: this.renderer.toneMappingExposure, bg: this.scene.background, be: this.bloom.enabled, bs: this.bloom.strength, br: this.bloom.radius, bt: this.bloom.threshold, pe: this.probe.enabled, I: grab(this.impact.uniforms), L: grab(this.lens.uniforms) };
  }
  loadPost(P) {
    const put = (U, o) => { for (const k in o) { const v = o[k]; if (v == null || typeof v !== 'object') U[k].value = v; else U[k].value.copy(v); } };
    this.renderer.toneMappingExposure = P.exp; this.scene.background = P.bg; this.bloom.enabled = P.be; this.bloom.strength = P.bs; this.bloom.radius = P.br; this.bloom.threshold = P.bt; this.probe.enabled = P.pe && !this.trans; put(this.impact.uniforms, P.I); put(this.lens.uniforms, P.L);
  }
  beginTransition(k, t) {
    this.trans = { to: k, ts: t, dur: this.transDur(k), sty: this.transStyleAt(k), from: this.sceneDef.id, old: this.snapScene(), oldDef: this.sceneDef, gp: this.savePrims(), lag: P_LAG }; this.ensureTrans();
  }
  ensureTrans() {
    if (!this.transScene) {
      this.transU = { tOld: { value: null }, uK: { value: 0 }, uC: { value: new THREE.Vector2(0.5, 0.5) }, uAsp: { value: 1 }, uRmax: { value: 1 }, uT: { value: 0 }, uMode: { value: 0 }, uDur: { value: 2.5 }, uOldInk: { value: 0 }, uPx: { value: 0.001 } };
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: this.transU, depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
        fragmentShader: TRANS_FRAG }));
      m.frustumCulled = false; this.transScene = new THREE.Scene(); this.transScene.add(m); this.transCam = new THREE.Camera();
    }
    const r = this.renderer, sz = r.getDrawingBufferSize(new THREE.Vector2()), w = Math.floor(sz.x), h = Math.floor(sz.y);
    if (!this.transTex || this.transTex.image.width !== w || this.transTex.image.height !== h) { if (this.transTex) this.transTex.dispose(); this.transTex = new THREE.FramebufferTexture(w, h); }
  }
  // draw the outgoing world for this frame (from the camera's current pose) and keep the picture for the overlay
  ghostFrame() {
    const T = this.trans, t = this._lastT || 0, cur = this.snapScene(), mine = this.savePrims(), post = this.savePost(), lag = P_LAG, gy = GROUND_Y;
    this.ensureTrans(); const r = this.renderer, w = this.transTex.image.width, h = this.transTex.image.height;
    cur.world.visible = false; Object.assign(this, T.old); Object.assign(this, T.gp); P_LAG = T.lag; this.applyLook(T.oldDef); this.world.visible = true;
    const ea = this.eyeAdapt, ls = this.logSlow;
    this._ghost = true;
    try {
      this.update(t, this._lastDt || 0, this._lastPlaying);
      this.eyeAdapt = ea; this.logSlow = ls;   // its eye stays where it was: the luminance probe watches the new world
      this.probe.enabled = false; this.render();
      r.setRenderTarget(null); r.copyFramebufferToTexture(new THREE.Vector2(0, 0), this.transTex);
    } finally {
      this._ghost = false; T.gp = this.savePrims(); T.lag = P_LAG;
      this.world.visible = false; Object.assign(this, cur); Object.assign(this, mine); P_LAG = lag; GROUND_Y = gy; this.loadPost(post); this.world.visible = true;
    }
    const k = Math.max(0, Math.min(1, (t - T.ts) / T.dur)), U = this.transU;
    const c = this.frameAt(t).p.clone().project(this.camera), cx = Math.min(0.88, Math.max(0.12, c.x * 0.5 + 0.5)), cy = Math.min(0.88, Math.max(0.12, c.y * 0.5 + 0.5)), asp = w / h;
    U.tOld.value = this.transTex; U.uK.value = k; U.uAsp.value = asp; U.uT.value = t - T.ts; U.uMode.value = T.sty.m; U.uDur.value = T.dur; U.uOldInk.value = T.from === 'ink' ? 1 : 0; U.uPx.value = 1 / h;
    U.uC.value.lerp(new THREE.Vector2(cx, cy), k === 0 || !this._tcInit ? 1 : 0.25); this._tcInit = true;   // follows the membrane as the camera moves
    U.uRmax.value = Math.hypot(Math.max(U.uC.value.x, 1 - U.uC.value.x) * asp, Math.max(U.uC.value.y, 1 - U.uC.value.y));
  }

  // a world's look: background, exposure, post-processing, grade — applied when the world is built, and again whenever
  // a journey moves into it
  applyLook(def) {
    const S = def;
    this.scene.background = new THREE.Color(S.bg);
    this.renderer.toneMappingExposure = S.exposure;
    const fx = S.fx, IU = this.impact.uniforms;
    IU.uAberr.value = S.id === 'ink' ? fx.aberr : 0; /* chromatic split softens lines: off (ink keeps its bleed) */ IU.uGrain.value = Math.min(fx.grain, 0.012); IU.uPaper.value = fx.paper; IU.uVig.value = fx.vig; IU.uVigCol.value.set(fx.vigCol); IU.uStreakCol.value.set(this.sceneDef.particle.a);
    this.bloom.enabled = !!S.bloom; this.probe.enabled = (S.fx.adapt ?? 1) > 0;   // ink has no eye adaptation: no probe
    { const G = ({ silver: [[0.9, 0.98, 1.12], [1.04, 1.01, 0.96], 0.8, 0.6, 1.0, 0xd8e6ff], lacquer: [[0.86, 0.95, 1.18], [1.08, 1.0, 0.86], 1.0, 1.0, 0.8, 0xffc890],
        glass: [[0.92, 0.94, 1.14], [1.0, 1.03, 1.04], 0.8, 0.5, 1.0, 0xcfe8ff], tide: [[0.86, 0.96, 1.16], [0.99, 1.01, 1.03], 0.9, 0.35, 1.0, 0xd6e4ff], ink: [[1, 1, 1], [1, 1, 1], 0, 0, 0, 0xffffff], cyber: [[0.9, 1.0, 1.08], [1.03, 1.05, 0.92], 0.6, 0, 0, 0xd8ffd0], forge: [[0.95, 0.95, 1.06], [1.06, 1.0, 0.9], 0.7, 0, 0, 0xffc890], void: [[0.94, 0.96, 1.1], [1.04, 1.01, 0.95], 0.6, 0, 0, 0xffffff], ice: [[0.9, 0.98, 1.12], [1.0, 1.03, 1.03], 0.7, 0, 0, 0xd8fff0], dune: [[0.9, 0.94, 1.14], [1.07, 1.0, 0.9], 0.8, 0, 0, 0xffe0b0], peach: [[0.97, 0.99, 1.05], [1.03, 1.0, 0.98], 0.4, 0, 0, 0xffe8f0], reef: [[0.9, 0.98, 1.12], [1.0, 1.03, 1.05], 0.6, 0, 0, 0xc8fff4], ironflower: [[0.92, 0.95, 1.1], [1.08, 1.0, 0.88], 0.7, 0, 0, 0xffd090] })[S.id] || [[1, 1, 1], [1, 1, 1], 0, 0, 0, 0xffffff];
      const LU = this.lens.uniforms; LU.uShT.value.set(...G[0]); LU.uHiT.value.set(...G[1]); LU.uFilm.value = G[2]; this._lookG = { sh: G[0].slice(), hi: G[1].slice(), film: G[2] };
      // [saturation, vibrance, contrast, black point], [highlight shoulder, sharpening]
      const LK = ({ silver: [[0.82, 0.0, 0.16, 0.004], [0.25, 1.35]], ink: [[0.92, 0.05, 0.05, 0.0], [0.0, 0.9]], glass: [[1.05, 0.18, 0.08, 0.002], [0.35, 1.1]],
        lacquer: [[1.08, 0.22, 0.1, 0.003], [0.3, 1.0]], tide: [[0.96, 0.12, 0.1, 0.003], [0.35, 1.05]], cyber: [[1.12, 0.3, 0.1, 0.002], [0.2, 1.2]],
        forge: [[1.1, 0.18, 0.1, 0.003], [0.4, 1.1]], void: [[1.05, 0.25, 0.04, 0.0], [0.3, 1.15]], ice: [[1.02, 0.2, 0.08, 0.002], [0.3, 1.1]], dune: [[1.0, 0.16, 0.06, 0.002], [0.35, 1.05]], peach: [[1.04, 0.14, 0.05, 0.0], [0.45, 1.05]], reef: [[1.08, 0.22, 0.06, 0.002], [0.3, 1.1]], ironflower: [[1.06, 0.16, 0.08, 0.003], [0.4, 1.1]] })[S.id] || [[1, 0, 0, 0], [0, 1]];
      LU.uLook.value.set(...LK[0]); LU.uLook2.value.set(...LK[1]); this._lookG.sat = LK[0][0];
      IU.uHal.value = 0; IU.uGhost.value = 0; IU.uGhostCol.value.set(G[5]); }   // no halation, no lens ghosts: they veiled the membrane
    this.lens.uniforms.uFringe.value = S.id === 'ink' ? 0.3 : 0; /* no lateral colour anywhere else: every line one clean colour */ this.lens.uniforms.uFall.value = S.id === 'ink' ? 0.35 : 1;
    if (S.bloom) { this.bloom.strength = S.bloom.strength; this.bloom.radius = S.bloom.radius; this.bloom.threshold = S.bloom.threshold; }
    this.voiceLook(def);
  }
  applyScene(def) {
    if (this.journey && !this._building) this.endJourney(false);
    this.sceneDef = def;
    if (!this.A) return;
    this.disposeWorld();
    const S = def, world = new THREE.Group(); this.world = world; this.scene.add(world);
    this.applyLook(S);
    const add = S.blending === 'add', padd = S.particle.blending === 'add';
    const fogU = { uFogColor: { value: new THREE.Color(S.fog[0]) }, uFog: { value: new THREE.Vector2(S.fog[1], S.fog[2]) } };
    this.shared = {
      uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uEnergy: { value: 0 }, uValence: { value: 0.5 }, uBeat: { value: 0 },
      uPulse: { value: this.pulses }, uPixel: { value: this.pixel }, uRes: { value: this.res },
      uMoonDir: { value: new THREE.Vector3(0, 0.3, -1).normalize() },
      uHalfW: { value: S.width / 2 }, uH: { value: S.height * H_GAIN },
      uRings: { value: Array.from({ length: RING_SLOTS }, () => new THREE.Vector4(-99, 0, 1, 0)) }, uRingC: { value: RING_C },
      uVisT: { value: 0 }, uLive: { value: 1 }, uFocusD: { value: 10 }, uLag: { value: 0 }, uShut: { value: 0 }, uJN: { value: this.jadeNoise() }, uCharge: { value: 0 }, uRelease: { value: 0 }, uGather: { value: new THREE.Vector4(0, -1e4, 0, 0) }, uDusk: { value: 0 }, uDuskE: { value: 0 }, uPaperOn: { value: S.id === 'ink' ? 1 : 0 }, uSunDir: { value: new THREE.Vector3(0, 0.1, 1) }, uAper: { value: 0 },   /* no depth of field: the particles are the physical model and stay sharp at every distance */ uHitL: { value: new THREE.Vector4(0, -1e4, 0, 0) }, uHitC: { value: new THREE.Color(S.particle.a) }, uLampM: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, -1e4, 0, 0)) }, uLight: { value: new THREE.Vector3(...(S.light || [0.35, 1.0, 0.25])) }, uAhead: { value: this.show ? 60 : 3.5 },
    };
    const base = { ...this.common, ...this.shared, ...fogU };
    const blendOf = a => (a ? THREE.AdditiveBlending : THREE.NormalBlending);

    // sky
    const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 48, 24), new THREE.ShaderMaterial({
      vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false,
      uniforms: { uTop: { value: new THREE.Color(S.sky.top) }, uHorizon: { value: new THREE.Color(S.sky.horizon) }, uBottom: { value: new THREE.Color(S.sky.bottom) },
        uMountains: { value: S.mountains ? 1 : 0 }, uMoon: { value: S.moon ? 1 : 0 }, uCirrus: { value: S.cirrus ? 1 : 0 }, uNeb: { value: S.id === 'lacquer' ? 1 : 0 }, uMoonDir: this.shared.uMoonDir,
        uAurora: { value: S.aurora ? 1 : 0 }, uTime: this.shared.uTime, uEnergy: this.shared.uEnergy, uDusk: this.shared.uDusk, uDuskE: this.shared.uDuskE, uPaperOn: this.shared.uPaperOn, uSunDir: this.shared.uSunDir,
        uAurA: { value: new THREE.Color(S.aurora ? S.aurora[0] : 0) }, uAurB: { value: new THREE.Color(S.aurora ? S.aurora[1] : 0) } } }));
    sky.renderOrder = -10; world.add(sky); this.sky = sky;

    // membrane field along the trajectory + the live membrane at the playhead
    const ribGeo = this.buildRibbonGeometry(S.width), diskGeo = buildDiskGeometry();
    this.ribbons = []; this.disks = [];
    const colU = { uColA: { value: new THREE.Color(S.colA) }, uColB: { value: new THREE.Color(S.colB) }, uColC: { value: new THREE.Color(S.colC) } };
    for (let l = 0; l < S.layers; l++) {
      const u = { ...base, ...colU, uStyle: { value: S.style }, uTrail: { value: S.trail }, uLayer: { value: l }, uAlpha: { value: 1 }, uRipple: { value: S.style === 4 ? 0.35 : 0 } };
      const mesh = new THREE.Mesh(ribGeo, new THREE.ShaderMaterial({ vertexShader: RIBBON_VERT, fragmentShader: SURFACE_FRAG, uniforms: u, defines: this.defines,
        transparent: true, depthWrite: !add && S.style !== 1, side: THREE.DoubleSide, blending: blendOf(add) }));
      mesh.frustumCulled = false; mesh.renderOrder = 1 + l; world.add(mesh); this.ribbons.push(mesh);
      const du = { ...base, ...colU, uStyle: u.uStyle, uTrail: u.uTrail, uLayer: { value: l }, uAlpha: { value: add ? 0.6 : 1 },
        uRadius: { value: S.width / 2 }, uTh: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uBx: { value: new THREE.Vector3(1, 0, 0) },
        uBy: { value: new THREE.Vector3(0, 0, 1) }, uUp: { value: new THREE.Vector3(0, 1, 0) } };
      const disk = new THREE.Mesh(diskGeo, new THREE.ShaderMaterial({ vertexShader: DISK_VERT, fragmentShader: SURFACE_FRAG, uniforms: du, defines: this.defines,
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: blendOf(add) }));
      disk.frustumCulled = false; disk.renderOrder = 5 + l; world.add(disk); this.disks.push(disk);
    }

    // the timpani and the cymbal stand beside the trajectory
    // the band as one instrument: every voice is part of the membrane system at the playhead
    this.instruments = [];
    if (this.A.tracks) {
      const harps = this.A.tracks.filter(t => t.sim.kind === 'harp'), tubes = this.A.tracks.filter(t => t.sim.kind === 'tube');
      for (const tr of this.A.tracks) {
        const k = tr.sim.kind;
        if (k === 'cymbal' || k === 'timpani') this.instruments.push(new InstrumentBody(this, k, tr.sim, tr));
        else if (k === 'harp') this.instruments.push(new ChordStrings(this, tr, harps.indexOf(tr), harps.length));
        else if (k === 'tube') this.instruments.push(new BreathRing(this, tr, tubes.indexOf(tr)));
        // drums: no body of their own — their hits are the wavefronts on the membrane
      }
    } else {
      if (this.A.timpani) this.instruments.push(new InstrumentBody(this, 'timpani'));
      if (this.A.cymbal) this.instruments.push(new InstrumentBody(this, 'cymbal'));
    }
    this.gates = new BeatGates(this);
    this.scope = S.scope ? new ScopeGrid(this) : null;
    this.nodal = new NodalLines(this);
    this.compass = new ChordCompass(this);
    this.shells = S.scope ? null : new SoundShells(this);   // silver's light grid already carries them
    this.air = null;   // the air motes are off: the membrane's own motion carries the picture
    this.worldFx = createWorld(this, { DISK_VERT, SURFACE_FRAG, buildDiskGeometry });   // the scene's landscape

    // particles and their lines: one pool with lines (streamlines, arcs), one without (membrane dust, spray)
    const pt = S.particle;
    const pU = { ...base, uColA: { value: new THREE.Color(pt.a) }, uColB: { value: new THREE.Color(pt.b) }, uShape: { value: pt.shape }, uAdd: { value: padd ? 1 : 0 },
      uDrag: { value: pt.drag }, uGrav: { value: pt.gravity }, uFlutter: { value: pt.flutter || 0 }, uRest: { value: pt.rest ?? 0.4 }, uSize: { value: 0.045 * pt.size }, uGain: { value: padd ? 0.75 : 1 },
      uDustA: { value: padd ? 0.22 : 0.55 }, uBurstA: { value: padd ? 0.75 : 1.0 }, uNeedle: { value: pt.shape === 4 ? 0.03 : 0 }, uHeat: { value: pt.heat ? 1 : 0 } };
    this.trailPool = new Pool(TRAIL_CAP); this.dotPool = new Pool(DOT_CAP);
    { // every emitter honours the scene's line budget: past it, a mote is drawn as a point, not a streak (no thicket of lines)
      const tp = this.trailPool, dp = this.dotPool, push = tp.push.bind(tp);
      tp.push = p => (Math.random() < Math.min(1, (this.sceneDef?.particle?.lines ?? 1) * 1.25) ? push(p) : dp.push(p)); }
    const mkHeads = pool => { const g = quadGeometry(); pool.bind(g);
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: HEAD_VERT, fragmentShader: HEAD_FRAG, uniforms: pU, transparent: true, depthWrite: false, blending: blendOf(padd) }));
      m.frustumCulled = false; m.renderOrder = 9; world.add(m); return m; };
    mkHeads(this.dotPool); mkHeads(this.trailPool);
    const tg = trailGeometry(SEG); this.trailPool.bind(tg);
    const lineW = { silver: 0.022, ink: 0.02, glass: 0.02, lacquer: 0.026, tide: 0.02, cyber: 0.02, forge: 0.02, void: 0.018, ice: 0.02, dune: 0.022 }[S.id] ?? 0.024;
    const trails = new THREE.Mesh(tg, new THREE.ShaderMaterial({ vertexShader: TRAIL_VERT, fragmentShader: TRAIL_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: blendOf(padd),
      uniforms: { ...pU, uSeg: { value: SEG }, uTrailDt: { value: S.id === 'ink' ? 0.075 : 0.09 }, uWidth: { value: lineW }, uLineGain: { value: padd ? 0.55 : 0.65 } } }));
    trails.frustumCulled = false; trails.renderOrder = 8; world.add(trails);
    this.trailMat = trails.material; this.trailDt0 = trails.material.uniforms.uTrailDt.value;

    // the trajectory, drawn with the same tapered-line rule
    const P = this.path, tp = [], tt = [];
    for (let i = 0; i < P.n; i += 2) { const fr = P.frames[i]; tp.push(fr.p.clone().addScaledVector(fr.up, -0.03)); tt.push(i * PATH_DT); }
    const thg = stripGeometry(tp.length, false); setStripPoints(thg, tp, tt);
    const thread = new THREE.Mesh(thg, new THREE.ShaderMaterial({ vertexShader: STRIP_VERT, fragmentShader: STRIP_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: blendOf(add),
      uniforms: { ...this.shared, ...fogU, uColor: { value: new THREE.Color(S.thread) }, uWidth: { value: 0.05 }, uMode: { value: 1 }, uAdd: { value: add ? 1 : 0 }, uAlpha: { value: 1 } } }));
    thread.frustumCulled = false; thread.renderOrder = 7; world.add(thread);

    // the light thread lies on the live membrane, like the screen of the optical lever
    this.laserN = 600; this.laserGeo = stripGeometry(this.laserN, true); this.laserPts = Array.from({ length: this.laserN }, () => new THREE.Vector3());
    this.laser = new THREE.Mesh(this.laserGeo, new THREE.ShaderMaterial({ vertexShader: STRIP_VERT, fragmentShader: STRIP_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: blendOf(add),
      uniforms: { ...this.shared, ...fogU, uColor: { value: new THREE.Color(S.laser) }, uWidth: { value: 0.035 }, uMode: { value: 0 }, uAdd: { value: add ? 1 : 0 }, uAlpha: { value: 1 } } }));
    this.laser.frustumCulled = false; this.laser.renderOrder = 10; world.add(this.laser);
    const L = this.A.modal.laser; let lm = 1e-9; for (let i = 0; i < L.screenX.length; i += 7) lm = Math.max(lm, Math.abs(L.screenX[i]), Math.abs(L.screenY[i]));
    this.laserScale = 0.5 / lm;      // fraction of the membrane radius at the largest excursion

    // distant dust for parallax
    const am = S.ambient, ap = new Float32Array(am.count * 3), as = new Float32Array(am.count), rnd = mulberry(11);
    for (let i = 0; i < am.count; i++) {
      const fr = P.frames[Math.floor(rnd() * P.n)], near = rnd() < 0.3, R = near ? 2 + rnd() * 6 : 9 + rnd() * am.spread;
      const th = rnd() * Math.PI * 2, ph = (rnd() - 0.5) * (near ? 1.6 : 2.4);
      ap.set([fr.p.x + R * Math.cos(th) * Math.cos(ph), fr.p.y + R * Math.sin(ph) * 0.8 + (near ? 1 : 0), fr.p.z + R * Math.sin(th) * Math.cos(ph)], i * 3);
      as[i] = rnd();
    }
    const ag = new THREE.BufferGeometry(); ag.setAttribute('position', new THREE.BufferAttribute(ap, 3)); ag.setAttribute('aSeed', new THREE.BufferAttribute(as, 1));
    const amb = new THREE.Points(ag, new THREE.ShaderMaterial({ vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG, transparent: true, depthWrite: false, blending: blendOf(padd),
      uniforms: { ...this.shared, ...fogU, uColor: { value: new THREE.Color(am.color) }, uSize: { value: am.size * 0.8 }, uAdd: { value: padd ? 1 : 0 }, uShape: { value: pt.shape === 1 ? 1 : 0 }, uGain: { value: 0.7 } } }));
    amb.frustumCulled = false; world.add(amb);

    // Chladni sand on the live membrane
    const sg = new THREE.BufferGeometry(); this.sandPos = new Float32Array(SAND * 3); const ss = new Float32Array(SAND);
    for (let i = 0; i < SAND; i++) ss[i] = Math.random();
    sg.setAttribute('position', new THREE.BufferAttribute(this.sandPos, 3).setUsage(THREE.DynamicDrawUsage)); sg.setAttribute('aSeed', new THREE.BufferAttribute(ss, 1));
    this.sandPts = new THREE.Points(sg, new THREE.ShaderMaterial({ vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG, transparent: true, depthWrite: false, blending: blendOf(padd),
      uniforms: { ...this.shared, ...fogU, uColor: { value: new THREE.Color(S.sand) }, uSize: { value: S.style === 1 ? 0.5 : 0.27 }, uAdd: { value: padd ? 1 : 0 }, uShape: { value: S.style === 1 ? 1 : 0 }, uGain: { value: 1.05 } } }));
    this.sandPts.frustumCulled = false; this.sandPts.renderOrder = 9; world.add(this.sandPts);

    // pre-fill the recent past so the first frame is already populated
    this.prefill(this.lastEmitT >= 0 ? this.lastEmitT : 0);
    if (!this._building) this.qualityReset();   // a new world: its own cost, measured afresh
  }

  buildRibbonGeometry(width) {
    const rows = this.hRows;
    const pos = new Float32Array(rows * COLS * 3), upA = new Float32Array(rows * COLS * 3), tA = new Float32Array(rows * COLS), vA = new Float32Array(rows * COLS);
    // on a turn tighter than the ribbon's half-width its inner edge would cross back over itself (a fold: a dark
    // wedge where the field overlaps). The inner side is held inside the turn's radius, eased in, smooth along the path
    const FR = []; for (let i = 0; i < rows; i++) FR.push(this.frameAt(i * ROW_DT));
    const lim = new Float32Array(rows).fill(1e9), side = new Float32Array(rows);
    for (let i = 1; i < rows - 1; i++) { const a = FR[i - 1], c = FR[i + 1], dT = c.tan.clone().sub(a.tan), ds = c.p.distanceTo(a.p);
      const k = dT.length() / Math.max(1e-4, ds); if (k > 1e-4) { lim[i] = 0.8 / k; side[i] = Math.sign(dT.dot(FR[i].bin)); } }
    { const W = 6, l2 = Float32Array.from(lim); for (let i = 0; i < rows; i++) { let m = 1e9; for (let d = -W; d <= W; d++) { const k = i + d; if (k >= 0 && k < rows && l2[k] < m) { m = l2[k]; if (side[i] === 0) side[i] = side[k]; } } lim[i] = m; }
      const l3 = Float32Array.from(lim); for (let i = 0; i < rows; i++) { let s = 0, n = 0; for (let d = -W; d <= W; d++) { const k = i + d; if (k >= 0 && k < rows) { s += Math.min(l3[k], 1e3); n++; } } lim[i] = s / n; } }
    const hold = (o, L) => { const a = Math.abs(o), k0 = 0.6 * L; if (a <= k0) return o; const e = a - k0, room = L - k0; return Math.sign(o) * (k0 + room * (1 - Math.exp(-e / room))); };
    for (let i = 0; i < rows; i++) {
      const t = i * ROW_DT, fr = FR[i];
      for (let j = 0; j < COLS; j++) {
        const v = -1 + 2 * j / (COLS - 1), o = i * COLS + j; let off = v * width / 2;
        if (side[i] !== 0 && Math.sign(off) === side[i] && lim[i] < width / 2 / 0.6) off = hold(off, lim[i]);
        const q = fr.p.clone().addScaledVector(fr.bin, off);
        pos.set([q.x, q.y, q.z], o * 3); upA.set([fr.up.x, fr.up.y, fr.up.z], o * 3); tA[o] = t; vA[o] = v;
      }
    }
    const idx = new Uint32Array((rows - 1) * (COLS - 1) * 6); let w = 0;
    for (let i = 0; i < rows - 1; i++) for (let j = 0; j < COLS - 1; j++) {
      const a = i * COLS + j, b = a + 1, c = a + COLS, d = c + 1; idx[w++] = a; idx[w++] = c; idx[w++] = b; idx[w++] = b; idx[w++] = c; idx[w++] = d; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aUp', new THREE.BufferAttribute(upA, 3));
    g.setAttribute('aT0', new THREE.BufferAttribute(tA, 1)); g.setAttribute('aV', new THREE.BufferAttribute(vA, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.userData.rows = rows;
    return g;
  }

  // ------------------------------------------------------------------ sand (CPU, same physics as the Python core)
  sandInit() {
    this.sand = { r: new Float32Array(SAND), phi: new Float32Array(SAND), v: new Float32Array(SAND), seed: Float32Array.from({ length: SAND }, () => Math.random()) };
    for (let i = 0; i < SAND; i++) { this.sand.r[i] = Math.sqrt(Math.random()) * 0.98; this.sand.phi[i] = Math.random() * Math.PI * 2; }
  }
  // the membrane field at (r, θ): Σ_k a_k(t)·J_m(α r/R)·{cos, sin}(mθ)·cos(2π ratio_k τ + φ_k), plus the wavefronts.
  // The time factors are the same for every point of a moment, so they are computed once per moment;
  // cos(mθ), sin(mθ) come from a recurrence. Same physics, about twenty times fewer cosines per point.
  fieldCoef(t, tv) {
    const c = this._fc;
    if (c && c.t === t && c.tv === tv) return c;
    const M = this.A.modal, K = M.K, f = Math.max(0, Math.min(this.A.nFrames - 1, Math.round(t * this.A.fps))), tau = this.visAt(tv);
    const n = (c && c.cos.length === K) ? c : { cos: new Float32Array(K), amp: new Float32Array(K), live: [] };
    n.live.length = 0;
    for (let k = 0; k < K; k++) { const md = M.modes[k], a = M.amp[f * K + k] * md.amp / M.dispMax; n.amp[k] = a;
      if (a >= 2e-4) { n.cos[k] = Math.cos(2 * Math.PI * md.ratio * tau + k * 1.7); n.live.push(k); } }
    n.t = t; n.tv = tv; this._fc = n; return n;
  }
  fieldCPU(t, r, th, tv) {
    const M = this.A.modal, c = this.fieldCoef(t, tv), ri = Math.min(255, Math.round(r * 255));
    const cm = this._cm || (this._cm = new Float64Array(16)), sm = this._sm || (this._sm = new Float64Array(16));
    const c1 = Math.cos(th), s1 = Math.sin(th); cm[0] = 1; sm[0] = 0;
    for (let m = 1; m < 16; m++) { cm[m] = cm[m - 1] * c1 - sm[m - 1] * s1; sm[m] = sm[m - 1] * c1 + cm[m - 1] * s1; }
    let h = 0, vms = 0;
    for (const k of c.live) { const md = M.modes[k], s = c.amp[k] * md.radial[ri] * (md.orient === 's' ? sm[md.m] : cm[md.m]);
      h += s * c.cos[k]; vms += 0.5 * (s * md.ratio) ** 2; }
    const [rh, re] = this.ringAt(t, r); h += rh; vms += 0.5 * (1.5 * re) ** 2;    // a passing wavefront throws the sand too
    return [h, vms];
  }
  diskPoint(fr, t, r, ph, lift = 0.04) {
    const S = this.sceneDef, R = S.width / 2, [h] = this.fieldCPU(t, r, ph + this.sliceAngle(t), t);
    return fr.p.clone().addScaledVector(fr.bin, Math.cos(ph) * r * R).addScaledVector(fr.tan, -Math.sin(ph) * r * R).addScaledVector(fr.up, h * S.height * H_GAIN + lift);
  }
  sandStep(t, dt) {
    // a third of the grains per frame, each stepped over three frames' time: the hop is a diffusion (σ ∝ √dt, Itô),
    // so the motion is statistically the same at a third of the cost. The wavefront term depends only on r: tabulated once.
    const S = this.sand, th0 = this.sliceAngle(t), M = this.A.modal, c = this.fieldCoef(t, t), RT = this._rt || (this._rt = new Float32Array(129));
    for (let j = 0; j <= 128; j++) { const re = this.ringAt(t, j / 128)[1]; RT[j] = 0.5 * (1.5 * re) ** 2; }
    const live = c.live, mods = live.map(k => M.modes[k]), amps = live.map(k => c.amp[k]);
    const STRIDE = 3, ph = (this._sandPh = ((this._sandPh || 0) + 1) % STRIDE), dts = dt * STRIDE;
    for (let i = ph; i < SAND; i += STRIDE) {
      const r = S.r[i], th = S.phi[i] + th0, ri = Math.min(255, Math.round(r * 255));
      let vms = RT[Math.min(128, Math.round(r * 128))];
      for (let q = 0; q < mods.length; q++) { const md = mods[q], x = amps[q] * md.radial[ri] * (md.orient === 's' ? Math.sin(md.m * th) : Math.cos(md.m * th)) * md.ratio; vms += 0.5 * x * x; }
      const v = Math.sqrt(vms); S.v[i] += (v - S.v[i]) * 0.72;
      const sig = Math.min(0.06, 0.9 * Math.pow(v, 1.5) * Math.sqrt(dts));   // D ∝ v³ (ballistic hops), Itô
      if (sig > 1e-5) {
        let x = r * Math.cos(S.phi[i]) + sig * gauss(), y = r * Math.sin(S.phi[i]) + sig * gauss();
        const rr = Math.hypot(x, y); if (rr > 0.985) { const k = (1.97 - rr) / rr; x *= k; y *= k; }
        S.r[i] = Math.hypot(x, y); S.phi[i] = Math.atan2(y, x);
      }
    }
  }


  // ------------------------------------------------------------------ emission (all particles start on the field)
  sampleV(t) {            // a position across the field, more likely where it moves most
    for (let k = 0; k < 8; k++) { const v = Math.random() * 2 - 1, [, env] = this.bakedAt(t, v); if (Math.random() < Math.min(1, env * 2.2 + 0.08)) return v; }
    return Math.random() * 2 - 1;
  }
  emitStep(t, dt, playing) {          // dt is elapsed music time: nothing is emitted while paused
    const A = this.A, S = this.sceneDef, ld = at(this.loudS, t), sus = at(A.sustain, t), dec = at(A.decay, t), now = this.shared.uTime.value;
    const fr = this.frameAt(t), calm = (this.reduceMotion ? 0.6 : 1) * (this.program ? (this.program.group === '柔和与留白' ? 0.4 : 0.62) : 1);   /* the quiet programs live on space and stillness: fewer bursts and trails */
    // membrane dust: points laid on the field as it is written; together they draw the membrane in particles
    const nDust = poisson((260 + 640 * ld) * dt);
    for (let i = 0; i < nDust; i++) this.dotPool.push({ birth: now, s0: t, v0: Math.random() * 2 - 1, life: S.trail * (0.45 + 0.5 * Math.random()), kind: 0, flow: 0.01 * Math.random(), mix: Math.random() * 0.5 });
    // streamlines: particles that flow back over the field; their lines trace its crests and troughs
    const pz = this.pulseNow ?? 0.5;
    const nFlow = poisson((25 + 120 * sus + 40 * ld) * dt * calm * (1.5 - 0.8 * pz) * (0.4 + 0.6 * (S.particle.lines ?? 1)));
    for (let i = 0; i < nFlow; i++) this.trailPool.push({ birth: now, s0: t, v0: this.sampleV(t), life: (3 + 6 * sus + 2 * Math.random()) * (1 - 0.45 * dec) * (1.35 - 0.45 * pz), kind: 0, flow: 0.25 + 0.7 * Math.random(), mix: Math.random() });
    if (!playing) return;
    // onsets: release from the membrane's moving parts; a share carries lines (arcs), the rest is spray
    const f1 = Math.min(Math.round(t * A.fps), A.nFrames - 1), f0 = Math.max(0, Math.round(this.lastEmitT * A.fps) + 1);
    for (let g = f0; g <= f1; g++) {
      const s = A.onsetStrength[g]; if (s <= 0) continue;
      { const tg = g / A.fps, cur = this.hitS * Math.exp(-(tg - this.hitT) * 8); if (s > 0.3 && s >= cur) { this.hitT = tg; this.hitS = s; this.hitTP = tg - P_LAG; } }
      if (s > 0.45 && g / A.fps - this.pulses[3] > 0.3) { this.pulses.shift(); this.pulses.push(g / A.fps); }   // a light band runs down the trail only for strong, spaced hits
      // the camera does not react to single hits (no shake, no jolt): the hits live in the particles and the wavefronts
      const dens = { glass: 0.55, tide: 0.7, forge: 0.45, silver: 0.6, ink: 0.55 }[S.id] ?? 1;
      const busy = Math.min(1, 2.0 / Math.max(0.5, this.onRate[g])) * (1 + 1.6 * Math.max(0, s - 0.5)) * (1 - 0.65 * (this.charge || 0)) * (1 - 0.55 * (this.release || 0)), n = Math.min(1500, Math.round((150 + 1000 * s * (0.5 + this.energy)) * calm * dens * busy * (0.5 + 0.75 * pz))), nT = Math.round(n * (0.2 + 0.15 * pz) * (S.particle.lines ?? 1));   // exaggerated: the hit should throw the membrane apart
      for (let i = 0; i < n; i++) {
        const pick = this.sampleDisk(fr, t); if (!pick) continue;
        const radial = pick.p.clone().sub(fr.p).normalize();
        // up and outward from the antinode, drifting forward with the music (away from the following camera)
        const vel = fr.up.clone().multiplyScalar((2.0 + 8.5 * s) * (0.35 + Math.random()) * pick.w).addScaledVector(radial, (1.2 + 5.5 * s) * Math.random())
          .addScaledVector(fr.tan, 0.3 + Math.random() * 1.2).add(new THREE.Vector3(gauss(), gauss() * 0.6, gauss()).multiplyScalar(0.8 + 3.2 * s));   // scattered: a spray in every direction
        const p = { birth: now + Math.random() * 0.03, life: (2.4 + 2.4 * (1 - s) + (S.style === 1 ? 2.2 : 0)) * (1 - 0.3 * dec), kind: 1, mix: Math.random(), o: pick.p, v: vel };
        (i < nT ? this.trailPool : this.dotPool).push(p);
      }
    }
  }
  sampleDisk(fr, t) {
    for (let k = 0; k < 6; k++) {
      const r = Math.sqrt(Math.random()) * 0.97, ph = Math.random() * Math.PI * 2;
      const [, vms] = this.fieldCPU(t, r, ph + this.sliceAngle(t), t), w = Math.min(1, Math.sqrt(vms) * 1.6 + 0.05);
      if (Math.random() < w) return { p: this.diskPoint(fr, t, r, ph, 0.05), w: 0.5 + w };
    }
    return null;
  }
  prefill(t) {          // lay down the dust of the last seconds so a paused or freshly loaded view is complete
    if (!this.A || !this.dotPool) return;
    this.dotPool.clear(); this.trailPool.clear();
    const S = this.sceneDef, now = t;
    for (let s = Math.max(0, t - S.trail * 1.2); s < t; s += 1 / 30) {
      const ld = at(this.loudS, s), n = Math.round((260 + 640 * ld) / 30);
      for (let i = 0; i < n; i++) this.dotPool.push({ birth: s, s0: s, v0: Math.random() * 2 - 1, life: S.trail * (0.45 + 0.5 * Math.random()), kind: 0, flow: 0.01 * Math.random(), mix: Math.random() * 0.5 });
      if (now - s < 8) { const nf = Math.round((25 + 120 * at(this.A.sustain, s)) / 30);
        for (let i = 0; i < nf; i++) this.trailPool.push({ birth: s, s0: s, v0: this.sampleV(s), life: 3 + 6 * at(this.A.sustain, s) + 2 * Math.random(), kind: 0, flow: 0.25 + 0.7 * Math.random(), mix: Math.random() }); }
    }
    this.dotPool.flush(); this.trailPool.flush();
  }

  // ------------------------------------------------------------------ per frame
  update(t, dtWall, playing) {
    if (this.A && this.A.live) this.liveUpload(t);
    if (!this.A || !this.world) return;
    if (this.journey && !this._ghost) {
      const J = this.journey, kNow = this.chapterAt(t), seek = Math.abs(t - (this._lastT ?? t)) > 1.0;
      let want = kNow;
      if (this.trans) { if (seek || t < this.trans.ts - 0.05 || t - this.trans.ts >= this.trans.dur) { this.trans = null; this._tcInit = false; } else want = this.trans.to; }   // inside a passage the new world is already the current one
      if (!this.trans && playing && !seek) { const ka = J.cur + 1; if (ka < J.ch.length && kNow === J.cur && t + this.transLead(ka) >= J.ch[ka].t0) { this.beginTransition(ka, t); want = ka; } }
      if (want !== J.cur) this.enterChapter(want, t);   // a seek or a pause: straight into that chapter's world
    }
    if (!this._ghost) { this._lastT = t; this._lastPlaying = playing; this._lastDt = dtWall; }
    const A = this.A, S = this.sceneDef, U = this.shared;
    U.uTime.value = t; U.uPixel.value = this.pixel;
    GROUND_Y = this.frameAt(t).p.y - 0.03;
    if (!this._ghost) this.adapt();
    const fr = this.frameAt(t);
    const ld = at(this.loudS, t), ldSlow = at(this.loudSlow, t), slope = Math.max(0, Math.min(1, at(this.slope, t) * 3));
    // energy with a rise-rate limit: no sudden full-screen brightness jumps (photosensitivity)
    this.energy += Math.max(-4 * dtWall, Math.min(2.5 * dtWall, ld - this.energy));
    U.uEnergy.value = this.energy; U.uValence.value = at(A.valence, t);
    // character of this moment: 1 = carried by a pulse, 0 = carried by flow
    this.pulseNow = at(A.pulse, t);
    if (this.trailMat) this.trailMat.uniforms.uTrailDt.value = this.trailDt0 * (1.4 - 0.6 * this.pulseNow);   // flowing music draws longer lines
    // beat pulse only when the beat is reliable
    // the hit envelope: the strongest recent onset, decaying in ~0.12 s — drives the punch of the whole picture
    this.hitEnv = t >= this.hitT && t - this.hitT < 1.5 ? this.hitS * Math.exp(-(t - this.hitT) * 8) : 0;
    this.climax = smooth01((this.energy - 0.62) / 0.3);
    {   // build-up and drop (see buildDrops)
      const DS = this.dropState(t); this.charge = DS.c; this.release = DS.r; this.dropKick = DS.k; this.dropNow = DS.d;
      U.uCharge.value = DS.c; U.uRelease.value = DS.r;
      if (this._aper0 === undefined || this._aperId !== S.id) { this._aper0 = U.uAper.value; this._aperId = S.id; }
      U.uAper.value = this._aper0 * (1 - 0.75 * DS.r);   // the lens stops down for the drop: the shock front stays sharp instead of a bokeh haze
      const g = fr.p.clone().addScaledVector(fr.up, 0.9); U.uGather.value.set(g.x, g.y, g.z, 0.7 * DS.c);
      const last = this._dropT ?? t; this._dropT = t;
      if (playing && !this._ghost && t > last && t - last < 0.5) for (const d of this.drops || []) if (d.t > last && d.t <= t) {
        this.dropBurst(d); if (!this.reduceMotion) this._rampT = d.t;
        if (this.worldFx && this.worldFx.onDrop) this.worldFx.onDrop(d, t);
      }
      if (playing && DS.c > 0.02 && DS.d && t < DS.d.t) this.inhale(t, Math.min(0.05, Math.max(0, t - last)), DS.c, fr);
      if (this.worldFx) this.worldFx.drop = DS;
    }
    {   // speed ramp: the strongest hit inside a climax freezes its own explosion — the released particles' clock drops
        // to 12 % for half a second and eases back, while the music, the membrane and the camera run on at full speed
      if (this.hitT !== this._rampHit && this.hitS > 0.78 && this.climax > 0.45 && this.hitT - (this._rampT ?? -99) > 9 && !this.reduceMotion) this._rampT = this.hitT;
      this._rampHit = this.hitT;
      const a = t - (this._rampT ?? -99); let rate = 1;
      if (a >= 0 && a < 1.7) rate = a < 0.1 ? 1 - 0.88 * a / 0.1 : a < 0.6 ? 0.12 : 0.12 + 0.88 * smooth01((a - 0.6) / 1.1);
      const dS = t - (this._rampLast ?? t); this._rampLast = t;
      if (dS > 0 && dS < 0.1) P_LAG += (1 - rate) * dS;
      this.ramp = 1 - rate; U.uLag.value = P_LAG;
    }
    let beatV = 0;
    if (A.beatReliable) { let lb = -9; for (const b of A.beats) { if (b <= t) lb = b; else break; } beatV = Math.exp(-(t - lb) * 7) * 0.8 * this.pulseNow; }
    U.uBeat.value = this.reduceMotion ? 0 : Math.max(beatV, this.hitEnv * (0.45 + 0.5 * this.pulseNow));   // real songs rarely give a clean beat grid: hits pump instead
    if (S.bloom) { this.bloom.strength = S.bloom.strength * (0.12 + 0.14 * this.energy); this.bloom.radius = Math.min(S.bloom.radius, 0.22); this.bloom.threshold = Math.max(0.9, S.bloom.threshold); }   // only the brightest highlights glow, faintly: never a veil over the physics   // glow supports the form, never floods it
    // dynamic range: quiet passages sink into the dark, loud ones open up (energy is rise-rate limited, so no flashes)
    // partial eye adaptation: toward key/L̄, square-rooted so loud still looks brighter than quiet; the eye darkens
    // quickly (≈0.6 s) and recovers slowly (≈2 s); off for ink, whose paper is lit, not luminous
    if (this.probe.logL !== null && (S.fx.adapt ?? 1) > 0) {
      // the reference is the piece's own recent light (≈12 s memory), so each scene keeps its character and only
      // sudden glare or sudden gloom is corrected
      this.logSlow = this.logSlow == null ? this.probe.logL : this.logSlow + (this.probe.logL - this.logSlow) * (1 - Math.exp(-dtWall / 12));
      const want = Math.max(0.72, Math.min(1.3, Math.exp(0.5 * (this.logSlow - this.probe.logL))));
      this.eyeAdapt += (want - this.eyeAdapt) * (1 - Math.exp(-dtWall / (want < this.eyeAdapt ? 0.6 : 2.0)));
    } else this.eyeAdapt = 1;
    {   // the inhale dims and greys the picture a little; the drop brings colour and light back (rate-limited: no flash)
      const want = (1 - (S.style === 1 ? 0.04 : 0.22) * (this.charge || 0)) * (1 + 0.03 * (this.release || 0));   // paper is lit, not luminous: ink barely dims
      this._dropExp = (this._dropExp ?? 1) + Math.max(-1.2 * dtWall, Math.min(1.4 * dtWall, want - (this._dropExp ?? 1)));
    }
    this.renderer.toneMappingExposure = S.exposure * (0.74 + 0.46 * this.energy) * this.eyeAdapt * this._dropExp;
    U.uVisT.value = this.visAt(t); U.uLive.value = 0.72 + 0.6 * this.energy;
    this.updateImpact(t, dtWall, fr, slope);
    this.updateArc(t, dtWall);

    const fin = this.updateShow(t, dtWall, playing);
    this.impact.uniforms.uSat.value *= (1 - 0.42 * (this.charge || 0)) * (1 + 0.22 * (this.release || 0));
    const rows = this.hRows, i1 = Math.min(rows - 1, Math.ceil(t / ROW_DT) + 1), i0 = fin > 0 ? 0 : Math.max(0, Math.floor((t - (S.style === 4 ? 11 : S.trail * 2.2)) / ROW_DT)), per = (COLS - 1) * 6;
    for (const r of this.ribbons) r.geometry.setDrawRange(i0 * per, Math.max(0, i1 - i0) * per);
    for (const d of this.disks) { const u = d.material.uniforms; u.uCenter.value.copy(fr.p); u.uBx.value.copy(fr.bin); u.uBy.value.copy(fr.tan).negate(); u.uUp.value.copy(fr.up); u.uTh.value = this.sliceAngle(t); }

    if (t < this.lastEmitT - 0.2 || t > this.lastEmitT + 1.5) { this.lastEmitT = t; P_LAG = 0; U.uLag.value = 0; this._rampT = -99; this.prefill(t); if (this.instruments) { for (const ins of this.instruments) { ins.si = 0; ins.oi = 0; } this._insT = t; } }   // after a seek: lay down that moment instead of replaying the gap
    this.emitStep(t, Math.max(0, Math.min(t - this.lastEmitT, 0.05)), playing);
    this.lastEmitT = t;

    if (playing && !this._ghost) this.sandStep(t, Math.min(dtWall, 0.05));
    // a grain leaves the surface only where the membrane's acceleration exceeds gravity (Γ = a/g > 1); then it flies
    // a parabola of height ∝ (v² − v_th²)/2g and lands again, several hops a second — on the nodal lines it lies still
    const hopRate = 1.6 * Math.max(0.6, this.visRate(t));
    {   // each grain sits on the membrane: the same field as diskPoint, inlined with per-frame tables (no allocation per grain)
      const M = this.A.modal, c = this.fieldCoef(t, t), live = c.live, mods = live.map(k => M.modes[k]), w = live.map(k => c.amp[k] * c.cos[k]);
      const HT = this._ht || (this._ht = new Float32Array(129)); for (let j = 0; j <= 128; j++) HT[j] = this.ringAt(t, j / 128)[0];
      const th0 = this.sliceAngle(t), R = this.sceneDef.width / 2, Hs = this.sceneDef.height * H_GAIN, P = this.sandPos, sd = this.sand;
      const px = fr.p.x, py = fr.p.y, pz = fr.p.z, bx = fr.bin.x, by = fr.bin.y, bz = fr.bin.z, tx = fr.tan.x, ty = fr.tan.y, tz = fr.tan.z, ux = fr.up.x, uy = fr.up.y, uz = fr.up.z;
      for (let i = 0; i < SAND; i++) {
        const v = sd.v[i], ex = v * v - SAND_VTH * SAND_VTH, r = sd.r[i], ph = sd.phi[i], th = ph + th0, ri = Math.min(255, Math.round(r * 255));
        let lift = 0.04;
        if (ex > 0) { const H = Math.min(0.85, SAND_HOP * ex), u = (t * hopRate * (0.8 + 0.4 * sd.seed[i]) + sd.seed[i]) % 1; lift += H * 4 * u * (1 - u); }
        let h = HT[Math.min(128, Math.round(r * 128))];
        for (let q = 0; q < mods.length; q++) { const md = mods[q]; h += w[q] * md.radial[ri] * (md.orient === 's' ? Math.sin(md.m * th) : Math.cos(md.m * th)); }
        const a = Math.cos(ph) * r * R, b = -Math.sin(ph) * r * R, e = h * Hs + lift, o = i * 3;
        P[o] = px + bx * a + tx * b + ux * e; P[o + 1] = py + by * a + ty * b + uy * e; P[o + 2] = pz + bz * a + tz * b + uz * e;
      }
    }
    this.sandPts.geometry.getAttribute('position').needsUpdate = true;

    this.updateLaser(t, fr);
    this.updateInstruments(t, fr, playing);
    this.dotPool.flush(); this.trailPool.flush();
    if (!this._ghost) { this.updateCamera(t, dtWall, fr, ld, ldSlow, slope); this.updateSculpture();
      const cp = this.camera.position; if (this._pcp && dtWall > 0) (this._camVel ||= new THREE.Vector3()).copy(cp).sub(this._pcp).divideScalar(dtWall); (this._pcp ||= new THREE.Vector3()).copy(cp); }
    U.uCam.value.copy(this.camera.position);
    this.sky.position.copy(this.camera.position);
    const fwd = new THREE.Vector3(); this.camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
    this.updateVoiceLine(t, dtWall);
    U.uMoonDir.value.lerp(fwd.setY(0).normalize().multiplyScalar(0.93).add(new THREE.Vector3(0, this.sceneDef.id === 'tide' ? 0.1 : 0.36, 0)).normalize(), 1 - Math.exp(-dtWall * 0.6)).normalize();   // the sea's moon hangs low ahead, so its path of light runs to the camera
  }

  updateImpact(t, dtWall, fr, slope) {
    const IU = this.impact.uniforms, fx = this.sceneDef.fx, rm = this.reduceMotion ? 0.3 : 1, L = this.ringList || [];
    IU.uTime.value = t; this.lens.uniforms.uTime.value = performance.now() * 0.001;
    let lo = 0, hi = L.length; while (lo < hi) { const m = (lo + hi) >> 1; if (L[m].t <= t) lo = m + 1; else hi = m; }
    for (let k = 0; k < 4; k++) { const r = L[lo - 1 - k]; if (r && t - r.t < 1.4) IU.uHits.value[k].set(r.t, 0.0, 0, 0); /* no screen warp on hits: it reads as the camera shaking */ else IU.uHits.value[k].set(-99, 0, 0, 0); }
    // the radial effects (zoom, shafts, streak, focus) centre on the membrane's place in the frame. When the membrane
    // is behind the camera or far out of frame the projection flips or runs off to infinity: the centre is then held
    // inside the frame and those effects fade out, instead of smearing the whole image from a point far outside it
    const c = fr.p.clone().project(this.camera), behind = !(c.z < 1) || !Number.isFinite(c.x + c.y);
    const ox = behind ? 0 : Math.max(-1.6, Math.min(1.6, c.x)), oy = behind ? 0 : Math.max(-1.6, Math.min(1.6, c.y));
    const onF = behind ? 0 : 1 - smooth01((Math.max(Math.abs(c.x), Math.abs(c.y)) - 1.05) / 0.5);
    this._onF = (this._onF ?? onF) + (onF - (this._onF ?? onF)) * (1 - Math.exp(-dtWall * 6));
    IU.uCenter.value.set(ox * 0.5 + 0.5, oy * 0.5 + 0.5);
    // rush: the climb into a climax and the climax itself pull the picture toward the stage
    const rush = Math.min(1, slope * 1.6 + Math.max(0, this.energy - 0.55) * 1.2) * fx.zoom * rm;   // brief, and the centre stays sharp
    this.rush = (this.rush || 0) + (rush - (this.rush || 0)) * (1 - Math.exp(-dtWall * 3));
    IU.uZoom.value = 0;   // no radial zoom blur: it smeared the membrane's own edge
    { const U = this.shared, fr0 = this.frameAt(t); U.uFocusD.value += (this.camera.position.distanceTo(fr0.p) - U.uFocusD.value) * (1 - Math.exp(-dtWall * 4));   // focus pulls smoothly onto the membrane
      const age = t - P_LAG - (this.hitTP ?? this.hitT); if (t >= this.hitT && age < 2.5) { U.uHitL.value.set(0, 0, 0, this.hitS * Math.exp(-age * 2.2) * (this.reduceMotion ? 0.5 : 1));
        const pp = fr0.p.clone().addScaledVector(fr0.up, 1.2 + 5.0 * Math.min(age, 1.2)); U.uHitL.value.x = pp.x; U.uHitL.value.y = pp.y; U.uHitL.value.z = pp.z; } else U.uHitL.value.w = 0; }
    IU.uFocus.value = (0.28 + 0.3 * (this.hitEnv || 0) + 0.45 * (this.charge || 0)) * (1 - 0.6 * Math.min(1, (this._lookUp || 0) / 6.5)) * (0.3 + 0.7 * this._onF);   // a look-up shot is about the sky: less pull toward the membrane
    const strong = Math.max(0, ((this.hitEnv || 0) - 0.25) / 0.75), ink = this.sceneDef.style === 1;
    IU.uShock.value = 0;
    IU.uRays.value = 0;     // no light shafts over the image: the membrane and its particles stay crisp
    IU.uStreak.value = 0;   // no anamorphic streaks either
  }

  updateLaser(t, fr) {
    const L = this.A.modal.laser, rate = this.A.modal.rate, n1 = L.mask ? Math.floor(t * rate) : Math.min(L.screenX.length - 1, Math.floor(t * rate)), N = this.laserN;
    if (L.mask) this.laserScale = L.scale || this.laserScale;
    const step = 2;                                    // 600 points × 2 samples = 100 ms of trace
    for (let i = 0; i < N; i++) {
      let k = Math.max(0, n1 - (N - 1 - i) * step); if (L.mask) k &= L.mask; const x = L.screenX[k] * this.laserScale, y = L.screenY[k] * this.laserScale;
      const r = Math.min(0.97, Math.hypot(x, y)), ph = Math.atan2(y, x);
      this.laserPts[i].copy(this.diskPoint(fr, t, r, ph, 0.07));
    }
    setStripPoints(this.laserGeo, this.laserPts, null);
    this.laser.material.uniforms.uAlpha.value = Math.min(1, 0.3 + 1.2 * this.energy);
    // the head of the light thread sheds a few motes into the same particle stream
    if (t === this._laserT) return; this._laserT = t;
    const head = this.laserPts[N - 1], now = this.shared.uTime.value;
    for (let i = 0; i < 2; i++) this.dotPool.push({ birth: now, life: 0.9 + Math.random() * 0.8, kind: 1, mix: 0.9, o: head.clone(),
      v: fr.up.clone().multiplyScalar(0.3 + Math.random() * 0.5).add(new THREE.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5).multiplyScalar(0.4)) });
  }

  updateInstruments(t, fr, playing) {
    if (!this.instruments) return;
    const A = this.A, now = this.shared.uTime.value, t0 = Math.max(t - 0.05, Math.min(t, this._insT ?? t)); this._insT = t;
    const f = frameIndex(A, t), calm = this.reduceMotion ? 0.5 : 1;
    for (const ins of this.instruments) { ins.update(t, fr); if (playing && t > t0) ins.emit(this, t, t0, f, now, calm, fr); }
    this.gates.update(t);
    if (this.scope) this.scope.update(t, fr);
    this.nodal.update(t, fr);
    if (this.compass) { const now = performance.now(); this.compass.update(t, fr, this._cmpT ? (now - this._cmpT) / 1000 : 0.016); this._cmpT = now; }
    if (this.shells) this.shells.update(t, fr);
    if (this.air) this.air.update(t, fr);
    this.airSpeed = K_FRONT * AIR_RATIO * (this.sceneDef.width / 2) * this.visRate(t);   // world units per second, for the worlds
    if (this.worldFx) this.worldFx.update(t, Math.max(1e-3, Math.min(0.1, t - (this._wT ?? t) || 1 / 60)), fr); this._wT = t;
    if (!this._ghost) {   // 乐器化身: the band's figures live in the scene itself, outside any one world, and take each world's look
      if (!this.band) this.band = new BandAvatars(this);
      if (this._bandDef !== this.sceneDef) { this._bandDef = this.sceneDef; this.band.restyle(this.sceneDef); }
      this.band.on = this.bandOn !== false; this.band.update(t, this._lastDt ?? 1 / 60, playing);
    }
    // the wavefronts on the membrane: the most recent ones go to the shader; a new one throws a ring of spray
    const R = this.shared.uRings.value, L = this.ringList || [];
    let lo = 0, hi = L.length; while (lo < hi) { const m = (lo + hi) >> 1; if (L[m].t <= t) lo = m + 1; else hi = m; }
    const tauNow = this.visAt(t);
    for (let k = 0; k < RING_SLOTS; k++) { const r = L[lo - 1 - k]; if (r && tauNow - r.tau < TAU_LIFE) R[k].set(r.t, r.a, r.w, r.tau); else R[k].set(-99, 0, 1, -99); }
    if (playing && t > t0) {
      const Rm = this.sceneDef.width / 2;
      for (let i = lo - 1; i >= 0 && L[i].t > t0; i--) {
        const r = L[i], n = Math.round((70 + 520 * r.a) * calm);   // the wavefront scatters a ring of spray outward
        for (let j = 0; j < n; j++) {
          const ph = Math.random() * 2 * Math.PI, rr = 0.04 + 0.1 * Math.random(), o = this.diskPoint(fr, t, rr, ph, 0.05);
          const radial = fr.bin.clone().multiplyScalar(Math.cos(ph)).addScaledVector(fr.tan, -Math.sin(ph));
          (j % 4 ? this.dotPool : this.trailPool).push({ birth: now + Math.random() * 0.05, life: 1.4 + Math.random() * 1.4, kind: 1, mix: 0.7 + 0.3 * Math.random(), o,
            v: radial.multiplyScalar(K_FRONT * this.visRate(t) * Rm * (1.0 + 1.1 * Math.random())).addScaledVector(fr.up, 0.3 + 2.2 * Math.random() * r.a / 0.42) });   // spray rides the front at its speed and fans out past it
        }
      }
    }
  }

  // ------------------------------------------------------------------ camera
  enterFree() {
    this.mode = 'free'; this.blend = null;
    this.controls.target.copy(this.cam.look); this.controls.enabled = true; this.controls.update();
    this.lastP = null; this.onModeChange('free');
  }
  followTrajectory(reset = false) {
    this.blend = { from: this.camera.position.clone(), look: this.controls.enabled ? this.controls.target.clone() : this.cam.look.clone(), k: 0 };
    this.mode = 'follow'; this.controls.enabled = false;
    if (reset) { this.cam.sideS = this.cam.sideS > 0 ? 1 : -1; this.cam.kick = 0; }
    this.onModeChange('follow');
  }
  updateCamera(t, dt, fr, ld, ldSlow, slope) {
    ld = ldSlow;   // the camera follows the loudness of the passage (seconds), never of the beat — a beat-by-beat follow is a pumping shake
    const C = this.cam, S = this.sceneDef.camera, A = this.A, rm = this.reduceMotion ? 0.45 : 1;
    if (this.mode === 'free') {                        // orbit around the playhead, which keeps moving with the music
      if (this.lastP) { const d = fr.p.clone().sub(this.lastP); this.camera.position.add(d); this.controls.target.add(d); }
      this.lastP = fr.p.clone(); this.controls.update(); C.look.copy(this.controls.target); C.pos.copy(this.camera.position);
      if (C.p2) { C.p2.copy(C.pos); C.l2.copy(C.look); C.v2.set(0, 0, 0); C.lv2.set(0, 0, 0); }
      return;
    }
    let secIdx = 0; for (let i = 0; i < A.sections.length; i++) if (t >= A.sections[i]) secIdx = i;
    C.sideS += ((secIdx % 2 ? -1 : 1) - C.sideS) * (1 - Math.exp(-dt * 0.9));
    const crossing = 1 - Math.min(1, Math.abs(C.sideS));
    C.kick *= Math.exp(-dt * 5); C.shake = (C.shake || 0) * Math.exp(-dt * 7); C.roll = (C.roll || 0) * Math.exp(-dt * 2.2);
    this._orbA = (this._orbA || 0) + dt * (0.2 + 0.4 * (this.energy || 0)) * rm;   // the orbit speeds up with the music
    this._flyA = (this._flyA || 0) + dt * (0.2 + 0.14 * (this.energy || 0)) * rm;   // and so does the fly-through
    // approaching a section boundary the camera lifts and pulls back, then drops through the arch
    let lift = 0, near = 1e9; for (const s of this.secInfo.slice(1)) { const d = t - s.t; if (Math.abs(d) < Math.abs(near)) near = d; }
    lift = Math.exp(-(((near + 0.45) / 0.65) ** 2)) * rm;
    // a crane shot opens each loud section: the camera rises and pulls far back for a few seconds, so the whole
    // world of the scene is seen around the stage, then sinks back onto the route
    let reveal = 0; for (const s of this.secInfo.slice(1)) if (s.q > 0.6) { const d = t - s.t; reveal = Math.max(reveal, smooth01((d - 0.6) / 2.2) * (1 - smooth01((d - 5.5) / 2.6))); }
    reveal *= rm; this.reveal = reveal;
    const chg = this.charge || 0, dk = this.dropKick || 0;   // inhale: the camera creeps in and the lens narrows; drop: it is blown back and opens wide
    // the director: where in the song's form we are. Intro: a wide, high establishing view that settles onto the stage;
    // quiet passages: closer, lower, a longer lens; the build before a climax: rising and drawing back so the world opens
    // out; the outro: a slow retreat upward. Scaled by each world (a landscape is shown wide, a reef is seen close)
    const D = this.arc || { intro: 0, verse: 0, build: 0, out: 0 }, DS = this.dirChar(), dRm = this.reduceMotion ? 0.5 : 1;
    const dBack = 1 + dRm * (DS.w * (1.6 * D.intro + 1.9 * D.out) + 0.5 * DS.b * D.build) - 0.22 * DS.c * D.verse;
    const back = ((S.back + 3.5 * ld + 1.2 * slope + 0.8 * lift + 9 * reveal) * (1 - 0.15 * crossing) * (1 - 0.3 * chg) + 7 * dk * rm) * dBack;   // the membrane stays large in frame
    const height = S.height + 2.4 * ld * rm + 1.0 * slope * rm - 2.2 * crossing * rm + 0.8 * lift + 5 * reveal - 0.8 * chg + 2.8 * dk * rm
      + dRm * (DS.w * (DS.h * 5.5 * D.intro + DS.h * 7 * D.out) + 3.2 * DS.b * D.build) - 0.55 * DS.c * D.verse;
    const side = C.sideS * (S.side + 1.2 * Math.sin(0.17 * t) * rm);
    const ahead = this.frameAt(t + 0.9 + 0.6 * ld);
    const fx = this.sceneDef.fx, pz = this.pulseNow ?? 0.5;
    // shots: each section (long ones split into pieces of about 13 s) has its own camera move — chase, orbit, a lead
    // shot that travels ahead looking back at the membrane, a low grazing pass that shows the relief against the sky,
    // a high angle that shows the pattern. A change of shot is a glide of a few seconds, never a cut.
    if (!this._shots || this._shotsA !== A || this._shotsId !== this.sceneDef.id) { this._shots = this.buildShots(); this._shotsA = A; this._shotsId = this.sceneDef.id; }
    const SH = this._shots; let si = 0; for (let i = 0; i < SH.length; i++) if (t >= SH[i].t) si = i;
    if (t < (this._camT ?? 0) - 0.5 || !C.init) for (const x of SH) if (x.t > t - 12) x.path = null;   // a seek back (or a fresh start): weave paths are planned anew
    this._camT = t;
    const kb = smoother01((t - SH[si].t) / ((SH[si].fast ? 1.7 : 3.6) / Math.sqrt(this.camChar().glide))),   /* a drop's shot arrives quickly (still eased: no jolt) */   // a change of shot eases in and out with no step in acceleration (C2), longer in the floating worlds
       sA = this.shotOffset(SH[si], t, fr, back, height, side), sB = si > 0 ? this.shotOffset(SH[si - 1], t, fr, back, height, side) : sA;
    // blend around the membrane, never across it: angle about the up axis, horizontal distance and height separately
    const pol = o => { const h = o.dot(fr.up), x = -o.dot(fr.tan), y = o.dot(fr.bin); return [Math.atan2(y, x), Math.hypot(x, y), h]; };
    const [a0, r0, h0] = pol(sB.off), [a1, r1, h1] = pol(sA.off); let da = a1 - a0; da -= 2 * Math.PI * Math.round(da / (2 * Math.PI));
    const ang = a0 + da * kb, rad = r0 + (r1 - r0) * kb + 2.5 * Math.sin(Math.PI * kb) * Math.min(1, Math.abs(da));   // swing a little wider while it travels round
    const offset = new THREE.Vector3().addScaledVector(fr.tan, -Math.cos(ang) * rad).addScaledVector(fr.bin, Math.sin(ang) * rad).addScaledVector(fr.up, h0 + (h1 - h0) * kb);
    const lookHead = (sB.lh + (sA.lh - sB.lh) * kb) * (1 - 0.45 * D.intro), lookUp = (sB.lu || 0) + ((sA.lu || 0) - (sB.lu || 0)) * kb + (S.lookUp || 0) * (1 - lookHead * 0.5); this._lookUp = lookUp; this._shotFov = (sB.fo || 0) + ((sA.fo || 0) - (sB.fo || 0)) * kb;
    const lf = (sB.lf || 0) + ((sA.lf || 0) - (sB.lf || 0)) * kb, rollK = this.camChar().roll, stiff = (sB.stiff || 4) + ((sA.stiff || 4) - (sB.stiff || 4)) * kb, lookFly = sA.lookOff || sB.lookOff, rollF = ((sB.roll || 0) * (1 - kb) + (sA.roll || 0) * kb) * rollK; this._flyW = lf;
    // flowing music: the camera swings slowly around the stage; rhythmic music: it holds and is pushed in on the hits
    const swing = fx.orbit * (0.25 + 0.75 * (1 - pz)) * 0.95 * Math.sin(0.045 * t + 1.3) * rm * (1 - 0.6 * lookHead) * (1 - lf) * ((sB.sw ?? 1) * (1 - kb) + (sA.sw ?? 1) * kb);   // a shot anchored to a place in the world does not swing
    offset.applyAxisAngle(fr.up, swing);
    const desired = fr.p.clone().add(offset);
    // the crane never passes through the scenery: where the wanted position is inside a tree, a shed or a tower it
    // is lifted clear (the springs below turn that into a smooth rise over it)
    { const W = this.worldFx; if (W && W.blocked && lf < 0.5) for (let k = 0; k < 10 && W.blocked(desired); k++) desired.addScaledVector(fr.up, 1.4); }
    if (!C.init || dt > 0.5) { C.pos = desired.clone(); C.look = ahead.p.clone(); C.vel = new THREE.Vector3(); C.lvel = new THREE.Vector3();
      C.p2 = desired.clone(); C.l2 = ahead.p.clone(); C.v2 = new THREE.Vector3(); C.lv2 = new THREE.Vector3(); C.init = true; }
    const glide = (0.6 + 0.6 * (this.pulseNow ?? 0.5)) * this.camChar().glide;          // flowing music: a slower, gliding camera; each world its own weight
    // a critically damped spring (like a camera crane with a fluid head): no jolt when it starts or stops
    spring(C.pos, C.vel, desired, 1.15 * (2.2 + 0.8 * ld) * glide * (1 - lf) + stiff * lf, dt);   // a heavy crane: big, fluid moves; the fly-through tracks its path tightly
    { const lt = ahead.p.clone().addScaledVector(fr.up, 0.6 - 0.4 * crossing).lerp(fr.p.clone().addScaledVector(fr.up, 0.25), lookHead).addScaledVector(fr.up, lookUp);
      if (lookFly && lf > 0) lt.lerp(fr.p.clone().add(lookFly), lf);
      // framing guard: whatever the shot, the membrane never leaves the picture — if the gaze would carry it past
      // ~55 % of the half-width (80 % of the half-height), the aim turns just enough to keep it there
      if (C.init) this.frameGuard(C.p2, lt, fr.p, 0.55, 0.8, 0);
      spring(C.look, C.lvel, lt, 5.6 * (1 - lf) + 6 * lf, dt); }
    // a second, faster stage on both springs (a fluid head on the crane): the path is smooth to the second derivative,
    // so no change of shot, gate or turn ever arrives as a jolt in acceleration
    { const w1 = 1.15 * (2.2 + 0.8 * ld) * glide * (1 - lf) + stiff * lf; spring(C.p2, C.v2, C.pos, w1 * 2.6 + 2, dt); spring(C.l2, C.lv2, C.look, 9 + 6 * lf, dt); }
    let pos = C.p2, look = C.l2;
    look = look.clone(); this.frameGuard(pos, look, fr.p, 0.7, 0.88, 0.22);   // and on the aim the springs deliver (a soft knee: it eases in, never snaps)
    if (this.blend) {                                   // ease back onto the trajectory after free looking
      this.blend.k = Math.min(1, this.blend.k + dt / 1.8); const e = this.blend.k * this.blend.k * (3 - 2 * this.blend.k);
      pos = this.blend.from.clone().lerp(C.p2, e); look = this.blend.look.clone().lerp(C.l2, e);
      if (this.blend.k >= 1) this.blend = null;
    }
    this.camera.position.copy(pos);
    const sh = 0;   // no camera shake           // a hit shakes the camera a little (none with 稳定观看)
    if (sh > 1e-4) this.camera.position.add(new THREE.Vector3(Math.sin(t * 37.1), Math.sin(t * 41.3 + 1.1), Math.sin(t * 29.7 + 2.3)).multiplyScalar(sh));
    let lookT = look;
    { const T = this.trans, sty = T && T.sty; if (sty && sty.cam && !this._ghost) {   // a passage that moves the camera: down through the water line, or a look up into the sky
      const k = Math.max(0, Math.min(1, (t - T.ts) / T.dur)), b = Math.sin(Math.PI * k) ** 2 * rm;
      if (sty.cam === 'dip') this.camera.position.y -= Math.max(0, this.camera.position.y - GROUND_Y - 0.3) * 0.45 * b;
      else lookT = look.clone().add(new THREE.Vector3(0, b * 0.45 * Math.max(4, this.camera.position.distanceTo(look)), 0)); } }
    this.camera.up.copy(fr.up).lerp(new THREE.Vector3(0, 1, 0), 0.6).normalize();
    this.camera.lookAt(lookT);
    this.camera.rotateZ(0.05 * Math.exp(-((near / 1.4) ** 2)) * (C.sideS >= 0 ? 1 : -1) * rm + rollF * rm);   // banked turns: the fly-through leans into its curves   // a banked turn through the boundary
    const fov = S.fov + 14 * ldSlow * rm + 4 * slope * rm + 2 * lift - 4 * reveal + (this._shotFov || 0) * rm - 8 * chg + 13 * dk * rm + dRm * (3 * D.intro + 4 * DS.b * D.build + 2 * D.out) - 3.5 * DS.c * D.verse;
    C.fov += (fov - C.fov) * (1 - Math.exp(-dt * 1.5));
    this.camera.fov = C.fov;   // the lens breathes with the loudness only, never snaps on a hit   // a hit snaps the lens in, then it breathes back out
    // opening and finale take over the camera; free looking still wins while the stage waits
    const show = this.show;
    if (show) {
      this.wall = (this.wall || 0) + dt;
      const ov = show.mode === 'finale' && this.sculpt ? sculpturePose(this.sculpt, show.from ? { position: show.from.pos } : this.camera, show.card ? show.card.tw : show.still ? 34 : this.wall - (show.w0 || 0), this.camera.aspect) : this.overviewPose(this.wall * 0.05 * rm, show.mode === 'finale'), ease = x => x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
      let P, Lk, F;
      if (show.mode === 'await') { const k = ease(Math.min(1, show.k)); P = this.camera.position.clone().lerp(ov.pos, show.k >= 1 ? 1 : k); Lk = look.clone().lerp(ov.look, k); F = C.fov + (ov.fov - C.fov) * k; if (show.k >= 1) { P = ov.pos; Lk = ov.look; F = ov.fov; } }
      else if (show.mode === 'dive') { const k = ease(show.k), kl = ease(Math.min(1, show.k * 1.8));   // aim settles on the stage first, then the flight in
        P = show.from.pos.clone().lerp(this.camera.position, k); Lk = show.from.look.clone().lerp(look, kl); F = show.from.fov + (C.fov - show.from.fov) * k; }
      else { const k = ease(show.k), age = Math.max(0, this.wall - (show.w0 || 0)), tau = 0.6, coast = show.from.vel ? show.from.vel.clone().multiplyScalar(tau * (1 - Math.exp(-age / tau))) : null;
        P = show.from.pos.clone(); Lk = show.from.look.clone(); if (coast) { P.add(coast); Lk.add(coast); } P.lerp(ov.pos, k); Lk.lerp(ov.look, k); F = show.from.fov + (ov.fov - show.from.fov) * k; }
      this.camera.position.copy(P); this.camera.up.set(0, 1, 0); this.camera.lookAt(Lk); this.camera.fov = F;
      if (show.mode === 'finale' && show.from.dq) { const w = Math.max(0, 1 - show.k / 0.55), sw = w * w * (3 - 2 * w); if (sw > 0) this.camera.quaternion.premultiply(new THREE.Quaternion().slerp(show.from.dq, sw)); }
    }
    // a portrait frame (a phone held upright, a 9:16 video) keeps the width of the view, not its height: the lens
    // opens vertically so the whole membrane still fits across, and the extra height shows more sky and ground
    this._fovRaw = this.camera.fov;
    // (the sculpture's closing shot frames itself for the real picture shape, so the widening hands over to it)
    { const asp = this.camera.aspect; if (asp < 0.9) { const wide = Math.min(92, 2 * Math.atan(Math.tan(this.camera.fov * Math.PI / 360) * 0.9 / asp) * 180 / Math.PI);
      const sk = show && show.mode === 'finale' && this.sculpt ? Math.min(1, show.k) : 0, se = sk < 0.5 ? 4 * sk * sk * sk : 1 - (-2 * sk + 2) ** 3 / 2;
      this.camera.fov = wide + (this.camera.fov - wide) * se; } }
    this.camera.updateProjectionMatrix();
  }

  // the song's form, once per song: where the intro settles, where the outro begins, which moments are built up to
  form() {
    const A = this.A; if (this._form && this._formA === A) return this._form;
    const T = A.duration, S = this.secInfo || [{ t: 0, end: T, q: 0.5 }], last = S[S.length - 1];
    const introEnd = Math.min(Math.max(8, S[0].end), 16, T * 0.25);
    const outStart = (S.length > 1 && T - last.t >= 7 && last.q < 0.75) ? Math.max(last.t, T - 22) : T - Math.min(12, T * 0.15);
    const peaks = []; for (const d of this.drops || []) peaks.push({ t: d.t, bl: d.bl });
    for (let i = 1; i < S.length; i++) if (S[i].q > 0.72 && S[i - 1].q < S[i].q - 0.2 && !peaks.some(p => Math.abs(p.t - S[i].t) < 4)) peaks.push({ t: S[i].t, bl: 2 });
    peaks.sort((a, b) => a.t - b.t);
    this._form = { introEnd, outStart, peaks }; this._formA = A; return this._form;
  }
  // how each world's camera answers the form: w how wide the intro and outro go, h how high, b how far the build
  // draws back, c how close the quiet passages come
  dirChar() { return ({ silver: { w: 0.7, h: 0.8, b: 0.8, c: 1.2 }, glass: { w: 0.75, h: 0.8, b: 0.8, c: 1.2 }, void: { w: 1.3, h: 1.2, b: 1.2, c: 0.9 },
    ink: { w: 1.4, h: 0.9, b: 0.9, c: 0.9 }, ice: { w: 1.2, h: 1.0, b: 1.0, c: 1.0 }, tide: { w: 1.2, h: 0.8, b: 1.0, c: 1.0 }, lacquer: { w: 1.1, h: 1.2, b: 1.0, c: 1.0 },
    dune: { w: 1.3, h: 1.1, b: 1.1, c: 1.0 }, peach: { w: 1.2, h: 1.1, b: 1.0, c: 1.0 }, reef: { w: 0.75, h: 0.7, b: 0.8, c: 1.1 }, ironflower: { w: 1.2, h: 1.3, b: 1.3, c: 0.9 },
    cyber: { w: 0.9, h: 1.0, b: 1.0, c: 1.1 }, forge: { w: 1.0, h: 1.0, b: 1.1, c: 1.0 } })[this.sceneDef.id] || { w: 1, h: 1, b: 1, c: 1 }; }
  // where the song stands, every frame: p progress, e the passage's intensity (sections cross-faded over a few
  // seconds, then smoothed: a slow quantity, never the beat), and the director's weights. The world and the grade
  // follow it, so the picture grows with the music instead of standing as a fixed set
  updateArc(t, dt) {
    const A = this.A; if (!A || !this.secInfo) return; const T = A.duration, S = this.secInfo, F = this.form();
    const k = this.sectionAt(t), cur = S[k]; let q = cur.q;
    const nx = S[k + 1], pv = S[k - 1], X = 3;
    if (nx && nx.t - t < X) q += (nx.q - q) * smooth01(1 - (nx.t - t) / X) * 0.5;
    if (pv && t - cur.t < X) q += (pv.q - q) * smooth01(1 - (t - cur.t) / X) * 0.5;
    const seek = !this.arc || Math.abs(t - (this.arc.t ?? t)) > 1.5;
    const e = seek ? q : this.arc.e + (q - this.arc.e) * (1 - Math.exp(-dt / 1.6));
    const intro = 1 - smooth01(t / F.introEnd), out = smooth01((t - F.outStart) / Math.max(4, T - F.outStart));
    let build = 0; for (const pk of F.peaks) { const W = 9, a = pk.t - W; if (t >= a && t < pk.t) build = Math.max(build, smooth01((t - a) / (W - pk.bl * 0.5))); else if (t >= pk.t && t < pk.t + 1.2) build = Math.max(build, 1 - smooth01((t - pk.t) / 1.2)); }
    build *= 1 - intro;
    const verse = smooth01((0.5 - e) / 0.3) * (1 - intro) * (1 - out) * (1 - build);
    const mom = this.moment, post = mom ? smooth01((t - mom.t) / 4) : smooth01((t / T - 0.6) / 0.3);
    this.arc = { t, p: Math.max(0, Math.min(1, t / T)), e, intro, out, build, verse, post };
    this.applyArcGrade();
    const W = this.worldFx; if (W && W.arc) W.arc(t, this.arc);
  }
  // the colour story each world tells over a song: [shadow tint, highlight tint] at its start and at its end, how much
  // that follows the passage's intensity (m) rather than the clock, and how the saturation breathes with it (s)
  applyArcGrade() {
    const G = this._lookG; if (!G) return; const LU = this.lens.uniforms, a = this.arc;
    const ARC = { silver: [[0.97, 1.0, 1.05], [0.98, 1.0, 1.03], [1.0, 1.0, 1.0], [1.05, 1.01, 0.96], 0.5, 0.08],
      glass: [[1.02, 0.98, 1.03], [1.05, 1.0, 0.97], [0.97, 1.0, 1.04], [1.0, 1.01, 1.02], 0.2, 0.1],
      lacquer: [[0.95, 0.98, 1.08], [1.0, 1.0, 1.0], [0.98, 0.97, 1.04], [1.07, 1.0, 0.88], 0.35, 0.12],
      tide: [[0.96, 0.99, 1.06], [0.98, 1.0, 1.03], [0.94, 0.98, 1.1], [1.03, 1.02, 0.98], 0.3, 0.08],
      cyber: [[1.0, 1.0, 1.0], [1.0, 1.0, 1.0], [0.97, 1.0, 1.06], [1.04, 0.98, 1.04], 0.75, 0.22],
      forge: [[0.98, 0.98, 1.04], [1.0, 1.0, 0.98], [1.0, 0.97, 0.98], [1.08, 0.98, 0.84], 0.8, 0.16],
      void: [[0.97, 0.98, 1.06], [1.0, 1.0, 1.0], [1.02, 0.96, 1.08], [1.03, 0.98, 1.05], 0.4, 0.14],
      ice: [[0.96, 1.0, 1.05], [0.98, 1.03, 1.0], [1.0, 0.97, 1.06], [1.03, 0.99, 1.04], 0.3, 0.14],
      dune: [[0.98, 0.99, 1.04], [1.02, 1.01, 0.98], [0.92, 0.95, 1.1], [1.09, 0.98, 0.84], 0.15, 0.1],
      peach: [[0.96, 0.99, 1.07], [0.99, 1.0, 1.02], [0.97, 0.95, 1.02], [1.09, 1.0, 0.86], 0.1, 0.1],
      reef: [[0.97, 1.0, 1.04], [0.98, 1.0, 1.02], [0.96, 1.01, 1.03], [1.04, 1.03, 0.98], 0.85, 0.16],
      ironflower: [[0.98, 0.98, 1.04], [1.0, 1.0, 1.0], [0.9, 0.95, 1.12], [1.07, 0.99, 0.9], 0.45, 0.14] }[this.sceneDef.id];
    if (!ARC) return;   // ink: paper takes no tint; its story is told in the ink itself
    const pS = smooth01(a.p), w = Math.max(0, Math.min(1, (1 - ARC[4]) * pS + ARC[4] * a.e));
    const mx = (x, y) => x + (y - x) * w;
    // mood → colour, as listeners match them (Palmer, Schloss, Xu & Prado-León, PNAS 2013: music heard as happier is
    // matched with more saturated, lighter, yellower colours; sadder with greyer, bluer ones). The valence estimate is
    // low-confidence, so the shift is small: highlights ±3 % warm/cool and saturation ±8 %
    const vw = this.A && this.A.valence ? Math.max(-1, Math.min(1, (at(this.A.valence, a.t) - 0.5) * 2)) : 0;
    LU.uShT.value.set(G.sh[0] * mx(ARC[0][0], ARC[2][0]), G.sh[1] * mx(ARC[0][1], ARC[2][1]), G.sh[2] * mx(ARC[0][2], ARC[2][2]));
    LU.uHiT.value.set(G.hi[0] * mx(ARC[1][0], ARC[3][0]) * (1 + 0.025 * vw), G.hi[1] * mx(ARC[1][1], ARC[3][1]) * (1 + 0.006 * vw), G.hi[2] * mx(ARC[1][2], ARC[3][2]) * (1 - 0.03 * vw));
    LU.uFilm.value = Math.max(G.film, 0.75);
    LU.uLook.value.x = G.sat * (1 + ARC[5] * (a.e - 0.5) * 2) * (1 + 0.08 * vw);
  }
  // each world moves its camera in its own manner: how heavy the crane is (glide: lower is slower and more
  // floating), how long a shot is held, how far the camera banks in turns
  camChar() { return ({ silver: { glide: 1.3, len: 1.0, roll: 0.0 }, ink: { glide: 0.6, len: 1.35, roll: 0.3 }, glass: { glide: 0.9, len: 1.1, roll: 0.5 },
    lacquer: { glide: 0.8, len: 1.2, roll: 0.6 }, tide: { glide: 0.75, len: 1.15, roll: 0.8 }, cyber: { glide: 1.2, len: 0.85, roll: 1.0 }, forge: { glide: 1.1, len: 0.9, roll: 0.8 },
    void: { glide: 0.55, len: 1.3, roll: 1.25 }, ice: { glide: 0.7, len: 1.25, roll: 0.4 }, dune: { glide: 0.8, len: 1.15, roll: 0.5 }, peach: { glide: 0.7, len: 1.2, roll: 0.4 }, reef: { glide: 0.55, len: 1.3, roll: 0.6 }, ironflower: { glide: 1.0, len: 0.95, roll: 0.7 } })[this.sceneDef.id] || { glide: 1, len: 1, roll: 1 }; }
  buildShots() { const out = this._buildShots(); this.recallShots(out); this.lyricCuts(out); return out; }
  // with lyrics, a change of shot waits for (or comes just before) the start of a sung line, as an editor cuts on the
  // phrase: each cut within 1.6 s of a line start moves onto it, if the shots on either side stay ≥ 4 s away.
  // The climax and the fast drop shots keep their own timing
  lyricCuts(out) {
    const L = this.lyrT; if (!L || this.reduceMotion) return;
    for (let i = 1; i < out.length; i++) { const sh = out[i]; if (sh.kind === 'climax' || sh.fast || sh.t > 1e8) continue;
      let b = null, d = 1.6; for (const x of L) { const e = Math.abs(x - sh.t); if (e < d) { d = e; b = x; } }
      if (b == null) continue; const nt = Math.max(0, b - 0.08);
      if (nt - out[i - 1].t < 4 || (out[i + 1] && out[i + 1].t - nt < 4)) continue; sh.t = nt; sh.lyric = true; }
  }
  // 段落再现: when the music returns to something heard before (a chorus coming back, see repeatSegments), the camera
  // returns to the move it made then — the same kind of shot, from the same side — so the repeat is seen as a repeat.
  // The song's climax and the fast drop shots keep their own moves
  recallShots(out) {
    const R = this.A.repeats; if (!R || !R.length || this.reduceMotion) return;
    const shotAt = t => { let s = null; for (const x of out) if (x.t <= t) s = x; return s; };
    for (const g of R) {
      if (out.some(x => x.kind === 'climax' && g.t0 > x.t - 4 && g.t0 < x.t + 16)) continue;
      const src = shotAt(g.t0 - g.lag + 0.5); if (!src || src.kind === 'climax' || src.recall) continue;
      const sh = out.find(x => x.t >= g.t0 - 6 && x.t <= g.t0 + 4);
      if (sh) { if (sh.kind === 'climax' || sh.fast || sh === src) continue; sh.kind = src.kind; sh.dir = src.dir; sh.recall = true; }
      else if (g.t1 - g.t0 >= 8) out.push({ t: g.t0, kind: src.kind, dir: src.dir, recall: true });
    }
    out.sort((a, b) => a.t - b.t);
  }
  _buildShots() {
    const A = this.A, T = A.duration, secs = [...A.sections.filter(x => x < T - 2), T], out = [], calm = this.reduceMotion;
    // each world has its own camera language: a signature move (first, and again every few shots) among the shared ones
    // 'weave' (穿梭) flies out of the stage's orbit and threads through the world itself — between towers, crystals,
    // palaces, dishes, through the fireworks — and comes home; every world has it twice in its round of moves
    // worlds with little scenery keep the camera on the physical subject (the membrane): close, slow, studied; worlds
    // full of things to fly through (fireworks, lanterns, stars, towers, a lava river) weave through them often
    const order = { silver: ['rail', 'hero', 'orbit', 'top', 'rail', 'low'], glass: ['macro', 'hero', 'worm', 'orbit', 'macro', 'top'], void: ['drift', 'hero', 'orbit', 'top', 'drift', 'crane'],
      ink: ['scroll', 'weave', 'low', 'scroll', 'hero', 'lead'], ice: ['vista', 'weave', 'low', 'vista', 'hero', 'orbit'],
      tide: ['skim', 'weave', 'low', 'weave', 'orbit', 'weave'], lacquer: ['rise', 'weave', 'worm', 'weave', 'orbit', 'weave'], dune: ['tele', 'weave', 'crane', 'weave', 'orbit', 'weave'], peach: ['bank', 'weave', 'low', 'weave', 'vista', 'hero'], reef: ['ascend', 'weave', 'drift', 'orbit', 'ascend', 'weave'], ironflower: ['shower', 'weave', 'heroic', 'weave', 'shower', 'orbit'],
      cyber: ['descend', 'weave', 'lead', 'weave', 'worm', 'weave'], forge: ['heroic', 'weave', 'low', 'weave', 'orbit', 'weave'] }[this.sceneDef.id] || ['orbit', 'weave', 'crane', 'lead', 'worm', 'hero'];
    const focus = ['silver', 'glass', 'void'].includes(this.sceneDef.id);
    const CH = this.camChar();
    let k = 0, last = -99;
    // a new move at each section start (or every 8–11 s inside a long one), but never sooner than 7 s after the last:
    // short sections are joined rather than skipped, so every song keeps changing shot
    for (let i = 0; i < secs.length - 1; i++) { const a = secs[i], b = secs[i + 1], q = (this.secInfo && this.secInfo[i] && this.secInfo[i].q) || 0.5, step = (q > 0.6 ? 8 : 11) * CH.len;
      for (let x = a, j = 0; x < b - 2; x += step, j++) { if (x - last < 7 || T - x < 4) continue;
        const first = out.length === 0; out.push({ t: x, kind: first || calm ? 'chase' : (j === 0 && q > 0.6 && k % 3 === 2 ? (focus ? 'hero' : 'weave') : order[k % order.length]), dir: k % 2 ? -1 : 1 }); last = x; if (!first) k++; } }   // some loud sections open with the fly-through
    if (!out.length) out.push({ t: 0, kind: 'chase', dir: 1 });
    { // the director's cut over the plain sequence:
      const F = this.form(), quietSet = new Set(['vista', 'crane', 'top', 'tele', 'rise', 'descend', 'scroll', 'skim', 'weave', 'shower', 'ascend', 'bank']);
      // the intro holds its establishing view (no new move until it has settled); the outro is one long retreat
      for (let i = out.length - 1; i > 0; i--) if (out[i].t < F.introEnd - 1 || out[i].t > F.outStart - 3) out.splice(i, 1);
      if (!calm && T - F.outStart > 5) out.push({ t: F.outStart, kind: 'chase', dir: 1 });
      // quiet sections: close moves on the membrane itself, not flights through the world
      const near = focus ? ['hero', 'macro'] : ['hero', 'low'];
      let qn = 0; for (const sh of out) { const q = (this.secInfo[this.sectionAt(sh.t)] || {}).q ?? 0.5; if (q < 0.38 && quietSet.has(sh.kind)) sh.kind = near[qn++ % 2]; }
      // every drop but the song's moment: the world's own signature shot, arriving fast on the hit
      const sig = { silver: 'hero', glass: 'hero', void: 'crane', ink: 'scroll', ice: 'vista', tide: 'skim', lacquer: 'rise', dune: 'tele', peach: 'bank', reef: 'ascend', ironflower: 'shower', cyber: 'descend', forge: 'heroic' }[this.sceneDef.id] || 'crane';
      if (!calm) for (const d of this.drops || []) { if (d.moment || d.t < F.introEnd || d.t > F.outStart - 6) continue;
        for (let i = out.length - 1; i > 0; i--) if (out[i].t > d.t - 6 && out[i].t < d.t + 7) out.splice(i, 1);
        out.push({ t: d.t - 0.2, kind: sig, dir: (Math.round(d.t) % 2) ? 1 : -1, fast: true }); }
      out.sort((a, b) => a.t - b.t); }
    // the song's moment gets a shot of its own that nothing interrupts: the camera creeps in low over the membrane
    // through the inhale, and on the release rises and pulls far back in one long arc, turning round the stage, the
    // lens opening, so the whole world is seen as the burst spreads through it; then it hands back to the sequence
    const M = this.moment;
    if (M && !calm && M.t > 8 && T - M.t > 10) { const tm = M.t, kept = out.filter(s => s.t < tm - 11 || s.t > tm + 16);
      // the shot after the climax: the first signature move the climax displaced (so no world loses its own move),
      // never the same as the shot that follows it
      const gone = out.filter(s => !kept.includes(s) && s.kind !== 'chase').map(s => s.kind), next = kept.find(s => s.t > tm + 9);
      const pool = [...gone.filter(x => x !== 'weave'), ...gone, ...order].filter(x => x !== (next && next.kind)), after = { t: tm + 9, kind: pool[0] || order[k % order.length], dir: 1 };
      kept.push({ t: tm - 4, kind: 'climax', tm, dir: (Math.round(tm) % 2) ? 1 : -1 }); if (T - tm > 20 && tm + 9 > this.form().outStart - 3) after.t = 1e9; if (T - after.t > 4) kept.push(after);
      { const F = this.form(); if (T - F.outStart > 5 && F.outStart > tm + 10 && !kept.some(x => x.t >= F.outStart - 3)) { for (let i = kept.length - 1; i >= 0; i--) if (kept[i].t > F.outStart) kept.splice(i, 1); kept.push({ t: F.outStart, kind: 'chase', dir: 1 }); } }   /* the outro keeps its retreat */
      kept.sort((a, b) => a.t - b.t); if (!kept.length || kept[0].t > 0) kept.unshift({ t: 0, kind: 'chase', dir: 1 }); return kept; }
    return out;
  }
  // 穿梭: a flight path for a weave shot, planned once when it starts. It leaves from where the camera is, passes
  // through two or three gates the world offers along the stretch of route the stage is about to travel (gaps
  // between its towers, crystals, palaces, dishes; the bursts of a fireworks show), each at the moment the stage
  // passes it, and comes home behind the stage. Without gates of its own, the world is threaded close along the
  // cleared corridor beside the route, swooping low and high
  planWeave(sh, back, height) {
    const W = this.worldFx, D = sh.D = 11, t0 = sh.t, T = this.A.duration, dir = sh.dir || 1, Rm = this.sceneDef.width / 2;
    const at = x => this.frameAt(Math.max(0, Math.min(T, x)));
    const pts = [{ t: t0, p: (this.cam.p2 || this.cam.pos).clone() }];
    let gates = W && W.weavePlan ? W.weavePlan(t0, D, dir) : null;
    if (!gates && W && W.weavePoints) { const cand = W.weavePoints().filter(g => g.t > t0 + 2.2 && g.t < t0 + D - 2.5).sort((a, b) => a.t - b.t);
      gates = []; let last = -99, lastSide = 0;
      for (const g of cand) { if (g.t - last < 2.2) continue; const fr = at(g.t), sd = Math.sign(g.p.clone().sub(fr.p).dot(fr.bin)) || 1;
        const lat = Math.abs(g.p.clone().sub(fr.p).dot(fr.bin)); if (lat > 120) continue;
        if (gates.length && sd === lastSide && cand.some(c => c.t > g.t && c.t - g.t < 2.5)) continue;   // prefer alternating sides
        gates.push({ t: g.t, p: g.p.clone() }); last = g.t; lastSide = sd; if (gates.length >= 3) break; } }
    if (!gates || !gates.length) { gates = [];
      for (const [k, side, up] of [[0.33, dir, 0.35], [0.62, -dir, 1.4]]) { const tt = t0 + D * k, fr = at(tt);
        gates.push({ t: tt, p: fr.p.clone().addScaledVector(fr.bin, side * (Rm + 10)).addScaledVector(fr.up, Math.max(1.6, height * up)).addScaledVector(fr.tan, 6) }); } }
    const fe = at(t0 + D), home = { t: t0 + D, p: fe.p.clone().addScaledVector(fe.tan, -back).addScaledVector(fe.up, height), home: true };
    sh.path = [...pts, ...gates, home];
    // never through a wall: if the flight would pass inside anything solid, the gates are dropped for the corridor swoop
    if (W && W.blocked) { let hit = false; for (let k = 1; k < 60 && !hit; k++) hit = W.blocked(this.weaveAt(sh, t0 + D * k / 60));
      if (hit) { const g2 = []; for (const [k, side, up] of [[0.33, dir, 0.35], [0.62, -dir, 1.4]]) { const tt = t0 + D * k, fr = at(tt);
          g2.push({ t: tt, p: fr.p.clone().addScaledVector(fr.bin, side * (Rm + 10)).addScaledVector(fr.up, Math.max(1.6, height * up)).addScaledVector(fr.tan, 6) }); }
        sh.path = [...pts, ...g2, home]; } }
  }
  // position on the weave path: a Catmull–Rom spline through the timed points (time-scaled tangents, so speed is
  // continuous); the end point is re-taken from the moving stage, so the flight lands where the stage now is
  weaveAt(sh, t) {
    const P = sh.path, n = P.length, last = P[n - 1];
    const tt = Math.max(P[0].t, Math.min(last.t, t)); let i = 0; while (i < n - 2 && tt > P[i + 1].t) i++;
    const a = P[Math.max(0, i - 1)], b = P[i], c = P[i + 1], d = P[Math.min(n - 1, i + 2)], h = c.t - b.t, u = (tt - b.t) / Math.max(h, 1e-3);
    const m1 = c.p.clone().sub(a.p).multiplyScalar(h / Math.max(c.t - a.t, 1e-3)), m2 = d.p.clone().sub(b.p).multiplyScalar(h / Math.max(d.t - b.t, 1e-3));
    const u2 = u * u, u3 = u2 * u;
    return b.p.clone().multiplyScalar(2 * u3 - 3 * u2 + 1).addScaledVector(m1, u3 - 2 * u2 + u).addScaledVector(c.p, -2 * u3 + 3 * u2).addScaledVector(m2, u3 - u2);
  }
  // a shot's camera offset from the membrane centre (in the moving frame), and how far it looks at the membrane itself (1) rather than ahead (0)
  shotOffset(sh, t, fr, back, height, side) {
    const o = new THREE.Vector3(), d = sh.dir;
    switch (sh.kind) {
      case 'weave': { if (!sh.path) this.planWeave(sh, back, height);
        const P = this.weaveAt(sh, t), pn = this.weaveAt(sh, t + 0.08), pp = this.weaveAt(sh, t - 0.08), dir = pn.clone().sub(pp), sp = dir.length() / 0.16; dir.normalize();
        const acc = pn.clone().add(pp).addScaledVector(P, -2).multiplyScalar(1 / (0.08 * 0.08)), right = dir.clone().cross(fr.up).normalize();
        const roll = Math.max(-0.14, Math.min(0.14, -acc.dot(right) * 0.009));                         /* banked into each turn, by the path's own curvature */
        const home = smooth01((t - (sh.t + sh.D - 3)) / 3);                                             /* the last seconds: eyes back on the stage */
        const ah = this.weaveAt(sh, t + 0.9).sub(P); ah.addScaledVector(fr.up, -0.7 * ah.dot(fr.up));   /* look where it flies, but keep the horizon: climbs and dives tilt the gaze only a little */
        const lookOff = P.clone().addScaledVector(ah, 3).sub(fr.p);
        /* the gaze stays between where it flies and the membrane: the world streams past, the stage stays in the picture */
        const up = { dune: 7, lacquer: 6, tide: 3.5, ice: 4 }[this.sceneDef.id] || 0;   /* where the world's subject is in the sky (stars, lanterns, fireworks, aurora), the flight looks up into it */
        return { off: P.sub(fr.p), lh: 1, lf: 0.45 * (1 - home), lookOff, roll: roll * (1 - home), fo: 14 * (1 - home) + 4, stiff: 10, lu: up * (1 - home) }; }
      // hero: the physical subject itself — a slow, close, low orbit round the membrane that pushes in, a slightly long lens
      case 'hero': { const k = smooth01((t - sh.t) / 14), W = this.sceneDef.width * 0.5;
        o.addScaledVector(fr.tan, -(W * 1.5 + back * (0.55 - 0.2 * k))).applyAxisAngle(fr.up, d * (0.5 + 0.03 * (t - sh.t))).addScaledVector(fr.up, Math.max(1.4, height * (0.9 - 0.2 * k)));
        return { off: o, lh: 1, lu: 0.2, fo: -6 - 4 * k }; }
      case 'climax': { const u = t - sh.tm, inh = smooth01((u + 4) / 3.5), e = smooth01(u / 3.8), e2 = smooth01(u / 7);
        const cx = { dune: [0.35, 8], ice: [0.4, 7], lacquer: [0.25, 9], tide: [0.45, 10], forge: [0.3, 5], ink: [0.6, 3], cyber: [0.35, 7], peach: [0.8, 1.5], reef: [0.45, 6], ironflower: [0.3, 5] }[this.sceneDef.id] || [1, 0];   /* [how high it rises, how far it tilts up]: where the climax fills the sky, it stays low and looks up into it */
        const r = back * (1.0 + 0.18 * inh * (1 - e) + 0.9 * e), h = height * (1.0 + 0.3 * inh * (1 - e) + 1.6 * e * cx[0]) + 0.4;   /* the build rises and draws back; the release opens wider still */
        o.addScaledVector(fr.tan, -r).applyAxisAngle(fr.up, d * (0.35 + 1.2 * e2)).addScaledVector(fr.up, h);
        return { off: o, lh: 0.7 + 0.25 * inh - 0.25 * e * Math.min(1, cx[1] / 8), fo: 2 * inh * (1 - e) + 8 * e + 0.8 * cx[1] * e, lu: -0.6 * e + cx[1] * e }; }
      case 'orbit': { o.addScaledVector(fr.tan, -back * 1.05).addScaledVector(fr.bin, side * 0.3).applyAxisAngle(fr.up, d * (this._orbA - (sh.a0 ?? (sh.a0 = this._orbA || 0))) - d * 0.5).addScaledVector(fr.up, height * 1.05 + 0.4); return { off: o, lh: 0.85 }; }
      // fly-through (FPV): a figure-8 that dives low through the burst cloud above the membrane, climbs out at the
      // ends and swings back through; wide lens, looking where it flies, leaning into each turn by the curve's own
      // sideways acceleration (a banked turn, smooth — never a shake)
      case 'fly': { const W = this.sceneDef.width * 0.5, A = W * 2.8, B = W * 2.1, p0 = this._flyA - (sh.f0 ?? (sh.f0 = this._flyA || 0)) + (d > 0 ? 0 : Math.PI);
        const P = q => new THREE.Vector3().addScaledVector(fr.bin, A * Math.sin(q)).addScaledVector(fr.tan, B * Math.sin(q) * Math.cos(q)).addScaledVector(fr.up, W * 1.5 - W * 0.6 * Math.cos(2 * q) + 0.5);
        const e = 0.04, pc = P(p0), pn = P(p0 + e), pp = P(p0 - e), dir = pn.clone().sub(pp).normalize();
        const acc = pn.clone().add(pp).addScaledVector(pc, -2).multiplyScalar(1 / (e * e)), right = dir.clone().cross(fr.up).normalize();
        const roll = Math.max(-0.16, Math.min(0.16, -acc.dot(right) * 0.008));
        const lookOff = pc.clone().addScaledVector(dir, 12).lerp(fr.up.clone().multiplyScalar(0.8), 0.3);
        return { off: pc, lh: 0.5, lf: 1, lookOff, roll, fo: 24 }; }
      // worm's-eye: low beside the membrane, wide lens, looking up past it into the sky
      case 'worm': return { off: o.addScaledVector(fr.tan, -back * 0.55).addScaledVector(fr.up, 0.55).addScaledVector(fr.bin, d * (this.sceneDef.width * 0.5 + 2.5)), lh: 0.3, lu: 6.5, fo: 14 };
      // crane: starts low and close, rises and pulls back over twelve seconds until the whole world opens up around the stage
      case 'crane': { const k = smooth01((t - sh.t) / 12); return { off: o.addScaledVector(fr.tan, -back * (0.7 + 1.1 * k)).addScaledVector(fr.up, 0.8 + (height + back * 1.2) * k).addScaledVector(fr.bin, d * Math.abs(side) * 0.7), lh: 1 - 0.75 * k, lu: 3.5 * k, fo: 10 * k }; }   // and tilts up as it rises, so it ends on the horizon
      case 'lead': return { off: o.addScaledVector(fr.tan, back * 1.1).addScaledVector(fr.up, height * 1.05 + 0.8).addScaledVector(fr.bin, d * (this.sceneDef.width * 0.5 + 5.5)), lh: 1 };   // ahead and to one side: clear of the field still to come
      case 'low': return { off: o.addScaledVector(fr.tan, -back * 0.3).addScaledVector(fr.up, Math.max(0.9, height * 0.38)).addScaledVector(fr.bin, d * back * 0.95), lh: 0.55 };   // from the side, so the carved field runs off to one side
      case 'top': return { off: o.addScaledVector(fr.tan, -back * 0.5).addScaledVector(fr.up, height + back * 0.95).addScaledVector(fr.bin, side * 0.4), lh: 1 };
      // ---- signature moves, one per world ----
      // silver · rail: a machine-precise side track, square to the route, long lens — the stage as an instrument on a bench
      case 'rail': { const k = smooth01((t - sh.t) / 14); return { off: o.addScaledVector(fr.bin, d * back * 1.7).addScaledVector(fr.up, height * 0.85 + 1.0 + 1.6 * k).addScaledVector(fr.tan, -back * 0.08), lh: 1, fo: -14 }; }
      // ink · scroll (手卷): high and to the side, sliding along the route as a handscroll is unrolled; level, slightly long lens
      case 'scroll': { const u = Math.min(1, (t - sh.t) / 16); return { off: o.addScaledVector(fr.bin, d * back * 1.45).addScaledVector(fr.up, height * 1.2 + 2.0).addScaledVector(fr.tan, back * 1.3 * (0.5 - u)), lh: 0.85, fo: -8 }; }
      // glass · macro: a slow, close, low orbit just outside the rim — near crystals pass through the foreground
      case 'macro': { const W = this.sceneDef.width * 0.5; o.addScaledVector(fr.tan, -(W * 1.35 + 1.5)).applyAxisAngle(fr.up, d * (0.4 + 0.07 * (t - sh.t))).addScaledVector(fr.up, 0.9); return { off: o, lh: 0.95, lu: 1.0, fo: 4 }; }
      // lacquer · rise: straight up beside the stage, past the storeys of the towers, tilting at last to the lanterns
      case 'rise': { const k = smooth01((t - sh.t) / 14), W = this.sceneDef.width * 0.5; return { off: o.addScaledVector(fr.bin, d * (W + 6)).addScaledVector(fr.tan, -back * 0.45).addScaledVector(fr.up, 0.7 + 16 * k), lh: 1 - 0.6 * k, lu: 22 * k * k, fo: 8 * k }; }
      // tide · skim: just over the water ahead of the stage, looking back at it, long lens, rocking gently with the swell
      case 'skim': { const W = this.sceneDef.width * 0.5, u = t - sh.t; return { off: o.addScaledVector(fr.tan, back * 1.35).addScaledVector(fr.bin, d * W * 0.55).addScaledVector(fr.up, 2.7 + 0.3 * Math.sin(u * 0.7)), lh: 1, fo: -10, roll: 0.035 * Math.sin(u * 0.45) }; }
      // cyber · descend: high in the street canyon looking down at the stage, the towers converging, sinking to street level
      case 'descend': { const k = smooth01((t - sh.t) / 14); return { off: o.addScaledVector(fr.tan, -back * (3.8 - 1.8 * k)).addScaledVector(fr.bin, d * 2).addScaledVector(fr.up, 21 - 15 * k), lh: 0.85, lu: 3 - 2 * k, fo: 16 - 10 * k }; }
      // forge · heroic: low by the lava, looking up at the stage against the fire, a slow push in
      case 'heroic': { const k = smooth01((t - sh.t) / 14); return { off: o.addScaledVector(fr.tan, -back * (1.45 - 0.7 * k)).addScaledVector(fr.bin, d * 2.2).addScaledVector(fr.up, 1.7 + 0.6 * k), lh: 1, lu: 1.4, fo: 6 - 8 * k }; }
      // void · drift: weightless — a slow turn round the stage while the horizon itself rolls a little, as nothing is 'up'
      case 'drift': { const u = t - sh.t; o.addScaledVector(fr.tan, -back * 1.55).applyAxisAngle(fr.up, d * 0.05 * u).addScaledVector(fr.up, height * 0.6 + 0.5); return { off: o, lh: 0.95, fo: 4, roll: 0.2 * Math.sin(0.11 * u) * d }; }
      // ice · vista: far back and low, nearly still: the stage small under the aurora, a long take
      case 'vista': return { off: o.addScaledVector(fr.tan, -back * 2.7).addScaledVector(fr.up, 2.6).addScaledVector(fr.bin, d * Math.abs(side) * 0.6), lh: 0.8, lu: 7, fo: 14 };
      // peach · bank (溪岸): low on the far bank, beside the stage, sliding back along the stream as the stage passes;
      // a slightly long lens stacks the blossoming trees behind it
      case 'bank': { const u = smooth01((t - sh.t) / 14), W = this.sceneDef.width * 0.5;
        return { off: o.addScaledVector(fr.tan, back * (0.7 - 1.4 * u)).addScaledVector(fr.bin, d * (W + 15)).addScaledVector(fr.up, 4.2 + 1.2 * u), lh: 1, lu: 0.8, fo: -9 }; }
      // reef · ascend (仰望): level with the bell, turning slowly round it and tilting up toward the bright window of
      // the surface, the jellyfish drifting across it in silhouette
      case 'ascend': { const k = smooth01((t - sh.t) / 12); o.addScaledVector(fr.tan, -back * (0.9 + 0.3 * k)).applyAxisAngle(fr.up, d * (0.3 + 0.02 * (t - sh.t))).addScaledVector(fr.up, 0.3 + 0.5 * k);
        return { off: o, lh: 0.8, lu: 2 + 3.5 * k, fo: 10 }; }
      // ironflower · shower (花棚下): the camera waits by the shed the stage is about to pass, low under its canopy,
      // looking up into the iron flowers (that shed is struck again and again meanwhile), the stage crossing the
      // frame beyond; then it rejoins the stage
      case 'shower': { const W = this.worldFx;
        if (sh.spot === undefined) { sh.spot = null;
          if (W && W.sheds && W.sheds.length) { let b = null, bs = 1e9; for (const S of W.sheds) { const e = Math.abs(S.t - (sh.t + 4.5)); if (e < bs) { bs = e; b = S; } }
            if (b && bs < 6) { const fm = this.frameAt(b.t), toR = new THREE.Vector3(fm.p.x - b.x, 0, fm.p.z - b.z).normalize(), tg = new THREE.Vector3(-toR.z, 0, toR.x);
              sh.shed = b; sh.top = new THREE.Vector3(b.x, b.top != null ? b.top - 2 : W.gy + 6.5, b.z);
              /* behind the shed, in line with it and the stage as it passes: iron flowers in the foreground, the stage beyond them;
                 turned a little either way until no house stands there */
              const away = toR.clone().negate(), Yx = new THREE.Vector3(0, 1, 0);
              for (const a of [0.5 * d, -0.5 * d, 0.8 * d, -0.8 * d, 1.15 * d, -1.15 * d]) { const dir = away.clone().applyAxisAngle(Yx, a), q = new THREE.Vector3(b.x, W.gy + (b.boat != null ? 3.4 : 2.6), b.z).addScaledVector(dir, 15 + (b.R > 5 ? 5 : 0));   /* off the line, so the shed never hides the stage */
                if (!W.blocked(q) && !(W.houses || []).some(h => (h.x - q.x) ** 2 + (h.z - q.z) ** 2 < 8.5 * 8.5) && !W.sheds.some(S => S !== b && (S.x - q.x) ** 2 + (S.z - q.z) ** 2 < (9 + (S.R > 5 ? 4 : 0)) ** 2)) { sh.spot = q; break; } }
              if (!sh.spot) sh.spot = new THREE.Vector3(b.x, W.gy + 2.6, b.z).addScaledVector(tg, 15); } } }
        const low = o.clone().addScaledVector(fr.tan, -back * 0.3).addScaledVector(fr.up, Math.max(0.9, height * 0.38)).addScaledVector(fr.bin, d * back * 0.95);
        if (!sh.spot) return { off: low, lh: 0.55 };
        if (W) { W.focus = sh.shed; W.focusT1 = sh.t + 10; }
        const home = smooth01((t - sh.t - 7.5) / 4);
        return { off: sh.spot.clone().sub(fr.p).lerp(low, home), lh: 0.75, lf: 0.4 * (1 - home), lookOff: sh.top.clone().sub(fr.p), fo: 8 * (1 - home), stiff: 3, lu: 1.0 * (1 - home), sw: home }; }
      // dune · tele: far to the side with a long lens, the dishes compressed behind the stage, panning with it
      case 'tele': return { off: o.addScaledVector(fr.tan, -back * 0.5).addScaledVector(fr.bin, d * back * 4.2).addScaledVector(fr.up, height * 0.8 + 5.5), lh: 1, lu: 1.5, fo: -22 };
      default: return { off: o.addScaledVector(fr.tan, -back).addScaledVector(fr.up, height).addScaledVector(fr.bin, side), lh: 0 };
    }
  }

  // the jade's inner clouds, mottling and veins never change: their noise is baked once (on the GPU) into a tiling
  // texture — four independent fields, 32 texels per lattice unit, periodic over 16 units — and read back with a
  // few texture taps instead of ~30 noise evaluations per pixel
  jadeNoise() {
    if (this._jn) return this._jn.texture;
    const rt = new THREE.WebGLRenderTarget(512, 512, { type: THREE.UnsignedByteType, depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true });
    const q = new FullScreenQuad(new THREE.ShaderMaterial({ vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: `varying vec2 vUv;
float h(vec2 i, float per, float sd) { i = mod(i, per); return fract(sin(dot(i + sd, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p, float per, float sd) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i, per, sd), h(i + vec2(1, 0), per, sd), f.x), mix(h(i + vec2(0, 1), per, sd), h(i + vec2(1, 1), per, sd), f.x), f.y); }
float fb(vec2 p, int n, float sd) { float s = 0.0, a = 0.5, per = 16.0; for (int i = 0; i < 5; i++) { if (i >= n) break; s += a * vn(p, per, sd); p *= 2.0; per *= 2.0; a *= 0.5; } return n == 5 ? s : s * 1.143; }
void main() { vec2 p = vUv * 16.0; gl_FragColor = vec4(fb(p, 5, 0.0), fb(p, 3, 17.0), fb(p, 3, 41.0), fb(p, 3, 73.0)); }` }));
    const r = this.renderer, prev = r.getRenderTarget(); r.setRenderTarget(rt); q.render(r); r.setRenderTarget(prev); q.dispose();
    this._jn = rt; return rt.texture;
  }
  render() {
    if (this.trans && !this._ghost) this.ghostFrame();   // the outgoing world first, then this one over it
    const cam = this.camera, taa = this.taa, P = cam.projectionMatrix.elements;
    let jx = 0, jy = 0;
    if (taa && taa.enabled) {
      cam.updateMatrixWorld();
      this._vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);           // this frame without jitter: next frame's history lives here
      const n = (this._taaN = (this._taaN % 16) + 1), hal = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
      jx = (hal(n, 2) - 0.5) * 2 / this.res.x; jy = (hal(n, 3) - 0.5) * 2 / this.res.y;
      P[8] += jx; P[9] += jy; cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      taa.invVP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert(); taa.prevVP.copy(this._vpPrev);
      if (cam.position.distanceToSquared(this._camPrev) > 16) taa.valid = false;            // a cut: no history to use
    }
    if (this.ao) {    // contact shadows: per scene strength (paper and glass have none)
      const id = this.sceneDef && this.sceneDef.id, A = this.ao.uniforms, str = { silver: 0.55, lacquer: 0.4, tide: 0.5 }[id] || 0;
      this.ao.enabled = str > 0; A.uStr.value = str; A.uR.value = id === 'lacquer' ? 1.4 : 1.0; A.uFrame.value = this._taaN;
      A.uProj.value.copy(cam.projectionMatrix); A.uPInv.value.copy(cam.projectionMatrixInverse); }
    if (this.vol) {   // light in the air: per scene (night sea: moonlit sea haze; jade: moon + lanterns in the mist; others: off)
      const V = this.vol.uniforms, id = this.sceneDef && this.sceneDef.id, on = id === 'tide' || id === 'lacquer';
      this.vol.enabled = !!on && !!(taa && taa.enabled);
      if (this.vol.enabled) { V.tDepth.value = taa.depth || null; V.uOn.value = taa.depth ? 1 : 0; V.uCam.value.copy(cam.position); V.uMoonDir.value.copy(this.shared.uMoonDir.value); V.uFrame.value = this._taaN;
        for (let k = 0; k < 4; k++) V.uLampM.value[k].copy(this.shared.uLampM.value[k]);
        const lvl = this.worldFx ? (this.worldFx.level ?? this.worldFx.cloudY ?? 0) : 0;
        if (id === 'tide') { V.uMoonC.value.setRGB(0.55, 0.62, 0.78).multiplyScalar(0.012); V.uDens.value = 0.01; V.uH.value = 5; V.uY0.value = lvl; V.uLampK.value = 160; V.uLampR.value = 18;
          const fl = this.worldFx && this.worldFx.u && this.worldFx.u.uFlash && this.worldFx.u.uFlash.value;   // a burst overhead lights its own smoke
          V.uLampC.value.setRGB(0.9, 0.86, 0.8); V.uLampM.value[0].set(fl ? fl.x : 0, fl ? fl.y : -1e4, fl ? fl.z : 0, fl ? Math.min(1, fl.w) * 0.6 : 0); for (let k = 1; k < 4; k++) V.uLampM.value[k].w = 0; }
        else { V.uLampC.value.setRGB(1.0, 0.55, 0.22); V.uMoonC.value.setRGB(0.45, 0.5, 0.7).multiplyScalar(0.012); V.uDens.value = 0.018; V.uH.value = 12; V.uY0.value = lvl; V.uLampK.value = 2.2; V.uLampR.value = 1; } } }
    if (this.worldFx && this.worldFx.preRender) this.worldFx.preRender(this.renderer, this.scene, this.camera);
    if (!this._ghost) this.renderSculptMask();
    this.composer.render();
    if (this.trans && !this._ghost && this.transU) { const r = this.renderer, ac = r.autoClear; r.autoClear = false; r.setRenderTarget(null); r.render(this.transScene, this.transCam); r.autoClear = ac; }
    if (taa && taa.enabled) { P[8] -= jx; P[9] -= jy; cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert(); this._vpPrev.copy(this._vp); this._camPrev.copy(cam.position); }
  }
  // ------------------------------------------------------------------ posters, postcards, video
  // render at a set size (in pixels) instead of the window's; null returns to the window
  setFixedSize(W, H) {
    if (W) { if (!this._fixed) this._fixed = { pr: this.renderer.getPixelRatio() }; this._fixed.W = W; this._fixed.H = H; this.renderer.setPixelRatio(1); }
    else if (this._fixed) { const pr = this._fixed.pr; this._fixed = null; this.renderer.setPixelRatio(pr); }
    this.resize();
  }
  maxRenderSize() { const gl = this.renderer.getContext(); return Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_VIEWPORT_DIMS)[0]); }
  // a still frame of this moment, supersampled: the same instant rendered many times, each with the camera shifted by
  // a different fraction of a pixel (a Halton pattern), and averaged. Edges, fine lines and particles resolve
  // smoothly and the film grain averages away; nothing moves between the samples, so nothing smears.
  // Leaves the result on the canvas and returns it as a PNG.
  async renderStill(samples = 16) {
    const r = this.renderer, sz = r.getDrawingBufferSize(new THREE.Vector2()), w = sz.x, h = sz.y, cam = this.camera, P = cam.projectionMatrix.elements;
    if (!this._acc) {
      this._accTex = null;
      const vs = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
      this._accAdd = new FullScreenQuad(new THREE.ShaderMaterial({ vertexShader: vs, uniforms: { t: { value: null }, k: { value: 1 } }, depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending, toneMapped: false,
        fragmentShader: 'uniform sampler2D t; uniform float k; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(t, vUv).rgb * k, 1.0); }' }));
      this._accOut = new FullScreenQuad(new THREE.ShaderMaterial({ vertexShader: vs, uniforms: { t: { value: null } }, depthTest: false, depthWrite: false, toneMapped: false,
        fragmentShader: 'uniform sampler2D t; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(t, vUv).rgb, 1.0); }' }));
      this._acc = true;
    }
    if (!this._accRT || this._accRT.width !== w || this._accRT.height !== h) { if (this._accRT) this._accRT.dispose(); this._accRT = new THREE.WebGLRenderTarget(w, h, { type: GPU.floatBlend ? THREE.FloatType : THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false }); }
    if (!this._accTex || this._accTex.image.width !== w || this._accTex.image.height !== h) { if (this._accTex) this._accTex.dispose(); this._accTex = new THREE.FramebufferTexture(w, h); }
    const IU = this.impact.uniforms, grain = IU.uGrain.value; IU.uGrain.value = 0;
    const hal = (i, b) => { let f = 1, x = 0; while (i > 0) { f /= b; x += f * (i % b); i = Math.floor(i / b); } return x; };
    const p8 = P[8], p9 = P[9], ac = r.autoClear;
    r.setRenderTarget(this._accRT); r.setClearColor(0x000000, 0); r.clear(); r.setRenderTarget(null);
    try {
      for (let i = 0; i < samples; i++) {
        P[8] = p8 + (hal(i + 1, 2) - 0.5) * 2 / w; P[9] = p9 + (hal(i + 1, 3) - 0.5) * 2 / h; cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
        this.render();
        r.setRenderTarget(null); r.copyFramebufferToTexture(new THREE.Vector2(0, 0), this._accTex);
        this._accAdd.material.uniforms.t.value = this._accTex; this._accAdd.material.uniforms.k.value = 1 / samples;
        r.autoClear = false; r.setRenderTarget(this._accRT); this._accAdd.render(r); r.autoClear = ac; r.setRenderTarget(null);
        if (i % 4 === 3) await new Promise(res => setTimeout(res, 0));
      }
    } finally { P[8] = p8; P[9] = p9; cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert(); IU.uGrain.value = grain; r.autoClear = ac; }
    this._accOut.material.uniforms.t.value = this._accRT.texture; r.setRenderTarget(null); this._accOut.render(r);
    return await this.canvasBlob();
  }
  // the canvas as a PNG, labelled with the colour space its pixels are really in. (Chrome keeps labelling a WebGL
  // canvas Display P3 after it has been switched back to sRGB, so a file written straight from it would open
  // oversaturated; drawing it into a 2D canvas converts correctly, and that canvas's label is right.)
  canvasBlob() {
    const src = this.canvas, c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    const g = c.getContext('2d', { colorSpace: this.p3 ? 'display-p3' : 'srgb' }); g.drawImage(src, 0, 0);
    return new Promise(res => c.toBlob(res, 'image/png'));
  }
  // adaptive sharpness. The canvas never renders more than a pixel budget (~2.2 MP, a 1080p frame): a full-screen
  // window on a high-density display would otherwise be 10–20× the pixels of a small window. Below that, the render
  // scale drops quickly while frames are slow (and may go below one pixel per CSS pixel on a large window — the
  // image is upscaled smoothly), and climbs back slowly when there is headroom. Timed on the wall clock, so even
  // very slow frames count at their real length.
  // Resolution: a fixed pixel budget (≈3 MP — a sharp 16:9 frame at retina density), never below ≈1.7 MP and
  // never above the display's own density. It is set once and only ever lowered, never toggled up and down:
  // every change reallocates the render buffers, and a resolution that keeps changing is itself a stutter.
  // When frames are slow the reflections get cheaper first, then multisampling drops from 4× to 2×, then the resolution steps down.
  prCap() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight, px = Math.max(1, w * h);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (this.ultra) { const u = Math.max(Math.min(dpr * 2, Math.sqrt(12e6 / px)), Math.min(dpr, 1)); return { max: u, min: u }; }   // 极致: supersampled past the display's own density (up to 2× per axis, ≈12 MP), never lowered
    // phones and tablets start at 2× (a 3× screen is 2.25× the pixels for detail the eye barely resolves at arm's length)
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const max = Math.max(Math.min(dpr, coarse ? 2 : 3, Math.sqrt(9.5e6 / px)), Math.min(dpr, 1));
    // the floor follows the display: never below ≈0.9 MP or 60 % of the start density, whichever is sharper, and never below 0.75
    const min = Math.min(max, Math.max(Math.sqrt((coarse ? 0.55e6 : 0.9e6) / px), 0.6 * max, Math.min(dpr, 0.75)));   // a phone's GPU is weaker and its pixels finer: it may go lower
    return { max, min };
  }
  // 极致画质 (ultra): for a fast GPU, a poster-grade live picture — the frame is rendered at up to twice the display's
  // density on each axis and filtered down (supersampling on top of 4× multisampling), reflections at full resolution,
  // and nothing is ever lowered to keep the frame rate. Switching it off returns to the adaptive budget.
  setUltra(on) {
    this.ultra = !!on; const mir = this.worldFx && this.worldFx.mirror;
    if (mir) { mir.scale = on ? 1 : 0.5; mir.cap = on ? 2600 : 1400; }
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) if (rt.samples !== 4) { rt.samples = 4; rt.dispose(); if (rt.depthTexture) rt.depthTexture.dispose(); }
    this._prInit = true; this._adT = 0; this.resize();
  }
  // the quality ladder, decided on the median of the last ~90 frames (a single hitch — a shader compiling, a world
  // being built — never lowers anything): reflections first, then 4× → 2× multisampling, then the resolution in
  // steps sized by how far the frames are from 60 fps. Re-armed from the top whenever the viewer picks a scene.
  qualityReset() {
    if (this.ultra || this._fixed) return;
    const id = this.sceneDef && this.sceneDef.id, M = (this._qMem ||= {})[id];   // a world seen before starts where it settled
    const mir = this.worldFx && this.worldFx.mirror; if (mir) mir.scale = M ? M.mir : 0.5;
    const ns = M ? M.samples : 4;
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) if (rt.samples !== ns) { rt.samples = ns; rt.dispose(); if (rt.depthTexture) rt.depthTexture.dispose(); }
    this._ft = null; this._adT = -1.5; this._okT = 0; this._tryT = 0; this._ceil = 0; this._prInit = !M; if (M) this.renderer.setPixelRatio(Math.min(M.pr, this.prCap().max)); this.resize();
  }
  qualityRemember() { const id = this.sceneDef && this.sceneDef.id; if (!id || this.ultra || this._fixed) return; const mir = this.worldFx && this.worldFx.mirror;
    (this._qMem ||= {})[id] = { pr: this.renderer.getPixelRatio(), samples: this.composer.renderTarget1.samples, mir: mir ? mir.scale : 0.5 }; }
  adapt() {
    if (this._fixed) return;   // a poster or a video: its size is set, not adapted
    const now = performance.now(), dt = this._lastA ? Math.min(0.5, (now - this._lastA) / 1000) : 1 / 60; this._lastA = now;
    if (!(dt > 0)) return;
    if (document.hidden) { this._ft = null; return; }
    if (this.trans || this._building) return;   // two worlds drawn for a few beats: not a reason to lower the sharpness
    if (this.ultra) { const mir = this.worldFx && this.worldFx.mirror; if (mir) { mir.scale = 1; mir.cap = 2600; } const { max } = this.prCap(); if (Math.abs(this.renderer.getPixelRatio() - max) > 1e-3) { this.renderer.setPixelRatio(max); this.resize(); } return; }
    const F = this._ft || (this._ft = { a: new Float32Array(90), n: 0 }); F.a[F.n++ % 90] = dt;
    this._adT = (this._adT || 0) + dt;
    const { max, min } = this.prCap(); const pr = this.renderer.getPixelRatio(), mir = this.worldFx && this.worldFx.mirror;
    const set = v => { this.renderer.setPixelRatio(v); this.resize(); this._adT = 0; F.n = 0; this.qualityRemember(); };
    if (pr > max * 1.001) { set(max); return; }
    if (this._adT < 1.6 || F.n < 60) return;
    const m = Array.from(F.a.subarray(0, Math.min(90, F.n))).sort((x, y) => x - y)[Math.min(90, F.n) >> 1];
    this._fps = m;
    if (m <= 1 / 52) {   // the way back up: a slow stretch (another app, a hot laptop) must not cost the sharpness for good.
      // After 15 s at a steady 60 the resolution tries one step up; if that costs the frame rate it returns at once and
      // that density becomes this world's ceiling
      this._okT = m <= 1 / 57 ? (this._okT || 0) + dt : 0;
      const cap = Math.min(max, this._ceil || 9);
      if (this._okT > 15 && pr < cap * 0.999) { this._okT = 0; this._tryT = now; this._tryFrom = pr; set(Math.min(cap, pr * 1.15)); }
      return;
    }
    this._okT = 0;
    if (this._tryT && now - this._tryT < 9000) { this._ceil = this._tryFrom; this._tryT = 0; set(this._tryFrom); return; }
    this._tryT = 0;
    const done = () => { this._adT = 0; F.n = 0; this.qualityRemember(); };
    if (mir && mir.scale > 0.3) { mir.scale = 0.3; done(); }
    else if (this.composer.renderTarget1.samples > 2) { for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) { rt.samples = 2; rt.dispose(); if (rt.depthTexture) rt.depthTexture.dispose(); } done(); }
    else if (this.air && this.air.frac > 0.5) { this.air.setFrac(this.air.frac * 0.75); done(); }
    else if (pr > min * 1.001) set(Math.max(min, pr * Math.max(0.7, Math.min(0.9, Math.sqrt((1 / 58) / m)))));   // pixels scale with pr²: one step aims straight at 60 fps
    else if (!this._strained) { this._strained = true; done(); if (this.onStrain) this.onStrain(); }   // the last rung: the page around the picture gets lighter
  }



}

// ------------------------------------------------------------------ helpers
function spring(x, v, target, w, dt) {
  const n = Math.max(1, Math.ceil(dt * w / 0.4)), h = dt / n;
  for (let i = 0; i < n; i++) { v.addScaledVector(target.clone().sub(x), w * w * h).multiplyScalar(1 / (1 + 2 * w * h)); x.addScaledVector(v, h); }   // implicit damping: stable
}
function smooth01(x) { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); }
function smoother01(x) { x = Math.max(0, Math.min(1, x)); return x * x * x * (x * (6 * x - 15) + 10); }
function tex(data, w, h, format) {
  const t = new THREE.DataTexture(data, w, h, format, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t;
}
function buildDiskGeometry() {
  const NR = 128, NP = 384, pos = [], aR = [], aP = [], idx = [];
  for (let i = 0; i <= NR; i++) for (let j = 0; j <= NP; j++) { pos.push(0, 0, 0); aR.push(i / NR); aP.push(j / NP * Math.PI * 2); }
  for (let i = 0; i < NR; i++) for (let j = 0; j < NP; j++) { const a = i * (NP + 1) + j, b = a + 1, c = a + NP + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aR', new THREE.Float32BufferAttribute(aR, 1)); g.setAttribute('aPhi', new THREE.Float32BufferAttribute(aP, 1));
  g.setIndex(idx); return g;
}
function smoothArr(arr, a) {
  const n = arr.length, out = new Float32Array(n); let s = arr[0];
  for (let i = 0; i < n; i++) { s += a * (arr[i] - s); out[i] = s; }
  s = out[n - 1]; for (let i = n - 1; i >= 0; i--) { s += a * (out[i] - s); out[i] = s; } return out;
}
function mulberry(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function gauss() { return Math.sqrt(-2 * Math.log(Math.random() + 1e-12)) * Math.cos(2 * Math.PI * Math.random()); }
function poisson(lam) { if (lam <= 0) return 0; if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * gauss())); let k = 0, p = Math.exp(-lam), s = p; const u = Math.random(); while (u > s) { k++; p *= lam / k; s += p; } return k; }
