// STOE · app shell: loading, transport, scenes, routing between the stage and the data page.
import { analyse, at, characterName, ANALYSIS_VER } from './audio.js';
import { renderSong, SONGS } from './songs.js';
import { mountGallery } from './sculpture.js';
import { Stage, transStyle } from './stage.js';
import { SCENES, MAPPING, PROGRAMS } from './scenes.js';
import { DataView } from './data.js';
import { createLiveAnalysis, LiveAnalyser } from './live.js';
import { analyseVoice, VOCAL_NAME } from './voice.js';
import { createExporter, save as saveFile } from './export.js';
import * as lib from './lib.js';
import { createSync } from './sync.js';
import { separate } from './separate.js';
import { initLang, keep as keepName } from './i18n.js';
import { Lyrics, parseLRC, lrcStamp } from './lyrics.js';
import { separateHQ, hqAvailable, modelCached } from './demucs.js';
import { analyseTracks, guessRole, ROLES, ROLE_ORDER, mixStems, mixMeta, measurePan, bodyState, buildVoices as mixVoices, detectStyle, planJourney, planCustom } from './tracks.js';

const $ = id => document.getElementById(id);
const st = { A: null, buffer: null, t: 0, playing: false, ctx: null, src: null, startCtx: 0, startOffset: 0, scene: 0, view: 'stage', name: '', source: 'scene', songId: null };
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const fmt = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const ICON_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3" height="11" fill="currentColor"/><rect x="9.5" y="2.5" width="3" height="11" fill="currentColor"/></svg>';

let stage, dataView, exporter;

function progress(p, step) { if (st.pBase) p = st.pBase + (1 - st.pBase) * p;   // after a soundtrack's synthesis the analysis fills the rest of the bar
  $('loadBar').style.width = `${Math.round(p * 100)}%`; $('loadBar').parentNode.setAttribute('aria-valuenow', String(Math.round(p * 100))); if (step) { $('loadStep').textContent = step; (st.prog ||= []).push([Math.round(performance.now()), step]); if (st.prog.length > 200) st.prog.shift(); } }

// every load takes a number; a load overtaken by a newer one (music imported while a scene's soundtrack is still being
// synthesised) quietly gives up instead of replacing it when it finishes
const nextLoad = () => (st.loadGen = (st.loadGen || 0) + 1);
// onA(A) runs once the analysis is finished and before anything decorates it (the library stores it then);
// look = the scene / program the viewer last chose for this song (from the library), else 自动匹配 decides
async function loadBuffer(buffer, name, onA = null, look = null) {
  const gen = nextLoad();
  pause(); clearProgram();
  $('loading').hidden = false;
  await st.modelsP;
  // Drop unused decoded soundtracks before a long analysis allocates its working buffers.
  if(buffer.duration>=180||buffer.length*buffer.numberOfChannels>=12000000){
    while(songOrder.length)delete songCache[songOrder.pop()];
  }
  const A = await analyse(buffer, progress, st.models);
  if (gen !== st.loadGen) return false;
  if (onA) await onA(A);
  applyLook(A, look);                      // 自动匹配: the closest program's world, chosen before the world is built
  finishLoad(A, buffer, name);
  if (st.match && !look) matchToast();
  findVoice(A, buffer, false);  return true;
}
// band multitrack: the summed stems are the mix (it drives the central membrane and is what you hear);
// every stem then drives the body of its own instrument family
async function loadMultitrack(stems, name, keep = false, user = false, gen = null, onA = null, look = null) {
  if (gen == null) gen = nextLoad();
  if (gen !== st.loadGen) return false;
  pause(); if (!keep) clearProgram();
  $('loading').hidden = false;
  await st.modelsP;
  const mix = stems.mix || mixStems(stems, stems[0].buffer.sampleRate);   // 自动分轨: the recording itself is what you hear
  // stems first: the cymbal shell integrates in a worker while the mix is analysed here
  const job = await analyseTracks(stems, mixMeta(mix), st.models, (p, s) => progress(0.03 + 0.5 * p, s));
  const A = await analyse(mix, (p, s) => progress(0.53 + 0.42 * Math.min(p, 0.99), s === '完成' ? '混音分析完成' : s), st.models, { instruments: false });
  progress(0.96, '等待后台积分（镲片）');
  A.tracks = await job.finish();
  if (gen !== st.loadGen) return false;
  if (onA) await onA(A, mix);
  progress(1, '完成');
  if (user) applyLook(A, look);   // only the viewer's own stems are matched; the scenes' soundtracks are already where they belong
  finishLoad(A, mix, name);
  if (user && st.match && !look) matchToast();
  if (user && stems.sep) findVoice(A, mix, false, false, stems.V);
  else if (user) { const vs = stems.find(x => VOCAL_NAME.test(x.name || '')); findVoice(A, vs ? vs.buffer : mix, !!vs); }
  else { const lead = stems.find(x => x.role === 'vocals') || stems.find(x => x.role === 'winds') || stems.find(x => /主旋律|旋律|lead/i.test(x.name || '')); if (lead) findVoice(A, lead.buffer, true, true); }   // a soundtrack's lead melody walks as the light of the melody
  return true;
}
// 自动分轨: one recording split into voice, drums, bass and the rest (separate.js), then loaded as a band multitrack
// whose mix is the recording itself. The singer's line is found first: it tells the separation where the voice is
async function loadSeparated(buffer, name, onA = null, look = null, gen = null, hq = false) {
  if (gen == null) gen = nextLoad();
  pause(); clearProgram();
  $('loading').hidden = false;
  // 高质量分轨: the HTDemucs model on the graphics card (demucs.js); the vocal line is then read from the clean vocal stem
  if (hq) {
    // the graphics card is the model's while it runs: the stage stops drawing (it would slow the split many times over)
    let r = null; st.gpuHold = true; try { r = await separateHQ(buffer, { onProgress: (p, l) => progress(0.02 + 0.62 * p, l) }); }
    catch (e) { console.warn(e); alertBox(`AI 分轨没能运行（${e.message || e}），改用快速分轨。`); } finally { st.gpuHold = false; }
    if (gen !== st.loadGen) return false;
    if (r && r.stems.length) {
      const voc = r.stems.find(x => x.role === 'vocals'); let V = null;
      progress(0.65, '读取人声旋律');
      try { V = await analyseVoice(voc ? voc.buffer : buffer, { isolated: !!voc, onProgress: p => progress(0.65 + 0.05 * p) }); } catch (e) { console.warn(e); }
      if (gen !== st.loadGen) return false;
      const stems = r.stems; stems.mix = buffer; stems.sep = true; stems.V = V; st.pBase = 0.7;
      try { return await loadMultitrack(stems, name, false, true, gen, onA, look); } finally { st.pBase = 0; }
    }
  }
  progress(0.03, '寻找人声');
  let V = null; try { V = await analyseVoice(buffer, { onProgress: p => progress(0.03 + 0.07 * p) }); } catch (e) { console.warn(e); }
  if (gen !== st.loadGen) return false;
  const { stems } = await separate(buffer, { voice: V, onProgress: p => progress(0.1 + 0.15 * p, '自动分轨：人声 · 鼓 · 贝斯 · 其他') });
  if (gen !== st.loadGen) return false;
  if (!stems.length) stems.push({ name: '整首', role: 'other', pan: 0, buffer });
  stems.mix = buffer; stems.sep = true; stems.V = V;
  st.pBase = 0.25;
  try { return await loadMultitrack(stems, name, false, true, gen, onA, look); } finally { st.pBase = 0; }
}
// 人声之线: the singer's melody is read in the background after the music is ready (a few seconds), then drawn.
// Only music the viewer brings: the scenes' own soundtracks are instrumental
async function findVoice(A, buffer, isolated, quiet = false, V = null) {
  updateVoiceBtn();
  if (!V) try { V = await analyseVoice(buffer, { isolated, lead: quiet }); } catch (e) { console.warn(e); return; }
  if (st.A !== A) return;
  stage.setVoice(V); updateVoiceBtn();
  if (A._lib) lib.putVoice(A._lib, V).catch(() => {});
  if (A._snd) lib.sndPutVoice(A._snd, V).catch(() => {});
  if (V.present && stage.voiceOn !== false && !quiet) alertBox('检测到人声：「人声之线」已画出旋律 — 高度是音高，粗细是气息，换气处断开。不想看可点「人声之线」开关或按 V 隐藏');
}
// the vocal line is the viewer's choice: the switch is always there; on a piece with no singing it only keeps the preference
function updateVoiceBtn() {
  const b = $('voiceBtn'), v = st.A && st.A.voice, on = stage.voiceOn !== false, has = !!(v && v.present);
  b.setAttribute('aria-checked', String(on)); $('voiceState').textContent = on ? '开' : '关';
  b.classList.toggle('idle', !has);
  b.title = (has ? '歌手的旋律画成空中的光带：高度是音高，粗细是气息，换气处断开' : '这首曲子没有检测到人声；打开后，有人声的歌曲会画出旋律光带') + '（V 键开关）';
}
function toggleVoice() {
  stage.voiceOn = stage.voiceOn === false; store.set('stoe-voice', stage.voiceOn ? '1' : '0'); updateVoiceBtn();
  const v = st.A && st.A.voice;
  alertBox(stage.voiceOn ? (v && v.present ? '人声之线：已显示' : '人声之线：已打开（这首曲子没有检测到人声）') : '人声之线：已隐藏');
}
// ---------------------------------------------------------------- scene soundtracks
// each scene has its own piece; it is synthesised and analysed the first time the scene is chosen, then cached.
// Music the viewer imported stays when the scene changes, until they press 「场景配乐」.
const songCache = {}; let songBusy = false;
// every synthesised soundtrack keeps its analysis and mix (~40 MB for a minute of music): only the most recently used
// few stay in memory, the rest are made again if asked for
const SONG_KEEP = (navigator.deviceMemory && navigator.deviceMemory <= 4) || matchMedia('(max-width: 760px)').matches ? 2 : 5;
const songOrder = [];
function cacheSong(key, val) {
  songCache[key] = val; const i = songOrder.indexOf(key); if (i >= 0) songOrder.splice(i, 1); songOrder.push(key);
  const decodedBytes=()=>songOrder.reduce((n,k)=>{const m=songCache[k]?.mix;return n+(m?m.length*m.numberOfChannels*4:0)},0);
  while (songOrder.length > SONG_KEEP || (songOrder.length>1&&decodedBytes()>(SONG_KEEP===2?48:112)*1048576)) delete songCache[songOrder.shift()];   // the newest (the one playing) is last, never evicted
}
const touchSong = key => { const i = songOrder.indexOf(key); if (i >= 0) { songOrder.splice(i, 1); songOrder.push(key); } };
// the built-in soundtracks and programs are synthesised from a score, so their tempo and every beat are known exactly:
// the score's grid replaces the tracker's estimate (the tracker is for music we only hear). Whether the beat is felt
// strongly enough to drive the beat visuals is still decided from the sound (beatReliable)
const scoreGrid = song => A => { const b = 60 / song.bpm, T = Math.min(A.duration, song.bars * song.meter * b + 1e-6);
  A.beats = []; for (let i = 0; i * b <= T; i++) A.beats.push(i * b); A.tempoEst = A.tempo; A.tempo = song.bpm; A.beatSource = 'score'; };
// ---- soundtracks kept in this browser (lib.js 'snd|…'): the second visit to a scene opens in about a second.
// The key fingerprints the synthesis + analysis code, the instrument models and the piece's score, so a record made by
// other code is never used. SND_VER: bump for changes the fingerprint cannot see (e.g. inside helpers of audio.js/tracks.js)
const SND_VER = 1;
let sndBase = null;
function sndKey(kind, id, song) {
  sndBase ||= lib.fingerprint([SND_VER, ANALYSIS_VER, renderSong, analyse, analyseTracks, mixStems, measurePan, scoreGrid, st.models ? JSON.stringify(st.models) : '-'].map(String).join('|'));
  return `snd|${kind}:${id}|${sndBase}|${lib.fingerprint(JSON.stringify(song, (k, v) => (typeof v === 'function' ? String(v) : v)))}`;
}
// stored at the moment the analysis is finished, before anything decorates it (the browser copies it when put() is issued)
async function sndStore(key, A, mix, events) {
  A._snd = key;
  try { if (await lib.probe()) await lib.sndPut(key, { A, mix: lib.packMix(mix), events: events || null }, SONG_KEEP === 2); } catch (e) { console.warn('soundtrack cache', e); }
}
async function sndLoad(key, title, gen) {
  if (!(await lib.probe())) return false;
  let r = null; try { r = await lib.sndGet(key); } catch {}
  if (!r || !r.A || !r.mix || (gen != null && gen !== st.loadGen)) return false;
  let mix; try { mix = lib.unpackMix(r.mix); } catch { return false; }
  const A = r.A; A._snd = key;
  if (r.events) st._score = r.events;
  finishLoad(A, mix, title);
  lib.getCache(key + '|V').then(v => { if (v && v.V && st.A === A) { stage.setVoice(v.V); updateVoiceBtn(); } }).catch(() => {});
  return true;
}
// records left by older code are removed once, after the first soundtrack is ready
async function sndSweep() {
  try { if (!(await lib.probe())) return; await st.modelsP;
    const valid = new Set(); for (const sc of SCENES) if (SONGS[sc.id]) valid.add(sndKey('s', sc.id, SONGS[sc.id]));
    for (const P of PROGRAMS) if (SONGS[P.song]) valid.add(sndKey('p', P.id, SONGS[P.song]));
    await lib.sndSweep(valid); } catch (e) { console.warn(e); }
}
// ---- the other scenes' soundtracks are made in advance, while the viewer is not playing (the synthesis and analysis
// share the page's thread, so they never run during playback). Each piece is abandoned at the next checkpoint the
// moment the viewer plays, loads something or hides the page, and tried again at the next pause. Phones prepare only
// the next scene; computers every scene that fits the cache budget. Nearest scenes in the list first.
const PREP_ABORT = new Error('prep-abort');
const prep = { on: false, id: null };
const prepIdle = () => !stage?.gpuLost && !st.playing && !songBusy && !st.busy && !st.live && document.visibilityState === 'visible' && $('loading').hidden && !rec;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function prepareSong(id, key) {
  const song = SONGS[id], chk = () => { if (!prepIdle()) throw PREP_ABORT; };
  const { stems } = await renderSong(song, 48000); chk();
  const ss = stems.map(x => ({ ...x, pan: measurePan(x.buffer), panSource: '测量' })), mix = mixStems(ss, ss[0].buffer.sampleRate);
  const job = await analyseTracks(ss, mixMeta(mix), st.models, chk);
  const A = await analyse(mix, chk, st.models, { instruments: false });
  A.tracks = await job.finish(); chk();
  scoreGrid(song)(A);
  await (await lib.sndPut(key, { A, mix: lib.packMix(mix), events: null }, SONG_KEEP === 2)).done;
  const lead = ss.find(x => x.role === 'vocals') || ss.find(x => x.role === 'winds') || ss.find(x => /主旋律|旋律|lead/i.test(x.name || ''));
  if (lead) { const V = await analyseVoice(lead.buffer, { isolated: true, lead: true }); await lib.sndPutVoice(key, V); }
}
async function prepLoop() {
  if (prep.on || store.get('stoe-prep') === '0') return; prep.on = true;
  try {
    await st.modelsP; if (!(await lib.probe())) return;
    if (navigator.deviceMemory && navigator.deviceMemory < 4 && SONG_KEEP === 2) return;   // a small phone: make soundtracks only when asked
    let budget = SONG_KEEP === 2 ? 2.5e8 : 6e8;
    try { const e = await navigator.storage.estimate(); if (e && e.quota) budget = Math.min(budget, e.quota * 0.2); } catch {}
    const max = SONG_KEEP === 2 ? 1 : Math.max(0, Math.floor(budget / 4.5e7) - 1);
    const order = []; for (let k = 1; k < SCENES.length; k++) order.push(SCENES[(st.scene + k) % SCENES.length].id);
    let n = 0;
    for (const id of order) {
      if (n >= max) break; if (!SONGS[id]) continue;
      const key = sndKey('s', id, SONGS[id]);
      for (let tries = 0; !lib.sndHas(key) && tries < 6; tries++) {
        while (!prepIdle()) await sleep(2000);
        await sleep(1500); if (!prepIdle()) continue;
        prep.id = id;
        try { await prepareSong(id, key); } catch (e) { if (e !== PREP_ABORT) { console.warn('prepare', id, e); break; } }
        finally { prep.id = null; }
      }
      if (lib.sndHas(key)) n++;
    }
  } finally { prep.on = false; }
}
async function loadSceneSong(id) {
  if (songBusy) { st.wantSong = id; return; }
  songBusy = true; st.wantSong = null; pause(); clearProgram();
  const gen = nextLoad();
  try {
    const song = SONGS[id], sc = SCENES.find(x => x.id === id);
    await st.modelsP; const key = sndKey('s', id, song);
    if (songCache[id]) { const c = songCache[id]; touchSong(id); finishLoad(c.A, c.mix, c.name); }
    else if (($('loadTitle').textContent = `正在载入「${sc.name}」配乐`, $('loading').hidden = false, progress(0.5, '从本机缓存读取'), await sndLoad(key, song.title, gen))) cacheSong(id, { A: st.A, mix: st.buffer, name: song.title });
    else {
      if (gen !== st.loadGen) return;
      $('loadTitle').textContent = `正在生成「${sc.name}」配乐`; $('loading').hidden = false;
      progress(0.02, `合成 ${song.title.split(' · ')[1]}（${song.stems.length} 条分轨）`);
      const { stems } = await renderSong(song, 48000, f => progress(0.02 + 0.3 * f)); st.pBase = 0.32;
      if (gen !== st.loadGen) return;   // the viewer brought their own music meanwhile
      if (!(await loadMultitrack(stems.map(x => ({ ...x, pan: measurePan(x.buffer), panSource: '测量' })), song.title, false, false, gen, async (A, mix) => { scoreGrid(song)(A); await sndStore(key, A, mix, null); }))) return;
      cacheSong(id, { A: st.A, mix: st.buffer, name: song.title });
    }
    st.songId = id; st.source = 'scene';
    st.t = 0; stage.lastEmitT = 0; stage.cam.init = false; stage.prefill(0); stage.enterAwait(); showTitle(); lastSec = -1;
  } catch (e) { console.error(e); $('loading').hidden = true; alertBox('配乐生成失败，请刷新页面重试。'); }
  finally { songBusy = false; st.pBase = 0; updateMusicBtn(); }
  if (st.wantSong && st.wantSong !== st.songId) loadSceneSong(st.wantSong);
}
function updateMusicBtn() { const b = $('sceneMusicBtn'); if (b) b.hidden = st.source !== 'user' && st.source !== 'program' && st.source !== 'mix'; }
// ---------------------------------------------------------------- instrumental programs
// a program is a piece with its own stems and its score; it plays in the scene that can show its voices
function clearProgram() { st.program = null; st.match = null; if (stage) stage.program = null; if (st.A) { st.A.vTracks = null; st.A.vScore = null; } document.querySelectorAll('[data-pid]').forEach(b => b.setAttribute('aria-pressed', 'false')); updateProgBtn(); }
// 混音模式: with the viewer's own music loaded, a program brings its world and its scenery, and its voices are read
// from the mix (each voice a slice of the spectrum); the music stays. "原曲" plays the program's own piece instead
function ownMusic() { return st.A && !st.A.score && (st.source === 'user' || st.source === 'mix'); }
function autoOn() { return store.get('stoe-auto') !== '0'; }
function prepareMix(A, pid) {
  st.journey = null;
  const r = detectStyle(A); st.match = { ...r, auto: !pid };
  const id = pid || r.best, P = PROGRAMS.find(p => p.id === id); if (!P) return;
  const v = mixVoices(A, SONGS[P.song].stems); A.vTracks = v.tracks; A.vScore = v.score;
  st.program = id; stage.program = { ...P, bpm: A.tempo, mix: true };
  const si = SCENES.findIndex(x => x.id === P.scene); if (si >= 0) markScene(si);
  document.querySelectorAll('[data-pid]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.pid === id)));
}
function applyLook(A, look) {
  if (look && (look.program || look.scene)) {
    if (look.program && PROGRAMS.some(p => p.id === look.program)) prepareMix(A, look.program);
    const si = SCENES.findIndex(x => x.id === look.scene); if (si >= 0) markScene(si);
  } else if (autoOn()) prepareMix(A, null);
}
// a library song remembers the world the viewer last chose for it
function saveLook() { if (st.libId && (st.source === 'user' || st.source === 'mix')) lib.update(st.libId, { look: { scene: SCENES[st.scene].id, program: st.program || null } }).catch(() => {}); }
function applyMix(pid) {
  if (!st.A) return; prepareMix(st.A, pid); st.source = 'mix'; saveLook();
  stage.applyScene(SCENES[st.scene]); if (dataView) dataView.setScene(SCENES[st.scene]);
  renderLegend(); drawTimeline(); updateProgBtn(); updateMusicBtn();
}
const hexc = n => (n >>> 0).toString(16).padStart(6, '0');
const journeyMax = () => ((navigator.deviceMemory && navigator.deviceMemory <= 4) || matchMedia('(max-width: 760px)').matches ? 4 : 6);   // every chapter's world stays in memory: fewer on small devices
// ---------------------------------------------------------------- 旅程模式 · one song through several worlds
// the custom journey's worlds, in the viewer's order (kept between visits)
const customIds = () => { try { const a = JSON.parse(store.get('stoe-custom') || '[]'); return Array.isArray(a) ? a.filter(id => SCENES.some(s => s.id === id)).slice(0, journeyMax()) : []; } catch { return []; } };
const setCustomIds = a => store.set('stoe-custom', JSON.stringify(a));
// the viewer's own chapter boundaries for this song (dragged on the custom route); kept while the number of worlds stays
const songKey = () => st.A ? `${st.name || ''}|${Math.round(st.A.duration)}` : '';
const customCuts = n => { try { const o = JSON.parse(store.get('stoe-custom-cuts') || 'null'); return o && o.song === songKey() && Array.isArray(o.cuts) && o.cuts.length === n - 1 ? o.cuts : null; } catch { return null; } };
const setCustomCuts = cuts => store.set('stoe-custom-cuts', JSON.stringify(cuts ? { song: songKey(), cuts } : null));
// where a boundary may come to rest: the music's own changes (section starts, the drops, the song's moment), else a beat
function snapPoints() {
  const P = []; for (const s of stage.secInfo || []) if (s.t > 0.5) P.push({ t: s.t, k: s.q > 0.6 ? '强段落' : '段落' });
  for (const d of stage.drops || []) P.push({ t: d.t, k: '高潮' }); if (stage.moment) P.push({ t: stage.moment.t, k: '全曲高潮' });
  return P;
}
async function startJourney(ids = null) {
  if (!st.A || songBusy) return; if (ids && ids.length < 2) return; songBusy = true; pause(); clearProgram();
  const plan = ids ? planCustom(st.A, stage.secInfo, stage.moment, SCENES, ids, customCuts(ids.length)) : planJourney(st.A, stage.secInfo, stage.moment, SCENES, journeyMax());
  plan.custom = !!ids;
  $('loadTitle').textContent = ids ? '正在搭建自定义旅程' : '正在搭建旅程'; $('loading').hidden = false;
  stage.onChapter = (i, def) => { const si = SCENES.indexOf(def); if (si >= 0) markScene(si); chapterCard(i, def); drawTimeline(); updateProgBtn(); };
  try { await stage.buildJourney(plan, (i, n, def) => progress((i + 0.6) / n, `第 ${i + 1} / ${n} 个世界：${def.name}`)); st.journey = plan; }
  finally { $('loading').hidden = true; songBusy = false; }
  st.t = 0; stage.lastEmitT = 0; stage.cam.init = false; stage.prefill(0); stage.enterAwait(); showTitle(); lastSec = -1;
  if (dataView) dataView.setScene(SCENES[st.scene]); renderLegend(); drawTimeline(); updateProgBtn();
}
function chapterCard(i, def) {
  if (!st.journey || !st.journey.length) return; const el = $('secCard');
  el.innerHTML = `${def.name}<small>${st.journey.custom ? '自定义旅程' : '旅程'} · 第 ${i + 1} / ${st.journey.length} 章</small>`;
  el.classList.add('on'); clearTimeout(secTimer); secTimer = setTimeout(() => el.classList.remove('on'), 3200);
}
function matchToast() {
  const m = st.match, P = m && PROGRAMS.find(p => p.id === st.program); if (!P) return;
  const sc = SCENES.find(x => x.id === P.scene), d = document.createElement('div'); d.className = 'toast match';
  d.innerHTML = `<b>自动匹配</b><span>${P.name} · ${P.place}</span><small>${sc ? sc.name : ''} · 相近度 ${Math.round(100 * Math.max(0.35, 1 - m.rank[0].d / 2.2))}%</small><button type="button">改选</button>`;
  d.querySelector('button').addEventListener('click', () => { d.remove(); openPrograms(); });
  document.querySelectorAll('.toast.match').forEach(x => x.remove()); toastBox().appendChild(d); setTimeout(() => d.remove(), 7000);
  updateProgBtn();
}
async function loadProgram(pid, original = false) {
  const P = PROGRAMS.find(p => p.id === pid); if (!P) return;
  st.journey = null;
  if (!original && ownMusic()) { applyMix(pid); return; }
  for (let k = 0; k < 600 && songBusy; k++) await new Promise(r => setTimeout(r, 100));   // wait for a song that is still being made
  if (songBusy) return; songBusy = true; pause();
  try {
    const song = SONGS[P.song], prog = { ...P, bpm: song.bpm };
    st.program = pid; stage.program = prog; st.source = 'program';
    const si = SCENES.findIndex(x => x.id === P.scene); if (si >= 0 && si !== st.scene) setScene(si);
    document.querySelectorAll('[data-pid]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.pid === pid)));
    await st.modelsP; const key = sndKey('p', pid, song);
    if (songCache['p:' + pid]) { const c = songCache['p:' + pid]; touchSong('p:' + pid); finishLoad(c.A, c.mix, c.name); }
    else if (($('loadTitle').textContent = `正在载入「${P.name}」`, $('loading').hidden = false, progress(0.5, '从本机缓存读取'), await sndLoad(key, song.title, null))) cacheSong('p:' + pid, { A: st.A, mix: st.buffer, name: song.title });
    else {
      $('loadTitle').textContent = `正在生成「${P.name}」`; $('loading').hidden = false;
      progress(0.02, `合成 ${song.title}（${song.stems.length} 条分轨）`);
      const { stems, events } = await renderSong(song, 48000, f => progress(0.02 + 0.3 * f)); st.pBase = 0.32;
      st._score = events;                                                            // attached to the analysis before the world is built
      await loadMultitrack(stems.map(x => ({ ...x, pan: measurePan(x.buffer), panSource: '测量' })), song.title, true, false, null, async (A, mix) => { scoreGrid(song)(A); await sndStore(key, A, mix, events); });
      cacheSong('p:' + pid, { A: st.A, mix: st.buffer, name: song.title });
    }
    st.songId = 'p:' + pid; st.source = 'program';
    st.t = 0; stage.lastEmitT = 0; stage.cam.init = false; stage.prefill(0); stage.enterAwait(); showTitle(); lastSec = -1;
    renderLegend();
  } catch (e) { console.error(e); $('loading').hidden = true; alertBox('曲目生成失败，请刷新页面重试。'); }
  finally { songBusy = false; st.pBase = 0; updateMusicBtn(); updateProgBtn(); }
}
// ---------------------------------------------------------------- the program picker
// each program a card: a small line drawing of its world (in that world's own colours), its name and place, and —
// with the viewer's own music loaded — how close the music sits to it, an "原曲" button to hear its own piece, and
// the automatic match on top
const PG_ART = {
  piano:   { bg: ['#0a1420', '#13263a'], a: '#a9cdee', b: '#efd9a6', svg: g => `<ellipse cx="54" cy="52" rx="34" ry="11" ${g('a')} stroke-width="1.6"/><ellipse cx="54" cy="52" rx="23" ry="7.4" ${g('a')} stroke-width="1.5" opacity=".8"/><ellipse cx="54" cy="52" rx="12" ry="3.9" ${g('b')} stroke-width="1.5"/><ellipse cx="54" cy="52" rx="3" ry="1" fill="${'#efd9a6'}"/><ellipse cx="94" cy="30" rx="11" ry="3.4" ${g('a')} stroke-width="1.3" opacity=".7"/><circle cx="96" cy="16" r="5.5" fill="none" stroke="#efd9a6" stroke-width="1.2" opacity=".85"/>` },
  chamber: { bg: ['#1e1013', '#2c1719'], a: '#eea57c', b: '#f6dca6', svg: g => `<path d="M10 52 C 34 22, 64 22, 112 46" ${g('a')} stroke-width="1.8"/><path d="M10 40 C 40 16, 74 18, 112 36" ${g('b')} stroke-width="1.5" opacity=".9"/><path d="M10 62 C 40 40, 76 42, 112 58" ${g('a')} stroke-width="1.4" opacity=".7"/><path d="M14 56 L 108 34" stroke="#f6dca6" stroke-width=".8" opacity=".55"/>` },
  guofeng: { bg: ['#efe9d6', '#e3dcc4'], a: '#2c5a39', b: '#7a9a52', light: 1, svg: g => `<path d="M8 66 C 30 54, 52 36, 70 18" ${g('a')} stroke-width="1.8"/><path d="M12 64 C 34 52, 54 38, 66 26" ${g('b')} stroke-width="1.1" opacity=".8"/>${[76, 86, 96, 106].map((x, i) => `<path d="M${x} ${70 - i} L ${x - 2} ${22 + i * 3}" ${g('a')} stroke-width="1.7"/><path d="M${x - 1} ${46 + i * 2} l 5 -6 M${x - 1.5} ${34 + i * 2} l -5 -5" ${g('b')} stroke-width="1"/>`).join('')}` },
  ambient: { bg: ['#0a1130', '#121d44'], a: '#73d6c8', b: '#b993ee', svg: g => `<path d="M6 48 C 30 30, 54 62, 78 40 S 108 30, 116 36" ${g('a')} stroke-width="2"/><path d="M6 56 C 32 40, 56 70, 80 50 S 110 40, 116 46" ${g('b')} stroke-width="1.7" opacity=".9"/><path d="M6 40 C 28 24, 52 52, 76 32 S 106 24, 116 28" ${g('a')} stroke-width="1.1" opacity=".6"/><path d="M6 64 C 34 50, 58 76, 82 58 S 110 50, 116 54" ${g('b')} stroke-width="1" opacity=".5"/>` },
  bossa:   { bg: ['#0c201c', '#123029'], a: '#63d4b8', b: '#f2c46e', svg: g => `<path d="M46 70 C 47 56, 49 44, 52 32" ${g('b')} stroke-width="1.8"/><path d="M52 32 C 40 24, 28 26, 20 34 M52 32 C 46 20, 36 16, 28 18 M52 32 C 60 20, 72 18, 80 22 M52 32 C 66 26, 78 30, 84 38 M52 32 C 54 22, 52 14, 48 10" ${g('a')} stroke-width="1.6"/><ellipse cx="86" cy="62" rx="14" ry="3.6" ${g('a')} stroke-width="1.3"/><ellipse cx="86" cy="62" rx="6" ry="1.5" ${g('b')} stroke-width="1"/>` },
  swing:   { bg: ['#0f1630', '#18213f'], a: '#f2b863', b: '#9fbaff', svg: g => `<path d="M38 12 L 26 62 M38 12 L 50 62" ${g('a')} stroke-width="1.5"/><ellipse cx="38" cy="62" rx="12" ry="3.4" ${g('a')} stroke-width="1.5"/><path d="M84 12 L 72 62 M84 12 L 96 62" ${g('b')} stroke-width="1.5"/><ellipse cx="84" cy="62" rx="12" ry="3.4" ${g('b')} stroke-width="1.5"/><circle cx="38" cy="12" r="1.6" fill="#f2b863"/><circle cx="84" cy="12" r="1.6" fill="#9fbaff"/>` },
  hiphop:  { bg: ['#211216', '#2f1a1e'], a: '#ec9e6c', b: '#f4c98e', svg: g => `${[30, 24, 18, 12, 6].map((r, i) => `<ellipse cx="50" cy="48" rx="${r * 1.25}" ry="${r * 0.7}" ${g(i % 2 ? 'b' : 'a')} stroke-width="${1.6 - i * 0.12}"/>`).join('')}<path d="M98 12 L 86 26 L 66 44" ${g('b')} stroke-width="1.6"/><circle cx="98" cy="12" r="2.4" fill="none" stroke="#f4c98e" stroke-width="1.2"/>` },
  funk:    { bg: ['#13171f', '#1c212b'], a: '#cdea6c', b: '#ff7f5e', svg: g => `${[30, 42, 54].map((y, i) => `<path d="M8 ${y} q 9 -7 18 0 t 18 0 t 18 0 t 18 0" ${g(i === 1 ? 'b' : 'a')} stroke-width="1.6"/>`).join('')}${[88, 97, 106].map((x, i) => `<path d="M${x} ${62 - i * 4} L ${x} ${26 + i * 3}" ${g('b')} stroke-width="2.6" stroke-linecap="round"/>`).join('')}` },
  house:   { bg: ['#0d1322', '#141c31'], a: '#9cd2ff', b: '#e47fec', svg: g => `${[0, 1, 2, 3, 4].map(i => { const x0 = 14 + i * 7, x1 = 106 - i * 7, y0 = 12 + i * 5; return `<path d="M${x0} 70 L ${x0} ${y0} L ${x1} ${y0} L ${x1} 70" ${g(i % 2 ? 'b' : 'a')} stroke-width="${1.6 - i * 0.15}"/>`; }).join('')}` },
  cinema:  { bg: ['#16161f', '#1f1f2b'], a: '#f2c46e', b: '#dca2a2', svg: g => `<path d="M6 58 L 28 34 L 40 46 L 62 18 L 80 40 L 92 30 L 116 56" ${g('a')} stroke-width="1.7" stroke-linejoin="round"/><path d="M6 64 L 24 46 L 44 58 L 66 34 L 88 52 L 102 44 L 116 60" ${g('b')} stroke-width="1.3" stroke-linejoin="round" opacity=".85"/><path d="M6 52 C 30 40, 50 60, 74 44 S 104 46, 116 40" ${g('a')} stroke-width=".9" opacity=".55"/>` } };
function pgArt(id) { const A = PG_ART[id], u = 'g' + id;
  const g = k => `fill="none" stroke="url(#${u}${k})" stroke-linecap="round"`;
  return `<svg viewBox="0 0 120 80" aria-hidden="true"><defs><linearGradient id="${u}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${A.bg[0]}"/><stop offset="1" stop-color="${A.bg[1]}"/></linearGradient>
    <linearGradient id="${u}a" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="120" y2="20"><stop offset="0" stop-color="${A.a}" stop-opacity=".55"/><stop offset=".5" stop-color="${A.a}"/><stop offset="1" stop-color="${A.a}" stop-opacity=".7"/></linearGradient>
    <linearGradient id="${u}b" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="120" y2="20"><stop offset="0" stop-color="${A.b}" stop-opacity=".6"/><stop offset=".55" stop-color="${A.b}"/><stop offset="1" stop-color="${A.b}" stop-opacity=".6"/></linearGradient></defs>
    <rect width="120" height="80" fill="url(#${u}bg)"/>${A.svg(g)}</svg>`; }
function updateProgBtn() { const b = $('progBtn'); if (!b) return; if (st.journey && stage && stage.journey) { b.innerHTML = `<i class="autoDot jd"></i>${st.journey.custom ? '自定义旅程' : '旅程模式'} <span aria-hidden="true">▴</span>`; b.setAttribute('aria-pressed', 'true'); return; }
  const P = st.program && PROGRAMS.find(p => p.id === st.program);
  b.innerHTML = P ? `${st.match && st.match.auto && ownMusic() ? '<i class="autoDot" title="自动匹配"></i>' : ''}${P.name} <span aria-hidden="true">▴</span>` : '纯音乐曲目 <span aria-hidden="true">▴</span>'; b.setAttribute('aria-pressed', String(!!P)); }
function openPrograms() {
  const dlg = $('progDlg'), body = $('pgBody'), own = ownMusic(); body.innerHTML = '';
  $('pgSub').textContent = own ? '你的音乐保持不变：选一个节目，换上它的舞台与景物；它的声部从你的混音里读出。' : '选一首曲子，进入它的三维舞台。';
  const near = {}; if (own) { const r = st.match && st.match.rank ? st.match : detectStyle(st.A); st.match = { ...r, auto: st.match ? st.match.auto : false };
    for (const x of r.rank) near[x.id] = Math.round(100 * Math.max(0.05, 1 - x.d / 2.2)); }
  if (st.A) {   // the journey: this song through several worlds, chapter by chapter
    const plan = planJourney(st.A, stage.secInfo, stage.moment, SCENES, journeyMax()), on = !!(st.journey && stage.journey && !st.journey.custom);
    const sec = document.createElement('section'); sec.className = 'pgjour' + (on ? ' on' : '');
    sec.innerHTML = `<div class="pgj-m"><h3>旅程模式 ${on ? '<em>进行中</em>' : ''}</h3><p>这首歌按段落穿越 ${plan.length} 个世界。音乐和镜头连续前行，场景的光色与细节在段落交界处渐次交接。</p>
      <ol class="pgj-route">${plan.map((c, i) => `<li style="--c:#${hexc(c.def.laser || c.def.colA)};flex:${Math.max(1, c.t1 - c.t0)}"><b>${c.def.name}</b><small>${fmt(c.t0)}</small>${i ? `<em class="pgj-tr">${transStyle(plan[i - 1].def.id, c.def.id).name}</em>` : ''}</li>`).join('')}</ol></div>
      <div class="pga-r"><button type="button" class="pgbtn primary" id="pgJourney">${on ? '重新开始旅程' : '开始旅程'}</button></div>`;
    body.appendChild(sec); sec.querySelector('#pgJourney').addEventListener('click', () => { dlg.close(); startJourney(); });
    body.appendChild(customSection(dlg));
  }
  if (own) {   // the automatic match: what it heard, what it chose, and the switch
    const m = st.match, P = PROGRAMS.find(p => p.id === m.best), on = autoOn(), f = m.feat;
    const sec = document.createElement('section'); sec.className = 'pgauto';
    sec.innerHTML = `<div class="pga-l">${pgArt(m.best)}</div><div class="pga-m"><h3>自动匹配 <em>${on ? '已开启' : '已关闭'}</em></h3>
      <p>听起来最像 <b>${P.name}</b> · ${P.place}</p>
      <ul class="pga-f"><li>律动 <i style="--v:${f.pulse}"></i></li><li>底鼓 <i style="--v:${f.kick}"></i></li><li>音符密度 <i style="--v:${f.dens}"></i></li><li>动态 <i style="--v:${f.dyn}"></i></li><li>延音 <i style="--v:${f.sustain}"></i></li><li><span>${Math.round(f.tempo)} BPM</span></li></ul></div>
      <div class="pga-r"><button type="button" class="pgbtn primary" id="pgUseAuto">用这个</button><label class="pgsw"><input type="checkbox" id="pgAutoSw" ${on ? 'checked' : ''}><span>导入时自动匹配</span></label></div>`;
    body.appendChild(sec);
    sec.querySelector('#pgUseAuto').addEventListener('click', () => { dlg.close(); applyMix(m.best); st.match.auto = true; updateProgBtn(); renderLegend(); });
    sec.querySelector('#pgAutoSw').addEventListener('change', e => { store.set('stoe-auto', e.target.checked ? '1' : '0'); sec.querySelector('h3 em').textContent = e.target.checked ? '已开启' : '已关闭'; });
  }
  let g = null, grid = null;
  for (const P of PROGRAMS) {
    if (P.group !== g) { g = P.group; const h = document.createElement('h4'); h.className = 'pgh'; h.textContent = g; body.appendChild(h); grid = document.createElement('div'); grid.className = 'pggrid'; body.appendChild(grid); }
    const sc = SCENES.find(x => x.id === P.scene), card = document.createElement('div'); card.className = 'pgc' + (PG_ART[P.id].light ? ' light' : '');
    card.innerHTML = `<button type="button" class="pgmain" data-pid="${P.id}" aria-pressed="${st.program === P.id}"><span class="pgi">${pgArt(P.id)}</span>
      <span class="pgt"><b>${P.name}</b><small>${P.place} · ${sc ? sc.name : ''}</small><span class="pgl">${P.line}</span></span>
      ${own ? `<em class="pgm" title="与你的音乐的相近度"><i style="--v:${(near[P.id] || 0) / 100}"></i>${near[P.id] || 0}%</em>` : ''}</button>
      ${own ? `<button type="button" class="pgorig" title="换成这个节目自己的乐曲">原曲</button>` : ''}`;
    card.querySelector('.pgmain').addEventListener('click', () => { dlg.close(); if (own) { applyMix(P.id); st.match.auto = false; updateProgBtn(); renderLegend(); } else loadProgram(P.id); });
    const o = card.querySelector('.pgorig'); if (o) o.addEventListener('click', () => { dlg.close(); loadProgram(P.id, true); });
    grid.appendChild(card);
  }
  if (own) { const n = document.createElement('p'); n.className = 'pgfoot'; n.textContent = '混音模式跟随的是音区（低音、中音、高音与击打），不是分离出来的乐器。「导入 → 换回场景配乐」恢复内置乐曲。'; body.appendChild(n); }
  dlg.showModal();
}
// 自定义旅程: pick the worlds (2 to journeyMax) in the order they should come. The route below is this song's own
// timeline: each world's stretch, the passage into it, and between them a boundary the viewer can drag to decide how
// long each world lasts. A boundary comes to rest on the music's changes nearby (a section start, a drop), else on a
// beat; it keeps the passages room (a chapter is never shorter than 6 s). Arrow keys move a focused boundary.
const knobs=[
 ['density','粒子密度',35,150],['burst','喷射力度',50,135],['tail','拖尾长度',35,165],['drive','音乐灵敏度',40,150],
 ['light','环境亮度',65,135],['sat','色彩饱和度',0,135],['glow','辉光强度',0,190],['env','环境响应',0,145]
];
const parseLocal=k=>{try{return JSON.parse(store.get(k))}catch{return null}};
const knobKey='stoe-visual-168';
function applyVisual(v){
 for(const [k,,lo,hi] of knobs){
  const n=Number.isFinite(v?.[k])?Math.max(lo,Math.min(hi,Math.round(v[k]*100))):100;
  stage.visual[k]=n/100;
  const el=$('knob-'+k);el.value=n;el.nextElementSibling.textContent=n+'%';
 }
 store.set(knobKey,JSON.stringify(stage.visual));
}
function setupVisual(){
 const box=$('visual168');
 $('knobs168').innerHTML=knobs.map(([k,label,min,max],i)=>
  (i%4===0?'<h4>'+(i?'光照与色彩':'粒子与音乐')+'</h4>':'')+
  '<label>'+label+'<input type="range" id="knob-'+k+'" min="'+min+'" max="'+max+'" step="1"><output></output></label>').join('');
 applyVisual(parseLocal(knobKey));
 for(const [k] of knobs)$('knob-'+k).oninput=e=>applyVisual({...stage.visual,[k]:+e.target.value/100});
 $('reset168').onclick=()=>applyVisual(null);
 $('hide168').onclick=()=>box.close();
 $('visualBtn').onclick=()=>{if(box.open)box.close();else box.show()};
 box.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();box.close()}};
}
const routeHistory=new Map();
let audition=null;
function endAudition(){
 if(!audition)return;
 const prior=audition;audition=null;$('return168').hidden=true;
 if(st.journey!==prior.route)return;
 pause();seek(prior.pos);
 if(!$('progDlg').open)openPrograms();
 requestAnimationFrame(()=>document.querySelector('.pgcus')?.scrollIntoView({block:'start'}));
}
async function previewCut(ids,t,dlg){
 if(songBusy||!st.buffer||st.live)return;
 const pos=now();ensureCtx().resume();dlg.close();
 await startJourney(ids.slice());
 if(!st.journey)return;
 seek(Math.max(0,t-3));stage.prefill(st.t);
 audition={route:st.journey,pos,end:Math.min(t+3,st.A.duration-.06)};
 $('return168').hidden=false;$('return168').onclick=endAudition;
 await play();
}

function customSection(dlg) {
  const max = journeyMax(), on = !!(st.journey && stage.journey && st.journey.custom), T = st.A.duration, MIN = Math.min(6,T/(max+1));
  let ids = customIds();
  let plan = [], cuts = [];
  const key='stoe-route168-'+songKey()+'|'+(st.buffer?.length||0);
  if(!routeHistory.has(key))routeHistory.set(key,{before:[],after:[]});
  while(routeHistory.size>12)routeHistory.delete(routeHistory.keys().next().value);
  const hist=routeHistory.get(key);
  const snapshot=()=>({ids:ids.slice(),cuts:customCuts(ids.length)?.slice()||null,visual:{...stage.visual}});
  const remember=(old=previous)=>{
   hist.before.push(old);if(hist.before.length>48)hist.before.shift();hist.after=[];
  };
  let previous=snapshot();
  function restore(x){
   ids=x.ids.slice();setCustomIds(ids);setCustomCuts(x.cuts);applyVisual(x.visual);render();
  }
  function controls(){
   previous=snapshot();
   const bar=document.createElement('div');bar.className='edit168';
   bar.innerHTML='<button class="pgbtn" id="undo168">撤销</button><button class="pgbtn" id="redo168">重做</button><button class="pgbtn" id="save168">保存本曲方案</button><button class="pgbtn" id="load168">载入方案</button><output aria-live="polite"></output>';
   const get=id=>bar.querySelector('#'+id),status=bar.querySelector('output');
   const saved=parseLocal(key);
   const valid=Array.isArray(saved?.ids)&&saved.ids.length>=2&&saved.ids.every(x=>SCENES.some(y=>y.id===x))&&Array.isArray(saved.cuts)&&saved.cuts.length===saved.ids.length-1&&saved.cuts.every((x,i)=>Number.isFinite(x)&&x>(saved.cuts[i-1]||0)&&x<T);
   get('load168').disabled=!valid||saved.ids.length>max;
   get('save168').disabled=ids.length<2;
   get('undo168').disabled=!hist.before.length;get('redo168').disabled=!hist.after.length;
   get('undo168').onclick=()=>{hist.after.push(snapshot());restore(hist.before.pop())};
   get('redo168').onclick=()=>{hist.before.push(snapshot());restore(hist.after.pop())};
   get('save168').onclick=()=>{
    const data=JSON.stringify({...snapshot(),cuts:cuts.slice()});
    store.set(key,data);
    if(store.get(key)===data){status.textContent='已保存到此浏览器 · 含分界和视觉参数';get('load168').disabled=false}
    else status.textContent='浏览器未允许本地保存';
   };
   get('load168').onclick=()=>{remember(snapshot());restore(parseLocal(key))};
   status.textContent=valid?(saved.ids.length>max?'本设备可同时载入 '+max+' 个场景':'本曲已有方案 · '+saved.ids.length+' 个场景'):'方案保存在本机，含视觉参数';
   const host=sec.querySelector('.pgj-m');
   if(plan.length){
    const line=document.createElement('div');line.className='assign168';
    plan.forEach((c,i)=>{
     const label=document.createElement('label');label.textContent=String(i+1).padStart(2,'0');
     const pick=document.createElement('select');pick.setAttribute('aria-label','第 '+(i+1)+' 段场景');
     for(const scene of SCENES){
      const opt=new Option(scene.name,scene.id);opt.selected=scene.id===ids[i];
      opt.disabled=scene.id!==ids[i]&&(scene.id===ids[i-1]||scene.id===ids[i+1]);pick.add(opt);
     }
     pick.onchange=()=>{remember(snapshot());ids[i]=pick.value;setCustomIds(ids);setCustomCuts(cuts.slice());render()};
     label.append(pick);line.append(label);
    });
    host.append(line);
   }
   if(cuts.length){
    const row=document.createElement('div');row.className='aud168';
    row.innerHTML='<small>试听前后各 3 秒</small>';
    cuts.forEach((t,i)=>{
     const b=document.createElement('button');b.className='pgbtn';b.textContent='▶ '+fmt(t);
     b.title=plan[i].def.name+' → '+plan[i+1].def.name;
     b.setAttribute('aria-label','试听 '+b.title+' '+fmt(t));b.disabled=!st.buffer||st.live;
     b.onclick=()=>previewCut(ids,cuts[i],dlg);row.append(b)
    });
    host.append(row);
   }
   host.append(bar)
  }

  const sec = document.createElement('section'); sec.className = 'pgjour pgcus' + (on ? ' on' : '');
  const pct = t => `${(100 * t / T).toFixed(3)}%`;
  const replan = () => { plan = ids.length ? planCustom(st.A, stage.secInfo, stage.moment, SCENES, ids, customCuts(ids.length)) : []; cuts = plan.slice(1).map(c => c.t0); };
  // place the stretches and boundaries for the current cuts (live while dragging)
  const layout = () => {
    const c = [0, ...cuts, T];
    sec.querySelectorAll('.pgc-seg').forEach((el, i) => { el.style.left = pct(c[i]); el.style.width = pct(c[i + 1] - c[i]);
      el.querySelector('small').textContent = `${fmt(c[i])} · ${Math.round(c[i + 1] - c[i])} 秒`; });
    sec.querySelectorAll('.pgc-cut').forEach((el, k) => { el.style.left = pct(cuts[k]); el.setAttribute('aria-valuenow', String(Math.round(cuts[k]))); el.setAttribute('aria-valuetext', fmt(cuts[k])); });
  };
  const drawWave = () => {
    const cv = sec.querySelector('.pgc-wave'); if (!cv) return; const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight; if (!w) return;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fg = getComputedStyle(document.body).getPropertyValue('--u-fg').trim() || '#fff', A = st.A, L = A.loud;
    g.fillStyle = fg; g.globalAlpha = 0.2; g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x++) { const f0 = Math.floor(x / w * A.nFrames), f1 = Math.min(A.nFrames, Math.floor((x + 1) / w * A.nFrames) + 1); let m = 0; for (let f = f0; f < f1; f++) m = Math.max(m, L[f] || 0); g.lineTo(x, h - 1 - m * (h - 3)); }
    g.lineTo(w, h); g.closePath(); g.fill();
    if(st.buffer){
      const audio=st.buffer.getChannelData(0);
      g.fillStyle=fg;g.globalAlpha=.54;
      for(let x=0;x<w;x++){
        const a=Math.floor(audio.length*x/w),b=Math.floor(audio.length*(x+1)/w),step=Math.max(1,Math.floor((b-a)/180));
        let pk=0;for(let j=a;j<b;j+=step)pk=Math.max(pk,Math.abs(audio[j]));
        const half=Math.max(.55,Math.min(1,pk)*h*.48);g.fillRect(x,h*.5-half,1,half*2);
      }
    }
    g.globalAlpha = 0.8; for (const p of snapPoints()) { const x = Math.round(p.t / T * w) + 0.5; g.fillStyle=p.k.includes('高潮')?'#ffbb57':fg;g.fillRect(x, p.k.includes('高潮') ? 0 : h * 0.45, 1, p.k.includes('高潮') ? h : h * 0.55); }
    g.globalAlpha = 1;
  };
  const snap = (t, k, pxPerS) => {
    const lo = (cuts[k - 1] ?? 0) + MIN, hi = (cuts[k + 1] ?? T) - MIN; t = Math.max(lo, Math.min(hi, t));
    let best = null, bd = 12 / pxPerS;                                                   // within 12 px of a change in the music
    for (const p of snapPoints()) { const d = Math.abs(p.t - t); if (p.t >= lo && p.t <= hi && d < bd) { bd = d; best = p; } }
    if (best) return { t: best.t, k: best.k };
    let bt = t, bb = 0.35; for (const b of st.A.beats || []) { const d = Math.abs(b - t); if (d < bb && b >= lo && b <= hi) { bb = d; bt = b; } }
    return { t: bt, k: null };
  };
  const render = () => {
    replan();
    sec.innerHTML = `<div class="pgj-m"><h3>旅程编辑器 ${on ? '<em>进行中</em>' : ''}</h3>
      <p>按顺序点选 2–${max} 个世界，这首歌会依次穿过它们。再点一次可取消；路线里的 ‹ › 调整先后，拖动分界线调整时长，下方可逐段换景。金线标记高潮，短线标记段落。</p>
      <div class="pgc-pick">${SCENES.map(s => { const k = ids.indexOf(s.id); return `<button type="button" class="pgchip${k >= 0 ? ' sel' : ''}" data-sid="${s.id}" style="--c:#${hexc(s.laser || s.colA)}" aria-pressed="${k >= 0}" ${k < 0 && ids.length >= max ? 'disabled' : ''}>${k >= 0 ? `<i>${k + 1}</i>` : '<i class="dot"></i>'}${s.name}</button>`; }).join('')}</div>
      ${plan.length ? `<div class="pgc-tl">${plan.map((c, i) => `<div class="pgc-seg" style="--c:#${hexc(c.def.laser || c.def.colA)}"><b>${c.def.name}</b><small></small>${i ? `<em class="pgj-tr">${transStyle(plan[i - 1].def.id, c.def.id).name}</em>` : ''}
          <span class="pgc-mv">${i > 0 ? `<button type="button" data-mv="${i}" data-d="-1" aria-label="${c.def.name}前移">‹</button>` : ''}${i < plan.length - 1 ? `<button type="button" data-mv="${i}" data-d="1" aria-label="${c.def.name}后移">›</button>` : ''}</span></div>`).join('')}
          ${cuts.map((t, k) => `<button type="button" class="pgc-cut" data-k="${k}" role="slider" aria-label="第 ${k + 1} 与第 ${k + 2} 个世界的分界" aria-valuemin="0" aria-valuemax="${Math.round(T)}"><i></i><span class="pgc-tip"></span></button>`).join('')}
          <canvas class="pgc-wave" aria-hidden="true"></canvas></div>
        <div class="pgc-foot"><span>${plan[0].own ? '已按你的分界' : '自动分界：落在最接近平均的段落起点'}</span>${plan[0].own ? '<button type="button" class="pgc-auto">恢复自动</button>' : ''}</div>`
        : '<p class="pgc-empty">还没有选择世界</p>'}</div>
      <div class="pga-r pgc-act"><button type="button" class="pgbtn primary" id="pgCustom" ${ids.length < 2 ? 'disabled' : ''}>${on ? '重新开始' : '开始自定义旅程'}</button>
        <button type="button" class="pgbtn" id="pgCustomClr" ${ids.length ? '' : 'disabled'}>清空</button></div>`;
    controls();
    sec.querySelectorAll('[data-sid]').forEach(b => b.addEventListener('click', () => { const id = b.dataset.sid, k = ids.indexOf(id);
      remember(); if (k >= 0) ids.splice(k, 1); else if (ids.length < max) ids.push(id); setCustomIds(ids); setCustomCuts(null); render(); }));
    sec.querySelectorAll('[data-mv]').forEach(b => b.addEventListener('click', () => { remember(); const i = +b.dataset.mv, j = i + +b.dataset.d; [ids[i], ids[j]] = [ids[j], ids[i]]; setCustomIds(ids); render(); }));
    sec.querySelector('#pgCustom').addEventListener('click', () => { if (ids.length < 2) return; dlg.close(); startJourney(ids.slice()); });
    sec.querySelector('#pgCustomClr').addEventListener('click', () => { remember();ids = []; setCustomIds(ids); setCustomCuts(null); render(); });
    const au = sec.querySelector('.pgc-auto'); if (au) au.addEventListener('click', () => { remember();setCustomCuts(null); render(); });
    const tl = sec.querySelector('.pgc-tl'); if (!tl) return;
    const commit = () => {
      remember();setCustomCuts(cuts.slice());previous=snapshot();
      sec.querySelector('#undo168').disabled=false;sec.querySelector('#redo168').disabled=true;
      sec.querySelectorAll('.aud168 button').forEach((b,i)=>{b.textContent='▶ '+fmt(cuts[i]);b.setAttribute('aria-label','试听 '+b.title+' '+fmt(cuts[i]))});
      sec.querySelector('.edit168 output').textContent='分界已调整 · 可保存到本曲方案';
       const f = sec.querySelector('.pgc-foot span'); if (f) f.textContent = '已按你的分界';
      if (!sec.querySelector('.pgc-auto')) { const b = document.createElement('button'); b.type = 'button'; b.className = 'pgc-auto'; b.textContent = '恢复自动'; b.addEventListener('click', () => { remember();setCustomCuts(null); render(); }); sec.querySelector('.pgc-foot').appendChild(b); } };
    const tip = (el, r) => { const s = el.querySelector('.pgc-tip'); s.textContent = r.k ? `${fmt(r.t)} · ${r.k}` : fmt(r.t); el.classList.toggle('snap', !!r.k); };
    sec.querySelectorAll('.pgc-cut').forEach(el => { const k = +el.dataset.k;
      el.addEventListener('pointerdown', e => { e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('drag'); el.focus();
        const move = ev => { const R = tl.getBoundingClientRect(), r = snap((ev.clientX - R.left) / R.width * T, k, R.width / T); cuts[k] = r.t; layout(); tip(el, r); };
        const up = () => { el.classList.remove('drag'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); commit(); };
        el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); move(e); });
      el.addEventListener('keydown', e => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); const d = e.key === 'ArrowLeft' ? -1 : 1;
        let r;
        if (e.shiftKey) { const P = snapPoints().map(p => p.t).filter(t => d > 0 ? t > cuts[k] + 0.3 : t < cuts[k] - 0.3).sort((a, b) => d * (a - b)); r = P.length ? snap(P[0], k, 1e6) : { t: cuts[k], k: null}; }   // ⇧: the next change in the music
        else r = snap(cuts[k] + d * (st.A.tempo > 40 ? 60 / st.A.tempo : 0.5), k, 1e6);
        cuts[k] = r.t; layout(); tip(el, r); commit(); });
      el.addEventListener('pointerenter', () => tip(el, { t: cuts[k], k: null })); el.addEventListener('focus', () => tip(el, { t: cuts[k], k: null }));
    });
    layout(); requestAnimationFrame(drawWave);
  };
  render(); return sec;
}
function buildPrograms() {
  const b = $('progBtn'); if (!b) return; b.addEventListener('click', openPrograms); updateProgBtn();
  $('pgClose').addEventListener('click', () => $('progDlg').close());
  $('keysBtn').addEventListener('click', () => { $('keysBtn').closest('details').open = false; $('keysDlg').showModal(); }); $('keysClose').addEventListener('click', () => $('keysDlg').close());
  $('libBtn').addEventListener('click', openLibrary); $('libClose').addEventListener('click', () => $('libDlg').close());
  $('progDlg').addEventListener('click', e => { const r = e.currentTarget.getBoundingClientRect(); if (e.target === e.currentTarget && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) e.currentTarget.close(); });
}
function finishLoad(A, buffer, name) {
  st.journey = null; st.pBase = 0;
  if (st._score) { A.score = st._score; st._score = null; }
  st.A = A; st.buffer = buffer; st.name = name; st.libId = A._lib || null; setLyrics(null); keepName(name);
  const band = A.tracks ? ` · ${A.tracks.length} 轨` : '';
  $('trackName').textContent = `${name} · ${fmt(A.duration)} · ${Math.round(A.tempo)} BPM${band}`;
  const still=stage.world&&stage.sceneDef.id!==SCENES[st.scene].id?stage.captureBridge():null;
  stage.load(A); stage.applyScene(SCENES[st.scene]);
  stage.resumeBridge(still);
  dataView.setAnalysis(A, SCENES[st.scene], name);
  buildVoices(); renderLegend(); updateVoiceBtn();
  $('loading').hidden = true;
  drawTimeline(); mediaMeta(); if (sync) sync.poke();
  try { performance.mark('stoe-ready'); } catch {}
}

// ---------------------------------------------------------------- transport
function ensureCtx() { if (!st.ctx) st.ctx = new (window.AudioContext || window.webkitAudioContext)(); return st.ctx; }
// the piece plays through one gain: a follower of 现场同步 can be muted (the sound comes from the hall) while its clock runs
function outNode() { const ctx = ensureCtx(); if (!st.out) { st.out = ctx.createGain(); st.out.connect(ctx.destination); } st.out.gain.value = st.muted ? 0 : 1; return st.out; }
function now() {
  if (st.live) { const L = st.live, A = L.A; if (L.t0 == null) return 0;      // live: a few frames behind the microphone
    return Math.max(0, Math.min((A.fDone - 3) / A.fps, st.ctx.currentTime - L.t0 - 0.06)); }
  if (!st.playing) return st.t;
  const lat = (st.ctx.outputLatency || 0) + (st.ctx.baseLatency || 0);
  return Math.max(0, st.ctx.currentTime - st.startCtx + st.startOffset - lat);
}
async function play() {
  if (st.live) { stopLive(); return; }
  if (!st.buffer || st.playing || stage.gpuLost) return;
  endBow();
  const ctx = ensureCtx(); await ctx.resume();
  if (st.t >= st.A.duration - 0.05) st.t = 0;
  const src = ctx.createBufferSource(); src.buffer = st.buffer; src.connect(outNode());
  src.onended = () => { if (st.src === src && st.playing) finish(); };   // the sound ends a little before the picture's clock does (output latency): the finale must not depend on which comes first
  if (stage.show && stage.show.mode !== 'dive') { stage.startDive(st.t); hideTitle(); }
  src.start(0, st.t); st.src = src; st.startCtx = ctx.currentTime; st.startOffset = st.t; st.playing = true;
  $('hint').style.opacity = 0; updatePlayBtn();
}
// the end of the piece: the stage takes its bow (声场雕塑, then the curtain call)
// once the sculpture has risen the controls step aside (they would cover half of it); playing or seeking again,
// or H / Esc / the ✕, brings them back
let bowClean = false, bowTimer = 0;
function finish() { pause(); st.t = st.A.duration; stage.enterFinale(); showSection(-2);
  clearTimeout(bowTimer); bowTimer = setTimeout(() => { if (stage.show && stage.show.mode === 'finale' && !st.playing && st.view === 'stage' && !document.body.classList.contains('clean')) { bowClean = true; setClean(true); } }, 2600); }
function endBow() { clearTimeout(bowTimer); if (bowClean) { bowClean = false; if (document.body.classList.contains('clean')) setClean(false); } }
function pause() {
  if (st.live) return;
  if (!st.playing) return;
  st.t = now(); st.playing = false;
  try { st.src.stop(); } catch {}
  st.src = null; updatePlayBtn();
}
function seek(t) {
  if (st.live) return;
  const was = st.playing; pause();
  st.t = Math.max(0, Math.min(st.A.duration, t));
  stage.cam.init = false; stage.cancelShow(); hideTitle(); lastSec = -1; endBow();
  if (was) play();
}
function updatePlayBtn() { $('play').innerHTML = st.playing ? ICON_PAUSE : ICON_PLAY; $('play').setAttribute('aria-label', st.playing ? '暂停' : '播放');
  if (!st.playing && hapt.on) try { navigator.vibrate(0); } catch {}
  mediaPos(); if (sync) sync.poke(); }
// ---- system media controls (lock screen, headset buttons, keyboard media keys)
const MS = 'mediaSession' in navigator ? navigator.mediaSession : null;
function mediaPos() {
  if (!MS) return; MS.playbackState = st.playing ? 'playing' : 'paused';
  if (st.A && !st.live && MS.setPositionState) try { MS.setPositionState({ duration: st.A.duration, playbackRate: 1, position: Math.min(st.A.duration, Math.max(0, st.playing ? now() : st.t)) }); } catch {}
}
function mediaMeta() {
  if (!MS || typeof MediaMetadata === 'undefined') return;
  try { MS.metadata = new MediaMetadata({ title: st.name || 'STOE', artist: SCENES[st.scene] ? SCENES[st.scene].name : '', album: 'STOE 声场舞台' }); } catch {}
  mediaPos();
}
function mediaBind() {
  if (!MS) return;
  const h = (a, f) => { try { MS.setActionHandler(a, f); } catch {} };
  h('play', () => play()); h('pause', () => pause());
  h('seekbackward', d => st.A && seek((st.playing ? now() : st.t) - ((d && d.seekOffset) || 10)));
  h('seekforward', d => st.A && seek((st.playing ? now() : st.t) + ((d && d.seekOffset) || 10)));
  h('seekto', d => st.A && d && d.seekTime != null && seek(d.seekTime));
  h('previoustrack', () => setScene((st.scene + SCENES.length - 1) % SCENES.length));
  h('nexttrack', () => setScene((st.scene + 1) % SCENES.length));
}
// ---- 触感节拍: for viewers who feel rather than hear the beat — the phone pulses with the strong onsets of the music,
// stronger hits longer (Android; iPhone browsers have no vibration API, so the switch is hidden there)
const hapt = { on: false, last: -1, buzz: 0 };
function haptics(t) {
  const A = st.A, on = A && A.onsets, sv = A && A.onsetStrength; if (!on || !sv) return;
  if (t < hapt.last || t - hapt.last > 0.5) { hapt.last = t; return; }   // a seek: start from here
  let lo = 0, hi = on.length; while (lo < hi) { const m = (lo + hi) >> 1; if (on[m] <= hapt.last) lo = m + 1; else hi = m; }
  let s = 0; for (let i = lo; i < on.length && on[i] <= t; i++) s = Math.max(s, sv[Math.round(on[i] * A.fps)] || 0);
  hapt.last = t;
  const ms = performance.now();
  if (s >= 0.35 && ms - hapt.buzz > 90) { hapt.buzz = ms; try { navigator.vibrate(Math.round(12 + 48 * s * s)); } catch {} }
}

// ---------------------------------------------------------------- timeline
let scrubTime=null;
function drawTimeline() {
  const c = $('timeline'), A = st.A; if (!A) return;
  const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const fg = getComputedStyle(document.body).getPropertyValue('--u-fg').trim() || '#fff';
  const x = t => t / A.duration * w, cur = x(scrubTime??(st.playing ? now() : st.t));
  g.globalAlpha = 0.22; g.fillStyle = fg; g.beginPath(); g.moveTo(0, h);
  for (let i = 0; i <= w; i += 2) g.lineTo(i, h - 4 - (h - 10) * at(A.loud, i / w * A.duration));
  g.lineTo(w, h); g.fill();
  g.save(); g.beginPath(); g.rect(0, 0, cur, h); g.clip(); g.globalAlpha = 0.55; g.fill(); g.restore();
  g.globalAlpha = 0.5; for (const t of A.onsets) { g.fillRect(x(t), h - 3, 1, 3); }
  g.globalAlpha = 0.9; g.strokeStyle = fg; g.lineWidth = 1;
  A.sections.forEach((t, i) => { if (!i) return; g.beginPath(); g.setLineDash([2, 3]); g.moveTo(x(t), 2); g.lineTo(x(t), h); g.stroke(); });
  g.setLineDash([]);
  // 段落再现: a return of earlier music is a bar along the top, the passage it repeats a fainter one, joined by an arc
  if (A.repeats) for (const r of A.repeats) { const a0 = x(r.t0), a1 = x(r.t1), b0 = x(r.t0 - r.lag), b1 = x(r.t1 - r.lag);
    g.globalAlpha = 0.75; g.fillRect(a0, 5, Math.max(1, a1 - a0), 2); g.globalAlpha = 0.35; g.fillRect(b0, 5, Math.max(1, b1 - b0), 2);
    g.globalAlpha = 0.3; g.beginPath(); g.moveTo((b0 + b1) / 2, 5); g.quadraticCurveTo(((b0 + b1) / 2 + (a0 + a1) / 2) / 2, -3, (a0 + a1) / 2, 5); g.stroke(); }
  if (st.journey) st.journey.forEach((c, i) => { const x0 = x(c.t0), x1 = x(c.t1); g.globalAlpha = i === (stage.journey ? stage.journey.cur : -1) ? 0.95 : 0.45;   // the journey: each chapter's world as a band along the top
    g.fillStyle = '#' + hexc(c.def.laser || c.def.colA); g.fillRect(x0 + 1, 0, Math.max(1, x1 - x0 - 2), 3); });
  if(stage?.arcData && stage.A===A){
    g.save();g.lineWidth=1.35;g.strokeStyle=fg;g.globalAlpha=.74;g.beginPath();
    for(let i=0;i<=w;i+=2)g.lineTo(i,h-4-(h-11)*at(stage.arcData.curve,i/w*A.duration)/1.16);
    g.stroke();
    if(stage.moment){
      const mx=x(stage.moment.t);g.fillStyle=fg;g.globalAlpha=1;
      g.beginPath();g.moveTo(mx-4,1);g.lineTo(mx+4,1);g.lineTo(mx,7);g.fill();
    }
    g.restore();
  }
  g.fillStyle = fg; g.globalAlpha = 1; g.fillRect(cur - 1, 0, 2, h);
  $('time').textContent = `${fmt(scrubTime??(st.playing ? now() : st.t))} / ${fmt(A.duration)}`;
}
function bindTimeline() {
  const c=$('timeline');let drag=null,timer=0;
  c.style.touchAction='none';
  function move(e){
    if(!drag||e.pointerId!==drag.id||st.A!==drag.track)return;
    const r=c.getBoundingClientRect();
    scrubTime=Math.max(0,Math.min(1,(e.clientX-r.left)/Math.max(1,r.width)))*st.A.duration;
    drawTimeline();clearTimeout(timer);
    timer=setTimeout(()=>{if(drag&&st.A===drag.track&&!st.busy)seek(scrubTime)},105);
  }
  function stop(e){
    if(!drag||drag.id!==e.pointerId)return;
    if(e.type==='pointerup')move(e);
    clearTimeout(timer);
    const was=drag,target=e.type==='pointerup'?scrubTime:was.old;drag=null;scrubTime=null;
    if(st.A!==was.track||st.busy||st.live)return;
    seek(target);if(was.resume)play();
  }
  c.addEventListener('pointerdown',e=>{
    if(drag||!st.A||st.live||st.busy||e.button!==0)return;
    const resume=st.playing;pause();
    drag={id:e.pointerId,old:st.t,track:st.A,resume};c.setPointerCapture(e.pointerId);move(e);
  });
  c.addEventListener('pointermove',move);
  for(const name of ['pointerup','pointercancel','lostpointercapture'])c.addEventListener(name,stop);
}

// ---------------------------------------------------------------- scenes & legend
const SWATCH = { silver: 'radial-gradient(circle at 35% 35%,#fff,#7d93a8 60%,#0b1016)', ink: 'radial-gradient(circle at 40% 40%,#f2efe7 20%,#2a2d30 75%)',
  glass: 'conic-gradient(from 40deg,#5cc8f0,#ffb48a,#c8f2ff,#5cc8f0)', lacquer: 'radial-gradient(circle at 62% 34%,#ffd49a 9%,#dfe5d8 24%,#2a3550 58%,#070b16)', tide: 'radial-gradient(circle at 30% 30%,#f1f5fa 8%,#1d3c58 40%,#03070d)',
  cyber: 'linear-gradient(135deg,#030405 30%,#c6ff1a 30% 44%,#030405 44% 62%,#2fd8cc 62% 72%,#030405 72%)',
  forge: 'radial-gradient(circle at 50% 60%,#fff1c8 0,#ffb347 18%,#ff5a10 36%,#3a0e04 60%,#0a0504 80%)',
  void: 'radial-gradient(circle at 50% 50%,#000 0 22%,#fff4dc 24%,#c9a764 32%,#05050a 46%,#000 80%)',
  ice: 'linear-gradient(180deg,#02060c 0,#0a3a3a 30%,#5de0a8 42%,#0b1c2c 58%,#bfe8ff 80%,#163a52 100%)',
  dune: 'linear-gradient(180deg,#03050f 0,#141a33 45%,#a8763f 46%,#f0c27a 62%,#5c3e22 100%)',
  peach: 'radial-gradient(circle at 38% 34%,#fff6f8 0,#f7c6d3 22%,#e5839f 40%,#8fbf7a 64%,#4f86c4 100%)',
  reef: 'radial-gradient(circle at 50% 35%,#c8fff4 0,#3fd2ff 14%,#8a5cff 30%,#06224a 55%,#010818 100%)',
  ironflower: 'radial-gradient(circle at 50% 30%,#fff3d0 0,#ffc04a 10%,#ff7a1a 22%,#5a2408 40%,#0b0608 62%,#050408 100%)' };
function buildScenes() {
  const box = $('scenes');
  SCENES.forEach((s, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'scene-chip'; b.id = `scene-${s.id}`;
    b.innerHTML = `<i style="background:${SWATCH[s.id]}"></i><span>${s.name}</span><small>${s.en}</small>`;
    b.addEventListener('click', () => setScene(i)); box.appendChild(b);
  });
}
function markScene(i) {
  st.scene = i; const s = SCENES[i]; store.set('stoe-scene', s.id);
  document.body.dataset.scene = s.id; document.body.dataset.ui = s.ui;
  $('sceneName').textContent = s.name; $('sceneLine').textContent = s.line;
  document.querySelectorAll('.scene-chip').forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
}
function setScene(i) {
  st.journey = null; markScene(i); const s = SCENES[i];
  const swap = stage && st.A && st.source === 'scene' && st.songId !== s.id;
  if (swap) loadSceneSong(s.id);                    // the scene brings its own music (applies the scene when loaded)
  else if(stage)stage.switchWorld(s);
  if (dataView && st.A) dataView.setScene(s);
  renderLegend(); drawTimeline(); saveLook(); if (sync) sync.poke();
}
function renderLegend() {
  const s = SCENES[st.scene];
  const layer = { silver: ['细线膜面', '银白粒子', '银色光弦'], ink: ['墨层', '墨点与流痕', '赭色光弦'], glass: ['三层玻璃曲面', '边缘脱离的光点', '白色光弦'],
    lacquer: ['白玉膜面与金线（节线）', '金箔片', '金色光弦'], tide: ['月下水面', '浪花', '银色光弦'], cyber: ['黑铬膜面与等高线（红线为节线）', '针状火花', '青色光弦'], forge: ['液态金属膜面（颜色即温度，黑线为节线）', '冷却中的火星', '金色光弦'], void: ['时空网格膜面（金为凹陷、蓝为隆起）', '星尘', '金色光弦'], ice: ['冰面（裂纹处应变超限，霜线为节线）', '冰晶', '青绿光弦'], dune: ['细沙膜面与风纹（暗线为节线）', '沙粒', '金色光弦'], peach: ['素绢膜面（玫瑰色细线为节线）', '花瓣', '桃红光弦'], reef: ['水母伞膜（亮线为节线）', '浮游荧光', '青色光弦'], ironflower: ['锤纹铜锣膜面（暗线为节线）', '铁花火星', '金色光弦'] }[s.id];
  const PG = st.program && PROGRAMS.find(p => p.id === st.program);
  const mixNote = PG && st.A && !st.A.score ? `<br><small>混音模式：你的音乐没有分轨与乐谱，这个节目的每个声部取混音里它所在的频段（低音在低频、小提琴与笛在高频、镲在最高处），按那一段自己的起音和响度驱动景物——跟随的是音区，不是分离出来的乐器。${st.match && st.match.auto ? `由「自动匹配」选出（律动 ${Math.round(100 * st.match.feat.pulse)}% · ${Math.round(st.match.feat.tempo)} BPM · 底鼓 ${Math.round(100 * st.match.feat.kick)}% · 动态 ${Math.round(100 * st.match.feat.dyn)}%）。` : ''}</small>` : '';
  $('legend').innerHTML = `<h3>${s.name} · 怎么读这幅画</h3><dl>${PG ? `<div class="prog"><dt>${PG.name} · ${PG.place}</dt><dd>${PG.line}<br><b>怎么看：</b>${PG.listen}${mixNote}${PG.scene !== s.id ? `<br><small>（这个节目为「${(SCENES.find(x => x.id === PG.scene) || {}).name}」设计；在其他场景里，它的声部只驱动舞台上的乐器。）</small>` : ''}</dd></div>` : ''}
    <div><dt>轨迹</dt><dd>整首曲子在空间里的路线。越响走得越快；音越高路越高；音色段落变化处转弯，镜头换到另一侧并从膜面之间穿过。前方的虚线是即将到来的音乐。</dd></div>
    <div><dt>${layer[0]}</dt><dd>舞台中央的圆膜由声音驱动；它身后展开的每一条横截面，都是那一刻膜面沿一条直径的真实形状。起伏越大，声音越响、激发的模态越多。</dd></div>
    <div><dt>沙粒</dt><dd>膜面上的细沙会慢慢聚到不振动的节线上，图案对应当前激发的频率。</dd></div>
    <div><dt>${layer[1]}与线</dt><dd>所有粒子都生在同一张膜面上，线就是粒子刚刚走过的路：持续的声音让粒子沿膜面向后流动，画出贴着波峰波谷的流线；起音（鼓点、拨弦、新音符）把粒子从振动最强处抛起，留下弧线；声音衰减时粒子淡出、散开。膜面本身也由细小的粒子铺成。</dd></div>
    <div><dt>整支乐队是同一件乐器</dt><dd>${st.A && st.A.tracks ? '每条分轨驱动这件乐器的一部分：' : '单个文件时，混音的低频击打和高频击打分别驱动对应的部分：'}鼓的每一击是从膜心向外传开的一圈波前（同时被刻进身后的场里，成为一道道人字纹，沙粒被它扫开）；镲是膜外的一圈金属环，敲得重时能量非线性地流向高阶模态，环上图案变碎、飘出光尘；定音鼓在膜下的鼓腔里；弦与键盘是横跨膜面的弦，最低的音穿过膜心最长，越高越短，亮的那根就是正在响的音；人声与管乐是悬在膜上方、一端闭一端开的一圈空气柱，管壁随气压起伏，管底粉末聚向空气不动处，开口朝前吐出气流。</dd></div>
    <div><dt>每个场景是一个世界</dt><dd>舞台站在一个远比它大的地方里，那里的一切也由同一首音乐驱动：银白是宇宙尺度的均衡器——三圈金属环架上排着拉丝铝鳍片，每片是一列 30 格的 LED 电平表（16 个频带，峰值格会停留后缓缓下落），下方无尽的光网格里，每一下鼓击都化作一圈向外跑的光环；水墨是山水长卷——墨山沿路起伏，近处是桂林那样陡立、圆顶的石峰，崖壁上是披麻皴的干笔线条，峰顶有苔点和墨松，雾随音乐浓淡；随着乐曲推进，天色由午后转入黄昏（落霞与孤鹜齐飞，秋水共长天一色）：一轮落日慢慢沉到远山之上，晚霞横在天边，江面像镜子一样映出同一片天光，水天一色；乌篷渔舟点起灯笼、摇橹归去（每两拍一橹），临近尾声一只孤鹤逆着落日飞过；玻璃是一片水晶原野——一簇簇六棱柱水晶从玻璃地面长出（远处是巨大的晶柱），舞台靠近时它们从地面长高；每簇水晶对应一个频带，那个频带响起时光从根部亮到尖端，脚下是流动的焦散光，天上垂下光柱；琼楼玉宇是月下云海上层层叠叠的楼阁——每座楼的窗光对应一个频带，那个频带响起时窗就亮；天上是成千上万盏孔明灯，音乐越饱满亮着的越多；路线上空横挂着一串串红灯笼，每盏都是一个单摆，击打的气压让它们摆动；月夜海面是开阔的夜海——整片海由光点组成，与舞台在同一水面上，舞台本身就是被照亮的一块海面；涌浪随低音起伏，月光在浪尖碎成一条银路。这些世界也有自己的生命：银白的每一下鼓击会在光网格上升起一圈光柱，随波前向外奔去；水墨的远山在舞台靠近时从雾里升高，不时有一群丹顶鹤飞过——横穿山谷、远处高空一行、或从镜头后方低空越过再飞远；它们按真实的尺度和速度飞行，翅膀有肩和腕两个关节，上挥时折翼，队形中每只鹤各自追随、转弯时倾侧，重击时加快振翅抬升；山石用浅绛设色（近石淡赭、远山花青），画面有宣纸纤维和墨的晕染；玻璃在高潮时，成群的小水晶聚到舞台周围旋转，越响转得越快；琼楼在舞台到来前从云海里升起；每一下重击从膜面振动最强的地方放出一盏孔明灯，击打的气压把附近的灯向外推开，楼阁随响度不断放灯，灯油烧尽后慢慢冷却下沉；月夜海面有一座立在礁石上的灯塔和地平线上的岩岛，都会倒映在海里；灯塔的光束按本曲的速度每小节扫过一圈，扫到镜头时灯室最亮；每一下击打从膜面边缘向海面推出一圈圈涟漪。远处海上还有一场随音乐燃放的花火大会：强击打发射礼花，新段落齐放，高潮时满天；菊、牡丹、柳、环四种花型，都在原来的银白色调里，炸在路线两侧的高空，倒映在海面上；霓虹深井是一条雨夜的街道，两侧 70–310 米高的楼群把天空收成一道窄缝——每栋楼代表一个频带（荧光黄绿是低频，青色是高频），窗光从街面向上亮到这个频带此刻的响度；雨量随高频变化，湿漉漉的街面倒映整座城市，空中车道上的车流在头顶穿行；有些楼面挂着没有文字的 LED 巨屏，滚动显示这首曲子的频谱或响度历史，高处有磁悬浮列车驶过，电缆随低音轻摆；落点之前城市从顶层往下熄灭，落点时光从舞台出发向外、向上重新点亮，最强的那一次会把膜面此刻的真实振型投影在街道上空。熔炉是火山深处的熔岩河：河心的硬壳成块漂移，靠岸处被剪切撕成发光的条带，岸边有逸出气体燃起的火焰，头顶的烟层被河光照成橙色，两岸是柱状节理的玄武岩（熔岩冷却开裂成的六棱柱），远处火山冒着烟柱：膜面是冷却中的液态金属，颜色就是那个温度真实的黑体光，越猛烈越热、硬壳裂得越开，节线最先凝固成黑色焊缝；柱上的发光裂缝是 16 个频带，熔岩沿裂缝升到各频带的响度；强击打从河里喷出熔岩喷泉，每团熔岩边飞边冷却；落点前整条河降温变暗，落点时裂开一道火帘。引力深空是真正的深空：远处有翻涌的发射星云、带环的气态巨行星（云带在转动、环投下影子）、带衍射星芒的太阳与亮星、喷出相对论性喷流的黑洞，以及冰巨星、类地行星、红色行星、绕行的卫星和一颗拖着双尾的彗星；膜面就是时空：网格随振型弯曲，凹陷金色、隆起蓝色；天空中的黑洞由光线在弯曲时空中逐步追踪画出，吸积盘迎面一侧更亮、远侧被弯到黑洞上下方，背景星光被它透镜成两个像；每一下鼓击是一道引力波，在舞台下方的网格上以四极图样外传，经过镜头时满天星光一起伸缩；最强落点是一次双星并合，两颗星旋近、并合，啁啾的螺旋波纹传开。冰湖极光是北极的冰湖：透明的蓝绿色湖冰里能看到不同深度的裂纹面，风吹着雪粉在冰面上流动，冰面倒映着星空、雪山与极光，极光是铺满整个天空的发光帘幕，褶皱和光线在不停地奔跑闪动，天上不时划过流星，重击让冰面从舞台处开裂，新裂纹留在冰里；极光帘幕沿长度排开 16 个频带（绿色氧光、下缘锐利，高处淡红），落点时帘幕骤亮、涌到头顶。沙丘天文台是月下的沙海：沙丘迎风坡长缓、背风坡停在 34° 的休止角，沙面上是弯曲分叉的细密风纹；路旁一排射电天线（每台对应一个频带）一起按真实转速转向，仰角跟随旋律的音高；落点时背风坡崩塌，天线阵转向新的目标，头顶是由近五十万颗星星组成、横跨天空的银河（暗尘带、彩色星云、地平线上的夜气辉光），满天星星与一场流星雨。镜头按段落运镜：跟随、环绕、在前方倒退着回望膜面、贴近膜面低掠、高处俯看、贴地仰拍（广角望向天空）、从低处升起拉开的摇臂、像穿越机一样以 8 字形俯冲穿过粒子爆发的穿梭镜头（转弯时按弧线自然倾侧，响亮段落以它开场），换镜头时是几秒的滑移而不是硬切；每个响亮段落开始时镜头升起拉开几秒，再回到舞台。</dd></div>
    <div><dt>每个场景有自己的配乐</dt><dd>银白配合成脉冲（鼓、镲、贝斯、键盘、方波主旋律，律动型），水墨配古筝与竹笛（五声音阶、自由速度，只在转折处有低鼓，流动型），玻璃配钟片与合唱（梦幻流行，中段才进入半拍鼓），琼楼玉宇配定音鼓与铜管（仪式感的管弦乐），月夜海面配钢琴与海浪（夜曲，大提琴与远处的鼓），霓虹深井配暗黑合成器（失真贝斯、四拍底鼓、琶音与警报般的主音，中段有一次抽空再落下的高潮），熔炉配工业金属（铁砧——按自由金属棒真实的非谐泛音比 1 : 2.76 : 5.40 : 8.93 合成——、降 D 调失真吉他与炉火声），引力深空配太空氛围（低频心跳、合唱、钟片，并合前一段越升越快的啁啾），冰湖极光配北欧氛围（玻璃钟、弦乐、合唱、框鼓与冰裂声），沙丘天文台配沙漠电子（手鼓、笛、持续音与射电脉冲，落点后进入底鼓与失真贝斯）。它们都在浏览器里分轨合成，每条分轨驱动自己的乐器本体；第一次进入场景时生成，之后直接切换。导入自己的音乐后切换场景不会换掉音乐，点「场景配乐」才换回。每个场景的视角、光线、粒子物理、冲击效果和标题字体也各不相同。</dd></div>
    <div><dt>开场、段落与终曲</dt><dd>开始前，镜头在高处看着整条即将走过的路线；按下播放，镜头俯冲到舞台上，膜面从四周的尘埃里聚拢成形。每到一个新段落（音色明显改变处），镜头先抬升后拉，再倾斜着穿过段落之门，门在身边炸开，膜面涌起一圈又深又宽的波；画面的色调随段落变化——越响的段落越暖、越浓，越安静越冷、越淡；屏幕下方短暂写出这一段是开场、展开、高潮、静处还是尾声。曲终，镜头升到高处，整首曲子留下的场完整地铺在眼前。</dd></div>
    <div><dt>律动与流动</dt><dd>每一刻都会测量音乐是靠拍子推动（乐队、舞曲）还是靠线条流动（古典、抒情），左上角实时显示。律动时，鼓点在膜上激起清晰的波前，每一拍在轨迹上立起一道拱门、重拍更高，粒子成簇爆发、线条短促；流动时，波前几乎消失，只剩乐句交界处的高门，流线变长、镜头放慢滑行。</dd></div>
    <div><dt>${layer[2]}</dt><dd>膜上一面小镜子反射的光点轨迹。和谐的音程画出闭合规则的图形，刺耳的音程让它抖动、不闭合。</dd></div>
    <div><dt>人声之线</dt><dd>导入有人声的歌曲时，歌手的旋律会被单独读出来，画成膜面上方一条空中游走的光带：越高的位置是越高的音，越粗的地方是唱得越用力，歌手换气的地方光带断开；颤音、滑音都看得见。光带从膜面右上方写出，向另一侧流走，五秒多后淡去，经过膜面前方时会变成一缕细线，不遮挡膜面。只在你自己的歌曲里出现（场景配乐是纯音乐），右上角「人声之线」开关（或 V 键）随时显示或隐藏，选择会被记住。</dd></div>
    <div><dt>分享</dt><dd>「分享」菜单：截图（P）；4K 海报（⇧P）把此刻渲染 32 次再叠加，超采样、无噪点，适合打印；段落长卷把每一段的高光时刻按分量定格成不同画幅（高潮 4:3、强段 16:9、相邻的两段安静 4:5 并排），从上到下拼成一张长图，也可打包各段原图；视频导出支持整首、高光与自选片段，可调五种画幅、帧率、码率及超采样。开启断点后每 10 秒保存一段，重新打开同一首歌和视觉方案即可继续。全部在本机完成，不会上传。</dd></div>
    <div><dt>镜头</dt><dd>默认沿轨迹前行：持续音时向前舒展，声音增强时升高、后拉、视野展开。拖动（手机单指）环绕、滚轮或双指缩放会暂停跟随；点「沿轨迹前行」镜头会平滑回到轨迹，「复位视角」回到默认机位，「稳定观看」减弱镜头运动，「极致画质」以高于屏幕的分辨率超采样渲染、倒影全分辨率且不再自动降档（需要较强显卡），「纯净画面」（快捷键 H）只留画面、不显示任何文字，按 H、Esc 或右上角 ✕ 退出。「截图」（快捷键 P）把当前画面存成 PNG；「现场录音」用麦克风录下现场最长 90 秒，录完在本机分析，就像导入的音乐一样；「现场实时」用麦克风边听边画：每 1/60 秒的声音一到就被分析（同样的频谱特征与同一套膜面模态的因果积分），舞台只比现场晚约 0.1 秒，不录音、不回放，单次最长 20 分钟。所有亮度变化都有上升速率限制，不会突然闪烁。</dd></div></dl>`;
}

// ---------------------------------------------------------------- voices & character
// the band as one instrument: each voice listed with the part of the membrane system it plays
const CHAR_HINT = { '律动': '鼓点在膜上激起波前，节拍之门随拍亮起', '流动': '线条拉长、镜头滑行，只留乐句之门', '交织': '律动与流动并存' };
let voiceRows = [];
function buildVoices() {
  const A = st.A, ul = $('voices'); ul.innerHTML = ''; voiceRows = [];
  const list = A.tracks ? A.tracks.map(t => ({ name: t.name, body: t.def.bodyName.replace(/（.*）/, ''), level: f => t.loud[f], state: f => bodyState(t, f) }))
    : [{ name: '整首混音', body: '舞台膜', level: f => A.loud[f], state: () => '' },
       { name: '低频击打', body: '膜面波前', level: f => A.low[f] * Math.min(1, A.onsetStrength[f] * 3 + 0.3), state: () => '' },
       ...(A.timpani ? [{ name: '定音鼓', body: '膜下鼓皮', level: f => A.timpani.total[f] / A.timpani.dispMax, state: () => `${Math.round(A.timpani.fTuned)} Hz` }] : []),
       ...(A.cymbal ? [{ name: '高频击打', body: '镲片外环', level: f => Math.min(1, A.cymbal.total[f] / A.cymbal.dispMax * 1.5), state: f => `${A.cymbal.deflection[f].toFixed(1)} h` }] : [])];
  for (const v of list) {
    const li = document.createElement('li'); li.innerHTML = '<i class="d"></i><b></b><span></span><em></em>';
    li.querySelector('b').textContent = v.name; li.querySelector('span').textContent = v.body; ul.appendChild(li);
    voiceRows.push({ v, li, dot: li.querySelector('.d'), em: li.querySelector('em') });
  }
  $('character').hidden = false;
}
let lastHud = 0;
function updateHud(t, ts) {
  if (ts - lastHud < 160 || !st.A) return; lastHud = ts;
  const A = st.A, f = Math.max(0, Math.min(A.nFrames - 1, Math.round(t * A.fps))), p = at(A.pulse, t), nm = characterName(p);
  $('charName').textContent = nm; $('charBar').style.width = `${Math.round(p * 100)}%`; $('charHint').textContent = CHAR_HINT[nm];
  const lead = stage.prog ? stage.prog.lead : -1;   /* the world updates it each frame (reading it here never consumes its fresh notes) */
  voiceRows.forEach((r, i) => { const lv = Math.max(0, Math.min(1, r.v.level(f))); r.dot.style.opacity = (0.18 + 0.82 * lv).toFixed(2); r.em.textContent = (lead === i ? '领奏 · ' : '') + r.v.state(f); r.li.classList.toggle('lead', lead === i); });
}

// ---------------------------------------------------------------- 歌词 (LRC)
// The viewer's own lyrics (a .lrc file, or timed here with the lyric timing editor), drawn by lyrics.js on a canvas over
// the stage. Two switches: 歌词 shows or hides them; 歌词融入画面 (on by default) lets them into the picture — chorus
// set larger, sung lines breaking into light that flies to the vocal line, camera cuts on line starts.
// lyrics files are often saved in GBK by Chinese players: UTF-8 first, then GBK, then UTF-16
async function readText(file) {
  const b = await file.arrayBuffer();
  for (const enc of ['utf-8', 'gbk', 'utf-16le']) { try { return new TextDecoder(enc, { fatal: true }).decode(b).replace(/^\uFEFF/, ''); } catch {} }
  return new TextDecoder().decode(b);
}
let lyr = null, lyrText = null, LY = null, lyrDrawn = false, lyrB = 150, lyrBn = 0;
const lyrOn = () => store.get('stoe-lyr') !== '0', lyrArt = () => store.get('stoe-lyrart') !== '0';
function setLyrics(text) {
  lyr = text ? parseLRC(text) : null; lyrText = lyr ? text : null; if (LY) LY.set(lyr);
  $('lyrBtn').hidden = !lyr; updateLyrBtn(); syncLyricCuts();
}
// the camera cuts on line starts only while the lyrics are shown and let into the picture
function syncLyricCuts() { if (stage) stage.setLyricTimes(lyr && lyrOn() && lyrArt() ? lyr.filter(l => l.text).map(l => l.t) : null); }
function updateLyrBtn() { const on = lyrOn(); $('lyrBtn').setAttribute('aria-checked', String(on)); $('lyrState').textContent = on ? '开' : '关';
  const b = $('lyrArtBtn'); if (b) b.setAttribute('aria-pressed', String(lyrArt())); }
function toggleLyrics() { if (!lyr) return; store.set('stoe-lyr', lyrOn() ? '0' : '1'); updateLyrBtn(); syncLyricCuts(); alertBox(lyrOn() ? '歌词：显示' : '歌词：隐藏'); }
function toggleLyrArt() { store.set('stoe-lyrart', lyrArt() ? '0' : '1'); updateLyrBtn(); syncLyricCuts(); alertBox(lyrArt() ? '歌词融入画面：开' : '歌词融入画面：关（只显示字幕）'); }
// ---- 歌词对时: lyrics as plain text, timed by ear. Paste the words (one line per sung line), press 开始对时, and tap
// Space (or the big button) the moment each line starts; ⌫ takes the last tap back and replays from just before it.
// A tap lands 0.15 s before the key press (the ear-to-finger delay). The result is an ordinary .lrc, kept with the song
let lyrTiming = false, tmLines = [], tmStamps = [], tmDone = false;
const TM_REACT = 0.15;
function timingShow(which) { for (const id of ['lrcEdit', 'lrcRun', 'lrcDone']) $(id).hidden = id !== which; }
function openTiming() {
  if (!ownMusic() || !st.A) { alertBox('歌词要配给你自己导入的歌：先导入歌曲，再给它对时。'); return; }
  if (lyr && !$('lrcText').value.trim()) $('lrcText').value = lyr.filter(l => l.text).map(l => l.text).join('\n');
  timingShow('lrcEdit'); $('lrcDlg').showModal(); $('lrcText').focus();
}
function timingStart() {
  tmLines = $('lrcText').value.split(/\r?\n/).map(x => x.replace(/\[[^\]]*\]|<[^>]*>/g, '').trim()).filter(Boolean);
  if (!tmLines.length) { $('lrcText').focus(); alertBox('先把歌词粘贴进来（一行一句）。'); return; }
  tmStamps = []; tmDone = false; lyrTiming = true; timingShow('lrcRun'); timingView(); seek(0); if (!st.playing) play(); $('lrcTap').focus();
}
function timingView() {
  const k = tmStamps.length;
  $('lrcPrev').textContent = k ? tmLines[k - 1] : ''; $('lrcCur').textContent = tmLines[k] || ''; $('lrcNext').textContent = tmLines[k + 1] || '';
  $('lrcPos').textContent = `第 ${Math.min(k + 1, tmLines.length)} / ${tmLines.length} 句`; $('lrcPause').firstChild.textContent = st.playing ? '暂停' : '继续';
}
function timingTap() {
  if (!lyrTiming || tmDone) return; const t = Math.max(0, now() - TM_REACT);
  if (tmStamps.length && t <= tmStamps[tmStamps.length - 1]) return;
  tmStamps.push(t); if (hapt.on) try { navigator.vibrate(8); } catch {}
  if (tmStamps.length >= tmLines.length) timingFinish(); else timingView();
}
function timingBack() {
  if (!lyrTiming || !tmStamps.length) return; const t = tmStamps.pop(); tmDone = false; timingShow('lrcRun');
  seek(Math.max(0, t - 3)); if (!st.playing) play(); timingView();
}
function timingLRC() { return tmStamps.map((t, i) => lrcStamp(t) + tmLines[i]).join('\n') + '\n'; }
function timingFinish() {
  tmDone = true; timingShow('lrcDone');
  $('lrcDoneMsg').textContent = `对好了 ${tmStamps.length} / ${tmLines.length} 句。用这份歌词，它会跟着这首歌存进「我的曲库」；也可以下载成 .lrc 文件。`;
  $('lrcSave').focus();
}
function timingClose() { lyrTiming = false; tmDone = false; }
function timingTick(t) {
  $('lrcTime').textContent = fmt(t);
  if (!tmDone && !st.playing && st.A && t >= st.A.duration - 0.1 && tmStamps.length) timingFinish();
}
function timingSetup() {
  const d = $('lrcDlg');
  $('lrcStart').addEventListener('click', timingStart);
  $('lrcTap').addEventListener('click', timingTap); $('lrcBack').addEventListener('click', timingBack);
  $('lrcPause').addEventListener('click', () => { st.playing ? pause() : play(); timingView(); });
  $('lrcAgain').addEventListener('click', timingStart);
  $('lrcSave').addEventListener('click', () => { const text = timingLRC(); setLyrics(text); if (st.libId) lib.update(st.libId, { lrc: text }).catch(() => {});
    d.close(); alertBox(`已加上歌词：${tmStamps.length} 句${st.libId ? '，并存入「我的曲库」' : ''}（G 键开关）`); });
  $('lrcDl').addEventListener('click', () => saveFile(new Blob(['﻿' + timingLRC()], { type: 'text/plain;charset=utf-8' }), `${(st.name || 'lyrics').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_')}.lrc`, alertBox));
  $('lrcClose').addEventListener('click', () => d.close()); d.addEventListener('close', timingClose);
  d.addEventListener('keydown', e => {
    if (!lyrTiming || e.target === $('lrcText')) return;
    if (e.key === ' ') { e.preventDefault(); timingTap(); }
    else if (e.key === 'Backspace') { e.preventDefault(); timingBack(); }
    else if (e.key === 'Enter' && !tmDone) { e.preventDefault(); st.playing ? pause() : play(); timingView(); }
  });
}
async function attachLyrics(file) {
  if (!ownMusic() || !st.A) { alertBox('歌词要配给你自己导入的歌：先导入歌曲，再添加 .lrc 歌词。'); return; }
  let text; try { text = await readText(file); } catch (e) { alertBox(`读不了这个歌词文件：${e.message || e}`); return; }
  const L = parseLRC(text);
  if (!L) { alertBox('这个文件里没有带时间的歌词行（需要 [分:秒.百分秒] 格式的 .lrc）。'); return; }
  if (L[L.length - 1].t > st.A.duration + 30) alertBox('提示：歌词比这首歌长，可能不是同一首。');
  setLyrics(text);
  if (st.libId) lib.update(st.libId, { lrc: text }).catch(() => {});
  alertBox(`已加上歌词：${L.filter(l => l.text).length} 行${st.libId ? '，并存入「我的曲库」' : ''}（G 键开关）`);
}
// how the lyrics are drawn in a W × H frame: on screen (scale = device pixels per CSS pixel) or into an exported video
const FONT_D = '"Noto Serif SC","Songti SC","STSong",serif';
function lyricOpts(W, H, scale, video = null) {
  const cs = getComputedStyle(document.body), light = document.body.dataset.ui === 'light', U = stage.voiceU;
  const fg = video ? (light ? '#1b1c1f' : '#f4f1ea') : (cs.getPropertyValue('--u-fg').trim() || '#e9eef2');
  const o = { font: FONT_D, fg, shadow: light ? 'rgba(235,232,223,.95)' : 'rgba(0,0,0,.85)', art: lyrArt(), dpr: scale,
    colour: U ? '#' + U.uCol.value.getHexString() : fg, ink: !!(U && U.uInk.value > 0.5) };
  if (video) { const v = H > W; o.base = Math.round((v ? 0.046 : 0.026) * W); o.maxW = (v ? 0.86 : 0.7) * W; o.bottom = H * (v ? 0.15 : 0.1); }
  else { o.base = Math.max(17, Math.min(28, 0.022 * innerWidth)) * scale; o.maxW = Math.min(0.88 * innerWidth, 980) * scale;
    o.bottom = (document.body.classList.contains('clean') ? 0.07 * innerHeight : lyrB) * scale; }
  return o;
}
// placed just above the dock (its height changes with the layout)
function placeLyric() { const d = document.querySelector('.chrome.bottom'); if (d) { lyrB = Math.round(innerHeight - d.getBoundingClientRect().top + 18); document.documentElement.style.setProperty('--lyrB', lyrB + 'px'); } }
function updateLyric(t) {
  const cv = $('lyrCv'), want = lyr && lyrOn() && !lyrTiming;
  if (document.body.classList.contains('hasLyr') !== !!want) document.body.classList.toggle('hasLyr', !!want);
  if (!want) { if (lyrDrawn) { cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); lyrDrawn = false; } return; }
  const dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(innerWidth * dpr), H = Math.round(innerHeight * dpr);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  if (lyrBn++ % 30 === 0) placeLyric();
  const g = cv.getContext('2d'); g.clearRect(0, 0, W, H); LY.draw(g, W, H, t, lyricOpts(W, H, dpr)); lyrDrawn = true;
}

// ---------------------------------------------------------------- opening title & section cards
function showTitle() {
  const A = st.A, c = $('titleCard');
  $('tcName').textContent = st.name;
  $('tcMeta').textContent = [fmt(A.duration), `${Math.round(A.tempo)} BPM`, A.tracks ? `${A.tracks.length} 轨` : '单轨', `${characterName(A.character)}型`].join('　·　');
  c.hidden = false; c.classList.remove('out'); $('hint').style.opacity = 0;
}
function hideTitle() { const c = $('titleCard'); if (c.hidden) return; c.classList.add('out'); setTimeout(() => { if (c.classList.contains('out')) c.hidden = true; }, 900); }
let lastSec = -1, secTimer = 0;
function showSection(k) {
  const el = $('secCard'), info = stage.secInfo;
  if (k === -2) el.innerHTML = `终　曲<small>整首曲子留下的场 · 拖动环绕观看</small>`;
  else { const s = info[k]; el.innerHTML = `${s.label}<small>第 ${k + 1} / ${info.length} 段 · ${characterName(s.pulse)}</small>`; }
  el.classList.add('on'); clearTimeout(secTimer); secTimer = setTimeout(() => el.classList.remove('on'), k === -2 ? 6000 : 2600);
}
function watchSection(t) { const k = stage.sectionAt(t); if (k !== lastSec) { const J = stage.journey, chT = J && J.cur >= 0 ? J.ch[J.cur].t0 : -99;
  if ((lastSec >= 0 || t > 0.3) && Math.abs(t - chT) > 1.2) showSection(k); lastSec = k; } }   // a new chapter announces itself instead

// ---------------------------------------------------------------- screenshot
// the frame exactly as rendered (no interface), saved as a PNG named after the scene and the moment
function screenshot() {
  stage.render();
  stage.canvasBlob().then(b => {
    if (!b) { alertBox('这个浏览器不能导出画面。'); return; }
    const t = st.playing ? now() : st.t;
    saveFile(b, `STOE-${SCENES[st.scene].id}-${fmt(t).replace(':', 'm')}s.png`, alertBox);
  });
}

// ---------------------------------------------------------------- live recording
// record the room with the microphone (no echo cancellation, noise suppression or automatic gain: those would
// change the music), up to 90 s, then analyse it exactly like an imported file. Nothing leaves the browser.
const REC_MAX = 90;
let rec = null;
async function startRecording() {
  if (rec) return;
  if (!navigator.mediaDevices?.getUserMedia) { alertBox('这个浏览器不能使用麦克风。'); return; }
  pause();
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } }); }
  catch (err) { alertBox(micHelp(err)); return; }
  const ctx = ensureCtx(); await ctx.resume();
  const src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(4096, 2, 2), mute = ctx.createGain(); mute.gain.value = 0;
  rec = { stream, src, proc, mute, L: [], R: [], n: 0, sr: ctx.sampleRate, level: 0, t0: performance.now() };
  proc.onaudioprocess = e => {
    if (!rec) return;
    const a = e.inputBuffer.getChannelData(0), b = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : a;
    rec.L.push(new Float32Array(a)); rec.R.push(new Float32Array(b)); rec.n += a.length;
    let pk = 0; for (let i = 0; i < a.length; i += 8) pk = Math.max(pk, Math.abs(a[i])); rec.level = Math.max(pk, rec.level * 0.85);
    if (rec.n >= REC_MAX * rec.sr) stopRecording(true);
  };
  src.connect(proc); proc.connect(mute).connect(ctx.destination);
  $('recPanel').hidden = false; $('recNote').textContent = `正在录音 · 最长 ${REC_MAX} 秒 · 声音只在本机分析`;
  const tick = () => { if (!rec) return; $('recTime').textContent = fmt(rec.n / rec.sr); $('recLevel').style.width = `${Math.min(100, rec.level * 140)}%`; requestAnimationFrame(tick); };
  tick();
}
async function stopRecording(analyseIt) {
  if (!rec) return;
  const r = rec; rec = null;
  try { r.src.disconnect(); r.proc.disconnect(); r.mute.disconnect(); } catch {}
  r.stream.getTracks().forEach(t => t.stop());
  $('recPanel').hidden = true;
  if (!analyseIt) return;
  if (r.n < r.sr * 3) { alertBox('录音太短了，至少需要 3 秒。'); return; }
  const buf = new AudioBuffer({ numberOfChannels: 2, length: r.n, sampleRate: r.sr });
  const L = buf.getChannelData(0), R = buf.getChannelData(1); let o = 0;
  for (let i = 0; i < r.L.length; i++) { L.set(r.L[i], o); R.set(r.R[i], o); o += r.L[i].length; }
  const d = new Date(), name = `现场录音 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  $('loadTitle').textContent = '正在分析现场录音';
  const id = (await lib.probe()) ? `rec-${Date.now().toString(36)}` : null;
  await loadBuffer(buf, name, id && (A => keepSong({ id, kind: 'rec', name, duration: A.duration, tempo: A.tempo }, { blobs: [lib.wavBlob(buf)] }, A)));
  enterUserSong();
}

// inside an embedded page (the online link) the browser may refuse the microphone outright; the downloaded preview file opened in Chrome can use it
function micHelp(err) {
  const embedded = window.top !== window.self;
  return embedded ? '在线链接里浏览器不允许使用麦克风。请下载预览版文件，用 Chrome 直接打开后再用现场功能。'
    : `没有拿到麦克风：${err.message || err}。请在浏览器里允许使用麦克风。`;
}
// ---------------------------------------------------------------- live mode
// the microphone drives the stage in real time: every 1/60 s of sound is analysed as it arrives (live.js) and
// written onto a 20-minute tape that the stage reads like a song, a few frames behind the room. Nothing is
// recorded or sent anywhere; the sound is not played back (no feedback).
async function startLive() {
  if (st.live || rec) return;
  if (!navigator.mediaDevices?.getUserMedia) { alertBox('这个浏览器不能使用麦克风。'); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } }); }
  catch (err) { alertBox(micHelp(err)); return; }
  pause();
  const ctx = ensureCtx(); await ctx.resume();
  const A = createLiveAnalysis(ctx.sampleRate), an = new LiveAnalyser(A, ctx.sampleRate);
  const L = { stream, A, an, t0: null, level: 0, prev: { A: st.A, buffer: st.buffer, name: st.name, source: st.source, songId: st.songId } };
  st.A = A; st.buffer = null; st.name = '现场 · 实时'; st.source = 'live'; st.libId = null;
  stage.load(A); stage.applyScene(SCENES[st.scene]); stage.cancelShow(); stage.cam.init = false; stage.lastEmitT = 0; stage.prefill(0);
  buildVoices(); renderLegend();
  const src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(1024, 2, 1), mute = ctx.createGain(); mute.gain.value = 0;
  const mono = new Float32Array(1024);
  proc.onaudioprocess = e => {
    if (st.live !== L) return;
    const a = e.inputBuffer.getChannelData(0), b = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : a;
    let pk = 0; for (let i = 0; i < a.length; i++) { mono[i] = 0.5 * (a[i] + b[i]); pk = Math.max(pk, Math.abs(mono[i])); }
    if (L.t0 == null) L.t0 = e.playbackTime ?? ctx.currentTime;           // the tape starts with the first block heard
    an.push(mono.subarray(0, a.length)); an.process(f => stage.liveFrame(f));
    L.level = Math.max(pk, L.level * 0.85);
  };
  src.connect(proc); proc.connect(mute).connect(ctx.destination);
  Object.assign(L, { src, proc, mute }); st.live = L; st.playing = true; updatePlayBtn(); hideTitle();
  $('trackName').textContent = '现场 · 实时 · 麦克风';
  $('livePanel').hidden = false;
  const tick = () => { if (st.live !== L) return; $('liveTime').textContent = fmt(now()); $('liveLevel').style.width = `${Math.min(100, L.level * 140)}%`;
    $('liveNote').textContent = `${characterName(at(A.pulse, now()))} · 声音只在本机实时分析，不录音`; requestAnimationFrame(tick); };
  tick();
}
function stopLive() {
  const L = st.live; if (!L) return;
  st.live = null; st.playing = false;
  try { L.src.disconnect(); L.proc.disconnect(); L.mute.disconnect(); } catch {}
  L.stream.getTracks().forEach(t => t.stop());
  $('livePanel').hidden = true; updatePlayBtn();
  const p = L.prev;
  if (p.A) { finishLoad(p.A, p.buffer, p.name); st.source = p.source; st.songId = p.songId; updateMusicBtn();
    st.t = 0; stage.lastEmitT = 0; stage.cam.init = false; stage.prefill(0); stage.enterAwait(); showTitle(); lastSec = -1; }
}

// ---------------------------------------------------------------- clean view
// H (or the 纯净画面 button) leaves only the picture: no titles, panels, cards or controls. Moving the pointer
// shows a faint ✕ in the corner for a moment; H, Esc or the ✕ bring everything back.
let idleTimer = 0, tipTimer = 0;
function setClean(on) {
  if (!on) bowClean = false;
  document.body.classList.toggle('clean', on);
  if (on) { $('legend').hidden = true; $('legendBtn').setAttribute('aria-expanded', 'false');
    document.body.classList.add('cleanTipOn'); clearTimeout(tipTimer); tipTimer = setTimeout(() => document.body.classList.remove('cleanTipOn'), 2200); pokeIdle(); }
  else { document.body.classList.remove('cleanTipOn', 'showExit', 'idle'); }
}
function pokeIdle() {
  if (!document.body.classList.contains('clean')) return;
  document.body.classList.add('showExit'); document.body.classList.remove('idle');
  clearTimeout(idleTimer); idleTimer = setTimeout(() => { document.body.classList.remove('showExit'); document.body.classList.add('idle'); }, 1800);
}

// ---------------------------------------------------------------- routing
function route() {
  if (st.live && location.hash === '#data') { history.replaceState(null, '', '#stage'); alertBox('现场实时模式下，数据页暂不可用：先结束现场。'); }
  const v = location.hash === '#data' ? 'data' : 'stage';
  if (v === 'data') setClean(false);
  st.view = v;
  $('stage').hidden = v !== 'stage'; $('data').hidden = v !== 'data';
  document.body.classList.toggle('view-data', v === 'data');
  document.querySelectorAll('a[href="#stage"]').forEach(a => a.toggleAttribute('aria-current', v === 'stage'));
  document.querySelectorAll('a[href="#data"]').forEach(a => a.toggleAttribute('aria-current', v === 'data'));
  document.querySelectorAll('nav a').forEach(a => { if (a.hasAttribute('aria-current')) a.setAttribute('aria-current', 'page'); });
  if (v === 'data' && st.A) dataView.refresh(st.playing ? now() : st.t);
  if (v === 'stage') stage.resize();
}

// ---------------------------------------------------------------- main loop
// Detach the old renderer's resource listeners while its context is still lost.
// The CPU-side objects and audio stay alive for the next context.
function releaseLostResources(s){
  const resources=new Set();
  const add=x=>{
    if(!x||resources.has(x))return;
    if(Array.isArray(x)){x.forEach(add);return}
    if(x.isMaterial){
      resources.add(x);
      for(const u of Object.values(x.uniforms||{}))if(u?.value?.isTexture)add(u.value);
      for(const v of Object.values(x))if(v?.isTexture)add(v);
    }else if(x.isWebGLRenderTarget){resources.add(x);add(x.depthTexture)}
    else if(x.isTexture||x.isBufferGeometry||x.isInstancedMesh)resources.add(x);
  };
  for(const root of [s.scene,s.overlay,s.transScene,s.lightScene]){
    root?.traverse(o=>{add(o);add(o.geometry);add(o.material)});
  }
  const collect=obj=>{
    for(const v of Object.values(obj||{})){
      if(Array.isArray(v)){for(const part of v)if(part?.dispose)add(part)}
      else if(v?.dispose)add(v);
      if(v?._mesh){add(v._mesh.geometry);add(v._mesh.material)}
      if(v?.rt?.isWebGLRenderTarget)add(v.rt);
    }
  };
  for(const c of s.journey?.ch||[])collect(c.s?.worldFx);
  for(const obj of [s.worldFx,s.trans?.old?.worldFx,s.composer,...s.composer.passes,s.composer.copyPass])collect(obj);
  for(const u of Object.values(s.common||{}))if(u.value?.isTexture)add(u.value);
  for(const x of [s.lightRT,s.transTex,s.maskRT,s._accRT,s._accTex,s._accAdd?._mesh.geometry,s._accAdd?.material,s._accOut?.material])add(x);
  for(const r of resources){
    try{r.dispose();if(r.isTexture&&!r.isRenderTargetTexture)r.needsUpdate=true}
    catch(e){console.warn('GPU resource release',e)}
  }
  s.renderer.renderLists.dispose();
}
// Keep the audio clock authoritative. Only idle preview drawing is throttled.
let activityAt=performance.now(),lastDraw=0,statsAt=0,drawCount=0;
function wakeStage(){activityAt=performance.now();lastDraw=0}
function installLifecycle(){
  const canvas=stage.canvas;
  for(const event of ['pointerdown','pointermove','wheel','keydown','resize'])window.addEventListener(event,wakeStage,{passive:true});
  document.addEventListener('visibilitychange',()=>{
    wakeStage();stage._lastA=0;stage._ft=null;
    if(!document.hidden&&st.playing&&!st.busy)stage.cam.init=false;
  });
  const status=document.createElement('div');status.id='status171';
  status.style.cssText='margin-top:12px;color:#9cd5ce;font:12px/1.6 system-ui;font-variant-numeric:tabular-nums';
  $('visual168').append(status);
  let resume=null,epoch=0;
  canvas.addEventListener('webglcontextlost',e=>{
    e.preventDefault();epoch++;stage.gpuLost=true;
    resume=st.playing&&!st.live&&!st.busy?st.A:null;
    if(resume)pause();
    releaseLostResources(stage);
    Object.assign(stage.probe,{pbo:null,fence:null,seen:false,logL:null,n:0});
    alertBox('图形设备暂时断开，正在等待恢复。');
  });
  canvas.addEventListener('webglcontextrestored',()=>{
    const ticket=epoch;
    const rebuild=async()=>{
      if(epoch!==ticket||stage.renderer.getContext().isContextLost())return;
      if(st.busy||stage._building){setTimeout(rebuild,120);return}
      try{
        stage.gpuLost=false;
        stage._lastA=0;stage._ft=null;stage._prInit=true;stage.cam.init=false;
        stage.setP3(true);stage.resize();wakeStage();
        if(stage.world&&stage.A){
          const t=now();stage.clearBridge();stage._tcInit=false;
          if(stage.journey)stage.enterChapter(stage.chapterAt(t),t);
          else if(!st.live)stage.prefill(t);
          stage.update(t,0,false);stage.render();
        }
        if(resume&&resume===st.A&&!st.playing&&!st.live){
          try{await play()}catch{alertBox('画面已恢复，点击播放继续。');return}
        }
        alertBox('画面已恢复。');
      }catch(err){console.warn(err);alertBox('图形恢复失败，请重新打开舞台。')}
      finally{resume=null}
    };
    requestAnimationFrame(rebuild);
  });
  stage.onRecover=()=>document.body.classList.remove('lite');
}
function drawStatus(ts){
  if(!$('visual168').open){statsAt=0;return}
  if(!statsAt){statsAt=ts;drawCount=0}
  drawCount++;
  if(ts-statsAt<800)return;
  const hz=Math.round(drawCount*1000/(ts-statsAt)),n=stage.journey?.ch.filter(c=>c.s).length||1;
  $('status171').textContent=(stage.idleFrame?'待机':stage.ultra?'极致':'自适应')+' · '+hz+' fps · '+stage.canvas.width+' × '+stage.canvas.height+' · 已载入 '+n+' 景';
  statsAt=ts;drawCount=0;
}

let last = performance.now(), lastData = 0; const loadEl = $('loading');
function frame(ts) {
  requestAnimationFrame(frame);
  if(stage.gpuLost||document.hidden){last=ts;return}
  const resting=!st.playing&&!st.live&&!stage.trans&&stage.mode==='follow'&&ts-activityAt>2500;
  stage.idleFrame=resting;
  const interval=resting?(stage.show?1000/24:1000/12):0;
  if(lastDraw&&ts-lastDraw<interval-.75)return;
  lastDraw=ts;
  const dt = Math.max(0,Math.min(0.1, (ts - last) / 1000)); last = ts;
  if ($('studio').open || !st.A || st.busy) return;   // a poster, postcards or a video are being rendered: they drive the stage
  if (!loadEl.hidden && !st.live) return;   // a soundtrack or a journey is being made: the picture holds still under the veil, and the synthesis gets the thread
  let t = now();
  if(audition){
   if(st.journey!==audition.route){audition=null;$('return168').hidden=true}
   else if(t>=audition.end){endAudition();return}
  }
  if (st.live && t >= st.A.duration - 0.5) { stopLive(); return; }
  if (st.playing && t >= st.A.duration) { finish(); t = st.t; }
  if (st.view === 'stage' && !st.gpuHold) { stage.update(t, dt, st.playing); stage.render(); drawStatus(ts); drawTimeline(); updateHud(t, ts); updateLyric(t); if (lyrTiming) timingTick(t); if (st.playing) watchSection(t); }
  if (hapt.on && st.playing) haptics(t);
  if (ts - lastData > 120) { lastData = ts; dataView.tick(t, st.playing); }
}

// ---------------------------------------------------------------- 现场同步 (sync.js)
let sync = null, syncBusy = null;
function syncState() {
  const song = (st.source === 'scene' || st.source === 'program') ? st.songId : null;
  return { song, scene: SCENES[st.scene].id, playing: st.playing, pos: st.playing ? now() : st.t, name: st.name };
}
async function syncFollow(msg, target, drift) {
  if (st.busy || st.live || rec || syncBusy) return;
  const si = SCENES.findIndex(s => s.id === msg.scene);
  if (msg.song && msg.song !== st.songId) {             // another piece: make or open it, then catch up at the next message
    syncBusy = msg.song;
    try { if (msg.song.startsWith('p:')) await loadProgram(msg.song.slice(2), true);
      else { if (si >= 0 && si !== st.scene) setScene(si); for (let k = 0; k < 600 && songBusy; k++) await new Promise(r => setTimeout(r, 100)); if (st.songId !== msg.song) await loadSceneSong(msg.song); } }
    finally { syncBusy = null; }
    return;
  }
  if (si >= 0 && si !== st.scene) setScene(si);
  if (!msg.song || !st.A || !$('loading').hidden) { syncShow(); return; }
  const T = Math.max(0, Math.min(st.A.duration - 0.05, target));
  if (msg.playing) { if (!st.playing) { st.t = T; await play(); } else if (Math.abs(now() - T) > drift) seek(T); }
  else { if (st.playing) pause(); if (Math.abs(st.t - T) > 0.05) seek(T); }
  syncShow(msg);
}
let syncLastMsg = null;
function syncShow(msg) {
  if (msg) syncLastMsg = msg;
  const p = $('syncPanel'), m = sync && sync.mode; p.hidden = !m;
  if (!m) return;
  const where = sync.kind === 'local' ? '（本浏览器的其他标签页）' : sync.kind === 'noroom' ? '（这台设备没接入同步房间，需要登录 Claude 账号；现在只连同一浏览器的其他标签页）' : '';
  let line;
  if (m === 'lead') line = `主控中${where} · ${syncPeers ? `${syncPeers} 台设备在跟随` : '等待其他设备加入'}${(st.source === 'user' || st.source === 'mix') ? ' · 导入的歌不会同步，跟随的设备只跟场景' : ''}`;
  else if (!sync.linked) line = `跟随中${where} · 正在寻找主控…`;
  else if (syncLastMsg && !syncLastMsg.song) line = '跟随中 · 主控在放它自己导入的歌，这里只跟着换场景';
  else line = `跟随中 · ${st.name || ''}${st.muted ? ' · 本机静音' : ''}`;
  $('syncLine').textContent = line;
  $('syncMuteBtn').hidden = m !== 'follow'; $('syncMuteBtn').textContent = st.muted ? '打开声音' : '静音';
}
let syncPeers = 0;
function syncInit() {
  sync = createSync({ state: syncState, follow: syncFollow, onStatus: (text, mode, peers) => { syncPeers = peers || 0; if (text) alertBox(text); syncShow(); updateSyncDlg(); } });
  const begin = async m => {
    ensureCtx().resume();                               // the tap that starts following also unlocks the sound
    st.muted = m === 'follow' && $('syncMute').checked; outNode();
    if (await sync.start(m)) { $('syncDlg').close(); alertBox(m === 'lead' ? '现场同步：你是主控。其他设备打开同一个网页，选「跟随主控」即可' : '现场同步：正在跟随主控'); }
    syncShow(); updateSyncDlg();
  };
  $('syncBtn').addEventListener('click', () => { updateSyncDlg(); $('syncDlg').showModal(); });
  $('syncClose').addEventListener('click', () => $('syncDlg').close());
  $('syncLead').addEventListener('click', () => begin('lead'));
  $('syncFollow').addEventListener('click', () => begin('follow'));
  const end = () => { sync.stop(); st.muted = false; outNode(); syncShow(); updateSyncDlg(); alertBox('现场同步已停止'); };
  $('syncStop').addEventListener('click', () => { end(); $('syncDlg').close(); });
  $('syncStop2').addEventListener('click', end);
  $('syncMuteBtn').addEventListener('click', () => { ensureCtx().resume(); st.muted = !st.muted; outNode(); syncShow(); });
}
function updateSyncDlg() { const m = sync && sync.mode; $('syncStop').hidden = !m; $('syncLead').textContent = m === 'lead' ? '主控中' : '我来当主控'; $('syncFollow').textContent = m === 'follow' ? '跟随中' : '跟随主控'; }

// ---------------------------------------------------------------- boot
async function boot() {
  if (!document.documentElement.lang) document.documentElement.lang = "zh-CN";   // screen readers read the interface in Chinese
  initLang();                              // 中文 / English (i18n.js); the rest of the page is translated as it appears
  stage = new Stage($('gl'));
  dataView = new DataView($('data'), { getTime: () => (st.playing ? now() : st.t), seek: t => seek(t), togglePlay: () => (st.playing ? pause() : play()), isPlaying: () => st.playing });
  buildScenes(); buildPrograms();setupVisual();installLifecycle();
  const saved = SCENES.findIndex(s => s.id === store.get('stoe-scene'));
  setScene(saved >= 0 ? saved : 0);
  bindTimeline(); updatePlayBtn();
  const reduce = store.get('stoe-calm')===null?matchMedia('(prefers-reduced-motion: reduce)').matches:store.get('stoe-calm')==='1';
  stage.reduceMotion = reduce; $('calmBtn').setAttribute('aria-pressed', String(reduce));

  $('play').addEventListener('click', () => (st.playing ? pause() : play()));
  $('tcGo').addEventListener('click', () => play());
  $('cleanBtn').addEventListener('click', () => setClean(true));
  // menus close after a choice, and when clicking elsewhere
  document.querySelectorAll('.menu .mi').forEach(b => b.addEventListener('click', () => { const d = b.closest('details'); if (d) d.open = false; }));
  document.addEventListener('pointerdown', e => document.querySelectorAll('.menu[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; }));
  $('character').addEventListener('click', () => { const v = $('voices'), open = v.hidden; v.hidden = !open; $('character').setAttribute('aria-expanded', String(open)); });
  $('shotBtn').addEventListener('click', screenshot);
  LY = new Lyrics(stage);
  exporter = createExporter({ lyricKey:()=>lyrOn()?lyrText:null, stage, st, $, alertBox, pause, now: () => now(), lyrics: () => (lyr && lyrOn() ? { draw: (g, W, H, t) => LY.draw(g, W, H, t, lyricOpts(W, H, W / 1080, true)) } : null) });
  // Keep the share menu within the viewport when toolbar controls wrap.
  const shareMenu = $('shotBtn').closest('details');
  function fitShareMenu() {
    if (!shareMenu.open) return;
    const pop = shareMenu.querySelector('.pop');
    pop.style.transform = '';
    const box = pop.getBoundingClientRect();
    const dx = Math.max(12 - box.left, Math.min(0, document.documentElement.clientWidth - 12 - box.right));
    pop.style.transform = 'translateX(' + dx + 'px)';
  }
  shareMenu.addEventListener('toggle', fitShareMenu);
  window.addEventListener('resize', fitShareMenu);
  $('posterBtn').addEventListener('click', () => exporter.poster());
  $('studioBtn').addEventListener('click', () => {
    if (st.busy || !$('loading').hidden || $('studio').open) return;
    if (!st.A || st.live || st.A.duration < 3) return alertBox('请先载入至少三秒的非现场曲目。');
    const playing=st.playing, track=st.A;
    pause();
    try {
      mountGallery(stage, $, st.name, st.t, saveFile, t=>{
        if(st.A!==track || st.busy || st.live) return;
        if(t!=null){seek(t);play();}
        else if(playing) play();
      });
    } catch(err) {
      console.error(err); if(playing)play(); alertBox('无法打开雕塑展厅，请检查显卡或曲目数据。');
    }
  });
  $('sculptBtn').addEventListener('click', () => exporter.sculpturePoster());
  $('cardsBtn').addEventListener('click', () => exporter.postcards());
  $('videoBtn').addEventListener('click', () => exporter.video());
  $('clipBtn').addEventListener('click', () => exporter.highlight());
  stage.voiceOn = store.get('stoe-voice') !== '0';
  $('voiceBtn').addEventListener('click', toggleVoice); updateVoiceBtn();
  $('micBtn').addEventListener('click', startRecording);
  $('liveBtn').addEventListener('click', startLive);
  $('liveStop').addEventListener('click', stopLive);
  $('recStop').addEventListener('click', () => stopRecording(true));
  $('recCancel').addEventListener('click', () => stopRecording(false));
  $('cleanExit').addEventListener('click', () => setClean(false));
  window.addEventListener('pointermove', pokeIdle); window.addEventListener('pointerdown', pokeIdle);
  $('uploadBtn').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', async e => { const f = e.target.files[0]; if (f) await loadFile(f); e.target.value = ''; });
  $('stemsBtn').addEventListener('click', () => $('stemFiles').click());
  let sepHQ = false;
  $('sepBtn').addEventListener('click', () => { sepHQ = false; $('sepFile').click(); });
  if (hqAvailable()) { $('sepHqBtn').hidden = false; modelCached().then(c => { if (c) $('sepHqNote').textContent = '模型已下载 · 用显卡在本机运行'; }); }
  $('sepHqBtn').addEventListener('click', () => { sepHQ = true; $('sepFile').click(); });
  $('lrcBtn').addEventListener('click', () => $('lrcFile').click());
  $('lrcFile').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await attachLyrics(f); });
  $('lyrBtn').addEventListener('click', toggleLyrics); $('lyrArtBtn').addEventListener('click', toggleLyrArt); updateLyrBtn(); window.addEventListener('resize', placeLyric);
  $('lrcEdBtn').addEventListener('click', openTiming); timingSetup();
  $('sepFile').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await loadFile(f, true, sepHQ); });
  $('sceneMusicBtn').addEventListener('click', () => loadSceneSong(SCENES[st.scene].id));
  $('stemFiles').addEventListener('change', async e => { const fs = [...e.target.files]; e.target.value = ''; await loadFiles(fs); });
  // camera: dragging pauses following; only the user brings it back to the trajectory
  stage.onStrain = () => document.body.classList.add('lite');
  stage.onModeChange = m => { $('followBtn').setAttribute('aria-pressed', String(m === 'follow')); $('modeNote').hidden = m === 'follow'; };
  $('followBtn').addEventListener('click', () => stage.followTrajectory(false));
  $('resetBtn').addEventListener('click', () => stage.followTrajectory(true));
  { const on = store.get('stoe-ultra') === '1'; $('ultraBtn').setAttribute('aria-pressed', String(on)); if (on) stage.setUltra(true); }
  $('ultraBtn').addEventListener('click', () => { const on = $('ultraBtn').getAttribute('aria-pressed') !== 'true'; $('ultraBtn').setAttribute('aria-pressed', String(on)); stage.setUltra(on); store.set('stoe-ultra', on ? '1' : '0'); alertBox(on ? '极致画质：超采样渲染，倒影全分辨率，不再自动降低清晰度' : '画质：自动（按显卡速度调整清晰度）'); });
  if ('vibrate' in navigator && matchMedia('(pointer: coarse)').matches) {
    const hb = $('hapticBtn'); hb.hidden = false; hapt.on = store.get('stoe-haptic') === '1'; hb.setAttribute('aria-pressed', String(hapt.on));
    hb.addEventListener('click', () => { hapt.on = !hapt.on; hb.setAttribute('aria-pressed', String(hapt.on)); store.set('stoe-haptic', hapt.on ? '1' : '0');
      if (hapt.on) try { navigator.vibrate([30, 60, 30]); } catch {}
      alertBox(hapt.on ? '触感节拍：已打开 — 手机会随强拍振动（静音模式下部分手机不振动）' : '触感节拍：已关闭'); });
  }
  mediaBind(); syncInit();
  stage.flightEnabled=store.get('stoe-flight174')!=='0';
  stage.direct173=store.get('stoe-wave174')==='1';
  const flightUI=()=>{
    const on=stage.flightEnabled&&!stage.reduceMotion;
    $('direct173').setAttribute('aria-pressed',String(on&&stage.direct173));
    $('direct173').querySelector('small').textContent=on&&stage.direct173?'已开启 · 点击切回原版':'贴盘侧倾 · 大弧绕升';
    $('flight172').setAttribute('aria-pressed',String(on&&!stage.direct173));
    $('flight172').querySelector('small').textContent=on&&!stage.direct173?'已开启 · 点击切回原版':'高位俯冲 · 大幅拉升';
    $('calmBtn').setAttribute('aria-pressed',String(stage.reduceMotion));
  };
  function changeCamera(flight,calm){
    stage.reduceMotion=calm;stage.flightEnabled=flight;stage._shots=null;stage.cam.flight172=null;
    store.set('stoe-flight174',flight?'1':'0');store.set('stoe-calm',calm?'1':'0');
    stage.followTrajectory(false);flightUI();
    alertBox(calm?'稳定观看':flight?(stage.direct173?'逐浪长镜已开启':'电影穿梭已开启'):'已切回原版运镜');
  }
  function chooseFlight(direct){
    const active=stage.flightEnabled&&!stage.reduceMotion&&stage.direct173===direct;
    stage.direct173=direct;store.set('stoe-wave174',direct?'1':'0');
    changeCamera(!active,false);
  }
  $('direct173').onclick=()=>chooseFlight(true);
  $('flight172').onclick=()=>chooseFlight(false);
  $('calmBtn').onclick=()=>changeCamera(stage.flightEnabled,!stage.reduceMotion);
  flightUI();
  $('legendBtn').addEventListener('click', () => { const open = $('legend').hidden; $('legend').hidden = !open; $('legendBtn').setAttribute('aria-expanded', String(open)); });
  window.addEventListener('keydown', e => {
    if ((e.target.closest && e.target.closest('input,textarea,select,dialog')) || document.querySelector('dialog[open]')) return;   // nothing fires behind an open dialog
    if (e.code === 'Space') { e.preventDefault(); st.playing ? pause() : play(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;   // the browser's own shortcuts (Ctrl/⌘ + P prints, + F finds …) are left alone
    if (e.code === 'KeyJ' && st.view === 'stage') { if (!e.repeat) $('studioBtn').click(); return; }
    if (e.shiftKey && /^Digit[1-9]$/.test(e.code) && st.view === 'stage') { const i = 9 + Number(e.code.slice(5)); if (i < SCENES.length) { e.preventDefault(); setScene(i); } return; }   // ⇧1, ⇧2 … reach the scenes after the tenth
    else if (e.key === 'ArrowRight' && st.A) seek((st.playing ? now() : st.t) + 5);
    else if (e.key === 'ArrowLeft' && st.A) seek((st.playing ? now() : st.t) - 5);
    else if (/^[0-9]$/.test(e.key) && st.view === 'stage') { const i = e.key === '0' ? 9 : Number(e.key) - 1; if (i < SCENES.length) setScene(i); }
    else if ((e.key === '[' || e.key === ']') && st.view === 'stage') setScene((st.scene + (e.key === ']' ? 1 : SCENES.length - 1)) % SCENES.length);
    else if ((e.key === 'l' || e.key === 'L')) openLibrary();
    else if (e.key === '?') $('keysDlg').showModal();
    else if ((e.key === 'f' || e.key === 'F') && st.view === 'stage') stage.followTrajectory(false);
    else if ((e.key === 'h' || e.key === 'H') && st.view === 'stage') setClean(!document.body.classList.contains('clean'));
    else if (e.key === 'P' && e.shiftKey && st.view === 'stage') exporter.poster();
    else if ((e.key === 'v' || e.key === 'V') && st.view === 'stage') toggleVoice();
    else if ((e.key === 'g' || e.key === 'G') && st.view === 'stage') toggleLyrics();
    else if ((e.key === 'p' || e.key === 'P') && st.view === 'stage') screenshot();
    else if (e.key === 'Escape' && document.body.classList.contains('clean')) setClean(false);
  });
  let dragDepth = 0;
  window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('drop').hidden = false; });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', async e => { e.preventDefault(); dragDepth = 0; $('drop').hidden = true; await loadFiles([...e.dataTransfer.files]); });
  window.addEventListener('hashchange', route);
  window.addEventListener('resize', drawTimeline);

  // the instrument models load while the first soundtrack is synthesised (only the analysis needs them)
  st.modelsP = fetch('./models.json').then(r => r.json()).then(j => { st.models = j; }, () => { st.models = null; });   // stage still works without them
  await loadSceneSong(SCENES[st.scene].id);       // the stage waits in an establishing shot of the whole route
  route();
  setTimeout(() => sndSweep().then(prepLoop), 4000);
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- 我的曲库
// Every song the viewer imports is kept in this browser (lib.js): the audio always, the analysis while there is room.
function libAuto() { return store.get('stoe-libauto') !== '0'; }
function enterUserSong() {
  st.source = 'user'; st.songId = null; updateMusicBtn();
  st.t = 0; stage.lastEmitT = 0; stage.cam.init = false; stage.prefill(0); stage.enterAwait(); showTitle(); lastSec = -1;
}
// called with the fresh analysis, before anything decorates it; the write itself finishes in the background
async function keepSong(meta, files, A) {
  if (!libAuto()) return;
  let w;
  try { w = await lib.save(meta, files, A); } catch (e) { console.warn(e); return; }
  A._lib = meta.id;
  w.done.then(async () => { lib.persist(); await lib.trim(meta.id); if (st.libId === meta.id) { saveLook(); if (lyrText) lib.update(meta.id, { lrc: lyrText }).catch(() => {}); } alertBox(`已存入「我的曲库」：${meta.name}`); })
    .catch(async e => {   // no room for the analysis: keep at least the audio
      console.warn(e);
      try { const w2 = await lib.save(meta, files, null); await w2.done; alertBox(`已存入「我的曲库」：${meta.name}（存储空间不足，下次打开时需要重新分析）`); }
      catch { A._lib = null; if (st.libId === meta.id) st.libId = null; alertBox('存储空间不足，这首没能存入「我的曲库」。'); }
    });
}
async function keepCache(id, A) {
  let w; try { w = await lib.putCache(id, A); } catch { return; }
  A._lib = id; w.done.then(() => lib.trim(id)).catch(() => {});
}
async function openSong(row) {
  const gen = nextLoad(); pause(); clearProgram();
  $('loadTitle').textContent = `正在打开「${row.name}」`; $('loading').hidden = false; progress(0.04, '读取音频');
  try {
    const F = await lib.getFiles(row.id); if (!F || !F.blobs || !F.blobs.length) throw new Error('音频不见了');
    const ctx = ensureCtx(), bufs = [];
    for (let i = 0; i < F.blobs.length; i++) { progress(0.04 + 0.22 * i / F.blobs.length, '解码音频'); bufs.push(await ctx.decodeAudioData(await F.blobs[i].arrayBuffer())); }
    if (gen !== st.loadGen) return;
    const stems = row.kind === 'stems' ? F.stems.map((x, i) => ({ ...x, buffer: bufs[i] })) : null;
    progress(0.3, '读取分析结果');
    const C = row.cached ? await lib.getCache(row.id).catch(() => null) : null;
    if (gen !== st.loadGen) return;
    if (C && C.A && C.A.ver === ANALYSIS_VER) {
      const A = C.A, mix = stems ? mixStems(stems, stems[0].buffer.sampleRate) : bufs[0];
      A._lib = row.id; progress(1, '完成');
      applyLook(A, row.look); finishLoad(A, mix, row.name);
      if (C.V) { stage.setVoice(C.V); updateVoiceBtn(); }
      else { const vs = stems && stems.find(x => VOCAL_NAME.test(x.name || '')); findVoice(A, vs ? vs.buffer : mix, !!vs); }
    } else {
      $('loadTitle').textContent = `正在重新分析「${row.name}」`;
      if (stems) { if (!(await loadMultitrack(stems, row.name, false, true, gen, A => keepCache(row.id, A), row.look))) return; }
      else if (row.kind === 'sep') { if (!(await loadSeparated(bufs[0], row.name, A => keepCache(row.id, A), row.look, gen, !!row.hq))) return; }
      else if (!(await loadBuffer(bufs[0], row.name, A => keepCache(row.id, A), row.look))) return;
    }
    lib.update(row.id, { opened: Date.now() }).catch(() => {});
    enterUserSong(); if (row.lrc) setLyrics(row.lrc);
  } catch (e) {
    console.warn(e); $('loading').hidden = true;
    alertBox(`无法打开「${row.name}」：${e.message || e}`);
  }
}

const KIND = { file: '单曲', stems: '多轨', rec: '录音', sep: '分轨' };
const ago = t => { const d = (Date.now() - t) / 1000; if (d < 60) return '刚刚'; if (d < 3600) return `${Math.floor(d / 60)} 分钟前`; if (d < 86400) return `${Math.floor(d / 3600)} 小时前`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)} 天前`; const x = new Date(t); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`; };
const mb = b => (!b ? "0 MB" : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`);
async function openLibrary() {
  const dlg = $('libDlg'), body = $('libBody'); body.innerHTML = '';
  if (!dlg.open) dlg.showModal();
  if (!(await lib.probe())) {
    body.innerHTML = '<p class="libEmpty">这个页面里浏览器不允许保存数据（例如无痕窗口，或嵌在其他网站里的页面），所以曲库用不了。直接打开网页或离线版即可使用。</p>';
    return;
  }
  let rows = [];
  try { rows = await lib.list(); } catch (e) { body.innerHTML = `<p class="libEmpty">读取曲库失败：${e.message || e}</p>`; return; }
  if (!rows.length) {
    body.innerHTML = '<div class="libEmpty"><p>还没有保存的音乐。导入的歌曲会自动存到这里。</p><div class="libActs"><button type="button" class="pgbtn primary" id="libImp">导入音乐</button><button type="button" class="pgbtn" id="libImpStems">导入多轨</button></div></div>';
    body.querySelector('#libImp').addEventListener('click', () => { dlg.close(); $('file').click(); });
    body.querySelector('#libImpStems').addEventListener('click', () => { dlg.close(); $('stemFiles').click(); });
  } else {
    const ul = document.createElement('ul'); ul.className = 'libList';
    for (const r of rows) {
      const li = document.createElement('li'); li.className = 'libRow' + (r.id === st.libId ? ' cur' : '');
      const sc = r.look && SCENES.find(x => x.id === r.look.scene), pg = r.look && r.look.program && PROGRAMS.find(p => p.id === r.look.program);
      const meta = [fmt(r.duration || 0), r.tempo ? `${Math.round(r.tempo)} BPM` : '', r.kind === 'stems' || r.kind === 'sep' ? `${r.nStems || ''} 轨` : '', sc ? sc.name : pg ? pg.name : '', r.lrc ? '有歌词' : '', ago(r.opened || r.added)].filter(Boolean).join(' · ');
      li.innerHTML = `<button type="button" class="libMain"><span class="libK k-${r.kind}">${r.hq ? 'AI 分轨' : KIND[r.kind] || ''}</span><span class="libT"><b></b><small>${meta}</small></span>
        <em class="libS${r.cached ? ' fast' : ''}">${r.id === st.libId ? '正在播放' : r.cached ? '秒开' : '需重新分析'}</em></button>
        <button type="button" class="libB libRen">改名</button><button type="button" class="libB libDel">删除</button>`;
      const b = li.querySelector('b'); b.textContent = r.name; b.title = r.name; b.setAttribute('translate', 'no'); keepName(r.name);
      li.querySelector('.libMain').addEventListener('click', () => { dlg.close(); if (r.id !== st.libId) openSong(r); });
      li.querySelector('.libRen').addEventListener('click', () => {
        const inp = document.createElement('input'); inp.type = 'text'; inp.value = r.name; inp.className = 'libIn'; inp.maxLength = 80; inp.setAttribute('aria-label', '新名字');
        b.replaceWith(inp); inp.focus(); inp.select();
        let done = false; const fin = async ok => { if (done) return; done = true; const v = inp.value.trim();
          if (ok && v && v !== r.name) { await lib.update(r.id, { name: v }).catch(() => {}); if (st.libId === r.id) { st.name = v; $('trackName').textContent = $('trackName').textContent.replace(/^.*? · (?=\d\d:\d\d)/, `${v} · `); } }
          openLibrary(); };
        inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); fin(true); } else if (e.key === 'Escape') { e.preventDefault(); fin(false); } });
        inp.addEventListener('blur', () => fin(true));
      });
      const del = li.querySelector('.libDel'); let armed = 0;
      del.addEventListener('click', async () => {
        if (!armed) { del.textContent = '确认删除'; del.classList.add('armed'); armed = setTimeout(() => { armed = 0; del.textContent = '删除'; del.classList.remove('armed'); }, 3500); return; }
        clearTimeout(armed); await lib.remove(r.id).catch(() => {}); if (st.libId === r.id) { st.libId = null; if (st.A) st.A._lib = null; }
        openLibrary();
      });
      ul.appendChild(li);
    }
    body.appendChild(ul);
  }
  const u = await lib.usage().catch(() => ({ songs: rows.length, bytes: 0 }));
  const ft = document.createElement('div'); ft.className = 'libFoot';
  ft.innerHTML = `<span>${u.songs} 首 · 占用 ${mb(u.bytes)} · 只存在这台设备的浏览器里</span><label class="pgsw"><input type="checkbox" id="libAutoSw" ${libAuto() ? 'checked' : ''}><span>导入时自动存入曲库</span></label>`;
  ft.querySelector('#libAutoSw').addEventListener('change', e => store.set('stoe-libauto', e.target.checked ? '1' : '0'));
  body.appendChild(ft);
  const su = await lib.sndUsage().catch(() => ({ n: 0, bytes: 0 }));
  if (su.n) { const sf = document.createElement('div'); sf.className = 'libFoot';
    sf.innerHTML = `<span>场景配乐与曲目缓存：${su.n} 首 · ${mb(su.bytes)}（再次打开只需约 1 秒）</span><button type="button" class="libB" id="sndClr">清除缓存</button>`;
    sf.querySelector('#sndClr').addEventListener('click', async () => { await lib.sndClear(); openLibrary(); });
    body.appendChild(sf); }
}

async function loadFiles(files) {
  const lrc = files.find(f => f && /\.lrc$/i.test(f.name));
  files = files.filter(f => f && (f.type.startsWith('audio/') || /\.(wav|mp3|m4a|aac|ogg|oga|flac|aiff?|webm)$/i.test(f.name)));
  if (!files.length) { if (lrc) await attachLyrics(lrc); return; }
  if (files.length === 1) { await loadFile(files[0]); if (lrc) await attachLyrics(lrc); return; }
  if (files.length > 12) { alertBox('一次最多 12 条分轨。'); return; }
  try {
    $('loadTitle').textContent = '正在读取分轨'; $('loading').hidden = false; progress(0.02, '解码音频');
    const ctx = ensureCtx(), stems = [], abs = [], useLib = await lib.probe();
    for (let i = 0; i < files.length; i++) {
      progress(0.02 + 0.3 * i / files.length, `解码 ${files[i].name}`);
      const ab = await files[i].arrayBuffer(); if (useLib) abs.push(await lib.idOf([ab]));   // hashed before decoding (which detaches the bytes)
      const buffer = await ctx.decodeAudioData(ab), name = files[i].name.replace(/\.[^.]+$/, '');
      stems.push({ name, role: guessRole(name), pan: measurePan(buffer), panSource: '测量', buffer });
    }
    // already in the library: the dialog opens with the roles and positions chosen last time
    const id = useLib ? `stems-${abs.slice().sort().join('-')}`.slice(0, 200) : null;
    const row = id ? await lib.get(id).catch(() => null) : null, F = row ? await lib.getFiles(id).catch(() => null) : null;
    const was = s => F && F.stems ? F.stems.find(x => x.name === s.name) : null;
    for (const s of stems) { const w = was(s); if (w) { s.role = w.role; s.pan = w.pan; s.panSource = w.panSource; } }
    $('loading').hidden = true;
    const ok = await askStems(stems);
    if (!ok) return;
    const same = row && row.cached && F && F.stems && stems.every(s => { const w = was(s); return w && w.role === s.role && Math.abs(w.pan - s.pan) < 1e-6; });
    if (same) { await openSong(row); return; }
    $('loadTitle').textContent = '正在分析乐队多轨';
    const name = row ? row.name : commonName(stems.map(s => s.name));
    await loadMultitrack(stems, name, false, true, null, id && (A => keepSong({ id, kind: 'stems', name, duration: A.duration, tempo: A.tempo, nStems: stems.length },
      { blobs: files, stems: stems.map(s => ({ name: s.name, role: s.role, pan: s.pan, panSource: s.panSource })) }, A)), row && row.look);
    enterUserSong(); if (lrc) await attachLyrics(lrc);
  } catch (err) {
    $('loading').hidden = true;
    alertBox(`无法读取这些文件：${err.message || err}。请换成 WAV、MP3、M4A、OGG 或 FLAC。`);
  }
}
// shared prefix of the stem names ("Song - Drums", "Song - Bass" → "Song"), else a neutral title
function commonName(names) {
  let p = names[0]; for (const n of names) while (!n.startsWith(p)) p = p.slice(0, -1);
  p = p.replace(/[\s_\-–—·.]+$/, '');
  return p.length >= 2 ? `${p} · 乐队多轨` : '乐队多轨';
}
// the dialog: role and stage position for every stem (roles are guessed from the file names; pan is measured)
function askStems(stems) {
  const dlg = $('mtDialog'), rows = $('mtRows');
  const panTxt = v => (Math.abs(v) < 0.025 ? '中' : `${v < 0 ? 'L' : 'R'} ${Math.abs(v).toFixed(2)}`);
  rows.innerHTML = '';
  stems.forEach((s, i) => {
    const r = document.createElement('div'); r.className = 'row';
    const opts = ROLE_ORDER.map(k => `<option value="${k}"${k === s.role ? ' selected' : ''}>${ROLES[k].name} → ${ROLES[k].bodyName}</option>`).join('');
    const dur = fmt(s.buffer.duration), ch = s.buffer.numberOfChannels > 1 ? '立体声' : '单声道';
    r.innerHTML = `<div class="nm"><b></b><small>${dur} · ${ch} · ${Math.round(s.buffer.sampleRate / 100) / 10} kHz</small></div>
      <label><span class="visually-hidden">角色</span><select data-i="${i}">${opts}</select></label>
      <div class="pan"><span class="visually-hidden">声像</span><input type="range" min="-1" max="1" step="0.05" value="${s.pan.toFixed(2)}" data-i="${i}" aria-label="${'声像'}"><output>${panTxt(s.pan)}</output></div>`;
    r.querySelector('b').textContent = s.name; r.querySelector('b').title = s.name;
    r.querySelector('select').addEventListener('change', e => { s.role = e.target.value; summary(); });
    const rg = r.querySelector('input'), out = r.querySelector('output');
    rg.addEventListener('input', () => { s.pan = Number(rg.value); s.panSource = '手动'; out.textContent = panTxt(s.pan); });
    rows.appendChild(r);
  });
  const summary = () => {
    const lens = stems.map(s => s.buffer.duration), spread = Math.max(...lens) - Math.min(...lens);
    const fam = {}; for (const s of stems) { const b = ROLES[s.role].bodyName; fam[b] = (fam[b] || 0) + 1; }
    $('mtSum').textContent = Object.entries(fam).map(([b, n]) => `${b} ×${n}`).join('　') + (spread > 1 ? `　·　时长相差 ${spread.toFixed(1)} s，请确认是同一首的分轨` : '');
  };
  summary();
  return new Promise(res => {
    dlg.addEventListener('close', () => res(dlg.returnValue === 'go'), { once: true });
    dlg.returnValue = ''; dlg.showModal(); $('mtGo').focus();
  });
}

async function loadFile(f, sep = false, hq = false) {
  try {
    $('loadTitle').textContent = hq ? '正在用 AI 模型分轨' : sep ? '正在自动分轨' : '正在分析音乐';
    $('loading').hidden = false; progress(0.02, '解码音频');
    const ab = await f.arrayBuffer();
    let id = (await lib.probe()) ? await lib.idOf([ab]) : null;          // hashed before decoding (which detaches the bytes)
    if (id && sep) id = `${hq ? 'sephq' : 'sep'}-${id}`.slice(0, 200);     // each split version is its own entry
    const row = id ? await lib.get(id).catch(() => null) : null;
    if (row) { await openSong(row); return; }                            // already in the library: no second analysis
    const ctx = ensureCtx(); const buf = await ctx.decodeAudioData(ab), name = f.name.replace(/\.[^.]+$/, '');
    const keep = id && (A => keepSong({ id, kind: sep ? 'sep' : 'file', hq: hq || undefined, name, duration: A.duration, tempo: A.tempo, nStems: A.tracks ? A.tracks.length : 0 }, { blobs: [f] }, A));
    if (sep) { if (!(await loadSeparated(buf, name, keep, null, null, hq))) return; }
    else await loadBuffer(buf, name, keep);
    enterUserSong();
  } catch (err) {
    $('loading').hidden = true;
    alertBox(`无法读取这个文件：${err.message || err}。请换成 MP3、WAV、M4A 或 OGG。`);
  }
}
function alertBox(msg) {
  if ([...document.querySelectorAll('.toast:not(.match)')].some(x => x.textContent === msg)) return;   // the same note twice at once says nothing new
  const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; toastBox().appendChild(d); setTimeout(() => d.remove(), 5000); }
// notes stack upward in one place instead of piling on top of each other; the box is a polite live region for screen readers
function toastBox() { let b = document.getElementById('toasts'); if (!b) { b = document.createElement('div'); b.id = 'toasts'; b.className = 'toasts'; b.setAttribute('role', 'status'); b.setAttribute('aria-live', 'polite'); document.body.appendChild(b); } return b; }

boot().catch(err => { $('loadStep').textContent = `出错：${err.message}`; console.error(err); });
export { MAPPING };
