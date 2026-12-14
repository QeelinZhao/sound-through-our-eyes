// Live mode: the microphone drives the stage in real time.
//
// The offline analysis (audio.js) sees a whole piece; here only the past exists. Everything is therefore
// computed causally, one 1/60 s frame at a time, as the sound arrives:
//   · the same STFT features (level, spectral centroid, flatness, flux, bands, pitch)
//   · normalisation that adapts while listening (slowly tracked floor and ceiling instead of whole-song percentiles)
//   · onsets with a trailing-median threshold (one frame of look-ahead for the peak test)
//   · the drumhead modes integrated with the same exact first-order-hold recursion — a causal ODE, so the
//     membrane field is identical in kind to the offline one
//   · the pulse/flow character over a trailing 6 s window
// The results fill a fixed-length "tape" (LIVE_SECONDS) that the stage reads exactly like an analysed song.
import { FPS, fft, buildModes, MEMBRANE, fohCoefficients, biquad } from './audio.js';

export const LIVE_SECONDS = 1200;          // 20 minutes per live session
const RING = 1 << 17;                      // input ring buffer (≈ 2.7 s at 48 kHz)
export const LASER_RING = 1 << 16;         // mirror-trace ring at the modal rate (≈ 5.4 s)

export function createLiveAnalysis(sr) {
  const F = LIVE_SECONDS * FPS, P = MEMBRANE, modes = buildModes(P), K = modes.length, z = () => new Float32Array(F);
  const A = {
    sr, duration: LIVE_SECONDS, fps: FPS, nFrames: F, peak: 1, live: true, fDone: 0,
    rmsDb: z().fill(-90), loud: z(), centroid: z(), bandwidth: z(), flatness: z(), flux: z(), low: z(), mid: z(), high: z(), pan: z(),
    pitch: z(), pitchConf: z(), brightness: z(), spec16: new Float32Array(F * 16), onsets: [], onsetStrength: z(),
    tempo: 120, beatConfidence: 1, beatReliable: false, beats: [], density: z(), novelty: z(), sections: [0],
    arousal: z(), valence: z().fill(0.5), sustain: z(), decay: z(), specChange: z(), pitchReliable: new Uint8Array(F), pulse: z().fill(0.5), character: 0.5,
  };
  const laser = { slopeX: new Float32Array(LASER_RING), slopeY: new Float32Array(LASER_RING), uMirror: new Float32Array(LASER_RING),
    screenX: new Float32Array(LASER_RING), screenY: new Float32Array(LASER_RING), mask: LASER_RING - 1 };
  // amplitudes are stored already normalised by the running peak displacement, so dispMax stays 1
  A.modal = { params: P, modes, K, amp: new Float32Array(F * K), energy: new Float32Array(F * K), totalDisp: z(), dispMax: 1, rate: P.modalRate, laser };
  return A;
}

// a level that follows its own floor and ceiling: fast toward new extremes, slow back (seconds to minutes)
class Range {
  constructor(lo, hi, span) { this.lo = lo; this.hi = hi; this.span = span; }
  norm(v) {
    this.lo += (v - this.lo) * (v < this.lo ? 0.05 : 0.0004);
    this.hi += (v - this.hi) * (v > this.hi ? 0.15 : 0.0006);
    if (this.hi - this.lo < this.span) this.hi = this.lo + this.span;
    return Math.min(1, Math.max(0, (v - this.lo) / (this.hi - this.lo)));
  }
}

export class LiveAnalyser {
  constructor(A, sr) {
    this.A = A; this.sr = sr; this.hop = sr / FPS; this.NF = 2048;
    this.buf = new Float32Array(RING); this.lpBuf = new Float32Array(RING); this.n = 0; this.f = 0;
    const NF = this.NF, half = NF / 2;
    this.hann = new Float32Array(NF); for (let i = 0; i < NF; i++) this.hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NF);
    this.re = new Float32Array(NF); this.im = new Float32Array(NF); this.prevLog = new Float32Array(half); this.mag = new Float32Array(half);
    this.binHz = sr / NF; this.bandEdges = Array.from({ length: 17 }, (_, i) => 40 * Math.pow(16000 / 40, i / 16));
    this.b16 = new Float64Array(16);
    this.rLoud = new Range(-70, -25, 24); this.rLow = new Range(-6, -2, 2.5); this.rMid = new Range(-6, -2, 2.5); this.rHigh = new Range(-7, -3, 2.5);
    this.rCen = new Range(9, 12, 1.5); this.rB16 = Array.from({ length: 16 }, () => new Range(-7, -3, 2.5));
    this.fxHi = 20; this.peak = 0.05; this.pcAvg = 2; this.ld = 0; this.ldSlow = 0; this.fxS = 0; this.lastOn = -1e9;
    // the drumhead: same modes and exact first-order-hold recursion as the offline engine
    const P = MEMBRANE, M = A.modal; this.srm = P.modalRate; this.step = sr / this.srm; this.mPos = 0; this.pa = P.pascalPerFullScale;
    this.lp1 = biquad('lp', Math.min(5000, 0.45 * this.srm), 0.707, sr); this.lp2 = biquad('lp', Math.min(5000, 0.45 * this.srm), 0.707, sr);
    this.md = M.modes.map(md => { const c = fohCoefficients(md.omega, md.gamma, 1 / this.srm); return { ...c, md, kap: md.kappa, q: 0, v: 0, sPrev: 0, acc: 0, accE: 0 }; });
    this.mCnt = 0; this.dispMax = 1e-6; this.lmax = 1e-6;
  }
  push(x) {
    for (let i = 0; i < x.length; i++) { const v = x[i], j = this.n & (RING - 1); this.buf[j] = v; this.lpBuf[j] = this.lp2(this.lp1(v)); this.n++;
      const a = Math.abs(v); this.peak = a > this.peak ? a : this.peak * 0.99999; }
  }
  process(onFrame) {
    const need = f => Math.round(f * this.hop + this.hop / 2) + this.NF / 2;
    while (this.f < this.A.nFrames && need(this.f) <= this.n && this.n - need(this.f) < RING - this.NF) { this.frame(this.f); onFrame?.(this.f); this.f++; this.A.fDone = this.f; }
  }
  frame(f) {
    const A = this.A, NF = this.NF, half = NF / 2, hop = this.hop, re = this.re, im = this.im, mag = this.mag, binHz = this.binHz;
    const gain = 1 / Math.max(0.02, this.peak), c = Math.round(f * hop + hop / 2);
    for (let i = 0; i < NF; i++) { const k = c - half + i; re[i] = (k >= 0 ? this.buf[k & (RING - 1)] : 0) * this.hann[i] * gain; im[i] = 0; }
    fft(re, im);
    let sm = 0, smf = 0, slog = 0, sp = 0, fl = 0, el = 0, em = 0, eh = 0; this.b16.fill(0);
    for (let k = 1; k < half; k++) {
      const m = Math.hypot(re[k], im[k]); mag[k] = m; const fr = k * binHz, p = m * m;
      sm += m; smf += m * fr; sp += p; slog += Math.log(p + 1e-12);
      const lg = Math.log(1 + 100 * m), dl = Math.max(0, lg - this.prevLog[k]); fl += dl; this.prevLog[k] = lg;
      if (fr < 160) el += p; else if (fr < 2000) em += p; else if (fr < 12000) eh += p;
      for (let b = 0; b < 16; b++) if (fr >= this.bandEdges[b] && fr < this.bandEdges[b + 1]) { this.b16[b] += p; break; }
    }
    const cen = sm > 0 ? smf / sm : 0; A.centroid[f] = cen;
    A.flatness[f] = sp > 0 ? Math.exp(slog / (half - 1)) / (sp / (half - 1)) : 0;
    let best = 0, bestF = 0, tot = 0;
    for (let k = Math.ceil(70 / binHz); k < 1000 / binHz; k++) { let s = 0; for (let h = 1; h <= 5; h++) { const kk = Math.round(k * h); if (kk < half) s += mag[kk] / h; }
      tot += s; if (s > best) { best = s; bestF = k * binHz; } }
    A.pitch[f] = bestF; A.pitchConf[f] = tot > 0 ? best / (tot / ((1000 - 70) / binHz)) : 0;
    let sq = 0; const a0 = Math.floor(f * hop), a1 = Math.floor((f + 1) * hop);
    for (let i = a0; i < a1; i++) { const v = this.buf[i & (RING - 1)]; sq += v * v; }
    const db = 10 * Math.log10(sq / Math.max(1, a1 - a0) + 1e-10); A.rmsDb[f] = db;
    // adaptive normalisation
    const loud = this.rLoud.norm(db); A.loud[f] = loud;
    A.low[f] = this.rLow.norm(Math.log10(el + 1e-9)); A.mid[f] = this.rMid.norm(Math.log10(em + 1e-9)); A.high[f] = this.rHigh.norm(Math.log10(eh + 1e-9));
    A.brightness[f] = this.rCen.norm(Math.log2(Math.max(cen, 50)));
    for (let b = 0; b < 16; b++) A.spec16[f * 16 + b] = this.rB16[b].norm(Math.log10(this.b16[b] + 1e-9));
    // running 98th percentile of the flux (stochastic quantile tracking), the same reference the offline analysis uses
    if (A.loud[f] > 0.03) { const st = 0.03 * this.fxHi; this.fxHi += fl > this.fxHi ? 0.98 * st : -0.02 * st; this.fxHi = Math.max(this.fxHi, 1e-3); }
    const fx = Math.min(1.5, fl / this.fxHi); A.flux[f] = fx;
    // onsets: peak of the flux above a trailing median (decided one frame late)
    if (f >= 2) {
      const g = f - 1, W = Math.round(0.5 * FPS), win = [];
      for (let i = Math.max(0, g - W); i < g; i++) win.push(A.flux[i]); win.sort((x, y) => x - y);
      const thr = (win.length ? win[win.length >> 1] : 0) + 0.12;
      if (A.flux[g] > thr && A.flux[g] >= A.flux[g - 1] && A.flux[g] > fx && g - this.lastOn > 0.08 * FPS && A.loud[g] > 0.08) {
        A.onsets.push(g / FPS); A.onsetStrength[g] = Math.min(1, (A.flux[g] - thr) / 0.6 + 0.2); this.lastOn = g; }
    }
    // density, sustain, decay, change, pitch reliability — all from the past only
    let cnt = 0; for (let i = A.onsets.length - 1; i >= 0 && A.onsets[i] > (f - 2 * FPS) / FPS; i--) cnt++;
    A.density[f] = cnt / 2;
    this.ld += 0.03 * (loud - this.ld); this.fxS += 0.08 * (fx - this.fxS);
    A.sustain[f] = Math.max(0, Math.min(1, this.ld * (1.15 - Math.min(1, this.fxS))));
    A.decay[f] = f >= 6 ? Math.max(0, Math.min(1, (this.ldSlow - this.ld) * 6)) : 0; this.ldSlow += 0.15 * (this.ld - this.ldSlow);
    A.specChange[f] = Math.min(1, f ? Math.abs(A.brightness[f] - A.brightness[f - 1]) * 20 * 0.1 + A.specChange[f - 1] * 0.9 : 0);
    this.pcAvg += 0.01 * (A.pitchConf[f] - this.pcAvg);
    A.pitchReliable[f] = (A.pitchConf[f] > this.pcAvg && A.flatness[f] < 0.2 && loud > 0.15) ? 1 : 0;
    A.arousal[f] = Math.min(1, 0.55 * this.ld + 0.3 * Math.min(1, A.density[f] / 6));
    A.novelty[f] = 0;
    if (f % 15 === 0) this.pulse(f); else A.pulse[f] = A.pulse[f - 1];
    this.modal(f, gain);
  }
  // pulse vs flow over the trailing 6 s: periodicity of the flux × percussiveness, as offline
  pulse(f) {
    const A = this.A, W = 6 * FPS, lo = Math.max(0, f - W), hi = f, n = hi - lo; let v = 0.5;
    if (n > 2 * FPS) {
      let m = 0; for (let i = lo; i < hi; i++) m += A.flux[i]; m /= n;
      let den = 0; for (let i = lo; i < hi; i++) den += (A.flux[i] - m) ** 2;
      let per = 0; if (den > 1e-9) for (let L = 20; L <= 60; L++) { let s = 0; for (let i = lo; i + L < hi; i++) s += (A.flux[i] - m) * (A.flux[i + L] - m); per = Math.max(per, s / den); }
      let on = 0, jump = 0;
      for (let j = A.onsets.length - 1; j >= 0; j--) { const g = Math.round(A.onsets[j] * FPS); if (g < lo) break; on++;
        let before = 1e9; for (let q = Math.max(0, g - 4); q < g; q++) before = Math.min(before, A.rmsDb[q]);
        let after = -1e9; for (let q = g; q < Math.min(f, g + 3); q++) after = Math.max(after, A.rmsDb[q]); jump += Math.max(0, after - before); }
      const dens = on / (n / FPS), perc = on ? Math.min(1, Math.max(0, (jump / on - 3) / 6)) : 0;
      v = (0.62 * Math.min(1, Math.max(0, (per - 0.12) / 0.4)) + 0.2 * Math.min(1, dens / 4) + 0.18 * Math.min(1, m / 0.6)) * (0.3 + 0.7 * perc);
    }
    const prev = f ? A.pulse[f - 1] : 0.5; A.pulse[f] = prev + (v - prev) * 0.35;
    let s = 0, w = 0; for (let i = Math.max(0, f - 60 * FPS); i <= f; i += 15) { s += A.pulse[i] * (0.2 + A.loud[i]); w += 0.2 + A.loud[i]; } A.character = w ? s / w : 0.5;
  }
  // the drumhead, driven by the room's sound pressure, integrated up to the end of this frame
  modal(f, gain) {
    const A = this.A, M = A.modal, K = M.K, L = M.laser, P = MEMBRANE, mEnd = Math.floor((f + 1) / FPS * this.srm);
    const pa = this.pa * gain; let cnt = 0;
    for (const s of this.md) { s.acc = 0; s.accE = 0; }
    for (; this.mCnt < mEnd; this.mCnt++) {
      const pos = this.mCnt * this.step, i0 = Math.floor(pos), fr = pos - i0;
      const x = (this.lpBuf[i0 & (RING - 1)] * (1 - fr) + this.lpBuf[(i0 + 1) & (RING - 1)] * fr) * pa;
      let sx = 0, sy = 0, um = 0;
      for (const s of this.md) { const md = s.md, inp = x * s.kap;
        const nq = s.Phi[0] * s.q + s.Phi[1] * s.v + s.w_n[0] * s.sPrev + s.w_n1[0] * inp;
        const nv = s.Phi[2] * s.q + s.Phi[3] * s.v + s.w_n[1] * s.sPrev + s.w_n1[1] * inp;
        s.q = nq; s.v = nv; s.sPrev = inp; s.acc += nq * nq; s.accE += 0.5 * (nv * nv + md.omega * md.omega * nq * nq);
        sx += nq * md.mirrorGx; sy += nq * md.mirrorGy; um += nq * md.mirrorPhi; }
      const j = this.mCnt & L.mask, g2 = sx * sx + sy * sy, d = P.screenL - um;
      L.slopeX[j] = sx; L.slopeY[j] = sy; L.uMirror[j] = um;
      L.screenX[j] = -2 * d * sx / (1 - g2) * 1000; L.screenY[j] = -2 * d * sy / (1 - g2) * 1000;
      this.lmax = Math.max(this.lmax * 0.999995, Math.abs(L.screenX[j]), Math.abs(L.screenY[j]));
      cnt++;
    }
    let tot = 0; const amps = this.md.map(s => { const a = Math.sqrt(2 * s.acc / Math.max(1, cnt)); tot += a * s.md.amp * s.md.radialMax; return a; });
    this.dispMax = Math.max(tot, this.dispMax * Math.exp(-1 / (FPS * 30)), 1e-7);     // the loudest recent moment fills the head
    M.totalDisp[f] = tot / this.dispMax; L.scale = 0.5 / this.lmax;
    for (let k = 0; k < K; k++) { M.amp[f * K + k] = amps[k] / this.dispMax; M.energy[f * K + k] = this.md[k].accE / Math.max(1, cnt); }
  }
}
