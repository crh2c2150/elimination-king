#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 src/ 与 assets/ 合并成单文件游戏：淘汰之王.html，并用 MD5 校验完整性。"""
import base64
import hashlib
import json
import os
import re
import sys

EXPECT_MD5 = "3d20db076bad4051edd2aa3436ed8b89"
OUT = "淘汰之王.html"

# 音频分片不进主脚本：改以 <script type="text/plain"> 原文存放，
# 避免 V8 逐字词法分析 25 MB 字符串（实测可省约 1 秒启动时间）。
AUDIO_SPECS = {
    "assets/bgm.b64": ("BGM_B64", "bgm"),
    "assets/sfx.b64": ("SFX_B64", "sfx"),
    "assets/bgm_2.b64": ("BGM_B64_2", "bgm2"),
    "assets/sfx_2.b64": ("SFX_B64_2", "sfx2"),
}
AUDIO_INLINE_RE = re.compile(
    r"""["']?([A-Za-z_][\w]*)["']?\s*:\s*(['"])data:(audio/[\w/+.-]+;base64,)([A-Za-z0-9+/=\s]+)\2"""
)

SEGMENTS = [
    "src/00_head.html",
    "src/10_peerjs.js",
    "src/20_three.min.js",
    "src/30_game_head.js",
    "assets/textures.b64",
    "assets/textures_car.b64",
    "assets/textures_model.b64",
    "assets/textures_extra.b64",
    "assets/textures_extra2.b64",
    "assets/textures_extra3.b64",
    "src/40_texture_util.js",
    "assets/bgm.b64",
    "assets/sfx.b64",
    "assets/bgm_2.b64",
    "assets/sfx_2.b64",
    "src/50_audio_loader.js",
    "assets/w15_height.b64",
    "assets/w15_type.b64",
    "assets/w15_road.b64",
    "assets/w15_mask.b64",
    "assets/w15_biome.b64",
    "assets/w17_height.b64",
    "src/55_roads.js",
    "src/60_game_tail.js",
]

AUDIO_SEGMENTS = ["assets/bgm.b64", "assets/sfx.b64", "assets/bgm_2.b64", "assets/sfx_2.b64"]
AUDIO_STUB = (
    "var BGM_B64 = window.BGM_B64 = {}, SFX_B64 = window.SFX_B64 = {};\n"
    "var BGM_B64_2 = {}, SFX_B64_2 = {};\n"
    "window.__AUDIO_EXT = true;\n"
)


def update_expect(digest):
    path = os.path.abspath(__file__)
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    start = text.index('EXPECT_MD5 = "') + len('EXPECT_MD5 = "')
    end = text.index('"', start)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text[:start] + digest + text[end:])


AUDIO_RE = re.compile(
    r"""["']?([A-Za-z_][\w]*)["']?\s*:\s*(['"])data:audio/[\w/+.-]+;base64,([A-Za-z0-9+/=\s]+)\2"""
)


def iter_audio_entries(path, var):
    with open(path, "r", encoding="utf-8") as f:
        t = f.read()
    m = re.match(r"\s*var\s+" + var + r"\s*=\s*(\{.*\})\s*;?\s*$", t, re.S)
    if not m:
        raise SystemExit("音频分片解析失败：" + path)
    entries = AUDIO_INLINE_RE.findall(m.group(1))
    if not entries:
        raise SystemExit("音频条目解析失败：" + path)
    for key, _q, mime, b64 in entries:
        yield key, "data:%s%s" % (mime, re.sub(r"\s+", "", b64))


def make_audio_js():
    specs = [
        ("assets/bgm.b64", "BGM_B64", None),
        ("assets/sfx.b64", "SFX_B64", None),
        ("assets/bgm_2.b64", "BGM_B64_2", "BGM_B64"),
        ("assets/sfx_2.b64", "SFX_B64_2", "SFX_B64"),
    ]
    out = []
    adir = os.path.join("web", "audio")
    if os.path.isdir(adir):
        for n in os.listdir(adir):
            os.remove(os.path.join(adir, n))
    os.makedirs(adir, exist_ok=True)
    total = 0
    count = 0
    for path, var, dst in specs:
        with open(path, "r", encoding="utf-8") as f:
            t = f.read()
        m = re.match(r"\s*var\s+" + var + r"\s*=\s*(\{.*\})\s*;?\s*$", t, re.S)
        if not m:
            raise SystemExit("音频分片解析失败：" + path)
        lit = m.group(1)
        entries = AUDIO_RE.findall(lit)
        if not entries:
            raise SystemExit("音频条目解析失败：" + path)
        manifest = []
        for key, _q, b64 in entries:
            raw = base64.b64decode(re.sub(r"\s+", "", b64))
            fn = "%s_%s.mp3" % (var, key)
            with open(os.path.join(adir, fn), "wb") as f:
                f.write(raw)
            total += len(raw)
            count += 1
            manifest.append('"%s":"audio/%s"' % (key, fn))
        lit2 = "{" + ",".join(manifest) + "}"
        if dst is None:
            out.append("Object.assign(window.%s = window.%s || {}, %s);\n" % (var, var, lit2))
        else:
            out.append("(function(m){var o=window.%s = window.%s || {};for(var k in m)"
                       "o[k.slice(4)]=m[k];})(%s);\n" % (dst, dst, lit2))
    print("音频外置：%d 个文件，%.2f MB（按需加载）" % (count, total / 1e6))
    return "".join(out)


def _strip_script_tag(data, strip_first, strip_last):
    """把自带 <script> 包裹的分片剥成可独立引用的 JS 文件。"""
    if strip_first:
        i = data.find(b"<script")
        if i >= 0:
            j = data.find(b">", i)
            if j >= 0:
                data = data[j + 1:]
    if strip_last:
        k = data.rfind(b"</script>")
        if k >= 0:
            data = data[:k]
    return data


# 分包（web/）构建：页面拆成多个文件，首屏只等 HTML + 少量脚本，
# 音频、贴图、地形各自独立，浏览器并行下载并可显示真实进度。
TERRAIN_SEGMENTS = ["assets/w15_height.b64", "assets/w15_type.b64", "assets/w15_road.b64",
                    "assets/w15_mask.b64", "assets/w15_biome.b64", "assets/w17_height.b64"]
TEXTURE_SEGMENTS = ["assets/textures.b64", "assets/textures_car.b64", "assets/textures_model.b64",
                    "assets/textures_extra.b64", "assets/textures_extra2.b64", "assets/textures_extra3.b64"]
GAME_SEGMENTS = ["src/30_game_head.js", "src/40_texture_util.js", "src/50_audio_loader.js",
                 "src/55_roads.js", "src/60_game_tail.js"]

WEB_SCRIPTS = [
    # (输出路径, 分片, 剥离开头 <script>, 剥离结尾 </script>, 进度条文案)
    ("js/peerjs.js", ["src/10_peerjs.js"], True, True, "对战模块"),
    ("js/three.js", ["src/20_three.min.js"], True, True, "3D 引擎"),
    # 地形/贴图拆成单分片文件：浏览器并行下载，进度条每完成一个文件就能前进一格，
    # 避免卡在一个 10MB 大文件上长时间不动
    ("data/t1.js", [TERRAIN_SEGMENTS[0]], False, False, "地形·高度"),
    ("data/t2.js", [TERRAIN_SEGMENTS[1]], False, False, "地形·地表"),
    ("data/t3.js", [TERRAIN_SEGMENTS[2]], False, False, "地形·道路"),
    ("data/t4.js", [TERRAIN_SEGMENTS[3]], False, False, "地形·水系"),
    ("data/t5.js", [TERRAIN_SEGMENTS[4]], False, False, "地形·群系"),
    ("data/t6.js", [TERRAIN_SEGMENTS[5]], False, False, "地形·精细"),
    ("js/game.js", GAME_SEGMENTS, True, True, "游戏逻辑"),
    ("data/tex1.js", [TEXTURE_SEGMENTS[0]], False, False, "贴图·地表"),
    ("data/tex2.js", [TEXTURE_SEGMENTS[1]], False, False, "贴图·车漆"),
    ("data/tex3.js", [TEXTURE_SEGMENTS[2]], False, False, "贴图·建筑"),
    ("data/tex4.js", [TEXTURE_SEGMENTS[3]], False, False, "贴图·物件"),
    ("data/tex5.js", [TEXTURE_SEGMENTS[4]], False, False, "贴图·植被"),
    ("data/tex6.js", [TEXTURE_SEGMENTS[5]], False, False, "贴图·细节"),
]
TEX_LAST = "data/tex6.js"

# EXTRA3 合并原本写在 40_texture_util.js 顶部；分包构建里贴图文件最后才到，
# 因此把同一条合并语句也放进贴图包末尾（重复执行是幂等的）。
TEX_MERGE_EXTRA3 = b"for (var _te3 in TEX_B64_EXTRA3) TEX_B64[_te3] = TEX_B64_EXTRA3[_te3];\n"

PROGRESS_JS = """<script>
(function () {
    var TOTAL = __FH_TOTAL__;
    var el = document.getElementById('fh-load');
    if (!el || !TOTAL) return;
    /* \u5b57\u8282\u8fdb\u5ea6\u4ee5\u5404 script \u6807\u7b7e\u7684 onload/error \u7d2f\u52a0\u4e3a\u51c6\uff1a
       file:// \u534a\u4e0b\u6587\u4e0e\u8001\u6d4f\u89c8\u5668\u4e0b performance \u8d44\u6e90\u7edf\u8ba1\u4e3a 0\uff0c
       \u82e5\u53ea\u4f9d\u8d56\u5b83\u8fdb\u5ea6\u6c38\u8fdc\u505c\u5728 0% */
    var loaded = 0;
    var tags = document.getElementsByTagName('script');
    for (var i = 0; i < tags.length; i++) {
        (function (t) {
            var sz = parseInt(t.getAttribute('data-size'), 10) || 0;
            if (!sz || t._fhHooked) return;
            t._fhHooked = 1;
            var mark = function () { if (!t._fhDone) { t._fhDone = 1; loaded += sz; } };
            if (t.addEventListener) {
                t.addEventListener('load', mark, false);
                t.addEventListener('error', mark, false);
            } else {
                t.attachEvent('onload', mark);
                t.attachEvent('onerror', mark);
            }
        })(tags[i]);
    }
    function perfBytes() {
        try {
            if (!window.performance || !performance.getEntriesByType) return 0;
            var sum = 0, ents = performance.getEntriesByType('resource');
            for (var i = 0; i < ents.length; i++) {
                var e = ents[i];
                if (e.initiatorType === 'script') sum += e.encodedBodySize || 0;
            }
            return sum;
        } catch (e) { return 0; }
    }
    /* 供游戏启动步骤在等待分包资源时复用同一套字节进度 */
    window.__fhBytes = function () {
        var sum = Math.max(loaded, perfBytes());
        if (sum > TOTAL) sum = TOTAL;
        return [sum, TOTAL];
    };
    var lastTxt = '';
    var timer = setInterval(function () {
        try {
            if (el.classList.contains('done')) { clearInterval(timer); return; }
            /* 游戏侧统一进度引擎接管后本定时器退让，避免两套文案互相覆盖 */
            if (window.__fhGameTicker) { clearInterval(timer); return; }
            if (el.textContent.indexOf('\u6b63\u5728\u52a0\u8f7d') !== 0) { clearInterval(timer); return; }
            var sum = Math.max(loaded, perfBytes());
            if (sum > TOTAL) sum = TOTAL;
            /* 下载阶段只占总进度的 66%，剩余 34% 留给游戏侧的解压/生成/构建阶段，
               保证交接时百分比平滑衔接、不倒退 */
            var pct = Math.round(sum * 66 / TOTAL);
            var txt = '\u6b63\u5728\u52a0\u8f7d\u6e38\u620f\u8d44\u6e90\u2026 ' +
                (sum / 1048576).toFixed(1) + ' / ' + (TOTAL / 1048576).toFixed(1) + ' MB \uff08' + pct + '%\uff09';
            /* 内容没变不写 DOM：每次写入都触发软件渲染下的整页重光栅，白白拖慢加载 */
            if (txt !== lastTxt) { lastTxt = txt; el.textContent = txt; }
        } catch (e) { clearInterval(timer); }
    }, 200);
})();
</script>
"""


def build_web():
    web = "web"
    for d in (web, os.path.join(web, "js"), os.path.join(web, "data"), os.path.join(web, "audio")):
        os.makedirs(d, exist_ok=True)
    for root, _dirs, files in os.walk(web):
        for n in files:
            if n != ".gitkeep":
                os.remove(os.path.join(root, n))

    sizes = {}
    labels = []
    for out_rel, segs, sfirst, slast, label in WEB_SCRIPTS:
        buf = []
        for idx, p in enumerate(segs):
            with open(p, "rb") as f:
                data = f.read()
            if sfirst and idx == 0:
                data = _strip_script_tag(data, True, False)
            if slast and idx == len(segs) - 1:
                data = _strip_script_tag(data, False, True)
            buf.append(data)
            if not data.endswith(b"\n"):
                buf.append(b"\n")
        if out_rel == TEX_LAST:
            buf.append(TEX_MERGE_EXTRA3)
        blob = b"".join(buf)
        out_path = os.path.join(web, out_rel.replace("/", os.sep))
        with open(out_path, "wb") as f:
            f.write(blob)
        sizes[out_rel] = len(blob)
        labels.append(label)

    audio = make_audio_js().encode("utf-8")
    with open(os.path.join(web, "audio.js"), "wb") as f:
        f.write(audio)
    sizes["audio.js"] = len(audio)
    labels.append("音频索引")

    with open(os.path.join("src", "00_head.html"), "rb") as f:
        head = f.read()

    tags = []
    # 贴图是独立分包、最后才执行：先立一个 Promise，游戏启动步骤据此等待贴图就绪
    tags.append('<script>window.__TEX_READY=new Promise(function(r){window.__TEX_OK=r;});</script>')
    for i, (out_rel, _s, _a, _b, label) in enumerate(WEB_SCRIPTS):
        sz = sizes.get(out_rel, 0)
        if out_rel == TEX_LAST:
            # 最后一个贴图分包到达即视为贴图就绪（defer 按序执行，前面的必然已完成）
            tags.append('<script defer src="%s" data-fh="%s" data-size="%d" onload="window.__TEX_OK&&window.__TEX_OK()" '
                        'onerror="window.__TEX_OK&&window.__TEX_OK()"></script>' % (out_rel, label, sz))
        else:
            tags.append('<script defer src="%s" data-fh="%s" data-size="%d"></script>' % (out_rel, label, sz))
    tags.append('<script defer src="audio.js" data-fh="%s" data-size="%d"></script>' % (labels[-1], sizes.get("audio.js", 0)))

    total = sum(sizes.values())
    prog = PROGRESS_JS.replace("__FH_TOTAL__", str(total))
    index = head + ("\n".join(tags) + "\n").encode("utf-8") + prog.encode("utf-8") + b"</body>\n</html>\n"
    with open(os.path.join(web, "index.html"), "wb") as f:
        f.write(index)

    print("分包版 web/：index.html %.2f MB，脚本/数据 %s，合计 %.2f MB（音频 %d 个 mp3 按需加载）"
          % (len(index) / 1e6,
             " + ".join("%s %.2f" % (k, v / 1e6) for k, v in sizes.items()),
             (len(index) + sum(sizes.values())) / 1e6,
             len([n for n in os.listdir(os.path.join(web, "audio"))])))



def main():
    here = os.path.dirname(os.path.abspath(__file__))
    os.chdir(here)
    do_update = "--update" in sys.argv
    do_web = "--no-web" not in sys.argv

    missing = [p for p in SEGMENTS if not os.path.isfile(p)]
    if missing:
        print("缺少分片：")
        for p in missing:
            print("   " + p)
        return 1

    tmp = OUT + ".tmp"
    h = hashlib.md5()
    total = 0
    audio_blocks = []
    audio_manifest = []

    def emit(out, data):
        nonlocal total
        out.write(data)
        h.update(data)
        total += len(data)

    last = SEGMENTS[-1]
    anchor = "src/30_game_head.js"
    # 预先解析音频条目（音频分片本身不写入主脚本）
    for p in SEGMENTS:
        if p in AUDIO_SPECS:
            var, group = AUDIO_SPECS[p]
            for key, url in iter_audio_entries(p, var):
                eid = "fh-a-%d" % len(audio_blocks)
                audio_blocks.append((eid, url))
                audio_manifest.append([group, key, eid])
    with open(tmp, "wb") as out:
        for p in SEGMENTS:
            if p == anchor and audio_manifest:
                # 音频纯文本块放在主脚本之前：解析阶段就能一次性读完，不与加载逻辑抢主线程
                emit(out, ("<script>window.__FH_AUDIO=%s;</script>\n" % json.dumps(audio_manifest, separators=(",", ":"))).encode("utf-8"))
                for eid, url in audio_blocks:
                    emit(out, ('<script type="text/plain" id="%s">%s</script>\n' % (eid, url)).encode("utf-8"))
            if p == last:
                with open(p, "rb") as f:
                    tail = f.read()
                cut = tail.rindex(b"</body>")
                emit(out, tail[:cut])
                emit(out, tail[cut:])
                continue
            if p in AUDIO_SPECS:
                continue
            with open(p, "rb") as f:
                while True:
                    chunk = f.read(1 << 20)
                    if not chunk:
                        break
                    emit(out, chunk)

    digest = h.hexdigest()
    print("合并完成：%.2f MB，MD5 = %s" % (total / 1e6, digest))
    if do_update:
        update_expect(digest)
        os.replace(tmp, OUT)
        print("已更新 EXPECT_MD5 并生成 %s" % OUT)
        if do_web:
            build_web()
        return 0
    if digest != EXPECT_MD5:
        os.remove(tmp)
        print("校验失败 ✗ 分片与预期不一致，请确认是否改动过 src/ 或 assets/。")
        print("若改动是刻意为之，请运行 python3 build.py --update 更新校验值。")
        return 2

    os.replace(tmp, OUT)
    print("校验通过 ✓ 已生成 %s（可直接双击游玩）" % OUT)
    if do_web:
        build_web()
    return 0


if __name__ == "__main__":
    sys.exit(main())
