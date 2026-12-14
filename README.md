# Sound Through Our Eyes · 声场舞台

**在线打开 / Open it:** https://zhao174010-ai.github.io/sound-through-our-eyes/

让听障观众用眼睛“听”音乐的三维声场舞台。音乐驱动一张真实物理的振动膜：鼓声是膜上传开的波前，弦是横跨膜面的琴弦，人声是悬在空中的旋律光带。画面里的每一处起伏都来自声音本身，原始数值都可以在「数值」页查到。

A 3D sound stage that lets deaf and hard-of-hearing audiences see music. The music drives a physically modelled vibrating membrane: drum hits are wavefronts across it, strings span it, and the singer's melody is a line of light above it. Every movement on screen comes from the sound itself, and the raw numbers are on the Data page.

## 功能 / Features

- **13 个场景**，每个都有自己的配乐和镜头语言；10 首纯音乐节目；多个世界串成的旅程模式。
- **用自己的音乐**：导入单曲、多轨分轨、自动分轨（快速信号处理，或可选的 AI 模型 HTDemucs，在本机显卡上运行）、现场麦克风。全部在浏览器里分析，不会上传。
- **人声之线**：歌手的旋律画成空中的光带，高度是音高，粗细是气息。
- **歌词**：导入 .lrc，或粘贴歌词边听边按空格对时；副歌放大，唱完的字飞进人声之线（可单独关闭）。
- **分享**：4K 海报、声场雕塑、段落长卷、整首或 15 秒高光视频（竖屏 / 横屏，可带歌词）。
- **触感节拍**（安卓手机随鼓点振动）、减少镜头运动、光敏安全检查（WCAG 2.3.1）。
- **中文 / English** 界面，可安装到主屏幕，打开过一次后断网也能用。

13 scenes with their own soundtracks and camera language · your own music (single file, stems, automatic or AI stem separation, live microphone), analysed only in the browser · vocal melody line · lyrics (.lrc import or tap-to-time editor) · posters, sculpture, highlight videos · haptic beat, steady view, photosensitivity-checked · Chinese / English · installable and offline-capable.

## 仓库结构 / Layout

| 路径 | 内容 |
|---|---|
| `index.html`, `sw.js`, `manifest.webmanifest`, `icon-*.png` | 网站本身（单文件构建，GitHub Pages 直接提供） / the built site |
| `stoe-stage/` | 三维舞台源代码（Three.js r160，ES 模块） / web stage source |
| `stoe-physics/` | Python 物理核心：圆膜、琴弦、空气柱、镲片等的模态模型，导出 `stoe-stage/models.json` / physics core |
| `vendor_three/` | 打包用的 three.js r160 副本（MIT） |
| `build_preview.py`, `build_web.py` | 构建脚本 / build scripts |

## 本地运行与构建 / Run and build

```bash
cd stoe-stage && python3 -m http.server 8765   # 开发版：打开 http://localhost:8765
```

```bash
python3 build_preview.py && python3 build_web.py .   # 重新生成根目录的网站（需要 Pillow）
```

## 说明 / Notes

- 「现场同步」的跨设备同步依赖 claude.ai 的房间服务；在这个网址上只能同步同一浏览器的多个标签页。
- 「高质量分轨」第一次使用时会从 Hugging Face 下载约 166 MB 的模型并存在浏览器里，需要支持 WebGPU 的浏览器（新版 Chrome / Edge）。

## 致谢 / Credits

- [three.js](https://threejs.org) r160 — MIT（见 `THIRD-PARTY-LICENSES.txt`）
- HTDemucs (Rouard, Massa & Défossez, ICASSP 2023; Meta, MIT) via the ONNX export [Ghilda/htdemucs-onnx](https://huggingface.co/Ghilda/htdemucs-onnx) (MIT), run with [ONNX Runtime Web](https://onnxruntime.ai) (MIT)
- 字体 / Fonts: Noto Serif SC, Noto Sans SC, Ma Shan Zheng, JetBrains Mono (Google Fonts, SIL OFL)
