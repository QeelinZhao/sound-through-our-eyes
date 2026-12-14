// STOE · data page: the numbers behind every frame of the stage.
import { MAPPING } from './scenes.js';
import { MEMBRANE, characterName, PITCH_NAMES, chordName } from './audio.js';
import { noteName, bodyState } from './tracks.js';
import { tr } from './i18n.js';

const PAGE = 25;
const f2 = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const fe = (v, d = 3) => (Number.isFinite(v) ? (v === 0 ? '0' : Math.abs(v) >= 0.001 && Math.abs(v) < 1e5 ? v.toFixed(d + 1) : v.toExponential(d)) : '—');
const fmtT = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;

export class DataView {
  constructor(root, api) { this.root = root; this.api = api; this.frame = 0; this.follow = true; this.featPage = null; this.laserStart = null; this.sortBy = 'f'; }

  setAnalysis(A, scene, name) { this.A = A; this.scene = scene; this.name = name; this.build(); }
  setScene(scene) { this.scene = scene; const el = this.root.querySelector('#mapScene'); if (el) el.textContent = scene.name; this.renderMapping(); }

  build() {
    const A = this.A, M = A.modal, P = MEMBRANE;
    const L = M.laser; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, u0 = Infinity, u1 = -Infinity;
    for (let i = 0; i < L.screenX.length; i++) { const x = L.screenX[i], y = L.screenY[i], u = L.uMirror[i];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (u < u0) u0 = u; if (u > u1) u1 = u; }
    this.laserBox = { w: x1 - x0, h: y1 - y0, upp: (u1 - u0) * 1000 };
    this.root.innerHTML = `
<div class="dwrap">
  <header class="dhead">
    <div><div class="eyebrow">STOE / 声场数值</div><h1>声场数值</h1>
      <p>舞台上每一帧画面背后的原始数据：声学特征、52 个膜面模态，以及镜面光点。当前曲目：<b>${esc(this.name)}</b></p></div>
    <nav class="dnav" aria-label="页面"><a href="#stage">舞台</a><a href="#data" aria-current="page">数值</a></nav>
  </header>
  <nav class="subnav" aria-label="本页目录">
    <a href="#data" data-jump="sec-overview">概况</a><a href="#data" data-jump="sec-now">当前帧</a><a href="#data" data-jump="sec-modes">各模态</a>${A.tracks ? '<a href="#data" data-jump="sec-tracks">乐队分轨</a>' : '<a href="#data" data-jump="sec-instr">乐器本体</a>'}
    <a href="#data" data-jump="sec-frames">逐帧特征</a><a href="#data" data-jump="sec-laser">光点采样</a><a href="#data" data-jump="sec-map">映射表</a><a href="#data" data-jump="sec-notes">模型说明</a>
  </nav>

  <section class="card" id="sec-overview"><h2>概况</h2>
    <p class="desc">整首曲子一次性分析得到。响度、亮度等都按本曲自身范围归一，因为跨感官对应是相对的。</p>
    <div class="stats">
      ${stat('时长', `${f2(A.duration, 2)} s`)}${stat('采样率 / 模态积分率', `${A.sr} / ${M.rate} Hz`)}${stat('分析帧率 · 帧数', `${A.fps} fps · ${A.nFrames}`)}
      ${A.beatSource === 'score' ? stat('速度（乐谱）· 估计 · 节拍可信度', `${f2(A.tempo, 1)} · ${f2(A.tempoEst, 1)} BPM · ${f2(A.beatConfidence, 2)}${A.beatReliable ? '' : '（不启用）'}`) : stat('估计速度 · 节拍可信度', `${f2(A.tempo, 1)} BPM · ${f2(A.beatConfidence, 2)}${A.beatReliable ? '' : '（不启用）'}`)}${stat('起音数', A.onsets.length)}${stat('段落数', A.sections.length)}${stat('音乐性格（全曲）', `${characterName(A.character)} · 律动度 ${f2(A.character, 2)}`)}
      ${stat('膜基频 f₀₁', `${P.f01.toFixed(1)} Hz`)}${stat('模态分支数', M.K)}${stat('膜面最大位移（上界）', `${f2(M.dispMax * 1000, 4)} mm`)}
      ${stat('光斑宽 × 高', `${f2(this.laserBox.w, 3)} × ${f2(this.laserBox.h, 3)} mm`)}${stat('镜子处膜高峰峰值', `${f2(this.laserBox.upp, 4)} mm`)}${stat('驱动标定', `${P.pascalPerFullScale} Pa / 满幅`)}
    </div>
  </section>

  <section class="card" id="sec-now"><h2>当前帧</h2>
    <p class="desc">拖动选择时间，或勾选“跟随播放”让本页跟着舞台走。曲线：响度、亮度、谱通量（起音）、新颖度（段落）。</p>
    <div class="timebar">
      <button class="dbtn" type="button" id="dPlay">播放 / 暂停</button>
      <input type="range" id="dSlider" min="0" max="${A.nFrames - 1}" step="1" value="0" aria-label="选择帧">
      <span class="mono" id="dTime">—</span>
      <label style="font-size:13px;display:flex;gap:6px;align-items:center"><input type="checkbox" id="dFollow" checked> 跟随播放</label>
    </div>
    <canvas class="chart" id="dChart" aria-label="特征曲线"></canvas>
    <div class="legendrow"><span><i style="background:var(--d-fg)"></i>响度</span><span><i style="background:var(--d-accent)"></i>亮度（频谱重心）</span><span><i style="background:var(--d-warn)"></i>谱通量</span><span><i style="background:var(--d-fg3)"></i>新颖度</span><span>虚线：段落边界</span></div>
    <div class="grid2" style="margin-top:14px">
      <div><h3 style="font-size:14px;margin:0 0 6px">声学特征</h3><div class="kv" id="dKV"></div></div>
      <div><h3 style="font-size:14px;margin:0 0 6px">光弦（该帧前 70 ms 的光点轨迹）</h3><canvas class="laserplot" id="dLaser"></canvas></div>
    </div>
  </section>

  <section class="card" id="sec-modes"><h2>各模态 · 当前帧</h2>
    <p class="desc">每行是一个模态分支。振幅为该帧内的峰值模态位移（膜面上最大处），帧末位移为该帧最后一刻镜子处的瞬时贡献，能量为 ½(q̇² + ω²q²) 的帧内平均。高亮：能量最大的 5 个。</p>
    <div class="pager"><span>排序</span><button type="button" class="dbtn" data-sort="f">按频率</button><button type="button" class="dbtn" data-sort="e">按能量</button>
      <button type="button" class="dbtn" id="copyModes">复制本帧 CSV</button></div>
    <div class="tbl" style="margin-top:8px"><table><thead><tr><th>模态 (m, n)</th><th>分支</th><th>固有频率 (Hz)</th><th>f / f₀₁</th><th>阻尼 γ (1/s)</th><th>参与因子 κ</th>
      <th>振幅 (μm)</th><th>镜子处帧末位移 (μm)</th><th>能量 (nJ)</th><th>能量占比</th></tr></thead><tbody id="dModes"></tbody></table></div>
  </section>

  <section class="card" id="sec-tracks" ${A.tracks ? '' : 'hidden'}><h2>乐队分轨 · 当前帧</h2>
    <p class="desc">整支乐队在舞台上是同一件乐器：中央舞台膜由整首混音驱动，每条分轨按乐器族（Hornbostel–Sachs 编号）驱动这件乐器的一个部分——鼓的击打成为膜面上的波前，镲是膜外的金属环，定音鼓在膜下，弦横跨膜面，人声与管乐是膜上方的气环。弦列：每个半音一根有刚度的弦，fₙ = n·f₁·√(1 + Bn²)，在 0.13 弦长处受力；空气柱：一端闭一端开，fₙ = (2n − 1)·c / 4L，声源在闭端；鼓：贝塞尔圆膜，调到分轨最强的低音。弦列与空气柱的振幅按共振增益归一（q·ω²/Q），即正好落在共振上时等于驱动的等效声压，使高低音弦可以直接比较。响度按每条分轨自己的 99% 分位往下 40 dB 归一；能量份额是这一帧各分轨能量之比。</p>
    <div class="tbl"><table><thead><tr><th>分轨</th><th>角色</th><th>乐器族</th><th>物理本体</th><th>模态数</th><th>调音 / 基频</th><th>声像</th><th>响度</th><th>能量份额</th><th>起音数</th><th>此刻</th></tr></thead><tbody id="dTracks"></tbody></table></div>
    <div class="pager" style="margin-top:14px"><label>细看 <select id="dTrackSel" class="dbtn">${(A.tracks || []).map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join('')}</select></label>
      <button type="button" class="dbtn" id="copyTracks">复制全部分轨逐帧 CSV</button></div>
    <div class="kv" id="dTrackKV" style="margin-top:8px"></div>
    <div class="tbl" style="margin-top:8px"><table><thead id="dTrackHead"></thead><tbody id="dTrackRows"></tbody></table></div>
  </section>

  <section class="card" id="sec-instr"><h2>乐器本体 · 当前帧</h2>
    <p class="desc">两件乐器的模型由 Python 物理核心计算后导出，浏览器只积分它们的模态方程。定音鼓：鼓皮两侧空气载荷（附加质量与辐射）加鼓腔空气弹簧，由低频段驱动，并调到全曲最强的低音音高。镲片：16 寸 crash 的浅壳模型（拱面、钟顶、由厚到薄），Marguerre / von Kármán 非线性，由高频段检测到的击打敲响；网页用 12 个模态，非线性频移比收敛结果偏大。</p>
    <div class="grid2">
      <div><h3 style="font-size:14px;margin:0 0 6px">定音鼓</h3><div class="kv" id="dTimpKV"></div>
        <div class="tbl" style="margin-top:8px"><table><thead><tr><th>模态</th><th>频率 (Hz)</th><th>f / f₁₁</th><th>真空中 (Hz)</th><th>Q</th><th>能量占比</th></tr></thead><tbody id="dTimp"></tbody></table></div></div>
      <div><h3 style="font-size:14px;margin:0 0 6px">镲片</h3><div class="kv" id="dCymKV"></div>
        <div class="tbl" style="margin-top:8px"><table><thead><tr><th>模态</th><th>频率 (Hz)</th><th>λ</th><th>Q</th><th>能量占比</th></tr></thead><tbody id="dCym"></tbody></table></div></div>
    </div>
  </section>

  <section class="card" id="sec-frames"><h2>逐帧特征</h2>
    <p class="desc">每帧 1/${A.fps} 秒。响度、低中高频与亮度已按本曲归一到 0–1；RMS 为相对满幅的 dB。唤醒度和效价是低置信度估计。</p>
    <div class="tbl"><table><thead><tr><th>帧</th><th>时间</th><th>RMS (dB)</th><th>响度</th><th>重心 (Hz)</th><th>带宽 (Hz)</th><th>平坦度</th><th>谱通量</th><th>起音</th><th>声像</th>
      <th>低</th><th>中</th><th>高</th><th>音高估计 (Hz)</th><th>新颖度</th><th>律动度</th><th>唤醒</th><th>效价</th></tr></thead><tbody id="dFrames"></tbody></table></div>
    <div class="pager"><button type="button" id="fPrev">上一页</button><button type="button" id="fNext">下一页</button><span id="fInfo"></span>
      <label>跳到帧 <input type="number" id="fJump" min="0" max="${A.nFrames - 1}"></label><button type="button" id="fGo">跳转</button><button type="button" id="fNow">当前帧</button>
      <button type="button" class="dbtn" id="copyFrames">复制全部 CSV</button></div>
  </section>

  <section class="card" id="sec-laser"><h2>光点采样</h2>
    <p class="desc">镜子贴在 r/R = ${MEMBRANE.mirror.r}、方位 ${MEMBRANE.mirror.thetaDeg}°，屏幕距离 ${MEMBRANE.screenL} m。以模态积分率 ${M.rate} Hz 记录；坐标原点为静止光斑。屏幕坐标用精确反射公式 −2(L−u)∇u / (1−|∇u|²)。</p>
    <div class="tbl"><table><thead><tr><th>编号</th><th>时间 (ms)</th><th>膜高 (μm)</th><th>坡度 X</th><th>坡度 Y</th><th>屏幕 X (mm)</th><th>屏幕 Y (mm)</th></tr></thead><tbody id="dLaserRows"></tbody></table></div>
    <div class="pager"><button type="button" id="lPrev">上一页</button><button type="button" id="lNext">下一页</button><span id="lInfo"></span>
      <label>跳到编号 <input type="number" id="lJump" min="1" max="${L.screenX.length}"></label><button type="button" id="lGo">跳转</button><button type="button" id="lNow">当前帧</button>
      <button type="button" class="dbtn" id="copyLaser">复制当前一秒 CSV</button></div>
  </section>

  <section class="card" id="sec-map"><h2>映射表 · <span id="mapScene">${esc(this.scene.name)}</span></h2>
    <p class="desc">所有场景共用同一套驱动逻辑，区别只在材质、光影与色彩。证据等级：物理 = 由仿真直接产生；物理（示意）= 遵循真实物理规律、但参数为了看得清而调整；A/B = 有跨感官实验支持；C = 需用户实验确定；舞美 = 不携带声音信息，只是场景的造型与出场方式。画面会把视线引向膜面：离膜面越远，色彩越收敛一些，击打时更明显——物理是主体，场景是语境。</p>
    <div class="tbl"><table><thead><tr><th>声音</th><th>如何得到</th><th>画面</th><th>等级</th></tr></thead><tbody id="dMap"></tbody></table></div>
  </section>

  <section class="card" id="sec-notes"><h2>模型说明</h2>
    <details class="notes" open><summary>假设与坐标</summary>
      <ul>
        <li>舞台膜：理想圆膜，半径 ${MEMBRANE.R} m，面密度 ${MEMBRANE.sigma} kg/m²，张力按 f₀₁ = ${MEMBRANE.f01} Hz 设定，Q = ${MEMBRANE.Q}。边缘固定。</li>
        <li>驱动：整首混音（单声道）换算成声压，以偏心高斯压力斑（中心 x = ${MEMBRANE.drive.x}R，宽 ${MEMBRANE.drive.width}R）作用在膜上；参与因子 κ = ∫ w φ dA。偏心是为了让非轴对称模态也能被激发。</li>
        <li>积分：每个模态是受驱阻尼振子，按输入在采样点之间线性变化精确离散（矩阵指数），与 Python 物理核心同一方法。音频先由浏览器带限重采样到 ${MEMBRANE.modalRate} Hz。</li>
        <li>画面里的膜面起伏用每帧的模态振幅；振荡必须放慢人眼才看得见，放慢的程度跟着音乐走：流动的段落基频每秒约 0.3 次，律动的段落按本曲速度每两拍一次（快歌动得快），模态之间的频率比始终不变。响亮时膜面起伏更大、整体更亮，安静时沉入暗处（亮度有上升速率限制）。</li>
        <li>场景各有自己的语法：视角（水墨是横向长卷、琼楼玉宇在云海上环绕运镜、月夜海面是开阔海面、玻璃从层间低处穿行）、粒子物理（墨滴下坠、金箔飘落、玻璃的光上升、月夜海面只溅浪花少拉线）和冲击效果（击打时从膜心扩散的屏幕冲击波、玻璃的分色、高潮时向舞台收拢的速度感、银白与琼楼玉宇的胶片颗粒、水墨的纸纹、镜头轻震与推近）。冲击效果不提高整体亮度，开启「稳定观看」时大幅减弱。</li>
        <li>沙粒：振幅越大跳得越远（扩散系数 ∝ v³），按 Itô 随机游走自然聚到节线，与物理核心一致；画面中的时间尺度按视觉调过。</li>
        <li>轨迹：前进速度随响度、高度随频谱重心（音高只在可靠的帧参与）、在段落边界转弯；镜头在段落边界换边并从膜面之间穿过。</li>
        <li>粒子与线：所有粒子共用一个运动函数，位置由轨迹上烘焙好的膜面场决定；线不是独立绘制的，而是每颗粒子最近 1–3 秒的路径，宽度按透视远近变化并在尾端收细。</li>
        <li>乐队多轨：混音（各分轨之和）驱动中央舞台膜，每条分轨驱动它自己乐器族的本体；所有本体用同一个力的标度（按混音峰值换算），所以安静的分轨本体动得少。分轨角色按文件名猜测，可在导入时改；声像按左右声道能量差测量，也可手动调整。</li>
        <li>镲片积分：Strang 分裂——线性模态精确传播，非线性力作半步冲量，每步一次张量收缩；在击打后的前 0.7 秒与 8 倍细步长的结果相差 0.7%。几倍板厚的振幅下镲片模型是混沌的：10⁻⁹ 的扰动约 3 秒放大到 10%（与步长无关），所以超过几秒的逐帧轨迹只是一种实现，可比较的是包络和高阶模态能量占比这样的统计量——真实的镲片也是如此。</li>
        <li>律动度：每 0.25 秒在 6 秒窗口里计算起音包络去均值后的归一化自相关在 0.33–1.0 秒（60–180 BPM）滞后上的峰值，再结合起音密度和谱通量，得到 0–1 的值（≥ 0.58 记为律动，≤ 0.34 记为流动）。它决定膜面波前的高度、节拍拱门的亮度、粒子成簇爆发还是连续流动、线条长短和镜头滑行的快慢。</li>
        <li>膜面波前：每次击打从膜心发出一圈 Ricker 脉冲。它和模态用同一个视觉时钟：波速 c 与基频的关系是 c/R = 2π f₀₁/α₀₁，所以每个基频周期前进 2π/2.405 ≈ 2.6 个半径，快歌的波跑得快；到达固定的边缘（位移为零）时反相反射、向内折回；每个周期按 e^(−π/Q) 衰减（Q = 4），并按二维波 1/√r 扩散。它叠加在模态场上，所以也被刻进身后的场、扫动沙粒、带动横跨膜面的弦。</li>
        <li>节线：膜面上画出此刻最强泛音的节线——Jₘ(αr/R) 的零点处的同心圆和角向因子为零处的 m 条直径。（基频 (0,1) 只有边缘一条节线，所以不参与挑选。）克拉尼沙粒聚集的正是这些线。</li>
        <li>粒子：离开膜面的粒子按线性（斯托克斯）阻力加重力的精确解运动：x(t) = x₀ + (v₀ − v_T)(1 − e^(−ct))/c + v_T t，终端速度 v_T = g/c；湍流扰动按 √t 增长（布朗运动）；琼楼玉宇的金箔下落时会侧滑飘摆。孔明灯：灯内热空气的浮力减去纸的重量，对抗二次方空气阻力，被随高度增强的风带走；灯油烧完后浮力按 e^(−t/5 s) 消失，灯冷却下沉；每次重击的气压脉冲按 1/r 把附近的灯向外推。灯纸被灯内火焰按 1/d² 照亮，所以灯的下部最亮、顶部较暗，竹篾挡出暗条。</li>
        <li>曝光：模仿人眼的适应——每隔几帧取色调映射前的画面对数平均亮度，与最近约 12 秒的平均相比，过亮时约 0.6 秒内收暗，过暗时约 2 秒内回亮，只补偿一半，使响亮仍比安静更亮。镜头按临界阻尼弹簧运动，起止都没有顿挫；贴近镜头的曲面会淡出，不会糊满画面。</li>
        <li>段落：用 16 频带音色的自相似新颖度（Foote）找出段落边界；每段按平均响度在本曲各段之间的相对位置命名（开场、展开、高潮、静处、尾声）并决定色调（越响越暖越浓）。边界处膜面发出一圈固定深度的宽波，镜头抬升、倾斜着穿过段落之门。</li>
        <li>律动度还要看起音有多「打击」：起音处电平比之前高出多少 dB。鼓的击打跳得很高，连贯的琶音或拉奏即使很规整也几乎不跳，所以夜曲、古筝曲会被判为流动，电子脉冲判为律动。</li>
        <li>场景世界：16 个频带（40 Hz–16 kHz 对数分布）各按本曲自身 5–98% 范围归一，逐帧驱动银白的均衡器光环、玻璃水晶的闪光；夜海涌浪的高度跟随平滑后的低频能量（深水波色散 ω = √(gk)，为了看得清而放慢）；琼楼玉宇每座楼的窗光对应一个频带。景物都放在与整条路线保持安全距离的位置，镜头不会穿进山体或柱子。</li>
        <li>沙粒跳动：只有膜面加速度超过重力（Γ = a/g > 1）的地方沙粒才离开膜面，飞出高度 ∝ (v² − v_th²)/2g 的抛物线再落下，每秒数次；节线上的沙粒静止不动。所以安静时沙粒伏在膜上，高潮时振动最强处的沙粒成片跳起。</li>
        <li>弦的驻波节点：每根正在响的弦上，用亮点标出其最强泛音 n 的节点（弦长的 j/n 处），那里的驻波始终不动。</li>
        <li>夜海：舞台本身是一盏光源，它在海面上的碎光路和月光一样，来自恰好把光反射进眼睛的浪面小斜面，随响度变亮。</li>
        <li>材质：琼楼玉宇的膜面是金镶白玉——玉里的云絮在三个深度上随视角错动（视差），所以看起来是能看进去一点的半透明石头；光在玉里散射，明暗交界柔和，边缘透出灯火的暖光；抛光面按菲涅耳（n ≈ 1.62）反射月光；节线上是凸起的金箔（每片金箔略有倾斜，随视角闪烁），膜面振幅的等高线以细金线描出，边缘一圈双金线与云纹。月夜海面的海是约九万个光点，每个点随同一组深水波起伏，只有当它的小面恰好把月光或舞台的光反射进眼睛、或浪尖破碎成白沫时才亮。</li>
        <li>银白科技风的膜面像车床加工的金属：同心细纹给出沿半径方向的各向异性高光；膜面上刻着测量刻度盘（120 条细刻度、24 条主刻度、量程虚线圈和十字准线），振动场的等高线分粗细两层。下方的光网格加了近处 1 m 细格、每 20 m 交点的十字标记、15° 极坐标辐条和量程环上的刻度；每次鼓击的光环从击打发生的位置以声速向外扩散。</li>
        <li>冲击：每个起音按强度进入一个约 0.12 s 衰减的"击打包络"。强击时镜头瞬间推近再呼吸回来，舞台向镜头射出光束（从舞台中心向外的径向散射），画面对比收紧、四角压暗、冲击波折射更强，抛出的粒子更多；高潮段落光束持续存在，强光点在镜头里横向拉出电影镜头的光条。整体亮度不因击打而升高（光敏安全），水墨场景不加光束，而是让强击像一滴墨落在纸上：冲击瞬间铺开，随后按扩散规律 r ∝ √t 继续洇开，墨被带到边缘、干后边缘更深（咖啡环效应），四周甩出小墨点；墨迹留在击打发生的位置，随着变干逐渐变浅。真实歌曲的节拍网格常不可靠，此时膜面的鼓动直接跟随击打包络。</li>
        <li>落地：被抛出的粒子落回舞台平面时，先用二分法求出接触时刻，法向速度按场景的恢复系数 e 反弹、切向保留 70%（摩擦），第二次接触后静止：银白 e = 0.55、玻璃 0.6 会弹跳，琼楼玉宇的金箔 0.15 几乎不弹，水墨的墨滴和月夜海面的浪花 e = 0（墨渗进纸、水花落回水面）。</li>
        <li>镲片外环与定音鼓皮：每个波瓣按位移的正负明暗不同，节线（运动区域里位移为零处）发亮，可以直接看到镲片的振型。</li>
        <li>落地的能量：粒子撞上舞台时损失的动能 ½(1 − e²)v_n² 化作一闪；不反弹的墨滴落在纸上后像扩散的墨迹一样晕开，半径按 √t 增大、颜色随之变淡。</li>
        <li>光与材质：膜面的法线由场本身的梯度算出（模态径向函数的导数、角向的 m·cos mθ、波前 Ricker 脉冲的导数），所以整张膜是连续光滑的曲面，不是一块块平面拼出来的。高光不再是画上去的亮点：漆面、金属、玻璃和水都按菲涅耳反射（漆和玻璃 n ≈ 1.5，水 n ≈ 1.33）映出场景里真实的光源——大面柔光、背后的条形轮廓光和地平线的余光。银白的黑玻璃地面、月夜海面会把整个场景实时倒映出来（镜像相机 + 斜裁剪面），倒影随表面起伏和磨损而模糊、扭曲。月夜海面是连续的水面：深水波上叠加短风浪，月光在无数小波面上形成碎银般的光路。玻璃场景地面上的焦散是光穿过起伏玻璃后汇聚成的亮线，三种颜色折射略有不同，所以亮线边缘带一点彩虹。画面最后经过镜头：边缘有轻微的横向色差和 cos⁴ 渐暗，并做 1 级抖动，暗部渐变不会出现色阶。</li>
        <li>空气中的声：每个起音都从舞台发出一圈声波，在舞台平面上向外扩散。空气传声比鼓皮传波快约 343 / 25.5 ≈ 13.5 倍，所以在同一个视觉时钟下，声圈比膜面波前快 13.5 倍；振幅按球面扩散 1/r 减弱。银白场景里光网格上的光环和光柱也按同一个声速传播。</li>
        <li>音乐只在本机浏览器里分析，文件不会上传。</li>
        <li>安全：整体亮度有上升速率限制，没有全屏闪烁；起音只在局部释放粒子。系统设置“减少动态效果”时自动降低镜头运动。</li>
        <li>情绪估计（调式相关 + 响度 + 起音密度）置信度低，只用于场景内冷暖色的轻微偏移。</li>
      </ul></details>
  </section>
</div>`;
    const $ = s => this.root.querySelector(s);
    $('#dSlider').addEventListener('input', e => { this.follow = false; $('#dFollow').checked = false; this.setFrame(Number(e.target.value), true); });
    $('#dFollow').addEventListener('change', e => { this.follow = e.target.checked; });
    $('#dPlay').addEventListener('click', () => { if (!this.api.isPlaying()) this.api.seek(this.frame / this.A.fps); this.follow = true; $('#dFollow').checked = true; this.api.togglePlay(); });
    this.root.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => { this.sortBy = b.dataset.sort; this.renderModes(); }));
    this.root.querySelectorAll('[data-jump]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); this.root.querySelector('#' + a.dataset.jump).scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
    $('#fPrev').addEventListener('click', () => { this.featPage = Math.max(0, this.curFeatPage() - PAGE); this.renderFrames(); });
    $('#fNext').addEventListener('click', () => { this.featPage = Math.min(this.A.nFrames - 1, this.curFeatPage() + PAGE); this.renderFrames(); });
    $('#fGo').addEventListener('click', () => { const v = Number($('#fJump').value); if (Number.isFinite(v)) { this.featPage = Math.max(0, Math.min(this.A.nFrames - 1, Math.floor(v))); this.renderFrames(); } });
    $('#fNow').addEventListener('click', () => { this.featPage = null; this.renderFrames(); });
    const Ln = L.screenX.length;
    $('#lPrev').addEventListener('click', () => { this.laserStart = Math.max(0, this.curLaserStart() - PAGE); this.renderLaserRows(); });
    $('#lNext').addEventListener('click', () => { this.laserStart = Math.min(Ln - 1, this.curLaserStart() + PAGE); this.renderLaserRows(); });
    $('#lGo').addEventListener('click', () => { const v = Number($('#lJump').value); if (Number.isFinite(v)) { this.laserStart = Math.max(0, Math.min(Ln - 1, Math.floor(v) - 1)); this.renderLaserRows(); } });
    $('#lNow').addEventListener('click', () => { this.laserStart = null; this.renderLaserRows(); });
    if (A.tracks) { this.trackSel = 0; $('#dTrackSel').addEventListener('change', e => { this.trackSel = Number(e.target.value); this.renderTracks(); });
      $('#copyTracks').addEventListener('click', () => this.copy(this.tracksCSV(), '全部分轨逐帧')); }
    $('#copyModes').addEventListener('click', () => this.copy(this.modesCSV(), '本帧模态'));
    $('#copyFrames').addEventListener('click', () => this.copy(this.framesCSV(), '全部逐帧特征'));
    $('#copyLaser').addEventListener('click', () => this.copy(this.laserCSV(), '当前一秒光点'));
    this.renderMapping();
    this.setFrame(Math.round(this.api.getTime() * A.fps), false);
  }

  curFeatPage() { return this.featPage ?? Math.max(0, this.frame - 2); }
  curLaserStart() { return this.laserStart ?? Math.max(0, Math.floor(this.frame / this.A.fps * this.A.modal.rate)); }

  refresh(t) { if (this.A) this.setFrame(Math.round(t * this.A.fps), true); }
  tick(t) { if (this.A && this.follow) { const f = Math.round(t * this.A.fps); if (f !== this.frame) this.setFrame(f, true); } }

  setFrame(f, partial) {
    const A = this.A; this.frame = Math.max(0, Math.min(A.nFrames - 1, f));
    const q = s => this.root.querySelector(s);
    q('#dSlider').value = this.frame;
    q('#dTime').textContent = `帧 ${this.frame} · ${fmtT(this.frame / A.fps)}`;
    this.renderKV(); this.renderModes(); this.renderChart(); this.renderLaserPlot(); this.renderInstruments(); this.renderTracks();
    if (this.featPage === null) this.renderFrames();
    if (this.laserStart === null) this.renderLaserRows();
    if (!partial) { this.renderFrames(); this.renderLaserRows(); }
  }

  renderKV() {
    const A = this.A, f = this.frame;
    const rows = [
      ['RMS', `${f2(A.rmsDb[f], 1)} dB`], ...(A.lkfs ? [['K 加权响度', `${f2(A.lkfs[f], 1)} LUFS`]] : []), ['响度（归一）', f2(A.loud[f], 3)], ...(A.tension ? [['和声紧张度', f2(A.tension[f], 3)]] : []), ...(A.chord ? (() => { const k = Math.min(A.chord.length - 1, Math.floor(f / A.fps * (A.harmRate || 10)));
        const rp = (A.repeats || []).find(r => f / A.fps >= r.t0 && f / A.fps < r.t1);
        return [['调性（估计）', `${PITCH_NAMES[A.key.tonic]} ${A.key.mode ? '小调' : '大调'} · 可信度 ${f2(A.key.conf, 2)}`], ['和弦（估计）', `${chordName(A.chord[k])} · 可信度 ${f2(A.chordConf[k], 2)}`],
          ['段落再现', rp ? `重复 ${f2(rp.t0 - rp.lag, 1)}–${f2(rp.t1 - rp.lag, 1)} s · 相似度 ${f2(rp.sim, 2)}` : '—']]; })() : []), ['频谱重心', `${f2(A.centroid[f], 0)} Hz`], ['带宽', `${f2(A.bandwidth[f], 0)} Hz`],
      ['平坦度', f2(A.flatness[f], 4)], ['谱通量（归一）', f2(A.flux[f], 3)], ['起音强度', f2(A.onsetStrength[f], 3)], ['声像（−1 左 … 1 右）', f2(A.pan[f], 3)],
      ['低 / 中 / 高频', `${f2(A.low[f], 2)} / ${f2(A.mid[f], 2)} / ${f2(A.high[f], 2)}`], ['音高估计', `${f2(A.pitch[f], 1)} Hz`],
      ['起音密度', `${f2(A.density[f], 2)} /s`], ['新颖度', f2(A.novelty[f], 3)], ['唤醒度（估计）', f2(A.arousal[f], 3)], ['效价（估计）', f2(A.valence[f], 3)],
      ['持续度', f2(A.sustain[f], 3)], ['衰减', f2(A.decay[f], 3)], ['音高可靠', A.pitchReliable[f] ? '是' : '否'],
      ['膜面总位移上界', `${f2(A.modal.totalDisp[f] * 1e6, 2)} μm`],
    ];
    this.root.querySelector('#dKV').innerHTML = rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
  }

  modeRows() {
    const A = this.A, M = A.modal, K = M.K, f = this.frame; let Etot = 0;
    for (let k = 0; k < K; k++) Etot += M.energy[f * K + k];
    const rows = M.modes.map((md, k) => ({ k, md, amp: M.amp[f * K + k] * md.amp * md.radialMax * 1e6, mir: M.qEnd[f * K + k] * md.mirrorPhi * 1e6,
      e: M.energy[f * K + k] * 1e9, share: Etot > 0 ? M.energy[f * K + k] / Etot : 0 }));
    return { rows, Etot };
  }
  renderModes() {
    const { rows } = this.modeRows();
    const top = new Set([...rows].sort((a, b) => b.e - a.e).slice(0, 5).map(r => r.k));
    const sorted = this.sortBy === 'e' ? [...rows].sort((a, b) => b.e - a.e) : rows;
    this.root.querySelector('#dModes').innerHTML = sorted.map(r => `<tr class="${top.has(r.k) && r.e > 0 ? 'hot' : ''}"><td>(${r.md.m}, ${r.md.n})${r.md.m === 0 ? ' 轴对称' : ''}</td><td>${r.md.m === 0 ? '—' : r.md.orient === 'c' ? 'cos' : 'sin'}</td>
      <td>${f2(r.md.f, 2)}</td><td>${f2(r.md.ratio, 4)}</td><td>${f2(r.md.gamma, 2)}</td><td>${fe(r.md.kappa, 3)}</td><td>${fe(r.amp, 3)}</td><td>${fe(r.mir, 3)}</td><td>${fe(r.e, 3)}</td><td>${(r.share * 100).toFixed(2)}%</td></tr>`).join('');
  }

  renderInstruments() {
    const A = this.A, f = this.frame, q = s => this.root.querySelector(s);
    if (!A.timpani || !q('#dTimp')) { const el = q('#sec-instr'); if (el) el.hidden = true; return; }
    const T = A.timpani, KT = T.K; let et = 0; for (let k = 0; k < KT; k++) et += T.energy[f * KT + k];
    q('#dTimpKV').innerHTML = [['调音 f(1,1)', `${f2(T.fTuned, 1)} Hz（模型 ${f2(T.model.f11, 1)} Hz × ${f2(T.tune, 3)}）`], ['鼓皮半径 · 鼓腔', `${T.model.R} m · ${T.model.kettleVolume} m³`],
      ['当前最大位移（上界）', `${f2(T.total[f] * 1e6, 2)} μm`]].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
    const rowsT = T.model.modes.map((m, k) => ({ m, k, e: T.energy[f * KT + k] })).filter(r => r.m.orient === 'c' || r.m.m === 0).slice(0, 12);
    q('#dTimp').innerHTML = rowsT.map(r => `<tr><td>(${r.m.m}, ${r.m.n})</td><td>${f2(r.m.f * T.tune, 1)}</td><td>${f2(r.m.f / T.model.f11, 3)}</td><td>${f2(r.m.fVac * T.tune, 1)}</td><td>${f2(r.m.Q, 0)}</td><td>${et > 0 ? (r.e / et * 100).toFixed(1) : '0.0'}%</td></tr>`).join('');
    const C = A.cymbal, KC = C.K; let ec = 0; for (let k = 0; k < KC; k++) ec += C.energy[f * KC + k];
    const lastStrike = C.strikes.filter(s => s.t <= f / A.fps).pop();
    q('#dCymKV').innerHTML = [['检测到的击打', `${C.strikes.length} 次`], ['上一次击打', lastStrike ? `${f2(lastStrike.t, 2)} s · 力度 ${f2(lastStrike.s, 2)}` : '—'],
      ['当前最大挠度', `${f2(C.deflection[f], 2)} × 板厚`], ['高阶模态（> 1.4 f₁）能量占比', `${(C.share[f] * 100).toFixed(1)}%`], ['内部积分率', `${f2(C.internalRate, 0)} Hz`]]
      .map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
    q('#dCym').innerHTML = C.model.modes.map((m, k) => `<tr><td>${k + 1}</td><td>${f2(m.f, 1)}</td><td>${f2(m.lambda, 2)}</td><td>${f2(2 * Math.PI * m.f / m.gamma, 0)}</td><td>${ec > 0 ? (C.energy[f * KC + k] / ec * 100).toFixed(1) : '0.0'}%</td></tr>`).join('');
  }

  renderTracks() {
    const A = this.A, f = this.frame, q = s => this.root.querySelector(s);
    if (!A.tracks || !q('#dTracks')) return;
    const panTxt = v => (Math.abs(v) < 0.025 ? '中' : `${v < 0 ? 'L' : 'R'} ${Math.abs(v).toFixed(2)}`);
    const tune = t => { const s = t.sim;
      if (s.kind === 'harp') return `${noteName(s.model.notes[0])}–${noteName(s.model.notes[s.model.notes.length - 1])}`;
      if (s.kind === 'cymbal') return `${f2(s.f0, 1)} Hz（最低模态）`;
      if (s.kind === 'tube' && s.model.vocal) return `${f2(s.f0, 0)} Hz（声道第一共振）`;
      const n = s.note ?? Math.round(69 + 12 * Math.log2(s.f0 / 440)); return `${noteName(n)} · ${f2(s.f0, 1)} Hz`; };
    const nOn = t => t.onsets.length;
    q('#dTracks').innerHTML = A.tracks.map((t, i) => `<tr class="${i === this.trackSel ? 'hot' : ''}"><td class="txt">${esc(t.name)}</td><td class="txt">${t.def.name}</td><td class="txt">${t.def.family}${t.def.hs !== '—' ? ` · ${t.def.hs}` : ''}</td>
      <td class="txt">${t.def.bodyName}</td><td>${t.sim.K}</td><td>${tune(t)}</td><td>${panTxt(t.pan)}（${t.panSource}）</td><td>${f2(t.loud[f], 2)}</td><td>${(t.share[f] * 100).toFixed(1)}%</td><td>${nOn(t)}</td><td class="txt">${bodyState(t, f)}</td></tr>`).join('');
    const t = A.tracks[this.trackSel || 0], s = t.sim, K = s.K, kv = [];
    let head = '', rows = '';
    if (s.kind === 'harp') {
      const m = s.model, S = s.S, H = s.H;
      kv.push(['弦数 · 每弦泛音', `${S} · ≤ ${H}`], ['刚度系数 B', fe(m.B, 1)], ['基频 Q（泛音 n：Q/(1+0.25(n−1))）', f2(m.Q, 0)], ['受力点', `${m.x0} 弦长`], ['此刻最响的弦', bodyState(t, f)]);
      const list = Array.from({ length: S }, (_, si) => ({ si, a: s.strAmp[f * S + si] })).sort((a, b) => b.a - a.a).slice(0, 10).filter(r => r.a > 0);
      head = `<tr><th>弦</th><th>f₁ (Hz)</th>${Array.from({ length: H }, (_, n) => `<th>a${n + 1} (mPa)</th>`).join('')}<th>积分率 (Hz)</th></tr>`;
      rows = list.map(r => { const st = m.strings[r.si]; return `<tr><td>${noteName(st.note)}</td><td>${f2(st.f1, 2)}</td>${Array.from({ length: H }, (_, n) => `<td>${n < st.partials.length ? f2(s.amp[(f * S + r.si) * H + n] * 1e3, 2) : '—'}</td>`).join('')}<td>${st.rate}</td></tr>`; }).join('');
    } else if (s.kind === 'tube') {
      const m = s.model; let et = 0; for (let k = 0; k < K; k++) et += s.energy[f * K + k];
      kv.push(['管长 L · 等效长度', `${f2(m.L * 100, 1)} cm · ${f2(m.Leff * 100, 1)} cm`], ['管半径', `${f2(m.radius * 1000, 1)} mm`], ['第一共振', `${f2(m.f1, 1)} Hz`], ['阻尼', m.vocal ? '带宽 80 Hz（声道壁损耗）' : 'Q = 30']);
      head = '<tr><th>共振</th><th>频率 (Hz)</th><th>f / f₁</th><th>Q</th><th>振幅 (mPa)</th><th>能量占比</th></tr>';
      rows = m.modes.map((md, k) => `<tr><td>${2 * md.n - 1}</td><td>${f2(md.f, 1)}</td><td>${2 * md.n - 1}</td><td>${f2(md.Q, 1)}</td><td>${f2(s.amp[f * K + k] * 1e3, 3)}</td><td>${et > 0 ? (s.energy[f * K + k] / et * 100).toFixed(1) : '0.0'}%</td></tr>`).join('');
    } else if (s.kind === 'cymbal') {
      let ec = 0; for (let k = 0; k < K; k++) ec += s.energy[f * K + k];
      const last = s.strikes.filter(x => x.t <= f / A.fps).pop();
      kv.push(['检测到的击打', `${s.strikes.length} 次`], ['上一次击打', last ? `${f2(last.t, 2)} s · 力度 ${f2(last.s, 2)}` : '—'], ['当前最大挠度', `${f2(s.deflection[f], 2)} × 板厚`], ['高阶模态能量占比', `${(s.share[f] * 100).toFixed(1)}%`]);
      head = '<tr><th>模态</th><th>频率 (Hz)</th><th>λ</th><th>Q</th><th>能量占比</th></tr>';
      rows = s.model.modes.map((m, k) => `<tr><td>${k + 1}</td><td>${f2(m.f, 1)}</td><td>${f2(m.lambda, 2)}</td><td>${f2(2 * Math.PI * m.f / m.gamma, 0)}</td><td>${ec > 0 ? (s.energy[f * K + k] / ec * 100).toFixed(1) : '0.0'}%</td></tr>`).join('');
    } else {
      const tm = s.kind === 'timpani' ? s.tune : 1, fRef = s.kind === 'timpani' ? s.fTuned : s.model.f01; let et = 0; for (let k = 0; k < K; k++) et += s.energy[f * K + k];
      kv.push(['调音', `${f2(fRef, 1)} Hz`], ['模型', s.kind === 'timpani' ? '空气载荷鼓皮（Python 核心导出）' : `理想圆膜 R = ${s.model.R} m，Q = ${s.model.Q}`], ['当前最大位移（上界）', `${f2(s.total[f] * 1e6, 2)} μm`]);
      head = `<tr><th>模态 (m, n)</th><th>频率 (Hz)</th><th>f / f${s.kind === 'timpani' ? '₁₁' : '₀₁'}</th><th>Q</th><th>振幅 (μm)</th><th>能量占比</th></tr>`;
      const list = s.model.modes.map((m, k) => ({ m, k })).filter(r => s.kind !== 'timpani' || r.m.orient === 'c' || r.m.m === 0).slice(0, 14);
      rows = list.map(({ m, k }) => `<tr><td>(${m.m}, ${m.n})</td><td>${f2(m.f * tm, 1)}</td><td>${f2(m.f * tm / fRef, 3)}</td><td>${f2(m.Q ?? 2 * Math.PI * m.f / m.gamma, 0)}</td><td>${fe(s.amp[f * K + k] * m.radialMax * 1e6, 3)}</td><td>${et > 0 ? (s.energy[f * K + k] / et * 100).toFixed(1) : '0.0'}%</td></tr>`).join('');
    }
    kv.push(['起音（本轨）', `${t.onsets.length} 次`], ['峰值 RMS', `${f2(t.peak, 1)} dB`]);
    q('#dTrackKV').innerHTML = kv.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
    q('#dTrackHead').innerHTML = head; q('#dTrackRows').innerHTML = rows;
  }
  tracksCSV() {
    const A = this.A, T = A.tracks, cols = ['frame', 'time_s'];
    for (const t of T) { const k = t.name.replace(/[,\s]+/g, '_'); cols.push(`${k}_rms_db`, `${k}_loud`, `${k}_share`, `${k}_excitation_norm`); }
    const lines = [cols.join(',')];
    for (let f = 0; f < A.nFrames; f++) { const r = [f, (f / A.fps).toFixed(4)];
      for (const t of T) r.push(t.rmsDb[f].toFixed(2), t.loud[f].toFixed(4), t.share[f].toFixed(4), (t.sim.total[f] / t.sim.dispMax).toFixed(4));
      lines.push(r.join(',')); }
    return lines.join('\n');
  }

  renderFrames() {
    const A = this.A, s = this.curFeatPage(), e = Math.min(A.nFrames, s + PAGE);
    let h = '';
    for (let f = s; f < e; f++) h += `<tr class="${f === this.frame ? 'hot' : ''}"><td>${f}</td><td>${(f / A.fps).toFixed(3)}</td><td>${f2(A.rmsDb[f], 1)}</td><td>${f2(A.loud[f], 3)}</td>
      <td>${f2(A.centroid[f], 0)}</td><td>${f2(A.bandwidth[f], 0)}</td><td>${f2(A.flatness[f], 4)}</td><td>${f2(A.flux[f], 3)}</td><td>${A.onsetStrength[f] > 0 ? f2(A.onsetStrength[f], 2) : ''}</td>
      <td>${f2(A.pan[f], 3)}</td><td>${f2(A.low[f], 2)}</td><td>${f2(A.mid[f], 2)}</td><td>${f2(A.high[f], 2)}</td><td>${f2(A.pitch[f], 1)}</td><td>${f2(A.novelty[f], 3)}</td><td>${f2(A.pulse[f], 3)}</td><td>${f2(A.arousal[f], 3)}</td><td>${f2(A.valence[f], 3)}</td></tr>`;
    this.root.querySelector('#dFrames').innerHTML = h;
    this.root.querySelector('#fInfo').textContent = `${s}–${e - 1} / ${A.nFrames - 1}`;
  }

  renderLaserRows() {
    const L = this.A.modal.laser, rate = this.A.modal.rate, s = this.curLaserStart(), e = Math.min(L.screenX.length, s + PAGE);
    let h = '';
    for (let i = s; i < e; i++) h += `<tr><td>${i + 1}</td><td>${(i / rate * 1000).toFixed(3)}</td><td>${fe(L.uMirror[i] * 1e6, 3)}</td><td>${fe(L.slopeX[i], 3)}</td><td>${fe(L.slopeY[i], 3)}</td><td>${fe(L.screenX[i], 3)}</td><td>${fe(L.screenY[i], 3)}</td></tr>`;
    this.root.querySelector('#dLaserRows').innerHTML = h;
    this.root.querySelector('#lInfo').textContent = `${s + 1}–${e} / ${L.screenX.length}`;
  }

  renderMapping() {
    const el = this.root.querySelector('#dMap'); if (!el) return;
    const cls = l => (l.startsWith('物理') ? 'var(--d-fg2)' : l === 'A' ? '#3F7E54' : l === 'B' ? 'var(--d-accent)' : l === '舞美' ? 'var(--d-fg3, #888)' : 'var(--d-warn)');
    el.innerHTML = MAPPING.map(m => `<tr><td class="txt">${m.sound}</td><td class="txt">${m.how}</td><td class="txt">${m.visual}</td><td><span class="lv" style="color:${cls(m.level)}">${m.level}</span></td></tr>`).join('');
  }

  renderChart() {
    const c = this.root.querySelector('#dChart'), A = this.A; if (!c) return;
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight; if (!w) return;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const cs = getComputedStyle(document.documentElement), col = n => cs.getPropertyValue(n).trim();
    const pad = 6, x = f => pad + (w - 2 * pad) * f / (A.nFrames - 1), y = v => h - pad - (h - 2 * pad) * Math.max(0, Math.min(1, v));
    g.strokeStyle = col('--d-rule'); g.lineWidth = 1; for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(pad, y(i / 4)); g.lineTo(w - pad, y(i / 4)); g.stroke(); }
    g.setLineDash([3, 3]); g.strokeStyle = col('--d-fg3'); A.sections.slice(1).forEach(t => { g.beginPath(); g.moveTo(x(t * A.fps), pad); g.lineTo(x(t * A.fps), h - pad); g.stroke(); }); g.setLineDash([]);
    // one point per pixel: average of the frames that fall in it (no aliasing spikes)
    const line = (arr, color, wdt, sc = 1) => { g.strokeStyle = color; g.lineWidth = wdt; g.beginPath(); const n = Math.max(2, Math.floor(w - 2 * pad));
      for (let i = 0; i < n; i++) { const a0 = Math.floor(i / n * A.nFrames), a1 = Math.max(a0 + 1, Math.floor((i + 1) / n * A.nFrames)); let s = 0;
        for (let f = a0; f < a1; f++) s += arr[f]; const v = s / (a1 - a0) * sc, px = pad + i / (n - 1) * (w - 2 * pad);
        i ? g.lineTo(px, y(v)) : g.moveTo(px, y(v)); } g.stroke(); };
    line(A.novelty, col('--d-fg3'), 1); line(A.flux, col('--d-warn'), 1, 0.66); line(A.brightness, col('--d-accent'), 1.4); line(A.loud, col('--d-fg'), 1.6);
    g.fillStyle = col('--d-fg'); g.fillRect(x(this.frame) - 1, pad, 2, h - 2 * pad);
  }

  renderLaserPlot() {
    const c = this.root.querySelector('#dLaser'), A = this.A; if (!c) return;
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight; if (!w) return;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const cs = getComputedStyle(document.documentElement), col = n => cs.getPropertyValue(n).trim();
    const L = A.modal.laser, rate = A.modal.rate, n1 = Math.min(L.screenX.length - 1, Math.floor(this.frame / A.fps * rate)), n0 = Math.max(0, n1 - Math.round(0.07 * rate));
    let m = 1e-9; for (let i = n0; i <= n1; i++) m = Math.max(m, Math.abs(L.screenX[i]), Math.abs(L.screenY[i]));
    const s = (Math.min(w, h) / 2 - 18) / m, cx = w / 2, cy = h / 2;
    g.strokeStyle = col('--d-rule'); g.beginPath(); g.moveTo(cx, 8); g.lineTo(cx, h - 8); g.moveTo(8, cy); g.lineTo(w - 8, cy); g.stroke();
    g.strokeStyle = col('--d-accent'); g.lineWidth = 1.2; g.beginPath();
    for (let i = n0; i <= n1; i++) { const px = cx + L.screenX[i] * s, py = cy - L.screenY[i] * s; i === n0 ? g.moveTo(px, py) : g.lineTo(px, py); } g.stroke();
    g.fillStyle = col('--d-fg2'); g.font = '11px ' + col('--f-mono');
    g.fillText(tr(`满刻度 ±${m >= 0.01 ? m.toFixed(3) : m.toExponential(2)} mm`), 10, h - 10);
  }

  modesCSV() {
    const { rows } = this.modeRows(), f = this.frame;
    return ['frame,time_s,m,n,branch,f_hz,ratio,gamma_per_s,kappa,amp_um,mirror_end_um,energy_nJ,share',
      ...rows.map(r => [f, (f / this.A.fps).toFixed(4), r.md.m, r.md.n, r.md.orient, r.md.f.toFixed(4), r.md.ratio.toFixed(6), r.md.gamma.toFixed(4), r.md.kappa, r.amp, r.mir, r.e, r.share].join(','))].join('\n');
  }
  framesCSV() {
    const A = this.A, out = ['frame,time_s,rms_db,loud,centroid_hz,bandwidth_hz,flatness,flux,onset,pan,low,mid,high,pitch_hz,novelty,pulse,arousal,valence'];
    for (let f = 0; f < A.nFrames; f++) out.push([f, (f / A.fps).toFixed(4), A.rmsDb[f].toFixed(2), A.loud[f].toFixed(4), A.centroid[f].toFixed(1), A.bandwidth[f].toFixed(1), A.flatness[f].toFixed(5),
      A.flux[f].toFixed(4), A.onsetStrength[f].toFixed(3), A.pan[f].toFixed(4), A.low[f].toFixed(3), A.mid[f].toFixed(3), A.high[f].toFixed(3), A.pitch[f].toFixed(1), A.novelty[f].toFixed(4), A.pulse[f].toFixed(4), A.arousal[f].toFixed(4), A.valence[f].toFixed(4)].join(','));
    return out.join('\n');
  }
  laserCSV() {
    const L = this.A.modal.laser, rate = this.A.modal.rate, s = Math.floor(this.frame / this.A.fps * rate), e = Math.min(L.screenX.length, s + rate);
    const out = ['index,time_ms,u_mirror_um,slope_x,slope_y,screen_x_mm,screen_y_mm'];
    for (let i = s; i < e; i++) out.push([i + 1, (i / rate * 1000).toFixed(4), (L.uMirror[i] * 1e6).toExponential(6), L.slopeX[i].toExponential(6), L.slopeY[i].toExponential(6), L.screenX[i].toExponential(6), L.screenY[i].toExponential(6)].join(','));
    return out.join('\n');
  }
  async copy(text, label) {
    try { await navigator.clipboard.writeText(text); toast(`已复制${label}（${text.split('\n').length - 1} 行）`); }
    catch { const ta = document.createElement('textarea'); ta.className = 'copyarea'; ta.value = text; ta.readOnly = true;
      document.activeElement?.closest('.card')?.appendChild(ta); ta.focus(); ta.select(); toast('浏览器不允许直接复制：已选中下方文本，请按 ⌘C / Ctrl+C'); }
  }
}

function stat(k, v) { return `<div class="stat"><span>${k}</span><b>${v}</b></div>`; }
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function toast(msg) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; (document.getElementById('toasts') || document.body).appendChild(d); setTimeout(() => d.remove(), 3200); }
