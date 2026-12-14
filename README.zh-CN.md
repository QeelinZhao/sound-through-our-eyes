**关掉声音，你还能看出鼓点落在哪一拍吗？**

声场舞台为听障观众设计。它把音乐里的节奏、音高和声部变化转成可以追踪的动作。鼓点在膜面上激起波纹，人声旋律的高低则画成一条起伏的光带。

[打开舞台](https://qeelinzhao.github.io/sound-through-our-eyes/) · [观看 30 秒实录](https://qeelinzhao.github.io/sound-through-our-eyes/docs/stoe-demo.mp4) · [下载离线包](https://github.com/QeelinZhao/sound-through-our-eyes/releases/latest) · [English](README.md)

**第一次体验**　等内置曲目加载完成，点击播放或按空格键。先看膜面上连续出现的波纹，试着跟着它们打拍子。再打开「图例」，对照画面看看自己认出了哪些乐器。

[画面导览](#你看到的是什么) · [功能](#功能) · [映射依据](#映射依据) · [安全](#安全) · [运行](#运行) · [局限](#局限与已知问题) · [研究计划](#路线图) · [反馈](#反馈)

| | |
|---|---|
| ![银白场景：高潮时的膜面、克拉尼沙粒和身后的轨迹](docs/scene-silver.jpg) | ![水墨场景：同样的物理，画成纸上的水墨](docs/scene-ink.jpg) |
| ![月夜海面场景：月光海面下的膜](docs/scene-nightsea.jpg) | ![声场雕塑：一整首歌凝成的一件物体](docs/sculpture.jpg) |

## 为什么做这个

在音乐会上，鼓手可能被其他乐手挡住，旋律也可能从一件乐器交给另一件。只看舞台，很难一直跟上这些变化。声场舞台想探索一个问题：能不能把这些线索放在同一幅画面里，让观众自己选择跟随哪一个声部？

有些画面来自物理仿真，例如鼓膜怎样振动。另一些是设计选择，例如用高度表达音高。下文的[映射依据](#映射依据)列出了哪些关系已有研究支持，哪些还需要观众验证。

## 你看到的是什么

舞台中央是一张圆膜，像鼓面。声音驱动它的 **52 个振动模态**（圆膜的 Bessel 模态，每一个都是受驱阻尼振子）。舞台身后留下一条轨迹：轨迹的每一条横截面，都是那一刻膜面沿一条直径的真实形状，于是整首歌变成一片可以沿着飞行的地形。

在此之上：

- **克拉尼沙粒** 聚到节线上，也就是膜面不振动的地方。图案显示哪些模态、也就是哪些频率正在发声。
- **光杠杆：** 膜上一面小镜子反射一个光点（Δ = −2L∇u / (1 − |∇u|²)）。频率比简单时画出闭合、规则的图形；音程粗糙时光点抖动。
- **整支乐队是同一件乐器。** 每个乐器族按 Hornbostel–Sachs 分类法得到自己那一族的物理本体：

| 乐器族 | 分轨举例 | 舞台上的本体 | 模型 |
|---|---|---|---|
| 膜鸣乐器 | 鼓组 | 从膜心向外传开的波前 | Ricker 脉冲，1/√r 扩散，阻尼 |
| 膜鸣乐器 | 定音鼓 | 舞台下方鼓腔里一张受空气载荷的鼓皮 | 鼓皮两侧的 Rayleigh 空气载荷、鼓腔空气弹簧；按全曲最强的低音音高调音 |
| 体鸣乐器 | 镲片 | 膜外一圈金属环 | 16 寸 crash 镲建成浅壳，12 模态 Ritz 模型，含平方与三次（von Kármán）耦合 |
| 弦鸣乐器 | 贝斯、吉他、键盘、弦乐 | 横跨膜面的弦，每个半音一根 | 有刚度的弦，fₙ = n·f₁·√(1 + Bn²) |
| 气鸣乐器与人声 | 人声、管乐 | 膜上方一圈环形空气柱 | 闭–开管，fₙ = (2n − 1)·c / 4L（人声 L = 0.17 m） |

## 功能

**音乐来源**
- 13 个场景，每个场景是一个世界，配有确定性合成的专属配乐：银白、水墨、玻璃、琼楼玉宇、月夜海面、霓虹深井、熔炉、引力深空、冰湖极光、沙丘天文台、春日桃花溪、深海珊瑚礁、火树银花。
- 10 首纯音乐节目（抒情钢琴、弦乐室内乐、古筝与竹笛、氛围音乐、巴萨诺瓦、摇摆爵士、器乐嘻哈、器乐放克、纯器乐 House、电影感管弦乐），每首都在最能看清它各声部的场景里演出。
- 导入自己的音乐：单个文件、同一首歌的多条分轨（最多 12 条），或把一个文件自动拆成人声、鼓、贝斯和其他。
- 麦克风现场模式（逐帧因果分析），或录音最长 90 秒后按文件分析。
- **歌词：** `.lrc` 时间歌词（支持逐字时间）；或者只粘贴歌词文字，边听边在每句开口时按空格，自动生成 `.lrc`。歌词可以融入画面：副歌放大，唱完的字碎成细光飞进歌手的人声之线，镜头换景落在句子开始的瞬间。「歌词」和「歌词融入画面」各有独立开关。

**分析（全部在浏览器里完成）**
- 响度（ITU-R BS.1770）、起音（SuperFlux）、动态规划节拍跟踪（Ellis 2007），节拍只在可靠时才启用。
- 由音色自相似得到段落边界（Foote 2000），以及副歌再现检测：某个段落回来时，镜头回到当时的运镜。
- 和弦与调性：24 个大小三和弦模板，用隐马尔可夫模型平滑（Sheh & Ellis 2003），调性用 Krumhansl–Kessler 音级轮廓；显示为膜缘外的 **和弦罗盘**，置信度低时自动变暗。
- 感官粗糙度：频谱峰值按 Plomp–Levelt 曲线计算（Sethares 1993 参数）。
- 人声之线：从立体声中央读出歌手旋律，用次谐波求和加动态规划路径。
- 分轨有两种。**快速：** 谐波/打击乐中值滤波（Fitzgerald 2010），是信号处理，不是训练出来的模型：足以驱动乐器本体，不适合单独听。**高质量分轨（可选）：** 用 WebGPU 在显卡上运行 HTDemucs 模型（Rouard、Massa 与 Défossez 2023）；STFT 和逆变换用 JavaScript 重新实现，四条分轨加回去与原曲的信噪比为 23 dB。之后人声之线从干净的人声分轨里读出。

**无障碍**
- **触感节拍：** 手机随强起音振动，击打越重振得越长（仅安卓）。
- **稳定观看** 减少镜头运动，并跟随系统的“减少动态效果”设置。
- **纯净画面**（H）隐藏界面；“图例”说明当前场景怎样把音乐变成画面。
- **数值页：** 每一帧背后的数字（声学特征、52 个模态、光点采样），以及带证据等级的完整映射表。
- 中英文界面。

**分享（全部在本机渲染和编码）**
- 截图、4K 海报（32 帧叠加）、段落长卷、把整首歌凝成一件物体的“声场雕塑”、15 秒高光（竖屏或横屏，围绕高潮、卡在拍子上），以及整首歌连原曲的 MP4（通过 WebCodecs 编码 H.264 + AAC，MP4 封装器是项目自己写的）。两种视频都可以把歌词一起渲染进去。

**隐私**
- 导入的音乐在本机分析，存在浏览器自己的存储（IndexedDB）里，不会上传。高质量分轨也在本机运行：只有模型本身会从 Hugging Face 下载一次，存在浏览器里。

## 映射依据

每一项视觉都按设计蓝图标一个等级：

- **物理：** 由仿真直接产生
- **A：** 多项实验一致
- **B：** 有实验支持
- **C：** 需要用户实验

| 声音 | 画面 | 等级 | 依据 |
|---|---|---|---|
| 模态振幅 | 膜面高度与图案 | 物理 | 受驱阻尼模态 |
| 节线 | 沙粒聚集处 | 物理 | 克拉尼图形 |
| 起音 | 粒子从膜面振动最强处抛起 | 物理 | 瞬态驱动模态 |
| 音程协和 / 粗糙 | 光点图形闭合或抖动 | 物理 | 光杠杆；Plomp & Levelt 1965 |
| 音高 / 频谱重心 | 轨迹高度（高音在上） | A | Spence 2011 |
| 16 个频带 | 部分场景里各频带的灯光 | A | 按本曲范围归一 |
| 响度 | 前进速度、镜头后拉、亮度 | B | Marks 1987 |
| 律动与流动 | 清晰的波前和节拍拱门，或长线条 | B | 起音包络的周期性 |
| 段落变化 | 轨迹转弯、镜头换边 | C | Foote 2000 新颖度 |
| 情绪（valence / arousal） | 轻微的冷暖偏移、粒子活跃度 | C | Palmer 等 2013；置信度低 |

蓝图里的两条规则贯穿始终：**色相从不表示音高**（这种对应没有证据支持）；所有映射都在 **同一首曲子内部** 归一，因为跨感官对应是相对的。

## 安全

闪烁对可视化系统是真实的风险。渲染层限制整体亮度上升的速度，节拍脉冲用渐变而不是硬切，并避免大面积闪烁。这些措施是逐个效果做的；目前还没有一个按 WCAG 2.3.1 实测闪烁频率的全局限制器，也还没有用光敏检测工具扫描过录屏。见[局限与已知问题](#局限与已知问题)。

## 架构

```mermaid
flowchart LR
  IN["音频输入<br/>场景配乐 · 文件 · 分轨 · 麦克风"] --> AN["分析<br/>audio.js · live.js"]
  IN --> SEP["自动分轨<br/>separate.js · demucs.js"]
  SEP --> TR["乐器本体<br/>tracks.js · sim-worker.js"]
  IN --> VO["人声之线<br/>voice.js"]
  AN --> ST["舞台<br/>stage.js · world.js · band.js"]
  TR --> ST
  VO --> ST
  LY["歌词<br/>lyrics.js"] --> ST
  ST --> OUT["屏幕 · 数值页 · 导出"]
```

| 模块 | 作用 |
|---|---|
| `audio.js` | 整首曲子的离线分析；膜面模态引擎；和弦、调性、粗糙度、节拍、副歌检测 |
| `live.js` | 为麦克风因果地计算同样的特征 |
| `songs.js` | 13 个场景配乐和 10 首节目，按分轨合成；FFT 卷积混响 |
| `tracks.js` | 把每条分轨归到它的乐器族，用分轨自己的信号驱动对应本体 |
| `sim-worker.js` | 在后台线程里积分非线性镲片模型 |
| `separate.js` | 谐波/打击乐分轨 |
| `demucs.js` | 高质量分轨：用 ONNX Runtime Web（WebGPU）运行 HTDemucs，模型缓存在浏览器里 |
| `lyrics.js` | 歌词：解析 `.lrc`、排版、副歌放大，以及飞进人声之线的细光 |
| `voice.js` | 主唱音高线 |
| `scenes.js` | 场景定义和带证据等级的映射表 |
| `stage.js`、`world.js`、`band.js`、`sculpture.js` | 用 three.js（WebGL 2）渲染：膜面、粒子、各个世界、乐器化身、曲终雕塑 |
| `data.js` | 数值页 |
| `export.js` | 海报、长卷、MP4 导出与封装 |
| `lib.js` | “我的曲库”：导入的歌和分析缓存，存在 IndexedDB |
| `sync.js` | 在同一浏览器的标签页之间同步内置曲目 |
| `i18n.js`、`i18n-en.js` | 中文 / 英文 |
| `app.js` | 界面、播放、键盘快捷键 |
| `models.json` | 预先算好的定音鼓（52 个模态）和镲片（12 个模态及耦合张量）模型，由 `stoe-physics/` 里的 Python 物理核心导出 |

没有框架，也没有包管理器。页面就是普通的 ES 模块加 three.js r160。

### 构建流程

| 脚本 | 作用 |
|---|---|
| `build_preview.py` | 把所有模块、`models.json` 和 three.js 打包成一个 HTML 文件（`stoe-preview.html`，约 3.4 MB）。每个模块变成一个改写过导入路径的 blob URL，所以双击就能打开，不需要服务器和网络。同时生成一个固定 16:9 的“画框”版本。 |
| `build_web.py` | 把这个文件做成可安装的网页应用：manifest、service worker（首次打开后可离线）和图标。`python3 build_web.py .` 会写到仓库根目录，GitHub Pages 直接提供。需要 Pillow。 |
| `publish.sh` | 去掉开发钩子，运行两个构建（网站放在根目录），并把离线 ZIP 打包到 `dist/`。 |
| `dev_server.py` | 关闭缓存的小型静态服务器，开发用。 |

## 运行

**免安装：** 从 [Releases](https://github.com/QeelinZhao/sound-through-our-eyes/releases/latest) 下载离线包，解压后用 Chrome、Edge 或 Safari 打开 `Start.html`。浏览器需要支持 WebGL 2 和 Web Audio。联网时从 Google Fonts 加载字体，断网时自动用系统字体。

**从源码运行：**

```bash
python3 dev_server.py 8000 .        # 在浏览器打开 http://localhost:8000/stoe-stage/，按 Ctrl+C 停止服务后再构建
python3 build_preview.py            # 单文件版
sh publish.sh                       # 重新生成根目录的网站和 dist/STOE-offline.zip（pip install pillow）
```

**部署：** 这个仓库本身就是网站：GitHub Pages 直接提供根目录。放到别处时，把 `index.html`、`sw.js`、`manifest.webmanifest` 和图标上传到任何静态网站空间（Netlify、学校服务器）。用 https 打开后可以添加到主屏幕，首次打开后断网也能用。

**快捷键：** 空格 播放/暂停 · ← → 前后 5 秒 · 1–9、0 第 1–10 个场景 · ⇧1–⇧3 第 11–13 个场景 · [ ] 上一个/下一个场景 · F 沿轨迹前行 · H 纯净画面 · V 人声之线 · G 歌词 · P 截图 · ⇧P 4K 海报 · L 我的曲库 · ? 全部快捷键。

## 局限与已知问题

- **验证范围**　C 级映射尚未经过听障观众验证，详见[研究计划](#路线图)。
- **蓝图比现在的实现大。** 设计文档描述的是一套现场音乐会系统（调音台多轨输入、Rust 音频引擎、WebGPU、乐谱跟随、触觉座椅、AR）。现在已经有的是上面描述的浏览器舞台。比如水墨场景，还不是蓝图计划中的 Navier–Stokes 流体墨。
- **快速分轨** 用的是中值滤波，不是训练出来的模型，所以底鼓会漏进贝斯分轨。**高质量分轨** 可以减少这种串音，但需要支持 WebGPU 的浏览器（新版 Chrome 或 Edge）、第一次下载 166 MB，而且页面在前台时，一首 4 分钟的歌约需 2–3 分钟；分轨期间舞台暂停绘制。
- **和弦识别** 只用大小三和弦。七和弦会被归成三和弦，爵士乐的调性估计常常不对；置信度低时罗盘会变暗。
- **现场同步** 仅支持内置曲目。在线演示、自行部署的版本和离线版都只能在同一浏览器的标签页之间同步，无法跨设备使用。
- **触感节拍** 只支持安卓：iPhone 的浏览器没有振动接口。
- **光敏安全** 是逐个效果处理的，没有全局实测限制器，也没有正式扫描（见[安全](#安全)）。
- **长录音：** 副歌检测没有长度上限；测试中一段 30 分钟的导入用了约 300 MB 内存。
- **导出视频** 需要 WebCodecs（`VideoEncoder`），不是所有浏览器都有。
- **镲片模型** 截断到 12 个模态，会夸大非线性频移。

## 路线图

尚未开展听障观众测试。首项研究将检验观众能否从画面中辨认音乐线索。

1. 听障观众用户实验：辨认乐器、独奏者、问答呼应、协和与否；用 SAM 量表打情绪分。以频谱图和音量条作对照。
2. 加全局闪烁限制器，扫描导出的视频。
3. 接入调音台多轨，让每件乐器不经分离直接驱动自己的本体。
4. 音乐会的乐谱跟随（MusicXML，参照 Dixon 2005 的在线 DTW）。
5. 给水墨场景做真正的流体（Stable Fluids，Stam 1999）。
6. 与一支校园乐队做第一次现场演出。

## 反馈

你在哪个场景里看出了节拍？哪一刻最难跟上？欢迎[留下体验反馈](https://github.com/QeelinZhao/sound-through-our-eyes/issues/new?template=feedback.md)，写下场景、时间点和你看到的变化。反馈公开可见，无需提供个人信息。也可以通过下方邮箱私下联系。

## 作者与联系

**Qeelin ZHAO**（[QeelinZhao](https://github.com/QeelinZhao)）负责项目构思、交互设计和视觉设计。

邮箱：[zhao174010@gapps.uwcsea.edu.sg](mailto:zhao174010@gapps.uwcsea.edu.sg)

## 参考文献

- Spence, C. (2011). Crossmodal correspondences: A tutorial review. *Attention, Perception, & Psychophysics*, 73, 971–995.
- Matthews, T., Fong, J., & Mankoff, J. (2005). Visualizing non-speech sounds for the deaf. *ASSETS 2005*.
- Fletcher, N. H., & Rossing, T. D. (1998). *The Physics of Musical Instruments* (2nd ed.). Springer.
- von Hornbostel, E. M., & Sachs, C. (1914). Systematik der Musikinstrumente. *Zeitschrift für Ethnologie*.
- Plomp, R., & Levelt, W. J. M. (1965). Tonal consonance and critical bandwidth. *JASA*, 38, 548–560.
- Sethares, W. A. (1993). Local consonance and the relationship between timbre and scale. *JASA*, 94, 1218–1228.
- Marks, L. E. (1987). On cross-modal similarity: Auditory–visual interactions in speeded discrimination. *JEP: HPP*, 13, 384–394.
- Kitagawa, N., & Ichihara, S. (2002). Hearing visual motion in depth. *Nature*, 416, 172–174.
- Maeda, F., Kanai, R., & Shimojo, S. (2004). Changing pitch induced visual motion illusion. *Current Biology*, 14, R990–R991.
- Evans, K. K., & Treisman, A. (2010). Natural cross-modal mappings between visual and auditory features. *Journal of Vision*, 10(1):6.
- Palmer, S. E., Schloss, K. B., Xu, Z., & Prado-León, L. R. (2013). Music–color associations are mediated by emotion. *PNAS*, 110, 8836–8841.
- Foote, J. (2000). Automatic audio segmentation using a measure of audio novelty. *ICME 2000*.
- Ellis, D. P. W. (2007). Beat tracking by dynamic programming. *Journal of New Music Research*, 36, 51–60.
- Böck, S., & Widmer, G. (2013). Maximum filter vibrato suppression for onset detection. *DAFx-13*.
- Fitzgerald, D. (2010). Harmonic/percussive separation using median filtering. *DAFx-10*.
- Sheh, A., & Ellis, D. P. W. (2003). Chord segmentation and recognition using EM-trained hidden Markov models. *ISMIR 2003*.
- Krumhansl, C. L. (1990). *Cognitive Foundations of Musical Pitch*. Oxford University Press.
- Goto, M. (2006). A chorus section detection method for musical audio signals and its application to a music listening station. *IEEE TASLP*, 14, 1783–1794.
- Dixon, S. (2005). Live tracking of musical performances using on-line time warping. *DAFx-05*.
- Stam, J. (1999). Stable fluids. *SIGGRAPH 99*.
- Rouard, S., Massa, F., & Défossez, A. (2023). Hybrid Transformers for music source separation. *ICASSP 2023*.
- ITU-R BS.1770：节目响度与真峰值电平的测量算法。
- W3C. WCAG 2.2，成功准则 2.3.1：三次闪烁或低于阈值。

## 许可

[MIT](LICENSE)：任何人都可以使用、修改和分享这些代码，只要保留版权声明。

第三方：
- three.js r160，© 2010–2023 three.js authors，MIT 许可，已打包在内；全文见 `THIRD-PARTY-LICENSES.txt`。
- HTDemucs 模型权重（Meta，MIT）、ONNX 版本 [Ghilda/htdemucs-onnx](https://huggingface.co/Ghilda/htdemucs-onnx)（MIT）和 [ONNX Runtime Web](https://onnxruntime.ai)（MIT）：只在使用 高质量分轨时运行时加载，不包含在仓库里。
- 字体：Noto Serif SC、Noto Sans SC、Ma Shan Zheng、JetBrains Mono，来自 Google Fonts（SIL 开源字体许可），运行时加载。
