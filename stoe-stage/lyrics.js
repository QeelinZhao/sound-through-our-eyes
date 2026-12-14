// 歌词: the viewer's own lyrics, drawn on a 2D canvas over the stage, and identically into exported video.
// One line at a time above the dock; with enhanced LRC the words light as they are sung.
// 歌词融入画面 (lyrics in the picture), which can be switched off on its own:
//   · the chorus (the loudest group of sections that comes back) is set larger, and the line at the song's climax
//     larger still;
//   · when a line has been sung its letters come apart into fine light and fly to the place on the vocal line where
//     each of them was sung, following it as it drifts off, and fade there (with no vocal line they rise and fade);
//   · the camera's cuts land on line starts (stage.lyricCuts).
// Everything is a function of the song time, so a seek, a pause or a video export draws exactly the same frame.
// Nothing here adds words: only the viewer's lyrics are drawn.

const LRC_T = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const lrcSec = (m, s, f) => Number(m) * 60 + Number(s) + (f ? Number(f) / 10 ** f.length : 0);
// [mm:ss.xx] stamps (several per line allowed), [offset:±ms], and enhanced <mm:ss.xx> per-word stamps
export function parseLRC(text) {
  const off = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(text), shift = off ? Number(off[1]) / 1000 : 0, lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const ts = [...raw.matchAll(LRC_T)]; if (!ts.length) continue;
    let body = raw.replace(LRC_T, '').trim(), words = null;
    if (/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/.test(body)) {
      words = []; const re = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>([^<]*)/g; let m;
      while ((m = re.exec(body))) if (m[4]) words.push({ t: lrcSec(m[1], m[2], m[3]) - shift, s: m[4] });
      body = words.map(w => w.s).join('').trim(); if (!words.length) words = null;
    }
    for (const m of ts) lines.push({ t: lrcSec(m[1], m[2], m[3]) - shift, text: body, words });
  }
  lines.sort((a, b) => a.t - b.t);
  return lines.some(l => l.text) ? lines : null;
}
const pad2 = n => String(n).padStart(2, '0');
export const lrcStamp = t => { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - 60 * m; return `[${pad2(m)}:${pad2(Math.floor(s))}.${pad2(Math.min(99, Math.round((s % 1) * 100)))}]`; };

const HOLD = 12, DISS = 1.9;                                   // a line stays at most 12 s; its letters fly for 1.9 s
const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/;
const sm = (a, b, x) => { const k = Math.max(0, Math.min(1, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
const hash = i => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

export class Lyrics {
  constructor(stage) { this.stage = stage; this.lines = null; this.cache = new Map(); this.meas = document.createElement('canvas').getContext('2d'); }
  set(lines) { this.lines = lines; this.cache.clear(); this._A = null; }
  // line ends, chorus and climax flags: from the song's sections (which come back, how loud) and its moment
  prep() {
    const S = this.stage, A = S.A, L = this.lines; if (!L || !A) return;
    const key = `${A.duration}|${S.moment ? S.moment.t : -1}|${L.length}`; if (this._A === key) return; this._A = key;
    for (let i = 0; i < L.length; i++) { const nx = i + 1 < L.length ? L[i + 1].t : 1e9; L[i].end = Math.min(nx, L[i].t + HOLD);
      L[i].sung = L[i].words ? Math.min(L[i].end, L[i].words[L[i].words.length - 1].t + 0.6) : Math.min(L[i].end, L[i].t + 0.32 * [...L[i].text].length + 0.6); L[i].ch = false; L[i].peak = false; }
    const sec = A.sections || [], grp = A.secGroup, info = S.secInfo || [];
    if (grp && sec.length > 2) {
      const cnt = new Map(), q = new Map(); for (let i = 0; i < sec.length; i++) { const g = grp[i]; cnt.set(g, (cnt.get(g) || 0) + 1); q.set(g, (q.get(g) || 0) + ((info[i] && info[i].q) ?? 0.5)); }
      let best = -1, bq = 0.45; for (const [g, n] of cnt) if (n >= 2 && q.get(g) / n > bq) { bq = q.get(g) / n; best = g; }
      if (best >= 0) for (const l of L) { let k = 0; while (k + 1 < sec.length && sec[k + 1] <= l.t + 0.5) k++; l.ch = grp[k] === best; }
    }
    if (S.moment) { const m = S.moment.t; let pk = null; for (const l of L) if (l.text && l.t <= m + 2 && l.end > m - 1) pk = l; if (pk) pk.peak = true; }
  }
  // lay a line out: glyph by glyph (so every glyph's place is known for its flight), wrapped within maxW, centred
  layout(l, base, maxW, font) {
    const g = this.meas, size = base * (l.peak ? 1.42 : l.ch ? 1.2 : 1), ls = size * (l.ch || l.peak ? 0.1 : 0.06);
    g.font = `600 ${size}px ${font}`;
    // tokens: a CJK glyph alone, a run of Latin letters (with its trailing space) as one; each knows its word
    const chars = [...l.text], wOf = new Int16Array(chars.length).fill(-1);
    if (l.words) { let c = 0; l.words.forEach((w, j) => { for (const _ of [...w.s]) { if (c < chars.length) wOf[c] = j; c++; } }); }
    const toks = []; for (let i = 0; i < chars.length;) { if (CJK.test(chars[i]) || chars[i] === ' ') { toks.push([i, i + 1]); i++; continue; }
      let j = i; while (j < chars.length && !CJK.test(chars[j]) && chars[j] !== ' ') j++; toks.push([i, j]); i = j; }
    const wd = chars.map(c => g.measureText(c).width + ls), rows = [[]]; let x = 0;
    for (const [a, b] of toks) { let w = 0; for (let i = a; i < b; i++) w += wd[i];
      if (x + w > maxW && rows[rows.length - 1].length && chars[a] !== ' ') { rows.push([]); x = 0; }
      for (let i = a; i < b; i++) rows[rows.length - 1].push(i); x += w; }
    const lh = size * 1.38, glyphs = [];
    rows.forEach((r, ri) => { while (r.length && chars[r[r.length - 1]] === ' ') r.pop(); let w = 0; for (const i of r) w += wd[i]; w -= ls; let gx = -w / 2;
      for (const i of r) { glyphs.push({ c: chars[i], i, x: gx, y: (ri - rows.length + 1) * lh, w: wd[i] - ls, word: wOf[i] }); gx += wd[i]; } });
    return { size, glyphs, n: chars.length, lh, rows: rows.length };
  }
  // the glyphs' pixels, sampled on a grid: the particles a line breaks into (positions relative to the line's anchor)
  grains(l, lay, font) {
    const pad = Math.ceil(lay.size), xs = lay.glyphs.map(q => q.x), W = Math.ceil(Math.max(...xs.map((x, k) => -x + 0), ...lay.glyphs.map(q => q.x + q.w)) * 2 + 2 * pad), H = Math.ceil(lay.rows * lay.lh + 2 * pad);
    if (!(W > 0 && H > 0)) return []; const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d', { willReadFrequently: true });
    g.font = `600 ${lay.size}px ${font}`; g.textBaseline = 'alphabetic'; g.fillStyle = '#fff';
    const ox = W / 2, oy = H - pad - lay.size * 0.28; for (const q of lay.glyphs) g.fillText(q.c, ox + q.x, oy + q.y);
    const d = g.getImageData(0, 0, W, H).data; let step = Math.max(2, Math.round(lay.size / 13)), out;
    for (;;) { out = []; for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (d[(y * W + x) * 4 + 3] > 110) {
        const px = x - ox; let best = lay.glyphs[0], bd = 1e9; for (const q of lay.glyphs) { const dx = px - (q.x + q.w / 2), dy = (y - oy) - (q.y - lay.size * 0.35), e = dx * dx + dy * dy; if (e < bd) { bd = e; best = q; } }
        out.push({ x: px, y: y - oy, gi: best.i, k: out.length }); }
      if (out.length <= 2400 || step > 8) break; step++; }
    return out;
  }
  // when glyph i of line l was sung: its word's stamp if the file has them, else spread over the sung part of the line
  sungAt(l, i, n) {
    if (l.words) { let c = 0; for (let j = 0; j < l.words.length; j++) { const m = [...l.words[j].s].length; if (i < c + m) { const nx = j + 1 < l.words.length ? l.words[j + 1].t : l.sung; return l.words[j].t + (nx - l.words[j].t) * (i - c + 0.5) / m; } c += m; } }
    return l.t + (l.sung - l.t) * (i + 0.5) / Math.max(1, n);
  }
  // draw at song time t into a W × H 2D context. o: { base, maxW, bottom (px from the bottom edge to the text's last
  // baseline), art, font, fg, shadow, colour (the vocal line's), ink (paper worlds: ink, not light), dpr }
  draw(g, W, H, t, o) {
    const L = this.lines; if (!L) return; this.prep();
    const cx = W / 2, by = H - o.bottom, ckey = `${W}|${H}|${o.base}|${o.maxW}`;
    const get = l => { const k = l.t + '|' + ckey; let c = this.cache.get(k); if (!c) { if (this.cache.size > 400) this.cache.clear(); c = { lay: this.layout(l, o.base, o.maxW, o.font) }; this.cache.set(k, c); } return c; };
    g.save(); g.textBaseline = 'alphabetic';
    for (let i = 0; i < L.length; i++) { const l = L[i]; if (!l.text || l.t > t + 0.05) continue;
      const live = t < l.end + 0.4, flying = o.art && t >= l.end && t < l.end + DISS; if (!live && !flying) continue;
      const c = get(l), lay = c.lay;
      // the line itself: fades up as it starts; at its end it fades (or, with lyrics in the picture, gives way to its grains)
      const a = sm(l.t - 0.05, l.t + 0.3, t) * (1 - (o.art ? sm(l.end - 0.02, l.end + 0.3, t) : sm(l.end - 0.1, l.end + 0.3, t)));
      if (a > 0.003) { g.font = `600 ${lay.size}px ${o.font}`; g.shadowColor = o.shadow; g.shadowBlur = lay.size * 0.36;
        let nw = 1e9; if (l.words) { nw = 0; while (nw < l.words.length && l.words[nw].t <= t + 0.03) nw++; }
        g.fillStyle = o.fg;
        for (const q of lay.glyphs) { g.globalAlpha = a * (l.words && q.word >= nw ? 0.5 : 1); g.fillText(q.c, cx + q.x, by + q.y); } }
      if (!flying) continue;
      if (!c.gr) c.gr = this.grains(l, lay, o.font);
      const age = t - l.end, tgt = new Map();
      const target = gi => { let p = tgt.get(gi); if (p === undefined) { p = this.stage.voicePoint(this.sungAt(l, gi, lay.n), t, W, H); tgt.set(gi, p); } return p; };
      g.shadowBlur = 0; g.globalCompositeOperation = o.ink ? 'source-over' : 'lighter'; g.fillStyle = o.colour;
      const sz = Math.max(1.5, 1.9 * o.dpr), n = lay.n;
      for (const p of c.gr) { const r1 = hash(p.k), r2 = hash(p.k + 7.3), u = p.gi / Math.max(1, n - 1);
        const d0 = 0.15 * u + 0.3 * r1 * r1, k = Math.max(0, Math.min(1, (age - d0) / (DISS - 0.3 - d0))), e = 1 - (1 - k) * (1 - k);
        const ox = cx + p.x, oy = by + p.y, T = target(p.gi);
        let tx, ty; if (T) { tx = T.x + (hash(p.k + 3.1) - 0.5) * 34 * o.dpr; ty = T.y + (r2 - 0.5) * 10 * o.dpr; } else { tx = ox + (r1 - 0.5) * 60 * o.dpr; ty = oy - (0.12 + 0.1 * r2) * H; }
        const sw = (r2 - 0.5) * 4 * e * (1 - e) * 46 * o.dpr, dx = tx - ox, dy = ty - oy, dl = Math.hypot(dx, dy) || 1;
        const x = ox + dx * e - dy / dl * sw, y = oy + dy * e + dx / dl * sw;
        const al = sm(0, 0.08, age) * (1 - sm(0.5, 1, age / DISS)) * (0.7 + 0.3 * r2) * sm(0, 0.06, age - d0);
        if (al <= 0.01) continue; g.globalAlpha = al; g.fillRect(x - sz / 2, y - sz / 2, sz, sz); }
      g.globalCompositeOperation = 'source-over';
    }
    g.restore();
  }
}
