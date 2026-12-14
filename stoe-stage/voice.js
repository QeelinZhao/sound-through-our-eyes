// 人声之线 — the singer's melody, read from the recording.
//
// A lead voice is almost always mixed in the centre of the stereo image, while most accompaniment is spread out. So
// each 10 ms frame keeps the part of the spectrum that is the same in both channels (mid with the side removed: a
// soft centre mask, per frequency bin). Its pitch is found by subharmonic summation on a whitened spectrum (every
// candidate fundamental collects the energy at its harmonics), and a dynamic-programming path through the strongest
// candidates of each frame keeps the line continuous: a voice glides, it does not jump an octave for one frame.
// Frames with no clear harmonic voice are unvoiced; short gaps (consonants) are bridged, longer ones (breaths) break
// the line. The loudness of the voice's own harmonics gives the line its thickness.
// When the singer's stem itself is given (a multitrack with a vocal track), it is analysed without the centre mask.
import { fft, percentile } from './audio.js';

const SR = 16000, HOP = 160, WIN = 1024, NFFT = 2048, FPSV = SR / HOP;   // 100 frames a second
const F_LO = 75, F_HI = 1000, STEP = 0.1;                               // candidates: 75–1000 Hz in tenths of a semitone
const yieldFrame = () => new Promise(r => setTimeout(r, 0));

export async function analyseVoice(buffer, { isolated = false, lead = false, onProgress = () => {} } = {}) {
  // resampled to 16 kHz by the browser (a proper band-limited resampler)
  const len = Math.max(WIN, Math.ceil(buffer.duration * SR));
  const oc = new OfflineAudioContext(2, len, SR), src = oc.createBufferSource(); src.buffer = buffer; src.connect(oc.destination); src.start();
  const rb = await oc.startRendering(), L = rb.getChannelData(0), R = rb.getChannelData(1);
  const F = Math.floor((len - WIN) / HOP) + 1, half = NFFT / 2, binHz = SR / NFFT;
  const hann = new Float32Array(WIN); for (let i = 0; i < WIN; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / WIN);
  // candidate fundamentals and, for each, where its harmonics fall in the spectrum (up to 4 kHz, at most 10)
  const NC = Math.floor(12 * Math.log2(F_HI / F_LO) / STEP) + 1, cf = new Float32Array(NC);
  const hb = [], hw = [];
  for (let c = 0; c < NC; c++) { const f0 = F_LO * Math.pow(2, c * STEP / 12); cf[c] = f0; const b = [], w = [];
    for (let h = 1; h <= 10 && h * f0 < 4000; h++) { b.push(h * f0 / binHz); w.push(Math.pow(0.84, h - 1)); } hb.push(Float32Array.from(b)); hw.push(Float32Array.from(w)); }
  const K = 5;                                              // candidates kept per frame
  const candC = new Int16Array(F * K).fill(-1), candS = new Float32Array(F * K), harm = new Float32Array(F), eV = new Float32Array(F), ctr = new Float32Array(F);
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT), V = new Float32Array(half), Y = new Float32Array(half), env = new Float32Array(half), sal = new Float32Array(NC);
  const kMax = Math.min(half - 1, Math.ceil(4200 / binHz)), kV0 = Math.floor(150 / binHz), kV1 = Math.ceil(4000 / binHz);
  for (let f = 0; f < F; f++) {
    const o = f * HOP;
    // both channels in one complex transform: left in the real part, right in the imaginary part
    for (let i = 0; i < NFFT; i++) { if (i < WIN) { re[i] = L[o + i] * hann[i]; im[i] = R[o + i] * hann[i]; } else { re[i] = 0; im[i] = 0; } }
    fft(re, im);
    let eAll = 0, eCtr = 0;
    for (let k = 1; k <= kMax; k++) {
      const n = NFFT - k, ar = re[k], ai = im[k], br = re[n], bi = -im[n];
      const lr = 0.5 * (ar + br), li = 0.5 * (ai + bi), rr = 0.5 * (ai - bi), ri = -0.5 * (ar - br);   // the two channels' spectra
      const mr = 0.5 * (lr + rr), mi = 0.5 * (li + ri), sr = 0.5 * (lr - rr), si = 0.5 * (li - ri);
      const M = Math.hypot(mr, mi), S = Math.hypot(sr, si);
      const g = isolated ? 1 : Math.max(0, 1 - 1.5 * S / (M + 1e-9)) ** 2;                               // centre mask
      V[k] = M * g;
      if (k >= kV0 && k <= kV1) { eAll += lr * lr + li * li + rr * rr + ri * ri; eCtr += 2 * V[k] * V[k]; }
    }
    ctr[f] = eAll > 0 ? eCtr / eAll : 0;
    // compressed and whitened: harmonic peaks stand out above the spectral envelope
    for (let k = 1; k <= kMax; k++) Y[k] = Math.sqrt(V[k]);
    { let acc = 0; const W = 12; for (let k = 1; k <= kMax; k++) { acc += Y[k]; if (k > 2 * W) acc -= Y[k - 2 * W]; const c = k - W; if (c >= 1) env[c] = acc / (2 * W); } for (let k = Math.max(1, kMax - W + 1); k <= kMax; k++) env[k] = env[Math.max(1, kMax - W)]; }
    let ySum = 0; for (let k = 1; k <= kMax; k++) { const y = Math.max(0, Y[k] - env[k]); Y[k] = y; if (k * binHz > F_LO) ySum += y; }
    // subharmonic summation
    for (let c = 0; c < NC; c++) { const b = hb[c], w = hw[c]; let s = 0; for (let h = 0; h < b.length; h++) { const x = b[h], i = x | 0, fr = x - i; s += w[h] * (Y[i] * (1 - fr) + Y[i + 1] * fr); } sal[c] = s; }
    // the strongest local maxima
    for (let q = 0; q < K; q++) { let bc = -1, bs = 0; for (let c = 1; c < NC - 1; c++) { const s = sal[c]; if (s > bs && s >= sal[c - 1] && s >= sal[c + 1]) { let taken = false; for (let r = 0; r < q; r++) if (Math.abs(candC[f * K + r] - c) < 6) { taken = true; break; } if (!taken) { bs = s; bc = c; } } }
      if (bc < 0) break; candC[f * K + q] = bc; candS[f * K + q] = bs; }
    harm[f] = ySum > 0 ? candS[f * K] / ySum : 0;
    let ev = 0; const c0 = candC[f * K]; if (c0 >= 0) { const b = hb[c0]; for (let h = 0; h < b.length; h++) { const i = Math.round(b[h]); ev += V[i] * V[i]; } } eV[f] = 10 * Math.log10(ev + 1e-12);
    if (f % 600 === 0) { onProgress(0.9 * f / F); await yieldFrame(); }
  }
  // salience relative to this recording, and the energy floor
  const sMax = percentile(Array.from(candS.filter((_, i) => i % K === 0)), 0.92) + 1e-9, hMax = percentile(Array.from(harm), 0.92) + 1e-9;
  const eLo = percentile(Array.from(eV), 0.25), eHi = percentile(Array.from(eV), 0.97);
  const voicedScore = new Float32Array(F);
  for (let f = 0; f < F; f++) { const e = (eV[f] - eLo) / (eHi - eLo + 1e-9);
    voicedScore[f] = Math.min(1.4, candS[f * K] / sMax) * 0.45 + Math.min(1.4, harm[f] / hMax) * 0.35 + Math.max(0, Math.min(1, e)) * 0.2 + (isolated ? 0.08 : Math.min(0.1, (ctr[f] - 0.3) * 0.4)); }
  // a continuous path through the candidates (Viterbi), with an unvoiced state
  const NS = K + 1, cost = new Float32Array(F * NS), back = new Int8Array(F * NS), JUMP = 0.22, SW = 0.9, THR = 0.5;
  for (let f = 0; f < F; f++) {
    for (let s = 0; s < NS; s++) {
      const c = s < K ? candC[f * K + s] : -2; if (c === -1) { cost[f * NS + s] = 1e9; continue; }
      const local = s < K ? -(candS[f * K + s] / sMax) * (voicedScore[f] / Math.max(0.2, Math.min(1.4, candS[f * K] / sMax))) : -THR;
      if (f === 0) { cost[s] = local; back[s] = -1; continue; }
      let best = 1e18, bi = 0;
      for (let p = 0; p < NS; p++) { const pc = cost[(f - 1) * NS + p]; if (pc >= 1e9) continue; const cpp = p < K ? candC[(f - 1) * K + p] : -2;
        let tr = 0; if (c >= 0 && cpp >= 0) { const d = Math.abs(c - cpp) * STEP; tr = JUMP * Math.min(d, 14) + (d > 7 ? 1.2 : 0); } else if ((c >= 0) !== (cpp >= 0)) tr = SW;
        if (pc + tr < best) { best = pc + tr; bi = p; } }
      cost[f * NS + s] = best + local; back[f * NS + s] = bi;
    }
    // keep the numbers small
    if (f % 2000 === 1999) { let m = 1e18; for (let s = 0; s < NS; s++) m = Math.min(m, cost[f * NS + s]); for (let s = 0; s < NS; s++) cost[f * NS + s] -= m; }
  }
  const midi = new Float32Array(F), voiced = new Uint8Array(F);
  { let s = 0, b = 1e18; for (let q = 0; q < NS; q++) if (cost[(F - 1) * NS + q] < b) { b = cost[(F - 1) * NS + q]; s = q; }
    for (let f = F - 1; f >= 0; f--) { const c = s < K ? candC[f * K + s] : -1; if (c >= 0) { voiced[f] = 1; midi[f] = 69 + 12 * Math.log2(cf[c] / 440); } s = back[f * NS + s]; if (s < 0) s = K; } }
  // refine: parabolic peak interpolation is unnecessary at 0.1 semitone; a 5-frame median removes single-frame slips
  { const m = Float32Array.from(midi); for (let f = 2; f < F - 2; f++) if (voiced[f]) { const w = []; for (let d = -2; d <= 2; d++) if (voiced[f + d]) w.push(midi[f + d]); w.sort((a, b) => a - b); m[f] = w[w.length >> 1]; } midi.set(m); }
  // bridge consonants (≤ 90 ms, pitch close on both sides); drop fragments under 90 ms
  for (let f = 1; f < F; f++) if (!voiced[f] && voiced[f - 1]) { let g = f; while (g < F && !voiced[g]) g++; if (g < F && g - f <= 9 && Math.abs(midi[g] - midi[f - 1]) < 4) for (let x = f; x < g; x++) { const a = (x - f + 1) / (g - f + 1); voiced[x] = 1; midi[x] = midi[f - 1] + (midi[g] - midi[f - 1]) * a; eV[x] = Math.min(eV[f - 1], eV[g]) - 3; } f = g; }
  for (let f = 0; f < F; f++) if (voiced[f]) { let g = f; while (g < F && voiced[g]) g++; if (g - f < 9) for (let x = f; x < g; x++) voiced[x] = 0; f = g; }
  // is it a voice? A singer's pitch is never still — it glides into notes, wavers, carries vibrato — while a keyboard,
  // a fretted string or a synth holds each note at one pitch and steps to the next. A phrase whose pitch moves by
  // small amounts in fewer than a fifth of its frames is an instrument's line, not a voice: it is not drawn
  let kept = 0;
  for (let f = 0; f < F; f++) if (voiced[f]) { let g = f; while (g < F && voiced[g]) g++;
    let mv = 0; for (let x = f + 1; x < g; x++) { const d = Math.abs(midi[x] - midi[x - 1]); if (d >= 0.05 && d < 1.2) mv++; }
    if (!lead && mv / Math.max(1, g - f - 1) < 0.18) for (let x = f; x < g; x++) voiced[x] = 0; else kept += g - f;
    f = g; }
  // within a sung phrase the line runs on through the consonants and short gaps between syllables (up to 250 ms,
  // and not across a big leap): it breaks only where the singer breathes. Bridged frames are drawn thin
  const bridged = new Uint8Array(F);
  for (let f = 1; f < F; f++) if (!voiced[f] && voiced[f - 1]) { let g = f; while (g < F && !voiced[g]) g++;
    if (g < F && g - f <= 25 && Math.abs(midi[g] - midi[f - 1]) < 7) for (let x = f; x < g; x++) { const a = (x - f + 1) / (g - f + 1), e = a * a * (3 - 2 * a); voiced[x] = 1; bridged[x] = 1; midi[x] = midi[f - 1] + (midi[g] - midi[f - 1]) * e; }
    f = g; }
  // breath → thickness: the voice's harmonic loudness over the voiced frames, smoothed over 40 ms
  const vE = []; for (let f = 0; f < F; f++) if (voiced[f] && !bridged[f]) vE.push(eV[f]);
  const a0 = vE.length ? percentile(vE, 0.05) : 0, a1 = vE.length ? percentile(vE, 0.98) : 1, amp = new Float32Array(F);
  for (let f = 0; f < F; f++) amp[f] = voiced[f] ? (bridged[f] ? 0 : Math.max(0, Math.min(1, (eV[f] - a0) / (a1 - a0 + 1e-9)))) : 0;
  { const a = Float32Array.from(amp); for (let f = 2; f < F - 2; f++) if (voiced[f]) { let s = 0, n = 0; for (let d = -2; d <= 2; d++) if (voiced[f + d]) { s += a[f + d]; n++; } amp[f] = s / n; } }
  if (lead) {   // an instrument's melody breathes too: the line breaks at each dip of its loudness (a phrase ending, a
    // breath, a re-articulation after a long note) and leaves out stretches where it has died away to nothing
    const sm = new Float32Array(F); for (let f = 0; f < F; f++) { let s = 0, n = 0; for (let d = -4; d <= 4; d++) { const x = f + d; if (x >= 0 && x < F && voiced[x]) { s += amp[x]; n++; } } sm[f] = n ? s / n : 0; }
    let last = -1e9; const cut = [];
    for (let f = 8; f < F - 8; f++) if (voiced[f] && sm[f] < 0.3 && sm[f] <= sm[f - 1] && sm[f] < sm[f + 1]) {
      let lo = 1, hi = 1; for (let d = 1; d <= 60; d++) { if (f - d >= 0) lo = Math.max(lo === 1 ? 0 : lo, sm[f - d]); if (f + d < F) hi = Math.max(hi === 1 ? 0 : hi, sm[f + d]); }
      if (Math.min(lo, hi) - sm[f] > 0.25 && f - last > 45) { cut.push(f); last = f; } }
    for (const f of cut) for (let x = Math.max(0, f - 6); x <= Math.min(F - 1, f + 6); x++) voiced[x] = 0;
    for (let f = 0; f < F; f++) if (voiced[f] && amp[f] < 0.06) { let g = f; while (g < F && voiced[g] && amp[g] < 0.06) g++; if (g - f >= 10) for (let x = f; x < g; x++) voiced[x] = 0; f = g; }
    for (let f = 0; f < F; f++) if (voiced[f]) { let g = f; while (g < F && voiced[g]) g++; if (g - f < 20) for (let x = f; x < g; x++) voiced[x] = 0; f = g; }   // no scraps under 0.2 s
  }
  const phrases = []; for (let f = 0; f < F; f++) if (voiced[f]) { let g = f; while (g < F && voiced[g]) g++; phrases.push({ i0: f, i1: g - 1 }); f = g; }
  const vm = []; for (let f = 0; f < F; f++) if (voiced[f]) vm.push(midi[f]);
  const lo = vm.length ? percentile(vm, 0.04) : 48, hi = vm.length ? percentile(vm, 0.97) : 72;
  // is there a singer at all? enough voiced time, and (in a full mix) voiced frames that sit in the centre
  let loudF = 0; for (let f = 0; f < F; f++) if (eV[f] > eLo + 3) loudF++;
  const frac = vm.length / Math.max(1, loudF), cm = []; for (let f = 0; f < F; f++) if (voiced[f]) cm.push(ctr[f]);
  const ctrMed = cm.length ? percentile(cm, 0.5) : 0;
  onProgress(1);
  return { fps: FPSV, n: F, midi, amp, voiced, phrases, lo, hi: Math.max(hi, lo + 5), frac, ctrMed, present: lead ? kept / FPSV >= Math.min(6, 0.05 * buffer.duration) && phrases.length >= 1 : phrases.length >= 6 && kept / FPSV >= Math.min(8, 0.06 * buffer.duration) && (isolated || ctrMed > 0.3) };
}

// a vocal stem among the user's stems, by its name
export const VOCAL_NAME = /人声|主唱|和声|歌声|vocal|vox|voice|sing|lead\s*v/i;
