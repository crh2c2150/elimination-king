#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 src/ 与 assets/ 合并成单文件游戏：淘汰之王.html，并用 MD5 校验完整性。"""
import base64
import hashlib
import json
import os
import re
import sys

EXPECT_MD5 = "95271ca3583f3557f0d4b471f96dab0f"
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


def build_web():
    web = "web"
    os.makedirs(web, exist_ok=True)
    tmp = os.path.join(web, "index.html.tmp")
    h = hashlib.md5()
    total = 0
    with open(tmp, "wb") as out:
        for p in SEGMENTS:
            if p in AUDIO_SEGMENTS:
                if p != AUDIO_SEGMENTS[0]:
                    continue
                data = AUDIO_STUB.encode("utf-8")
            else:
                with open(p, "rb") as f:
                    data = f.read()
            out.write(data)
            h.update(data)
            total += len(data)
    os.replace(tmp, os.path.join(web, "index.html"))
    audio = make_audio_js().encode("utf-8")
    with open(os.path.join(web, "audio.js"), "wb") as f:
        f.write(audio)
    print("web 版：index.html %.2f MB + audio.js %.2f MB = %.2f MB，MD5(index) = %s"
          % (total / 1e6, len(audio) / 1e6, (total + len(audio)) / 1e6, h.hexdigest()))


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    os.chdir(here)
    do_update = "--update" in sys.argv
    do_web = "--web" in sys.argv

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
