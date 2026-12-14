// STOE · audio: acoustic analysis and the membrane modal engine (the scene soundtracks are in songs.js).
// Everything here runs once per track; the renderer and the data page read the result.

export const FPS = 60;
// bump when the analysis changes what it produces: cached analyses (我的曲库) with another number are redone
export const ANALYSIS_VER = 5;
const SF_W = 2;
const ONSET_D = 0.18;                      // onset threshold over the local median (tuned on the synth scores' true note times)                       // SuperFlux max-filter half-width in 1/24-octave bands (±2 = ±100 cents: sung vibrato)

// ---------------------------------------------------------------------------
// Small math helpers
// ---------------------------------------------------------------------------
export function besselJ(m, x) {          // (1/π)∫₀^π cos(mτ − x sin τ) dτ, midpoint rule
  const K = 120; let s = 0;
  for (let i = 0; i < K; i++) { const t = (i + 0.5) * Math.PI / K; s += Math.cos(m * t - x * Math.sin(t)); }
  return s / K;
}
export function fft(re, im) {                    // in-place radix-2
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}
export function smooth(arr, a) {                 // symmetric exponential smoothing
  const n = arr.length, out = new Float32Array(n);
  let s = arr[0]; for (let i = 0; i < n; i++) { s += a * (arr[i] - s); out[i] = s; }
  s = out[n - 1]; for (let i = n - 1; i >= 0; i--) { s += a * (out[i] - s); out[i] = s; }
  return out;
}
export function percentile(arr, p) {
  const c = Float32Array.from(arr).sort(); return c[Math.min(c.length - 1, Math.floor(p * (c.length - 1)))];
}
// yield to the event loop without timer clamping (setTimeout is throttled to 1 s in background tabs)
export const yieldFrame = () => new Promise(r => { const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0); });

// ---------------------------------------------------------------------------
// Membrane (the shared "stage membrane" every scene is built on)
// ---------------------------------------------------------------------------
const ZEROS = [
  [2.40483, 5.52008, 8.65373, 11.79153], [3.83171, 7.01559, 10.17347, 13.32369],
  [5.13562, 8.41724, 11.61984, 14.79595], [6.38016, 9.76102, 13.01520, 16.22347],
  [7.58834, 11.06471, 14.37254, 17.61597], [8.77148, 12.33860, 15.70017, 18.98013],
  [9.93611, 13.58929, 17.00382, 20.32079]];
export const MEMBRANE = { R: 0.15, sigma: 0.26, f01: 65, Q: 12, pascalPerFullScale: 3.0,
  drive: { x: 0.35, y: 0.0, width: 0.15 }, mirror: { r: 0.45, thetaDeg: 35 }, screenL: 1.0, modalRate: 12000 };

export function buildModes(P = MEMBRANE) {
  const a01 = ZEROS[0][0], c = 2 * Math.PI * P.f01 * P.R / a01, modes = [];
  for (let m = 0; m < ZEROS.length; m++) for (let n = 0; n < 4; n++) {
    const alpha = ZEROS[m][n], w = alpha * c / P.R;
    const norm = P.sigma * P.R * P.R / 2 * besselJ(m + 1, alpha) ** 2 * (m === 0 ? 2 * Math.PI : Math.PI);
    for (const orient of (m === 0 ? ['c'] : ['c', 's']))
      modes.push({ m, n: n + 1, orient, alpha, omega: w, f: w / (2 * Math.PI), gamma: w / P.Q, amp: 1 / Math.sqrt(norm), ratio: alpha / a01 });
  }
  modes.sort((a, b) => a.omega - b.omega || (a.orient < b.orient ? -1 : 1));
  // radial tables J_m(α r/R)·amp on 256 points, shared with the GPU
  const RT = 256;
  for (const md of modes) { md.radial = new Float32Array(RT); let mx = 0;
    for (let i = 0; i < RT; i++) { const v = besselJ(md.m, md.alpha * i / (RT - 1)); md.radial[i] = v; mx = Math.max(mx, Math.abs(v)); }
    md.radialMax = mx; }
  // participation factor of an off-centre Gaussian pressure patch: κ = ∫ w φ dA
  const nr = 48, nt = 96, x0 = P.drive.x * P.R, y0 = P.drive.y * P.R, wd = P.drive.width * P.R;
  for (const md of modes) {
    let s = 0;
    for (let i = 0; i < nr; i++) { const r = (i + 0.5) / nr * P.R, rad = besselJ(md.m, md.alpha * r / P.R);
      for (let j = 0; j < nt; j++) { const th = (j + 0.5) / nt * 2 * Math.PI, x = r * Math.cos(th), y = r * Math.sin(th);
        const w = Math.exp(-((x - x0) ** 2 + (y - y0) ** 2) / (2 * wd * wd));
        const ang = md.orient === 'c' ? Math.cos(md.m * th) : Math.sin(md.m * th);
        s += w * md.amp * rad * ang * r; } }
    md.kappa = s * (P.R / nr) * (2 * Math.PI / nt);
  }
  // the drive patch is mirror-symmetric about the x axis, so every sin branch has κ = 0 exactly;
  // snap quadrature round-off (~1e-17) to zero
  const kmax = Math.max(...modes.map(m => Math.abs(m.kappa)));
  for (const md of modes) if (Math.abs(md.kappa) < 1e-9 * kmax) md.kappa = 0;
  // mode shape and gradient at the mirror
  const mr = P.mirror.r * P.R, mt = P.mirror.thetaDeg * Math.PI / 180;
  for (const md of modes) {
    const x = md.alpha * mr / P.R, J = besselJ(md.m, x);
    const dJ0 = 0.5 * (besselJ(md.m - 1, x) - besselJ(md.m + 1, x));   // J_m′; for m = 0 this is −J_1
    const ang = md.orient === 'c' ? Math.cos(md.m * mt) : Math.sin(md.m * mt);
    const dang = md.orient === 'c' ? -md.m * Math.sin(md.m * mt) : md.m * Math.cos(md.m * mt);
    const dr = md.amp * (md.alpha / P.R) * dJ0 * ang, dt = md.amp * J * dang / mr;
    md.mirrorPhi = md.amp * J * ang; md.mirrorRadial = J;
    md.mirrorGx = dr * Math.cos(mt) - dt * Math.sin(mt); md.mirrorGy = dr * Math.sin(mt) + dt * Math.cos(mt);
  }
  return modes;
}

// exact first-order-hold step for q̈ + γq̇ + ω²q = u(t)
export function fohCoefficients(w0, g, h) {
  const wd = Math.sqrt(Math.max(w0 * w0 - g * g / 4, 1e-9));
  const E = s => { const e = Math.exp(-g * s / 2), c = Math.cos(wd * s), sn = Math.sin(wd * s);
    return [e * sn / wd, e * (c - g / (2 * wd) * sn)]; };              // e^{Aσ}B
  const e = Math.exp(-g * h / 2), c = Math.cos(wd * h), sn = Math.sin(wd * h);
  const Phi = [e * (c + g / (2 * wd) * sn), e * sn / wd, -w0 * w0 * e * sn / wd, e * (c - g / (2 * wd) * sn)];
  const N = 64; let ga = [0, 0], gb = [0, 0];
  for (let i = 0; i <= N; i++) { const s = i * h / N, wgt = (i === 0 || i === N) ? 1 : (i % 2 ? 4 : 2), v = E(s);
    ga[0] += wgt * v[0]; ga[1] += wgt * v[1]; gb[0] += wgt * v[0] * (h - s) / h; gb[1] += wgt * v[1] * (h - s) / h; }
  const k = h / (3 * N); ga = ga.map(x => x * k); gb = gb.map(x => x * k);
  // input linear over the step: s(τ) = s_n + (s_{n+1} − s_n)·τ/h, and σ = h − τ.
  // weight on s_{n+1} is ∫e^{Aσ}B·(h−σ)/h dσ; on s_n it is the rest.
  return { Phi, w_n: [ga[0] - gb[0], ga[1] - gb[1]], w_n1: gb };
}

// ---------------------------------------------------------------------------
// Full analysis
// ---------------------------------------------------------------------------
export async function analyse(buffer, onProgress = () => {}, models = null, opts = {}) {
  const sr = buffer.sampleRate, N = buffer.length, dur = N / sr;
  const L = buffer.getChannelData(0), R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;
  const mono = new Float32Array(N); for (let i = 0; i < N; i++) mono[i] = 0.5 * (L[i] + R[i]);
  let peak = 0; for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(mono[i]));
  const gainNorm = peak > 0 ? 1 / peak : 1;
  const F = Math.max(2, Math.floor(dur * FPS));
  const A = { sr, duration: dur, fps: FPS, nFrames: F, peak };

  // --- STFT features ---------------------------------------------------------
  onProgress(0.05, '频谱分析');
  const NF = 2048, half = NF / 2, hann = new Float32Array(NF);
  for (let i = 0; i < NF; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NF);
  const binHz = sr / NF;
  const rmsDb = new Float32Array(F), centroid = new Float32Array(F), bandwidth = new Float32Array(F), flatness = new Float32Array(F),
    flux = new Float32Array(F), low = new Float32Array(F), mid = new Float32Array(F), high = new Float32Array(F), pan = new Float32Array(F),
    pitch = new Float32Array(F), lkfs = new Float32Array(F), pitchConf = new Float32Array(F), chroma = new Float32Array(F * 12), bands16 = new Float32Array(F * 16);
  const re = new Float32Array(NF), im = new Float32Array(NF), prevLog = new Float32Array(half), mag = new Float32Array(half);
  const hiFlux = new Float32Array(F), loFlux = new Float32Array(F), miFlux = new Float32Array(F), bassSpec = new Float32Array(half);
  const bandEdges = Array.from({ length: 17 }, (_, i) => 40 * Math.pow(16000 / 40, i / 16));
  const hop = sr / FPS;
  // perceived loudness: ITU-R BS.1770 K-weighting (the broadcast loudness standard behind EBU R128 / LUFS) as a
  // per-bin power gain — the two published 48 kHz biquads evaluated on the unit circle. Plain RMS lets sub-bass
  // dominate; K-weighting rates level the way listeners do (≈ −1 dB at 100 Hz, −13 dB at 30 Hz, +4 dB above 2 kHz)
  const kW = new Float32Array(half), bq = (b, a, w) => { const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = b[0] + b[1] * c1 + b[2] * c2, ni = -(b[1] * s1 + b[2] * s2), dr = a[0] + a[1] * c1 + a[2] * c2, di = -(a[1] * s1 + a[2] * s2);
    return (nr * nr + ni * ni) / (dr * dr + di * di); };
  for (let k = 1; k < half; k++) { const w = 2 * Math.PI * Math.min(k * binHz, 23900) / 48000;
    kW[k] = bq([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], w)
          * bq([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], w); }
  const kNorm = 2 / (NF * NF * 0.375);                 // one-sided |X|² → mean square of the frame (Parseval, Hann Σw² = 3N/8)
  // onsets: SuperFlux (Böck & Widmer, DAFx 2013) — log magnitudes on a 24-band-per-octave triangular filterbank,
  // compared with the PREVIOUS frame max-filtered across ±2 bands. A vibrato or glide moves energy to a neighbouring
  // band, which the max filter already covers, so only new energy counts: sung and bowed vibrato no longer fire hits
  const fbC = [], fbTop = Math.min(16000, 0.46 * sr);
  for (let fc = 30; fc < fbTop; fc *= Math.pow(2, 1 / 24)) { const k = Math.round(fc / binHz); if (k >= 1 && k < half && k !== fbC[fbC.length - 1]) fbC.push(k); }
  const nFb = fbC.length - 2, fbCur = new Float32Array(nFb), fbMax = new Float32Array(nFb);
  for (let f = 0; f < F; f++) {
    const c = Math.round(f * hop + hop / 2);
    for (let i = 0; i < NF; i++) { const k = c - half + i; re[i] = (k >= 0 && k < N ? mono[k] : 0) * hann[i] * gainNorm; im[i] = 0; }
    fft(re, im);
    let sm = 0, smf = 0, slog = 0, sp = 0, kp = 0, el = 0, em = 0, eh = 0, hfl = 0, lfl = 0, mfl = 0;
    for (let k = 1; k < half; k++) {
      const m = Math.hypot(re[k], im[k]); mag[k] = m; const fr = k * binHz, p = m * m;
      sm += m; smf += m * fr; sp += p; slog += Math.log(p + 1e-12); kp += kW[k] * p;
      const lg = Math.log(1 + 100 * m), dl = Math.max(0, lg - prevLog[k]); prevLog[k] = lg;
      if (fr < 250) lfl += dl; else if (fr < 5000) mfl += dl;
      if (fr > 5000) hfl += dl; else if (fr > 38 && fr < 240) bassSpec[k] += m;
      if (fr < 160) el += p; else if (fr < 2000) em += p; else if (fr < 12000) eh += p;
      for (let b = 0; b < 16; b++) if (fr >= bandEdges[b] && fr < bandEdges[b + 1]) { bands16[f * 16 + b] += p; break; }
      if (fr > 55 && fr < 2000) { const pc = ((Math.round(12 * Math.log2(fr / 440)) % 12) + 12 + 9) % 12; chroma[f * 12 + pc] += m; }
    }
    centroid[f] = sm > 0 ? smf / sm : 0;
    let bw = 0; for (let k = 1; k < half; k++) bw += mag[k] * (k * binHz - centroid[f]) ** 2; bandwidth[f] = sm > 0 ? Math.sqrt(bw / sm) : 0;
    flatness[f] = sp > 0 ? Math.exp(slog / (half - 1)) / (sp / (half - 1)) : 0;
    // SuperFlux on the filterbank (triangles between neighbouring centre bins)
    let fl = 0;
    for (let b = 0; b < nFb; b++) { const k0 = fbC[b], k1 = fbC[b + 1], k2 = fbC[b + 2]; let e = 0, ws = 0;
      for (let k = k0; k <= k2; k++) { const wgt = k <= k1 ? (k - k0 + 1) / (k1 - k0 + 1) : (k2 - k + 1) / (k2 - k1 + 1); e += wgt * mag[k]; ws += wgt; }
      fbCur[b] = Math.log10(1 + 20 * e / ws); }
    if (f) for (let b = 0; b < nFb; b++) fl += Math.max(0, fbCur[b] - fbMax[b]);
    for (let b = 0; b < nFb; b++) { let mx = 0; for (let j = Math.max(0, b - SF_W); j <= Math.min(nFb - 1, b + SF_W); j++) mx = Math.max(mx, fbCur[j]); fbMax[b] = mx; }
    lkfs[f] = -0.691 + 10 * Math.log10(kp * kNorm + 1e-12);
    flux[f] = fl; low[f] = el; mid[f] = em; high[f] = eh; hiFlux[f] = hfl; loFlux[f] = lfl; miFlux[f] = mfl;
    for (let b = 0; b < 16; b++) bands16[f * 16 + b] = Math.log10(bands16[f * 16 + b] + 1e-9);
    // harmonic-sum pitch estimate, 70–1000 Hz
    let best = 0, bestF = 0, tot = 0;
    for (let k = Math.ceil(70 / binHz); k < 1000 / binHz; k++) { let s = 0;
      for (let h = 1; h <= 5; h++) { const kk = Math.round(k * h); if (kk < half) s += mag[kk] / h; }
      tot += s; if (s > best) { best = s; bestF = k * binHz; } }
    pitch[f] = bestF; pitchConf[f] = tot > 0 ? best / (tot / ((1000 - 70) / binHz)) : 0;
    // time-domain RMS and stereo position over the hop
    let sl = 0, sr2 = 0, sq = 0; const a0 = Math.floor(f * hop), a1 = Math.min(N, Math.floor((f + 1) * hop));
    for (let i = a0; i < a1; i++) { sq += mono[i] * mono[i]; sl += L[i] * L[i]; sr2 += R[i] * R[i]; }
    rmsDb[f] = 10 * Math.log10(sq / Math.max(1, a1 - a0) * gainNorm * gainNorm + 1e-10);
    pan[f] = (sl + sr2) > 1e-12 ? (sr2 - sl) / (sr2 + sl) : 0;
    if (f % 400 === 0) { onProgress(0.05 + 0.35 * f / F, '频谱分析'); await yieldFrame(); }
  }
  // normalisations (relative to this piece: crossmodal correspondences are relative)
  // the 0–1 loudness every visual reads is the K-weighted level (dB), normalised to this piece's own range
  const p10 = percentile(lkfs, 0.1), p98 = percentile(lkfs, 0.98);
  const loud = lkfs.map(v => Math.min(1, Math.max(0, (v - p10) / (p98 - p10 + 1e-6))));
  const fluxN = (() => { const p = percentile(flux, 0.98) + 1e-9; return flux.map(v => Math.min(1.5, v / p)); })();
  const normBand = a => { const l = a.map(v => Math.log10(v + 1e-9)); const lo = percentile(l, 0.1), hi = percentile(l, 0.98); return l.map(v => Math.min(1, Math.max(0, (v - lo) / (hi - lo + 1e-6)))); };
  Object.assign(A, { ver: ANALYSIS_VER, rmsDb, lkfs, loud, centroid, bandwidth, flatness, flux: fluxN, low: normBand(low), mid: normBand(mid), high: normBand(high), pan, pitch, pitchConf });
  const logC = centroid.map(c => Math.log2(Math.max(c, 50)));
  const c5 = percentile(logC, 0.05), c95 = percentile(logC, 0.95);
  A.brightness = logC.map(v => Math.min(1, Math.max(0, (v - c5) / (c95 - c5 + 1e-6))));
  // harmonic tension (sensory dissonance, see roughnessCurve). Only pitched sound counts: a drum hit or noise has a
  // dense spectrum that would read as "rough", so each moment is weighted by how tonal it is (spectral flatness) and
  // silence carries none. Half absolute (calibrated: a major triad of harmonic tones ≈ 0.3, a semitone cluster ≈ 0.8),
  // half relative to this piece's own range, then smoothed over ~0.5 s — tension is felt over a chord, not a frame
  onProgress(0.4, '和声紧张度');
  const chroma10 = new Float32Array(Math.max(1, Math.floor(mono.length / (sr / ROUGH_RATE))) * 24);
  { const rg = roughnessCurve(mono, sr, ROUGH_RATE, chroma10), flS = smooth(flatness, 0.06), raw = new Float32Array(F);
    for (let f = 0; f < F; f++) { const x = f / FPS * ROUGH_RATE - 0.5, i = Math.max(0, Math.min(rg.length - 1, Math.floor(x))), j = Math.min(rg.length - 1, i + 1), w = Math.max(0, Math.min(1, x - i));
      const tonal = Math.max(0, Math.min(1, 1 - 4 * flS[f])), gate = Math.max(0, Math.min(1, (lkfs[f] + 62) / 14));   /* silence (absolute level), not this piece's quiet passages */
      raw[f] = (rg[i] * (1 - w) + rg[j] * w) * tonal * gate; }
    const sm = smooth(raw, 0.03), act = []; for (let f = 0; f < F; f++) if (lkfs[f] > -48) act.push(sm[f]); act.sort((a, b) => a - b);
    const lo = act.length ? act[Math.floor(act.length * 0.05)] : 0, hi = act.length ? act[Math.floor(act.length * 0.95)] : 1;
    A.roughRaw = sm;
    A.tension = sm.map(v => Math.min(1, Math.max(0, 0.5 * Math.min(1, v / 0.19) + 0.5 * (v - lo) / (hi - lo + 1e-6)))); }
  await yieldFrame();

  // 16-band spectrum per frame (40 Hz – 16 kHz, log spaced), each band normalised to its own 5–98 % range in this
  // piece: drives the scene worlds (equaliser rings, crystals, columns) band by band
  A.spec16 = new Float32Array(F * 16);
  for (let b = 0; b < 16; b++) {
    const col = new Float32Array(F); for (let f = 0; f < F; f++) col[f] = bands16[f * 16 + b];
    const lo = percentile(col, 0.05), hi = percentile(col, 0.98);
    for (let f = 0; f < F; f++) A.spec16[f * 16 + b] = Math.min(1, Math.max(0, (col[f] - lo) / (hi - lo + 1e-6)));
  }

  // --- onsets ----------------------------------------------------------------
  onProgress(0.42, '起音与节拍');
  const onsets = [], onsetStrength = new Float32Array(F); const W = Math.round(0.25 * FPS);
  let last = -1e9;
  for (let f = 1; f < F - 1; f++) {
    const lo = Math.max(0, f - W), hi = Math.min(F, f + W); const win = Array.from(fluxN.slice(lo, hi)).sort((a, b) => a - b);
    const thr = win[Math.floor(win.length / 2)] + ONSET_D;
    if (fluxN[f] > thr && fluxN[f] >= fluxN[f - 1] && fluxN[f] > fluxN[f + 1] && f - last > 0.08 * FPS) {
      onsets.push(f / FPS); onsetStrength[f] = Math.min(1, (fluxN[f] - thr) / 0.6 + 0.2); last = f; }
  }
  A.onsets = onsets; A.onsetStrength = onsetStrength;
  // envelopes for tempo and beats, chosen by a grid search on the 23 built-in pieces against their scores:
  //  · tempo from full-band flux leaning on the low band (kick, bass carry the period): 16/23 tempi right vs 12
  //  · beat placement from full band + low (<250 Hz) + mid (250 Hz–5 kHz, snare body) in equal parts — hi-hats on
  //    the off-beats alone, or a syncopated kick alone, pull the beat half a beat late: mean beat F 0.66 vs 0.32
  const nrm98 = a => { const p = percentile(a, 0.98) + 1e-9; return a.map(v => Math.min(1.5, v / p)); };
  const loN = nrm98(loFlux), miN = nrm98(miFlux);
  const tEnv = fluxN.map((v, i) => 0.4 * v + 0.6 * loN[i]), bEnv = fluxN.map((v, i) => (v + loN[i] + miN[i]) / 3);
  if (opts.debug) A._dbg = { loN, miN, fluxN };
  // tempo: autocorrelation of the beat envelope scored as a harmonic comb Σ ac(k·τ)/k, k = ½, 1…4 (Klapuri-style
  // periodicity enhancement), with a log-normal preference near 100 BPM. A plain autocorrelation peak can land on
  // 1.5 or 2 beats when kick and snare alternate; the comb only adds up for the true period (its half, the off-beat subdivision, counts too: 1.5 beats has none). Parabolic peak
  // interpolation then gives sub-frame tempo (60 fps alone means 100 vs 97.3 BPM steps)
  const lagLo = Math.round(FPS * 60 / 180), lagHi = Math.round(FPS * 60 / 60), lagTop = Math.min(F - 2, 4 * lagHi + 2), ac = new Float32Array(lagTop + 1);
  for (let lag = 1; lag <= lagTop; lag++) { let s = 0; for (let f = lag; f < F; f++) s += tEnv[f] * tEnv[f - lag]; ac[lag] = s / (F - lag); }
  let bestLag = lagLo, bestV = -1, acSum = 0, acN = 0;
  const comb = lag => { let s = 0.5 * (ac[Math.round(lag / 2)] || 0); for (let k = 1; k <= 4; k++) { const L = Math.round(k * lag); if (L <= lagTop) s += ac[L] / k; } return s; };
  for (let lag = lagLo; lag <= lagHi; lag++) {
    const bpm = 60 * FPS / lag, v = comb(lag) * Math.exp(-0.5 * (Math.log2(bpm / 100) / 0.9) ** 2);
    if (v > bestV) { bestV = v; bestLag = lag; } }
  const y0 = ac[bestLag - 1] || 0, y1 = ac[bestLag], y2 = ac[bestLag + 1] || 0, den = y0 - 2 * y1 + y2;
  const lagF = bestLag + (den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0);
  A.tempo = 60 * FPS / lagF;
  // how periodic the onsets are: autocorrelation of the plain onset flux at the beat period over its mean over
  // 60–180 BPM (1 = no beat at all) — the same measure as before, so the 1.35 threshold keeps its meaning
  const acF = lag => { let s = 0; for (let f = lag; f < F; f++) s += fluxN[f] * fluxN[f - lag]; return s / (F - lag); };
  for (let lag = lagLo; lag <= lagHi; lag++) { acSum += acF(lag); acN++; }
  A.beatConfidence = acF(bestLag) / (acSum / acN + 1e-9);
  A.beatReliable = A.beatConfidence > 1.35;
  let bestPh = 0, bestS = -1;
  for (let ph = 0; ph < bestLag; ph++) { let s = 0; for (let f = ph; f < F; f += lagF) s += bEnv[Math.round(f)] || 0; if (s > bestS) { bestS = s; bestPh = ph; } }
  // beats: dynamic-programming tracker (Ellis 2007) instead of one rigid grid from a single phase. A rigid grid
  // drifts off any band that speeds up or breathes (a 1 % tempo drift is a whole beat off after ~100 beats);
  // the tracker follows the onsets while keeping the spacing near the tempo
  A.beats = trackBeats(bEnv, FPS, A.tempo);
  if (A.beats.length < 4) { A.beats = []; for (let f = bestPh; f < F; f += 60 * FPS / A.tempo) A.beats.push(f / FPS); }
  // onset density (events per second, 2 s window)
  const dens = new Float32Array(F); for (const t of onsets) { const f0 = Math.round(t * FPS); for (let f = Math.max(0, f0 - FPS); f < Math.min(F, f0 + FPS); f++) dens[f] += 0.5; }
  A.density = smooth(dens, 0.05);

  // --- sections: novelty of 16-band timbre, Foote checkerboard ----------------
  onProgress(0.5, '段落结构');
  const step = 6, Fn = Math.floor(F / step), vec = [];
  for (let i = 0; i < Fn; i++) { const v = new Float32Array(16); for (let s = 0; s < step; s++) for (let b = 0; b < 16; b++) v[b] += bands16[(i * step + s) * 16 + b] / step;
    let mean = 0; for (let b = 0; b < 16; b++) mean += v[b] / 16; let nrm = 0; for (let b = 0; b < 16; b++) { v[b] -= mean; nrm += v[b] * v[b]; }
    const ld = loud[i * step]; nrm = Math.sqrt(nrm) + 1e-6; const out = new Float32Array(17); for (let b = 0; b < 16; b++) out[b] = v[b] / nrm; out[16] = ld * 1.5; vec.push(out); }
  const Kh = 30, nov = new Float32Array(Fn);
  for (let i = Kh; i < Fn - Kh; i++) { let s = 0;
    for (let a = -Kh; a < Kh; a++) for (let b = -Kh; b < Kh; b++) {
      const sign = (a < 0) === (b < 0) ? 1 : -1, g = Math.exp(-((a + 0.5) ** 2 + (b + 0.5) ** 2) / (2 * (Kh / 2) ** 2));
      const va = vec[i + a], vb = vec[i + b]; let d = 0; for (let k = 0; k < 17; k++) d += va[k] * vb[k]; s += sign * g * d; }
    nov[i] = Math.max(0, s); }
  const nmax = Math.max(...nov) + 1e-9, novelty = new Float32Array(F);
  for (let f = 0; f < F; f++) novelty[f] = nov[Math.min(Fn - 1, Math.floor(f / step))] / nmax;
  A.novelty = novelty;
  const sections = [0]; const minGap = Math.max(5, Math.min(14, dur / 16)) * FPS;   // a long song gets longer sections
  const cand = []; for (let i = 1; i < Fn - 1; i++) if (nov[i] > nov[i - 1] && nov[i] >= nov[i + 1] && nov[i] / nmax > 0.25) cand.push([nov[i], i * step]);
  cand.sort((a, b) => b[0] - a[0]);
  for (const [, f] of cand) if (sections.every(s => Math.abs(s * FPS - f) > minGap)) sections.push(f / FPS);
  A.sections = sections.sort((a, b) => a - b);

  // --- emotion proxies (low confidence; shown as such) -----------------------
  const major = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const minor = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const corr = (x, y) => { const mx = x.reduce((a, b) => a + b) / 12, my = y.reduce((a, b) => a + b) / 12; let n = 0, dx = 0, dy = 0;
    for (let i = 0; i < 12; i++) { n += (x[i] - mx) * (y[i] - my); dx += (x[i] - mx) ** 2; dy += (y[i] - my) ** 2; } return n / Math.sqrt(dx * dy + 1e-12); };
  const modeScore = new Float32Array(F), win = 4 * FPS;
  for (let f = 0; f < F; f += 15) { const ch = new Float32Array(12);
    for (let g = Math.max(0, f - win / 2); g < Math.min(F, f + win / 2); g++) for (let k = 0; k < 12; k++) ch[k] += chroma[g * 12 + k];
    let bMaj = -1, bMin = -1;
    for (let r = 0; r < 12; r++) { const rot = i => ch[(i + r) % 12]; const v = Array.from({ length: 12 }, (_, i) => rot(i));
      bMaj = Math.max(bMaj, corr(v, major)); bMin = Math.max(bMin, corr(v, minor)); }
    for (let g = f; g < Math.min(F, f + 15); g++) modeScore[g] = bMaj - bMin; }
  const ldS = smooth(loud, 0.03), dnS = smooth(A.density.map(v => Math.min(1, v / 6)), 0.03);
  A.arousal = ldS.map((v, i) => Math.min(1, 0.55 * v + 0.3 * dnS[i] + 0.15 * Math.min(1, (A.tempo - 60) / 100)));
  const msS = smooth(modeScore, 0.02), brS = smooth(A.brightness, 0.03);
  A.valence = msS.map((v, i) => Math.min(1, Math.max(0, 0.5 + 1.6 * v + 0.2 * (brS[i] - 0.5))));

  // --- harmony: key, chords, and which sections repeat an earlier one ---------
  onProgress(0.55, '调性与和弦');
  if (opts.debug) { A._chroma = chroma10; A._vec = vec; }
  { const Hm = harmony(chroma10, F, lkfs, flatness); A.key = Hm.key; A.chord = Hm.chord; A.chordConf = Hm.conf; A.harmRate = HARM_RATE;
    A.repeats = repeatSegments(Hm.cn, vec, dur); const R = sectionRepeats(A.repeats, A.sections, dur); A.repeatOf = R.of; A.secGroup = R.group; }
  await yieldFrame();

  // --- attack / sustain / decay and reliable pitch ---------------------------
  // sustain: sound that keeps going without new attacks (drives continuous flow and long trails)
  const fxS = smooth(fluxN, 0.08);
  A.sustain = ldS.map((v, i) => Math.max(0, Math.min(1, v * (1.15 - Math.min(1, fxS[i])))));
  // decay: how fast the level is falling (drives fading and spreading)
  A.decay = new Float32Array(F);
  for (let f = 6; f < F; f++) A.decay[f] = Math.max(0, Math.min(1, (ldS[f - 6] - ldS[f]) * 6));
  // spectral change: frame-to-frame change of brightness (drives fine trajectory detail)
  A.specChange = smooth(A.brightness.map((v, i) => i ? Math.abs(v - A.brightness[i - 1]) * 20 : 0), 0.1).map(v => Math.min(1, v));
  // pitch only counts where it is periodic and confident; elsewhere it is marked unreliable
  const pcThr = percentile(pitchConf, 0.55);
  A.pitchReliable = new Uint8Array(F);
  for (let f = 0; f < F; f++) A.pitchReliable[f] = (pitchConf[f] > pcThr && flatness[f] < 0.2 && loud[f] > 0.15) ? 1 : 0;

  // --- character: is this moment carried by a pulse (band, dance) or by flow (classical, legato)? ----------
  // periodicity = peak of the mean-removed, normalised autocorrelation of the onset envelope at 0.33–1.0 s lags
  // in a 6 s window; with onset density and percussive flux it gives a 0–1 "pulse" value, per moment
  const pulseRaw = new Float32Array(F), Wc = 6 * FPS, stepC = 15, fx90 = percentile(fluxN, 0.9) + 1e-6;
  for (let c = 0; c < F; c += stepC) {
    const lo = Math.max(0, c - Wc / 2), hi = Math.min(F, c + Wc / 2), n = hi - lo;
    let v = 0;
    if (n > 2 * FPS) {
      let m = 0; for (let i = lo; i < hi; i++) m += fluxN[i]; m /= n;
      let den = 0; for (let i = lo; i < hi; i++) den += (fluxN[i] - m) ** 2;
      let per = 0;
      if (den > 1e-9) for (let L = 20; L <= 60; L++) { let s = 0; for (let i = lo; i + L < hi; i++) s += (fluxN[i] - m) * (fluxN[i + L] - m); per = Math.max(per, s / den); }
      // percussiveness: how far the level jumps at an onset above what was already ringing. A drum hit jumps
      // many dB; a legato arpeggio or a bowed line barely rises, however regular it is
      let on = 0, jump = 0;
      for (const t of onsets) { const f = Math.round(t * FPS); if (f < lo || f >= hi) continue; on++;
        let before = 1e9; for (let g = Math.max(0, f - 4); g < f; g++) before = Math.min(before, rmsDb[g]);
        let after = -1e9; for (let g = f; g < Math.min(F, f + 3); g++) after = Math.max(after, rmsDb[g]);
        jump += Math.max(0, after - before); }
      const dens = on / (n / FPS), perc = on ? Math.min(1, Math.max(0, (jump / on - 3) / 6)) : 0;
      v = (0.62 * Math.min(1, Math.max(0, (per - 0.12) / 0.4)) + 0.2 * Math.min(1, dens / 4) + 0.18 * Math.min(1, m / fx90)) * (0.3 + 0.7 * perc);
    }
    for (let g = c; g < Math.min(F, c + stepC); g++) pulseRaw[g] = v;
  }
  A.pulse = smooth(pulseRaw, 0.02);
  let pw = 0, pn = 0; for (let f = 0; f < F; f++) { pw += A.pulse[f] * (0.2 + A.loud[f]); pn += 0.2 + A.loud[f]; }
  A.character = pn ? pw / pn : 0;

  // --- membrane modal engine ---------------------------------------------------
  onProgress(0.6, '膜面模态');
  const P = MEMBRANE, srm = P.modalRate;
  const off = new OfflineAudioContext(1, Math.ceil(dur * srm), srm);
  const mb = off.createBuffer(1, N, sr); mb.copyToChannel(mono, 0);
  const src = off.createBufferSource(); src.buffer = mb; src.connect(off.destination); src.start();
  const drive = (await off.startRendering()).getChannelData(0);
  const Nm = drive.length, hopM = srm / FPS, h = 1 / srm, pa = P.pascalPerFullScale * gainNorm;
  const modes = buildModes(P), K = modes.length;
  const amp = new Float32Array(F * K), qEnd = new Float32Array(F * K), qdEnd = new Float32Array(F * K), energy = new Float32Array(F * K);
  const slopeX = new Float32Array(Nm), slopeY = new Float32Array(Nm), uMirror = new Float32Array(Nm);
  for (let k = 0; k < K; k++) {
    const md = modes[k], { Phi, w_n, w_n1 } = fohCoefficients(md.omega, md.gamma, h), kap = md.kappa * pa;
    let q = 0, v = 0, sPrev = 0, acc = 0, accE = 0, cnt = 0, f = 0;
    for (let n = 0; n < Nm; n++) {
      const s = drive[n] * kap;
      const nq = Phi[0] * q + Phi[1] * v + w_n[0] * sPrev + w_n1[0] * s;
      const nv = Phi[2] * q + Phi[3] * v + w_n[1] * sPrev + w_n1[1] * s;
      q = nq; v = nv; sPrev = s;
      slopeX[n] += q * md.mirrorGx; slopeY[n] += q * md.mirrorGy; uMirror[n] += q * md.mirrorPhi;
      acc += q * q; accE += 0.5 * (v * v + md.omega * md.omega * q * q); cnt++;
      if (cnt >= hopM && f < F) { amp[f * K + k] = Math.sqrt(2 * acc / cnt); energy[f * K + k] = accE / cnt; qEnd[f * K + k] = q; qdEnd[f * K + k] = v; acc = 0; accE = 0; cnt = 0; f++; }
    }
    if (k % 6 === 0) { onProgress(0.6 + 0.35 * k / K, '膜面模态'); await yieldFrame(); }
  }
  // peak modal displacement anywhere (upper bound Σ|A_k|·max|φ_k|), for visual normalisation
  const totalDisp = new Float32Array(F); let dispMax = 0;
  for (let f = 0; f < F; f++) { let s = 0; for (let k = 0; k < K; k++) s += amp[f * K + k] * modes[k].amp * modes[k].radialMax; totalDisp[f] = s; dispMax = Math.max(dispMax, s); }
  const screenX = new Float32Array(Nm), screenY = new Float32Array(Nm);
  for (let n = 0; n < Nm; n++) { const gx = slopeX[n], gy = slopeY[n], g2 = gx * gx + gy * gy, d = P.screenL - uMirror[n];
    screenX[n] = -2 * d * gx / (1 - g2) * 1000; screenY[n] = -2 * d * gy / (1 - g2) * 1000; }
  A.modal = { params: P, modes, K, amp, qEnd, qdEnd, energy, totalDisp, dispMax, rate: srm,
    laser: { slopeX, slopeY, uMirror, screenX, screenY } };
  A.drive12k = drive;
  if (models && opts.instruments !== false) await simulateInstruments(A, models, drive, srm, hiFlux, bassSpec, binHz, onProgress);
  onProgress(1, '完成');
  return A;
}

// Sensory dissonance ("roughness", the felt tension of a chord) per moment: Plomp & Levelt (1965) measured how rough
// two pure tones sound against their spacing in critical bands; Sethares (1993) fitted that curve as
//   d(f1, f2) = min(a1, a2)·(e^(−3.5·s·Δf) − e^(−5.75·s·Δf)),  s = 0.24 / (0.0207·f_low + 18.96)
// and summed it over all pairs of partials. Partials come from spectral peaks of an 8192-point FFT (≈5 Hz bins, so a
// semitone in the bass, where roughness peaks at ~25 Hz spacing, is still resolved), 10 times a second.
// Returns the amplitude-normalised dissonance per analysis step (level-independent: a quiet cluster is as tense as a
// loud one) and the step rate.
export const ROUGH_RATE = 10;
// chromaOut (optional, n×24): the same spectral peaks summed by pitch class — 0–11 over 65–2100 Hz, 12–23 the bass
// alone (40–200 Hz) — a clean pitch-class profile
// (an 8192-point FFT resolves semitones down to the bass, and only real peaks count, not noise)
export function roughnessCurve(mono, sr, rate = ROUGH_RATE, chromaOut = null) {
  const NF = 8192, half = NF / 2, hop = sr / rate, n = Math.max(1, Math.floor(mono.length / hop)), out = new Float32Array(n);
  const re = new Float32Array(NF), im = new Float32Array(NF), mag = new Float32Array(half), win = new Float32Array(NF);
  for (let i = 0; i < NF; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NF);
  const binHz = sr / NF, k0 = Math.max(2, Math.ceil(50 / binHz)), k1 = Math.min(half - 2, Math.floor(4000 / binHz));
  const MAXP = 24, pf = new Float32Array(MAXP), pa = new Float32Array(MAXP), cand = [];
  for (let s = 0; s < n; s++) {
    const c = Math.round(s * hop + hop / 2);
    for (let i = 0; i < NF; i++) { const k = c - half + i; re[i] = (k >= 0 && k < mono.length ? mono[k] : 0) * win[i]; im[i] = 0; }
    fft(re, im);
    let mx = 0; for (let k = k0 - 1; k <= k1 + 1; k++) { mag[k] = Math.hypot(re[k], im[k]); mx = Math.max(mx, mag[k]); }
    if (mx < 1e-6) continue;
    cand.length = 0; const floor = 0.05 * mx;              // −26 dB: above the Hann window's own side lobes (−31 dB)
    for (let k = k0; k <= k1; k++) if (mag[k] > floor && mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) cand.push(k);
    cand.sort((a, b) => mag[b] - mag[a]);
    const np = Math.min(MAXP, cand.length); let sa = 0;
    for (let i = 0; i < np; i++) { const k = cand[i], a = Math.log(mag[k - 1] + 1e-12), b = Math.log(mag[k] + 1e-12), g = Math.log(mag[k + 1] + 1e-12), den = a - 2 * b + g;
      pf[i] = (k + (den < 0 ? 0.5 * (a - g) / den : 0)) * binHz; pa[i] = mag[k]; sa += mag[k]; }
    let D = 0;
    for (let i = 0; i < np; i++) for (let j = i + 1; j < np; j++) {
      const fl = Math.min(pf[i], pf[j]), x = 0.24 / (0.0207 * fl + 18.96) * Math.abs(pf[i] - pf[j]);
      D += Math.min(pa[i], pa[j]) * (Math.exp(-3.5 * x) - Math.exp(-5.75 * x)); }
    out[s] = sa > 0 ? D / sa : 0;
    if (chromaOut && s * 24 + 23 < chromaOut.length) for (let i = 0; i < np; i++) { const f = pf[i]; if (f < 40 || f > 2100) continue;
      const x = 12 * Math.log2(f / 440), pc = ((Math.round(x) % 12) + 12 + 9) % 12, w = pa[i] * (1 - Math.abs(x - Math.round(x)));
      if (f >= 65) chromaOut[s * 24 + pc] += w * (f > 1000 ? 1000 / f : 1);
      if (f < 200) chromaOut[s * 24 + 12 + pc] += w; }
  }
  return out;
}

// ---- harmony ---------------------------------------------------------------------------------------------
// Chroma: the pitch classes of the spectral peaks found for the tension curve (8192-point FFT, 10 frames/s), only the
// part above 10 % of each frame's strongest class, normalised; a bass profile (40–200 Hz) on the side. Key: Krumhansl–Kessler profiles (see below).
// Chords: the 24 major/minor triads as templates (cosine similarity), decoded with an HMM (Viterbi) whose self-
// transition bonus keeps a chord until the evidence for another is clearly stronger (Sheh & Ellis 2003; Bello &
// Pickens 2005), plus a "no chord" state for silence, drums and noise. chord: −1 none, 0–11 major on that root
// (0 = C), 12–23 minor. conf: how much the chosen chord beats the next best, 0–1.
export const HARM_RATE = 10;
export const PITCH_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const chordName = c => (c < 0 ? '—' : PITCH_NAMES[c % 12] + (c >= 12 ? 'm' : ''));
export function harmony(c10, F, lkfs, flatness, P = {}) {
  const KAPPA = P.kappa ?? 14, SWITCH = P.sw ?? 9, NBASE = P.nb ?? 0.5, FLOOR = P.floor ?? 0.1, BASS = P.bass ?? 0.5;
  const step = FPS / HARM_RATE, n = Math.min(Math.floor(F / step), Math.floor(c10.length / 24)), cn = new Float32Array(n * 12), bs = new Float32Array(n * 12), on = new Uint8Array(n), en = new Float32Array(n);
  for (let i = 0; i < n; i++) { let lv = 0, fl = 0;
    let bm = 0; for (let k = 0; k < 12; k++) { cn[i * 12 + k] = c10[i * 24 + k]; bm = Math.max(bm, c10[i * 24 + 12 + k]); }
    for (let k = 0; k < 12; k++) bs[i * 12 + k] = bm > 0 ? c10[i * 24 + 12 + k] / bm : 0;
    for (let s = 0; s < step; s++) { const f = i * step + s; lv += lkfs[f] / step; fl += flatness[f] / step; }
    let mx = 0; for (let k = 0; k < 12; k++) mx = Math.max(mx, cn[i * 12 + k]);
    let nr = 0; for (let k = 0; k < 12; k++) { const v = Math.max(0, cn[i * 12 + k] / (mx + 1e-12) - FLOOR); cn[i * 12 + k] = v; nr += v * v; }   /* only the peaks of the pitch-class profile: a broad spectrum leaks into every class */
    nr = Math.sqrt(nr) + 1e-9; for (let k = 0; k < 12; k++) cn[i * 12 + k] /= nr;
    en[i] = lv; on[i] = lv > -45 && fl < 0.3 ? 1 : 0; }
  // key
  const KM = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], Km = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const tot = new Float32Array(12); for (let i = 0; i < n; i++) if (on[i]) { const w = Math.pow(10, en[i] / 20); for (let k = 0; k < 12; k++) tot[k] += w * cn[i * 12 + k]; }
  const pear = (x, y) => { let mx = 0, my = 0; for (let i = 0; i < 12; i++) { mx += x[i] / 12; my += y[i] / 12; } let a = 0, b = 0, c = 0; for (let i = 0; i < 12; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; } return a / Math.sqrt(b * c + 1e-12); };
  // chords
  const T = new Float32Array(24 * 12);
  for (let c = 0; c < 24; c++) { const r = c % 12, third = c < 12 ? 4 : 3; T[c * 12 + r] = 1; T[c * 12 + (r + third) % 12] = 0.85; T[c * 12 + (r + 7) % 12] = 0.8;
    let nr = 0; for (let k = 0; k < 12; k++) nr += T[c * 12 + k] ** 2; nr = Math.sqrt(nr); for (let k = 0; k < 12; k++) T[c * 12 + k] /= nr; }
  const S = 25, obs = new Float32Array(n * S), best2 = new Float32Array(n);
  for (let i = 0; i < n; i++) { let b1 = -1, b2 = -1;
    for (let c = 0; c < 24; c++) { let d = 0; for (let k = 0; k < 12; k++) d += cn[i * 12 + k] * T[c * 12 + k]; d += BASS * (bs[i * 12 + c % 12] - 0.5); obs[i * S + c] = on[i] ? KAPPA * d : 0;
      if (d > b1) { b2 = b1; b1 = d; } else if (d > b2) b2 = d; }
    obs[i * S + 24] = on[i] ? KAPPA * NBASE : KAPPA; best2[i] = b1 - b2; }
  const V = new Float32Array(S), V2 = new Float32Array(S), back = new Uint8Array(n * S);
  for (let c = 0; c < S; c++) V[c] = obs[c];
  for (let i = 1; i < n; i++) { let bi = 0; for (let c = 1; c < S; c++) if (V[c] > V[bi]) bi = c;
    for (let c = 0; c < S; c++) { const stay = V[c], move = V[bi] - SWITCH; if (stay >= move) { V2[c] = stay; back[i * S + c] = c; } else { V2[c] = move; back[i * S + c] = bi; } V2[c] += obs[i * S + c]; }
    let m = -1e30; for (let c = 0; c < S; c++) m = Math.max(m, V2[c]); for (let c = 0; c < S; c++) V[c] = V2[c] - m; }
  const path = new Int8Array(n); { let c = 0; for (let k = 1; k < S; k++) if (V[k] > V[c]) c = k; for (let i = n - 1; i >= 0; i--) { path[i] = c === 24 ? -1 : c; c = back[i * S + c]; if (i === 0) break; } }
  // key: the profiles against the pitch classes of the chords heard (each weighted by its time, the root double) and
  // the raw profile — the chords carry the harmony without the melody's passing notes
  const prof = new Float32Array(12); { let st = 0; for (let k = 0; k < 12; k++) st += tot[k];
    const ct = new Float32Array(12); let sc = 0; for (let i = 0; i < n; i++) { const c = path[i]; if (c < 0) continue; const r = c % 12, th = c < 12 ? 4 : 3; ct[r] += 2; ct[(r + th) % 12] += 1; ct[(r + 7) % 12] += 1; sc += 4; }
    for (let k = 0; k < 12; k++) prof[k] = (st ? tot[k] / st : 0) + (sc ? 1.5 * ct[k] / sc : 0); }
  const ks = []; for (let r = 0; r < 12; r++) for (const [m, P] of [[0, KM], [1, Km]]) { const v = new Float32Array(12); for (let i = 0; i < 12; i++) v[i] = prof[(i + r) % 12]; ks.push({ tonic: r, mode: m, r: pear(v, P) }); }
  ks.sort((a, b) => b.r - a.r);
  const key = { tonic: ks[0].tonic, mode: ks[0].mode, r: ks[0].r, conf: Math.max(0, Math.min(1, (ks[0].r - ks[1].r) * 6)) };
  const conf = new Float32Array(n); for (let i = 0; i < n; i++) conf[i] = path[i] < 0 ? 0 : Math.min(1, best2[i] * 8);
  return { key, chord: path, conf, cn };
}
// Returns of earlier material (a chorus coming back): a repetition-lag analysis (Goto 2006, simplified). Harmony
// (chroma) and sound (16-band timbre) at 2 frames/s; for every moment and every lag ≥ 24 s (shorter repeats are a
// loop inside one part, not a return), the similarity of the last 8 s with the 8 s one lag earlier. A return is a run
// ≥ 6 s whose best lag stays the same (±2 s) and whose similarity is in the piece's top few percent.
// segments: [{ t0, t1, lag, sim }] — the music from t0 to t1 repeats what was heard at t0−lag … t1−lag
export function repeatSegments(cn, vec, dur) {
  const D = HARM_RATE / 2, n10 = Math.min(cn.length / 12, vec.length), n = Math.floor(n10 / D), c2 = [], t2 = [];
  const nm = v => { let r = 0; for (let k = 0; k < v.length; k++) r += v[k] * v[k]; r = Math.sqrt(r) + 1e-9; for (let k = 0; k < v.length; k++) v[k] /= r; return v; };
  for (let i = 0; i < n; i++) { const c = new Float32Array(12), t = new Float32Array(16);
    for (let s = 0; s < D; s++) { const a = i * D + s; for (let q = 0; q < 12; q++) c[q] += cn[a * 12 + q]; for (let q = 0; q < 16; q++) t[q] += vec[a][q]; }
    c2.push(nm(c)); t2.push(nm(t)); }
  const dot = (a, b) => { let d = 0; for (let k = 0; k < a.length; k++) d += a[k] * b[k]; return d; };
  const LMIN = 48, W = 16, sim = new Float32Array(n * n);   /* sim[i*n+j], j < i */
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) sim[i * n + j] = 0.7 * dot(c2[i], c2[j]) + 0.3 * dot(t2[i], t2[j]);
  const bv = new Float32Array(n), bl = new Int32Array(n), all = [];
  for (let i = W; i < n; i++) for (let L = LMIN; L <= i - W; L++) { let s = 0; for (let k = 0; k < W; k++) s += sim[(i - k) * n + (i - k - L)]; const v = s / W; all.push(v); if (v > bv[i]) { bv[i] = v; bl[i] = L; } }
  if (!all.length) return [];
  all.sort((a, b) => a - b); const th = Math.max(0.78, all[Math.floor(0.97 * (all.length - 1))]);
  const segs = []; let cur = null;
  for (let i = 0; i < n; i++) {
    const ok = bv[i] > th;
    if (ok && cur && Math.abs(bl[i] - cur.L) <= 4) { cur.i1 = i; cur.s += bv[i]; cur.m++; continue; }
    if (cur && cur.i1 - cur.i0 >= 12) segs.push(cur); cur = ok ? { i0: i, i1: i, L: bl[i], s: bv[i], m: 1 } : null; }
  if (cur && cur.i1 - cur.i0 >= 12) segs.push(cur);
  // the similarity at i covers the 8 s before it: the repeat starts W frames before the run does
  return segs.map(g => ({ t0: Math.max(g.L, g.i0 - W + 1) / 2, t1: Math.min(dur, (g.i1 + 1) / 2), lag: g.L / 2, sim: g.s / g.m }));
}
// sections that open with a return of an earlier one: of[i] = that earlier section (−1 none); group[i] shared by repeats
export function sectionRepeats(segs, sections, dur) {
  const ns = sections.length, of = new Int16Array(ns).fill(-1), group = new Int16Array(ns), secAt = t => { let k = 0; while (k + 1 < ns && sections[k + 1] <= t + 1e-6) k++; return k; };
  let g = 0;
  for (let i = 0; i < ns; i++) { const a = sections[i], b = Math.min(i + 1 < ns ? sections[i + 1] : dur, a + 12);
    let best = null, cov = 0; for (const s of segs) { const c = Math.max(0, Math.min(b, s.t1) - Math.max(a, s.t0)); if (c > cov) { cov = c; best = s; } }
    if (best && cov >= 0.5 * (b - a)) { const j = secAt(Math.max(a, best.t0) - best.lag + 1); if (j < i) { of[i] = j; group[i] = group[j]; continue; } }
    group[i] = g++; }
  return { of, group };
}

// Ellis, "Beat tracking by dynamic programming" (J. New Music Research 2007): maximise Σ onset(beat) − α·Σ log²(gap/period).
// env: onset envelope per frame; returns beat times in seconds
export function trackBeats(env, fps, tempo, alpha = 100) {
  const F = env.length, P = 60 * fps / Math.max(30, tempo); if (F < 3 * P) return [];
  let m = 0; for (let i = 0; i < F; i++) m += env[i]; m /= F;
  let sd = 0; for (let i = 0; i < F; i++) sd += (env[i] - m) ** 2; sd = Math.sqrt(sd / F) + 1e-9;
  // local score: the envelope smoothed by a Gaussian of σ = P/32 (Ellis), in units of its standard deviation
  const o = new Float32Array(F), sg = Math.max(1, P / 32), R = Math.ceil(3 * sg);
  for (let i = 0; i < F; i++) { let s = 0, w = 0; for (let j = -R; j <= R; j++) { const k = i + j; if (k < 0 || k >= F) continue; const g = Math.exp(-0.5 * (j / sg) ** 2); s += g * env[k]; w += g; } o[i] = (s / w - m) / sd; }
  const C = new Float32Array(F), back = new Int32Array(F).fill(-1), lo = Math.max(1, Math.round(P / 2)), hi = Math.round(2 * P);
  const pen = new Float32Array(hi + 1); for (let d = lo; d <= hi; d++) pen[d] = -alpha * Math.log(d / P) ** 2;
  for (let t = 0; t < F; t++) { let best = -1e30, bi = -1;
    for (let d = lo; d <= hi && d <= t; d++) { const v = C[t - d] + pen[d]; if (v > best) { best = v; bi = t - d; } }
    if (bi >= 0 && best > 0) { C[t] = o[t] + best; back[t] = bi; } else C[t] = o[t]; }
  // last beat: the best score within the final period, then follow the back pointers
  let t = F - 1; for (let i = Math.max(0, F - Math.round(P)); i < F; i++) if (C[i] > C[t]) t = i;
  const out = []; while (t >= 0) { out.push(t / fps); t = back[t]; }
  out.reverse();
  // the chain starts wherever the first strong onset was; fill back to the start of the piece on the local spacing
  if (out.length > 1) { const d0 = out[1] - out[0]; while (out[0] - d0 > 0.05) out.unshift(out[0] - d0); }
  return out;
}

// continuous beat count at time t (beat i at A.beats[i]), following tempo changes; extrapolates past the ends.
// Live mode has no beat list and falls back to the tempo grid from 0
export function beatPos(A, t) {
  const B = A.beats, per = 60 / Math.max(40, A.tempo || 120), n = B ? B.length : 0;
  if (n < 2) return (t - (n ? B[0] : 0)) / per;
  if (t <= B[0]) return (t - B[0]) / (B[1] - B[0]);
  if (t >= B[n - 1]) return n - 1 + (t - B[n - 1]) / (B[n - 1] - B[n - 2]);
  let a = 0, b = n - 1; while (b - a > 1) { const c = (a + b) >> 1; if (B[c] <= t) a = c; else b = c; }
  return a + (t - B[a]) / (B[a + 1] - B[a]);
}

// words for the character value
export function characterName(p) { return p >= 0.58 ? '律动' : p <= 0.34 ? '流动' : '交织'; }

// sample a per-frame array at time t (linear)
export function at(arr, t, fps = FPS) {
  const x = Math.max(0, Math.min(arr.length - 1, t * fps)); const i = Math.floor(x), fr = x - i;
  return i + 1 < arr.length ? arr[i] * (1 - fr) + arr[i + 1] * fr : arr[i];
}


// ---------------------------------------------------------------------------
// Instrument bodies exported from the Python core (models.json)
// ---------------------------------------------------------------------------
export function biquad(type, f0, q, sr) {          // RBJ cookbook, returns a stateful filter function
  const w = 2 * Math.PI * f0 / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  let b0, b1, b2; if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
  const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al; let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return x => { const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}

async function simulateInstruments(A, models, drive, srm, hiFlux, bassSpec, binHz, onProgress) {
  const F = A.nFrames;
  // ---- timpani: the low band of the mix drives the air-loaded head (sympathetic resonance) --------
  onProgress(0.955, '定音鼓');
  const T = models.timpani;
  const lp = biquad('lp', 320, 0.707, srm), hp = biquad('hp', 35, 0.707, srm);
  const low = new Float32Array(drive.length); for (let n = 0; n < drive.length; n++) low[n] = hp(lp(drive[n]));
  const fb = tuneTimpani(low, srm, 28, 64);
  A.timpani = await simTimpani(T, low, srm, F, 4.0 / (A.peak || 1), fb);

  // ---- cymbal: strikes found in the high band set a flat bronze plate ringing, nonlinearly ------------
  onProgress(0.97, '镲片');
  const C = models.cymbal;
  const strikes = pickStrikes(hiFlux, 0.35, 0.12);
  A.cymbal = await simCymbal(C, strikes, F);
}

// strikes in a flux envelope: peaks above the local median + thr, at least gap seconds apart
export function pickStrikes(flux, thr = 0.35, gap = 0.12) {
  const F = flux.length, pk = Array.from(flux).sort((a, b) => a - b)[Math.floor(0.97 * F)] + 1e-9;
  const hf = flux.map(v => v / pk), strikes = [], W = Math.round(0.3 * FPS); let last = -1e9;
  for (let f = 1; f < F - 1; f++) {
    const lo = Math.max(0, f - W), hi = Math.min(F, f + W), win = Array.from(hf.slice(lo, hi)).sort((a, b) => a - b), th = win[win.length >> 1] + thr;
    if (hf[f] > th && hf[f] >= hf[f - 1] && hf[f] > hf[f + 1] && f - last > gap * FPS) { strikes.push({ t: f / FPS, s: Math.min(1, (hf[f] - th) / 0.8 + 0.25) }); last = f; }
  }
  return strikes;
}
// a timpanist tunes to the music: energy of the signal at every semitone (Goertzel over the whole piece,
// in 1 s blocks), summed per pitch class; the strongest class, folded into 90–200 Hz, is the head's note.
// Summing over octaves rejects broadband kick-drum energy that has no stable pitch.
export function pitchClassEnergy(sig, srm, n0, n1) {
  const pcE = new Float64Array(12), noteE = new Float64Array(128);
  for (let note = n0; note <= n1; note++) {
    const fN = 440 * Math.pow(2, (note - 69) / 12), co = 2 * Math.cos(2 * Math.PI * fN / srm);
    let E = 0;
    for (let b = 0; b + srm <= sig.length; b += srm) {
      let s1 = 0, s2 = 0; for (let n = b; n < b + srm; n++) { const s0 = sig[n] + co * s1 - s2; s2 = s1; s1 = s0; }
      E += s1 * s1 + s2 * s2 - co * s1 * s2;
    }
    pcE[note % 12] += E; noteE[note] = E;
  }
  return { pcE, noteE };
}
export function tuneTimpani(sig, srm, n0, n1) {
  const { pcE } = pitchClassEnergy(sig, srm, n0, n1);
  let bestPc = 2; for (let c = 0; c < 12; c++) if (pcE[c] > pcE[bestPc]) bestPc = c;
  const bestNote = 48 + ((bestPc - 48) % 12 + 12) % 12;
  let fb = 440 * Math.pow(2, (bestNote - 69) / 12); while (fb < 90) fb *= 2; while (fb > 200) fb /= 2;
  return fb;
}
// the air-loaded head driven by a force signal sig (N per full scale = newtonPerFullScale), tuned to fb
export async function simTimpani(T, sig, srm, F, newtonPerFullScale, fb) {
  const tune = fb / T.f11;                  // uniform rescale: ignores the weak frequency dependence of the air loading
  const KT = T.modes.length, tAmp = new Float32Array(F * KT), tEnergy = new Float32Array(F * KT), hopM = srm / FPS, h = 1 / srm;
  for (let k = 0; k < KT; k++) {
    const md = T.modes[k], w = 2 * Math.PI * md.f * tune, g = md.gamma * tune;
    const { Phi, w_n, w_n1 } = fohCoefficients(w, g, h), kap = md.kappa * newtonPerFullScale;
    let q = 0, v = 0, sPrev = 0, acc = 0, accE = 0, cnt = 0, f = 0;
    for (let n = 0; n < sig.length; n++) {
      const s = sig[n] * kap;
      const nq = Phi[0] * q + Phi[1] * v + w_n[0] * sPrev + w_n1[0] * s, nv = Phi[2] * q + Phi[3] * v + w_n[1] * sPrev + w_n1[1] * s;
      q = nq; v = nv; sPrev = s; acc += q * q; accE += 0.5 * (v * v + w * w * q * q); cnt++;
      if (cnt >= hopM && f < F) { tAmp[f * KT + k] = Math.sqrt(2 * acc / cnt); tEnergy[f * KT + k] = accE / cnt; acc = accE = cnt = 0; f++; }
    }
    if (k % 13 === 0) await yieldFrame();
  }
  let tMax = 1e-30; const tTot = new Float32Array(F);
  for (let f = 0; f < F; f++) { let s = 0; for (let k = 0; k < KT; k++) s += tAmp[f * KT + k] * T.modes[k].radialMax; tTot[f] = s; tMax = Math.max(tMax, s); }
  return { model: T, tune, fTuned: T.f11 * tune, amp: tAmp, energy: tEnergy, total: tTot, dispMax: tMax, K: KT };
}

// strikes: [{t, s}] with s ∈ (0, 1]; integrates the exported shallow-shell model (quadratic + cubic coupling)
export async function simCymbal(C, strikes, F, refine = 2, nlThreshold = 0.03) {
  const KC = C.modes.length, P = C.pairs.length, Acoef = Float32Array.from(C.A), Bcoef = C.B ? Float32Array.from(C.B) : new Float32Array(KC * P);
  const om = C.modes.map(m => 2 * Math.PI * m.f), ga = C.modes.map(m => m.gamma), ka = C.modes.map(m => m.kappa);
  const hInt = 0.45 / Math.max(...om), stepsPerFrame = Math.ceil(1 / FPS / hInt) * refine;
  const pulse = 0.002, Fmax = 0.5 * C.forceForTenThicknesses;   // a hard hit ≈ 5 thicknesses; repeated hits add up
  const q = new Float64Array(KC), v = new Float64Array(KC), qq = new Float64Array(P);
  const cAmp = new Float32Array(F * KC), cEnergy = new Float32Array(F * KC), cShare = new Float32Array(F), cDefl = new Float32Array(F);
  const rimMax = C.modes.map(m => m.shapeMax);
  const force = (q, out, tq) => {
    let big = 0; for (let k = 0; k < KC; k++) big += Math.abs(q[k]) * rimMax[k];
    for (let k = 0; k < KC; k++) out[k] = 0;
    if (big < nlThreshold * C.h) return;          // far below the thickness the nonlinear terms are negligible: skip them
    let i = 0; for (let a = 0; a < KC; a++) for (let b = a; b < KC; b++) qq[i++] = q[a] * q[b];
    for (let k = 0; k < KC; k++) { let s = 0; const base = k * P * KC, bb = k * P;
      // curvature (quadratic) + stretching (cubic): f_k = Σ_pairs q_p q_q (B[k,pair] + Σ_r A[k,pair,r] q_r)
      for (let p = 0; p < P; p++) { const c = qq[p]; if (c === 0) continue; let t = Bcoef[bb + p]; const o = base + p * KC; for (let r = 0; r < KC; r++) t += Acoef[o + r] * q[r]; s += c * t; }
      out[k] = s; }
  };
  // Strang splitting: the linear damped modes are advanced exactly (first-order hold for the strike force),
  // the nonlinear force enters as two half-step velocity kicks; the force at the end of a step is reused at the
  // start of the next, so each step costs one tensor contraction (RK4 needed four and damped the top modes slightly).
  // Second order: with refine = 2 the first 0.7 s after a hit is within 0.7 % of an 8× finer run. At several plate
  // thicknesses the model is chaotic (a 1e-9 change grows to 10 % in ≈ 3 s at any step size), so beyond that only
  // statistics — envelope, high-mode share — are comparable, as for a real cymbal.
  const fnl = new Float64Array(KC);
  const props = new Map();
  const prop = sub => { if (!props.has(sub)) { const h = 1 / FPS / (stepsPerFrame * sub);
    props.set(sub, { h, c: om.map((w, k) => fohCoefficients(w, ga[k], h)) }); } return props.get(sub); };
  let local = [];
  const strikeForce = t => { let s = 0; for (const st of local) { const x = t - st.t; if (x >= 0 && x < pulse) s += Fmax * st.s * Math.sin(Math.PI * x / pulse); } return s; };
  force(q, fnl);
  for (let f = 0; f < F; f++) {
    const accQ = new Float64Array(KC), accE = new Float64Array(KC); let maxD = 0;
    const t0 = f / FPS;
    local = strikes.filter(s => s.t > t0 - pulse - 0.001 && s.t < t0 + 1 / FPS + 0.001);
    let d0 = 0; for (let k = 0; k < KC; k++) d0 += (Math.abs(q[k]) + Math.abs(v[k]) / om[k]) * rimMax[k];
    if (!local.length && d0 < 1e-4 * C.h) { q.fill(0); v.fill(0); fnl.fill(0); continue; }       // at rest: nothing to integrate
    const sub = local.length ? 8 : 1, P_ = prop(sub), h = P_.h, n = stepsPerFrame * sub;      // resolve the 2 ms pulse finely
    let sPrev = strikeForce(t0);
    for (let j = 0; j < n; j++) {
      const sNext = strikeForce(t0 + (j + 1) * h);
      let d = 0;
      for (let k = 0; k < KC; k++) {
        const c = P_.c[k], vk = v[k] - 0.5 * h * fnl[k], a0 = ka[k] * sPrev, a1 = ka[k] * sNext;
        const nq = c.Phi[0] * q[k] + c.Phi[1] * vk + c.w_n[0] * a0 + c.w_n1[0] * a1;
        const nv = c.Phi[2] * q[k] + c.Phi[3] * vk + c.w_n[1] * a0 + c.w_n1[1] * a1;
        q[k] = nq; v[k] = nv;
      }
      force(q, fnl);
      for (let k = 0; k < KC; k++) {
        v[k] -= 0.5 * h * fnl[k];
        accQ[k] += q[k] * q[k]; accE[k] += 0.5 * (v[k] * v[k] + om[k] * om[k] * q[k] * q[k]); d += Math.abs(q[k]) * rimMax[k];
      }
      maxD = Math.max(maxD, d); sPrev = sNext;
    }
    let et = 0, eh = 0;
    for (let k = 0; k < KC; k++) { cAmp[f * KC + k] = Math.sqrt(2 * accQ[k] / n); const e = accE[k] / n; cEnergy[f * KC + k] = e; et += e; if (C.modes[k].f > 1.4 * C.modes[0].f) eh += e; }
    cShare[f] = et > 0 ? eh / et : 0; cDefl[f] = maxD / C.h;
    if (!Number.isFinite(q[0])) throw new Error('镲片积分发散');
    if (f % 600 === 0) await yieldFrame();
  }
  let cMax = 1e-30; const cTot = new Float32Array(F);
  for (let f = 0; f < F; f++) { let s = 0; for (let k = 0; k < KC; k++) s += cAmp[f * KC + k] * C.modes[k].shapeMax; cTot[f] = s; cMax = Math.max(cMax, s); }
  return { model: C, strikes, amp: cAmp, energy: cEnergy, share: cShare, deflection: cDefl, total: cTot, dispMax: cMax, K: KC, internalRate: stepsPerFrame * FPS, scheme: 'Strang 分裂：线性部分精确传播 + 非线性半步冲量' };
}
