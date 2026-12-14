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
  return box('trak', full('tkhd', 0, 3, tkhd.out()), box('mdia', full('mdhd', 0, 0, mdhd), full('hdlr', 0, 0, hdlr), minf));
}
export function muxMP4(video, audio) {
  // samples interleaved by time, one sample per chunk
  const order = []; video.data.forEach((d, i) => order.push([video.pts[i] / video.timescale, 0, i])); if (audio) audio.data.forEach((d, i) => order.push([audio.pts[i] / audio.timescale, 1, i]));
  order.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const tracks = audio ? [video, audio] : [video];
  const durMs = Math.round(1000 * Math.max(...tracks.map(t => t.deltas.reduce((s, x) => s + x, 0) / t.timescale)));
  const build = base => { const offs = tracks.map(t => new Array(t.sizes.length)); let p = base; for (const [, k, i] of order) { offs[k][i] = p; p += tracks[k].sizes[i]; }
    const mvhd = new W().u32(0).u32(0).u32(1000).u32(durMs).u32(0x10000).u16(0x0100).zeros(10); for (const m of MATRIX) mvhd.u32(m); mvhd.zeros(24).u32(tracks.length + 1);
    return box('moov', full('mvhd', 0, 0, mvhd.out()), ...tracks.map((t, k) => trak(t, k + 1, durMs, offs[k]))); };
  const ftyp = box('ftyp', new W().str('isom').u32(0x200).str('isom').str('iso2').str('avc1').str('mp41').out());
  const size = tracks.reduce((s, t) => s + t.sizes.reduce((a, b) => a + b, 0), 0);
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
    if (restoreT != null) { st.t = restoreT; stage.cam.init = false; stage.update(restoreT, 0, false); }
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
  async function videoSupport() {
    if (!window.VideoEncoder || !window.VideoFrame) return null;   // (Safari had the video encoder before the audio one: the sound is optional)
    const sr = st.buffer.sampleRate;
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
      const vc = { codec, width: 1920, height: 1080, bitrate: 8e6, framerate: 30, avc: { format: 'avc' } };
      try { if ((await VideoEncoder.isConfigSupported(vc)).supported) { const ac = { codec: 'mp4a.40.2', sampleRate: sr, numberOfChannels: 2, bitrate: 192000 };
        let ok = false; try { ok = !!window.AudioEncoder && (await AudioEncoder.isConfigSupported(ac)).supported; } catch {} return { codec, audio: ok }; } } catch {}
    }
    return null;
  }
  async function video() {
    if (!st.A || st.busy) return;
    const sup = await videoSupport();
    panel('导出视频', '把整首歌的飞行逐帧渲染成 MP4（H.264 + AAC 原曲），可以直接发朋友圈。逐帧渲染不会掉帧，比实时稍慢，请保持这个页面开着。');
    if (!sup) { dlg.querySelector('#xpS').textContent = '这个浏览器还不能在本机编码视频。请用最新版的 Chrome、Edge 或 Safari 打开再试。'; button('关闭', false, () => dlg.close()); return; }
    const B = dlg.querySelector('#xpB'); B.innerHTML = `<div class="xpopt" role="radiogroup" aria-label="画面方向">
      <label><input type="radio" name="xpo" value="v" checked> 竖屏 1080 × 1920<small>手机全屏、朋友圈</small></label>
      <label><input type="radio" name="xpo" value="h"> 横屏 1920 × 1080<small>电脑、电视</small></label></div>
      ${stage.journey ? `<label class="xpchk"><input type="checkbox" id="xpCh" checked> 带章节名<small>每到一个新世界，画面下方浮现它的名字</small></label>` : ''}
      ${lyrChk()}
      <p class="xpnote">${fmtT(st.A.duration)} · 30 帧/秒 · 约 ${Math.round(st.A.duration * 8.2 / 8)} MB${sup.audio ? '' : ' · 这个浏览器不能编码 AAC，视频将没有声音'}</p>`;
    button('开始导出', true, () => { const ch = B.querySelector('#xpCh'); run(B.querySelector('input[name=xpo]:checked').value === 'v', sup, !!(ch && ch.checked), null, lyrPicked(B)); }); button('取消', false, () => dlg.close());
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
  async function highlight() {
    if (!st.A || st.busy) return;
    const sup = await videoSupport();
    panel('15 秒高光', '自动找出全曲最强的 15 秒（围绕高潮，起止点卡在拍子上），开头结尾自然淡入淡出。竖屏适合抖音、视频号，横屏适合 B 站、YouTube。');
    if (!sup) { dlg.querySelector('#xpS').textContent = '这个浏览器还不能在本机编码视频。请用最新版的 Chrome、Edge 或 Safari 打开再试。'; button('关闭', false, () => dlg.close()); return; }
    const H = highlightWindow();
    const B = dlg.querySelector('#xpB'); B.innerHTML = `<div class="xpopt" role="radiogroup" aria-label="画面方向">
      <label><input type="radio" name="xpo" value="v" checked> 竖屏 1080 × 1920<small>抖音、视频号、小红书</small></label>
      <label><input type="radio" name="xpo" value="h"> 横屏 1920 × 1080<small>B 站、YouTube</small></label></div>
      ${lyrChk()}
      <p class="xpnote">${fmtT(H.a)} – ${fmtT(H.b)} · ${(H.b - H.a).toFixed(1)} 秒${H.card ? ` + 结尾雕塑 ${H.card.toFixed(1)} 秒` : ''} · 30 帧/秒${sup.audio ? '' : ' · 这个浏览器不能编码 AAC，视频将没有声音'}</p>`;
    button('开始导出', true, () => run(B.querySelector('input[name=xpo]:checked').value === 'v', sup, false, H, lyrPicked(B))); button('取消', false, () => dlg.close());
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
  async function run(vertical, sup, withNames = false, clip = null, withLyr = false) {
    const W0 = vertical ? 1080 : 1920, H0 = vertical ? 1920 : 1080, fps = 30, A = st.A, buf = st.buffer, T = A.duration, t0 = st.t;
    const cA = clip ? clip.a : 0, cB = clip ? clip.b : T, N = Math.ceil((cB - cA) * fps), card = clip && clip.card ? clip.card : 0, NC = Math.ceil(card * fps), NT = N + NC, keepShow = stage.show;
    // a clip fades in from and out to the world's own ground colour (paper stays paper, night stays night)
    const fadeK = t => clip ? Math.min(1, Math.max(0, (t - cA) / clip.fi), clip.fo ? Math.max(0, (cB - t) / clip.fo) : 1) : 1, smooth = k => k * k * (3 - 2 * k);
    dlg.querySelector('#xpB').innerHTML = '<canvas class="xpprev" width="270" height="480"></canvas>'; dlg.querySelector('#xpF').innerHTML = '';
    const prev = dlg.querySelector('.xpprev'); prev.width = vertical ? 216 : 384; prev.height = vertical ? 384 : 216; const pctx = prev.getContext('2d');
    button('取消', false, () => { cancelled = true; });
    await begin();
    const vt = { kind: 'video', w: W0, h: H0, timescale: 90000, data: [], pts: [], sizes: [], deltas: [], keys: [], desc: null };
    const at = sup.audio ? { kind: 'audio', timescale: buf.sampleRate, sr: buf.sampleRate, channels: 2, bitrate: 192000, data: [], pts: [], sizes: [], deltas: [], desc: null } : null;
    let failed = null;
    try {
      // the music first (fast): the decoded original, in 1024-sample frames
      if (at) {
        const ae = new AudioEncoder({ output: (ch, meta) => { const d = new Uint8Array(ch.byteLength); ch.copyTo(d); at.data.push(d); at.sizes.push(d.length); at.pts.push(Math.max(0, Math.round(ch.timestamp * at.timescale / 1e6))); at.deltas.push(Math.round((ch.duration || 1024 * 1e6 / at.sr) * at.timescale / 1e6) || 1024);
          if (meta && meta.decoderConfig && meta.decoderConfig.description && !at.desc) { const ds = meta.decoderConfig.description; at.desc = new Uint8Array(ds instanceof ArrayBuffer ? ds : ds.buffer.slice(ds.byteOffset, ds.byteOffset + ds.byteLength)); } }, error: e => { failed = e; } });
        ae.configure({ codec: 'mp4a.40.2', sampleRate: buf.sampleRate, numberOfChannels: 2, bitrate: 192000 });
        const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L, s0 = Math.round(cA * buf.sampleRate), n = Math.round((cB + card) * buf.sampleRate) - s0, tot = n / buf.sampleRate;   // the music runs on under the end card (silence past the song's end)
        for (let i = 0; i < n; i += 1024) { const m = Math.min(1024, n - i), d = new Float32Array(m * 2); { const e0 = Math.min(buf.length, s0 + i), e1 = Math.min(buf.length, s0 + i + m); d.set(L.subarray(e0, e1), 0); d.set(R.subarray(e0, e1), m); }
          if (clip) for (let k = 0; k < m; k++) { const x = (i + k) / buf.sampleRate, g = smooth(Math.min(1, x / clip.fi, Math.max(0, (tot - x) / (card ? 1.6 : clip.fo)))); d[k] *= g; d[m + k] *= g; }
          ae.encode(new AudioData({ format: 'f32-planar', sampleRate: buf.sampleRate, numberOfFrames: m, numberOfChannels: 2, timestamp: Math.round(i * 1e6 / buf.sampleRate), data: d }));
          if (ae.encodeQueueSize > 64) await tick(); }
        await ae.flush(); ae.close();
        if (!at.desc) { const fi = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000].indexOf(at.sr); const v = (2 << 11) | ((fi < 0 ? 4 : fi) << 7) | (2 << 3); at.desc = Uint8Array.of(v >> 8, v & 255); }
      }
      // the flight: every frame rendered at full size, then encoded
      const ve = new VideoEncoder({ output: (ch, meta) => { const d = new Uint8Array(ch.byteLength); ch.copyTo(d); vt.data.push(d); vt.sizes.push(d.length); vt.pts.push(Math.round(ch.timestamp * 90000 / 1e6)); vt.keys.push(ch.type === 'key');
        if (meta && meta.decoderConfig && meta.decoderConfig.description && !vt.desc) { const ds = meta.decoderConfig.description; vt.desc = new Uint8Array(ds instanceof ArrayBuffer ? ds : ds.buffer.slice(ds.byteOffset, ds.byteOffset + ds.byteLength)); } }, error: e => { failed = e; } });
      ve.configure({ codec: sup.codec, width: W0, height: H0, bitrate: 8e6, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' });
      stage.setFixedSize(W0, H0); stage.cancelShow && stage.cancelShow(); stage.cam.init = false; stage.lastEmitT = -10;
      const CT = withNames ? chapterTitles(W0, H0) : null, LYR = withLyr && ctx.lyrics ? ctx.lyrics() : null; let comp = null, cg = null;
      if (clip) {   // the flight is already under way when the clip opens: trails, particles and camera settle first
        for (let x = Math.max(0, cA - 6); x < cA; x += 1 / fps) stage.update(x, 1 / fps, true);
        comp = document.createElement('canvas'); comp.width = W0; comp.height = H0; cg = comp.getContext('2d'); }
      const bgHex = '#' + (stage.sceneDef.bg >>> 0).toString(16).padStart(6, '0');
      if (LYR && !cg) { comp = document.createElement('canvas'); comp.width = W0; comp.height = H0; cg = comp.getContext('2d');
        try { await Promise.race([document.fonts.load('600 40px "Noto Serif SC"', '歌词'), new Promise(r => setTimeout(r, 4000))]); } catch {} }
      if (CT && !cg) { comp = document.createElement('canvas'); comp.width = W0; comp.height = H0; cg = comp.getContext('2d');
        try { await Promise.race([Promise.all(CT.fonts.map(f => document.fonts.load(f, '旅程章世界'))), new Promise(r => setTimeout(r, 4000))]); } catch {} }
      const tStart = performance.now();
      for (let i = 0; i < NT && !cancelled && !failed; i++) {
        const t = Math.min(T, cA + i / fps), inCard = i >= N;
        if (!inCard) { stage.update(t, 1 / fps, true); stage.render(); }
        else {   // the end card, with no cut: the piece grows into its sculpture right where the clip ends; the camera
          // flies from the clip's last frame to it, the world recedes behind it, and it turns slowly until the close
          const j = i - N, s = j / fps, lin = (x, a, b) => Math.max(0, Math.min(1, (x - a) / (b - a)));
          if (j === 0) stage.enterFinale(cB);
          if (!stage.sculpt) break;
          const rk = lin(s, 0.2, 2.0), dk = lin(s, 0.7, 2.3);
          stage.show.card = { rev: rk < 1 ? 1 - (1 - rk) ** 2.2 : 1.001, dim: smooth(dk), tw: 22 + 6 * s / card };
          stage.show.k = lin(s, 0, 1.8); stage.update(cB, 1 / fps, false); stage.render(); }
        let src = stage.canvas; if (CT || clip || LYR) { cg.globalAlpha = 1; cg.drawImage(stage.canvas, 0, 0, W0, H0); if (CT) CT.draw(cg, t); if (LYR && !inCard) LYR.draw(cg, W0, H0, t);
          if (clip) { const j = i - N, k = smooth(inCard ? Math.min(1, (NC - 1 - j) / (0.8 * fps)) : fadeK(t)); if (k < 1) { cg.globalAlpha = 1 - k; cg.fillStyle = bgHex; cg.fillRect(0, 0, W0, H0); cg.globalAlpha = 1; } }
          src = comp; }
        const vf = new VideoFrame(src, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
        ve.encode(vf, { keyFrame: i % (fps * 2) === 0 }); vf.close();
        if (i % 6 === 0) { pctx.drawImage(src, 0, 0, prev.width, prev.height);
          const el = (performance.now() - tStart) / 1000, eta = el / (i + 1) * (NT - i - 1); bar(i / NT, `正在渲染 ${fmtT(t)} / ${fmtT(cB)} · 还需约 ${eta > 90 ? Math.ceil(eta / 60) + ' 分钟' : Math.ceil(eta) + ' 秒'}`); }
        while (ve.encodeQueueSize > 4 && !failed) await new Promise(r => setTimeout(r, 2));
        if (i % 3 === 0) await tick();
      }
      if (!cancelled && !failed) { bar(1, '正在封装 MP4…'); await ve.flush(); }
      ve.close();
    } catch (e) { failed = e; }
    if (card) { stage.disposeSculpture(); stage.show = null; if (keepShow && keepShow.mode === 'finale') stage.enterFinale(); stage.show = keepShow; }   // the clip's sculpture stood mid-route: the real one is rebuilt
    end(t0);
    if (failed || cancelled) { console.error(failed); dlg.querySelector('#xpS').textContent = cancelled ? '已取消。' : '导出时出错了，请刷新页面后再试。'; dlg.querySelector('#xpF').innerHTML = ''; button('关闭', false, () => dlg.close()); return; }
    // durations from the timestamps (frames come out in presentation order: no reordering in these encoders);
    // should one ever not, the frames are put in order by time
    if (vt.pts.some((p, i) => i && p < vt.pts[i - 1])) { const o = vt.pts.map((p, i) => i).sort((a, b) => vt.pts[a] - vt.pts[b]); for (const k of ['data', 'pts', 'sizes', 'keys']) vt[k] = o.map(i => vt[k][i]); }
    for (let i = 0; i < vt.pts.length; i++) vt.deltas.push(i + 1 < vt.pts.length ? Math.max(1, vt.pts[i + 1] - vt.pts[i]) : 90000 / fps);
    const mp4 = muxMP4(vt, at && at.data.length ? at : null), name = `STOE-${(st.name || 'song').replace(/[\\/:*?"<>|]/g, '_')}-${clip ? (vertical ? '15秒高光' : '15秒高光-横屏') : vertical ? '竖屏' : '横屏'}.mp4`;
    dlg.querySelector('#xpB').innerHTML = ''; const v = document.createElement('video'); v.src = URL.createObjectURL(mp4); v.controls = true; v.playsInline = true; v.className = 'xpvid'; dlg.querySelector('#xpB').appendChild(v);
    dlg.querySelector('#xpS').textContent = `完成：${W0} × ${H0} · ${clip ? (cB - cA + card).toFixed(1) + ' 秒' : fmtT(T)} · ${(mp4.size / 1048576).toFixed(0)} MB。保存后可以直接发到朋友圈或微信。`;
    dlg.querySelector('#xpF').innerHTML = ''; button('保存视频', true, () => save(mp4, name, say)); button('关闭', false, () => dlg.close());
  }
  return { poster, sculpturePoster, postcards, video, highlight };
}
