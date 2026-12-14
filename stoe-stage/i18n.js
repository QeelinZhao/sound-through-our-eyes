// 中文 / English. The page is written in Chinese; in English every piece of interface text is swapped as it appears
// (a MutationObserver watches the page), so no module needs to know about languages. Whole strings are looked up
// first, then templates (numbers with their units), then the known phrases inside a longer string, longest first.
// What the viewer brought — song names, lyrics — is never translated: such strings are protected, and elements
// marked translate="no" are skipped. Switching back restores every original string.
import { EN } from './i18n-en.js';

const HAN = /[㐀-鿿]/;
const KEYS = Object.keys(EN).filter(k => k.length >= 2 || !HAN.test(k)).sort((a, b) => b.length - a.length);
const RULES = [
  [/第\s*(\d+)\s*\/\s*(\d+)\s*句/g, 'Line $1 / $2'], [/(\d+)\s*\/\s*(\d+)\s*句/g, '$1 / $2 lines'], [/(\d+)\s*句/g, '$1 lines'],
  [/第\s*(\d+)\s*共振/g, 'resonance $1'], [/第\s*(\d+)\s*章/g, 'Chapter $1'], [/第\s*(\d+)\s*段/g, 'section $1'],
  [/(\d+)\s*条分轨/g, '$1 stems'], [/(\d+)\s*轨/g, '$1 tracks'], [/(\d+)\s*首/g, '$1 songs'], [/(\d+)\s*行/g, '$1 lines'],
  [/(\d+)\s*段/g, '$1 sections'], [/(\d+)\s*分钟前/g, '$1 min ago'], [/(\d+)\s*小时前/g, '$1 h ago'], [/(\d+)\s*天前/g, '$1 d ago'],
  [/(\d+)\s*台设备在跟随/g, '$1 devices following'], [/(\d+(?:\.\d+)?)\s*秒/g, '$1 s'], [/(\d+)\s*次/g, '$1×'],
  [/([A-G][♯♭#b]?-?\d)\s*弦/g, '$1 string'], [/(\d+)\s*个/g, '$1 '],
  [/帧\s*(\d+)/g, 'Frame $1'], [/(^|\s)中(?=[\s（(]|$)/g, '$1C'], [/(^|\s)静(?=[\s（(]|$)/g, '$1rest'], [/(^|[\s，,（(])宽\s/g, '$1width '],
];
const PUNCT = [['：', ': '], ['，', ', '], ['。', '. '], ['；', '; '], ['、', ', '], ['（', ' ('], ['）', ') '], ['！', '! '], ['？', '? '], ['「', '“'], ['」', '”'], ['『', '“'], ['』', '”'], ['　', ' ']];
const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];
const cache = new Map(), protect = new Set();
let lang = 'zh', obs = null;
const text0 = new WeakMap(), textT = new WeakMap(), attr0 = new WeakMap();

export const getLang = () => lang;
export const known = s => s in EN;
// a name the viewer gave (a song, a file): kept as written
export function keep(s) { if (s && HAN.test(s) && !(s in EN)) { protect.add(s); cache.clear(); } }

export function tr(s) {
  if (lang !== 'en' || !s || !HAN.test(s)) return s;
  const hit = cache.get(s); if (hit !== undefined) return hit;
  const t = s.trim(); let out;
  if (EN[t] !== undefined) out = s.replace(t, EN[t]);
  else {
    out = s; const held = [];
    for (const p of protect) if (out.includes(p)) { out = out.split(p).join(`\u0001${held.length}\u0002`); held.push(p); }
    for (const k of KEYS) if (out.includes(k)) out = out.split(k).join(` ${EN[k]} `);
    for (const [re, r] of RULES) out = out.replace(re, r);
    for (const [a, b] of PUNCT) if (out.includes(a)) out = out.split(a).join(b);
    out = out.replace(/ {2,}/g, ' ').replace(/ ([,.;:!?)\]”%])/g, '$1').replace(/([(\[“]) /g, '$1');
    if (!/^\s/.test(s)) out = out.replace(/^ +/, '');
    if (!/\s$/.test(s)) out = /[:;,]\s*$/.test(out) ? out.replace(/\s*$/, ' ') : out.replace(/ +$/, '');
    out = out.replace(/\u0001(\d+)\u0002/g, (_, i) => held[i]);
  }
  if (cache.size > 4000) cache.clear();
  cache.set(s, out); return out;
}

const skip = el => !el || el.closest('script,style,textarea,[translate="no"],[contenteditable="true"]');
function doText(n) {
  if (n.data === textT.get(n)) return;                 // our own write
  if (!HAN.test(n.data)) { text0.delete(n); return; }
  if (skip(n.parentElement)) return;
  const t = tr(n.data); if (t === n.data) return;
  text0.set(n, n.data); textT.set(n, t); n.data = t;
}
function doAttrs(el) {
  if (el.nodeType !== 1 || skip(el)) return;
  for (const a of ATTRS) { const v = el.getAttribute(a); if (!v || !HAN.test(v)) continue;
    const t = tr(v); if (t === v) continue;
    const o = attr0.get(el) || {}; o[a] = v; attr0.set(el, o); el.setAttribute(a, t); }
}
function walk(root) {
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1 || skip(root)) return;
  doAttrs(root);
  const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = it.nextNode(); n; n = it.nextNode()) n.nodeType === 3 ? doText(n) : doAttrs(n);
}
function restore(root) {
  const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = it.nextNode(); n; n = it.nextNode()) {
    if (n.nodeType === 3) { const o = text0.get(n); if (o !== undefined && n.data === textT.get(n)) n.data = o; text0.delete(n); textT.delete(n); }
    else { const o = attr0.get(n); if (o) { for (const a in o) n.setAttribute(a, o[a]); attr0.delete(n); } }
  }
}
function watch() {
  obs = new MutationObserver(list => {
    if (lang !== 'en') return;
    for (const m of list) {
      if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') { const v = m.target.getAttribute(m.attributeName); if (v && HAN.test(v)) doAttrs(m.target); }
      else for (const n of m.addedNodes) walk(n);
    }
  });
  obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

const TITLE = { zh: 'STOE 声场舞台', en: 'STOE Sound Stage' };
export function setLang(l, save = true) {
  lang = l === 'en' ? 'en' : 'zh';
  if (save) try { localStorage.setItem('stoe-lang', lang); } catch {}
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  document.title = TITLE[lang];
  cache.clear();
  if (lang === 'en') walk(document.body); else restore(document.body);
  const b = document.getElementById('langBtn'); if (b) { b.textContent = lang === 'en' ? '中文' : 'EN'; b.setAttribute('aria-label', lang === 'en' ? '切换到中文' : 'Switch to English'); }
  window.dispatchEvent(new CustomEvent('stoe-lang', { detail: lang }));
}
// the language the viewer chose before, else the browser's own (Chinese browsers in Chinese, all others in English)
export function initLang() {
  let l = null; try { l = localStorage.getItem('stoe-lang'); } catch {}
  if (!l) { const ls = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'zh']; l = /^zh/i.test(ls[0] || '') ? 'zh' : 'en'; }
  watch(); setLang(l, false);
  for (const id of ['langBtn', 'langMi']) { const b = document.getElementById(id); if (b) b.addEventListener('click', () => setLang(lang === 'en' ? 'zh' : 'en')); }
}
