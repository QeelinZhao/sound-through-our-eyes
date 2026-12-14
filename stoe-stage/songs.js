// STOE · the scene soundtracks. Every scene has its own piece, composed for it and synthesised here,
// deterministically, as separate stems (so the band's physical bodies each get their own signal):
//   银白 Silver  — synth pulse, 92 BPM: kick, hats, saw bass, pads, square lead (rhythmic, precise)
//   水墨 Ink     — guzheng and bamboo flute in D gong pentatonic, 66 BPM, rubato, a low drum (flowing)
//   琉璃 Glass   — dream pop in E major, 84 BPM: celesta, choir, bowed pad, half-time beat, swells
//   漆金 Lacquer — ceremonial orchestra in D minor, 76 BPM: timpani, gong, brass, string ostinato
//   夜潮 Tide    — nocturne in A minor, 60 BPM: piano, cello, sea swells, distant toms (flowing)
//   霓虹 Neon    — darksynth in E minor, 104 BPM: kick, distorted bass, arpeggios, siren lead, rain
//   熔炉 Forge   — industrial metal in D minor, 96 BPM: anvil (free-bar partials), drop-D riffs, furnace
//   深空 Void    — cinematic space ambient in C minor, 70 BPM: sub heartbeats, choir, celesta, a chirp
//   冰湖 Ice     — Nordic ambient in D dorian, 76 BPM: glass bells, strings, choir, frame drums, ice cracks
//   沙丘 Dune    — desert electronica in E phrygian dominant, 98 BPM: hand drums, flute, drone, radio pings
//   铁花 Iron    — festival drums and a suona-like reed in D pentatonic, 116 BPM: the crackle of iron on every strike
//   深海 Reef    — deep-sea ambient in D lydian, 72 BPM: sub drone, celesta, choir, whale calls, jelly-beat pulses
//   桃花 Peach   — guzheng and dizi in G gong pentatonic, 84 BPM: a spring tune, a hush, drums and strings at the climax
// Each stem is rendered dry at the playback rate and its reverb send separately; the reverb is convolved
// at 24 kHz (a hall tail has little above 12 kHz) by FFT, in background workers, and resampled back.

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hz = m => 440 * Math.pow(2, (m - 69) / 12);

// ---------------------------------------------------------------------------- reverb by FFT convolution
// a stereo pair and a stereo impulse response in one complex transform each: x = L + iR, the two spectra are
// separated by conjugate symmetry, each multiplied by its own channel's response, packed again and inverted
// (the real part is the left output, the imaginary part the right). Linear, not circular: zero-padded to ≥ n + m − 1.
function fftC(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  const cs = new Float64Array(n >> 1), sn = new Float64Array(n >> 1);
  for (let k = 0; k < n >> 1; k++) { const a = (inv ? 2 : -2) * Math.PI * k / n; cs[k] = Math.cos(a); sn[k] = Math.sin(a); }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1, st = n / len;
    for (let i = 0; i < n; i += len) for (let k = 0, w = 0; k < h; k++, w += st) {
      const a = i + k, b = a + h, c = cs[w], s = sn[w], xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; } }
}
function convFFT(L, R, irL, irR) {
  const n = L.length, m = irL.length; let N = 1; while (N < n + m - 1) N <<= 1;
  const hr = new Float64Array(N), hi = new Float64Array(N); hr.set(irL); hi.set(irR); fftC(hr, hi, false);
  const xr = new Float64Array(N), xi = new Float64Array(N); xr.set(L); xi.set(R); fftC(xr, xi, false);
  const yr = new Float64Array(N), yi = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const j = (N - k) & (N - 1);
    // channel spectra: A = (Z[k] + conj Z[N-k]) / 2, B = (Z[k] − conj Z[N-k]) / 2i
    const aLr = 0.5 * (xr[k] + xr[j]), aLi = 0.5 * (xi[k] - xi[j]), aRr = 0.5 * (xi[k] + xi[j]), aRi = -0.5 * (xr[k] - xr[j]);
    const hLr = 0.5 * (hr[k] + hr[j]), hLi = 0.5 * (hi[k] - hi[j]), hRr = 0.5 * (hi[k] + hi[j]), hRi = -0.5 * (hr[k] - hr[j]);
    const pLr = aLr * hLr - aLi * hLi, pLi = aLr * hLi + aLi * hLr, pRr = aRr * hRr - aRi * hRi, pRi = aRr * hRi + aRi * hRr;
    yr[k] = pLr - pRi; yi[k] = pLi + pRr;   // Y = P_L + i·P_R
  }
  fftC(yr, yi, true);
  const oL = new Float32Array(n), oR = new Float32Array(n), s = 1 / N;
  for (let i = 0; i < n; i++) { oL[i] = yr[i] * s; oR[i] = yi[i] * s; }
  return [oL, oR];
}
const FFT_CONV_SRC = `${fftC}\n${convFFT}\nself.onmessage = e => { const { id, L, R, irL, irR } = e.data; const [oL, oR] = convFFT(L, R, irL, irR); self.postMessage({ id, oL, oR }, [oL.buffer, oR.buffer]); };`;
let convPool = null, convFailed = false, convId = 0;
const convHere = convFFT;   // the same engine on the page's own thread, if workers are not allowed
function reverbStem(L, R, irL, irR) {
  if (!convFailed && !convPool) {
    try {
      const url = URL.createObjectURL(new Blob([FFT_CONV_SRC], { type: 'text/javascript' }));
      const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
      convPool = Array.from({ length: n }, () => ({ w: new Worker(url), busy: 0 }));
    } catch { convFailed = true; convPool = null; }
  }
  if (convFailed) return new Promise(res => setTimeout(() => res(convHere(L, R, irL, irR)), 0));
  const slot = convPool.reduce((a, b) => (b.busy < a.busy ? b : a)), id = ++convId; slot.busy++;
  const Lc = L.slice(), Rc = R.slice();   // copies go to the worker; the originals stay usable for the fallback
  return new Promise(res => {
    const done = v => { slot.w.removeEventListener('message', onMsg); slot.w.removeEventListener('error', onErr); slot.busy--; res(v); };
    const onMsg = e => { if (e.data.id === id) done([e.data.oL, e.data.oR]); };
    const onErr = ev => { ev.preventDefault?.(); convFailed = true; done(convHere(L, R, irL, irR)); };
    slot.w.addEventListener('message', onMsg); slot.w.addEventListener('error', onErr);
    slot.w.postMessage({ id, L: Lc, R: Rc, irL, irR }, [Lc.buffer, Rc.buffer]);
  });
}

// ---------------------------------------------------------------------------- engine
export async function renderSong(song, sr = 48000, onProgress = null) {
  const prog = f => { try { onProgress && onProgress(f); } catch {} };
  const beat = 60 / song.bpm, bar = song.meter * beat, dur = song.bars * bar + song.tail;
  const NS = song.stems.length, len = Math.ceil(dur * sr);
  const ctx = new OfflineAudioContext(4 * NS, len, sr);
  ctx.destination.channelInterpretation = 'discrete';
  const rnd = mulberry32(song.seed || 7);
  const merger = ctx.createChannelMerger(4 * NS); merger.connect(ctx.destination);
  const buses = [], sends = [];
  for (let k = 0; k < NS; k++) {
    const bus = ctx.createGain(); bus.gain.value = song.stems[k].gain ?? 0.8; const sp = ctx.createChannelSplitter(2);
    bus.connect(sp); sp.connect(merger, 0, 2 * k); sp.connect(merger, 1, 2 * k + 1);
    const send = ctx.createGain(); send.gain.value = song.stems[k].gain ?? 0.8; send.channelCount = 2; send.channelCountMode = 'explicit';
    const ss = ctx.createChannelSplitter(2); send.connect(ss); ss.connect(merger, 0, 2 * NS + 2 * k); ss.connect(merger, 1, 2 * NS + 2 * k + 1);
    buses.push(bus); sends.push(send);
  }
  const noiseBuf = ctx.createBuffer(1, 2 * sr, sr); { const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1; }
  const out = (stem, pan, wet) => { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); p.connect(buses[stem]);
    if (wet) { const g = ctx.createGain(); g.gain.value = wet; p.connect(g).connect(sends[stem]); } return p; };
  const env = (g, t, a, peak, d, sus, r, end) => {
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setTargetAtTime(peak * sus, t + a, d); g.gain.setTargetAtTime(0, end, r);
  };
  const vibrato = (osc, t, rate, cents, delay = 0.25, end = t + 10) => {
    const l = ctx.createOscillator(); l.frequency.value = rate; const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(cents, t + delay + 0.3); l.connect(g).connect(osc.detune); l.start(t); l.stop(end);
  };
  const H = {
    beat, bar, hz, rnd,
    // a plain enveloped oscillator (pads, bells, leads)
    tone(stem, type, f, t, len, vol, pan, o = {}) {
      const osc = ctx.createOscillator(); osc.type = type; osc.frequency.value = f; if (o.detune) osc.detune.value = o.detune;
      const g = ctx.createGain(); let node = osc;
      if (o.lp) { const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = o.lp; fl.Q.value = o.q || 0.7; node.connect(fl); node = fl; }
      node.connect(g); g.connect(out(stem, pan, o.wet ?? 0.3));
      env(g, t, o.a ?? 0.01, vol, o.d ?? 0.2, o.s ?? 0.4, o.r ?? 0.15, t + len);
      if (o.vib) vibrato(osc, t, o.vib[0], o.vib[1], o.vib[2] ?? 0.25, t + len + 1.5);
      if (o.glide) { osc.frequency.setValueAtTime(f, t); osc.frequency.exponentialRampToValueAtTime(o.glide[0], t + o.glide[1]); }   // a pitch that slides (whale song)
      osc.start(t); osc.stop(t + len + 1.5);
    },
    // filtered noise burst; loop for long sounds (surf, gong wash, swells)
    noise(stem, t, len, f, type, vol, pan, o = {}) {
      const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = len > 1.5;
      const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = o.q ?? 0.8;
      if (o.sweep) { fl.frequency.setValueAtTime(o.sweep[0], t); fl.frequency.exponentialRampToValueAtTime(o.sweep[1], t + len * (o.sweep[2] ?? 1)); }
      const g = ctx.createGain();
      if (o.swell) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + len * o.swell); g.gain.exponentialRampToValueAtTime(0.0006, t + len); }
      else { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + (o.a ?? 0.002)); g.gain.exponentialRampToValueAtTime(0.0006, t + len); }
      s.connect(fl).connect(g).connect(out(stem, pan, o.wet ?? 0.2)); s.start(t, rnd() * 0.9); s.stop(t + len + 0.05);
    },
    // a pitched membrane hit: pitch glide, exponential decay (kick, taiko, toms)
    drum(stem, t, f0, f1, dec, vol, pan = 0, wet = 0.08) {
      const o = ctx.createOscillator(); o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dec * 0.4);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.004); g.gain.exponentialRampToValueAtTime(0.001, t + dec);
      o.connect(g).connect(out(stem, pan, wet)); o.start(t); o.stop(t + dec + 0.05);
    },
    // a plucked string: bright attack that darkens as it decays (guzheng, piano, harp)
    pluck(stem, f, t, vol, pan, o = {}) {
      const dec = o.dec ?? 2.2, bright = o.bright ?? 6;
      for (const [mul, v, type] of [[1, 1, 'sawtooth'], [2.003, 0.25, 'triangle']]) {
        const osc = ctx.createOscillator(); osc.type = type; osc.frequency.value = f * mul;
        const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 0.9;
        fl.frequency.setValueAtTime(Math.min(16000, f * bright), t); fl.frequency.setTargetAtTime(Math.min(8000, f * 1.3), t + 0.01, dec * 0.18);
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol * v, t + (o.att ?? 0.004)); g.gain.exponentialRampToValueAtTime(0.0008, t + dec);
        osc.connect(fl).connect(g).connect(out(stem, pan, o.wet ?? 0.35)); osc.start(t); osc.stop(t + dec + 0.05);
      }
    },
    // a bowed string: slow attack, vibrato, darkened saw (cello, strings, bowed pad)
    bow(stem, f, t, len, vol, pan, o = {}) {
      for (const det of o.ens ? [-7, 0, 7] : [0]) {
        const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = f; osc.detune.value = det;
        const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = o.lp ?? 1900; fl.Q.value = 0.8;
        const g = ctx.createGain(); env(g, t, o.a ?? 0.22, vol / (o.ens ? 2 : 1), 0.6, o.s ?? 0.85, o.r ?? 0.35, t + len);
        osc.connect(fl).connect(g).connect(out(stem, pan + det * 0.02, o.wet ?? 0.4));
        vibrato(osc, t, 5.2, o.vib ?? 11, 0.3, t + len + 1.5); osc.start(t); osc.stop(t + len + 1.5);
      }
    },
    // flute: near-sine tone, breath noise at the attack, delayed vibrato (bamboo flute)
    flute(stem, f, t, len, vol, pan, o = {}) {
      H.tone(stem, 'sine', f, t, len, vol, pan, { a: 0.07, d: 0.4, s: 0.85, r: 0.25, wet: o.wet ?? 0.45, vib: [5.6, 22, 0.28] });
      H.tone(stem, 'triangle', 2 * f, t, len, vol * 0.12, pan, { a: 0.09, d: 0.4, s: 0.7, r: 0.2, wet: o.wet ?? 0.45 });
      H.noise(stem, t, 0.18, f * 2.2, 'bandpass', vol * 0.35, pan, { q: 2.5, wet: 0.3, a: 0.02 });
    },
    // brass: two detuned saws, the filter opens with the attack (horns, trumpets)
    brass(stem, f, t, len, vol, pan, o = {}) {
      for (const det of [-5, 5]) {
        const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = f; osc.detune.value = det;
        const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 1.2;
        fl.frequency.setValueAtTime(350, t); fl.frequency.linearRampToValueAtTime(o.open ?? 2600, t + 0.09); fl.frequency.setTargetAtTime(1500, t + 0.12, 0.3);
        const g = ctx.createGain(); env(g, t, 0.05, vol / 2, 0.3, 0.75, 0.18, t + len);
        osc.connect(fl).connect(g).connect(out(stem, pan, o.wet ?? 0.35)); vibrato(osc, t, 5, 6, 0.4, t + len + 1); osc.start(t); osc.stop(t + len + 1);
      }
    },
    // choir "ah": saws through three vowel formants (female: 800 / 1150 / 2900 Hz)
    choir(stem, f, t, len, vol, pan, o = {}) {
      const g = ctx.createGain(); env(g, t, o.a ?? 0.7, vol, 0.8, 0.9, o.r ?? 0.9, t + len); g.connect(out(stem, pan, o.wet ?? 0.6));
      for (const det of [-9, 0, 9]) {
        const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = f; osc.detune.value = det; vibrato(osc, t, 4.8 + det * 0.03, 14, 0.5, t + len + 2);
        for (const [ff, q, gv] of [[800, 5, 1], [1150, 6, 0.6], [2900, 8, 0.35]]) {
          const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = ff; bp.Q.value = q; const fg = ctx.createGain(); fg.gain.value = gv;
          osc.connect(bp).connect(fg).connect(g);
        }
        osc.start(t); osc.stop(t + len + 2);
      }
    },
    // timpani: membrane partials near 1 : 1.5 : 2 with a slight downward glide, plus the mallet thump
    timp(stem, f, t, vol, pan = -0.1) {
      for (const [mul, v, dec] of [[1, 1, 2.4], [1.5, 0.45, 1.4], [1.98, 0.25, 0.9]]) {
        const o = ctx.createOscillator(); o.frequency.setValueAtTime(f * mul * 1.02, t); o.frequency.exponentialRampToValueAtTime(f * mul, t + 0.25);
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol * v, t + 0.006); g.gain.exponentialRampToValueAtTime(0.001, t + dec);
        o.connect(g).connect(out(stem, pan, 0.35)); o.start(t); o.stop(t + dec + 0.05);
      }
      H.noise(stem, t, 0.12, 260, 'lowpass', vol * 0.5, pan, { wet: 0.2 });
    },
    // gong: inharmonic partials that bloom after the strike, over a long bandpassed wash
    gong(stem, t, vol, pan = 0.2) {
      for (const [mul, v, a, dec] of [[1, 1, 0.02, 6], [1.42, 0.6, 0.3, 5], [2.13, 0.45, 0.6, 4.5], [2.73, 0.35, 0.9, 4], [3.41, 0.25, 1.2, 3.5]]) {
        const o = ctx.createOscillator(); o.frequency.value = 92 * mul;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol * v * 0.6, t + a); g.gain.exponentialRampToValueAtTime(0.0008, t + dec);
        o.connect(g).connect(out(stem, pan, 0.5)); o.start(t); o.stop(t + dec + 0.05);
      }
      H.noise(stem, t, 5, 900, 'bandpass', vol * 0.5, pan, { q: 1.2, wet: 0.6, a: 0.05 });
    },
    // distorted synth bass: saw + sub through a soft clipper, the filter snapping shut after each note (darksynth)
    grit(stem, f, t, len, vol, pan, o = {}) {
      if (!H._curve) { const c = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(3.2 * x); } H._curve = c; }
      const sh = ctx.createWaveShaper(); sh.curve = H._curve; sh.oversample = '2x';
      for (const [type, mul, v] of [['sawtooth', 1, 1], ['sine', 0.5, 0.9]]) { const osc = ctx.createOscillator(); osc.type = type; osc.frequency.value = f * mul; const gv = ctx.createGain(); gv.gain.value = v; osc.connect(gv).connect(sh); osc.start(t); osc.stop(t + len + 0.2); }
      const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = o.q ?? 5; fl.frequency.setValueAtTime(o.f0 ?? 2600, t); fl.frequency.setTargetAtTime(o.f1 ?? 260, t + 0.004, o.fd ?? 0.07);
      const g = ctx.createGain(); env(g, t, 0.003, vol, 0.1, o.s ?? 0.55, 0.03, t + len);
      sh.connect(fl).connect(g).connect(out(stem, pan, o.wet ?? 0.04));
    },
    crash(stem, t, vol = 0.32, pan = -0.25, len = 2.6) { H.noise(stem, t, len, 6000, 'highpass', vol, pan, { wet: 0.5 }); },
    hat(stem, t, vol = 0.16, pan = 0.3) { H.noise(stem, t, 0.05, 8000, 'highpass', vol, pan, { wet: 0.1 }); },
    shaker(stem, t, vol = 0.07, pan = 0.4) { H.noise(stem, t, 0.06, 7000, 'highpass', vol, pan, { wet: 0.15, a: 0.012 }); },
    snare(stem, t, v = 1) { H.noise(stem, t, 0.22, 1800, 'bandpass', 0.55 * v, 0.05, { q: 0.6, wet: 0.35 }); H.tone(stem, 'triangle', 190, t, 0.06, 0.25 * v, 0.05, { d: 0.05, s: 0.1, r: 0.05, wet: 0.1 }); },
    rim(stem, t, v = 1) { H.noise(stem, t, 0.07, 2600, 'bandpass', 0.3 * v, 0.1, { q: 3, wet: 0.3 }); },
    swell(stem, t, len, vol = 0.25, pan = 0) { H.noise(stem, t, len, 5000, 'highpass', vol, pan, { swell: 0.92, wet: 0.4, sweep: [2500, 9000, 0.95] }); },
    surf(stem, t, len, vol, pan) { H.noise(stem, t, len, 700, 'lowpass', vol, pan, { swell: 0.42, wet: 0.35, q: 0.5, sweep: [400, 1600, 0.45] }); },
  };
  // the score: every note the programs play is also written down (stem, MIDI note, start, length, velocity), so the
  // stage knows exactly which instrument played what, when — not guessed from the mix
  const events = []; H.ev = (stem, m, t, len, v) => { events.push({ s: stem, m, t, d: len, v }); };
  // instruments for the programs (each also writes its notes into the score)
  Object.assign(H, {
    // piano: a struck string — bright attack, two detuned partials, a long pedal-down decay that darkens as it rings
    piano(stem, m, t, len, v, pan = 0, o = {}) { H.ev(stem, m, t, len, v); const f = hz(m);
      H.pluck(stem, f, t, v * 0.9, pan, { dec: (o.dec ?? 2.6) * (1.4 - (m - 40) / 80), bright: o.bright ?? 2.4, wet: o.wet ?? 0.45, att: 0.004 });
      H.tone(stem, 'triangle', f * 2.0016, t, Math.min(len, 1.2), v * 0.05, pan, { a: 0.003, d: 0.35, s: 0.15, r: 0.6, wet: 0.4 });
      H.tone(stem, 'sine', f, t, len, v * 0.18, pan, { a: 0.004, d: 0.9, s: 0.35, r: 0.9 + (o.dec ?? 2.6) * 0.3, wet: 0.45 }); },
    epiano(stem, m, t, len, v, pan = 0) { H.ev(stem, m, t, len, v); const f = hz(m);
      H.tone(stem, 'sine', f, t, len, v * 0.5, pan, { a: 0.004, d: 0.6, s: 0.35, r: 0.4, wet: 0.2 });
      H.tone(stem, 'sine', f * 4.0, t, 0.12, v * 0.08, pan, { a: 0.002, d: 0.12, s: 0.0, r: 0.1, wet: 0.15 });
      H.tone(stem, 'triangle', f * 2, t, len * 0.6, v * 0.06, pan, { a: 0.003, d: 0.3, s: 0.2, r: 0.3, wet: 0.2, vib: [5.2, 6, 0.0] }); },
    violin(stem, m, t, len, v, pan = 0, o = {}) { H.ev(stem, m, t, len, v); H.bow(stem, hz(m), t, len, v, pan, { a: o.a ?? 0.09, r: 0.25, s: 0.85, lp: o.lp ?? 3400, wet: 0.42, vib: o.vib ?? 9 }); },
    zheng(stem, m, t, v, pan = 0, bend = 0) { H.ev(stem, m, t, 1.6, v); H.pluck(stem, hz(m), t, v, pan, { dec: 2.0, bright: 5.5, wet: 0.5, att: 0.002 });
      if (bend) H.tone(stem, 'sine', hz(m + bend), t + 0.22, 0.9, v * 0.12, pan, { a: 0.12, d: 0.5, s: 0.4, r: 0.4, wet: 0.5 }); },
    dizi(stem, m, t, len, v, pan = 0) { H.ev(stem, m, t, len, v); H.flute(stem, hz(m), t, len, v, pan, { wet: 0.5 });
      H.noise(stem, t, len, hz(m) * 2.4, 'bandpass', v * 0.06, pan, { q: 6, wet: 0.4, a: 0.06 }); },   // the membrane (笛膜) buzz
    nylon(stem, m, t, v, pan = 0, dec = 0.9) { H.ev(stem, m, t, dec, v); H.pluck(stem, hz(m), t, v, pan, { dec, bright: 2.6, wet: 0.22, att: 0.004 }); },
    upright(stem, m, t, len, v, pan = 0) { H.ev(stem, m, t, len, v); const f = hz(m);
      H.pluck(stem, f, t, v * 0.8, pan, { dec: 0.9, bright: 1.4, wet: 0.12, att: 0.006 }); H.tone(stem, 'sine', f, t, len, v * 0.45, pan, { a: 0.006, d: 0.25, s: 0.45, r: 0.12, wet: 0.08 }); },
    sax(stem, m, t, len, v, pan = 0) { H.ev(stem, m, t, len, v); const f = hz(m);
      for (const det of [-6, 6]) H.tone(stem, 'sawtooth', f, t, len, v * 0.5, pan, { detune: det, lp: 2400, q: 1.6, a: 0.035, d: 0.15, s: 0.75, r: 0.09, wet: 0.3, vib: [5.2, 14, 0.18] });
      H.noise(stem, t, Math.min(len, 0.25), f * 3, 'bandpass', v * 0.08, pan, { q: 3, wet: 0.2, a: 0.02 }); },
    horn(stem, m, t, len, v, pan = 0) { H.ev(stem, m, t, len, v); H.brass(stem, hz(m), t, len, v, pan, { open: 2600 }); },
    oboe(stem, m, t, len, v, pan = 0) { H.ev(stem, m, t, len, v); const f = hz(m);
      H.tone(stem, 'square', f, t, len, v * 0.35, pan, { lp: 2200, q: 2.5, a: 0.05, d: 0.2, s: 0.8, r: 0.12, wet: 0.45, vib: [5.5, 10, 0.25] }); },
    kick(stem, t, v = 1) { H.ev(stem, 36, t, 0.3, v); H.drum(stem, t, 130, 42, 0.42, v, 0, 0.04); },
    clap(stem, t, v = 1) { H.ev(stem, 39, t, 0.15, v); for (const dt of [0, 0.011, 0.023]) H.noise(stem, t + dt, 0.09, 1500, 'bandpass', 0.32 * v, 0.1, { q: 1.1, wet: 0.3 }); },
    hatE(stem, t, v = 0.12, pan = 0.3) { H.ev(stem, 42, t, 0.05, v); H.hat(stem, t, v, pan); },
    snareE(stem, t, v = 1) { H.ev(stem, 38, t, 0.2, v); H.snare(stem, t, v); },
    brush(stem, t, len, v = 0.1, pan = 0.2) { H.ev(stem, 38, t, len, v); H.noise(stem, t, len, 3600, 'bandpass', v, pan, { a: len * 0.4, wet: 0.2, q: 0.7 }); },
    timpE(stem, m, t, v, pan = -0.1) { H.ev(stem, m, t, 1.2, v); H.timp(stem, hz(m), t, v, pan); },
    pad(stem, m, t, len, v, pan = 0, o = {}) { H.ev(stem, m, t, len, v); for (const det of [-9, 9]) H.tone(stem, o.type ?? 'sawtooth', hz(m), t, len, v * 0.5, det > 0 ? pan + 0.3 : pan - 0.3, { detune: det, lp: o.lp ?? 1400, a: o.a ?? 1.2, d: 1, s: 0.85, r: o.r ?? 1.5, wet: 0.65 }); },
    subBass(stem, m, t, len, v, pan = 0) { H.ev(stem, m, t, len, v); H.tone(stem, 'sine', hz(m), t, len, v, pan, { a: 0.005, d: 0.15, s: 0.8, r: 0.06, wet: 0.02 }); H.tone(stem, 'triangle', hz(m) * 2, t, len, v * 0.12, pan, { a: 0.005, d: 0.1, s: 0.5, r: 0.05, wet: 0.02 }); },
  });
  // the score is written ahead in ~6 s chunks: each pause waits for the page's own thread, so a few dozen of them
  // while the stage is drawing used to cost more than the synthesis itself (same calls, same order: same sound)
  const per = Math.max(1, Math.round(6 / bar));
  for (let b = 0; b < Math.min(per, song.bars); b++) song.schedule(H, b);
  for (let b0 = per; b0 < song.bars; b0 += per) { const ts = Math.floor((b0 * bar - 0.12) * sr / 128) * 128 / sr; ctx.suspend(ts).then(() => { prog(0.6 * b0 / song.bars); for (let b = b0; b < Math.min(b0 + per, song.bars); b++) song.schedule(H, b); ctx.resume(); }); }
  const all = await ctx.startRendering();

  // reverb pass at 24 kHz: the sends are resampled down, convolved with the hall's impulse response by FFT (in
  // background workers, one stem each, when the page allows them), and resampled back. The response is scaled
  // exactly as the browser's ConvolverNode scales it, so the sound is the same as convolving there — several
  // times faster (the browser's convolver works in 128-sample blocks: most of the synthesis time went there)
  const vr = 24000, len24 = Math.ceil(dur * vr), vctx = new OfflineAudioContext(2 * NS, len24, vr);
  vctx.destination.channelInterpretation = 'discrete';
  const irLen = Math.floor(vr * (song.reverb ?? 1.9)), irL = new Float32Array(irLen), irR = new Float32Array(irLen);
  for (const d of [irL, irR]) for (let i = 0; i < irLen; i++) d[i] = (rnd() * 2 - 1) * Math.pow(1 - i / irLen, 3.2);
  { let p = 0; for (let i = 0; i < irLen; i++) p += irL[i] * irL[i] + irR[i] * irR[i];
    const k = 0.28 * (1 / Math.max(0.000125, Math.sqrt(p / (2 * irLen)))) * Math.pow(10, -58 / 20) * (44100 / vr);   // ConvolverNode normalisation × the wet gain
    for (let i = 0; i < irLen; i++) { irL[i] *= k; irR[i] *= k; } }
  const vm = vctx.createChannelMerger(2 * NS); vm.connect(vctx.destination);
  for (let k = 0; k < NS; k++) {
    const b = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: sr });
    b.copyToChannel(all.getChannelData(2 * NS + 2 * k), 0); b.copyToChannel(all.getChannelData(2 * NS + 2 * k + 1), 1);
    const src = vctx.createBufferSource(); src.buffer = b; const sp = vctx.createChannelSplitter(2);
    src.connect(sp); sp.connect(vm, 0, 2 * k); sp.connect(vm, 1, 2 * k + 1); src.start();
  }
  prog(0.6); const send24 = await vctx.startRendering(); let nDone = 0;
  const wet24 = new AudioBuffer({ numberOfChannels: 2 * NS, length: len24, sampleRate: vr });
  await Promise.all(Array.from({ length: NS }, (_, k) => reverbStem(send24.getChannelData(2 * k), send24.getChannelData(2 * k + 1), irL, irR)
    .then(([l, r]) => { wet24.copyToChannel(l, 2 * k); wet24.copyToChannel(r, 2 * k + 1); prog(0.65 + 0.3 * ++nDone / NS); })));
  const uctx = new OfflineAudioContext(2 * NS, len, sr); uctx.destination.channelInterpretation = 'discrete';
  const us = uctx.createBufferSource(); us.buffer = wet24; us.channelInterpretation = 'discrete'; us.connect(uctx.destination); us.start();
  const wet = await uctx.startRendering();
  const stems = song.stems.map((d, k) => {
    const b = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: sr });
    for (let c = 0; c < 2; c++) { const src = all.getChannelData(2 * k + c), w = wet.getChannelData(2 * k + c); for (let i = 0; i < len; i++) src[i] += w[i]; b.copyToChannel(src, c); }
    return { name: d.name, role: d.role, buffer: b };
  });
  events.sort((a, b) => a.t - b.t);
  return { stems, events };
}

// ---------------------------------------------------------------------------- the five pieces
export const SONGS = {
  // 银白 · synth pulse: the original demo — rhythmic, bright, precise
  silver: {
    title: '银白配乐 · 合成脉冲', bpm: 92, meter: 4, bars: 18, tail: 3.0, seed: 7,
    stems: [{ name: '鼓组', role: 'drums' }, { name: '镲片', role: 'cymbals' }, { name: '贝斯', role: 'bass' }, { name: '键盘', role: 'keys' }, { name: '主旋律', role: 'winds' }],
    schedule(H, b) {
      const { beat, bar, hz } = H, t0 = b * bar;
      const prog = [[50, 53, 57], [46, 50, 53], [53, 57, 60], [48, 52, 55]], ch = prog[b % 4];
      const melody = [69, 72, 74, 72, 69, 67, 65, 67, 69, 72, 77, 76, 74, 72, 69, 72];
      const intro = b < 4, verse = b >= 4 && b < 8, build = b >= 8 && b < 11, climax = b >= 11 && b < 15, brk = b === 15, outro = b >= 16;
      const lvl = intro ? 0.5 : verse ? 0.7 : build ? 0.7 + 0.1 * (b - 8) : climax ? 1.0 : brk ? 0.6 : 0.45;
      for (const m of ch) for (const det of [-9, 9]) H.tone(3, 'sawtooth', hz(m), t0, bar * 0.98, 0.045 * lvl, det > 0 ? 0.45 : -0.45,
        { detune: det, lp: 900 + 1600 * lvl, a: intro ? 1.2 : 0.4, d: 1.0, s: 0.8, r: brk ? 1.6 : 0.5, wet: 0.6 });
      if (intro || outro || brk) for (let k = 0; k < 4; k++) { const m = melody[(b * 4 + k) % 16] + (outro ? 12 : 0);
        H.tone(3, 'sine', hz(m), t0 + k * beat, beat * 1.6, 0.16, 0.35, { d: 0.6, s: 0.05, r: 0.8, wet: 0.7 });
        H.tone(3, 'sine', hz(m) * 2.76, t0 + k * beat, beat * 0.5, 0.035, 0.35, { d: 0.15, s: 0.0, r: 0.3, wet: 0.7 }); }
      if (verse || build || climax) {
        for (let k = 0; k < 4; k++) {
          H.drum(0, t0 + k * beat, 110, 42, 0.45, climax ? 0.95 : 0.8, 0, 0.05);
          if (climax && k === 2) H.drum(0, t0 + (k + 0.5) * beat, 110, 42, 0.45, 0.57, 0, 0.05);
          H.tone(2, 'sawtooth', hz(ch[0] - 12), t0 + k * beat, beat * 0.85, 0.22 * lvl, -0.15, { lp: 380 + 400 * lvl, q: 3, d: 0.25, s: 0.5, r: 0.06, wet: 0.05 });
        }
        for (let k = 0; k < 8; k++) H.hat(1, t0 + k * beat / 2, k % 2 ? 0.1 : 0.16, k % 2 ? 0.35 : -0.2);
        if (!verse) for (const k of [1, 3]) H.snare(0, t0 + k * beat, climax ? 1 : 0.8);
      }
      if (build) {
        for (let k = 0; k < 16; k++) { const m = ch[k % 3] + 12 + 12 * Math.floor(k / 6) + (b - 8) * 2;
          H.tone(3, 'triangle', hz(m), t0 + k * bar / 16, bar / 16 * 0.9, 0.08 + 0.02 * (b - 8), -0.5 + k / 16, { d: 0.08, s: 0.2, r: 0.05, wet: 0.4 }); }
        if (b === 10) for (let k = 0; k < 16; k++) H.snare(0, t0 + 2 * beat + k * beat / 8, 0.25 + 0.75 * k / 16);
      }
      if (climax) {
        if (b === 11 || b === 13) H.crash(1, t0);
        for (let k = 0; k < 8; k++) H.tone(4, 'square', hz(melody[(b * 8 + k) % 16] + 12), t0 + k * beat / 2, beat * 0.45, 0.06, 0.2, { lp: 3200, d: 0.12, s: 0.35, r: 0.08, wet: 0.35 });
        for (const m of ch) H.tone(3, 'sawtooth', hz(m + 12), t0, bar * 0.95, 0.03, -0.1, { lp: 4200, a: 0.02, d: 0.4, s: 0.6, r: 0.3, wet: 0.5 });
      }
    },
  },

  // 水墨 · guzheng and bamboo flute, D gong pentatonic, rubato; a low drum only at the turns
  ink: {
    title: '水墨配乐 · 古筝与竹笛', bpm: 66, meter: 4, bars: 13, tail: 4.5, seed: 11, reverb: 2.6,
    stems: [{ name: '古筝', role: 'strings' }, { name: '竹笛', role: 'winds' }, { name: '低鼓', role: 'drums' }, { name: '远山垫音', role: 'keys', gain: 0.6 }],
    schedule(H, b) {
      const { beat, bar, hz, rnd } = H, t0 = b * bar;
      const P = [50, 52, 54, 57, 59, 62, 64, 66, 69, 71, 74, 76, 78, 81, 83, 86];
      const pl = (i, t, v, dec = 2.6, pan = -0.25) => H.pluck(0, hz(P[Math.max(0, Math.min(P.length - 1, i))]), t, v, pan + (rnd() - 0.5) * 0.2, { dec, bright: 7, wet: 0.45 });
      // the far mountains: a soft drone on D and A
      H.tone(3, 'sine', hz(38), t0, bar, 0.05, -0.3, { a: 1.5, d: 2, s: 0.9, r: 1.5, wet: 0.7 });
      H.tone(3, 'sine', hz(45), t0, bar, 0.035, 0.3, { a: 1.8, d: 2, s: 0.9, r: 1.5, wet: 0.7 });
      if (b < 4) {                                                   // sparse plucks, a glissando closes every other bar
        for (const [k, i] of [[0, 5], [1.1, 8], [1.9, 7], [2.6, 9], [3.3, 6]]) if (rnd() < 0.85) pl(i + (b % 2), t0 + (k + rnd() * 0.15) * beat, 0.14 + 0.05 * rnd());
        if (b % 2) for (let k = 0; k < 9; k++) pl(3 + k, t0 + 3.4 * beat + k * 0.055, 0.08 + 0.01 * k, 1.8, 0.2);
      } else if (b < 10) {                                           // flute melody over a rolling arpeggio
        // rubato: the guzheng breathes with the flute instead of keeping time
        const arp = [5, 7, 8, 10, 8, 7], at_ = [0, 0.7, 1.15, 1.9, 2.5, 3.2];
        for (let k = 0; k < at_.length; k++) if (rnd() < 0.8) pl(arp[(k + b) % 6] + (b >= 7 ? 1 : 0), t0 + (at_[k] + (rnd() - 0.5) * 0.3) * beat, 0.06 + 0.03 * rnd(), 2.4);
        const phrases = [[[8, 1.5], [9, 0.5], [10, 2]], [[9, 1], [8, 1], [7, 2]], [[8, 1.5], [10, 0.5], [11, 1], [10, 1]], [[9, 2], [8, 1], [6, 1]], [[10, 1], [11, 1], [13, 2]], [[12, 1.5], [11, 0.5], [10, 2]]];
        let tt = t0; for (const [i, d] of phrases[(b - 4) % 6]) { H.flute(1, hz(P[i]), tt + 0.03, d * beat * 0.92, 0.17, 0.25); tt += d * beat; }
        if (b === 6 || b === 8) H.drum(2, t0, 85, 52, 1.4, 0.55, 0, 0.3);
        if (b === 9) for (const k of [0, 2]) H.drum(2, t0 + k * beat, 85, 52, 1.2, 0.6, 0, 0.3);
      } else if (b < 12) {                                           // the build: tremolo, high flute, an accelerating drum
        const n = 16; for (let k = 0; k < n; k++) pl(k % 2 ? 12 : 10, t0 + k * bar / n, 0.06 + 0.07 * (k / n + (b - 10)) * 0.8, 0.9, 0.1);
        H.flute(1, hz(P[b === 10 ? 13 : 14]), t0 + 0.05, bar * 0.95, 0.2, 0.25);
        const hits = b === 10 ? [0, 1, 2, 3] : [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.25, 3.5, 3.75];
        hits.forEach((k, j) => H.drum(2, t0 + k * beat, 90, 52, 0.9, 0.35 + 0.5 * j / hits.length + 0.15 * (b - 10), (j % 2 ? 0.15 : -0.15), 0.3));
      } else {                                                       // the release: one great stroke, a falling glissando, the flute fades
        H.drum(2, t0, 80, 45, 2.4, 1.0, 0, 0.45);
        for (let k = 0; k < 12; k++) pl(15 - k, t0 + 0.05 + k * 0.07, 0.13 - 0.006 * k, 3.5, 0.1 - k * 0.04);
        H.flute(1, hz(P[10]), t0 + 0.9, bar * 0.9, 0.15, 0.25);
      }
    },
  },

  // 琉璃 · dream pop: celesta arpeggios, choir swells, a half-time beat in the middle, cymbal swells into it
  glass: {
    title: '琉璃配乐 · 钟片与合唱', bpm: 84, meter: 4, bars: 16, tail: 4.5, seed: 23, reverb: 2.8,
    stems: [{ name: '钟片', role: 'keys' }, { name: '合唱', role: 'vocals' }, { name: '轻鼓', role: 'drums' }, { name: '光弦垫音', role: 'strings', gain: 0.7 }, { name: '亮镲', role: 'cymbals', gain: 0.7 }],
    schedule(H, b) {
      const { beat, bar, hz } = H, t0 = b * bar;
      const chords = [[64, 68, 71, 75], [61, 64, 68, 71], [57, 61, 64, 68], [59, 63, 66, 68]], ch = chords[b % 4];
      const body = b >= 6 && b < 14, peak = b >= 10 && b < 14;
      // celesta: an eighth-note arpeggio, two octaves up and down
      // celesta: steady eighths only while the beat is in; before and after it floats, slow and unmeasured
      const order = [0, 1, 2, 3, 2, 1, 3, 2], float = !body, pos = float ? [0, 0.85, 1.6, 2.5, 3.3] : [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
      for (let k = 0; k < pos.length; k++) { const m = ch[order[k]] + 12 + (k >= 4 && peak ? 12 : 0), t = t0 + Math.max(0, pos[k] + (float ? (H.rnd() - 0.5) * 0.35 : 0)) * beat;
        H.tone(0, 'sine', hz(m), t, beat * 1.2, 0.11, -0.4 + 0.1 * k, { d: 0.5, s: 0.05, r: 0.9, wet: 0.75 });
        H.tone(0, 'sine', hz(m) * 2.76, t, beat * 0.4, 0.025, -0.4 + 0.1 * k, { d: 0.12, s: 0.0, r: 0.4, wet: 0.75 }); }
      // bowed light pad under everything
      for (const m of ch.slice(0, 3)) H.bow(3, hz(m - 12), t0, bar * 0.98, 0.05 + (peak ? 0.03 : 0), m % 2 ? -0.5 : 0.5, { a: 1.2, lp: 1300, ens: true, wet: 0.6, vib: 6 });
      // choir from bar 4: the top of the chord; full chord at the peak
      if (b >= 4 && b < 15) for (const m of (peak ? ch : ch.slice(2))) H.choir(1, hz(m), t0, bar * 0.97, peak ? 0.075 : 0.06, (m % 3 - 1) * 0.3, { a: 0.9 });
      // half-time beat
      if (body) {
        H.drum(2, t0, 95, 45, 0.55, peak ? 0.75 : 0.55, 0, 0.1); H.drum(2, t0 + 2.5 * beat, 95, 45, 0.5, peak ? 0.6 : 0.42, 0, 0.1);
        H.rim(2, t0 + 2 * beat, peak ? 1 : 0.7);
        for (let k = 0; k < 16; k++) H.shaker(2, t0 + k * beat / 4, k % 4 === 0 ? 0.08 : 0.045, 0.4);
      }
      // cymbal swells into the beat and into the peak; a crash on arrival; ride pings at the peak
      if (b === 5 || b === 9) H.swell(4, t0, bar, 0.22, -0.2);
      if (b === 6 || b === 10) H.crash(4, t0, 0.26, 0.3, 3.2);
      if (peak) for (let k = 0; k < 4; k++) H.noise(4, t0 + k * beat + beat / 2, 0.5, 9000, 'bandpass', 0.06, 0.4, { q: 4, wet: 0.4 });
    },
  },

  // 漆金 · ceremonial orchestra: gong and timpani roll, string ostinato, brass fanfare, a tutti close
  lacquer: {
    title: '漆金配乐 · 定音鼓与铜管', bpm: 76, meter: 4, bars: 14, tail: 5.5, seed: 31, reverb: 2.4,
    stems: [{ name: '定音鼓', role: 'timpani' }, { name: '锣与镲', role: 'cymbals', gain: 0.75 }, { name: '弦乐', role: 'strings' }, { name: '铜管', role: 'winds' }, { name: '低音提琴', role: 'bass' }],
    schedule(H, b) {
      const { beat, bar, hz } = H, t0 = b * bar, D2 = hz(38), A2 = hz(45);
      const fan = [[74, 1.5], [74, 0.5], [77, 1], [76, 1], [74, 1.5], [72, 0.5], [74, 2], [69, 1], [72, 1], [74, 1], [77, 1], [81, 3], [79, 1]];
      if (b === 0) {                                       // gong, then a timpani roll swelling out of silence
        H.gong(1, t0, 0.5);
        for (let k = 0; k < 16; k++) H.timp(0, D2, t0 + 2 * beat + k * beat / 8, 0.12 + 0.5 * k / 16);
      } else if (b < 12) {
        const loud = b < 5 ? 0.35 + 0.08 * b : b < 10 ? 0.75 : 1;
        // string ostinato D–F–A–F in eighths (tremolo sixteenths at the climax)
        const os = [62, 65, 69, 65], n = b >= 10 ? 16 : 8;
        for (let k = 0; k < n; k++) H.bow(2, hz(os[k % 4] + (b >= 7 ? 12 : 0) * (k % 2)), t0 + k * bar / n, bar / n * 0.85, 0.06 * loud, -0.3, { a: 0.02, r: 0.08, s: 0.8, lp: 2600, wet: 0.3, vib: 6 });
        H.bow(4, hz(b % 2 ? 33 : 26), t0, bar * 0.96, 0.2 * loud, 0.1, { a: 0.15, lp: 700, wet: 0.25 });
        // timpani on one and three; pickups into the bar; rolls at the climax
        if (b < 10) { H.timp(0, D2, t0, 0.55 * loud); H.timp(0, A2, t0 + 2 * beat, 0.45 * loud); if (b >= 5) { H.timp(0, A2, t0 + 3.5 * beat, 0.35); H.timp(0, A2, t0 + 3.75 * beat, 0.4); } }
        else if (b === 10) for (let k = 0; k < 32; k++) H.timp(0, D2, t0 + k * bar / 32, 0.2 + 0.6 * k / 32);
        else for (let k = 0; k < 4; k++) H.timp(0, k % 2 ? A2 : D2, t0 + k * beat, 0.9);
        // brass fanfare, then sustained chords at the climax
        if (b >= 5 && b < 10) { let tt = t0, i = ((b - 5) * 3) % fan.length; while (tt < t0 + bar - 0.01) { const [m, d] = fan[i % fan.length]; H.brass(3, hz(m - 12), tt, d * beat * 0.9, 0.2, 0.2); tt += d * beat; i++; } }
        if (b >= 10) for (const m of [50, 57, 62, 65]) H.brass(3, hz(m), t0, bar * 0.95, 0.12, (m % 4 - 1.5) * 0.2, { open: 3400 });
        if (b === 5 || b === 9 || b >= 10) H.crash(1, t0, b >= 10 ? 0.34 : 0.28, -0.3, 3);
      } else if (b === 12) {                               // tutti: one stroke, everything rings out
        H.timp(0, D2, t0, 1.0); H.timp(0, A2, t0 + 0.02, 0.7); H.gong(1, t0, 0.65); H.crash(1, t0, 0.36, 0.3, 4);
        for (const m of [38, 50, 57, 62, 65, 69]) H.brass(3, hz(m), t0, bar * 1.6, 0.11, (m % 5 - 2) * 0.15, { open: 3600 });
        for (const m of [62, 65, 69, 74]) H.bow(2, hz(m), t0, bar * 1.6, 0.07, -0.3, { a: 0.05, ens: true, wet: 0.5 });
        H.bow(4, hz(26), t0, bar * 1.6, 0.22, 0.1, { a: 0.05, lp: 700 });
      }
    },
  },

  // 霓虹深井 · darksynth in E minor, 104 BPM: four-on-the-floor kick, distorted bass, arpeggios, a siren lead;
  // the build empties out for a bar before the drop lands, and a second, bigger drop follows a short break
  cyber: {
    title: '霓虹深井配乐 · 暗黑合成器', bpm: 104, meter: 4, bars: 20, tail: 3.5, seed: 2077, reverb: 2.2,
    stems: [{ name: '鼓组', role: 'drums' }, { name: '镲片', role: 'cymbals' }, { name: '贝斯', role: 'bass' }, { name: '合成器', role: 'keys' }, { name: '主音', role: 'winds' }, { name: '雨声与音效', role: 'other', gain: 0.6 }],
    schedule(H, b) {
      const { beat, bar, hz } = H, t0 = b * bar, s16 = beat / 4;
      const roots = [40, 36, 38, 35], pads = [[52, 55, 59], [48, 52, 55], [50, 54, 57], [47, 50, 54]], r = roots[b % 4], ch = pads[b % 4];
      const lead = [76, 74, 71, 74, 76, 79, 78, 74, 71, 69, 71, 74, 76, 74, 71, 67];
      const intro = b < 4, verse = b >= 4 && b < 8, build = b === 8, gap = b === 9, drop = b >= 10 && b < 14, brk = b === 14 || b === 15, drop2 = b >= 16 && b < 19, outro = b === 19;
      const big = drop || drop2;
      // rain under everything, louder in the quiet parts
      H.noise(5, t0, bar + 0.1, 5200, 'bandpass', intro || brk ? 0.05 : 0.03, 0.2, { q: 0.4, wet: 0.3, a: 0.3 });
      // pads: wide detuned saws, closed in the intro, open in the drops
      if (!gap) for (const m of ch) for (const det of [-11, 11]) H.tone(3, 'sawtooth', hz(m), t0, bar * 0.98, (big ? 0.032 : 0.04), det > 0 ? 0.5 : -0.5,
        { detune: det, lp: intro ? 700 + 250 * b : big ? 3400 : 1600, a: intro ? 1.0 : 0.25, d: 0.8, s: 0.8, r: 0.4, wet: 0.55 });
      // arpeggio: 16ths over the chord, octave up in the drops
      if (b >= 2 && !gap && !outro) for (let k = 0; k < 16; k++) { const m = ch[k % 3] + 12 * (1 + (k % 6 > 2 ? 1 : 0)) + (big ? 12 : 0) * (k % 2);
        H.tone(3, 'square', hz(m), t0 + k * s16, s16 * 0.7, (intro ? 0.025 + 0.012 * (b - 2) : 0.04) * (build ? 1 + k / 16 : 1), -0.4 + 0.8 * ((k * 5) % 16) / 15, { lp: big ? 4200 : 2200, d: 0.06, s: 0.2, r: 0.04, wet: 0.45 }); }
      // drums
      if (verse || build || big) {
        for (let k = 0; k < 4; k++) H.drum(0, t0 + k * beat, 130, 44, 0.42, big ? 1.0 : 0.85, 0, 0.04);
        if (b >= 6 || big) for (const k of [1, 3]) { H.snare(0, t0 + k * beat, big ? 1.1 : 0.8); H.noise(0, t0 + k * beat, 0.12, 1200, 'bandpass', big ? 0.4 : 0.25, -0.1, { q: 1.2, wet: 0.4 }); }
        for (let k = 0; k < (big ? 16 : 8); k++) { const st = big ? s16 : 2 * s16; H.hat(1, t0 + k * st + (big ? 0 : s16 * 2), (k % 2 ? 0.09 : 0.14), k % 2 ? 0.35 : -0.25); }
        if (b === 10 || b === 12 || b === 16 || b === 18) H.crash(1, t0, 0.36, -0.25, 3);
      }
      if (build) { for (let k = 0; k < 12; k++) H.snare(0, t0 + (k < 4 ? k * 2 * s16 : 2 * beat + (k - 4) * s16), 0.25 + 0.7 * k / 12); H.swell(5, t0, bar * 2, 0.3, 0); }   // a snare roll, 8ths then 16ths, under a riser
      if (gap) { H.swell(5, t0, bar, 0.22, 0.1); H.tone(3, 'sine', hz(88), t0 + 2 * beat, 2 * beat, 0.03, 0, { a: 1.5, d: 0.5, s: 0.9, r: 0.1, wet: 0.7 }); }
      // bass: pumping 8ths in the verse, a driving 16th figure with octave jumps in the drops
      if (verse || build) for (let k = 0; k < 8; k++) H.grit(2, hz(r), t0 + k * 2 * s16, 2 * s16 * 0.85, k % 2 ? 0.2 : 0.11, -0.1, { f0: 1600, f1: 220 });
      if (big) for (let k = 0; k < 16; k++) { if (k % 4 === 0) continue; const m = r + ([0, 12, 0, 7][k % 4] || 0) + (k >= 12 ? 3 : 0);
        H.grit(2, hz(m), t0 + k * s16, s16 * 0.8, drop2 ? 0.26 : 0.23, -0.1, { f0: drop2 ? 3600 : 3000, f1: 320, fd: 0.05 }); }
      // the siren lead
      if (big || brk) for (let k = 0; k < 8; k++) { const m = lead[(b % 2) * 8 + k] + (drop2 ? 12 : 0);
        for (const det of [-8, 8]) H.tone(4, 'sawtooth', hz(m), t0 + k * 2 * s16, 2 * s16 * (brk ? 1.6 : 0.9), brk ? 0.03 : 0.05, det * 0.03, { detune: det, lp: brk ? 1800 : 3800, q: 2, d: 0.2, s: 0.6, r: 0.12, wet: brk ? 0.7 : 0.4, vib: [5.5, 18, 0.15] }); }
      if (b === 15) H.swell(5, t0, bar, 0.28, 0);
      if (outro) { H.drum(0, t0, 120, 38, 1.6, 1.0, 0, 0.3); H.crash(1, t0, 0.34, 0.2, 4.5); H.grit(2, hz(r), t0, bar * 0.9, 0.2, 0, { f0: 1200, f1: 120, fd: 0.6, s: 0.8 });
        for (const m of [52, 55, 59, 64]) H.tone(3, 'sawtooth', hz(m), t0, bar * 1.5, 0.03, (m % 3 - 1) * 0.4, { lp: 1500, a: 0.05, d: 1.0, s: 0.7, r: 1.5, wet: 0.7 }); }
    },
  },

  // 熔炉 · industrial metal in D minor, 96 BPM: anvil strikes (a free bar's inharmonic partials 1 : 2.76 : 5.40 : 8.93),
  // distorted drop-D riffs, furnace rumble; the build hammers faster and faster, one empty bar, then the drop
  forge: {
    title: '熔炉配乐 · 工业金属', bpm: 96, meter: 4, bars: 20, tail: 4, seed: 1450, reverb: 1.8,
    stems: [{ name: '鼓组', role: 'drums' }, { name: '铁砧', role: 'cymbals' }, { name: '贝斯', role: 'bass' }, { name: '失真吉他', role: 'strings' }, { name: '低音铜管', role: 'winds' }, { name: '炉火', role: 'other', gain: 0.6 }],
    schedule(H, b) {
      const { beat, bar, hz } = H, t0 = b * bar, s16 = beat / 4;
      const anvil = (t, v, pan = 0.2) => { for (const [r, d, g] of [[1, 0.5, 1], [2.756, 0.28, 0.6], [5.404, 0.14, 0.4], [8.933, 0.07, 0.25]]) H.tone(1, 'sine', 830 * r, t, 0.02, v * g * 0.09, pan, { a: 0.001, d, s: 0.0, r: d, wet: 0.35 });
        H.noise(1, t, 0.03, 5000, 'highpass', v * 0.3, pan, { wet: 0.2 }); };
      const intro = b < 4, verse = b >= 4 && b < 8, build = b === 8, gap = b === 9, drop = b >= 10 && b < 14, brk = b === 14 || b === 15, drop2 = b >= 16 && b < 19, outro = b === 19, big = drop || drop2;
      const riff = [[38, 0, 3], [38, 3, 1], [41, 4, 2], [38, 6, 2], [43, 8, 3], [44, 11, 1], [43, 12, 2], [41, 14, 2]];
      H.noise(5, t0, bar + 0.1, 160, 'lowpass', intro || brk ? 0.09 : 0.05, 0, { q: 0.7, wet: 0.2, a: 0.5 });                 // the furnace
      if (intro) { anvil(t0 + 2 * beat, 0.5 + 0.1 * b); if (b >= 2) anvil(t0 + 3.5 * beat, 0.35, -0.3); H.bow(3, hz(38), t0, bar, 0.05 + 0.02 * b, 0, { a: 0.8, lp: 500 + 200 * b, wet: 0.4 }); }
      if (verse || big) {
        for (const k of big ? [0, 1.5, 2, 3, 3.5] : [0, 2.5]) H.drum(0, t0 + k * beat, 120, 42, 0.45, big ? 1.0 : 0.9, 0, 0.05);
        for (const k of [1, 3]) H.snare(0, t0 + k * beat, big ? 1.2 : 0.9);
        for (let k = 0; k < 8; k++) H.hat(0, t0 + k * 2 * s16, k % 2 ? 0.08 : 0.12, 0.3);
        for (const [m, st, ln] of riff) { const f = hz(m + (drop2 ? 2 : 0)); H.grit(2, f / 2, t0 + st * s16, ln * s16 * 0.9, big ? 0.24 : 0.18, -0.05, { f0: big ? 2600 : 1600, f1: 260, fd: 0.06 });
          for (const iv of [0, 7, 12]) H.grit(3, f * Math.pow(2, iv / 12), t0 + st * s16, ln * s16 * 0.92, big ? 0.06 : 0.045, iv ? 0.45 : -0.45, { f0: big ? 4200 : 2600, f1: 900, fd: 0.1, s: 0.8 }); }
        for (const k of big ? [0, 1, 2, 3] : [0, 2]) anvil(t0 + k * beat + (big ? beat * 0.5 : beat), big ? 0.9 : 0.6, (k % 2 ? 0.4 : -0.4));
        if (big) for (const m of [50, 53, 57]) H.brass(4, hz(m - 12 + (drop2 ? 2 : 0)), t0, bar * 0.95, 0.09, (m % 3 - 1) * 0.3, { open: 1800 });
        if (b === 10 || b === 12 || b === 16 || b === 18) H.crash(0, t0, 0.34, -0.25, 3);
      }
      if (build) { for (let k = 0; k < 16; k++) anvil(t0 + (k < 8 ? k * 2 * s16 : 2 * beat + (k - 8) * s16), 0.4 + 0.6 * k / 16, (k % 2 ? 0.3 : -0.3)); H.swell(5, t0, bar * 2, 0.3, 0);
        H.grit(2, hz(26), t0, bar * 0.95, 0.12, 0, { f0: 400, f1: 3000, fd: 2.4, s: 0.9 }); }
      if (gap) { H.noise(5, t0, bar, 120, 'lowpass', 0.12, 0, { a: 0.2, wet: 0.3 }); anvil(t0 + 3.75 * beat, 1.0); }
      if (brk) { anvil(t0, 0.7); anvil(t0 + 2.5 * beat, 0.5, -0.3); H.bow(3, hz(b === 14 ? 38 : 41), t0, bar, 0.08, 0, { a: 0.4, lp: 900, wet: 0.5 }); if (b === 15) H.swell(5, t0, bar, 0.28, 0); }
      if (outro) { H.drum(0, t0, 110, 36, 1.8, 1.0, 0, 0.3); H.gong(1, t0, 0.5); H.crash(0, t0, 0.34, 0.2, 4.5); anvil(t0, 1.0); H.grit(2, hz(19), t0, bar * 0.9, 0.22, 0, { f0: 1500, f1: 100, fd: 0.8, s: 0.8 }); }
    },
  },

  // 引力深空 · cinematic space ambient in C minor, 70 BPM: sub-bass heartbeats, choir and string pads, celesta stars;
  // before the drop a chirp — the arpeggio rises and quickens as two bodies spiral in — then the merger lands
  void: {
    title: '引力深空配乐 · 太空氛围', bpm: 70, meter: 4, bars: 18, tail: 6, seed: 404, reverb: 4.0,
    stems: [{ name: '低频心跳', role: 'drums' }, { name: '合唱', role: 'winds' }, { name: '弦乐铺底', role: 'strings' }, { name: '钟片', role: 'keys' }, { name: '啁啾与回响', role: 'other', gain: 0.7 }],
    schedule(H, b) {
      const { beat, bar, hz } = H, t0 = b * bar;
      const prog = [[48, 55, 63], [44, 51, 60], [46, 53, 62], [43, 50, 58]], ch = prog[b % 4];
      const calm = b < 6, rise = b >= 6 && b < 8, chirp = b === 8, gap = b === 9, merge = b >= 10 && b < 14, after = b >= 14;
      if (!gap) for (const m of ch) H.bow(2, hz(m), t0, bar * 1.02, merge ? 0.07 : 0.05, (m % 3 - 1) * 0.5, { a: calm ? 2.0 : 0.6, lp: merge ? 3200 : 1400, wet: 0.7, ens: true });
      if (b >= 2 && !gap) for (const m of [ch[1] + 12, ch[2] + 12]) H.choir(1, hz(m), t0, bar, merge ? 0.06 : 0.04, m % 2 ? 0.4 : -0.4);
      // heartbeats: a sub thump pair, quickening into the merger
      if (b >= 2 && !gap && !chirp) { const n = merge ? 4 : rise ? 2 : 1; for (let k = 0; k < n; k++) { const t = t0 + k * bar / n; H.drum(0, t, 70, 30, 1.2, merge ? 1.0 : 0.7, 0, 0.25); H.drum(0, t + beat * 0.35, 66, 30, 0.9, merge ? 0.6 : 0.4, 0, 0.25); }
        if (merge) for (let k = 0; k < 8; k++) H.shaker(0, t0 + k * beat / 2, 0.05, 0.3); }
      // celesta: stars, sparse and high
      if (!gap) for (let k = 0; k < (merge ? 8 : 4); k++) { const m = ch[k % 3] + 24 + (k % 2) * 12; H.pluck(3, hz(m), t0 + k * bar / (merge ? 8 : 4) + beat * 0.25, 0.05, (k % 2 ? 0.5 : -0.5), { dec: 2.4, bright: 6, wet: 0.7 }); }
      // the chirp: an arpeggio that climbs and quickens — f ∝ τ^(-3/8)
      if (chirp || (rise && b === 7)) { const T = chirp ? bar : bar * 0.5, n = chirp ? 40 : 12, st = chirp ? t0 : t0 + bar * 0.5;
        let acc = 0; for (let k = 0; k < n; k++) { const tau = 1 - k / n, dtk = T / n * Math.pow(tau + 0.05, 0.9) * 1.6; const f = 220 * Math.pow(tau + 0.02, -0.375);
          if (acc < T) H.tone(4, 'sine', f, st + acc, dtk * 0.9, 0.05 + 0.05 * (1 - tau), Math.sin(k * 1.3) * 0.6, { a: 0.005, d: 0.1, s: 0.5, r: 0.05, wet: 0.5 }); acc += dtk; } }
      if (gap) { H.tone(4, 'sine', hz(36), t0, bar * 0.5, 0.05, 0, { a: 0.02, d: 0.5, s: 0.6, r: 0.4, wet: 0.8 }); }
      if (b === 10) { H.drum(0, t0, 90, 26, 3.5, 1.0, 0, 0.4); H.gong(4, t0, 0.5); H.crash(4, t0, 0.3, 0, 5); }
      if (merge) H.tone(4, 'sine', hz(24), t0, bar, 0.12, 0, { a: 0.05, d: 0.6, s: 0.8, r: 0.5, wet: 0.2 });
      if (after) { H.pluck(3, hz(ch[2] + 24), t0, 0.04, 0.3, { dec: 4, bright: 5, wet: 0.8 }); if (b === 17) H.drum(0, t0, 60, 28, 3.0, 0.7, 0, 0.5); }
    },
  },

  // 冰湖极光 · Nordic ambient in D dorian, 76 BPM: glass bells, bowed strings, a choir, frame drums; ice cracks on the
  // off-beats; the aurora's substorm is the drop — toms, choir wide open, a brass swell
  ice: {
    title: '冰湖极光配乐 · 北欧氛围', bpm: 76, meter: 4, bars: 19, tail: 5, seed: 616, reverb: 3.4,
    stems: [{ name: '框鼓', role: 'drums' }, { name: '冰裂与镲', role: 'cymbals', gain: 0.7 }, { name: '弦乐', role: 'strings' }, { name: '玻璃钟', role: 'keys' }, { name: '合唱', role: 'winds' }, { name: '风', role: 'other', gain: 0.6 }],
    schedule(H, b) {
      const { beat, bar, hz, rnd } = H, t0 = b * bar;
      const prog = [[50, 57, 64, 65], [48, 55, 62, 64], [46, 53, 62, 65], [45, 52, 57, 64]], ch = prog[b % 4];
      const intro = b < 4, verse = b >= 4 && b < 9, build = b === 9, gap = b === 10, storm = b >= 11 && b < 15, settle = b >= 15;
      const crack = (t, v) => { H.noise(1, t, 0.04, 3200 + 3000 * rnd(), 'bandpass', v * 0.4, (rnd() - 0.5) * 1.4, { q: 4, wet: 0.5 }); H.tone(1, 'sine', 1800 + 1400 * rnd(), t, 0.01, v * 0.05, 0, { a: 0.001, d: 0.06, s: 0, r: 0.05, wet: 0.6 }); };
      H.surf(5, t0, bar + 0.5, intro ? 0.12 : 0.07, (b % 2 - 0.5) * 0.8);
      if (!gap) for (const m of ch.slice(0, 3)) H.bow(2, hz(m - (storm ? 0 : 12)), t0, bar * 1.02, storm ? 0.07 : 0.05, (m % 3 - 1) * 0.4, { a: intro ? 1.6 : 0.5, lp: storm ? 3000 : 1300, wet: 0.6, ens: true, vib: 4 });
      if (!gap) { const pat = [0, 2, 1, 3, 2, 1, 3, 0]; for (let k = 0; k < (storm ? 8 : 4); k++) H.pluck(3, hz(ch[pat[k] % 4] + 24), t0 + k * bar / (storm ? 8 : 4), 0.06, -0.4 + 0.8 * (k % 4) / 3, { dec: 3, bright: 7, wet: 0.65 }); }
      if (b >= 3 && !gap) for (const m of [ch[1] + 12, ch[3] + 12]) H.choir(4, hz(m), t0, bar, storm ? 0.07 : 0.035, m % 2 ? 0.45 : -0.45);
      if (!intro && !gap) for (const k of [1.5, 3.5]) if (rnd() < 0.7) crack(t0 + k * beat, verse ? 0.5 : 0.8);
      if (verse) { H.drum(0, t0, 95, 55, 0.9, 0.55, -0.2, 0.3); H.drum(0, t0 + 2.5 * beat, 85, 50, 0.8, 0.4, 0.2, 0.3); }
      if (build) { for (let k = 0; k < 12; k++) H.drum(0, t0 + (k < 4 ? k * beat / 2 : 2 * beat + (k - 4) * beat / 4), 110, 60, 0.5, 0.3 + 0.6 * k / 12, (k % 2 ? 0.3 : -0.3), 0.3); H.swell(5, t0, bar * 2, 0.25, 0); }
      if (gap) { H.choir(4, hz(74), t0, bar, 0.03, 0); crack(t0 + 3.5 * beat, 1.0); }
      if (storm) { for (const k of [0, 1.5, 2, 3, 3.5]) H.drum(0, t0 + k * beat, 100, 48, 0.7, 0.95, (k % 2 ? 0.3 : -0.3), 0.35); for (const k of [1, 3]) H.drum(0, t0 + k * beat, 180, 120, 0.25, 0.6, 0.1, 0.4);
        for (const m of [50, 57, 62]) H.brass(4, hz(m), t0, bar * 0.95, 0.06, (m % 3 - 1) * 0.3, { open: 2200 });
        if (b === 11 || b === 13) H.crash(1, t0, 0.3, -0.2, 4); }
      if (settle) { if (b === 18) { H.drum(0, t0, 80, 40, 2.4, 0.8, 0, 0.5); H.crash(1, t0, 0.25, 0.2, 5); } }
    },
  },

  // 沙丘天文台 · desert electronica in E phrygian dominant, 98 BPM: hand drums, a ney-like flute, a drone, radio
  // pings; after a held breath the drop brings the kick and a gritty bass under the flute
  dune: {
    title: '沙丘天文台配乐 · 沙漠电子', bpm: 98, meter: 4, bars: 20, tail: 4, seed: 808, reverb: 2.6,
    stems: [{ name: '手鼓', role: 'drums' }, { name: '沙锤与镲', role: 'cymbals', gain: 0.7 }, { name: '贝斯与持续音', role: 'bass' }, { name: '射电脉冲', role: 'keys' }, { name: '笛', role: 'winds' }, { name: '风沙', role: 'other', gain: 0.6 }],
    schedule(H, b) {
      const { beat, bar, hz, rnd } = H, t0 = b * bar, s16 = beat / 4;
      const sc = [40, 41, 44, 45, 47, 48, 50, 52, 53, 56, 57, 59, 60, 62, 64];
      const intro = b < 4, verse = b >= 4 && b < 8, build = b === 8, gap = b === 9, drop = b >= 10 && b < 14, brk = b === 14 || b === 15, drop2 = b >= 16 && b < 19, outro = b === 19, big = drop || drop2;
      H.surf(5, t0, bar + 0.4, intro || brk ? 0.1 : 0.06, Math.sin(b) * 0.6);
      if (!gap) H.tone(2, 'sawtooth', hz(28), t0, bar * 1.02, 0.05, 0, { lp: 300, a: 0.5, d: 1, s: 0.9, r: 0.4, wet: 0.3 });
      // radio pings: a sine blip at the pulsar's period, quickening as the music builds
      if (!gap) { const n = big ? 8 : intro ? 2 : 4; for (let k = 0; k < n; k++) H.tone(3, 'sine', hz(88 + (k % 3) * 5), t0 + k * bar / n + s16, 0.03, 0.035, (k % 2 ? 0.6 : -0.6), { a: 0.002, d: 0.08, s: 0.1, r: 0.06, wet: 0.6 }); }
      // the flute: a modal line, ornamented with grace notes
      const line = [[52, 3], [53, 1], [52, 2], [50, 2], [48, 4], [47, 2], [48, 1], [50, 1], [52, 4], [56, 2], [53, 2], [52, 6]];
      if (b >= 2 && !gap && !build) { let tt = 0, i = (b * 3) % line.length; while (tt < 16) { const [m, d] = line[i % line.length]; const f = hz(m + 12 + (drop2 ? 12 : 0));
          H.flute(4, f, t0 + tt * s16, d * s16 * 0.95, big ? 0.09 : 0.07, 0.15); if (d >= 3) H.flute(4, f * Math.pow(2, 1 / 12), t0 + tt * s16 - 0.04, 0.035, 0.03, 0.15); tt += d; i++; } }
      // hand drums: doum and tek
      if (!intro && !gap) { const pat = [[0, 'D'], [1.5, 'T'], [2, 'D'], [3, 'T'], [3.5, 'T']]; for (const [k, ty] of pat) { const t = t0 + k * beat;
          if (ty === 'D') H.drum(0, t, 140, 80, 0.35, 0.65, -0.1, 0.12); else { H.drum(0, t, 420, 300, 0.06, 0.35, 0.2, 0.1); H.rim(0, t, 0.6); } }
        for (let k = 0; k < 16; k++) if (k % 2 || big) H.shaker(1, t0 + k * s16, k % 4 === 2 ? 0.07 : 0.04, 0.4); }
      if (big) { for (let k = 0; k < 4; k++) H.drum(0, t0 + k * beat, 125, 42, 0.42, 1.0, 0, 0.04);
        for (let k = 0; k < 16; k++) { if (k % 4 === 0) continue; const m = 28 + [0, 0, 12, 1][k % 4] + (k >= 12 ? 4 : 0); H.grit(2, hz(m), t0 + k * s16, s16 * 0.8, drop2 ? 0.22 : 0.19, -0.05, { f0: drop2 ? 3000 : 2400, f1: 300, fd: 0.05 }); }
        if (b === 10 || b === 12 || b === 16 || b === 18) H.crash(1, t0, 0.3, -0.25, 3); }
      if (build) { for (let k = 0; k < 16; k++) H.drum(0, t0 + k * s16, 160, 90, 0.2, 0.25 + 0.6 * k / 16, (k % 2 ? 0.3 : -0.3), 0.15); H.swell(5, t0, bar * 2, 0.28, 0); }
      if (gap) { H.flute(4, hz(64), t0, bar * 0.8, 0.07, 0); }
      if (outro) { H.drum(0, t0, 110, 36, 1.8, 1.0, 0, 0.3); H.crash(1, t0, 0.3, 0.2, 4.5); H.tone(2, 'sawtooth', hz(28), t0, bar * 1.5, 0.06, 0, { lp: 400, a: 0.05, d: 1.0, s: 0.7, r: 1.5, wet: 0.5 }); }
    },
  },

  // 春日桃花溪 · guzheng and bamboo flute in G gong pentatonic, 84 BPM: the zheng ripples like the stream, the dizi
  // sings an eight-bar spring tune; a hush of one held flute note, then the climax — drums, strings doubling the tune
  // an octave below, a gong — and the zheng's glissandi pour down like a branch shedding petals
  peach: {
    title: '春日桃花溪配乐 · 古筝与竹笛', bpm: 84, meter: 4, bars: 20, tail: 5, seed: 1010, reverb: 2.8,
    stems: [{ name: '鼓与木鱼', role: 'drums' }, { name: '碰铃与锣', role: 'cymbals', gain: 0.6 }, { name: '古筝', role: 'keys' }, { name: '竹笛', role: 'winds' }, { name: '弦乐', role: 'strings' }, { name: '溪水', role: 'other', gain: 0.55 }],
    schedule(H, b) {
      const { beat, bar, hz } = H, t0 = b * bar;
      const prog = [[43, 50, 55, 59], [40, 47, 52, 55], [36, 43, 48, 52], [38, 45, 50, 54]], ch = prog[b % 4];
      const mel = [[[74, 1.5], [76, 0.5], [74, 1], [71, 1]], [[69, 1], [71, 0.5], [69, 0.5], [67, 2]], [[71, 1], [74, 1], [76, 1], [79, 1]], [[76, 3], [74, 1]],
        [[79, 1.5], [81, 0.5], [79, 1], [76, 1]], [[74, 1], [76, 0.5], [74, 0.5], [71, 2]], [[69, 1], [71, 1], [74, 1], [71, 0.5], [69, 0.5]], [[67, 4]]];
      const intro = b < 4, A = b >= 4 && b < 8, B = b >= 8 && b < 12, gap = b === 12, peak = b >= 13 && b < 18, outro = b >= 18;
      H.surf(5, t0, bar + 0.4, intro || outro ? 0.09 : 0.06, Math.sin(b * 1.3) * 0.5);
      if (!gap) { const pat = [0, 1, 2, 3, 2, 3, 1, 2], n = intro || outro ? 4 : 8;
        for (let k = 0; k < n; k++) H.zheng(2, ch[pat[k]] + 12 + (peak && k >= 4 ? 12 : 0), t0 + k * bar / n + (k % 2 ? 0.015 : 0), peak ? 0.12 : 0.09, -0.35 + 0.1 * (k % 3)); }
      if (b === 3 || b === 11 || b === 15 || b === 17) { const g = [88, 86, 83, 81, 79, 76, 74, 71, 69, 67]; for (let k = 0; k < g.length; k++) H.zheng(2, g[k], t0 + 3 * beat + k * 0.055, 0.075, 0.25 - k * 0.05); }   // a glissando poured down the strings
      if (A || B || peak) { let tt = 0; for (const [m, d] of mel[(b - (peak ? 13 : 4)) % 8]) { H.dizi(3, m, t0 + tt * beat, d * beat * 0.95, peak ? 0.13 : 0.11, 0.15); tt += d; } }
      if (gap) H.dizi(3, 79, t0, bar * 0.85, 0.1, 0.1);
      if (b >= 4 && !gap) for (const m of ch.slice(0, 3)) H.bow(4, hz(m + 12), t0, bar * 1.02, peak ? 0.065 : 0.04, (m % 3 - 1) * 0.4, { a: 0.6, lp: peak ? 2600 : 1500, wet: 0.6, ens: true });
      if (peak) { let tt = 0; for (const [m, d] of mel[(b - 13) % 8]) { H.violin(4, m - 12, t0 + tt * beat, d * beat * 0.97, 0.075, -0.2); tt += d; } }
      if (A) for (const k of [0, 2, 2.5]) H.rim(0, t0 + k * beat, 0.5);
      if (B) { for (const k of [0, 1.5, 2, 3]) H.drum(0, t0 + k * beat, 120, 70, 0.4, 0.5 + 0.1 * (b - 8), -0.1, 0.2); for (let k = 0; k < 8; k++) H.rim(0, t0 + k * beat / 2, 0.35);
        if (b === 11) { for (let k = 0; k < 8; k++) H.drum(0, t0 + 2 * beat + k * beat / 4, 140, 80, 0.25, 0.4 + 0.6 * k / 8, (k % 2 ? 0.3 : -0.3), 0.2); H.swell(1, t0, bar, 0.2, 0); } }
      if (peak) { for (const k of [0, 1, 1.5, 2, 3, 3.5]) H.drum(0, t0 + k * beat, k % 1 ? 150 : 100, k % 1 ? 90 : 52, 0.45, 0.85, (k % 1 ? 0.2 : -0.2), 0.25);
        for (const k of [1, 3]) H.tone(1, 'sine', 2637, t0 + k * beat, 0.02, 0.05, 0.3, { a: 0.001, d: 0.4, s: 0, r: 0.3, wet: 0.5 });
        if (b === 13) { H.drum(0, t0, 80, 36, 1.6, 1.0, 0, 0.3); H.gong(1, t0, 0.5); H.crash(1, t0, 0.25, -0.2, 3.5); } }
      if (outro) { H.zheng(2, 55, t0, 0.1, 0); if (b === 19) { H.zheng(2, 43, t0, 0.12, -0.2); H.gong(1, t0, 0.3); } }
    },
  },

  // 深海珊瑚礁 · deep-sea ambient in D lydian, 72 BPM: a sub drone, celesta like points of bioluminescence, a choir,
  // soft sub pulses for the jellies' beat; a whale calls in the hush, then the climax — toms, choir and celesta at full
  reef: {
    title: '深海珊瑚礁配乐 · 深海氛围', bpm: 72, meter: 4, bars: 20, tail: 6, seed: 1111, reverb: 4.2,
    stems: [{ name: '低频脉冲', role: 'drums' }, { name: '水泡与镲', role: 'cymbals', gain: 0.6 }, { name: '深海持续音', role: 'bass' }, { name: '钢片琴', role: 'keys' }, { name: '合唱', role: 'winds' }, { name: '鲸歌与水流', role: 'other', gain: 0.7 }],
    schedule(H, b) {
      const { beat, bar, hz, rnd } = H, t0 = b * bar;
      const prog = [[50, 57, 64, 68], [47, 54, 62, 66], [45, 52, 59, 64], [43, 50, 59, 66]], ch = prog[b % 4];
      const intro = b < 4, verse = b >= 4 && b < 9, build = b === 9, gap = b === 10, peak = b >= 11 && b < 16, settle = b >= 16;
      H.surf(5, t0, bar + 0.5, 0.07, Math.sin(b) * 0.6);
      if (!gap) H.tone(2, 'sine', hz(ch[0] - 24), t0, bar * 1.02, peak ? 0.16 : 0.12, 0, { a: 0.8, d: 1, s: 0.9, r: 0.8, wet: 0.3 });
      if (!gap) for (const m of ch.slice(1, 4)) H.bow(2, hz(m - 12), t0, bar * 1.02, peak ? 0.05 : 0.03, (m % 3 - 1) * 0.5, { a: 1.2, lp: peak ? 2000 : 900, wet: 0.7, ens: true });
      // bubbles: tiny rising sine chirps
      for (let k = 0; k < (peak ? 6 : 3); k++) { const t = t0 + rnd() * bar, f = 900 + 1600 * rnd(); H.tone(1, 'sine', f, t, 0.03, 0.025, (rnd() - 0.5) * 1.4, { a: 0.002, d: 0.05, s: 0, r: 0.04, wet: 0.6, glide: [f * 2.2, 0.05] }); }
      // celesta: lights in the dark
      if (!gap) { const pat = [3, 1, 2, 0, 2, 3, 1, 2], n = peak ? 8 : intro ? 3 : 4; for (let k = 0; k < n; k++) { const m = ch[pat[k % 8]] + 24; H.ev(3, m, t0 + k * bar / n + beat * 0.25, 1.5, 0.08); H.pluck(3, hz(m), t0 + k * bar / n + beat * 0.25, 0.05, -0.5 + (k % 4) / 3, { dec: 2.8, bright: 6, wet: 0.75 }); } }
      if (b >= 3 && !gap) for (const m of [ch[2], ch[3]]) { H.ev(4, m, t0, bar, 0.04); H.choir(4, hz(m), t0, bar, peak ? 0.065 : 0.035, m % 2 ? 0.45 : -0.45); }
      // the jellies' beat: a soft sub pulse every two beats, toms at the climax
      if (verse || peak || build) for (let k = 0; k < 4; k += 2) H.drum(0, t0 + k * beat, 70, 34, 0.9, verse ? 0.6 : 0.85, 0, 0.3);
      if (build) { for (let k = 0; k < 12; k++) H.drum(0, t0 + (k < 4 ? k * beat / 2 : 2 * beat + (k - 4) * beat / 4), 140, 80, 0.3, 0.3 + 0.6 * k / 12, (k % 2 ? 0.3 : -0.3), 0.3); H.swell(1, t0, bar * 2, 0.22, 0); }
      if (gap) { H.tone(5, 'sine', 220, t0 + 0.2, 2.4, 0.07, -0.3, { a: 0.6, d: 1, s: 0.8, r: 0.8, wet: 0.8, glide: [330, 1.6] }); H.tone(5, 'sine', 300, t0 + 2.6, 1.4, 0.06, 0.3, { a: 0.4, d: 0.6, s: 0.7, r: 0.6, wet: 0.8, glide: [180, 1.3] }); }
      if (peak) { for (const k of [0, 1.5, 2, 3, 3.5]) H.drum(0, t0 + k * beat, 110, 46, 0.7, 0.9, (k % 2 ? 0.3 : -0.3), 0.35);
        if (b === 11) { H.drum(0, t0, 70, 28, 2.6, 1.0, 0, 0.4); H.gong(1, t0, 0.45); H.crash(1, t0, 0.22, 0, 4.5); }
        if (b === 13) H.crash(1, t0, 0.18, -0.2, 3.5);
        if (b % 2) H.tone(5, 'sine', 260, t0 + bar * 0.5, 1.8, 0.05, 0.4, { a: 0.4, d: 0.6, s: 0.7, r: 0.6, wet: 0.8, glide: [390, 1.4] }); }
      if (settle && b === 19) { H.drum(0, t0, 60, 28, 3.0, 0.7, 0, 0.5); H.pluck(3, hz(74 + 12), t0, 0.05, 0.2, { dec: 5, bright: 5, wet: 0.85 }); }
    },
  },

  // 火树银花 · 打铁花 — festival percussion in D gong pentatonic, 116 BPM: the big drum (堂鼓), cymbals and a gong, a
  // suona-like reed on the tune, a sheng's held chords; the crackle of iron on every strike. A drum roll opens it, a
  // silence holds the breath, then the climax — the whole band and the sparks all at once
  ironflower: {
    title: '火树银花配乐 · 打铁花鼓乐', bpm: 116, meter: 4, bars: 28, tail: 5, seed: 1212, reverb: 2.2,
    stems: [{ name: '堂鼓', role: 'drums' }, { name: '铙钹与锣', role: 'cymbals', gain: 0.65 }, { name: '低音', role: 'bass' }, { name: '唢呐', role: 'winds' }, { name: '笙', role: 'strings' }, { name: '铁花声', role: 'other', gain: 0.7 }],
    schedule(H, b) {
      const { beat, bar, hz, rnd } = H, t0 = b * bar, s16 = beat / 4;
      const prog = [[50, 57, 62, 66], [47, 54, 59, 62], [45, 52, 57, 62], [43, 50, 55, 59]], ch = prog[b % 4];
      const mel = [[[74, 1], [76, 0.5], [78, 0.5], [81, 1], [78, 1]], [[76, 1], [74, 0.5], [71, 0.5], [74, 2]], [[78, 0.5], [81, 0.5], [83, 1], [81, 1], [78, 1]], [[76, 1.5], [78, 0.5], [74, 2]],
        [[81, 1], [83, 0.5], [86, 0.5], [83, 1], [81, 1]], [[78, 1], [81, 0.5], [78, 0.5], [76, 2]], [[74, 0.5], [76, 0.5], [78, 1], [76, 0.5], [74, 0.5], [71, 1]], [[74, 4]]];
      const intro = b < 4, A = b >= 4 && b < 12, B = b >= 12 && b < 15, gap = b === 15 || b === 16, peak = b >= 17 && b < 25, outro = b >= 25;
      const crackle = (t, v, n = 14) => { for (let k = 0; k < n; k++) H.noise(5, t + rnd() * 0.9 * (k / n + 0.2), 0.012 + 0.02 * rnd(), 2500 + 5000 * rnd(), 'bandpass', v * (0.3 + 0.7 * rnd()), (rnd() - 0.5) * 1.6, { q: 2, wet: 0.35 }); };
      const big = (t, v) => { H.ev(0, 36, t, 0.5, v); H.drum(0, t, 95, 45, 0.6, v, -0.05, 0.2); };
      if (intro) { const n = 4 + b * 4; for (let k = 0; k < n; k++) big(t0 + k * bar / n, 0.35 + 0.15 * b + 0.2 * (k / n)); if (b === 3) { H.crash(1, t0 + 3.5 * beat, 0.2, 0.2, 1.5); crackle(t0 + 3.75 * beat, 0.25); } }
      if (A || peak) { for (const k of [0, 1, 2, 2.5, 3]) big(t0 + k * beat, k === 0 ? 1.0 : 0.7); for (const k of [1, 3]) { H.ev(1, 49, t0 + k * beat, 0.4, 0.5); H.noise(1, t0 + k * beat, 0.35, 4200, 'bandpass', 0.22, k === 1 ? -0.35 : 0.35, { q: 1.4, wet: 0.3 }); }
        crackle(t0 + 0.28, peak ? 0.35 : 0.22, peak ? 18 : 10); if (peak) crackle(t0 + 2 * beat + 0.28, 0.3, 12); }
      if (A || peak) { let tt = 0; for (const [m, d] of mel[(b - (peak ? 17 : 4)) % 8]) { H.ev(3, m, t0 + tt * beat, d * beat, 0.12); H.brass(3, hz(m), t0 + tt * beat, d * beat * 0.92, peak ? 0.12 : 0.1, 0.12, { open: 3400 }); tt += d; } }
      if (b >= 4 && !gap) for (const m of ch) { H.ev(4, m + 12, t0, bar, 0.04); H.tone(4, 'sawtooth', hz(m + 12), t0, bar * 0.98, 0.022, (m % 3 - 1) * 0.4, { lp: 1800, a: 0.15, d: 0.4, s: 0.8, r: 0.2, wet: 0.4 }); }
      if (!intro && !gap) for (const k of [0, 2]) H.tone(2, 'triangle', hz(ch[0] - 12), t0 + k * beat, beat * 1.8, 0.16, 0, { lp: 500, a: 0.01, d: 0.3, s: 0.6, r: 0.1, wet: 0.1 });
      if (B) { const n = (b - 11) * 3; for (let k = 0; k < n; k++) big(t0 + k * bar / n, 0.26 + 0.07 * (b - 12) + 0.1 * k / n); for (let k = 0; k < 8; k++) H.noise(1, t0 + k * beat / 2, 0.1, 5000, 'bandpass', 0.04 + 0.012 * (b - 12), 0.2, { q: 1.2, wet: 0.2 });
        if (b === 14) { for (let k = 0; k < 8; k++) big(t0 + 2 * beat + k * s16, 0.22 + 0.25 * k / 8); } }
      if (b === 16) { H.swell(1, t0 + bar * 0.5, bar * 0.5, 0.1, 0); crackle(t0 + 3.6 * beat, 0.08, 5); }   // the hush before the iron flies: almost nothing
      if (peak) { if (b === 17) { H.drum(0, t0, 80, 32, 1.8, 1.0, 0, 0.3); H.gong(1, t0, 0.55); H.crash(1, t0, 0.3, -0.2, 4); crackle(t0 + 0.28, 0.5, 40); }
        if (b === 21) { H.gong(1, t0, 0.4); H.crash(1, t0, 0.25, 0.2, 3); }
        for (let k = 0; k < 8; k++) H.noise(1, t0 + k * beat / 2 + beat / 4, 0.06, 7000, 'highpass', 0.06, 0.4, { wet: 0.1 }); }
      if (outro) { if (b === 25) { big(t0, 1.0); H.crash(1, t0, 0.25, 0, 3); crackle(t0 + 0.28, 0.4, 24); } if (b === 27) { H.gong(1, t0, 0.45); big(t0, 0.9); crackle(t0 + 0.28, 0.25, 12); } }
    },
  },

  // ======================================================================== the ten instrumental programs
  // 抒情钢琴 · solo piano in D major, 60 BPM: left-hand broken chords under a right-hand song, the pedal down, a
  // breath between phrases (bars 3, 7, 11 end on a held note and a rest)
  p_piano: {
    title: '月湾余波 · 抒情钢琴', bpm: 60, meter: 4, bars: 14, tail: 6, seed: 101, reverb: 3.2,
    stems: [{ name: '钢琴', role: 'keys' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar;
      const prog = [[50, 57, 62, 66], [47, 54, 59, 62], [43, 50, 55, 59], [45, 52, 57, 61], [50, 57, 62, 66], [42, 49, 54, 57], [43, 50, 55, 59], [45, 52, 57, 61],
        [47, 54, 59, 62], [43, 50, 55, 59], [38, 45, 50, 54], [45, 52, 57, 61], [43, 50, 55, 59], [50, 57, 62, 66]][b];
      const mel = [[[74, 0, 1.5], [73, 1.5, 0.5], [71, 2, 1], [69, 3, 1]], [[71, 0, 2], [74, 2, 1], [78, 3, 1]], [[76, 0, 1.5], [74, 1.5, 0.5], [71, 2, 2]], [[73, 0, 3]],
        [[74, 0, 1], [76, 1, 1], [78, 2, 1.5], [81, 3.5, 0.5]], [[78, 0, 2], [76, 2, 1], [73, 3, 1]], [[74, 0, 1.5], [71, 1.5, 0.5], [74, 2, 1], [79, 3, 1]], [[76, 0, 3]],
        [[78, 0, 1], [79, 1, 1], [81, 2, 2]], [[83, 0, 1.5], [81, 1.5, 0.5], [79, 2, 1], [76, 3, 1]], [[78, 0, 1], [74, 1, 1], [76, 2, 1], [78, 3, 1]], [[76, 0, 3]],
        [[74, 0, 1.5], [76, 1.5, 0.5], [74, 2, 2]], [[74, 0, 4]]][b];
      const pat = [0, 1, 2, 3, 2, 1, 2, 3];
      for (let k = 0; k < 8; k++) { if (b === 13 && k > 0) break; const m = prog[pat[k]]; H.piano(0, m, t0 + k * beat / 2 + (k % 2 ? 0.02 : 0), beat * 1.5, (k === 0 ? 0.11 : 0.075), -0.25, { dec: 3.2 }); }
      for (const [m, st, ln] of mel) H.piano(0, m, t0 + st * beat + 0.015, ln * beat, 0.13 + 0.02 * Math.sin(b + st), 0.2, { dec: 2.8, bright: 3 });
      if (b === 13) for (const m of [62, 66, 69, 74]) H.piano(0, m, t0 + 0.4 + (m - 62) * 0.03, bar * 1.5, 0.08, 0.1, { dec: 5 });
    },
  },

  // 弦乐室内乐 · string trio in G minor, 72 BPM: the theme is passed violin → viola → cello → all three; while one
  // sings the line, the others hold long bowed chords under it
  p_chamber: {
    title: '弓弦长廊 · 弦乐三重奏', bpm: 72, meter: 4, bars: 14, tail: 4, seed: 102, reverb: 2.6,
    stems: [{ name: '小提琴', role: 'strings' }, { name: '中提琴', role: 'strings' }, { name: '大提琴', role: 'strings' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar;
      const ch = [[43, 50, 58], [41, 48, 57], [39, 46, 55], [38, 45, 54]][b % 4];
      const theme = [[0, 1], [2, 0.5], [3, 0.5], [5, 2], [3, 1], [2, 1], [0, 1], [-2, 1]];   // scale steps from the key note, beats (4 + 4)
      const lead = b < 4 ? 0 : b < 8 ? 1 : b < 12 ? 2 : 3, base = [67, 60, 48][Math.min(lead, 2)], sc = [0, 2, 3, 5, 7, 8, 10, 12];
      const pans = [-0.45, 0.05, 0.42];
      for (let v = 0; v < 3; v++) {
        const sings = lead === v || (lead === 3 && v === 0);
        if (sings) { const half = b % 2; let tt = 0; for (let k = half * 4; k < half * 4 + 4; k++) { const [st, d] = theme[k]; const m = base + (st >= 0 ? sc[st] : -2) + (lead === 3 ? 12 : 0);
            H.violin(v, m, t0 + tt * beat, d * beat * 0.98, 0.15, pans[v]); tt += d; } }
        else { const m = ch[2 - v] + (v === 0 ? 12 : 0); H.violin(v, m, t0, bar * 0.97, lead === 3 ? 0.11 : 0.075, pans[v], { a: 0.35, vib: 5, lp: 2200 }); }
      }
      if (b === 13) for (let v = 0; v < 3; v++) H.violin(v, [67, 62, 43][v], t0 + bar, bar * 1.2, 0.12, pans[v], { a: 0.2 });
    },
  },

  // 中国传统器乐 · guzheng and dizi in D gong pentatonic, 66 BPM: the zheng plucks a phrase (with bends), the dizi
  // answers with long held notes; the same motif crosses from one to the other
  p_guofeng: {
    title: '竹影隔溪 · 古筝与竹笛', bpm: 66, meter: 4, bars: 12, tail: 4, seed: 103, reverb: 2.8,
    stems: [{ name: '古筝', role: 'strings' }, { name: '竹笛', role: 'winds' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar;
      const pen = [62, 64, 66, 69, 71, 74, 76, 78, 81];
      const motif = [[4, 0], [3, 0.5], [2, 1], [3, 1.5], [1, 2], [0, 3]];
      const zhengTurn = b % 4 < 2;
      if (zhengTurn || b >= 10) { for (const [i, st] of motif) H.zheng(0, pen[i + (b % 2 ? 2 : 0)], t0 + st * beat, 0.16, -0.35, st === 1 ? 2 : 0);
        H.zheng(0, 50, t0, 0.12, -0.5); H.zheng(0, 57, t0 + 2 * beat, 0.09, -0.5);
        if (b === 3 || b === 11) for (let k = 0; k < 9; k++) H.zheng(0, pen[8 - k], t0 + 3 * beat + k * 0.06, 0.07, -0.3); }   // a glissando down the strings
      if (!zhengTurn || b >= 10) { let tt = 0; for (const [i, d] of [[4, 1.5], [3, 0.5], [5, 2]]) { H.dizi(1, pen[i + 2] + 12, t0 + tt * beat, d * beat * 0.97, 0.12, 0.35); tt += d; } }
      else if (b % 4 === 1) H.dizi(1, 81, t0 + 2.5 * beat, beat * 1.4, 0.06, 0.35);
    },
  },

  // 氛围音乐 · ambient in F lydian, 60 BPM: three layers — a low drone, a band of slowly moving overtones, a high
  // shimmer — that enter one by one, overlap, and leave in turn; no beat at all
  p_ambient: {
    title: '浮光 · 氛围三层', bpm: 60, meter: 4, bars: 15, tail: 7, seed: 104, reverb: 4.5,
    stems: [{ name: '低频持续音', role: 'bass' }, { name: '泛音层', role: 'keys' }, { name: '高音微光', role: 'other' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar;
      if (b < 13 && b % 2 === 0) H.pad(0, b < 6 ? 29 : 31, t0, bar * 2.05, 0.11, 0, { type: 'sine', lp: 400, a: 2.5, r: 3 });
      if (b >= 2 && b < 12) { const ch = [[53, 60, 64, 69], [55, 62, 67, 71], [52, 59, 64, 67], [53, 60, 65, 69]][b % 4];
        for (const m of ch) H.pad(1, m, t0, bar * 1.05, 0.045, (m % 3 - 1) * 0.4, { lp: 1600, a: 2.0, r: 2.5 }); }
      if (b >= 5 && b < 14) for (let k = 0; k < 6; k++) { const m = [84, 88, 91, 93, 96, 91][(k + b) % 6];
        H.ev(2, m, t0 + k * beat * 0.66, 2.5, 0.04); H.tone(2, 'sine', H.hz(m), t0 + k * beat * 0.66, 2.0, 0.025, Math.sin(k + b) * 0.7, { a: 0.4, d: 1, s: 0.5, r: 2.4, wet: 0.85 }); }
    },
  },

  // 巴萨诺瓦 · bossa nova in C, 128 BPM: nylon-string guitar comping in the bossa pattern (chords on and between
  // the beats), upright bass on 1 and 3 (root, fifth), shaker in eighths
  p_bossa: {
    title: '午后棕榈湾 · 巴萨诺瓦', bpm: 128, meter: 4, bars: 20, tail: 2.5, seed: 105, reverb: 1.6,
    stems: [{ name: '尼龙弦吉他', role: 'guitar' }, { name: '低音提琴', role: 'bass' }, { name: '沙锤', role: 'cymbals', gain: 0.6 }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar;
      const roots = [48, 50, 43, 48, 45, 50, 43, 48], r = roots[b % 8];
      const voic = [[4, 10, 14], [3, 10, 14], [4, 10, 14], [4, 11, 14], [3, 10, 14], [3, 10, 14], [4, 10, 14], [4, 11, 16]][b % 8];
      const hits = b % 2 ? [0, 1.5, 3] : [0.5, 2, 3.5];                                 // the two-bar bossa clave on the guitar
      if (b < 19) for (const st of hits) voic.forEach((iv, k) => H.nylon(0, r + 12 + iv, t0 + st * beat + k * 0.012, 0.09, -0.3, 0.55));
      else voic.forEach((iv, k) => H.nylon(0, r + 12 + iv, t0 + k * 0.03, 0.1, -0.3, 2.2));
      for (const [st, iv] of b < 19 ? [[0, 0], [1.5, 7], [2, 7], [3.5, 0]] : [[0, 0]]) H.upright(1, r - 12 + iv, t0 + st * beat, beat * 0.9, 0.3, 0.05);
      if (b > 0 && b < 19) for (let k = 0; k < 8; k++) { H.ev(2, 70, t0 + k * beat / 2, 0.05, k % 2 ? 0.07 : 0.04); H.shaker(2, t0 + k * beat / 2, k % 2 ? 0.07 : 0.04, 0.4); }
    },
  },

  // 摇摆爵士 · swing in B♭, 150 BPM: walking bass, brushes, piano and tenor sax trading four-bar phrases — one
  // leads, the other answers with short comping
  p_swing: {
    title: '蓝调小剧场 · 轮流领奏', bpm: 150, meter: 4, bars: 24, tail: 2.5, seed: 106, reverb: 1.5,
    stems: [{ name: '钢琴', role: 'keys' }, { name: '萨克斯', role: 'winds' }, { name: '低音提琴', role: 'bass' }, { name: '鼓刷', role: 'drums', gain: 0.7 }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar, sw = beat * 2 / 3;
      const blues = [46, 51, 46, 46, 51, 51, 46, 46, 53, 51, 46, 53], r = blues[b % 12];
      const lead = Math.floor(b / 4) % 2;                                               // 0 piano leads, 1 sax leads
      const lick = [[0, 10], [sw, 12], [beat, 15], [beat + sw, 13], [2 * beat, 12], [3 * beat, 10], [3 * beat + sw, 7]];
      const lick2 = [[0, 15], [beat * 0.5, 14], [beat, 12], [2 * beat, 10], [2 * beat + sw, 7], [3 * beat, 5]];
      const L = (b % 2 ? lick2 : lick).map(([t, iv]) => [t, r + 12 + iv + (b % 4 === 3 ? -2 : 0)]);
      if (lead === 0 && b < 23) L.forEach(([t, m], k) => H.piano(0, m + 12, t0 + t, beat * 0.4, 0.13, 0.35, { dec: 0.9, bright: 3.5, wet: 0.25 }));
      if (lead === 1 && b < 23) L.forEach(([t, m], k) => H.sax(1, m, t0 + t, (k === L.length - 1 ? beat * 0.9 : sw * 0.9), 0.16, 0.35));
      // comping: the other plays short chords on 2-and / 4
      if (lead === 1) for (const st of [1 + 2 / 3, 3]) for (const iv of [4, 10, 14]) H.piano(0, r + 12 + iv, t0 + st * beat, beat * 0.25, 0.06, -0.35, { dec: 0.5, wet: 0.2 });
      if (lead === 0 && b % 2) H.sax(1, r + 16, t0 + 3 * beat, beat * 0.8, 0.07, -0.35);
      for (let k = 0; k < 4; k++) H.upright(2, r - 12 + [0, 4, 7, 9][k] - (k === 3 && b % 2 ? 1 : 0), t0 + k * beat, beat * 0.85, 0.28, 0.05);
      for (let k = 0; k < 4; k++) { H.brush(3, t0 + k * beat, beat * 0.55, k % 2 ? 0.1 : 0.06, 0.2); if (k % 2) H.brush(3, t0 + k * beat + sw, 0.08, 0.06, 0.25); }
      if (b === 23) { for (const iv of [0, 4, 10, 14, 21]) H.piano(0, r + 12 + iv, t0, bar, 0.08, 0, { dec: 2.2 }); H.sax(1, r + 21, t0, bar, 0.12, 0.3); }
    },
  },

  // 器乐嘻哈 · instrumental hip-hop, 88 BPM: a two-bar electric-piano loop repeats; the drum machine keeps the
  // pattern but now and then pushes a kick early, drags a snare or drops a beat (bars 4, 8, 12, 16)
  p_hiphop: {
    title: '唱片回廊 · 八拍循环', bpm: 88, meter: 4, bars: 18, tail: 2.5, seed: 107, reverb: 1.4,
    stems: [{ name: '电钢琴乐句', role: 'keys' }, { name: '低音', role: 'bass' }, { name: '鼓机', role: 'drums' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar, half = b % 2;
      const loop = half ? [[0, [57, 60, 64, 67]], [1.5, [57, 60, 64]], [2.75, [55, 59, 62, 65]]] : [[0, [53, 57, 60, 64]], [1.5, [53, 57, 60]], [2.75, [52, 55, 59, 62]]];
      if (b < 17) for (const [st, ch] of loop) ch.forEach((m, k) => H.epiano(0, m, t0 + st * beat + k * 0.01, beat * 1.1, 0.07, -0.25));
      if (b >= 1 && b < 17) { const rt = half ? 45 : 41; for (const [st, ln] of [[0, 1.2], [1.5, 0.4], [2.75, 1]]) H.subBass(1, rt - (st > 2 ? 2 : 0), t0 + st * beat, ln * beat, 0.32); }
      const vary = b % 4 === 3;
      if (b >= 1 && b < 17) {
        for (const st of vary ? [0, 1.75, 2.5] : [0, 2.5]) H.kick(2, t0 + st * beat, 0.95);
        for (const st of vary && b % 8 === 7 ? [1.06] : [1.06, 3.06]) H.snareE(2, t0 + st * beat, 0.8);   // the backbeat laid back; one dropped at the end of the phrase
        for (let k = 0; k < 8; k++) if (!(vary && k === 7)) H.hatE(2, t0 + (k * 0.5 + (k % 2 ? 0.06 : 0)) * beat, k % 2 ? 0.05 : 0.08, 0.3);
      }
      if (b === 17) H.epiano(0, 53, t0, bar, 0.08);
    },
  },

  // 器乐放克 · funk in E, 108 BPM: syncopated sixteenth-note bass, muted guitar scratches, kick and snare — sometimes
  // the bass and the kick land together, sometimes the bass answers in between
  p_funk: {
    title: '彩弦机房 · 十六分切分', bpm: 108, meter: 4, bars: 18, tail: 2, seed: 108, reverb: 1.2,
    stems: [{ name: '电贝斯', role: 'bass' }, { name: '闷音吉他', role: 'guitar' }, { name: '鼓组', role: 'drums' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar, s16 = beat / 4;
      const bassPat = [[0, 40, 0.9], [3, 40, 0.5], [6, 52, 0.4], [7, 50, 0.45], [10, 40, 0.8], [12, 43, 0.5], [14, 45, 0.6]];
      const alt = [[0, 40, 0.9], [2, 52, 0.4], [5, 47, 0.5], [8, 40, 0.8], [11, 43, 0.5], [13, 45, 0.5], [15, 47, 0.6]];
      const P = b % 4 === 3 ? alt : bassPat, intro = b < 2;
      if (!intro || b === 1) for (const [st, m, v] of P) { H.ev(0, m, t0 + st * s16, s16 * 1.6, v); H.grit(0, H.hz(m), t0 + st * s16, s16 * 1.6, 0.18 * v, -0.05, { f0: 1900, f1: 380, fd: 0.04, q: 3, s: 0.4 }); }
      for (let k = 0; k < 16; k++) { const acc = [2, 6, 10, 14].includes(k), mute = !acc && k % 2;
        if (b < 17 && (acc || (!intro && k % 2 === 1))) { const ch = [64, 68, 71, 74]; H.ev(1, 68, t0 + k * s16, s16 * 0.5, acc ? 0.09 : 0.03);
          if (acc) ch.forEach((m, j) => H.pluck(1, H.hz(m), t0 + k * s16 + j * 0.005, 0.08, 0.35, { dec: 0.12, bright: 6, wet: 0.1, att: 0.002 }));
          else H.noise(1, t0 + k * s16, 0.03, 2400, 'bandpass', 0.06, 0.35, { q: 2, wet: 0.05 }); } }
      if (!intro && b < 17) { for (const st of b % 2 ? [0, 10] : [0, 7, 10]) H.kick(2, t0 + st * s16, 0.95);
        for (const st of [4, 12]) H.snareE(2, t0 + st * s16, 0.9); if (b % 4 === 3) H.snareE(2, t0 + 15 * s16, 0.4);
        for (let k = 0; k < 8; k++) H.hatE(2, t0 + k * 2 * s16, k % 2 ? 0.05 : 0.09, 0.3); }
      if (b === 17) { H.kick(2, t0, 1); H.ev(0, 28, t0, bar, 1); H.grit(0, H.hz(28), t0, bar, 0.2, 0, { f0: 1200, f1: 120, fd: 0.6, s: 0.8 }); }
    },
  },

  // 纯器乐 House · 124 BPM: four-on-the-floor kick, off-beat hats and claps, a rolling bass, a synth stab and pad.
  // Bars 12–15 are the breakdown: the kick is gone and only the pad and a riser carry on; at bar 16 the kick returns
  p_house: {
    title: '四拍光廊 · House', bpm: 124, meter: 4, bars: 26, tail: 3, seed: 109, reverb: 1.8,
    stems: [{ name: '底鼓', role: 'drums' }, { name: '踩镲与拍手', role: 'cymbals', gain: 0.7 }, { name: '贝斯', role: 'bass' }, { name: '合成器', role: 'keys' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar;
      const ch = [[57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 65], [52, 55, 59, 62]][Math.floor(b / 2) % 4], root = ch[0] - 24;
      const brk = b >= 12 && b < 16, outro = b >= 24;
      if (!brk && b < 25) for (let k = 0; k < 4; k++) H.kick(0, t0 + k * beat, b === 16 && k === 0 ? 1.1 : 0.95);
      if (b >= 4 && !brk && !outro) for (let k = 0; k < 4; k++) { H.hatE(1, t0 + (k + 0.5) * beat, 0.11, 0.3); if (k % 2) H.clap(1, t0 + k * beat, 0.8); }
      if (b >= 2 && !brk && !outro) for (let k = 0; k < 8; k++) if (k % 2) H.subBass(2, root + (k === 7 ? 7 : 0), t0 + k * beat / 2, beat * 0.42, 0.3);
      if (b >= 6 && !brk && !outro) for (const st of [0.5, 1.75, 3]) ch.forEach((m, j) => { H.ev(3, m, t0 + st * beat, 0.2, 0.06); H.tone(3, 'sawtooth', H.hz(m), t0 + st * beat, beat * 0.22, 0.035, (j - 1.5) * 0.3, { lp: 2200, a: 0.004, d: 0.12, s: 0.2, r: 0.1, wet: 0.35 }); });
      if (b >= 8) ch.forEach(m => H.pad(3, m, t0, bar * 1.02, brk ? 0.05 : 0.03, 0, { lp: brk ? 1200 + (b - 12) * 500 : 1800, a: 0.6, r: 1.0 }));
      if (b === 15) H.swell(1, t0, bar, 0.3, 0);
      if (b === 16) H.crash(1, t0, 0.32, 0, 3);
    },
  },

  // 电影感管弦乐 · cinematic orchestra in D minor, 72 BPM: a theme stated by a solo oboe, taken up by the strings,
  // then the horns, then the whole orchestra with timpani — the climax is how many sections play at once
  p_cinema: {
    title: '群峰序曲 · 电影感管弦乐', bpm: 72, meter: 4, bars: 18, tail: 6, seed: 110, reverb: 3.4,
    stems: [{ name: '木管', role: 'winds' }, { name: '弦乐', role: 'strings' }, { name: '铜管', role: 'winds' }, { name: '定音鼓', role: 'timpani' }],
    schedule(H, b) {
      const { beat, bar } = H, t0 = b * bar;
      const theme = [[62, 1], [65, 1], [69, 1.5], [67, 0.5], [65, 1], [64, 1], [62, 2], [57, 1], [62, 1], [64, 1], [65, 1], [64, 2], [62, 2]];
      const ch = [[50, 57, 62, 65], [46, 53, 58, 62], [43, 50, 55, 58], [45, 52, 57, 61]][b % 4];
      const stage = b < 4 ? 0 : b < 8 ? 1 : b < 12 ? 2 : b < 17 ? 3 : 4;
      const playTheme = (stem, fn, oct, v, pan) => { let tt = 0; for (const [m, d] of theme) { const T = (b % 4) * 4; if (tt >= T && tt < T + 4) fn(stem, m + oct, t0 + (tt - T) * beat, d * beat * 0.97, v, pan); tt += d; } };
      if (stage === 0) { playTheme(0, H.oboe, 12, 0.14, -0.2); if (b > 0) H.violin(1, ch[0] + 12, t0, bar, 0.04, 0.1, { a: 1.0, vib: 4, lp: 1500 }); }
      if (stage === 1) { playTheme(1, H.violin, 12, 0.16, 0.2); H.oboe(0, ch[3] + 12, t0, bar * 0.95, 0.05, -0.3); H.violin(1, ch[1], t0, bar, 0.07, -0.2, { a: 0.4, vib: 5, lp: 1800 }); }
      if (stage === 2) { playTheme(2, H.horn, 0, 0.14, 0); for (const m of ch.slice(1)) H.violin(1, m + 12, t0, bar, 0.06, (m % 3 - 1) * 0.4, { a: 0.3, lp: 2200 }); H.oboe(0, ch[3] + 24, t0 + 2 * beat, beat * 2, 0.05, -0.3); }
      if (stage === 3) { playTheme(1, H.violin, 24, 0.15, 0.2); playTheme(2, H.horn, 0, 0.15, -0.1); playTheme(0, H.oboe, 12, 0.1, -0.3);
        for (const m of ch) H.violin(1, m, t0, bar, 0.05, (m % 3 - 1) * 0.4, { a: 0.2, lp: 2600 });
        H.timpE(3, ch[0] - 12, t0, 0.7); H.timpE(3, ch[0] - 5, t0 + 2 * beat, 0.5); if (b === 16) for (let k = 0; k < 12; k++) H.timpE(3, ch[0] - 12, t0 + 2 * beat + k * beat / 6, 0.3 + 0.05 * k); }
      if (stage === 4) { H.timpE(3, 38, t0, 1.0); for (const m of [50, 57, 62, 65, 69, 74]) H.violin(1, m, t0, bar * 1.6, 0.09, (m % 3 - 1) * 0.4, { a: 0.05 });
        for (const m of [50, 57, 62]) H.horn(2, m, t0, bar * 1.5, 0.1, (m % 3 - 1) * 0.3); H.oboe(0, 74, t0, bar * 1.4, 0.08, -0.3); }
    },
  },

  // 夜潮 · nocturne: piano broken chords, a cello line, sea swells, distant toms when the tide rises
  tide: {
    title: '夜潮配乐 · 钢琴与海浪', bpm: 60, meter: 4, bars: 11, tail: 5.5, seed: 43, reverb: 3.0,
    stems: [{ name: '钢琴', role: 'keys' }, { name: '大提琴', role: 'strings' }, { name: '海浪', role: 'other', gain: 0.7 }, { name: '远鼓', role: 'drums', gain: 0.85 }],
    schedule(H, b) {
      const { beat, bar, hz, rnd } = H, t0 = b * bar;
      const prog = [[57, 60, 64], [53, 57, 60], [48, 55, 64], [52, 56, 59]], ch = prog[b % 4];
      const slow = b >= 9 ? 1.25 : 1;
      const pat = [ch[0] - 12, ch[0] - 5, ch[0], ch[1], ch[2], ch[0] + 12, ch[2], ch[1]];
      for (let k = 0; k < 8; k++) { const t = t0 + (k * 0.5 * slow + rnd() * 0.03) * beat; if (t > t0 + bar) break;
        H.pluck(0, hz(pat[k]), t, (k === 0 ? 0.11 : 0.09) * (b >= 6 && b < 9 ? 1.2 : 1), -0.2 + k * 0.06, { dec: 3.6, bright: 3, wet: 0.55, att: 0.03 }); }   // una corda: a soft hammer, the pedal down
      const cello = [[64, 4], [65, 2], [64, 2], [60, 4], [59, 4], [57, 3], [59, 1], [60, 4], [64, 2], [62, 2], [57, 8]];
      if (b >= 2) { let tt = 2 * bar, i = 0; for (const [m, d] of cello) { if (tt >= t0 && tt < t0 + bar) H.bow(1, hz(m - 12), tt, d * beat * 0.95, 0.13 * (b >= 6 && b < 9 ? 1.2 : 1), 0.25, { a: 0.35, wet: 0.5, vib: 14 }); tt += d * beat; i++; } }
      // the sea: a swell every five to seven seconds, bigger when the tide rises
      if (b % 3 === 0 || (b >= 6 && b < 9)) H.surf(2, t0 + rnd() * beat, 6 + rnd() * 2, (b >= 6 && b < 9 ? 0.32 : 0.2), (rnd() - 0.5) * 0.8);
      if (b >= 6 && b < 9) { H.drum(3, t0, 120, 70, 1.3, 0.5 + 0.12 * (b - 6), -0.3, 0.45); H.drum(3, t0 + 2.5 * beat, 100, 62, 1.3, 0.38 + 0.1 * (b - 6), 0.3, 0.45);
        if (b === 8) for (let k = 0; k < 6; k++) H.drum(3, t0 + 3 * beat + k * beat / 6, 110, 64, 0.8, 0.25 + 0.08 * k, (k % 2 ? 0.3 : -0.3), 0.45); }
      if (b === 9) H.drum(3, t0, 90, 50, 2.2, 0.8, 0, 0.5);
    },
  },
};
