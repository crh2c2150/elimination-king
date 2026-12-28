[Uploading README.md…]()
# 极限竞速 地平线六 · 淘汰之王（多文件版）

由单文件 `淘汰之王1227.html`（42,243,310 字节，约 40.3 MiB）拆分而来。共 **20 个运行文件**（另附本说明文档），最大单文件 **6.64 MiB**（远低于 20 MiB 上限），总字节数与原文件基本一致（仅增加约 4.5 KB 的加载胶水代码与注释）。

## 运行方式

- 直接双击 `index.html` 即可（`file://` 下全部功能正常，已验证）；
- 或在本目录起静态服务器：`python3 -m http.server 8000`，再访问 `http://localhost:8000/`。

> 如果拿到的是两个压缩包（`淘汰之王-程序与数据.zip` 11.63 MiB、`淘汰之王-音频.zip` 16.98 MiB，均为标准 zip、各自 ≤ 20 MiB），把两个包**解压到同一个目录**即可合并成完整的 `淘汰之王/` 文件夹。

## 目录结构

```
淘汰之王/
├── README.md                      本说明文档
├── index.html                     页面骨架（HTML 标记 + 按顺序引用 CSS/JS 资源）
├── css/
│   ├── main.css                   主样式（原第 1 个 <style>）
│   └── boot.css                   加载页/引导样式（原第 2 个 <style>）
├── js/
│   ├── software-3d-mode.js        强制纯软件 3D 光栅模式（必须最先执行，原放在 <body> 顶部）
│   ├── boot.js                    加载进度与进度条小游戏（window.BootLoader）
│   ├── season.js                  首页「当前季节」文案
│   ├── vendor/
│   │   ├── peerjs.min.js          PeerJS（P2P 联机/语音）
│   │   └── three.min.js           Three.js r128
│   ├── data/
│   │   ├── textures/
│   │   │   ├── terrain.js         地表与基础材质贴图 15 张（原 TEX_B64）
│   │   │   ├── vehicle.js         车漆/碳纤维/污渍 + 车模细节贴图 11 张（原 TEX_B64_CAR / TEX_B64_MODEL）
│   │   │   └── extra.js           扩展贴图 37 张（原 TEX_B64_EXTRA / EXTRA2 / EXTRA3）
│   │   └── world/
│   │       ├── terrain-grid.js    1376×1376 地形格网 6 通道（原 W15_N/H/T/R/M/K）
│   │       └── biome-grid.js      800×800 群系/光照采样格网（原 W17_N / W17_HZ）
│   └── game.js                    游戏主逻辑（原主 <script>，单个 'use strict' IIFE）
└── audio/
    ├── manifest.js                音频清单 window.__FH_AUDIO（63 项：id → 分组/键名/数据块 id）
    ├── bgm-core-a.js              核心 BGM：menu / day / night
    ├── bgm-core-b.js              核心 BGM：race / chase / winter
    ├── bgm-world-a.js             场景 BGM：alpine / azure / carnival / coast / garage
    ├── bgm-world-b.js             场景 BGM：jungle / midnight / neon / rally / summit
    └── sfx.js                     全部音效 SFX（24 个基础音效 + 23 个扩展音效）
```

### 文件大小一览

| 文件 | 字节数 | 大小 |
| --- | ---: | ---: |
| index.html | 63,267 | 61.8 KiB |
| css/main.css | 114,268 | 111.6 KiB |
| css/boot.css | 4,894 | 4.8 KiB |
| js/software-3d-mode.js | 472 | 472 B |
| js/boot.js | 7,819 | 7.6 KiB |
| js/season.js | 709 | 709 B |
| js/vendor/peerjs.min.js | 92,834 | 90.7 KiB |
| js/vendor/three.min.js | 603,353 | 589.2 KiB |
| js/data/textures/terrain.js | 5,759,359 | 5.49 MiB |
| js/data/textures/vehicle.js | 2,328,573 | 2.22 MiB |
| js/data/textures/extra.js | 2,876,478 | 2.74 MiB |
| js/data/world/terrain-grid.js | 1,764,231 | 1.68 MiB |
| js/data/world/biome-grid.js | 2,638,173 | 2.52 MiB |
| js/game.js | 1,660,585 | 1.58 MiB |
| audio/manifest.js | 1,852 | 1.8 KiB |
| audio/bgm-core-a.js | 6,961,148 | 6.64 MiB |
| audio/bgm-core-b.js | 6,833,535 | 6.52 MiB |
| audio/bgm-world-a.js | 4,575,713 | 4.36 MiB |
| audio/bgm-world-b.js | 4,532,800 | 4.32 MiB |
| audio/sfx.js | 1,427,785 | 1.36 MiB |

## 加载顺序（与原单文件执行顺序一致）

1. `css/main.css` → `css/boot.css`
2. `js/software-3d-mode.js`（在 `<body>` 开头，先于任何 WebGL 上下文创建）
3. 引导页 DOM → `js/boot.js`
4. 家园页 DOM → `js/season.js`（紧跟 `#fh-season-name` 之后）
5. `js/vendor/peerjs.min.js` → `js/vendor/three.min.js`
6. `audio/manifest.js` → 5 个音频数据包
7. 5 个资源数据脚本（3 个贴图包 + 2 个世界数据包）
8. `js/game.js`

## 拆分时做的接入改造（仅 3 处，数据本身逐字节未改）

1. **贴图**：原主脚本里 6 行 `var TEX_B64* = {...}` 改为从 `window.FH_DATA.textures.*` 读取后再按原顺序合并回 `TEX_B64`，后续代码无需改动。
2. **世界数据**：原 `W15_N/H/T/R/M/K`、`W17_N/HZ` 8 个声明改为从 `window.FH_DATA.world.*` 读取（键名与原变量一一对应）。
3. **音频**：`ensureAudioB64()` 读取 `fh-a-N` 数据时，除原有 `<script type="text/plain">` 节点外，新增从 `window.__FH_AUDIO_DATA` 读取（音频包脚本写入）；`window.__FH_AUDIO` 清单原样保留。

### 为什么音频与贴图仍是「base64 的 JS 数据包」而不是 .mp3 / .webp 文件

- 音频：游戏用 `fetch(dataURI) → decodeAudioData` 解码。一旦换成二进制 `.mp3` 文件，`fetch('audio/xx.mp3')` 在 `file://` 下会被浏览器 CORS 策略拦截，双击打开就没有声音；保持 data URI 才能同时兼容 `file://` 与 HTTP。
- 贴图：贴图会被绘制进 WebGL 纹理 / Canvas pattern，`file://` 下的外链图片会污染画布导致 `SecurityError`；data URI 则不受影响。

因此按「用途」拆成数据包（每个 ≤ 6.64 MiB），既满足单文件 ≤ 20 MiB，又不牺牲直接打开的可玩性。

### 为什么 js/game.js 保持单文件

主脚本是一个约 1.66 MB、2.8 万行的 `'use strict'` IIFE，上万个函数/状态通过闭包互相引用（PlusWorld、PlusSocial、PlusModes、排位、双人、软光栅与 Three.js 渲染管线等）。把它们改成独立模块需要重写共享作用域为显式命名空间，改动面极大、回归风险高；在总大小中它只占 ~4%，因此保持单文件，只把内嵌资产拆出。

## 校验记录

- `node --check`：全部 17 个 JS 文件语法通过。
- 数据一致性（逐字符串 SHA 比对，全部 `identical=True`）：63 个音频 data URI、6 组贴图对象（共 63 张）、6 个 W15 通道 + W17_HZ。
- 无头 Chromium（1366×800，`file://`）对比原版：
  - 加载步骤耗时 4.43 s（原版 4.32 s），控制台 0 错误；
  - 首页与对局截图平均像素差 < 0.7/255（仅动画帧差异）；
  - 点击「淘汰之王」后正常进入空降入场界面，`BGM_B64` 16 项、`SFX_B64` 45 项，与原版一致；
  - 同一目录用 `python3 -m http.server` 以 HTTP 方式加载同样 0 错误通过。
