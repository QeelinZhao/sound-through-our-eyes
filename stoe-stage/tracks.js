// STOE · band multitrack input. Every stem (drums, bass, keys, vocals …) is given the physical body of its
// instrument family (Hornbostel–Sachs) and drives that body with its own signal:
//   membranophones → circular membrane (Bessel modes) · timpani → air-loaded head (Python core)
//   idiophones (cymbals) → shallow-shell plate with quadratic + cubic coupling (Python core)
//   chordophones (bass, guitar, keys, strings) → a row of stiff strings, one per semitone, each with its partials
//   aerophones and the voice → a closed–open air column (vocal tract L = 0.17 m; winds tuned to the stem's note)
// The mix still drives the central stage membrane; the stems drive the bodies around it.
import { FPS, MEMBRANE, buildModes, fohCoefficients, yieldFrame, fft, percentile, pickStrikes, tuneTimpani,
  pitchClassEnergy, simTimpani, simCymbal, biquad } from './audio.js';

const SRM = 12000;                          // modal rate, same as the stage membrane
const C_AIR = 343;
export const hz = m => 440 * Math.pow(2, (m - 69) / 12);
const NOTE = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const noteName = m => `${NOTE[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
export const midiOf = f => 69 + 12 * Math.log2(f / 440);

// role → family, body and the body's parameters
export const ROLES = {
  drums:   { name: '鼓组', family: '膜鸣乐器', hs: '211', body: 'drum', bodyName: '膜面波前（鼓即舞台膜）' },
  timpani: { name: '定音鼓', family: '膜鸣乐器', hs: '211.11', body: 'timpani', bodyName: '膜下鼓皮（空气载荷）' },
  cymbals: { name: '镲片', family: '体鸣乐器', hs: '111.142', body: 'cymbal', bodyName: '镲片外环（浅壳，非线性）' },
  bass:    { name: '贝斯', family: '弦鸣乐器', hs: '321.322', body: 'harp', bodyName: '跨膜弦列', lo: 28, hi: 55, B: 2e-4, H: 6, Q: 260 },
  guitar:  { name: '吉他', family: '弦鸣乐器', hs: '321.322', body: 'harp', bodyName: '跨膜弦列', lo: 40, hi: 76, B: 6e-5, H: 6, Q: 320 },
  keys:    { name: '键盘', family: '弦鸣乐器（击弦）', hs: '314.122', body: 'harp', bodyName: '跨膜弦列', lo: 36, hi: 84, B: 3e-4, H: 6, Q: 400 },
  strings: { name: '弦乐', family: '弦鸣乐器（擦弦）', hs: '321.322', body: 'harp', bodyName: '跨膜弦列', lo: 43, hi: 88, B: 1e-5, H: 6, Q: 300 },
  vocals:  { name: '人声', family: '人声（气鸣式共鸣）', hs: '—', body: 'tube', bodyName: '声道气环（闭–开）', vocal: true },
  winds:   { name: '管乐 / 主旋律', family: '气鸣乐器', hs: '42', body: 'tube', bodyName: '气环（闭–开空气柱）' },
  other:   { name: '其他', family: '未分类（按弦列处理）', hs: '—', body: 'harp', bodyName: '跨膜弦列', lo: 36, hi: 84, B: 1e-4, H: 6, Q: 300 },
};
export const ROLE_ORDER = ['drums', 'timpani', 'cymbals', 'bass', 'guitar', 'keys', 'strings', 'vocals', 'winds', 'other'];

// filename → role (Chinese and English stem names)
export function guessRole(name) {
  const s = name.toLowerCase();
  const rules = [
    ['timpani', /timp|定音/],
    ['drums', /bass ?drum|kick|\bbd\b|底鼓|大鼓/],
    ['cymbals', /cymbal|hi-?hat|\bhh\b|ride|crash|splash|china|overhead|\boh\b|镲|钹|踩镲/],
    ['drums', /snare|\bsd\b|tom|drum|perc|conga|bongo|cajon|鼓|打击/],
    ['bass', /bass|贝斯|低音/],
    ['vocals', /vocal|vox|voice|sing|choir|lyric|人声|主唱|和声|演唱|歌/],
    ['winds', /sax|flute|trumpet|horn|brass|wind|clarinet|oboe|bassoon|trombone|tuba|lead|melody|萨克斯|长笛|小号|圆号|号|笛|管|旋律/],
    ['guitar', /guitar|gtr|吉他/],
    ['strings', /string|violin|viola|cello|contrabass|orch|弦乐|小提琴|中提琴|大提琴/],
    ['keys', /piano|keys?\b|keyboard|synth|pad|organ|rhodes|wurli|chord|钢琴|键盘|合成|风琴|和弦/],
  ];
  for (const [role, re] of rules) if (re.test(s)) return role;
  return 'other';
}

// sum the stems into the playback mix; a mono stem is placed by its pan (equal-power), stereo stems keep their image
export function mixStems(stems, sr) {
  const len = Math.max(...stems.map(s => s.buffer.length));
  const mix = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: sr });
  const L = mix.getChannelData(0), R = mix.getChannelData(1);
  for (const s of stems) {
    const b = s.buffer, a = b.getChannelData(0), c = b.numberOfChannels > 1 ? b.getChannelData(1) : null;
    if (c) { for (let i = 0; i < b.length; i++) { L[i] += a[i]; R[i] += c[i]; } }
    else { const th = (Math.max(-1, Math.min(1, s.pan ?? 0)) + 1) * Math.PI / 4, gl = Math.cos(th), gr = Math.sin(th);
      for (let i = 0; i < b.length; i++) { L[i] += gl * a[i]; R[i] += gr * a[i]; } }
  }
  let pk = 0; for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
  if (pk > 0.98) { const g = 0.98 / pk; for (let i = 0; i < len; i++) { L[i] *= g; R[i] *= g; } }
  return mix;
}

// measured stereo position of a stem: energy-weighted (R² − L²)/(R² + L²)
export function measurePan(buffer) {
  if (buffer.numberOfChannels < 2) return 0;
  const a = buffer.getChannelData(0), b = buffer.getChannelData(1); let l = 0, r = 0;
  for (let i = 0; i < buffer.length; i += 4) { l += a[i] * a[i]; r += b[i] * b[i]; }
  return l + r > 1e-12 ? (r - l) / (r + l) : 0;
}

// ---------------------------------------------------------------- generic modal bank (exact first-order hold)
// modes: [{w, g, kap}] → per-frame RMS amplitude (√2·rms, i.e. the amplitude of a steady sinusoid) and energy
async function runModes(sig, rate, modes, F) {
  const K = modes.length, amp = new Float32Array(F * K), energy = new Float32Array(F * K), hop = rate / FPS, h = 1 / rate;
  for (let k = 0; k < K; k++) {
    const { w, g, kap } = modes[k], { Phi, w_n, w_n1 } = fohCoefficients(w, g, h);
    let q = 0, v = 0, sPrev = 0, acc = 0, accE = 0, cnt = 0, f = 0;
    for (let n = 0; n < sig.length; n++) {
      const s = sig[n] * kap;
      const nq = Phi[0] * q + Phi[1] * v + w_n[0] * sPrev + w_n1[0] * s, nv = Phi[2] * q + Phi[3] * v + w_n[1] * sPrev + w_n1[1] * s;
      q = nq; v = nv; sPrev = s; acc += q * q; accE += 0.5 * (v * v + w * w * q * q); cnt++;
      if (cnt >= hop && f < F) { amp[f * K + k] = Math.sqrt(2 * acc / cnt); energy[f * K + k] = accE / cnt; acc = accE = cnt = 0; f++; }
    }
    if (k % 24 === 23) await yieldFrame();
  }
  return { amp, energy };
}
// halve the rate: 4th-order Butterworth low-pass at 0.4 of the new rate, then drop every other sample
function decimate2(x, rateIn) {
  const fc = 0.2 * rateIn, a = biquad('lp', fc, 0.5412, rateIn), b = biquad('lp', fc, 1.3066, rateIn);
  const y = new Float32Array(Math.floor(x.length / 2));
  for (let n = 0; n < x.length; n++) { const v = b(a(x[n])); if (!(n & 1) && (n >> 1) < y.length) y[n >> 1] = v; }
  return y;
}

// ---------------------------------------------------------------- bodies
// circular membrane (drum kit): the stem is a pressure patch on a head tuned to the stem's strongest low note
async function simDrum(sig, s, F) {
  const lp = biquad('lp', 260, 0.707, SRM), low = sig.map(v => lp(v));
  const { noteE } = pitchClassEnergy(low, SRM, 28, 55);
  let best = 33; for (let m = 28; m <= 55; m++) if (noteE[m] > noteE[best]) best = m;
  const P = { ...MEMBRANE, f01: hz(best), Q: 10, R: 0.2 };
  // the drive patch is on the x axis, so sin-branch modes have κ = 0 and never move: keep the 20 lowest that do
  const modes = buildModes(P).filter(m => m.kappa !== 0).slice(0, 20);
  const { amp, energy } = await runModes(sig, SRM, modes.map(m => ({ w: m.omega, g: m.gamma, kap: m.kappa * s })), F);
  const out = modes.map(m => ({ m: m.m, n: m.n, orient: m.orient, f: m.f, gamma: m.gamma, Q: P.Q, kappa: m.kappa, ratio: m.ratio,
    radial: m.radial.map(v => v * m.amp), radialMax: m.radialMax * m.amp }));
  const K = out.length, total = new Float32Array(F); let dispMax = 1e-30;
  for (let f = 0; f < F; f++) { let t = 0; for (let k = 0; k < K; k++) t += amp[f * K + k] * out[k].radialMax; total[f] = t; dispMax = Math.max(dispMax, t); }
  return { kind: 'drum', model: { modes: out, R: P.R, f01: P.f01, Q: P.Q }, f0: P.f01, note: best, amp, energy, total, dispMax, K };
}

// row of stiff strings, one per semitone: f_n = n·f₁·√(1 + B n²), driven at 0.13 of the length.
// Displayed amplitude is resonance-normalised (q·ω²/Q): a string driven exactly at a partial shows the drive
// amplitude times sin(nπx₀), so low and high strings are comparable (raw displacement would favour the bass by Q/ω²).
async function simHarp(sig, s, F, def) {
  const H = def.H, x0 = 0.13, fTopMax = 0.4 * SRM;
  const notes = []; for (let m = def.lo; m <= def.hi; m++) notes.push(m);
  const S = notes.length, rates = [SRM, SRM / 2, SRM / 4, SRM / 8];
  const strings = notes.map((note, si) => {
    const f1 = hz(note), partials = [];
    for (let n = 1; n <= H; n++) { const fn = n * f1 * Math.sqrt(1 + def.B * n * n); if (fn > fTopMax) break;
      partials.push({ n, f: fn, Q: def.Q / (1 + 0.25 * (n - 1)), wgt: Math.sin(n * Math.PI * x0) }); }
    const top = partials[partials.length - 1].f; let rate = SRM; for (const r of rates) if (top < 0.4 * r) rate = r;
    return { note, f1, partials, rate, si };
  });
  const amp = new Float32Array(F * S * H);
  let sigR = sig;
  for (const rate of rates) {
    if (rate !== SRM) sigR = decimate2(sigR, rate * 2);
    const group = strings.filter(st => st.rate === rate); if (!group.length) continue;
    const modes = [], where = [];
    for (const st of group) for (const p of st.partials) { const w = 2 * Math.PI * p.f; modes.push({ w, g: w / p.Q, kap: s * p.wgt * w * w / p.Q }); where.push(st.si * H + p.n - 1); }
    const r = await runModes(sigR, rate, modes, F), K = modes.length;
    for (let f = 0; f < F; f++) for (let k = 0; k < K; k++) amp[f * S * H + where[k]] = r.amp[f * K + k];
  }
  // per string: peak excursion bound Σ_n |a_n| and energy-like Σ a_n²
  const strAmp = new Float32Array(F * S), total = new Float32Array(F), dom = new Int16Array(F); let dispMax = 1e-30;
  for (let f = 0; f < F; f++) { let t = 0, best = -1, bv = 0;
    for (let si = 0; si < S; si++) { let a = 0; for (let n = 0; n < H; n++) a += amp[(f * S + si) * H + n]; strAmp[f * S + si] = a; t += a; if (a > bv) { bv = a; best = si; } dispMax = Math.max(dispMax, a); }
    total[f] = t; dom[f] = best; }
  return { kind: 'harp', model: { notes, strings: strings.map(st => ({ note: st.note, f1: st.f1, partials: st.partials.map(p => ({ n: p.n, f: p.f, Q: p.Q })), rate: st.rate })), H, x0, B: def.B, Q: def.Q },
    S, H, amp, strAmp, total, dom, dispMax, K: S * H };
}

// closed–open air column (closed end x = 0, open end x = L): f_n = (2n − 1)·c / 4L_eff, pressure cos((2n−1)πx/2L).
// The stem is a pressure source at the closed end (the glottis / the reed), where every mode has φ = 1.
async function simTube(sig, s, F, def) {
  let Leff, f1, Qf, note = null, a = 0.015;
  if (def.vocal) { Leff = 0.17 + 0.6 * a; f1 = C_AIR / (4 * Leff); Qf = f => f / 80; }        // formant bandwidth ≈ 80 Hz
  else {
    const { noteE } = pitchClassEnergy(sig, SRM, 48, 96);
    let best = 69; for (let m = 48; m <= 96; m++) if (noteE[m] > noteE[best]) best = m;
    note = best; f1 = hz(best); Leff = C_AIR / (4 * f1); a = Math.min(0.012, 0.08 * Leff); Qf = () => 30;
  }
  const modes = [];
  for (let n = 1; n <= 8; n++) { const f = (2 * n - 1) * f1; if (f > 0.4 * SRM) break; modes.push({ n, f, Q: Qf(f) }); }
  const { amp, energy } = await runModes(sig, SRM, modes.map(m => { const w = 2 * Math.PI * m.f; return { w, g: w / m.Q, kap: s * w * w / m.Q }; }), F);
  const K = modes.length, total = new Float32Array(F); let dispMax = 1e-30;
  for (let f = 0; f < F; f++) { let t = 0; for (let k = 0; k < K; k++) t += amp[f * K + k]; total[f] = t; dispMax = Math.max(dispMax, t); }
  return { kind: 'tube', model: { L: Leff - 0.6 * a, Leff, radius: a, f1, modes, vocal: !!def.vocal }, f0: f1, note, amp, energy, total, dispMax, K };
}

// ---------------------------------------------------------------- per-stem features
async function stemFeatures(sig, F) {
  const NF = 512, half = NF / 2, hop = SRM / FPS, hann = new Float32Array(NF);
  for (let i = 0; i < NF; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NF);
  const re = new Float32Array(NF), im = new Float32Array(NF), prev = new Float32Array(half);
  const rmsDb = new Float32Array(F), flux = new Float32Array(F), hiFlux = new Float32Array(F), energy = new Float32Array(F);
  let pk = 0; for (let i = 0; i < sig.length; i++) pk = Math.max(pk, Math.abs(sig[i]));
  const gn = pk > 0 ? 1 / pk : 1, binHz = SRM / NF;
  for (let f = 0; f < F; f++) {
    const c = Math.round(f * hop + hop / 2);
    for (let i = 0; i < NF; i++) { const k = c - half + i; re[i] = (k >= 0 && k < sig.length ? sig[k] : 0) * hann[i] * gn; im[i] = 0; }
    fft(re, im);
    let fl = 0, hf = 0;
    for (let k = 1; k < half; k++) { const lg = Math.log(1 + 100 * Math.hypot(re[k], im[k])), d = Math.max(0, lg - prev[k]); prev[k] = lg; fl += d; if (k * binHz > 3000) hf += d; }
    flux[f] = fl; hiFlux[f] = hf;
    let sq = 0; const a0 = Math.floor(f * hop), a1 = Math.min(sig.length, Math.floor((f + 1) * hop));
    for (let i = a0; i < a1; i++) sq += sig[i] * sig[i];
    energy[f] = sq / Math.max(1, a1 - a0); rmsDb[f] = 10 * Math.log10(energy[f] + 1e-12);
    if (f % 600 === 0) await yieldFrame();
  }
  // loudness relative to the stem itself: a 40 dB window under its own 99th percentile
  const top = percentile(rmsDb, 0.99), loud = rmsDb.map(v => Math.min(1, Math.max(0, (v - (top - 40)) / 40)));
  return { rmsDb, loud, flux, hiFlux, energy };
}

// strike strength from the stem's own energy just after the onset (relative to its loudest hits), not from the
// normalised flux: otherwise a hi-hat tick would hit the cymbal as hard as a crash
function strengthByEnergy(strikes, energy) {
  const F = energy.length;
  const E = strikes.map(o => { const f = Math.round(o.t * FPS); let m = 0; for (let g = f; g < Math.min(F, f + 4); g++) m = Math.max(m, energy[g]); return m; });
  // and the energy has to rise: the mean over the 100 ms before must be clearly lower
  const rise = strikes.map((o, i) => { const f = Math.round(o.t * FPS); let s = 0, n = 0; for (let g = Math.max(0, f - 7); g < f - 1; g++) { s += energy[g]; n++; } return n ? E[i] / (s / n + 1e-12) : 9; });
  const ref = [...E].sort((a, b) => a - b)[Math.floor(0.95 * (E.length - 1))] || 1e-12;
  // an onset needs real energy behind it: a flicker in a near-silent drone is not a hit
  return strikes.map((o, i) => ({ t: o.t, s: Math.min(1, Math.sqrt(E[i] / ref)), r: rise[i] })).filter(o => o.s >= 0.14 && o.r > 1.3).map(({ t, s }) => ({ t, s }));
}

// the shell integration runs in a module worker when possible (it is the slowest body), else here
let worker = null, workerFailed = false, jobId = 0;
function cymbalInWorker(C, strikes, F) {
  if (!workerFailed) {
    try { worker ||= new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' }); }
    catch { workerFailed = true; }
  }
  if (workerFailed) return simCymbal(C, strikes, F);
  const id = ++jobId;
  return new Promise((res, rej) => {
    const onMsg = e => { if (e.data.id !== id) return; cleanup(); e.data.ok ? res({ ...e.data.r, model: C }) : rej(new Error(e.data.err)); };
    const onErr = () => { cleanup(); workerFailed = true; worker = null; simCymbal(C, strikes, F).then(res, rej); };
    const cleanup = () => { worker?.removeEventListener('message', onMsg); worker?.removeEventListener('error', onErr); };
    worker.addEventListener('message', onMsg); worker.addEventListener('error', onErr);
    worker.postMessage({ C, strikes, F, id });
  });
}

async function resample12k(buffer, dur) {
  const off = new OfflineAudioContext(1, Math.ceil(dur * SRM), SRM);
  const src = off.createBufferSource(); src.buffer = buffer; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);     // 2 → 1 channel: speaker down-mix ½(L + R)
}

// duration, frame count and mono peak of the mix, exactly as analyse() computes them (so stems can be analysed first)
export function mixMeta(mix) {
  const L = mix.getChannelData(0), R = mix.numberOfChannels > 1 ? mix.getChannelData(1) : L; let peak = 0;
  for (let i = 0; i < mix.length; i++) peak = Math.max(peak, Math.abs(0.5 * (L[i] + R[i])));
  const duration = mix.length / mix.sampleRate;
  return { duration, nFrames: Math.max(2, Math.floor(duration * FPS)), peak };
}

// stems: [{ name, role, pan, panSource, buffer }]; meta: { duration, nFrames, peak } of the mix (the force scale is the
// mix's, so a quiet stem drives its body less). Returns the tracks and finish(), which waits for background bodies.
export async function analyseTracks(stems, A, models, onProgress = () => {}) {
  const F = A.nFrames, pa = MEMBRANE.pascalPerFullScale / (A.peak || 1), tracks = [];
  for (let i = 0; i < stems.length; i++) {
    const st = stems[i], def = ROLES[st.role] || ROLES.other, p0 = i / stems.length, p1 = (i + 1) / stems.length;
    onProgress(p0, `${st.name} · ${def.bodyName}`);
    const sig = await resample12k(st.buffer, A.duration);
    const feat = await stemFeatures(sig, F);
    onProgress((p0 + p1) / 2, `${st.name} · ${def.bodyName}`);
    let body = def.body;
    if ((body === 'timpani' && !models?.timpani) || (body === 'cymbal' && !models?.cymbal)) body = 'drum';
    let sim;
    if (body === 'drum') sim = await simDrum(sig, pa, F);
    else if (body === 'timpani') {
      const lp = biquad('lp', 320, 0.707, SRM), hp = biquad('hp', 35, 0.707, SRM), low = sig.map(v => hp(lp(v)));
      sim = { kind: 'timpani', ...(await simTimpani(models.timpani, sig, SRM, F, 4.0 / (A.peak || 1), tuneTimpani(low, SRM, 28, 64))) };
      sim.f0 = sim.fTuned;
    } else if (body === 'cymbal') {
      const strikes = strengthByEnergy(pickStrikes(feat.hiFlux, 0.3, 0.1), feat.energy);
      sim = cymbalInWorker(models.cymbal, strikes, F).then(r => ({ kind: 'cymbal', ...r, f0: models.cymbal.modes[0].f }));   // finishes in parallel
    } else if (body === 'harp') sim = await simHarp(sig, pa, F, def);
    else sim = await simTube(sig, pa, F, def);
    const onsets = strengthByEnergy(pickStrikes(feat.flux, 0.3, 0.09), feat.energy);
    tracks.push({ name: st.name, role: st.role, def, body, pan: st.pan ?? 0, panSource: st.panSource || '测量', loud: feat.loud, rmsDb: feat.rmsDb,
      energy: feat.energy, flux: feat.flux, onsets, sim, peak: Math.max(...feat.rmsDb) });
  }
  const finish = async () => {
    for (const t of tracks) t.sim = await t.sim;
    // each stem's share of the summed energy, frame by frame
    for (const t of tracks) t.share = new Float32Array(F);
    for (let f = 0; f < F; f++) { let s = 0; for (const t of tracks) s += t.energy[f]; for (const t of tracks) t.share[f] = s > 1e-14 ? t.energy[f] / s : 0; }
    return tracks;
  };
  return { tracks, finish };
}

// what the strongest part of a body is doing at frame f (for labels and the data page)
export function bodyState(tr, f) {
  const s = tr.sim, K = s.K;
  if (s.kind === 'harp') { const si = s.dom[f]; if (si < 0 || s.strAmp[f * s.S + si] < 0.04 * s.dispMax) return '静'; return `${noteName(s.model.notes[si])} 弦`; }
  if (s.kind === 'cymbal') return `${s.deflection[f].toFixed(2)} h`;
  let best = 0, bv = 0; for (let k = 0; k < K; k++) { const a = s.amp[f * K + k] * (s.kind === 'tube' ? 1 : s.model.modes[k].radialMax ?? 1); if (a > bv) { bv = a; best = k; } }
  if (bv < 0.04 * s.dispMax) return '静';
  const md = s.model.modes[best];
  if (s.kind === 'tube') return `第 ${2 * md.n - 1} 共振 ${Math.round(md.f)} Hz`;
  const f0 = s.kind === 'timpani' ? md.f * s.tune : md.f;
  return `(${md.m},${md.n}) ${Math.round(f0)} Hz`;
}

// ---------------------------------------------------------------- 混音模式 · a program's voices, read from any song
// An imported song has no score and no stems. To let a program's scenery follow it anyway, each of the program's
// voices is given its own slice of the mix's spectrum (where that instrument lives: a bass low, a violin high, hats
// at the top), a loudness curve from those bands, and "notes" at that slice's own onsets, pitched from the
// spectrum (the harmonic pitch estimate where it is reliable and falls in the slice, else the strongest band).
// This is an approximation — it follows registers, not separated instruments — and the legend says so.
const VB_HZ = Array.from({ length: 17 }, (_, i) => 40 * Math.pow(16000 / 40, i / 16));
const bandMidi = b => 69 + 12 * Math.log2(Math.sqrt(VB_HZ[b] * VB_HZ[b + 1]) / 440);
function voiceSpan(name, role) {
  const has = (...k) => k.some(x => name.includes(x));
  if (has('镲', '沙锤', '拍手')) return [12, 15, 1];
  if (has('底鼓', '低频心跳', '定音鼓', '低鼓', '远鼓')) return [0, 3, 1];
  if (has('鼓')) return [0, 6, 1];
  if (has('大提琴', '低音提琴', '贝斯', '低音', '低频')) return [1, 5, 0];
  if (has('中提琴')) return [5, 8, 0];
  if (has('小提琴', '竹笛', '萨克斯', '主音', '主旋律', '高音', '木管')) return [8, 12, 0];
  if (has('铜管')) return [6, 10, 0];
  if (has('泛音', '合唱')) return [7, 11, 0];
  if (has('海浪')) return [11, 15, 0];
  return ({ bass: [1, 5, 0], drums: [0, 5, 1], timpani: [0, 3, 1], cymbals: [12, 15, 1], winds: [8, 12, 0], vocals: [7, 11, 0], guitar: [5, 9, 0], strings: [5, 9, 0], keys: [4, 10, 0], other: [10, 14, 0] })[role] || [4, 10, 0];
}
export function buildVoices(A, stems) {
  const F = A.nFrames, S16 = A.spec16, fps = A.fps, tracks = [], score = [];
  const pct = (arr, q) => { const s = Array.from(arr).sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  stems.forEach((sd, s) => {
    const [b0, b1, perc] = voiceSpan(sd.name || '', sd.role || ''), nb = b1 - b0 + 1;
    const e = new Float32Array(F), g = new Float32Array(F);
    for (let f = 0; f < F; f++) { let sm = 0, mx = 0, fl = 0, all = 0;
      for (let b = 0; b < 16; b++) all += S16[f * 16 + b];
      for (let b = b0; b <= b1; b++) { const v = S16[f * 16 + b]; sm += v; if (v > mx) mx = v; if (f) fl += Math.max(0, v - S16[(f - 1) * 16 + b]); }
      // its own bands, against the whole mix: a voice lights when its register stands out, not merely when the song is loud
      e[f] = 0.5 * sm / nb + 0.5 * mx - 0.55 * all / 16 + 0.25 * (A.loud ? A.loud[f] : 0); g[f] = fl / nb; }
    const lo = pct(e, 0.1), hi = pct(e, 0.98), loud = new Float32Array(F);
    let y = 0; for (let f = 0; f < F; f++) { const x = Math.min(1, Math.max(0, (e[f] - lo) / (hi - lo + 1e-6))); y += (x - y) * (x > y ? 0.6 : 0.12); loud[f] = y; }
    tracks.push({ name: sd.name, role: sd.role, loud, span: [b0, b1], virtual: true });
    // this slice's own onsets: its positive spectral change above a running median, at least 90 / 140 ms apart
    const W = Math.round(0.25 * fps), gap = Math.round((perc ? 0.09 : 0.14) * fps), k = perc ? 0.05 : 0.045; let last = -1e9;
    for (let f = 1; f < F - 1; f++) {
      if (g[f] < g[f - 1] || g[f] <= g[f + 1] || f - last < gap || loud[f] < 0.12) continue;
      const win = Array.from(g.subarray(Math.max(0, f - W), Math.min(F, f + W))).sort((a, b) => a - b), thr = win[win.length >> 1] + k;
      if (g[f] <= thr) continue; last = f;
      let bb = b0, bv = -1; for (let b = b0; b <= b1; b++) { const v = S16[Math.min(F - 1, f + 1) * 16 + b]; if (v > bv) { bv = v; bb = b; } }
      let m = perc ? (bb <= 3 ? 36 : bb <= 8 ? 38 : 42) : bandMidi(bb); const p = A.pitch && A.pitch[f];   /* a drum's hit is a kick, snare or hat by where its energy sits, as the programs' scores write them */
      if (!perc && A.pitchReliable && A.pitchReliable[f] && p >= VB_HZ[b0] && p < VB_HZ[b1 + 1]) m = 69 + 12 * Math.log2(p / 440);
      let d = perc ? 0.12 : 0; if (!perc) { const l0 = loud[f]; let h = f + 1; while (h < F && h - f < 2.5 * fps && loud[h] > 0.5 * l0) h++; d = Math.max(0.12, (h - f) / fps); }
      score.push({ t: f / fps, s, v: 0.05 + 0.13 * Math.min(1, (g[f] - thr) / 0.15), m: Math.round(m), d, virtual: true }); }
  });
  score.sort((a, b) => a.t - b.t);
  return { tracks, score };
}

// ---------------------------------------------------------------- 自动匹配 · which program's world fits this song
// A few robust, mix-level features, each comparable between songs (absolute, not normalised to the piece):
// how pulse-driven it is, tempo (octave-tolerant), how many onsets a second, how much of the attack sits in the
// low end (a kick), brightness, dynamic range, noisiness and sustain. Each program has a prototype; the nearest
// one wins, with a confidence from the margin to the runner-up.
export function styleFeatures(A) {
  const F = A.nFrames, fps = A.fps, dur = Math.max(1, F / fps), mean = a => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / Math.max(1, a.length); };
  const pct = (arr, q) => { const s = Array.from(arr).sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  let kick = 0, top = 0, n = 0;
  for (const t of A.onsets || []) { const f = Math.round(t * fps); if (f < 1 || f >= F) continue; let lo = 0, hi = 0;
    for (let b = 0; b < 4; b++) lo += Math.max(0, A.spec16[f * 16 + b] - A.spec16[(f - 1) * 16 + b]);
    for (let b = 11; b < 16; b++) hi += Math.max(0, A.spec16[f * 16 + b] - A.spec16[(f - 1) * 16 + b]);
    kick += lo / 4; top += hi / 5; n++; }
  const cen = []; for (let f = 0; f < F; f += 4) if (A.loud[f] > 0.2) cen.push(A.centroid[f]);
  return {
    pulse: A.character || 0,
    tempo: A.tempo || 100, beat: Math.min(1, Math.max(0, ((A.beatConfidence || 1) - 1) / 1.5)),
    dens: Math.min(1, (A.onsets || []).length / dur / 6),
    kick: n ? Math.min(1, (kick / n) / 0.25) : 0, hats: n ? Math.min(1, (top / n) / 0.25) : 0,
    bright: Math.min(1, Math.max(0, Math.log2(Math.max(200, cen.length ? pct(cen, 0.5) : 1000) / 400) / 3.5)),
    dyn: Math.min(1, Math.max(0, (pct(A.rmsDb, 0.95) - pct(A.rmsDb, 0.15)) / 30)),
    flat: Math.min(1, Math.max(0, (Math.log10(Math.max(1e-6, pct(A.flatness, 0.5))) + 4) / 3.5)), sustain: mean(A.sustain || []),
    bassE: mean(A.low), trebE: mean(A.high), onsetVar: (() => { const o = A.onsets || []; if (o.length < 4) return 1; const d = []; for (let i = 1; i < o.length; i++) d.push(o[i] - o[i - 1]); const m = d.reduce((a, b) => a + b, 0) / d.length; return Math.min(1, Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / d.length) / (m + 1e-6)); })() };
}
// prototypes: the features measured on each program's own synthesised piece (one per style), each feature
// compared in units of its spread across the ten — tempo on a log scale, octave-tolerant
const STYLE_KEYS = ["pulse", "tempo", "beat", "dens", "kick", "hats", "bright", "dyn", "sustain", "bassE", "trebE", "onsetVar"];
const STYLE_PROTO = {   // re-measured with analysis v2 (SuperFlux onsets, comb tempo, DP beats)
  piano: [0.437, 120, 1, 0.266, 0.293, 0.426, 0.124, 0.264, 0.723, 0.646, 0.451, 0.836],
  chamber: [0.161, 107.463, 0, 0.766, 0.169, 0.148, 0.537, 0.093, 0.305, 0.33, 0.458, 0.808],
  guofeng: [0.461, 132.413, 1, 0.22, 0.765, 0.859, 0.5, 0.319, 0.718, 0.444, 0.598, 0.575],
  ambient: [0.174, 109.075, 0.004, 0.751, 0.024, 0.076, 0.324, 0.642, 0.63, 0.78, 0.73, 1],
  bossa: [0.87, 128.157, 1, 0.621, 0.237, 1, 0.123, 0.771, 0.628, 0.592, 0.408, 0.181],
  swing: [0.455, 75.005, 1, 0.791, 0.301, 0.612, 0.522, 0.272, 0.45, 0.458, 0.582, 0.66],
  hiphop: [0.476, 88.019, 1, 0.475, 0.687, 0.758, 0, 0.695, 0.562, 0.633, 0.355, 0.422],
  funk: [0.858, 71.991, 1, 0.857, 0.494, 1, 0.313, 1, 0.569, 0.594, 0.411, 0.622],
  house: [0.901, 124.07, 1, 0.481, 0.814, 0.887, 0.105, 0.869, 0.472, 0.649, 0.631, 1],
  cinema: [0.114, 107.579, 0.007, 0.702, 0.062, 0.044, 0.574, 0.596, 0.262, 0.477, 0.562, 1] };
const STYLE_SD = [0.28, 0.25, 0.44, 0.257, 0.273, 0.374, 0.204, 0.284, 0.175, 0.124, 0.113, 0.264];
export function detectStyle(A, proto = STYLE_PROTO) {
  const x = styleFeatures(A), v = STYLE_KEYS.map(k => x[k]), out = [];
  for (const [id, p] of Object.entries(proto)) { let d = 0;
    for (let i = 0; i < p.length; i++) { let dv;
      if (STYLE_KEYS[i] === 'tempo') dv = Math.min(...[v[i], v[i] * 2, v[i] / 2].map((T, k) => Math.abs(Math.log2(T / p[i])) + (k ? 0.25 : 0)));
      else dv = v[i] - p[i];
      d += (dv / STYLE_SD[i]) ** 2; }
    out.push({ id, d: Math.sqrt(d / p.length) }); }
  out.sort((a, b) => a.d - b.d);
  const conf = out.length > 1 ? Math.min(1, (out[1].d - out[0].d) / (out[0].d + 0.1)) : 1;
  return { best: out[0].id, conf, rank: out, feat: x };
}

// ---------------------------------------------------------------- 旅程模式 · the song's chapters and their worlds
// The sections are gathered into a few chapters (about one per half-minute, none shorter than ~14 s), always
// cutting at the section where the song's biggest drop lands, so the climax opens a world of its own. Each chapter
// is placed in the world whose character fits it — how loud it is against the rest of the song, how much it is
// carried by a pulse — along an arc: a quiet world to begin, a world with a great climax for the drop, a calm one to
// close, and never the same world twice.
const WORLD_CHAR = { ink: [0.18, 0.2], ice: [0.3, 0.3], tide: [0.45, 0.42], lacquer: [0.5, 0.38], glass: [0.5, 0.55], void: [0.6, 0.3],
  dune: [0.55, 0.62], peach: [0.36, 0.45], reef: [0.42, 0.34], ironflower: [0.86, 0.72], silver: [0.66, 0.78], cyber: [0.8, 0.86], forge: [0.9, 0.76] };
const CLIMAX_WORLDS = ['tide', 'lacquer', 'forge', 'dune', 'void', 'peach', 'reef', 'ironflower'];
// 自定义旅程: the viewer picks the worlds and their order; the song is cut into as many chapters, each cut placed on the
// section start nearest an even share of the song (so a world still changes where the music changes), and the drop,
// if one is near a cut, takes that cut
// cuts: the viewer's own chapter boundaries (dragged on the route), used as given when there is one for each seam
export function planCustom(A, secInfo, moment, scenes, ids, own = null) {
  const T = A.duration, defs = ids.map(id => scenes.find(s => s.id === id)).filter(Boolean), N = defs.length;
  if (!N) return [];
  const tm0 = moment ? moment.t : -1;
  if (own && own.length === N - 1 && own.every((t, i) => t > (own[i - 1] ?? 0) && t < T)) { const c = [0, ...own];
    return c.map((t0, i) => ({ t0, t1: c[i + 1] ?? T, id: defs[i].id, def: defs[i], drop: tm0 >= t0 && tm0 < (c[i + 1] ?? T), own: true })); }
  const minLen = Math.max(Math.min(10, T / N * 0.8), T / N * 0.5), starts = secInfo.map(s => s.t).filter(t => t > 0.5 && t < T - 0.5), tm = moment ? moment.t : -1;
  if (tm > 0) starts.push(tm);
  const cuts = [0];
  for (let k = 1; k < N; k++) { const ideal = T * k / N, prev = cuts[k - 1], room = T - (N - k) * minLen;
    let best = null, bd = T / N * 0.45;                                              /* snap only within a fair reach of the even cut */
    for (const t of starts) { const dd = Math.abs(t - ideal) - (Math.abs(t - tm) < 0.1 ? 3 : 0); if (t - prev >= minLen && t <= room && dd < bd) { bd = dd; best = t; } }
    cuts.push(best ?? Math.min(room, Math.max(prev + minLen, ideal))); }
  return cuts.map((t0, i) => ({ t0, t1: cuts[i + 1] ?? T, id: defs[i].id, def: defs[i], drop: tm >= t0 && tm < (cuts[i + 1] ?? T) }));
}
export function planJourney(A, secInfo, moment, scenes, maxCh = 6) {
  const T = A.duration, want = Math.max(3, Math.min(maxCh, Math.round(T / 32))), minLen = Math.max(12, Math.min(40, T / (want + 1)));
  const tm = moment ? moment.t : -1;
  // cut points: section starts, merged until each chapter is long enough; the drop's section always starts one
  const cuts = [0]; let last = 0;
  for (const s of secInfo.slice(1)) { const isDrop = tm >= 0 && Math.abs(s.t - tm) < 2.5;
    if ((s.t - last >= minLen && T - s.t >= minLen * 0.6) || (isDrop && s.t - last >= 6 && T - s.t >= 8)) { cuts.push(s.t); last = s.t; } }
  if (tm > 0 && !cuts.some(c => Math.abs(c - tm) < 2.5)) { const prev = cuts.filter(c => c < tm).pop(); if (tm - prev >= 6 && T - tm >= 8) { cuts.push(tm); cuts.sort((a, b) => a - b); } }
  while (cuts.length > maxCh) { let bi = 1, bl = 1e9; for (let i = 1; i < cuts.length; i++) { const l = (cuts[i + 1] ?? T) - cuts[i - 1]; if (l < bl && !(tm >= 0 && Math.abs(cuts[i] - tm) < 2.5)) { bl = l; bi = i; } } cuts.splice(bi, 1); }   // a small device: fewer, longer chapters
  const ch = cuts.map((t0, i) => ({ t0, t1: cuts[i + 1] ?? T }));
  // each chapter's loudness (against the others) and pulse
  const mean = (arr, a, b) => { let s = 0, n = 0; for (let f = Math.floor(a * A.fps); f < Math.min(A.nFrames, b * A.fps); f++) { s += arr[f]; n++; } return n ? s / n : 0; };
  const L = ch.map(c => mean(A.loud, c.t0, c.t1)), lo = Math.min(...L), hi = Math.max(...L);
  ch.forEach((c, i) => { c.e = 0.18 + 0.68 * (hi > lo ? (L[i] - lo) / (hi - lo) : 0.5) + 0.14 * L[i]; c.p = mean(A.pulse, c.t0, c.t1); c.drop = tm >= c.t0 - 0.01 && tm < c.t1; });
  const used = new Set(), ids = scenes.map(s => s.id).filter(id => WORLD_CHAR[id]);
  ch.forEach((c, i) => { let best = null, bs = -1e9;
    for (const id of ids) { if (used.has(id)) continue; const [E, P] = WORLD_CHAR[id];
      let sc = -1.6 * Math.abs(c.e - E) - 1.0 * Math.abs(c.p - P);
      if (c.drop && CLIMAX_WORLDS.includes(id)) sc += 0.7;
      if (i === 0) sc += 0.35 * (1 - E);
      if (i === ch.length - 1 && !c.drop) sc += 0.3 * (1 - E);
      if (id === 'ink' && i > 0 && i < ch.length - 1) sc -= 0.35;               // the paper world opens or closes a journey
      if (sc > bs) { bs = sc; best = id; } }
    used.add(best); c.id = best; c.def = scenes.find(s => s.id === best); });
  return ch;
}
