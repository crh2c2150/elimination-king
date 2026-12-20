# 极限竞速 地平线六 · 淘汰之王

Forza 风格的开放世界赛车游戏，**分包版多文件交付**（首屏只需下载几 MB，音频按需加载）。

## 快速开始

**方式一：直接玩（分包版，推荐）**

打开 `web/index.html` 即可。页面会立刻显示主页，并在下方显示真实的下载进度
（`正在加载游戏资源… 6.4 / 16.8 MB（38%）`），不再长时间卡在「正在生成开放世界」。

```
web/
├── index.html        页面外壳 + 分包脚本 + 下载进度
├── js/peerjs.js      WebRTC 对等连接
├── js/three.js       three.js 渲染引擎
├── js/game.js        全部游戏逻辑
├── data/t1.js ~ t6.js   地形高度 / 地表 / 河流 / 道路 / 群系 / 精细（gzip，逐片下载）
├── data/tex1.js ~ tex6.js  地表 / 车漆 / 建筑 / 物件 / 植被 / 细节贴图
├── audio.js          音频索引（几 KB）
└── audio/*.mp3       真实音频，进入游戏后按需下载
```

仓库根目录的 `index.html` 会自动跳转到 `web/index.html`。

**方式二：单文件版（离线双击即玩）**

`淘汰之王.html`（约 41 MB，全部内联），双击用 Chrome / Edge 打开。

**方式三：从源码构建**

```bash
python3 build.py            # 同时产出 淘汰之王.html 与 web/
python3 build.py --update   # 改过 src/ 或 assets/ 后重建并更新 MD5
python3 build.py --no-web   # 只产出单文件版
```

脚本会用 MD5 校验合并结果与官方成品逐字节一致。

## 游戏模式

| 模式 | 说明 |
| --- | --- |
| 自由漫游 | 无目标开放驾驶，昼夜可调 |
| 淘汰之王 | 缩圈生存，圈外持续掉血 |
| 排位赛 | 计时挑战，成绩写入本地排行榜 |
| P2P 联机 | 基于 PeerJS 的点对点房间，主机先连再选模式，客户端自动寻房，支持 1v1 单挑竞速与房间内文字聊天 |
| 关卡挑战 | 100 关战役与四种挑战，任务进度本地存档、断点续关 |
| 车辆涂装 | 车身喷漆与车包切换 |
| 昼夜调节 | 实时光照与天空渐变 |
| 自定义键位 | 键盘改键，触屏设备另有虚拟方向盘与踏板 |

## 目录结构

```
淘汰之王-github/
├── 淘汰之王.html          # 构建产物，单文件成品，可直接游玩（41 MB）
├── build.py               # 合并 src/ + assets/ 并做 MD5 校验
├── MANIFEST.txt           # 分片顺序清单（与 build.py 中的 SEGMENTS 一致）
├── src/                   # 全部源码，按拼接顺序编号
│   ├── 00_head.html       # 页面结构与样式
│   ├── 10_peerjs.js       # P2P 联机依赖
│   ├── 20_three.min.js    # three.js r128
│   ├── 30_game_head.js    # 游戏入口
│   ├── 40_texture_util.js # 贴图解码与纹理工具
│   ├── 50_audio_loader.js # 音频解码
│   └── 60_game_tail.js    # 渲染器、物理、主循环
└── assets/                # 内嵌素材，构建时逐字节拼回
    ├── textures*.b64      # 63 张 webp 贴图（base64）
    ├── bgm*.b64 / sfx*.b64# 背景音乐与音效（MP3 base64）
    └── w15_*.b64 / w17_*.b64  # 地形高度、群系、道路、细节数据（RLE + gzip base64）
```

`src/` 里只有 1.27 MB 代码，改玩法、调画质只需要动这几个文件；`assets/` 是逐字节原样的素材，保证构建结果与成品零差异。

## 技术要点

- **自研软件光栅器**：不依赖 WebGL，`Uint32Array` 像素缓冲 + 扫描线三角形光栅化 + 重心坐标裁剪 + 逐像素透视校正纹理与雾效，任何环境都能跑。
- **自适应分辨率**：按帧率动态调节渲染倍率（`PERF_MIN` ~ `PERF_MAX`），掉帧时自动降采样保流畅，机器强则自动拉高清晰度。
- **MIP 纹理链**：按屏幕像素密度逐级降采样，远距离不闪烁、近距离不糊。
- **体积优化**：音频 MP3 128k、贴图 webp ≤1024、地形数据 RLE + gzip 编码，整包从 199 MB 压到 41 MB，仍低于 GitHub 单文件 100 MB 上限；`python3 build.py --update --web` 另出部署分包（主页面 17 MB，音频外置按需加载）。

## 依赖与致谢

- [three.js](https://github.com/mrdoob/three.js) r128（场景图与数学库，渲染走本项目自研软光栅）
- [PeerJS](https://peerjs.com/)（WebRTC 点对点联机）

## 校验

```bash
python3 build.py
# 合并完成：41.50 MB，MD5 = 0d026542f04dd365af9edb2302b2d29d
# 校验通过 ✓ 已生成 淘汰之王.html（可直接双击游玩）
```
