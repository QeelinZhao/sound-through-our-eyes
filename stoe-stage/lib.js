// STOE · 我的曲库: the viewer's own music, kept in this browser (IndexedDB), never uploaded.
//
// Three stores, so the list never has to read audio:
//   songs : the entry — name, kind (file / stems / rec), duration, tempo, the look last used, dates, cache size
//   files : the original audio (the File blobs as imported; a recording as 16-bit WAV) + stem roles and pans
//   cache : the finished analysis (and the vocal line) — tens of MB per song, so it is a cache: the least recently
//           opened songs lose it first when the budget is reached, and are analysed again when next opened.
// An entry's id is a hash of the audio bytes, so importing a song that is already in the library opens it at once.

const DB = 'stoe-library', VER = 1;
let dbp = null;
export const available = () => typeof indexedDB !== 'undefined';

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    let r; try { r = indexedDB.open(DB, VER); } catch (e) { rej(e); return; }
    r.onupgradeneeded = () => { const d = r.result; for (const s of ['songs', 'files', 'cache']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: s === 'songs' ? 'id' : undefined }); };
    r.onsuccess = () => { const d = r.result; d.onversionchange = () => { d.close(); dbp = null; }; res(d); };
    r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked'));
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function tx(stores, mode, fn) {
  const d = await open(), t = d.transaction(stores, mode); fn(t);
  await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('abort')); });
}

// does storage work here at all? (a sandboxed frame or a private window may refuse it)
let usable = null;
export async function probe() {
  if (usable !== null) return usable;
  try { await open(); usable = true; } catch { usable = false; }
  return usable;
}

export async function list() {
  let rows = [];
  await tx(['songs'], 'readonly', t => req(t.objectStore('songs').getAll()).then(r => { rows = r; }));
  return rows.sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
}
export async function get(id) { let r; await tx(['songs'], 'readonly', t => req(t.objectStore('songs').get(id)).then(x => { r = x; })); return r || null; }
export async function getFiles(id) { let r; await tx(['files'], 'readonly', t => req(t.objectStore('files').get(id)).then(x => { r = x; })); return r || null; }
export async function getCache(id) { let r; await tx(['cache'], 'readonly', t => req(t.objectStore('cache').get(id)).then(x => { r = x; })); return r || null; }

// The analysis is cloned by the browser at the moment put() is issued. Both writers below resolve as soon as their
// puts are issued (the caller awaits that, then may decorate A freely); `.done` resolves when the write is committed.
function begin(stores) { return open().then(d => { const t = d.transaction(stores, 'readwrite');
  const done = new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('abort')); });
  done.catch(() => {}); return { t, done }; }); }
export async function save(meta, files, A) {
  const { t, done } = await begin(['songs', 'files', 'cache']), now = Date.now(), bytes = A ? sizeOf(A) : 0;
  t.objectStore('files').put(files, meta.id);
  if (A) t.objectStore('cache').put({ A }, meta.id); else t.objectStore('cache').delete(meta.id);
  const s = t.objectStore('songs');
  req(s.get(meta.id)).then(old => s.put({ ...old, ...meta, added: old ? old.added : now, opened: now, cached: !!A, cacheBytes: bytes, voiceCached: false,
    fileBytes: files.blobs.reduce((n, b) => n + (b.size || 0), 0) }));
  return { done };
}
export async function putCache(id, A) {
  const { t, done } = await begin(['songs', 'cache']), bytes = sizeOf(A);
  t.objectStore('cache').put({ A }, id);
  const s = t.objectStore('songs'); req(s.get(id)).then(row => { if (row) s.put({ ...row, cached: true, cacheBytes: bytes, voiceCached: false }); });
  return { done };
}
export async function putVoice(id, V) {
  await tx(['songs', 'cache'], 'readwrite', t => {
    const c = t.objectStore('cache');
    req(c.get(id)).then(rec => { if (!rec) return; c.put({ ...rec, V }, id);
      const s = t.objectStore('songs'); req(s.get(id)).then(row => { if (row) s.put({ ...row, voiceCached: true, voice: !!V.present }); }); });
  });
}
export async function update(id, patch) {
  await tx(['songs'], 'readwrite', t => { const s = t.objectStore('songs'); req(s.get(id)).then(row => { if (row) s.put({ ...row, ...patch }); }); });
}
export async function remove(id) {
  await tx(['songs', 'files', 'cache'], 'readwrite', t => { for (const s of ['songs', 'files', 'cache']) t.objectStore(s).delete(id); });
}
export async function dropCache(id) {
  await tx(['songs', 'cache'], 'readwrite', t => {
    t.objectStore('cache').delete(id);
    const s = t.objectStore('songs'); req(s.get(id)).then(row => { if (row) s.put({ ...row, cached: false, cacheBytes: 0, voiceCached: false }); });
  });
}

// keep the analyses within budget: the most recently opened songs keep theirs (the current one always does)
export async function trim(keepId) {
  const rows = await list();
  let budget = 1.2e9;
  try { const e = await navigator.storage.estimate(); if (e && e.quota) budget = Math.min(budget, e.quota * 0.4); } catch {}
  const MAX = 12; let used = 0, n = 0;
  for (const r of rows) {
    if (!r.cached) continue;
    if (r.id === keepId) { used += r.cacheBytes; n++; continue; }
    if (used + r.cacheBytes > budget || n >= MAX) await dropCache(r.id);
    else { used += r.cacheBytes; n++; }
  }
}
export async function usage() {
  const rows = await list();
  return { songs: rows.length, bytes: rows.reduce((s, r) => s + (r.fileBytes || 0) + (r.cacheBytes || 0), 0) };
}
// ask the browser not to clear the library under storage pressure (granted silently or not at all)
export async function persist() { try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch {} }

export function sizeOf(o) {
  let b = 0; const seen = new Set();
  (function w(x, d) { if (x == null || typeof x !== 'object' || d > 10 || seen.has(x)) return; seen.add(x);
    if (ArrayBuffer.isView(x)) { b += x.byteLength; return; } if (x instanceof ArrayBuffer) { b += x.byteLength; return; }
    for (const k in x) w(x[k], d + 1); })(o, 0);
  return b;
}

// content id of one or more audio files (SHA-256 where the page is a secure context, else a sampled FNV-1a)
export async function idOf(buffers) {
  const parts = [];
  for (const ab of buffers) {
    if (globalThis.crypto && crypto.subtle) {
      try { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', ab)); parts.push([...h.slice(0, 12)].map(x => x.toString(16).padStart(2, '0')).join('')); continue; } catch {}
    }
    const u = new Uint8Array(ab), step = Math.max(1, Math.floor(u.length / 4e6)); let h = 0x811c9dc5;
    for (let i = 0; i < u.length; i += step) { h ^= u[i]; h = Math.imul(h, 0x01000193); }
    parts.push((h >>> 0).toString(16) + u.length.toString(16));
  }
  return parts.length === 1 ? parts[0] : parts.sort().join('-');
}

// a recording has no file: kept as 16-bit PCM WAV
export function wavBlob(buf) {
  const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate, data = n * ch * 2, ab = new ArrayBuffer(44 + data), v = new DataView(ab);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + data, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, data, true);
  const C = []; for (let c = 0; c < ch; c++) C.push(buf.getChannelData(c));
  let o = 44; for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const x = Math.max(-1, Math.min(1, C[c][i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2; }
  return new Blob([ab], { type: 'audio/wav' });
}

// ---------------------------------------------------------------- built-in soundtracks
// The scenes' soundtracks and the instrumental programs are synthesised from their scores and analysed on first use
// (~10–30 s). The result is kept here as 'snd|…' records of the cache store — never in the song list — so a scene
// opens in about a second the next time. The key carries a fingerprint of the synthesis and analysis code: when either
// changes, old records no longer match and are cleared. Kept least-recently-used within their own budget.
const SND_IDX = 'stoe-snd';
const sndIdx = () => { try { return JSON.parse(localStorage.getItem(SND_IDX) || '[]'); } catch { return []; } };
const sndSave = a => { try { localStorage.setItem(SND_IDX, JSON.stringify(a)); } catch {} };
export function fingerprint(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36) + s.length.toString(36); }
export async function sndGet(key) {
  const r = await getCache(key); const ix = sndIdx(), e = ix.find(x => x.k === key);
  if (r && e) { e.t = Date.now(); sndSave(ix); }
  return r;
}
// AudioBuffer → two Int16 channels (CD resolution; the analysis was made from the float mix before this)
export function packMix(buf) {
  const ch = []; for (let c = 0; c < buf.numberOfChannels; c++) { const f = buf.getChannelData(c), q = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) { const v = f[i]; q[i] = v >= 1 ? 32767 : v <= -1 ? -32767 : Math.round(v * 32767); } ch.push(q); }
  return { sr: buf.sampleRate, ch };
}
export function unpackMix(m) {
  const buf = new AudioBuffer({ numberOfChannels: m.ch.length, length: m.ch[0].length, sampleRate: m.sr });
  m.ch.forEach((q, c) => { const f = buf.getChannelData(c), k = 1 / 32767; for (let i = 0; i < q.length; i++) f[i] = q[i] * k; });
  return buf;
}
export async function sndPut(key, rec, small = false) {
  const { t, done } = await begin(['cache']), bytes = sizeOf(rec);
  t.objectStore('cache').put(rec, key);
  const fin = done.then(async () => {
    const ix = sndIdx().filter(x => x.k !== key); ix.push({ k: key, b: bytes, t: Date.now() }); sndSave(ix);
    let budget = small ? 2.5e8 : 6e8;
    try { const e = await navigator.storage.estimate(); if (e && e.quota) budget = Math.min(budget, e.quota * 0.2); } catch {}
    ix.sort((a, b) => b.t - a.t); let used = 0; const keep = [];
    for (const x of ix) { if (x.k === key || used + x.b <= budget) { used += x.b; keep.push(x); } else sndDrop(x.k).catch(() => {}); }
    sndSave(keep);
  }, () => {});
  return { done: fin };
}
export async function sndPutVoice(key, V) { await tx(['cache'], 'readwrite', t => t.objectStore('cache').put({ V }, key + '|V')); }
export async function sndDrop(key) { await tx(['cache'], 'readwrite', t => { t.objectStore('cache').delete(key); t.objectStore('cache').delete(key + '|V'); }); }
// remove records made by other versions of the code (and index entries whose record is gone)
export async function sndSweep(valid) {
  let keys = []; await tx(['cache'], 'readonly', t => req(t.objectStore('cache').getAllKeys()).then(k => { keys = k; }));
  const snd = keys.filter(k => typeof k === 'string' && k.startsWith('snd|'));
  for (const k of snd) if (!valid.has(k.replace(/\|V$/, ''))) await tx(['cache'], 'readwrite', t => t.objectStore('cache').delete(k));
  const have = new Set(snd); sndSave(sndIdx().filter(x => valid.has(x.k) && have.has(x.k)));
}
export const sndHas = key => sndIdx().some(x => x.k === key);
export async function sndUsage() { const ix = sndIdx(); return { n: ix.length, bytes: ix.reduce((s, x) => s + x.b, 0) }; }
export async function sndClear() { for (const x of sndIdx()) await sndDrop(x.k).catch(() => {}); sndSave([]); }
