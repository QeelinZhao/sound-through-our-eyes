"""Build a single-file preview of the STOE stage: stoe-preview.html.

The file opens by double-click (file://) or from any static host, with no account and no server.
All page modules and the instrument models are embedded; each module becomes a blob URL with its
relative imports rewritten, so the code runs exactly as in the published version. three.js r160 and the
add-ons the stage uses are embedded too (vendor_three/, MIT licence kept), so it runs fully offline; only
the web fonts come from the network, with system fonts as the fallback.

Re-run after every change:  python3 build_preview.py
"""
from __future__ import annotations

import datetime
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "stoe-stage"
OUT = ROOT / "stoe-preview.html"
VENDOR = ROOT / "vendor_three"
# three.js and its add-ons, dependencies first: key = the import path our modules use after 'three/addons/'
VORDER = [("three", "build/three.module.js"), ("postprocessing/Pass.js", "jsm/postprocessing/Pass.js"),
          ("shaders/CopyShader.js", "jsm/shaders/CopyShader.js"), ("shaders/LuminosityHighPassShader.js", "jsm/shaders/LuminosityHighPassShader.js"),
          ("postprocessing/MaskPass.js", "jsm/postprocessing/MaskPass.js"), ("postprocessing/ShaderPass.js", "jsm/postprocessing/ShaderPass.js"),
          ("postprocessing/RenderPass.js", "jsm/postprocessing/RenderPass.js"), ("postprocessing/EffectComposer.js", "jsm/postprocessing/EffectComposer.js"),
          ("postprocessing/UnrealBloomPass.js", "jsm/postprocessing/UnrealBloomPass.js"), ("controls/OrbitControls.js", "jsm/controls/OrbitControls.js")]
ORDER = ["i18n-en.js", "i18n.js", "audio.js", "live.js", "sim-worker.js", "songs.js", "scenes.js", "tracks.js", "band.js", "world.js", "sculpture.js", "stage.js", "data.js", "voice.js", "export.js", "lib.js", "sync.js", "separate.js", "lyrics.js", "demucs.js", "app.js"]

LOADER = """
<script type="module">
// single-file preview: turn the embedded modules into blob URLs (dependencies first) and start the app
const B = JSON.parse(document.getElementById('stoe-bundle').textContent);
const mk = (src, type = 'text/javascript') => URL.createObjectURL(new Blob([src], { type }));
const urls = { 'models.json': mk(B.models, 'application/json') }, V = {};
// three.js first: its add-ons import 'three' and each other by relative path
for (const [key, src0] of B.vendor) {
  const dir = key.includes('/') ? key.slice(0, key.lastIndexOf('/') + 1) : '';
  const src = src0.replace(/from '(three|\\.\\.?\\/[\\w\\/.-]+)'/g, (m, f) => {
    if (f === 'three') return `from '${V.three}'`;
    const parts = (dir + f).split('/'), out = []; for (const q of parts) { if (q === '.' || q === '') continue; if (q === '..') out.pop(); else out.push(q); }
    return `from '${V[out.join('/')]}'`; });
  V[key] = mk(src);
}
for (const name of B.order) {
  let src = B.files[name].replace(/from 'three'/g, `from '${V.three}'`).replace(/from 'three\\/addons\\/([\\w\\/.-]+)'/g, (m, f) => `from '${V[f]}'`);
  src = src.replace(/from '\\.\\/([\\w-]+\\.js)'/g, (m, f) => `from '${urls[f]}'`);
  src = src.replace("fetch('./models.json')", `fetch('${urls['models.json']}')`)
           .replace("new URL('./sim-worker.js', import.meta.url)", `'${urls['sim-worker.js'] || ''}'`);
  urls[name] = mk(src);
}
import(urls['app.js']).catch(err => { const s = document.getElementById('loadStep'); if (s) s.textContent = `出错：${err.message}`; console.error(err); });
</script>"""


def main() -> None:
    html = (SRC / "index.html").read_text(encoding="utf-8")
    files = {name: (SRC / name).read_text(encoding="utf-8") for name in ORDER}
    for name, src in files.items():           # every relative import must point at a bundled module
        for dep in re.findall(r"from '\./([\w-]+\.js)'", src):
            assert dep in files and ORDER.index(dep) < ORDER.index(name), (name, dep)
    vendor = [[k, (VENDOR / f).read_text(encoding="utf-8")] for k, f in VORDER]
    for k, src in vendor:                      # every three import must resolve inside the bundle
        for dep in re.findall(r"from '(three/addons/[\w/.-]+)'", src): raise AssertionError((k, dep))
    for name, src in files.items():
        for dep in re.findall(r"from 'three/addons/([\w/.-]+)'", src): assert dep in dict(VORDER), (name, dep)
    bundle = {"order": ORDER, "files": files, "vendor": vendor, "models": (SRC / "models.json").read_text(encoding="utf-8")}
    payload = json.dumps(bundle, ensure_ascii=False).replace("</", "<\\/")   # never closes the script tag early
    stamp = datetime.date.today().isoformat()
    html = html.replace('<script type="module" src="app.js"></script>',
                        f'<script type="application/json" id="stoe-bundle">{payload}</script>{LOADER}')
    assert 'id="stoe-bundle"' in html, "app.js script tag not found in index.html"
    html = re.sub(r'<script type="importmap">.*?</script>', '', html, flags=re.S)   # nothing to fetch: three.js is in the bundle
    html = html.replace('<div class="eyebrow">STOE · 声场舞台</div>', f'<div class="eyebrow">STOE · 声场舞台 · 预览版 {stamp}</div>', 1)
    head = ('<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">')
    OUT.write_text(head + html.replace("<title>", "<title>", 1) + "\n</html>\n", encoding="utf-8")
    print(f"wrote {OUT.name}: {OUT.stat().st_size / 1024:.0f} KB")
    # frame edition: the same page with the stage as a fixed 16:9 picture (at most 1280×720), as on the website
    frame = ROOT / "stoe-preview-frame.html"
    fhead = head + "<script>document.documentElement.classList.add('frame')</script>"
    fhtml = html.replace(f'预览版 {stamp}', f'预览版 · 画框 {stamp}', 1)
    frame.write_text(fhead + fhtml + "\n</html>\n", encoding="utf-8")
    print(f"wrote {frame.name}: {frame.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
