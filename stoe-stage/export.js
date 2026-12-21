// Sharing the stage: a 4K poster of this moment, the song's long scroll (each section's highlight, laid out as one
// tall collage), and the whole song's flight as a video with the original music — in a journey, each world's name
// comes up as its chapter begins. Everything is rendered and encoded in this browser; nothing is uploaded. Pictures
// carry no lettering: only the image (the video's chapter names are the one exception, and can be turned off).

// ---------------------------------------------------------------- small helpers
import { tr, getLang } from './i18n.js';
const tick = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });   // yields without timer throttling
const even = x => Math.max(2, Math.round(x / 2) * 2);
// saving a file: inside claude.ai the viewer's own download capability (it asks the viewer to confirm); opened as a
// plain page or from the offline package, an ordinary download
let dlP = null;
const downloads = () => dlP || (dlP = (window.claude && typeof window.claude.use === 'function') ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null));
if (window.claude && typeof window.claude.use === 'function') setTimeout(downloads, 0);
export async function save(blob, name, onError) {
  const d = await downloads();
  if (d) {
    try { await d.save({ filename: name, data: blob }); return true; }
    catch (e) { const c = e && e.code;
      if (c === 'declined') return false;
      if (c === 'rate_limited') { onError && onError('已有一个保存窗口打开，请先处理它。'); return false; }
      if (c === 'too_large') { onError && onError('文件太大，这里存不下。请在电脑浏览器里打开再保存。'); return false; }
      if (c === 'host_unavailable') { onError && onError('这个应用不能保存文件，请在浏览器或电脑上打开再保存。'); return false; } }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

// ---------------------------------------------------------------- ZIP (stored: PNG and MP4 are already compressed)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
export async function makeZip(files) {   // [{ name, blob }]
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const d = new Date(), dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()), name = enc.encode(f.name), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dt, true); h.setUint16(12, dd, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(h.buffer, name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dt, true); c.setUint16(14, dd, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(c.buffer, name); off += 30 + name.length + data.length;
  }
  const cs = central.reduce((s, x) => s + x.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cs, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}

// ---------------------------------------------------------------- MP4 (H.264 + AAC), moov first so it plays as it loads
class W { constructor() { this.a = []; this.n = 0; }
  u8(v) { this.a.push(Uint8Array.of(v & 255)); this.n += 1; return this; }
  u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v); this.a.push(b); this.n += 2; return this; }
  u24(v) { return this.u8(v >> 16).u16(v & 0xFFFF); }
  u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0); this.a.push(b); this.n += 4; return this; }
  bytes(u) { u = u instanceof Uint8Array ? u : new Uint8Array(u); this.a.push(u); this.n += u.length; return this; }
  str(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); return this; }
  zeros(n) { this.a.push(new Uint8Array(n)); this.n += n; return this; }
  out() { const o = new Uint8Array(this.n); let p = 0; for (const x of this.a) { o.set(x, p); p += x.length; } return o; } }
const box = (type, ...kids) => { const w = new W(); let n = 8; for (const k of kids) n += k.length; w.u32(n).str(type); for (const k of kids) w.bytes(k); return w.out(); };
const full = (type, v, flags, body) => box(type, new W().u8(v).u24(flags).bytes(body).out());
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
function runs(deltas) { const r = []; for (const d of deltas) { if (r.length && r[r.length - 1][1] === d) r[r.length - 1][0]++; else r.push([1, d]); } return r; }
function trak(tr, id, movieDur, offsets) {
  const v = tr.kind === 'video', n = tr.sizes.length, mediaDur = tr.deltas.reduce((s, x) => s + x, 0);
  const tkhd = new W().u32(0).u32(0).u32(id).u32(0).u32(movieDur).zeros(8).u16(0).u16(v ? 0 : 1).u16(v ? 0 : 0x0100).u16(0);
  for (const m of MATRIX) tkhd.u32(m); tkhd.u32(v ? tr.w << 16 : 0).u32(v ? tr.h << 16 : 0);
  const mdhd = new W().u32(0).u32(0).u32(tr.timescale).u32(mediaDur).u16(0x55C4).u16(0).out();
  const hdlr = new W().u32(0).str(v ? 'vide' : 'soun').zeros(12).str(v ? 'VideoHandler' : 'SoundHandler').u8(0).out();
  let entry;
  if (v) { const e = new W().zeros(6).u16(1).u16(0).u16(0).zeros(12).u16(tr.w).u16(tr.h).u32(0x00480000).u32(0x00480000).u32(0).u16(1).zeros(32).u16(0x18).u16(0xFFFF).bytes(box('avcC', tr.desc)).out(); entry = box('avc1', e); }
  else {
    const asc = tr.desc, dsi = new W().u8(0x05).u8(asc.length).bytes(asc).out();
    const dcd = new W().u8(0x04).u8(13 + dsi.length).u8(0x40).u8(0x15).u24(0).u32(tr.bitrate).u32(tr.bitrate).bytes(dsi).out();
    const esd = new W().u8(0x03).u8(3 + dcd.length + 3).u16(0).u8(0).bytes(dcd).u8(0x06).u8(1).u8(0x02).out();
    const e = new W().zeros(6).u16(1).zeros(8).u16(tr.channels).u16(16).u16(0).u16(0).u32(tr.sr << 16).bytes(full('esds', 0, 0, esd)).out(); entry = box('mp4a', e);
  }
  const stsd = full('stsd', 0, 0, new W().u32(1).bytes(entry).out());
  const rr = runs(tr.deltas), stts = new W().u32(rr.length); for (const [c, d] of rr) stts.u32(c).u32(d);
  const stsz = new W().u32(0).u32(n); for (const s of tr.sizes) stsz.u32(s);
  const stco = new W().u32(n); for (const o of offsets) stco.u32(o);
  const stbl = [stsd, full('stts', 0, 0, stts.out())];
  if (v) { const ks = []; tr.keys.forEach((k, i) => { if (k) ks.push(i + 1); }); const w = new W().u32(ks.length); for (const k of ks) w.u32(k); stbl.push(full('stss', 0, 0, w.out())); }
  stbl.push(full('stsc', 0, 0, new W().u32(1).u32(1).u32(1).u32(1).out()), full('stsz', 0, 0, stsz.out()), full('stco', 0, 0, stco.out()));
  const minf = box('minf', v ? full('vmhd', 0, 1, new W().zeros(8).out()) : full('smhd', 0, 0, new W().zeros(4).out()),
    box('dinf', full('dref', 0, 0, new W().u32(1).bytes(full('url ', 0, 1, new Uint8Array(0))).out())), box('stbl', ...stbl));
  const edit=tr.playLength?box('edts',full('elst',0,0,new W().u32(1).u32(movieDur).u32(tr.lead||0).u16(1).u16(0).out())):new Uint8Array(0);
  return box('trak', full('tkhd', 0, 3, tkhd.out()), edit, box('mdia', full('mdhd', 0, 0, mdhd), full('hdlr', 0, 0, hdlr), minf));
}
export function muxMP4(video, audio) {
  // samples interleaved by time, one sample per chunk
  const order = []; video.data.forEach((d, i) => order.push([video.pts[i] / video.timescale, 0, i])); if (audio) audio.data.forEach((d, i) => order.push([audio.pts[i] / audio.timescale, 1, i]));
  order.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const tracks = audio ? [video, audio] : [video];
  const durMs = Math.round(1000 * Math.max(...tracks.map(t => (t.playLength||t.deltas.reduce((s, x) => s + x, 0)) / t.timescale)));
  const build = base => { const offs = tracks.map(t => new Array(t.sizes.length)); let p = base; for (const [, k, i] of order) { offs[k][i] = p; p += tracks[k].sizes[i]; }
    const mvhd = new W().u32(0).u32(0).u32(1000).u32(durMs).u32(0x10000).u16(0x0100).zeros(10); for (const m of MATRIX) mvhd.u32(m); mvhd.zeros(24).u32(tracks.length + 1);
    return box('moov', full('mvhd', 0, 0, mvhd.out()), ...tracks.map((t, k) => trak(t, k + 1, durMs, offs[k]))); };
  const ftyp = box('ftyp', new W().str('isom').u32(0x200).str('isom').str('iso2').str('avc1').str('mp41').out());
  const size = tracks.reduce((s, t) => s + t.sizes.reduce((a, b) => a + b, 0), 0);
  if(size>4200000000)throw Error("视频过大，请下载已保存的分段。");
  const moov = build(ftyp.length + build(0).length + 8);
  const mdatH = new W().u32(8 + size).str('mdat').out(), parts = [ftyp, moov, mdatH];
  for (const [, k, i] of order) parts.push(tracks[k].data[i]);
  return new Blob(parts, { type: 'video/mp4' });
}

// ---------------------------------------------------------------- the exporter
export function createExporter(ctx) {
  const { stage, st, $, alertBox } = ctx;
  let dlg = null, cancelled = false;
  function panel(title, sub) {
    if (!dlg) { dlg = document.createElement('dialog'); dlg.className = 'xp'; dlg.innerHTML = `<div class="xph"><h2 id="xpT"></h2><button class="xpx" id="xpClose" type="button" aria-label="关闭">✕</button></div><p class="xps" id="xpS"></p><div class="xpb" id="xpB"></div><div class="xpbar" id="xpBar" hidden><i></i></div><div class="xpf" id="xpF"></div>`;
      document.body.appendChild(dlg); dlg.querySelector('#xpClose').addEventListener('click', () => { if (st.busy) cancelled = true; else dlg.close(); }); dlg.addEventListener('cancel', e => { if (st.busy) { e.preventDefault(); cancelled = true; } }); }
    dlg.querySelector('#xpT').textContent = title; dlg.querySelector('#xpS').textContent = sub || ''; dlg.querySelector('#xpB').innerHTML = ''; dlg.querySelector('#xpF').innerHTML = ''; dlg.querySelector('#xpBar').hidden = true;
    if (!dlg.open) dlg.showModal(); return dlg;
  }
  const say = msg => { if (dlg) dlg.querySelector('#xpS').textContent = msg; };
  const bar = (k, txt) => { const b = dlg.querySelector('#xpBar'); b.hidden = false; b.firstElementChild.style.width = `${Math.round(100 * Math.min(1, k))}%`; if (txt != null) dlg.querySelector('#xpS').textContent = txt; };
  const button = (label, primary, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'pgbtn' + (primary ? ' primary' : ''); b.textContent = label; b.addEventListener('click', fn); dlg.querySelector('#xpF').appendChild(b); return b; };
  const fmtT = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const tag = () => `${(st.journey ? 'journey' : (stage.sceneDef && stage.sceneDef.id) || 'stage')}`;
  async function begin() { ctx.pause(); st.busy = true; cancelled = false; stage.setP3(false); await tick(); }
  function end(restoreT) {
    stage.setFixedSize(null); st.busy = false; stage.setP3(true);
    if (restoreT != null) { st.t = restoreT; if(stage.gpuLost)return; stage.cam.init = false; stage.update(restoreT, 0, false); }
  }
  // the size of a picture with the window's shape (or a given one), its long side `long` pixels
  function sizeFor(long, aspect) {
    const max = Math.min(stage.maxRenderSize(), 8192); long = Math.min(long, max);
    const a = aspect || (stage.canvas.clientWidth / Math.max(1, stage.canvas.clientHeight));
    return a >= 1 ? [even(long), even(long / a)] : [even(long * a), even(long)];
  }

  // ---- 4K poster: this exact moment, 32 samples
  async function poster() {
    if (!st.A || st.busy) return;
    const t = st.playing ? ctx.now() : st.t;
    panel('4K 海报', '正在渲染：同一瞬间渲染 32 次，每次镜头偏移不到一个像素，再叠加平均 — 线条和粒子边缘干净，没有噪点。');
    await begin();
    try {
      const [w, h] = sizeFor(3840); stage.setFixedSize(w, h); stage.update(t, 0, false);
      bar(0.1); const blob = await stage.renderStill(32); bar(1, `完成：${w} × ${h} 像素 PNG，可直接打印（约 ${(w / 300 * 2.54).toFixed(0)} × ${(h / 300 * 2.54).toFixed(0)} 厘米 @300dpi）。`);
      end(t);
      const url = URL.createObjectURL(blob), img = document.createElement('img'); img.src = url; img.alt = '海报预览'; img.className = 'xpimg'; dlg.querySelector('#xpB').appendChild(img);
      const name = `STOE-海报-${tag()}-${fmtT(t).replace(':', 'm')}s.png`;
      button('保存海报', true, () => save(blob, name, say)); button('关闭', false, () => dlg.close());
    } catch (e) { console.error(e); end(t); dlg.querySelector('#xpS').textContent = '这台设备的显卡放不下这么大的画面，请换一台电脑或关闭其他标签页再试。'; button('关闭', false, () => dlg.close()); }
  }

  // ---- 声场雕塑: the whole piece frozen into one object, at the end of the closing revolution, 4:5 portrait
  async function sculpturePoster() {
    if (!st.A || st.busy || st.A.live) return;
    const t = st.playing ? ctx.now() : st.t, T = st.A.duration, keep = stage.show;
    panel('声场雕塑', '正在渲染：整首曲子凝成的雕塑，32 次叠加采样。');
    await begin();
    try {
      if (!keep || keep.mode !== 'finale') stage.enterFinale();
      if (!stage.sculpt) throw new Error('no sculpture');
      stage.show.still = true; stage.show.k = 1; if (stage.band) stage.band.fade = 0;
      const [w, h] = sizeFor(3840, 0.8); stage.setFixedSize(w, h); stage.update(T, 0, false);
      bar(0.1); const blob = await stage.renderStill(32); bar(1, `完成：${w} × ${h} 像素 PNG。`);
      stage.show.still = false; if (!keep || keep.mode !== 'finale') stage.show = keep;
      end(keep && keep.mode === 'finale' ? T : t);
      const url = URL.createObjectURL(blob), img = document.createElement('img'); img.src = url; img.alt = '声场雕塑预览'; img.className = 'xpimg'; dlg.querySelector('#xpB').appendChild(img);
      button('保存图片', true, () => save(blob, `STOE-声场雕塑-${tag()}.png`, say)); button('关闭', false, () => dlg.close());
    } catch (e) { console.error(e); if (stage.show) stage.show.still = false; if (!keep || keep.mode !== 'finale') stage.show = keep; end(t); dlg.querySelector('#xpS').textContent = '这台设备的显卡放不下这么大的画面，请换一台电脑或关闭其他标签页再试。'; button('关闭', false, () => dlg.close()); }
  }

  // ---- postcards: each section's highlight, flown into and rendered at 3:2 (6 × 4 in at 300 dpi)
  function highlights() {
    const A = st.A, T = A.duration, secs = stage.secInfo || [{ t: 0, q: 0.5 }], out = [], M = stage.moment;
    const cut = stage.journey ? stage.journey.ch.slice(1).map(c => c.t0) : [], nearCut = (x, w) => cut.some(c => Math.abs(c - x) < w);   // never inside a passage between worlds
    // the pieces: the sections, cut again where a journey changes world (each world gets its own panel) and where a
    // section runs long (a long passage gets more than one)
    const bounds = [...new Set([...secs.map(s => s.t), ...cut].map(x => Math.round(x * 100) / 100))].sort((x, y) => x - y), pieces = [];
    for (let i = 0; i < bounds.length; i++) { const a = bounds[i], b = bounds[i + 1] ?? T, n = Math.max(1, Math.round((b - a) / 18));
      let q = 0.5; for (const s of secs) if (s.t <= a + 0.01) q = s.q ?? 0.5;
      for (let k = 0; k < n; k++) pieces.push({ t: a + (b - a) * k / n, q }); }
    for (let i = 0; i < pieces.length; i++) {
      const a = pieces[i].t, b = i + 1 < pieces.length ? pieces[i + 1].t : T; if (b - a < 4) continue;
      const lo = a + (nearCut(a, 0.6) ? 3.2 : 1.5), hi = b - (nearCut(b, 0.6) ? 2.4 : 0.6); if (hi <= lo) continue;
      let best = lo + 0.5, bv = -1;
      if (M && M.t > a && M.t < b - 0.5 && !nearCut(M.t + 0.5, 2.6)) best = M.t + 0.5;   // the song's moment: just after its release
      else for (let x = lo; x < hi; x += 0.1) { const f = Math.round(x * A.fps), v = (A.loud[f] || 0) + 0.6 * (A.flux[f] || 0) * (A.loud[f] || 0); if (v > bv) { bv = v; best = x; } }
      out.push({ t: best, q: pieces[i].q, sec: i, a, b, hero: !!(M && M.t > a && M.t < b) });
    }
    if (out.length > 8) {   // keep the strongest, but never lose a world of the journey or the climax
      const ch = t => stage.journey ? stage.chapterAt(t) : 0, best = {};
      for (const h of out) { const c = ch(h.t); if (!best[c] || h.q > best[c].q) best[c] = h; }
      const rank = h => (h.hero ? 3 : 0) + (best[ch(h.t)] === h ? 2 : 0) + h.q;
      out.sort((x, y) => rank(y) - rank(x)); out.length = 8; out.sort((x, y) => x.t - y.t); }
    return out;
  }
  // ---- the long scroll: one picture for the whole song. Each section's highlight is flown into and rendered with
  // the shape its moment deserves — the song's climax large (4:3), loud passages wide (16:9), two quiet passages in a
  // row side by side (4:5), a lone quiet one as a panorama (21:9) — top to bottom in the order they come. Under each
  // panel a hairline is the whole song, with that panel's section marked in its world's colour. No lettering.
  const worldAt = t => stage.journey ? stage.journey.ch[stage.chapterAt(t)].def : stage.sceneDef;
  const hexOf = n => '#' + (n >>> 0).toString(16).padStart(6, '0');
  function scrollLayout(H) {
    const W = 2000, M = 72, G = 52, PG = 36, CW = W - 2 * M, rows = [];
    if (!H.some(h => h.hero)) { let k = 0; H.forEach((h, i) => { if (h.q > H[k].q) k = i; }); if (H.length) H[k].hero = true; }
    for (let i = 0; i < H.length; i++) { const h = H[i];
      if (h.hero) rows.push({ cells: [{ h, w: CW, ht: Math.round(CW * 3 / 4) }] });
      else if (h.q >= 0.55) rows.push({ cells: [{ h, w: CW, ht: Math.round(CW * 9 / 16) }] });
      else if (i + 1 < H.length && !H[i + 1].hero && H[i + 1].q < 0.55) { const w = (CW - PG) / 2; rows.push({ cells: [{ h, w, ht: Math.round(w * 5 / 4) }, { h: H[i + 1], w, ht: Math.round(w * 5 / 4) }] }); i++; }
      else rows.push({ cells: [{ h, w: CW, ht: Math.round(CW * 9 / 21) }] }); }
    let y = M; for (const r of rows) { let x = M; r.y = y; r.ht = r.cells[0].ht; for (const c of r.cells) { c.x = x; c.y = y; x += c.w + PG; } y += r.ht + G; }
    return { W, Hh: y - G + M, rows, cells: rows.flatMap(r => r.cells) };
  }
  async function postcards() {
    if (!st.A || st.busy) return;
    const t0 = st.playing ? ctx.now() : st.t, H = highlights(), L = scrollLayout(H), T = st.A.duration;
    panel('段落长卷', `正在制作这首歌的长卷：${L.cells.length} 个段落，每一段找出最强的一刻，镜头提前三秒飞入，按它的分量定格成不同画幅，从上到下拼成一张。`);
    await begin(); const shots = [];
    try {
      for (let k = 0; k < L.cells.length && !cancelled; k++) {
        const c = L.cells[k], ht = c.h.t; stage.setFixedSize(even(c.w), even(c.ht));
        stage.cancelShow && stage.cancelShow(); stage.cam.init = false;
        for (let x = Math.max(0, ht - 3); x < ht; x += 1 / 30) { stage.update(x, 1 / 30, true); if (Math.round(x * 30) % 15 === 0) await tick(); }
        stage.update(ht, 1 / 30, true);
        bar((k + 0.5) / L.cells.length, `第 ${k + 1} / ${L.cells.length} 段 · ${fmtT(ht)}`);
        const blob = await stage.renderStill(16), def = worldAt(ht);
        shots.push({ c, blob, def, name: `STOE-段落-${String(k + 1).padStart(2, '0')}-${fmtT(ht).replace(':', 'm')}s.png` });
      }
    } catch (e) { console.error(e); }
    end(t0);
    if (cancelled || shots.length < L.cells.length) { bar(1, cancelled ? '已取消。' : '没有做成长卷。'); button('关闭', false, () => dlg.close()); return; }
    bar(0.97, '正在拼合长卷…');
    // the paper: dark unless every world in it is a light one
    const light = shots.every(x => ['ink', 'peach'].includes(x.def.id)), cv = document.createElement('canvas'); cv.width = L.W; cv.height = L.Hh;
    const g = cv.getContext('2d'), bg = light ? ['#f1ece2', '#e8e1d3'] : ['#0d1014', '#07090c'], fg = light ? '26,29,32' : '233,238,242';
    const gr = g.createLinearGradient(0, 0, 0, L.Hh); gr.addColorStop(0, bg[0]); gr.addColorStop(1, bg[1]); g.fillStyle = gr; g.fillRect(0, 0, L.W, L.Hh);
    for (const x of shots) {
      const img = await createImageBitmap(x.blob), c = x.c;
      g.save(); g.shadowColor = light ? 'rgba(60,40,20,.18)' : 'rgba(0,0,0,.55)'; g.shadowBlur = 28; g.shadowOffsetY = 8; g.fillStyle = bg[0]; g.fillRect(c.x, c.y, c.w, c.ht); g.restore();
      g.drawImage(img, c.x, c.y, c.w, c.ht); img.close && img.close();
      const ly = c.y + c.ht + 18, a = c.h.a ?? c.h.t - 2, b = c.h.b ?? c.h.t + 2;   // the whole song as a hairline, this section in its world's colour
      g.fillStyle = `rgba(${fg},.16)`; g.fillRect(c.x, ly, c.w, 1);
      g.fillStyle = hexOf(x.def.laser || x.def.colA); g.globalAlpha = 0.9; g.fillRect(c.x + c.w * a / T, ly - 1, Math.max(3, c.w * (b - a) / T), 3);
      g.fillStyle = `rgba(${fg},.7)`; g.fillRect(c.x + c.w * c.h.t / T - 0.5, ly - 4, 1, 9); g.globalAlpha = 1;
    }
    const scroll = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.95));
    const B = dlg.querySelector('#xpB'); B.innerHTML = ''; const wrap = document.createElement('div'); wrap.className = 'xpscroll'; const im = document.createElement('img'); im.src = URL.createObjectURL(scroll); im.alt = '段落长卷预览'; wrap.appendChild(im); B.appendChild(wrap);
    bar(1, `完成：${L.W} × ${L.Hh} 像素，${shots.length} 个段落拼成一张（约 ${(scroll.size / 1048576).toFixed(1)} MB）。也可以把每一段的原图打包保存。`);
    button('保存长卷', true, () => save(scroll, `STOE-长卷-${(st.name || tag()).replace(/[\\/:*?"<>|]/g, '_')}.jpg`, say));
    button('各段原图（ZIP）', false, async () => save(await makeZip(shots), `STOE-段落-${tag()}.zip`, say));
    button('关闭', false, () => dlg.close());
  }

  // ---- video: the whole flight, frame by frame (never dropping a frame), with the original music
  const ratios={'16:9':[16,9],'9:16':[9,16],'1:1':[1,1],'4:5':[4,5],'21:9':[7,3]};
  function raster(ratio,size){
    if(ratio==='4:5'||ratio==='1:1'){const h=size*9/16;return [h,ratio==='1:1'?h:h*5/4]}
    const [x,y]=ratios[ratio], scale=Math.floor(size/Math.max(x,y)/2)*2;
    return [x*scale,y*scale];
  }
  const audioConfig=()=>({codec:'mp4a.40.2',sampleRate:st.buffer.sampleRate,numberOfChannels:2,bitrate:192000});
  async function probe(o){
    if(!window.VideoEncoder||!window.VideoFrame)throw Error('浏览器未开放本地 H.264 编码，请尝试桌面 Chrome。');
    const {width,height,framerate,bitrate}=o;
    if(Math.max(width,height)>stage.maxRenderSize())throw Error('超过显卡画布上限，请降低分辨率。');
    const blocks=Math.ceil(width/16)*Math.ceil(height/16),rate=blocks*framerate;
    const level=blocks<=8192&&rate<=245760&&bitrate<=25e6?'28':blocks<=8704&&rate<=522240&&bitrate<=60e6?'2a':blocks<=36864&&rate<=983040?'33':'34';
    if(blocks>36864||rate>2073600)throw Error('超过本导出器的 H.264 画幅限制。');
    if(o.audio){
      const ac=audioConfig();
      if(!window.AudioEncoder||!window.AudioData||ac.sampleRate>65535||!(await AudioEncoder.isConfigSupported(ac)).supported)
        throw Error('此设备不支持当前采样率的 AAC，请更换浏览器或取消原声。');
    }
    for(const profile of ['6400','4d00','42e0']){
      const config={codec:'avc1.'+profile+level,width,height,framerate,bitrate,avc:{format:'avc'},latencyMode:'realtime'};
      try{if((await VideoEncoder.isConfigSupported(config)).supported)return config}catch{}
    }
    throw Error('当前编码器不支持这组参数，请降低尺寸、帧率或码率。');
  }
  let dbPromise;
  function cache(){
    return dbPromise??=new Promise((resolve,reject)=>{
      const r=indexedDB.open('STOE.video.169',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('jobs');
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
  }
  async function dbop(fn,mode='readonly'){
    const db=await cache();
    return new Promise((resolve,reject)=>{
      const t=db.transaction('jobs',mode),request=fn(t.objectStore('jobs'));
      t.oncomplete=()=>resolve(request?.result);t.onabort=()=>reject(t.error||Error('本机缓存失败'));
    });
  }
  const read=k=>dbop(s=>s.get(k));
  async function discard(job){
    await dbop(s=>{s.delete(job.key);for(let i=0;i<job.parts;i++)s.delete(job.uid+':'+i)},'readwrite');
  }
  function jobKey(){
    const b=st.buffer,a=b.getChannelData(0);let h=17;
    for(let i=0;i<a.length;i+=Math.max(1,Math.floor(a.length/16384)))h=Math.imul(h^Math.round(Math.max(-1,Math.min(1,a[i]))*32767),16777619);
    return JSON.stringify([st.name,b.sampleRate,b.length,st.A._snd||h,stage.journey?.ch.map(c=>[c.def.id,c.t0])||stage.sceneDef.id,stage.visual,stage.reduceMotion,'camera174',stage.flightEnabled,stage.direct173,st.program,getLang(),ctx.lyricKey?.()]);
  }
  const video=()=>studio(false),highlight=()=>studio(true);
  async function studio(short){
    if(!st.A||st.busy||!st.buffer||st.live)return alertBox('请先加载一首可回放的音乐。');
    const T=st.A.duration,H=highlightWindow(),key=jobKey();
    panel('视频导出','本机逐帧渲染 · MP4　/　H.264　+　AAC');
    const B=$('xpB'),q=id=>B.querySelector('#'+id);
    const select=(id,name,options,idx=0)=>'<label>'+name+'<select id="'+id+'">'+options.map(([v,l],i)=>'<option value="'+v+'" '+(i===idx?'selected':'')+'>'+l+'</option>').join('')+'</select></label>';
    B.innerHTML='<div class="pro169">'+
      '<div class="grid169">'+select('range169','导出范围',[['all','整首音乐'],['hit','15 秒高光'],['cut','自选区间']],short?1:0)+
      select('ratio169','画面比例',Object.keys(ratios).map(x=>[x,x+'　'+({'16:9':'横屏','9:16':'竖屏','1:1':'方形','4:5':'人像','21:9':'宽银幕'})[x]]),short?1:0)+
      select('size169','分辨率档位',[[1920,'1080p'],[2560,'2K · 1440p'],[3840,'4K · UHD']])+
      select('fps169','帧率',[24,30,60].map(v=>[v,v+' fps']),1)+
      select('rate169','目标码率',[[0,'自动匹配'],...[8,16,24,40,60,80,120].map(v=>[v,v+' Mbps'])])+
      select('ss169','单帧采样',[[1,'标准'],[2,'2 次 · 精细'],[4,'4 次 · 超采样'],[8,'8 次 · 典藏']])+
      '</div><div class="time169"><label>起点（秒）<input id="from169" type="number" min="0" step=".001"></label><label>终点（秒）<input id="to169" type="number" min="0" step=".001"></label></div>'+
      '<div class="opts169"><label><input id="audio169" type="checkbox" checked> 原声</label><label id="cardOpt"><input id="card169" type="checkbox" checked> 4 秒雕塑片尾</label>'+
      (stage.journey?'<label><input id="xpCh" type="checkbox" checked> 章节名</label>':'')+lyrChk()+
      '<label><input id="cache169" type="checkbox" checked> 每 10 秒存断点</label></div>'+
      '<div class="spec169"><div id="shape169"></div><div><b id="dims169"></b><div id="detail169"></div></div></div><small id="hint169" role="status"></small><div id="jobs169"></div></div>';
    const go=button('开始导出',true,()=>launch()),back=button('关闭',false,()=>dlg.close());
    let seq=0,stored,available=true;
    const start=q('from169'),stop=q('to169'),mode=q('range169');
    function setRange(){
      const hit=mode.value==='hit';
      start.value=hit?H.a.toFixed(3):0;stop.value=hit?H.b.toFixed(3):T.toFixed(3);
      start.disabled=stop.disabled=mode.value!=='cut';q('cardOpt').hidden=!hit;
    }
    function options(){
      const hit=mode.value==='hit',cut=mode.value==='cut',card=hit&&q('card169').checked?4:0;
      const a=hit?H.a:cut?start.valueAsNumber:0,b=hit?H.b:cut?Math.min(T,stop.valueAsNumber):T;
      if(!(a>=0&&b>a&&b<=T)||cut&&stop.valueAsNumber>T+.00051)throw Error('请将起止时间设在曲目内，终点应晚于起点。');
      const ratio=q('ratio169').value,[width,height]=raster(ratio,+q('size169').value),framerate=+q('fps169').value;
      const bitrate=(+q('rate169').value||Math.min(120,Math.max(8,Math.round(width*height*framerate*0.245/1e6))))*1e6;
      const count=Math.ceil((b-a)*framerate-1e-8)+card*framerate;
      return {a,b,card,hit,ratio,width,height,framerate,bitrate,count,samples:+q('ss169').value,audio:q('audio169').checked,names:!!q('xpCh')?.checked,lyrics:lyrPicked(B),persist:q('cache169').checked};
    }
    async function validate(){
      const id=++seq;go.disabled=true;
      const hint=q('hint169');hint.textContent='正在检查编码能力…';
      try{
        const o=options(),mb=o.count/o.framerate*(o.bitrate/1e6+(o.audio ? .192 : 0))/8;
        q('dims169').textContent=o.width+' × '+o.height+'　·　'+o.framerate+' fps　·　'+o.bitrate/1e6+' Mbps';
        q('detail169').textContent=(o.count/o.framerate).toFixed(2)+' 秒　/　'+o.count+' 帧　/　约 '+mb.toFixed(1)+' MB';
        const shape=q('shape169');shape.style.width=46*Math.min(1,o.width/o.height)+'px';shape.style.height=46*Math.min(1,o.height/o.width)+'px';
        if(mb>3500)throw Error('单个 MP4 预计超过 3.5 GB，请缩短范围分次导出，或降低码率。');
        await probe(o);if(id!==seq)return;
        hint.textContent=(o.audio?'':'无声视频。')+(o.persist?'仅保存在本浏览器，续渲时请用同一首歌、场景和视觉参数。':'未启用断点，关闭页面后需重新渲染。')+(o.samples>1?' 超采样会延长耗时。':'');
        go.disabled=false;
      }catch(e){if(id===seq)hint.textContent=e.message}
    }
    async function launch(job=null){
      go.disabled=true;back.disabled=true;
      try{
        const o=job?.o||options(),vc=await probe(o);
        if(!dlg.open||!B.contains(mode))return;
        if(!job&&stored&&o.persist){q('hint169').textContent='已有断点，请继续、清除，或取消勾选断点后单独导出。';return}
        if(job&&job.codec!==vc.codec)throw Error('编码器已更换，无法合并。请先保存已有分段。');
        await run(o,vc,job||{key,uid:Date.now()+'-'+Math.random(),o,codec:vc.codec,parts:0,done:0});
      }catch(e){say(e.message)}finally{go.disabled=false;back.disabled=false}
    }
    setRange();mode.onchange=()=>{setRange();validate()};B.querySelector('.pro169').oninput=validate;
    try{stored=await read(key)}catch{available=false}
    if(!B.contains(mode))return;
    if(!available){q('cache169').checked=false;q('cache169').disabled=true}
    if(stored){
      const j=stored,box=q('jobs169');
      box.innerHTML='<p>上次任务　'+j.o.width+' × '+j.o.height+' · '+j.o.framerate+' fps　'+j.done+' / '+j.o.count+' 帧</p>';
      const add=(label,fn)=>{const b=document.createElement('button');b.className='pgbtn';b.textContent=label;b.onclick=fn;box.append(b)};
      add(j.done===j.o.count?'重新封装':'继续上次任务',()=>launch(j));
      const pick=document.createElement('select');pick.setAttribute('aria-label','已存分段');
      for(let i=0;i<j.parts;i++)pick.add(new Option('第 '+(i+1)+' 段',i));box.append(pick);
      add('保存此段',async()=>{try{await savePart(j,+pick.value)}catch(e){say(e.message)}});
      add('清除断点',async()=>{if(confirm('清除这份任务在本机的所有已渲染分段？')){await discard(j);stored=null;box.replaceChildren();validate()}});
    }
    validate();
  }
  // the viewer's lyrics in a video: offered when the song has them and they are switched on (default: included)
  const lyrChk = () => ctx.lyrics && ctx.lyrics() ? `<label class="xpchk"><input type="checkbox" id="xpLy" checked> 带歌词<small>和舞台上看到的一样：逐句出现，唱完的字飞进人声之线</small></label>` : '';
  const lyrPicked = B => { const c = B.querySelector('#xpLy'); return !!(c && c.checked); };
  // ---- 15 秒高光: the strongest 15 seconds, around the climax, cut on the beat, vertical or horizontal, fading in and out
  function highlightWindow() {
    const A = st.A, T = A.duration, L = Math.min(15, T), M = stage.moment, ld = stage.loudS || A.loud;
    const lv = x => ld[Math.max(0, Math.min(ld.length - 1, Math.round(x * (A.fps || 60))))] || 0, mean = (a, b) => { let s = 0, n = 0; for (let x = a; x < b; x += 0.1) { s += lv(x); n++; } return s / Math.max(1, n); };
    let a;
    if (T <= L + 0.5) a = 0;
    else if (M) a = M.t - 0.42 * L;   // the build-up leads in, the release fills the rest
    else { let best = -1; for (let x = 0; x <= T - L; x += 0.25) { const v = mean(x, x + L); if (v > best) { best = v; a = x; } } }
    a = Math.max(0, Math.min(T - L, a));
    // the cut points sit on the beat (or, with no steady beat, on a hit)
    const grid = A.beatReliable && A.beats && A.beats.length ? A.beats : (A.onsets || []);
    const snap = (x, lo, hi) => { let b = x, d = 1e9; for (const g of grid) { if (g < lo || g > hi) continue; const e = Math.abs(g - x); if (e < d) { d = e; b = g; } } return b; };
    if (T > L + 0.5) { a = snap(a, Math.max(0, a - 0.8), Math.min(T - 14, a + 0.8)); }
    let b = T > L + 0.5 ? snap(a + L, a + 14, Math.min(T, a + 16)) : T;
    const card = st.A.live ? 0 : 4;   // the end card: this song's sculpture, rising where the clip ends, flown to without a cut
    return { a, b, fi: 0.7, fo: card ? 0 : 1.4, card };
  }
  // a journey's chapter names, drawn over the frames: each world's name in its own lettering, fading up just after
  // the passage into it, holding, then fading; it rises a few pixels as it comes. Soft shadow, no box.
  const CH_FONT = { silver: ['900', 'var(--f-body)', 0.22, '#ffffff'], ink: ['400', '"Ma Shan Zheng"', 0.06, '#1b1c1f'], glass: ['300', 'body', 0.32, '#ffffff'], lacquer: ['900', 'display', 0.16, '#f4e2bd'],
    tide: ['600', 'display', 0.18, '#ffffff'], cyber: ['900', 'body', 0.26, '#e9ffd0'], forge: ['900', 'body', 0.18, '#ffd9a8'], void: ['300', 'body', 0.42, '#f6ead2'], ice: ['300', 'body', 0.3, '#e2f7ff'],
    dune: ['500', 'display', 0.22, '#f6dcae'], peach: ['600', 'display', 0.18, '#5a2a36'], reef: ['300', 'body', 0.3, '#e6fffb'], ironflower: ['900', 'display', 0.18, '#ffe2b0'] };
  const FAM = { body: '"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif', display: '"Noto Serif SC","Songti SC","STSong",serif', mono: '"JetBrains Mono",ui-monospace,Menlo,monospace' };
  function chapterTitles(W, H) {
    const J = stage.journey; if (!J) return null; const n = J.ch.length;
    const items = J.ch.map((c, i) => { const f = CH_FONT[c.def.id] || ['600', 'body', 0.2, '#ffffff'];
      const fam = f[1] === 'body' || f[1] === 'display' ? FAM[f[1]] : f[1] === 'var(--f-body)' ? FAM.body : `${f[1]},${FAM.display}`;
      return { t: i ? c.t0 + 0.55 * stage.transDur(i) : 0.9, name: tr(c.def.name), sub: getLang() === 'en' ? `Chapter ${i + 1} / ${n}` : `第 ${i + 1} / ${n} 章`, weight: f[0], fam, ls: f[2], col: f[3], light: f[3].startsWith('#1') || f[3].startsWith('#5') }; });
    const vert = H > W, size = Math.round((vert ? 0.06 : 0.036) * W), subS = Math.round(size * 0.3), y = Math.round(H * (vert ? 0.76 : 0.82));
    const draw = (g, t) => {
      for (const it of items) { const a = t - it.t; if (a < 0 || a > 4.2) continue;
        const k = a < 0.7 ? a / 0.7 : a > 3.3 ? 1 - (a - 3.3) / 0.9 : 1, e = k * k * (3 - 2 * k), rise = (1 - Math.min(1, a / 0.9)) ** 2 * size * 0.25;
        g.save(); g.globalAlpha = e; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
        g.shadowColor = it.light ? 'rgba(245,240,230,.85)' : 'rgba(0,0,0,.6)'; g.shadowBlur = size * 0.35;
        g.font = `${it.weight} ${size}px ${it.fam}`; if ('letterSpacing' in g) g.letterSpacing = `${(it.ls * size).toFixed(1)}px`;
        g.fillStyle = it.col; g.fillText(it.name, W / 2 + (('letterSpacing' in g) ? it.ls * size / 2 : 0), y + rise);
        g.font = `400 ${subS}px ${FAM.mono}`; if ('letterSpacing' in g) g.letterSpacing = `${(0.2 * subS).toFixed(1)}px`;
        g.globalAlpha = e * 0.72; g.fillText(it.sub, W / 2 + 0.1 * subS, y + rise + subS * 2.1); g.restore(); }
    };
    return { draw, fonts: items.map(it => `${it.weight} ${size}px ${it.fam}`) };
  }
  // Measure the local AAC pipeline with a private impulse. No microphone or audio output.
  const primingCache=new Map();
  async function priming(sr){
    if(primingCache.has(sr))return primingCache.get(sr);
    if(!window.AudioDecoder)return 0;
    let error,format,peak=0,peakAt=0,frames=0;
    const packets=[];
    const enc=new AudioEncoder({output:(c,m)=>{packets.push(c);format??=m?.decoderConfig},error:e=>error=e});
    try{
      enc.configure(audioConfig());
      for(let i=0;i<12;i++){
        const pcm=new Float32Array(2048);if(i===3)pcm[0]=pcm[1024]=.95;
        const d=new AudioData({format:'f32-planar',numberOfFrames:1024,numberOfChannels:2,sampleRate:sr,timestamp:Math.round(i*1024e6/sr),data:pcm});
        try{enc.encode(d)}finally{d.close()}
      }
      await deadline(enc.flush());if(error)throw error;
    }finally{if(enc.state!=='closed')enc.close()}
    if(!format)return 0;
    const dec=new AudioDecoder({output:d=>{
      try{
        const a=new Float32Array(d.numberOfFrames);d.copyTo(a,{planeIndex:0,format:'f32-planar'});
        for(let i=0;i<a.length;i++)if(Math.abs(a[i])>peak){peak=Math.abs(a[i]);peakAt=frames+i}
        frames+=a.length;
      }finally{d.close()}
    },error:e=>error=e});
    try{dec.configure(format);for(const c of packets)dec.decode(c);await deadline(dec.flush());if(error)throw error}
    finally{if(dec.state!=='closed')dec.close()}
    const lead=peakAt-3072;
    if(peak<.01||lead<0||lead>4096)return 0;
    primingCache.set(sr,lead);return lead;
  }
  async function deadline(work){
    let timer;
    try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('编码超时，请尝试降低规格。')),30000)})])}
    finally{clearTimeout(timer)}
  }
  function track(o){
    return {kind:'video',w:o.width,h:o.height,timescale:90000,data:[],pts:[],sizes:[],deltas:[],keys:[],desc:null};
  }
  function fileName(o){return 'STOE-'+(st.name||'song').replace(/[\\/:*?"<>|]/g,'_')+'-'+o.width+'x'+o.height+'-'+o.framerate+'fps-'+o.a.toFixed(2)}
  async function soundtrack(o,from,to){
    if(!o.audio)return null;
    const buf=st.buffer,sr=buf.sampleRate,fps=o.framerate;
    const at={kind:'audio',timescale:sr,sr,channels:2,bitrate:192000,data:[],pts:[],sizes:[],deltas:[],desc:null};
    at.lead=await priming(sr);
    const L=buf.getChannelData(0),R=buf.numberOfChannels>1?buf.getChannelData(1):L;
    const base=Math.round(from*sr/fps),length=Math.round(to*sr/fps)-base,first=Math.round(o.a*sr)+base,last=Math.round((o.b+o.card)*sr);
    let error;
    const ae=new AudioEncoder({output:(ch,meta)=>{
      const d=new Uint8Array(ch.byteLength);ch.copyTo(d);
      at.data.push(d);at.sizes.push(d.length);at.pts.push(at.deltas.length*1024);at.deltas.push(1024);
      if(meta?.decoderConfig?.description)at.desc=new Uint8Array(meta.decoderConfig.description).slice();
    },error:e=>error=e});
    try{
      ae.configure(audioConfig());
      for(let i=0;i<length+at.lead;i+=1024){
        const m=Math.min(1024,length+at.lead-i),d=new Float32Array(2*m),s=first+i,e=Math.min(s+m,last,first+length,buf.length);
        if(e>s){d.set(L.subarray(s,e));d.set(R.subarray(s,e),m)}
        if(o.hit)for(let j=0;j<m;j++){
          const x=(base+i+j)/sr,k=Math.max(0,Math.min(1,x/.7,(o.b-o.a+o.card-x)/(o.card?1.6:1.4))),g=k*k*(3-2*k);
          d[j]*=g;d[m+j]*=g;
        }
        const frame=new AudioData({format:'f32-planar',sampleRate:sr,numberOfFrames:m,numberOfChannels:2,timestamp:Math.round(i*1e6/sr),data:d});
        try{ae.encode(frame)}finally{frame.close()}
        while(ae.encodeQueueSize>32&&!error)await tick();
        if(error)throw error;
      }
      await deadline(ae.flush());if(error)throw error;
    }finally{if(ae.state!=='closed')ae.close()}
    if(!at.desc){const i=[96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000].indexOf(sr);
      if(i<0)throw Error('AAC 采样率无法封装');const v=(2<<11)|(i<<7)|16;at.desc=Uint8Array.of(v>>8,v&255)}
    if(at.data.length*1024<length+at.lead)throw Error('音轨不完整');
    at.playLength=length;
    return at;
  }
  async function assemble(j,lo=0,hi=j.parts){
    const vt=track(j.o);let from,end;
    for(let i=lo;i<hi;i++){
      const p=await read(j.uid+':'+i);
      if(!p||p.start!==(end??p.start)||!p.keys[0])throw Error('分段缺失，无法拼接。');
      from??=p.start;end=p.start+p.sizes.length;
      if(vt.desc&&(p.desc.length!==vt.desc.length||p.desc.some((v,k)=>v!==vt.desc[k])))throw Error('分段编码配置已变化，请分别保存。');
      vt.desc=p.desc;let pos=0;
      for(let k=0;k<p.sizes.length;k++){
        const n=p.sizes[k];vt.data.push(p.bytes.slice(pos,pos+n));pos+=n;vt.sizes.push(n);vt.keys.push(p.keys[k]);
        vt.pts.push(vt.deltas.length*90000/j.o.framerate);vt.deltas.push(90000/j.o.framerate);
      }
    }
    return muxMP4(vt,await soundtrack(j.o,from,end));
  }
  async function savePart(j,i){
    const blob=await assemble(j,i,i+1);await save(blob,fileName(j.o)+'-part'+(i+1)+'.mp4',say);
  }
  async function run(o,vc,job){
    const {width:w,height:h,framerate:fps,a,b,card,count:N}=o,first=job.done,body=N-card*fps;
    const keep=stage.show,t0=ctx.now(),dt=1/fps,step=90000/fps;
    const B=$('xpB'),F=$('xpF');B.innerHTML='<canvas class="xpprev"></canvas>';F.replaceChildren();
    const prev=B.firstChild;prev.width=Math.round(380*w/Math.max(w,h));prev.height=Math.round(380*h/Math.max(w,h));
    const pc=prev.getContext('2d'),mix=document.createElement('canvas');mix.width=w;mix.height=h;
    const g=mix.getContext('2d',{alpha:false}),titles=o.names?chapterTitles(w,h):null,lyrics=o.lyrics?ctx.lyrics?.():null;
    let pause=false,ve,failure,mp4,vt=track(o),desc,encoderError;
    const halt=button(o.persist?'暂停并存断点':'取消',false,()=>{if(o.persist)pause=true;else cancelled=true;halt.disabled=true});
    await begin();
    try{
      if(first<N){
        stage.setFixedSize(w,h);stage.cancelShow();stage.cam.init=false;stage.lastEmitT=-10;
        if(stage.canvas.width!==w||stage.canvas.height!==h)throw Error('画布尺寸不匹配，请降低分辨率。');
        const gl=stage.renderer.getContext();
        const stamp=i=>Math.round(i*1e6/fps);
        ve=new VideoEncoder({output:(chunk,meta)=>{
          const d=new Uint8Array(chunk.byteLength);chunk.copyTo(d);
          const pos=job.done+vt.data.length;
          if(Math.abs(chunk.timestamp-stamp(pos))>2||(!vt.data.length&&chunk.type!=='key'))encoderError=Error('编码器跳帧或帧序异常，请降低导出规格。');
          if(meta?.decoderConfig?.description)desc=new Uint8Array(meta.decoderConfig.description).slice();
          vt.desc=desc;vt.sizes.push(d.length);vt.keys.push(chunk.type==='key');vt.pts.push(pos*step);vt.deltas.push(step);vt.data.push(d);
        },error:e=>encoderError=e});
        ve.configure(vc);
        if(titles||lyrics)await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,2000))]);
        bar(first/N,'准备运镜与粒子…');
        const start=Math.min(first,body);
        const warm=Math.max(-Math.floor(a*fps),start-6*fps);
        stage.prefill(Math.max(0,a+warm*dt));
        for(let i=warm;i<start;i++){stage.update(a+i*dt,dt,true);if(i%48===0)await tick()}
        const background='#'+(stage.sceneDef.bg>>>0).toString(16).padStart(6,'0');
        const ts=performance.now();
        const smooth=x=>{x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)};
        for(let i=first;i<N&&!cancelled;i++){
          const cardFrame=i>=body,t=cardFrame?b:a+i*dt;
          if(cardFrame){
            const s=(i-body)*dt,lin=(x,l,h)=>Math.min(1,Math.max(0,(x-l)/(h-l)));
            if(i===body||i===first)stage.enterFinale(b);
            if(!stage.sculpt)throw Error('雕塑片尾未能生成。');
            const rk=lin(s,.2,2);
            stage.show.card={rev:rk<1?1-(1-rk)**2.2:1.001,dim:smooth(lin(s,.7,2.3)),tw:22+6*s/card};
            stage.show.k=lin(s,0,1.8);
          }
          stage.update(t,dt,!cardFrame);
          if(o.samples>1)await stage.renderStill(o.samples,true);else stage.render();
          if(stage.gpuLost||gl.isContextLost()||gl.getError())throw Error('显卡渲染失败，请尝试降低采样或分辨率。');
          g.drawImage(stage.canvas,0,0,w,h);
          if(!cardFrame){titles?.draw(g,t);lyrics?.draw(g,w,h,t)}
          if(o.hit){
            const k=smooth(cardFrame?(N-i-1)/(.8*fps):Math.min((t-a)/.7,card?1:(b-t)/1.4));
            if(k<1){g.globalAlpha=1-k;g.fillStyle=background;g.fillRect(0,0,w,h);g.globalAlpha=1}
          }
          const frame=new VideoFrame(mix,{timestamp:stamp(i),duration:stamp(i+1)-stamp(i)});
          try{ve.encode(frame,{keyFrame:i===job.done||i%(fps*2)===0})}finally{frame.close()}
          const until=performance.now()+15000;
          while(ve.encodeQueueSize>1&&!encoderError){
            if(performance.now()>until||gl.isContextLost())throw Error('编码器未响应，请降低导出规格。');
            await new Promise(r=>setTimeout(r,4));
          }
          if(encoderError)throw encoderError;
          if(i%3===0||i===first){
            pc.drawImage(mix,0,0,prev.width,prev.height);
            const eta=(performance.now()-ts)/1000/(i-first+1)*(N-i-1);
            bar((i+1)/N,(i+1)+' / '+N+' 帧　·　预计剩余 '+fmtT(eta)+(job.parts?'　·　已存 '+job.parts+' 段':''));
            await tick();
          }
          if((o.persist&&(i+1-job.done>=10*fps||pause||cancelled))||i===N-1){
            await deadline(ve.flush());if(encoderError)throw encoderError;
            if(!vt.desc||job.done+vt.data.length!==i+1)throw Error('编码帧数不完整，请降低导出规格。');
            if(o.persist){
              const part={start:job.done,sizes:vt.sizes,keys:vt.keys,desc:vt.desc,bytes:new Blob(vt.data)};
              const next={...job,done:i+1,parts:job.parts+1};
              await dbop(s=>{s.put(part,job.uid+':'+job.parts);s.put(next,job.key)},'readwrite');
              Object.assign(job,next);vt=track(o);
            }
            if(pause||cancelled)break;
          }
        }
      }
      if(!pause&&!cancelled){
        halt.disabled=true;bar(1,'正在封装音轨与视频…');
        mp4=o.persist?await assemble(job):muxMP4(vt,await soundtrack(o,0,N));
      }
    }catch(e){failure=e}
    finally{
      if(ve&&ve.state!=='closed')ve.close();
      try{if(card&&stage.show!==keep){stage.disposeSculpture();stage.show=null;if(keep?.mode==='finale')stage.enterFinale()}stage.show=keep;end(t0)}
      finally{st.busy=false}
    }
    F.replaceChildren();$('xpBar').hidden=true;
    if(!mp4){
      say((failure?'导出中断 · '+failure.message:'已停止')+(job.parts?'　已保存 '+job.done+' 帧，可继续或下载分段。':''));
      button('返回导出设置',true,()=>studio(o.hit));button('关闭',false,()=>dlg.close());return;
    }
    const v=document.createElement('video');v.src=URL.createObjectURL(mp4);v.controls=true;v.playsInline=true;v.className='xpvid';B.replaceChildren(v);
    dlg.addEventListener('close',()=>{v.pause();URL.revokeObjectURL(v.src);v.removeAttribute('src');v.load();if(B.contains(v)){B.replaceChildren();F.replaceChildren()}},{once:true});
    say(w+' × '+h+'　·　'+fps+' fps　·　'+(N/fps).toFixed(2)+' 秒　·　'+(mp4.size/1e6).toFixed(1)+' MB'+(o.persist?'　分段保留在本机，可在导出设置清除。':''));
    button('保存视频',true,()=>save(mp4,fileName(o)+'.mp4',say));
    if(job.parts)button('管理分段',false,()=>{dlg.close();setTimeout(()=>studio(o.hit),100)});
    button('关闭',false,()=>dlg.close());
  }
  return { poster, sculpturePoster, postcards, video, highlight };
}
