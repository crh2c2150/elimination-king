#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 src/ 与 assets/ 合并成单文件游戏：淘汰之王.html，并用 MD5 校验完整性。"""
import hashlib
import os
import sys

EXPECT_MD5 = "66bf18dc97903dca2c9c4d34c3c4bf44"
OUT = "淘汰之王.html"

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
    "assets/w15_detail.b64",
    "assets/w15_mask.b64",
    "assets/w15_biome.b64",
    "assets/w17_height.b64",
    "src/60_game_tail.js",
]


def update_expect(digest):
    path = os.path.abspath(__file__)
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    start = text.index('EXPECT_MD5 = "') + len('EXPECT_MD5 = "')
    end = text.index('"', start)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text[:start] + digest + text[end:])


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    os.chdir(here)
    do_update = "--update" in sys.argv

    missing = [p for p in SEGMENTS if not os.path.isfile(p)]
    if missing:
        print("缺少分片：")
        for p in missing:
            print("   " + p)
        return 1

    tmp = OUT + ".tmp"
    h = hashlib.md5()
    total = 0
    with open(tmp, "wb") as out:
        for p in SEGMENTS:
            with open(p, "rb") as f:
                while True:
                    chunk = f.read(1 << 20)
                    if not chunk:
                        break
                    out.write(chunk)
                    h.update(chunk)
                    total += len(chunk)

    digest = h.hexdigest()
    print("合并完成：%.2f MB，MD5 = %s" % (total / 1e6, digest))
    if do_update:
        update_expect(digest)
        os.replace(tmp, OUT)
        print("已更新 EXPECT_MD5 并生成 %s" % OUT)
        return 0
    if digest != EXPECT_MD5:
        os.remove(tmp)
        print("校验失败 ✗ 分片与预期不一致，请确认是否改动过 src/ 或 assets/。")
        print("若改动是刻意为之，请运行 python3 build.py --update 更新校验值。")
        return 2

    os.replace(tmp, OUT)
    print("校验通过 ✓ 已生成 %s（可直接双击游玩）" % OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
