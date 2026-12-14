# 网站版: the single-file preview as an installable, offline-capable web app (manifest + service worker + icons),
# for anyone who puts the folder on a static host (GitHub Pages, Netlify …). Opened from disk it is the same page.
import hashlib, json, math, pathlib
from PIL import Image, ImageDraw, ImageFilter

ROOT = pathlib.Path(__file__).parent
import sys
# where the site goes: the folder given on the command line (e.g. "." for this repository's root, which GitHub Pages
# serves), else the offline package's 网站版 folder
OUT = (ROOT / sys.argv[1]) if len(sys.argv) > 1 else ROOT / "share_pkg" / "Sound-Through-Our-Eyes" / "网站版"
OUT.mkdir(parents=True, exist_ok=True)
html = (ROOT / "stoe-preview.html").read_text(encoding="utf-8")
ver = hashlib.sha1(html.encode()).hexdigest()[:10]

def icon(size, pad):
    s = size * 4; im = Image.new("RGB", (s, s), (7, 8, 12)); d = ImageDraw.Draw(im); c = s / 2
    r0 = (s / 2) * (1 - pad)
    for i, (k, w, a) in enumerate([(1.0, 0.012, 230), (0.78, 0.008, 150), (0.56, 0.006, 110), (0.34, 0.005, 80)]):
        r = r0 * k * 0.86; lw = max(2, int(s * w))
        d.ellipse([c - r, c - r * 0.42, c + r, c + r * 0.42], outline=(a, a, min(255, a + 12)), width=lw)
    im = im.filter(ImageFilter.GaussianBlur(s * 0.0015)).resize((size, size), Image.LANCZOS)
    return im

for n in (192, 512): icon(n, 0.12).save(OUT / f"icon-{n}.png")
icon(512, 0.28).save(OUT / "icon-maskable.png")
manifest = {"name": "STOE 声场舞台", "short_name": "声场舞台", "start_url": "./", "scope": "./", "display": "fullscreen",
            "background_color": "#07080c", "theme_color": "#07080c", "orientation": "any", "lang": "zh-CN",
            "icons": [{"src": "icon-192.png", "sizes": "192x192", "type": "image/png"},
                      {"src": "icon-512.png", "sizes": "512x512", "type": "image/png"},
                      {"src": "icon-maskable.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}]}
(OUT / "manifest.webmanifest").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
sw = f"""// offline: the page and its icons are kept on install; the web fonts are kept the first time they load
const V = 'stoe-{ver}', CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => {{ e.waitUntil(caches.open(V).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); }});
self.addEventListener('activate', e => {{ e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); }});
self.addEventListener('fetch', e => {{
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url), font = /fonts\\.(googleapis|gstatic)\\.com$/.test(u.hostname);
  if (u.origin !== location.origin && !font) return;
  e.respondWith(caches.match(r, {{ ignoreSearch: u.origin === location.origin }}).then(hit => {{
    const net = fetch(r).then(res => {{ if (res && (res.ok || res.type === 'opaque')) {{ const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); }} return res; }});
    return hit || net.catch(() => caches.match('./index.html'));
  }}));
}});
"""
(OUT / "sw.js").write_text(sw, encoding="utf-8")
reg = ('<link rel="manifest" href="manifest.webmanifest"><meta name="theme-color" content="#07080c">'
       '<link rel="apple-touch-icon" href="icon-192.png"><meta name="apple-mobile-web-app-capable" content="yes">'
       '<script>if("serviceWorker"in navigator&&/^https?:$/.test(location.protocol))addEventListener("load",()=>navigator.serviceWorker.register("sw.js").catch(()=>{}))</script>')
head_end = html.index("<title>")
(OUT / "index.html").write_text(html[:head_end] + reg + html[head_end:], encoding="utf-8")
print("web", ver, sum(p.stat().st_size for p in OUT.iterdir()) // 1024, "KB")
