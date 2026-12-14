#!/bin/sh
# Rebuild everything that is published from the source in stoe-stage/:
#   the site at the repository root (served by GitHub Pages) and the offline package dist/STOE-offline.zip.
# Needs Python 3 and Pillow (pip install pillow).
set -e
cd "$(dirname "$0")"
python3 - <<'PY'
import re
p = 'stoe-stage/app.js'; s = open(p, encoding='utf-8').read()
s = re.sub(r"  window.__st = stage; window.__app = \{[^}]*\};   // DEV HOOK \(remove before publishing\)\n", "", s)
open(p, 'w', encoding='utf-8').write(s); print('dev hook left:', s.count('DEV HOOK'))
PY
python3 build_preview.py | tail -1
python3 build_web.py .
python3 - <<'PY'
import zipfile, os
os.makedirs('dist', exist_ok=True)
with zipfile.ZipFile('dist/STOE-offline.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    z.write('stoe-preview.html', 'Sound-Through-Our-Eyes/Start.html')
    z.write('THIRD-PARTY-LICENSES.txt', 'Sound-Through-Our-Eyes/THIRD-PARTY-LICENSES.txt')
    z.write('docs/使用说明.txt', 'Sound-Through-Our-Eyes/使用说明.txt')
    if os.path.exists('LICENSE'): z.write('LICENSE', 'Sound-Through-Our-Eyes/LICENSE.txt')
print('zip', os.path.getsize('dist/STOE-offline.zip'))
PY
