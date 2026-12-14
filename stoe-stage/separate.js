// 自动分轨 — one recording split into a band's stems, so an imported song drives the instrument bodies too.
//
// Signal processing only, no learned model: it is fast, runs on any device, and is good enough to drive the bodies
// (each body follows its stem's loudness, attacks and pitch), not to listen to on its own.
//   1. Harmonic / percussive split (Fitzgerald 2010): in the spectrogram a sustained note is a horizontal line and a
//      drum hit a vertical one, so a median across time keeps the notes and a median across frequency keeps the hits.
//      Soft masks (Wiener, power 2) share every bin between the two.
//   2. Bass: the harmonic part below ~180 Hz.
//   3. Voice: only when 人声之线 found a singer (voice.js). Its pitch line says where the voice's harmonics are in every
//      frame; the harmonic part near those harmonics, in the singing band, is the voice. In a stereo mix the centre
//      of the image (mid with the side removed, per bin) weighs it further, since a lead voice is mixed in the middle.
//      No singer found, no voice stem: a centred lead instrument is not taken for one.
//   4. Everything left is the rest of the band.
// The masks add up to one in every bin, so the stems sum back to the recording; they are mono (the mid channel)
// and each gets a stage position measured from how its mask shares the left and right channels.
import { fft, yieldFrame } from './audio.js';

const SR = 22050, N = 2048, HOP = 512, HALF = N / 2 + 1, MT = 9, MF = 9;   // medians over 9 frames (0.21 s) and 9 bins (97 Hz)

function med9(a) {   // median of 9 by a sorting network (Paeth); sorts the scratch array in place
  const s = (i, j) => { if (a[i] > a[j]) { const t = a[i]; a[i] = a[j]; a[j] = t; } };
  s(1, 2); s(4, 5); s(7, 8); s(0, 1); s(3, 4); s(6, 7); s(1, 2); s(4, 5); s(7, 8); s(0, 3); s(5, 8); s(4, 7);
  s(3, 6); s(1, 4); s(2, 5); s(4, 7); s(4, 2); s(6, 4); s(4, 2);
  return a[4];
}

export async function separate(buffer, { voice = null, onProgress = () => {} } = {}) {
  const len = Math.ceil(buffer.duration * SR) + N;
  const oc = new OfflineAudioContext(2, len, SR), src = oc.createBufferSource(); src.buffer = buffer; src.connect(oc.destination); src.start();
  const rb = await oc.startRendering(), L = rb.getChannelData(0), R = buffer.numberOfChannels > 1 ? rb.getChannelData(1) : L;
  const F = Math.floor((len - N) / HOP) + 1, binHz = SR / N;
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const norm = 1 / 1.5;                                     // Hann analysis × Hann synthesis at a quarter-window hop
  // per-bin weights: the bass band, the singing band
  const low = new Float32Array(HALF), band = new Float32Array(HALF);
  for (let k = 0; k < HALF; k++) { const f = k * binHz;
    low[k] = f < 120 ? 1 : f > 240 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * (f - 120) / 120);
    band[k] = f < 150 ? 0 : f < 300 ? 0.5 - 0.5 * Math.cos(Math.PI * (f - 150) / 150) : f < 7000 ? 1 : f < 10000 ? 0.5 + 0.5 * Math.cos(Math.PI * (f - 7000) / 3000) : 0; }
  // is there a stereo image at all?
  let eM = 0, eS = 0; for (let i = 0; i < L.length; i += 7) { const m = L[i] + R[i], s = L[i] - R[i]; eM += m * m; eS += s * s; }
  const stereo = eS > 0.004 * eM, V = voice && voice.present ? voice : null;
  const comb = new Float32Array(HALF);
  const combAt = f => {   // the singer's harmonics at frame f: a triangle around each, 3 % of its frequency wide (≥ 1.5 bins)
    comb.fill(0); if (!V) return false;
    const fv = Math.round(((f * HOP + N / 2) / SR) * V.fps - 512 / 160);
    if (fv < 0 || fv >= V.n || !V.voiced[fv]) return false;
    const f0 = 440 * Math.pow(2, (V.midi[fv] - 69) / 12);
    for (let h = 1; h * f0 < 8000; h++) { const c = h * f0 / binHz, w = Math.max(1.5, 0.03 * c);
      for (let k = Math.max(0, Math.floor(c - w)); k <= Math.min(HALF - 1, Math.ceil(c + w)); k++) comb[k] = Math.max(comb[k], 1 - Math.abs(k - c) / w); }
    return true;
  };
  // a ring of spectra: frame f is masked once frames f+4 are known (the time median looks 4 frames each way)
  const RING = MT, H2 = MT >> 1;
  const rRe = [], rIm = [], rMag = [];
  for (let j = 0; j < RING; j++) { rRe.push(new Float32Array(N)); rIm.push(new Float32Array(N)); rMag.push(new Float32Array(HALF)); }
  const NS = 4, out = []; for (let s = 0; s < NS; s++) out.push(new Float32Array(len));
  const eL = new Float64Array(NS), eR = new Float64Array(NS), eAll = new Float64Array(NS);
  const sc = new Float32Array(9), hMed = new Float32Array(HALF), pMed = new Float32Array(HALF);
  const mk = []; for (let s = 0; s < NS; s++) mk.push(new Float32Array(HALF));
  const oRe = new Float32Array(N), oIm = new Float32Array(N);
  const analyseFrame = f => {   // one complex transform carries both channels (left real, right imaginary)
    const j = f % RING, re = rRe[j], im = rIm[j], mg = rMag[j];
    if (f >= F) { re.fill(0); im.fill(0); mg.fill(0); return; }
    const o = f * HOP;
    for (let i = 0; i < N; i++) { re[i] = L[o + i] * win[i]; im[i] = R[o + i] * win[i]; }
    fft(re, im);
    for (let k = 0; k < HALF; k++) { const n = (N - k) % N;   // mid = (left + right) / 2, unpacked from the shared transform
      mg[k] = 0.25 * Math.hypot(re[k] + re[n] + im[k] + im[n], im[k] - im[n] - re[k] + re[n]); }
  };
  for (let f = 0; f < H2; f++) analyseFrame(f);
  for (let f = 0; f < F; f++) {
    analyseFrame(f + H2);
    const j = f % RING, re = rRe[j], im = rIm[j], mg = rMag[j];
    // harmonic: median of this bin over the neighbouring frames; percussive: median over the neighbouring bins
    for (let k = 0; k < HALF; k++) {
      for (let d = -H2; d <= H2; d++) { const ff = f + d; sc[d + H2] = ff < 0 ? 0 : rMag[ff % RING][k]; }
      hMed[k] = med9(sc);
      for (let d = -4; d <= 4; d++) { const kk = k + d; sc[d + 4] = kk < 0 || kk >= HALF ? 0 : mg[kk]; }
      pMed[k] = med9(sc);
    }
    const sing = combAt(f);
    for (let k = 0; k < HALF; k++) {
      const h = hMed[k] * hMed[k], p = pMed[k] * pMed[k], t = h + p + 1e-12, ph = h / t, pp = p / t;
      // the two channels' spectra at bin k, unpacked
      const n = (N - k) % N, lr = 0.5 * (re[k] + re[n]), li = 0.5 * (im[k] - im[n]), rr = 0.5 * (im[k] + im[n]), ri = -0.5 * (re[k] - re[n]);
      let v = 0;
      if (sing && comb[k] > 0) { v = comb[k] * band[k];
        if (stereo) { const M = Math.hypot(lr + rr, li + ri), S = Math.hypot(lr - rr, li - ri); const g = Math.max(0, 1 - 1.5 * S / (M + 1e-9)); v *= 0.4 + 0.6 * g * g; } }
      mk[0][k] = ph * (1 - low[k]) * v;        // voice
      mk[1][k] = pp;                            // drums
      mk[2][k] = ph * low[k];                   // bass
      mk[3][k] = ph * (1 - low[k]) * (1 - v);   // the rest
      const el = lr * lr + li * li, er = rr * rr + ri * ri;
      for (let s = 0; s < NS; s++) { const m2 = mk[s][k] * mk[s][k]; eL[s] += m2 * el; eR[s] += m2 * er; }
    }
    // each stem: the masked mid spectrum back to time (Hermitian, so one inverse transform per stem)
    const o = f * HOP;
    for (let s = 0; s < NS; s++) {
      const m = mk[s];
      for (let k = 0; k < HALF; k++) { const n = (N - k) % N;
        const xr = 0.25 * (re[k] + re[n] + im[k] + im[n]) * m[k], xi = 0.25 * (im[k] - im[n] - re[k] + re[n]) * m[k];
        oRe[k] = xr; oIm[k] = -xi; if (k > 0 && k < N / 2) { oRe[N - k] = xr; oIm[N - k] = xi; } }
      fft(oRe, oIm);                             // inverse by conjugation: ifft(X) = conj(fft(conj X)) / N
      const y = out[s];
      for (let i = 0; i < N; i++) y[o + i] += oRe[i] / N * win[i] * norm;
    }
    if (f % 256 === 255) { onProgress(f / F, '自动分轨'); await yieldFrame(); }
  }
  // stems as audio buffers; a stem with almost nothing in it is left out
  for (let s = 0; s < NS; s++) { const y = out[s]; let e = 0; for (let i = 0; i < y.length; i += 3) e += y[i] * y[i]; eAll[s] = e; }
  const tot = eAll.reduce((a, b) => a + b, 0) + 1e-12;
  const DEF = [
    { name: '人声（分离）', role: 'vocals' }, { name: '鼓组（分离）', role: 'drums' },
    { name: '贝斯（分离）', role: 'bass' }, { name: '其他乐器（分离）', role: 'other' }];
  const nLen = Math.round(buffer.duration * SR), stems = [];
  for (let s = 0; s < NS; s++) {
    if (eAll[s] / tot < (s === 0 ? 0.03 : 0.012)) continue;
    if (s === 0 && !V) continue;
    const b = new AudioBuffer({ numberOfChannels: 1, length: nLen, sampleRate: SR }); b.copyToChannel(out[s].subarray(0, nLen), 0);
    const pan = eL[s] + eR[s] > 1e-12 ? Math.max(-1, Math.min(1, (eR[s] - eL[s]) / (eR[s] + eL[s]))) : 0;
    stems.push({ ...DEF[s], pan, panSource: '分离时测量', buffer: b, share: eAll[s] / tot });
  }
  onProgress(1, '自动分轨');
  return { stems, stereo };
}
