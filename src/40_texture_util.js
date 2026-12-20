
                /* 分包构建里贴图是独立文件、可能还没到：typeof 判空后跳过，
                   真正的合并由 data/tex6.js 末尾那条幂等语句完成 */
                if (typeof TEX_B64 !== 'undefined' && typeof TEX_B64_EXTRA3 !== 'undefined')
                    for (var _te3 in TEX_B64_EXTRA3) TEX_B64[_te3] = TEX_B64_EXTRA3[_te3];

            var terrainPatterns = {};
            var TEX_DEFS = {
                asphalt: { base: '#232326', dots: ['#1a1a1c', '#2c2c30', '#38383c'], n: 2400, r: 1.5 },
                dirt:    { base: '#5a4526', dots: ['#4a381e', '#6a5430', '#7a6038'], n: 2000, r: 1.8 },
                grass:   { base: '#2c4a1e', dots: ['#233d18', '#385c26', '#466c2e', '#1e3612'], n: 2600, r: 1.5, blade: true },
                sand:    { base: '#a8874e', dots: ['#987a44', '#b8975e', '#c8a76e'], n: 2200, r: 1.7 },
                snow:    { base: '#d8e4ee', dots: ['#c8d8e8', '#e8f2fa', '#b8cce0'], n: 2000, r: 1.8 },
                mountain:{ base: '#4a3826', dots: ['#3e2e1e', '#5a4632', '#66503a'], n: 2400, r: 2.0 },
                hill:    { base: '#33531f', dots: ['#2a481a', '#3f6328', '#4a7030'], n: 2400, r: 1.6, blade: true },
                plateau: { base: '#7a6a44', dots: ['#6a5c3a', '#8a7a52', '#95855c'], n: 2200, r: 1.8 },
                forest:  { base: '#2c3a1c', dots: ['#223016', '#3a4a26', '#4a3c20', '#5a4a28'], n: 2800, r: 1.9 },
                gravel:  { base: '#6e6a60', dots: ['#5c584e', '#7e7a70', '#8a867c', '#4e4a42'], n: 3000, r: 2.1 },
                mud:     { base: '#42361f', dots: ['#362c18', '#50422a', '#5c4c30'], n: 2400, r: 2.2 },
                water:   { base: '#2b6f9e', dots: ['#25618c', '#3580b0', '#3d8cbf', '#7fc4e8'], n: 1400, r: 2.4, wave: true }
            };
            var TEX_PHOTO_MAP = {
                asphalt: 'asphalt', dirt: 'dirt', grass: 'grass', sand: 'sand',
                snow: 'snow', mountain: 'rock', hill: 'grass', plateau: 'gravel',
                forest: 'forest_floor', gravel: 'gravel', mud: 'dirt'
            };
            TEX_PHOTO_MAP.asphalt = 'city_asphalt';
                TEX_PHOTO_MAP.mountain = 'alpine_rock';
                TEX_PHOTO_MAP.forest = 'jungle_ground';
                function loadRealTerrainTextures() {
                if (typeof TEX_B64 === 'undefined') return;
                var types = Object.keys(TEX_PHOTO_MAP);
                types.forEach(function(type) {
                    var key = TEX_PHOTO_MAP[type];
                    if (!TEX_B64[key]) return;
                    var img = new Image();
                    img.onload = function() {
                        try { terrainPatterns[type] = ctx.createPattern(img, 'repeat'); } catch (e) {}
                    };
                    img.src = TEX_B64[key];
                });
            }

            var photoPatterns = {};
            var photoPatternReq = {};
            function getPhotoPattern(key) {
                if (photoPatterns[key]) return photoPatterns[key];
                if (typeof TEX_B64 === 'undefined' || !TEX_B64[key]) return null;
                if (photoPatternReq[key]) return null;
                photoPatternReq[key] = true;
                var img = new Image();
                img.onload = function() {
                    try { photoPatterns[key] = ctx.createPattern(img, 'repeat'); } catch (e) {}
                };
                img.src = TEX_B64[key];
                return null;
            }
            function paintOverlay(key, alpha, tilePx, ox, oy) {
                var pat = getPhotoPattern(key);
                if (!pat || alpha <= 0.02) return false;
                if (typeof pat.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
                    var s = Math.max(0.04, tilePx / TEX_SIZE);
                    try { pat.setTransform(new DOMMatrix([s, 0, 0, s, ox, oy])); } catch (e) {}
                }
                ctx.globalAlpha = alpha;
                ctx.fillStyle = pat;
                return true;
            }

            var TEX_IMG_CACHE = {};
            var TEX_IMG_CB = {};
            var TEX_IMG_FAILED = {};
            function flushTexImgCb(key) {
                var cbs = TEX_IMG_CB[key];
                delete TEX_IMG_CB[key];
                if (cbs) for (var i = 0; i < cbs.length; i++) { try { cbs[i](); } catch (e) {} }
            }
            function getTexImg(key) {
                var img = TEX_IMG_CACHE[key];
                if (img) return (img.complete && img.naturalWidth > 0) ? img : null;
                if (typeof TEX_B64 === 'undefined' || !TEX_B64[key]) return null;
                img = new Image();
                img.onload = function() { flushTexImgCb(key); };
                img.onerror = function() { TEX_IMG_FAILED[key] = true; flushTexImgCb(key); };
                img.src = TEX_B64[key];
                TEX_IMG_CACHE[key] = img;
                return null;
            }
            function onTexImgReady(key, cb) {
                if (TEX_IMG_FAILED[key]) { cb(); return; }
                if (getTexImg(key)) { cb(); return; }
                (TEX_IMG_CB[key] = TEX_IMG_CB[key] || []).push(cb);
            }
            var PHOTO_TEX_CACHE = {};
            var _lumCv = null, _lumCx = null;
            /* 用 64×64 缩略图估算平均亮度，替代整幅逐像素扫描（快数十倍） */
            function estimateLuminance(img) {
                try {
                    if (!_lumCv) {
                        _lumCv = document.createElement('canvas');
                        _lumCv.width = _lumCv.height = 64;
                        _lumCx = _lumCv.getContext('2d', { willReadFrequently: true });
                    }
                    _lumCx.clearRect(0, 0, 64, 64);
                    _lumCx.drawImage(img, 0, 0, 64, 64);
                    var d = _lumCx.getImageData(0, 0, 64, 64).data;
                    var s = 0;
                    for (var i = 0; i < d.length; i += 4) s += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
                    var a = s / 4096;
                    return a > 1 ? a : 128;
                } catch (e) { return 128; }
            }
            function makePhotoTex(key, targetLum, rep, gray, res, ct) {
                var R = res || 512;
                var ck = key + '|' + targetLum + '|' + (rep ? rep[0] + 'x' + rep[1] : '') + '|' + (gray ? 1 : 0) + '|' + R + '|' + (ct || '');
                var hit = PHOTO_TEX_CACHE[ck];
                if (hit) return hit;
                var img = getTexImg(key);
                if (!img || typeof THREE === 'undefined') return null;
                try {
                    var c = document.createElement('canvas'); c.width = c.height = R;
                    var g = c.getContext('2d', { willReadFrequently: true });
                    g.imageSmoothingEnabled = true;
                    g.imageSmoothingQuality = 'high';
                    g.drawImage(img, 0, 0, R, R);
                    var id = g.getImageData(0, 0, R, R), d = id.data;
                    var avg = estimateLuminance(img);
                    var CT = ct || 1.55;
                    for (var j = 0; j < d.length; j += 4) {
                        var r = targetLum + (d[j] - avg) * CT, gg = targetLum + (d[j + 1] - avg) * CT, bb = targetLum + (d[j + 2] - avg) * CT;
                        if (gray) { var lum = r * 0.3 + gg * 0.59 + bb * 0.11; r = gg = bb = lum; }
                        d[j] = r < 0 ? 0 : r > 255 ? 255 : r; d[j + 1] = gg < 0 ? 0 : gg > 255 ? 255 : gg; d[j + 2] = bb < 0 ? 0 : bb > 255 ? 255 : bb;
                    }
                    g.putImageData(id, 0, 0);
                    var t = new THREE.CanvasTexture(c);
                    t.anisotropy = 16;
                    if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); }
                    PHOTO_TEX_CACHE[ck] = t;
                    return t;
                } catch (e) { return null; }
            }
            function refreshPhotoMeshTextures() {
                if (typeof THREE === 'undefined' || typeof T3 === 'undefined' || !T3) return;
                try {
                    /* 地表灰度照片：压低亮度与高光对比 —— 之前 228/1.55 把砾石照片的
                       亮石子放大成大片白斑，地表显得苍白脏花；
                       现在整体更暗更沉，石子只留轻微颗粒 */
                    var gt2 = makePhotoTex('gravel', 178, [T3_SEG, T3_SEG], true, 0, 0.82);
                    if (gt2 && T3.terrain) { T3.terrain.material.map = gt2; T3.terrain.material.needsUpdate = true; }
                    var bt2 = makePhotoTex('bark', 214, [1, 2]);
                    if (bt2 && T3.trunk) { T3.trunk.material.map = bt2; T3.trunk.material.needsUpdate = true; }
                    var ltKey = (typeof TEX_B64 !== 'undefined' && TEX_B64['leaf_close']) ? 'leaf_close' : 'leaves';
                    var lt2 = makePhotoTex(ltKey, 218, [2, 2]);
                    if (lt2) for (var li = 0; li < 3; li++) {
                        if (T3.leaf[li]) { T3.leaf[li].material.map = lt2; T3.leaf[li].material.needsUpdate = true; }
                    }
                    if (typeof _wallTexCache !== 'undefined') _wallTexCache = {};
                    var rt2 = makePhotoTex('roof_tile', 214, [2, 2]);
                    for (var i = 0; i < T3.blds.length; i++) {
                        var m = T3.blds[i], b = m.userData && m.userData.bld;
                        if (!b || !m.material) continue;
                        if (m.userData.isRoof) {
                            if (rt2) { m.material.map = rt2; m.material.needsUpdate = true; }
                        } else if (m.material.map) {
                            var nt = buildingWallTex(b);
                            if (nt) { m.material.map = nt; m.material.needsUpdate = true; }
                        }
                    }
                    refreshBillboardTextures();
                } catch (e) {}
            }
            var MODEL_TEX_KEYS = ['tire_tread', 'paint_normal', 'leather', 'brushed_metal',
                                  'glass_streak', 'ground_normal', 'carbon_gloss', 'headlight_lens'];
            var _rawTexCache = {};
            function rawTex(key, repX, repY) {
                if (_rawTexCache[key]) return _rawTexCache[key];
                if (typeof THREE === 'undefined' || typeof TEX_B64 === 'undefined' || !TEX_B64[key]) return null;
                var img = getTexImg(key);
                if (!img) return null;
                var t = new THREE.Texture(img);
                t.wrapS = t.wrapT = THREE.RepeatWrapping;
                t.repeat.set(repX || 1, repY === undefined ? (repX || 1) : repY);
                t.anisotropy = 16;
                t.needsUpdate = true;
                _rawTexCache[key] = t;
                return t;
            }
            function setMatMap(key, tex, prop, opts) {
                var m = _carMat[key];
                if (!m || !tex) return;
                m[prop] = tex;
                if (opts) for (var k in opts) {
                    if (k === 'color' && window.__USE_GL) {
                        /* 软件光栅化器把数字颜色算成 NaN → 纯黑（且雾也被 NaN 吃掉）；
                           WebGL 下必须显式等价：纯黑 + 关雾 + 关金属高光 */
                        m.color = opts[k] ? new THREE.Color(0, 0, 0) : new THREE.Color(1, 1, 1);
                        if (m.metalness !== undefined) m.metalness = 1;
                        if (m.emissive && m.emissive.isColor) m.emissive.setRGB(0, 0, 0);
                        if (m.clearcoat !== undefined) m.clearcoat = 0;
                        if (m.fog !== false) { m.fog = false; m.needsUpdate = true; }
                    } else {
                        m[k] = opts[k];
                    }
                }
                m.needsUpdate = true;
            }
            function applyModelTextures() {
                if (typeof THREE === 'undefined') return;
                try {
                    setMatMap('tire2', rawTex('tire_tread', 3, 1), 'map', { color: 0xffffff });
                    setMatMap('rim2', rawTex('brushed_metal', 2, 2), 'map', { color: 0xffffff, roughness: 0.3 });
                    setMatMap('inner', rawTex('leather', 3, 3), 'map', { color: 0xffffff });
                    setMatMap('spoilm', rawTex('carbon_gloss', 4, 4), 'map', { color: 0xffffff });
                    setMatMap('bump2', rawTex('carbon_gloss', 4, 4), 'map', { color: 0xffffff });
                    setMatMap('headd', rawTex('headlight_lens', 1, 1), 'map', { color: 0xffffff });
                    setMatMap('glass2', rawTex('glass_streak', 2, 2), 'roughnessMap', { roughness: 0.55 });
                    var pImg = getTexImg('paint_normal');
                    if (pImg && _flakeNormal && _flakeNormal.image !== pImg) {
                        _flakeNormal.image = pImg;
                        _flakeNormal.repeat.set(6, 3);
                        _flakeNormal.needsUpdate = true;
                    }
                    var gN = rawTex('ground_normal', T3_SEG, T3_SEG);
                    if (gN && typeof T3 !== 'undefined' && T3.terrain) {
                        T3.terrain.material.normalMap = gN;
                        T3.terrain.material.normalScale = new THREE.Vector2(0.55, 0.55);
                        T3.terrain.material.needsUpdate = true;
                    }
                } catch (e) {}
            }
            var MODEL_TEX_READY = false;
            function preloadModelTextures() {
                if (typeof TEX_B64 === 'undefined') return;
                var need = MODEL_TEX_KEYS.filter(function(k) { return !!TEX_B64[k]; });
                if (!need.length) return;
                var remain = need.length;
                function one() { remain--; if (remain <= 0) { MODEL_TEX_READY = true; applyModelTextures(); } }
                need.forEach(function(k) { onTexImgReady(k, one); });
            }

            function preloadPhotoTextures() {
                if (typeof TEX_B64 === 'undefined') return;
                var keys = ['gravel', 'bark', 'leaves', 'roof_tile', 'brick', 'concrete', 'plaster', 'stucco', 'wood',
                            'brick_building', 'glass_facade', 'concrete_wall', 'corrugated_metal', 'wood_plank',
                            'rock_cliff', 'neon_signwall', 'neon_graffiti', 'metal_grate', 'marble_plaza',
                            'sky_clouds', 'aurora_night', 'banner_race', 'confetti_party', 'leaf_close',
                            'race_stripes', 'flame_paint', 'camo_craft', 'carbon_fiber', 'tire_sidewall'];
                var need = keys.filter(function(k) { return !!TEX_B64[k]; });
                var remain = need.length;
                if (!remain) { refreshPhotoMeshTextures(); return; }
                var queued = false;
                function one() {
                    remain--;
                    if (remain <= 0) { queued = false; refreshPhotoMeshTextures(); return; }
                    if (queued) return;
                    queued = true;
                    setTimeout(function() { queued = false; refreshPhotoMeshTextures(); }, 80);
                }
                need.forEach(function(k) { onTexImgReady(k, one); });
            }
            function wrapDot(g, x, y, r) {
                var s = TEX_SIZE;
                var xs = x < r ? [0, s] : (x > s - r ? [0, -s] : [0]);
                var ys = y < r ? [0, s] : (y > s - r ? [0, -s] : [0]);
                for (var i = 0; i < xs.length; i++)
                    for (var j = 0; j < ys.length; j++) {
                        g.beginPath();
                        g.arc(x + xs[i], y + ys[j], r, 0, Math.PI * 2);
                        g.fill();
                    }
            }
            function buildTerrainTextures() {
                for (var type in TEX_DEFS) {
                    var def = TEX_DEFS[type];
                    var cv = document.createElement('canvas');
                    cv.width = cv.height = TEX_SIZE;
                    var g = cv.getContext('2d');
                    g.fillStyle = def.base;
                    g.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
                    for (var i = 0; i < def.n; i++) {
                        var x = Math.random() * TEX_SIZE;
                        var y = Math.random() * TEX_SIZE;
                        g.fillStyle = def.dots[(Math.random() * def.dots.length) | 0];
                        g.globalAlpha = 0.25 + Math.random() * 0.5;
                        wrapDot(g, x, y, def.r * (0.4 + Math.random() * 0.9));
                    }
                    if (def.blade) {
                        for (var b = 0; b < 420; b++) {
                            var bx = Math.random() * TEX_SIZE;
                            var by = Math.random() * TEX_SIZE;
                            var light = Math.random() < 0.5;
                            g.strokeStyle = light ? '#4a7a34' : '#1c3212';
                            g.globalAlpha = 0.35 + Math.random() * 0.45;
                            g.lineWidth = 1;
                            var dxs = bx < 4 ? [0, TEX_SIZE] : (bx > TEX_SIZE - 4 ? [0, -TEX_SIZE] : [0]);
                            var dys = by < 6 ? [0, TEX_SIZE] : (by > TEX_SIZE - 6 ? [0, -TEX_SIZE] : [0]);
                            for (var xi = 0; xi < dxs.length; xi++)
                                for (var yi = 0; yi < dys.length; yi++) {
                                    var px = bx + dxs[xi], py = by + dys[yi];
                                    g.beginPath();
                                    g.moveTo(px, py);
                                    g.lineTo(px + (Math.random() - 0.5) * 2.5, py - 3 - Math.random() * 4);
                                    g.stroke();
                                }
                        }
                    }
                    if (def.wave) {
                        for (var wv = 0; wv < 46; wv++) {
                            var wy0 = Math.random() * TEX_SIZE;
                            g.strokeStyle = wv % 3 === 0 ? 'rgba(190,230,255,0.5)' : 'rgba(140,200,240,0.32)';
                            g.globalAlpha = 0.3 + Math.random() * 0.5;
                            g.lineWidth = 1 + Math.random() * 1.6;
                            g.beginPath();
                            var wx0 = Math.random() * TEX_SIZE;
                            g.moveTo(wx0, wy0);
                            g.quadraticCurveTo(wx0 + TEX_SIZE * 0.2, wy0 + (Math.random() - 0.5) * 6,
                                wx0 + TEX_SIZE * 0.45, wy0);
                            g.stroke();
                            if (wx0 > TEX_SIZE * 0.55) {
                                g.beginPath();
                                g.moveTo(wx0 - TEX_SIZE, wy0);
                                g.quadraticCurveTo(wx0 - TEX_SIZE * 0.8, wy0 + (Math.random() - 0.5) * 6,
                                    wx0 - TEX_SIZE * 0.55, wy0);
                                g.stroke();
                            }
                        }
                        g.globalAlpha = 0.5;
                        for (var sp = 0; sp < 60; sp++) {
                            g.fillStyle = 'rgba(230,246,255,0.7)';
                            g.beginPath();
                            g.arc(Math.random() * TEX_SIZE, Math.random() * TEX_SIZE, 0.6 + Math.random() * 1.4, 0, Math.PI * 2);
                            g.fill();
                        }
                    }
                    g.globalAlpha = 1;
                    terrainPatterns[type] = ctx.createPattern(cv, 'repeat');
                }
            }
            var texBuilt = false;

            var stars = [];
            for (var si = 0; si < 140; si++) {
                stars.push({ x: Math.random(), y: Math.random() * 0.92, s: 0.6 + Math.random() * 1.6, p: Math.random() * 6.28 });
            }
            var cloudSprites = [];
            function buildClouds() {
                for (var i = 0; i < 4; i++) {
                    var w = 260 + i * 70, h = 90 + i * 16;
                    var cv = document.createElement('canvas');
                    cv.width = w; cv.height = h;
                    var g = cv.getContext('2d');
                    for (var b = 0; b < 9; b++) {
                        var r = h * (0.18 + Math.random() * 0.22);
                        var cx = r + 4 + Math.random() * (w - 2 * r - 8);
                        var cy = r + 4 + Math.random() * (h - 2 * r - 8);
                        var gr = g.createRadialGradient(cx, cy - r * 0.3, r * 0.1, cx, cy, r);
                        gr.addColorStop(0, 'rgba(255,255,255,0.95)');
                        gr.addColorStop(0.6, 'rgba(255,255,255,0.55)');
                        gr.addColorStop(1, 'rgba(255,255,255,0)');
                        g.fillStyle = gr;
                        g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
                    }
                    g.globalCompositeOperation = 'destination-in';
                    var fade = g.createLinearGradient(0, 0, 0, h);
                    fade.addColorStop(0, 'rgba(0,0,0,0)');
                    fade.addColorStop(0.3, 'rgba(0,0,0,1)');
                    fade.addColorStop(0.7, 'rgba(0,0,0,1)');
                    fade.addColorStop(1, 'rgba(0,0,0,0)');
                    g.fillStyle = fade;
                    g.fillRect(0, 0, w, h);
                    var fadeX = g.createLinearGradient(0, 0, w, 0);
                    fadeX.addColorStop(0, 'rgba(0,0,0,0)');
                    fadeX.addColorStop(0.18, 'rgba(0,0,0,1)');
                    fadeX.addColorStop(0.82, 'rgba(0,0,0,1)');
                    fadeX.addColorStop(1, 'rgba(0,0,0,0)');
                    g.fillStyle = fadeX;
                    g.fillRect(0, 0, w, h);
                    g.globalCompositeOperation = 'source-over';
                    cloudSprites.push(cv);
                }
            }
            var clouds = [];
            for (var ci = 0; ci < 8; ci++) {
                clouds.push({ x: Math.random(), y: 0.08 + Math.random() * 0.7, s: 0.5 + Math.random() * 1.1, spd: 0.004 + Math.random() * 0.01, spr: ci % 4 });
            }
            buildClouds();

            function drawSkyExtras(colors) {
                var starA = 1 - colors.sunIntensity * 1.5;
                if (starA > 0.03) {
                    for (var i = 0; i < stars.length; i++) {
                        var st = stars[i];
                        var tw = 0.55 + 0.45 * Math.sin(time * 2 + st.p);
                        ctx.fillStyle = 'rgba(255,255,255,' + (starA * tw * 0.9).toFixed(3) + ')';
                        ctx.fillRect(st.x * W, st.y * HORIZON_Y, st.s, st.s);
                    }
                    var mx = W * (1 - colors.sunX), my = HORIZON_Y * 0.16;
                    var mr = 16 + 8 * (1 - colors.sunIntensity);
                    var mg = ctx.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 4);
                    mg.addColorStop(0, 'rgba(220,230,255,' + (0.35 * starA) + ')');
                    mg.addColorStop(1, 'rgba(220,230,255,0)');
                    ctx.fillStyle = mg;
                    ctx.beginPath(); ctx.arc(mx, my, mr * 4, 0, Math.PI * 2); ctx.fill();
                    ctx.fillStyle = 'rgba(235,240,250,' + Math.min(1, starA + 0.25) + ')';
                    ctx.beginPath(); ctx.arc(mx, my, mr, 0, Math.PI * 2); ctx.fill();
                    ctx.fillStyle = 'rgba(190,200,220,0.35)';
                    ctx.beginPath(); ctx.arc(mx - mr * 0.3, my - mr * 0.2, mr * 0.22, 0, Math.PI * 2); ctx.fill();
                    ctx.beginPath(); ctx.arc(mx + mr * 0.25, my + mr * 0.3, mr * 0.16, 0, Math.PI * 2); ctx.fill();
                }
                var cloudA = 0.22 + 0.5 * Math.min(1, colors.sunIntensity + 0.15);
                for (var c = 0; c < clouds.length; c++) {
                    var cl = clouds[c];
                    cl.x += cl.spd * 0.03;
                    if (cl.x > 1.25) cl.x = -0.25;
                    var img = cloudSprites[cl.spr];
                    var cw = img.width * cl.s * (W / 1400 + 0.6);
                    var ch = img.height * cl.s * (W / 1400 + 0.6);
                    var cx2 = cl.x * W - cw / 2;
                    var cy2 = cl.y * HORIZON_Y - ch / 2;
                    if (cx2 > W || cx2 + cw < 0) continue;
                    ctx.globalAlpha = cloudA * (0.5 + 0.5 * cl.s / 1.6);
                    ctx.drawImage(img, cx2, cy2, cw, ch);
                    ctx.globalAlpha = 1;
                }
            }

            function drawSkidMarks() {
                if (!skidMarks.length) return;
                ctx.lineCap = 'round';
                ctx.strokeStyle = 'rgba(30,26,22,1)';
                for (var i = 0; i < skidMarks.length; i++) {
                    var m = skidMarks[i];
                    var a = m.life;
                    if (a < 0.05) continue;
                    var dx = Math.sin(m.a), dz = Math.cos(m.a);
                    var hx = dx * 1.1, hz = dz * 1.1;
                    var gy = groundH(m.x, m.z);
                    var s1 = worldToScreen(m.x - hx, m.z - hz, gy);
                    if (!s1 || s1.dist > VIEW_DIST) continue;
                    var s2 = worldToScreen(m.x + hx, m.z + hz, gy);
                    if (!s2) continue;
                    ctx.globalAlpha = a * 0.3;
                    ctx.lineWidth = Math.max(0.9, s1.scale * 0.3);
                    ctx.beginPath();
                    ctx.moveTo(s1.x, s1.y);
                    ctx.lineTo(s2.x, s2.y);
                    ctx.stroke();
                }
                ctx.globalAlpha = 1;
            }

            