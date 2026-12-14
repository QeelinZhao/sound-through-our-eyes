// 高质量分轨: HTDemucs (Hybrid Transformer Demucs v4; Rouard, Massa & Défossez, ICASSP 2023; weights by Meta,
// MIT licence) run in this browser on the graphics card through ONNX Runtime Web. Nothing is uploaded: the model
// (174 MB, the ONNX export at huggingface.co/Ghilda/htdemucs-onnx, MIT) is downloaded once and kept in the browser.
// The export leaves the STFT out of the graph, so it is done here exactly as demucs does it (htdemucs._spec/_ispec):
// n_fft 4096, hop 1024, periodic Hann, torch's "normalized" scaling (1/√n_fft), reflect padding of 3·hop/2, frames
// 2 … 2 + ⌈L/hop⌉ of the centred transform, Nyquist bin dropped. The song is normalised by the mixture's own mean and
// standard deviation and cut into 7.8 s segments with 25 % overlap, blended with triangular weights (apply_model).
// Each source = time-branch waveform + inverse STFT of the frequency-branch spectrogram.
// Output: four mono stems at 22.05 kHz in separate.js's format (with the pan measured on the stereo result).

const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const MODEL = 'https://huggingface.co/Ghilda/htdemucs-onnx/resolve/main/htdemucs.onnx', MODEL_BYTES = 174266088, CACHE = 'stoe-models-v1';
const SR = 44100, SEG = 343980, NF = 4096, HOP = 1024, NB = 2048, FR = 336, PAD = 1536, OUT_SR = 22050;
const SOURCES = [{ name: '鼓组（AI 分离）', role: 'drums' }, { name: '贝斯（AI 分离）', role: 'bass' }, { name: '其他乐器（AI 分离）', role: 'other' }, { name: '人声（AI 分离）', role: 'vocals' }];

export const hqAvailable = () => typeof navigator !== 'undefined' && !!navigator.gpu;

// ---- radix-2 complex FFT, in place (n = 4096)
const rev = new Uint32Array(NF), cosT = new Float64Array(NF / 2), sinT = new Float64Array(NF / 2);
{ const bits = Math.log2(NF); for (let i = 0; i < NF; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  for (let i = 0; i < NF / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / NF); sinT[i] = -Math.sin(2 * Math.PI * i / NF); } }
function fft(re, im) {
  for (let i = 0; i < NF; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= NF; size <<= 1) { const half = size >> 1, step = NF / size;
    for (let i = 0; i < NF; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
      const a = i + j, b = a + half, tr = re[b] * cosT[k] - im[b] * sinT[k], ti = re[b] * sinT[k] + im[b] * cosT[k];
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti; } }
}
const WIN = new Float64Array(NF); for (let n = 0; n < NF; n++) WIN[n] = 0.5 - 0.5 * Math.cos(2 * Math.PI * n / NF);   // torch.hann_window (periodic)
// half-band low-pass for 44.1 → 22.05 kHz (Blackman-windowed sinc, 63 taps)
const HB = (() => { const N = 63, h = new Float64Array(N), c = (N - 1) / 2; let s = 0;
  for (let n = 0; n < N; n++) { const x = n - c, w = 0.42 - 0.5 * Math.cos(2 * Math.PI * n / (N - 1)) + 0.08 * Math.cos(4 * Math.PI * n / (N - 1)); h[n] = (x === 0 ? 0.5 : Math.sin(Math.PI * x / 2) / (Math.PI * x)) * w; s += h[n]; }
  for (let n = 0; n < N; n++) h[n] /= s; return h; })();

let ortP = null, sessP = null;
async function runtime() {
  if (!ortP) ortP = import(/* @vite-ignore */ ORT + 'ort.webgpu.min.mjs').then(ort => { ort.env.wasm.wasmPaths = ORT; ort.env.wasm.numThreads = 1; return ort; });
  return ortP;
}
// the model's bytes: from the browser's cache if it has been fetched before, else downloaded (with progress) and kept
async function modelBytes(onProgress) {
  let cache = null; try { cache = await caches.open(CACHE); const hit = await cache.match(MODEL); if (hit) { onProgress(1, true); return new Uint8Array(await hit.arrayBuffer()); } } catch { cache = null; }
  const r = await fetch(MODEL); if (!r.ok || !r.body) throw new Error(`模型下载失败（${r.status}）`);
  const total = Number(r.headers.get('content-length')) || MODEL_BYTES, buf = new Uint8Array(total); let got = 0;
  const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; if (got + value.length > buf.length) throw new Error('模型大小不对'); buf.set(value, got); got += value.length; onProgress(got / total, false); }
  if (got !== total) throw new Error('模型下载不完整');
  if (cache) try { await cache.put(MODEL, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })); } catch {}
  return buf;
}
export async function modelCached() { try { const c = await caches.open(CACHE); return !!(await c.match(MODEL)); } catch { return false; } }

async function session(onProgress) {
  if (!sessP) sessP = (async () => { const ort = await runtime(); const bytes = await modelBytes(onProgress);
    const s = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' }); return { ort, s }; })();
  try { return await sessP; } catch (e) { sessP = null; throw e; }
}

// buffer → stereo Float32Arrays at 44.1 kHz
async function to44k(buffer) {
  const n = Math.ceil(buffer.duration * SR);
  if (buffer.sampleRate === SR) { const L = buffer.getChannelData(0); return [L.slice(), (buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L).slice()]; }
  const oc = new OfflineAudioContext(2, n, SR), src = oc.createBufferSource(); src.buffer = buffer; src.connect(oc.destination); src.start();
  const r = await oc.startRendering(); return [r.getChannelData(0).slice(), r.getChannelData(1).slice()];
}

// onProgress(p, label); p in 0…1 over download + separation. Returns { stems } like separate.js
export async function separateHQ(buffer, { onProgress = () => {} } = {}) {
  const cached = await modelCached();
  const { ort, s } = await session((p, hit) => onProgress(hit ? 0.02 : 0.02 + 0.33 * p, hit ? '载入分轨模型' : `下载 AI 分轨模型（只需一次）· ${Math.round(p * MODEL_BYTES / 1048576)} / ${Math.round(MODEL_BYTES / 1048576)} MB`));
  const p0 = cached ? 0.05 : 0.36;
  onProgress(p0, 'AI 分轨：准备');
  const [L, R] = await to44k(buffer), len = L.length;
  // normalise by the mixture (mono reference) as demucs.separate does
  let m = 0; for (let i = 0; i < len; i++) m += L[i] + R[i]; m /= 2 * len;
  let v = 0; for (let i = 0; i < len; i++) { const x = 0.5 * (L[i] + R[i]) - m; v += x * x; } const sd = Math.sqrt(v / len) + 1e-8;
  for (let i = 0; i < len; i++) { L[i] = (L[i] - m) / sd; R[i] = (R[i] - m) / sd; }
  // accumulators: per source, mono at 22.05 kHz, plus weighted L/R energy for the pan
  const outLen = Math.ceil(len / 2) + 2, acc = SOURCES.map(() => new Float32Array(outLen)), wsum = new Float32Array(outLen), eL = new Float64Array(4), eR = new Float64Array(4);
  const stride = Math.floor(0.75 * SEG), offsets = []; for (let o = 0; o < len; o += stride) offsets.push(o);
  const tw = new Float32Array(SEG); { const h = SEG >> 1; for (let i = 0; i < SEG; i++) tw[i] = (i < h ? i + 1 : SEG - i) / h; }
  const mix = new Float32Array(2 * SEG), mag = new Float32Array(4 * NB * FR), re = new Float64Array(NF), im = new Float64Array(NF);
  const yL = new Float32Array(SEG), yR = new Float32Array(SEG), mono = new Float32Array(SEG);
  const refl = (x, i, n) => { if (i < 0) i = -i; if (i >= n) i = 2 * (n - 1) - i; return i >= 0 && i < n ? x[i] : 0; };
  const t0 = performance.now(), timing = []; separateHQ.timing = timing;
  for (let c = 0; c < offsets.length; c++) {
    const o = offsets[c], n = Math.min(SEG, len - o), tS = performance.now();
    mix.fill(0); for (let i = 0; i < n; i++) { mix[i] = L[o + i]; mix[SEG + i] = R[o + i]; }   // the last segment is zero-padded (as htdemucs pads to its training length)
    const sL = mix.subarray(0, SEG), sR = mix.subarray(SEG);
    // STFT of both channels in one complex transform (left real, right imaginary)
    const sc = 1 / Math.sqrt(NF);
    for (let j = 0; j < FR; j++) { const b0 = j * HOP - PAD;
      for (let k = 0; k < NF; k++) { re[k] = WIN[k] * refl(sL, b0 + k, SEG); im[k] = WIN[k] * refl(sR, b0 + k, SEG); }
      fft(re, im);
      for (let k = 0; k < NB; k++) { const q = (NF - k) % NF, ar = re[k], ai = im[k], br = re[q], bi = im[q];
        mag[(0 * NB + k) * FR + j] = 0.5 * (ar + br) * sc; mag[(1 * NB + k) * FR + j] = 0.5 * (ai - bi) * sc;
        mag[(2 * NB + k) * FR + j] = 0.5 * (ai + bi) * sc; mag[(3 * NB + k) * FR + j] = -0.5 * (ar - br) * sc; } }
    const tA = performance.now();
    const res = await s.run({ mix: new ort.Tensor('float32', mix, [1, 2, SEG]), mag: new ort.Tensor('float32', mag, [1, 4, NB, FR]) });
    const tB = performance.now(); const F = res.freq.data, T = res.time.data;
    for (let si = 0; si < 4; si++) {
      yL.fill(0); yR.fill(0);
      // inverse STFT: both channels at once (z = X_L + i·X_R gives x_L + i·x_R); OLA with the Hann window, ÷ Σw² = 1.5
      const base = si * 4 * NB * FR, g = Math.sqrt(NF) / NF / 1.5;
      for (let j = 0; j < FR; j++) {
        re.fill(0); im.fill(0);
        for (let k = 0; k < NB; k++) { const lr = F[base + (0 * NB + k) * FR + j], li = F[base + (1 * NB + k) * FR + j], rr = F[base + (2 * NB + k) * FR + j], ri = F[base + (3 * NB + k) * FR + j];
          re[k] = lr - ri; im[k] = li + rr;
          if (k > 0) { const q = NF - k; re[q] = lr + ri; im[q] = rr - li; } }
        // inverse by conjugation
        for (let k = 0; k < NF; k++) im[k] = -im[k]; fft(re, im);
        const b0 = j * HOP - PAD;
        for (let k = 0; k < NF; k++) { const p = b0 + k; if (p < 0 || p >= SEG) continue; yL[p] += WIN[k] * re[k] * g; yR[p] -= WIN[k] * im[k] * g; } }
      const tb = si * 2 * SEG;
      for (let i = 0; i < n; i++) { const l = (yL[i] + T[tb + i]) * sd, r = (yR[i] + T[tb + SEG + i]) * sd; mono[i] = 0.5 * (l + r); eL[si] += tw[i] * l * l; eR[si] += tw[i] * r * r; }
      // down to 22.05 kHz and into the song, weighted by the segment's triangle
      const A = acc[si], h = HB.length >> 1;
      for (let i = 0; i < n; i += 2) { let y = 0; for (let k = 0; k < HB.length; k++) { const p = i + k - h; if (p >= 0 && p < n) y += HB[k] * mono[p]; }
        const q = (o + i) >> 1; A[q] += tw[i] * y; if (si === 0) wsum[q] += tw[i]; }
    }
    for (const k in res) res[k].dispose && res[k].dispose();
    timing.push([Math.round(tA - tS), Math.round(tB - tA), Math.round(performance.now() - tB)]);
    const el = (performance.now() - t0) / 1000, eta = el / (c + 1) * (offsets.length - c - 1);
    onProgress(p0 + (1 - p0) * (c + 1) / offsets.length, `AI 分轨：${c + 1} / ${offsets.length} 段${c ? ` · 还要约 ${Math.max(1, Math.round(eta))} 秒` : ''}`);
    await new Promise(r => setTimeout(r, 0));
  }
  const nOut = Math.round(buffer.duration * OUT_SR), stems = [], E = [];
  for (let si = 0; si < 4; si++) { const A = acc[si]; let e = 0; for (let i = 0; i < nOut; i++) { A[i] /= Math.max(1e-6, wsum[i]); e += A[i] * A[i]; } E.push(e); }
  const tot = E.reduce((a, b) => a + b, 0) + 1e-12;
  // voice first, as in separate.js
  for (const si of [3, 0, 1, 2]) { if (E[si] / tot < (si === 3 ? 0.02 : 0.008)) continue;
    const b = new AudioBuffer({ numberOfChannels: 1, length: nOut, sampleRate: OUT_SR }); b.copyToChannel(acc[si].subarray(0, nOut), 0);
    const pan = eL[si] + eR[si] > 1e-12 ? Math.max(-1, Math.min(1, (eR[si] - eL[si]) / (eR[si] + eL[si]))) : 0;
    stems.push({ ...SOURCES[si], pan, panSource: '分离时测量', buffer: b, share: E[si] / tot }); }
  onProgress(1, 'AI 分轨');
  return { stems, stereo: true, seconds: (performance.now() - t0) / 1000 };
}
