// 声场雕塑 — when the last note ends, the whole piece freezes into one object. Every moment of the song becomes one
// slice of a tube that winds upward in a slow helix: the slice's outline is the membrane's own profile at that moment
// (its ridges are the drumhead's modes), its girth is the loudness (quiet passages thin, the climax the most
// expansive), and its colour is the palette of the world that moment was played in. Section boundaries are fine
// rings; the song's moment is a brighter band. No two pieces make the same object.
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import * as THREE from 'three';
import { at } from './audio.js';

const ROW_DT = 0.055, AROUND = 96;

const VERT = /* glsl */`
attribute float aOcclusion; attribute vec3 aCA, aCB, aCC; attribute vec4 aD;   // aD: song position 0..1, ridge -1..1, accent, section line
varying float vOcclusion; varying vec3 vN, vW, vCA, vCB, vCC; varying vec4 vD;
void main() { vOcclusion=aOcclusion; vCA = aCA; vCB = aCB; vCC = aCC; vD = aD; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w; }`;
const FRAG = /* glsl */`
uniform float uPick, uStudio; uniform vec3 uCam, uKey; uniform float uReveal, uPaper, uGain, uSlices, uSlicePh;
varying float vOcclusion; varying vec3 vN, vW, vCA, vCB, vCC; varying vec4 vD;
void main() {
  float u = vD.x; if (u > uReveal) discard;
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(uCam - vW), l = normalize(uKey), h = normalize(l + v);
  float ndl = max(dot(n, l), 0.0), wrap = 0.5 + 0.5 * dot(n, l), fr = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  float spec = pow(max(dot(n, h), 0.0), 60.0);
  float ridge = vD.y, acc = vD.z;
  vec3 base = mix(vCB, vCA, smoothstep(-0.6, 0.9, ridge));
  float aaL = fwidth(vD.w) * 1.5, line = 1.0 - smoothstep(0.0, aaL + 0.002, vD.w);   // section rings
  float front = (1.0 - smoothstep(0.0, 0.012, uReveal - u)) * step(uReveal, 0.999);            // the growing edge
  // time slices: one fine contour on every half beat (fewer for a long piece) — each is the membrane's outline at that instant, so the
  // drumhead's modes run round the object as wavy rings, packed where the music is quiet, opened up where it swells
  float sc = u * uSlices - uSlicePh, sd = abs(fract(sc) - 0.5), sw = max(0.00001,fwidth(sc));
  float slice = 1.0 - smoothstep(sw * 0.35, sw * 1.05, 0.5 - sd);
  slice *= (1.0 - smoothstep(0.08, 0.30, sw));                                  // too dense to resolve: let them go rather than shimmer
  vec3 c;
  if (uPaper > 0.5) {   // paper worlds: a pale porcelain body modelled by its shading, the slices drawn in ink
    vec3 paper = vec3(0.93, 0.915, 0.88);
    c = mix(paper, base, 0.18 + 0.2 * smoothstep(0.2, 1.0, ridge));
    c *= 0.62 + 0.38 * wrap; c += vec3(0.1) * spec;
    c = mix(c, base * 0.55, 0.35 * fr);
    c = mix(c, base * 0.35, 0.75 * slice); c = mix(c, base * 0.2, 0.8 * line); c = mix(c, vCC, 0.3 * acc);
  } else {   // dark worlds: a glossy dark body; the slices and rim carry the light
    vec3 r = reflect(-v,n);
    // Reflected studio panels. Blur glancing samples as the normal footprint grows.
    float footprint=min(0.34,length(fwidth(n))*0.38);
    float windowL=abs(dot(r,normalize(vec3(.92,.38,-.29)))+.13);
    float windowR=abs(dot(r,normalize(vec3(-.54,.81,.26)))-.39);
    float keyPanel=1.0-smoothstep(.044,.108+footprint,windowL);
    float brass=1.0-smoothstep(.015,.064+footprint,windowR);
    float silk = 1.0 - smoothstep(0.0,0.48,abs(r.y - 0.34 + 0.32*r.x));
    float fill = smoothstep(-0.8,0.85,dot(n,normalize(vec3(-0.7,0.4,-0.6))));
    vec3 body = vCB * 0.12 + base * 0.10;
    c = body * (0.35 + 0.9 * ndl) + vCC * (0.5 * spec) + vCA * 0.55 * fr;
    c += mix(vec3(0.13,0.21,0.32),vCA,0.34)*(0.07+0.27*fill+0.48*silk)
       + vCC*0.16*acc*(0.4+0.6*wrap);
    vec3 panels=vec3(.55,.78,1.0)*keyPanel*(.48+.34*r.y)
      +vec3(1.0,.61,.26)*brass*(.40+.34*r.z);
    c=c*(.46+.34*wrap)+panels*(.64+.36*fr);
    c+=vec3(.018,.086,.155)*(.4+.6*ridge)*silk;
    c += vCA * slice * (0.35 + 0.5 * smoothstep(-0.3, 1.0, ridge) + 0.9 * acc);
    c = mix(c, vCC * 1.1, 0.8 * line);
  }
  c*=vOcclusion;
  c = mix(c, vCC * 1.2, front);
  if(uStudio>0.5){
    float fw=max(fwidth(u),0.00015);
    float band=1.0-smoothstep(0.002,0.002+fw*2.0,abs(u-uPick));
    float glow=exp(-abs(u-uPick)*94.0);
    vec3 accent=uPaper>0.5?vec3(0.52,0.045,0.014):vec3(1.0,0.50,0.14);
    c=mix(c,accent,max(0.37*glow,band));
    c=pow(max(c,vec3(0.0)),vec3(1.0/2.2));
  }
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
  // Endpoints should remain closed after smoothing the loudness envelope.
  Wd[0]=Wd[N-1]=0;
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
    const sample=x=>{
      const x0=Math.max(0,Math.min(COLS-1,x)), j=Math.floor(x0), f=x0-j;
      return hAt(t,j)*(1-f)+hAt(t,Math.min(j+1,COLS-1))*f;
    };
    for (let k = 0; k <= AROUND; k++) {
      const a = (k % AROUND) / AROUND, j = a * (COLS - 1), ang = a * 2 * Math.PI;
      const j0 = Math.max(0, j - 2), j1 = Math.min(COLS - 1, j + 2), hv = (sample(j0) + 2 * sample(j) + sample(j1)) / 4 / hN, rr = w * Math.max(0.4, 1 + 0.24 * Math.max(-1.2, Math.min(1.4, hv)));
      const p = C[i].clone().addScaledVector(e1, Math.cos(ang) * rr * 1.75).addScaledVector(e2, Math.sin(ang) * rr * 0.4), o = i * (AROUND + 1) + k;
      pos.set([p.x, p.y, p.z], o * 3); ca.set(cA, o * 3); cb.set(cB, o * 3); cc.set(cC, o * 3); dd.set([u, Math.max(-1, Math.min(1, hv)), acc, sl], o * 4);
    }
  }
  const idx = new (V > 65535 ? Uint32Array : Uint16Array)((N - 1) * AROUND * 6); let q = 0;
  for (let i = 0; i < N - 1; i++) for (let k = 0; k < AROUND; k++) { const a = i * (AROUND + 1) + k, b = a + AROUND + 1; idx[q++] = a; idx[q++] = b; idx[q++] = a + 1; idx[q++] = a + 1; idx[q++] = b; idx[q++] = b + 1; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aCA', new THREE.BufferAttribute(ca, 3)); g.setAttribute('aCB', new THREE.BufferAttribute(cb, 3)); g.setAttribute('aCC', new THREE.BufferAttribute(cc, 3)); g.setAttribute('aD', new THREE.BufferAttribute(dd, 4));
  g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
  // Duplicate end vertices carry separate attributes but share a smooth lighting normal.
  const normals = g.getAttribute('normal'), seam = new THREE.Vector3(), other = new THREE.Vector3();
  for (let i=0; i<N; i++) {
    const a=i*(AROUND+1), b=a+AROUND;
    seam.fromBufferAttribute(normals,a).add(other.fromBufferAttribute(normals,b)).normalize();
    for (const k of [a,b]) normals.setXYZ(k,seam.x,seam.y,seam.z);
  }
  // Integrate the projected solid angle of nearby sections along the spine.
  // Segment length is the quadrature weight. The angular proxy avoids a
  // dependency on the screen resolution or the camera position.
  const occ=new Float32Array(V), samples=[], skip=Math.max(1,Math.floor(N/80));
  for(let j=0;j<N-skip;j+=skip){
    const weight=C[j].distanceTo(C[j+skip])*Wd[j];
    samples.push({p:C[j],w:weight,rr:Wd[j]*Wd[j]});
  }
  for(let i=0;i<N;i++){
    const ids=samples.filter(h=>C[i].distanceToSquared(h.p)<324);
    for(let j=0;j<=AROUND;j++){
      const k=i*(AROUND+1)+j, a=3*k;
      const nx=normals.getX(k), ny=normals.getY(k), nz=normals.getZ(k);
      let sum=0;
      for(const h of ids){
        const x=h.p.x-pos[a], y=h.p.y-pos[a+1], z=h.p.z-pos[a+2];
        const d2=x*x+y*y+z*z+h.rr+.05;
        // Triangle winding is inward. The displayed exterior is the back face.
        const dp=-(nx*x+ny*y+nz*z);
        if(dp>0)sum+=h.w*dp/(d2*Math.sqrt(d2));
      }
      occ[k]=Math.max(.35,Math.exp(-.56*sum));
    }
  }
  g.setAttribute('aOcclusion',new THREE.BufferAttribute(occ,1));
  g.computeBoundingSphere();
  // the slices fall on the beat: one every half beat, doubled (beat, bar...) until the whole piece has at most ~220,
  // so a long song reads as clearly as a short one instead of packing into a solid hatch
  const sl = (() => { const tp = A.tempo > 30 && A.tempo < 260 ? A.tempo : 120, b0 = A.beats && A.beats.length ? A.beats[0] : 0;
    let dt = 30 / tp; while (T / dt > 220) dt *= 2; return { n: T / dt, ph: (b0 / dt) % 1 }; })();
  const end = stage.frameAt(tEnd ?? T).p, paper = stage.sceneDef.ui === 'light';
  const U = { uStudio:{value:0}, uPick:{value:-1}, uCam: { value: new THREE.Vector3() }, uKey: { value: new THREE.Vector3(0.5, 0.8, 0.35) }, uReveal: { value: 0 }, uPaper: { value: paper ? 1 : 0 }, uGain: { value: 1 }, uSlices: { value: sl.n }, uSlicePh: { value: sl.ph } };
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

// Independent camera and render-on-demand canvas. The stage retains its own
// camera, timeline, and export state. The highlighted slice uses the same
// normalized time attribute as the animated finale.
export function mountGallery(stage, $, title, start, save, done) {
  const S=buildSculpture(stage);
  if(!S) throw Error('No baked surface');
  const dialog=$('studio'), host=$('studioView'), slider=$('studioAt'), T=stage.A.duration;
  const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera(35,1,0.1,500);
  const events=new AbortController(), on=(el,type,fn)=>el.addEventListener(type,fn,{signal:events.signal});
  let renderer, controls, observer, chosen=null, drag, dead=false;
  function release(){
    if(dead)return;
    dead=true;
    events.abort(); observer?.disconnect(); controls?.dispose();
    S.mesh.geometry.dispose(); S.mesh.material.dispose();
    renderer?.dispose(); renderer?.forceContextLoss(); host.replaceChildren();
    if(dialog.open) dialog.close();
  }
  try {
    renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
    const canvas=renderer.domElement;
    host.replaceChildren(canvas); host.classList.toggle('paper',!!S.U.uPaper.value);
    $('studioSong').textContent=title;
    scene.add(S.mesh);
    S.U.uStudio.value=1; S.U.uReveal.value=1.001;
    controls=new OrbitControls(camera,canvas); controls.minDistance=5; controls.maxDistance=300;
    controls.enablePan=false; controls.rotateSpeed=0.65;
    const draw=()=>{
      if(dead)return;
      S.U.uCam.value.copy(camera.position);
      renderer.render(scene,camera);
    };
    const reset=()=>{
      const pose=sculpturePose(S,stage.camera,34,camera.aspect);
      camera.position.copy(pose.pos); camera.fov=pose.fov;
      camera.updateProjectionMatrix(); controls.target.copy(pose.look); controls.update(); draw();
    };
    const resize=()=>{
      const w=host.clientWidth,h=host.clientHeight;
      if(!w||!h||dead)return;
      renderer.setPixelRatio(Math.min(2,Math.max(1.5,window.devicePixelRatio||1),2300/Math.max(w,h)));
      renderer.setSize(w,h,false);camera.aspect=w/h;reset();
    };
    const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
    function mark(t){
      slider.value=String(Math.max(0,Math.min(T,t)));
      const time=Number(slider.value);
      S.U.uPick.value=time/T;
      $('studioTime').textContent=clock(time);slider.setAttribute('aria-valuetext',clock(time));
      draw();
    }
    slider.max=String(T);$('studioLength').textContent=clock(T);
    controls.addEventListener('change',draw);
    on(dialog,'keydown',e=>{
      if(!['ArrowUp','ArrowDown','-','=','+'].includes(e.key) || e.target===slider || e.metaKey || e.ctrlKey || e.altKey)return;
      e.preventDefault();
      const delta=camera.position.clone().sub(controls.target);
      if(e.key.startsWith('Arrow'))delta.applyAxisAngle(new THREE.Vector3(0,1,0),e.key==='ArrowUp'?0.15:-0.15);
      else delta.multiplyScalar(e.key==='-'?1.1:1/1.1);
      camera.position.copy(controls.target).add(delta);controls.update();draw();
    });
    on(slider,'input',()=>mark(+slider.value));
    on(canvas,'pointerdown',e=>{drag=e.isPrimary?[e.clientX,e.clientY]:null;});
    on(canvas,'pointerup',e=>{
      if(!drag||Math.hypot(drag[0]-e.clientX,drag[1]-e.clientY)>5)return;
      drag=null;
      const rect=canvas.getBoundingClientRect(),ray=new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
      const hit=ray.intersectObject(S.mesh,false)[0];
      if(!hit)return;
      const {a,b,c}=hit.face, g=S.mesh.geometry, pos=g.attributes.position;
      const vec=i=>new THREE.Vector3().fromBufferAttribute(pos,i);
      const weights=THREE.Triangle.getBarycoord(S.mesh.worldToLocal(hit.point),vec(a),vec(b),vec(c),new THREE.Vector3());
      if(!weights)return;
      const data=g.attributes.aD;
      mark(T*(weights.x*data.getX(a)+weights.y*data.getX(b)+weights.z*data.getX(c)));
    });
    on($('studioReset'),'click',reset);
    on($('studioExit'),'click',()=>dialog.close());
    on($('studioPlay'),'click',()=>{chosen=Math.min(T-0.1,+slider.value);dialog.close();});
    on($('studioSave'),'click',()=>{
      draw();
      const out=document.createElement('canvas');out.width=canvas.width;out.height=canvas.height;
      const ctx=out.getContext('2d'),paper=!!S.U.uPaper.value;
      const bg=ctx.createRadialGradient(out.width/2,out.height*0.35,0,out.width/2,out.height*0.35,0.67*Math.max(out.width,out.height));
      bg.addColorStop(0,paper?'#fffdf6':'#1d3042');bg.addColorStop(1,paper?'#d9d2c2':'#080c13');
      ctx.fillStyle=bg;ctx.fillRect(0,0,out.width,out.height);ctx.drawImage(canvas,0,0);
      const filename='STOE-'+Math.round(+slider.value*1000)+'ms.png';
      out.toBlob(blob=>{if(blob)save(blob,filename);});
    });
    on(dialog,'close',()=>{release();done(chosen);});
    dialog.showModal();resize();mark(start);
    observer=new ResizeObserver(resize);observer.observe(host);
  } catch(err){ release();throw err; }
}
