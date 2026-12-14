// 声场雕塑 — when the last note ends, the whole piece freezes into one object. Every moment of the song becomes one
// slice of a tube that winds upward in a slow helix: the slice's outline is the membrane's own profile at that moment
// (its ridges are the drumhead's modes), its girth is the loudness (quiet passages thin, the climax the most
// expansive), and its colour is the palette of the world that moment was played in. Section boundaries are fine
// rings; the song's moment is a brighter band. No two pieces make the same object.
import * as THREE from 'three';
import { at } from './audio.js';

const ROW_DT = 0.055, AROUND = 96;

const VERT = /* glsl */`
attribute vec3 aCA, aCB, aCC; attribute vec4 aD;   // aD: song position 0..1, ridge -1..1, accent, section line
varying vec3 vN, vW, vCA, vCB, vCC; varying vec4 vD;
void main() { vCA = aCA; vCB = aCB; vCC = aCC; vD = aD; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w; }`;
const FRAG = /* glsl */`
uniform vec3 uCam, uKey; uniform float uReveal, uPaper, uGain, uSlices, uSlicePh;
varying vec3 vN, vW, vCA, vCB, vCC; varying vec4 vD;
void main() {
  float u = vD.x; if (u > uReveal) discard;
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(uCam - vW), l = normalize(uKey), h = normalize(l + v);
  float ndl = max(dot(n, l), 0.0), wrap = 0.5 + 0.5 * dot(n, l), fr = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  float spec = pow(max(dot(n, h), 0.0), 60.0);
  float ridge = vD.y, acc = vD.z;
  vec3 base = mix(vCB, vCA, smoothstep(-0.6, 0.9, ridge));
  float aaL = fwidth(vD.w) * 1.5, line = 1.0 - smoothstep(0.0, aaL + 0.002, vD.w);   // section rings
  float front = smoothstep(0.012, 0.0, uReveal - u) * step(uReveal, 0.999);            // the growing edge
  // time slices: one fine contour on every half beat (fewer for a long piece) — each is the membrane's outline at that instant, so the
  // drumhead's modes run round the object as wavy rings, packed where the music is quiet, opened up where it swells
  float sc = u * uSlices - uSlicePh, sd = abs(fract(sc) - 0.5), sw = fwidth(sc);
  float slice = 1.0 - smoothstep(sw * 0.35, sw * 1.05, 0.5 - sd);
  slice *= smoothstep(0.3, 0.08, sw);                                  // too dense to resolve: let them go rather than shimmer
  vec3 c;
  if (uPaper > 0.5) {   // paper worlds: a pale porcelain body modelled by its shading, the slices drawn in ink
    vec3 paper = vec3(0.93, 0.915, 0.88);
    c = mix(paper, base, 0.18 + 0.2 * smoothstep(0.2, 1.0, ridge));
    c *= 0.62 + 0.38 * wrap; c += vec3(0.1) * spec;
    c = mix(c, base * 0.55, 0.35 * fr);
    c = mix(c, base * 0.35, 0.75 * slice); c = mix(c, base * 0.2, 0.8 * line); c = mix(c, vCC, 0.3 * acc);
  } else {   // dark worlds: a glossy dark body; the slices and rim carry the light
    vec3 body = vCB * 0.09 + base * 0.05;
    c = body * (0.35 + 0.9 * ndl) + vCC * (0.5 * spec) + vCA * 0.55 * fr;
    c += vCA * slice * (0.35 + 0.5 * smoothstep(-0.3, 1.0, ridge) + 0.9 * acc);
    c = mix(c, vCC * 1.1, 0.8 * line);
  }
  c = mix(c, vCC * 1.2, front);
  gl_FragColor = vec4(c * uGain, 1.0); }`;

function pct(arr, q) { const s = Array.from(arr).sort((a, b) => a - b); return s[Math.floor(q * (s.length - 1))] || 1; }

export function buildSculpture(stage, tEnd) {   // tEnd: where it stands (default: where the piece ended)
  const A = stage.A, T = A.duration, data = stage.hBake, rows = stage.hRows; if (!data || !rows || T < 3) return null;
  const COLS = Math.round(data.length / rows / 2);
  // the ridge scale: the membrane's typical full swing over the whole piece
  const absH = new Float32Array(Math.min(rows, 4000)); for (let i = 0; i < absH.length; i++) { const r = Math.floor(i * rows / absH.length); let m = 0; for (let j = 0; j < COLS; j++) m = Math.max(m, Math.abs(data[(r * COLS + j) * 2])); absH[i] = m; }
  const hN = Math.max(1e-6, pct(absH, 0.97));
  const hAt = (t, j) => { const x = Math.max(0, Math.min(rows - 1, t / ROW_DT)), i = Math.floor(x), f = x - i, i2 = Math.min(rows - 1, i + 1);
    return data[(i * COLS + j) * 2] * (1 - f) + data[(i2 * COLS + j) * 2] * f; };
  // the helix: turns with the length of the piece; the route's own turning bends it, so no two are alike
  const turns = Math.max(1.25, Math.min(3.5, T / 40)), Hs = 30, Rs = 13, N = Math.max(160, Math.min(2400, Math.round(T * 7)));
  const fr0 = stage.frameAt(0), heading = t => { const f = stage.frameAt(t); return Math.atan2(f.tan.z, f.tan.x); };
  let hd0 = heading(0), hPrev = hd0, unw = 0; const head = new Float32Array(N);
  for (let i = 0; i < N; i++) { const t = T * i / (N - 1), h = heading(t); let d = h - hPrev; d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI; unw += d; hPrev = h; head[i] = unw; }
  const M = stage.moment, secs = (stage.secInfo || []).slice(1).map(s => s.t);
  const loudN = t => Math.min(1, Math.max(0, at(stage.loudS, t)));
  const slowN = t => Math.min(1, Math.max(0, at(stage.loudSlow || stage.loudS, t)));
  // centreline, girth
  const C = [], Wd = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const u = i / (N - 1), t = T * u, phi = 2 * Math.PI * turns * u + 0.35 * head[i], r = Rs * (0.62 + 0.45 * slowN(t));
    C.push(new THREE.Vector3(Math.cos(phi) * r, Hs * u, Math.sin(phi) * r));
    let w = 0.32 + 3.0 * Math.pow(loudN(t), 1.5);
    if (M) w *= 1 + 0.3 * Math.exp(-(((t - M.t) / 3) ** 2));
    w *= Math.min(1, Math.sin(Math.min(1, u / 0.025) * Math.PI / 2) ** 0.6) * Math.min(1, Math.sin(Math.min(1, (1 - u) / 0.025) * Math.PI / 2) ** 0.6);
    Wd[i] = w;
  }
  // a smoothed girth (no spikes) and a rotation-minimising frame along the helix
  { const W2 = Math.max(4, Math.round(N / T * 0.9)), w2 = Float32Array.from(Wd); for (let i = 0; i < N; i++) { let s = 0, n = 0; for (let d = -W2; d <= W2; d++) { const k = i + d; if (k >= 0 && k < N) { const g = 1 - Math.abs(d) / (W2 + 1); s += w2[k] * g; n += g; } } Wd[i] = s / n; } }
  { // girth never changes faster than the tube advances (no skirts or fins): limited both ways along its length
    const ds = i => C[Math.min(N - 1, i + 1)].distanceTo(C[i]), k = 0.45;
    for (let i = 1; i < N; i++) Wd[i] = Math.min(Wd[i], Wd[i - 1] + k * ds(i - 1));
    for (let i = N - 2; i >= 0; i--) Wd[i] = Math.min(Wd[i], Wd[i + 1] + k * ds(i)); }
  const Tn = C.map((p, i) => C[Math.min(N - 1, i + 1)].clone().sub(C[Math.max(0, i - 1)]).normalize());
  const Nm = [], Bn = []; let nrm = new THREE.Vector3(0, 1, 0).sub(Tn[0].clone().multiplyScalar(Tn[0].y)).normalize();
  for (let i = 0; i < N; i++) { if (i) { const t0 = Tn[i - 1], t1 = Tn[i], ax = new THREE.Vector3().crossVectors(t0, t1), s = ax.length(); if (s > 1e-6) nrm.applyAxisAngle(ax.normalize(), Math.asin(Math.min(1, s))); }
    nrm.sub(Tn[i].clone().multiplyScalar(nrm.dot(Tn[i]))).normalize(); Nm.push(nrm.clone()); Bn.push(new THREE.Vector3().crossVectors(Tn[i], nrm)); }
  // colours by world (journey-aware)
  const defAt = t => stage.journey ? stage.journey.ch[stage.chapterAt(t)].def : stage.sceneDef;
  const col = new THREE.Color();
  const V = N * (AROUND + 1), pos = new Float32Array(V * 3), ca = new Float32Array(V * 3), cb = new Float32Array(V * 3), cc = new Float32Array(V * 3), dd = new Float32Array(V * 4);
  const secLine = t => { let m = 9; for (const s of secs) m = Math.min(m, Math.abs(t - s)); return m / T; };
  for (let i = 0; i < N; i++) {
    const u = i / (N - 1), t = T * u, def = defAt(t), w = Wd[i], sl = secLine(t), acc = M ? Math.exp(-(((t - M.t) / 2.2) ** 2)) : 0;
    const tw = Math.PI * 1.5 * u * turns + 0.5 * head[i], e1 = Nm[i].clone().multiplyScalar(Math.cos(tw)).addScaledVector(Bn[i], Math.sin(tw)), e2 = Bn[i].clone().multiplyScalar(Math.cos(tw)).addScaledVector(Nm[i], -Math.sin(tw));   // a blade that turns slowly as the piece goes on
    const cA = col.set(def.colA).toArray(), cB = col.set(def.colB).toArray(), cC = col.set(def.colC ?? def.colA).toArray();
    for (let k = 0; k <= AROUND; k++) {
      const a = (k % AROUND) / AROUND, j = Math.round(a * (COLS - 1)), ang = a * 2 * Math.PI;
      const j0 = Math.max(0, j - 2), j1 = Math.min(COLS - 1, j + 2), hv = (hAt(t, j0) + 2 * hAt(t, j) + hAt(t, j1)) / 4 / hN, rr = w * Math.max(0.4, 1 + 0.24 * Math.max(-1.2, Math.min(1.4, hv)));
      const p = C[i].clone().addScaledVector(e1, Math.cos(ang) * rr * 1.75).addScaledVector(e2, Math.sin(ang) * rr * 0.4), o = i * (AROUND + 1) + k;
      pos.set([p.x, p.y, p.z], o * 3); ca.set(cA, o * 3); cb.set(cB, o * 3); cc.set(cC, o * 3); dd.set([u, Math.max(-1, Math.min(1, hv)), acc, sl], o * 4);
    }
  }
  const idx = new (V > 65535 ? Uint32Array : Uint16Array)((N - 1) * AROUND * 6); let q = 0;
  for (let i = 0; i < N - 1; i++) for (let k = 0; k < AROUND; k++) { const a = i * (AROUND + 1) + k, b = a + AROUND + 1; idx[q++] = a; idx[q++] = b; idx[q++] = a + 1; idx[q++] = a + 1; idx[q++] = b; idx[q++] = b + 1; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aCA', new THREE.BufferAttribute(ca, 3)); g.setAttribute('aCB', new THREE.BufferAttribute(cb, 3)); g.setAttribute('aCC', new THREE.BufferAttribute(cc, 3)); g.setAttribute('aD', new THREE.BufferAttribute(dd, 4));
  g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals(); g.computeBoundingSphere();
  // the slices fall on the beat: one every half beat, doubled (beat, bar...) until the whole piece has at most ~220,
  // so a long song reads as clearly as a short one instead of packing into a solid hatch
  const sl = (() => { const tp = A.tempo > 30 && A.tempo < 260 ? A.tempo : 120, b0 = A.beats && A.beats.length ? A.beats[0] : 0;
    let dt = 30 / tp; while (T / dt > 220) dt *= 2; return { n: T / dt, ph: (b0 / dt) % 1 }; })();
  const end = stage.frameAt(tEnd ?? T).p, paper = stage.sceneDef.ui === 'light';
  const U = { uCam: { value: new THREE.Vector3() }, uKey: { value: new THREE.Vector3(0.5, 0.8, 0.35) }, uReveal: { value: 0 }, uPaper: { value: paper ? 1 : 0 }, uGain: { value: 1 }, uSlices: { value: sl.n }, uSlicePh: { value: sl.ph } };
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: U, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, toneMapped: false }));
  // it stands clear of the world: raised until nothing of the world (towers, trees, sheds) is inside its volume
  const base = new THREE.Vector3(end.x, end.y + 6, end.z), W = stage.worldFx;
  if (W && typeof W.blocked === 'function') { const q = new THREE.Vector3();
    for (let lift = 0; lift < 40; lift += 2) { let hit = false;
      for (let i = 0; i < N && !hit; i += Math.max(1, Math.floor(N / 90))) { const c = C[i]; for (let k = 0; k < 6 && !hit; k++) { const a = k * Math.PI / 3; q.set(base.x + c.x + Math.cos(a) * Wd[i] * 1.8, base.y + c.y, base.z + c.z + Math.sin(a) * Wd[i] * 1.8); if (W.blocked(q)) hit = true; } }
      if (!hit) break; base.y += 2; } }
  mesh.position.copy(base); mesh.renderOrder = 2; mesh.frustumCulled = false;
  const center = base.clone().add(new THREE.Vector3(0, Hs * 0.5, 0)), radius = Rs * 1.1 + 3.5;
  // a sparse cloud of its surface, in the world, for framing it exactly (its true outline, not a bounding guess)
  const pts = []; { const si = Math.max(1, Math.floor(N / 140)); for (let i = 0; i < N; i += si) for (let k = 0; k < AROUND; k += 6) { const o = (i * (AROUND + 1) + k) * 3; pts.push(pos[o] + base.x, pos[o + 1] + base.y, pos[o + 2] + base.z); }
    for (let k = 0; k < AROUND; k += 6) { const o = ((N - 1) * (AROUND + 1) + k) * 3; pts.push(pos[o] + base.x, pos[o + 1] + base.y, pos[o + 2] + base.z); } }
  return { mesh, U, center, radius, Hs, base, t0: null, a0: null, pts: Float32Array.from(pts), fit: {}, tEnd: tEnd ?? null };
}

// the closing shot: one slow, eased revolution around the sculpture, then it holds
// how the camera frames it from every side of the revolution, for one picture shape: 72 headings, each with the
// distance and the sideways/upward offset of the aim that put the object's true outline in the middle of the
// picture with even margins, smoothed round the circle so the shot never pumps
const FOV = 40, EL = 0.24, MX = 0.76, MY = 0.8, NA = 72;
function fitTable(S, aspect) {
  const key = aspect.toFixed(2); if (S.fit[key]) return S.fit[key];
  const P = S.pts, n = P.length / 3, c = S.center, tV = Math.tan(FOV * Math.PI / 360), tH = tV * aspect;
  const D = new Float32Array(NA), OX = new Float32Array(NA), OY = new Float32Array(NA);
  for (let s = 0; s < NA; s++) {
    const a = 2 * Math.PI * s / NA, dx = Math.cos(a) * Math.cos(EL), dy = Math.sin(EL), dz = Math.sin(a) * Math.cos(EL);   // toward the camera
    let rx = -dz, rz = dx; const rl = Math.hypot(rx, rz); rx /= rl; rz /= rl;            // right = forward x up
    const ux = -dy * rz, uy = rz * dx - rx * dz, uz = dy * rx;                              // up (the same frame as sculpturePose)
    let d = S.radius * 3, ox = 0, oy = 0;
    for (let it = 0; it < 6; it++) {
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (let i = 0; i < n; i++) { const qx = P[i * 3] - c.x, qy = P[i * 3 + 1] - c.y, qz = P[i * 3 + 2] - c.z;
        const x = qx * rx + qz * rz - ox, y = qx * ux + qy * uy + qz * uz - oy, z = qx * dx + qy * dy + qz * dz, w = Math.max(1e-3, d - z);
        const X = x / w, Y = y / w; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
      ox += 0.5 * (x0 + x1) * d; oy += 0.5 * (y0 + y1) * d;
      d *= Math.max(0.5 * (x1 - x0) / (tH * MX), 0.5 * (y1 - y0) / (tV * MY));
    }
    D[s] = d; OX[s] = ox; OY[s] = oy;
  }
  const sm = A => { const B = new Float32Array(NA); for (let s = 0; s < NA; s++) { let t = 0, w = 0; for (let k = -6; k <= 6; k++) { const g = Math.exp(-(k * k) / 18); t += A[(s + k + NA) % NA] * g; w += g; } B[s] = t / w; } return B; };
  // the distance keeps the largest need nearby (never cuts the object at a heading the smoothing averaged away)
  const Dm = new Float32Array(NA); for (let s = 0; s < NA; s++) { let m = 0; for (let k = -3; k <= 3; k++) m = Math.max(m, D[(s + k + NA) % NA]); Dm[s] = m; }
  return (S.fit[key] = { D: sm(Dm), OX: sm(OX), OY: sm(OY) });
}
export function sculpturePose(S, cam, tw, aspect = 1.6) {
  if (S.a0 == null) { const d = cam.position.clone().sub(S.center); S.a0 = Math.atan2(d.z, d.x); }
  const k = Math.min(1, tw / 30), e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
  const a = S.a0 + 2 * Math.PI * e, F = fitTable(S, aspect);
  const h = (((a / (2 * Math.PI)) % 1) + 1) % 1 * NA, i0 = Math.floor(h) % NA, i1 = (i0 + 1) % NA, f = h - Math.floor(h), L = A => A[i0] * (1 - f) + A[i1] * f;
  const d = L(F.D), ox = L(F.OX), oy = L(F.OY);
  const dir = new THREE.Vector3(Math.cos(a) * Math.cos(EL), Math.sin(EL), Math.sin(a) * Math.cos(EL));
  const r = new THREE.Vector3(-dir.z, 0, dir.x).normalize(), u = new THREE.Vector3().crossVectors(r, dir);
  const look = S.center.clone().addScaledVector(r, ox).addScaledVector(u, oy);
  return { pos: look.clone().addScaledVector(dir, d), look, fov: FOV };
}
