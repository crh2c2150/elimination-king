
        (function() {
            'use strict';

            /* 老浏览器可能没有 performance（IE9 / 旧安卓）：先装一个兜底对象，
               后面所有 performance.now() 调用在任何浏览器里都不会抛错 */
            if (!window.performance || typeof window.performance.now !== 'function') {
                var _perfFallback = { now: function () { return Date.now(); } };
                try {
                    Object.defineProperty(window, 'performance',
                        { value: _perfFallback, configurable: true, writable: true });
                } catch (ePerf1) {
                    try { window.performance = _perfFallback; } catch (ePerf2) { /* 个别浏览器锁死则由调用点兜底 */ }
                }
            }

            /* GPU 能力探测 + 材质颜色兜底：必须在任何材质被创建之前完成。
               探测本身推迟到 initThree 开头执行（见60_game_tail.js），
               避免在首屏关键路径上阻塞数秒；setValues 补丁按需读取 __USE_GL，
               此时还没有任何材质被创建，语义与提前探测完全一致。 */
            window.__USE_GL = false;
            window.__GL_PROBE = null;
            window.__GL_PROBED = false;
            if (!window.__colorFixHooked && window.THREE && THREE.Material && THREE.Material.prototype && THREE.Material.prototype.setValues) {
                window.__colorFixHooked = true;
                var _origSV0 = THREE.Material.prototype.setValues;
                THREE.Material.prototype.setValues = function (vals) {
                    var r = _origSV0.call(this, vals);
                    if (window.__USE_GL && this.color && !(isFinite(this.color.r) && isFinite(this.color.g) && isFinite(this.color.b))) {
                        /* 软件光栅化器里这类材质逐像素算出 NaN、最终落成纯黑；WebGL 下必须显式等价处理 */
                        this.color.setRGB(0, 0, 0);
                        if (this.emissive && this.emissive.isColor) this.emissive.setRGB(0, 0, 0);
                        if (this.metalness !== undefined) this.metalness = 1;
                        if (this.specular && this.specular.isColor) this.specular.setRGB(0, 0, 0);
                        if (this.clearcoat !== undefined) this.clearcoat = 0;
                    }
                    return r;
                };
            }

            var IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

            var GRID_RES = 320;
            var TERRAIN_CELL = 75;
            var MAX_DPR = Math.min(window.devicePixelRatio || 1, 2);
            var VIEW_DIST = 1100;
            var TREE_COUNT = 3000;
            var BUILDING_COUNT = 330;
            var TOTAL_OPP = 49;
            var RENDER_RANGE = 13;
            var BILLBOARD_COUNT = 90;

            var canvas = document.getElementById('game-canvas');
            var ctx = canvas.getContext('2d', { desynchronized: true });
            var mmCanvas = document.getElementById('minimap');
            var mmCtx = mmCanvas.getContext('2d');

            var DPR = MAX_DPR;
            var W = 0, H = 0;
            var HORIZON_Y = 0;
            var FOCAL = 0;
            var CAM_BACK = 9.2;

            function resizeCanvas() {
                W = window.innerWidth;
                H = window.innerHeight;
                canvas.width = W * DPR;
                canvas.height = H * DPR;
                canvas.style.width = W + 'px';
                canvas.style.height = H + 'px';
                ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
                HORIZON_Y = H * 0.40;
                FOCAL = W * 0.9;
                if (three3dReady && threeRenderer) {
                    threeRenderer.setSize(W, H, false);
                    applyCamShift();
                }
            }
            resizeCanvas();
            window.addEventListener('resize', resizeCanvas);
            window.addEventListener('orientationchange', function() { setTimeout(resizeCanvas, 200); });

            var elTerrainVal = document.getElementById('terrain-val');
            var elSpeedNum = document.getElementById('speed-num');
            var elRpmFill = document.getElementById('rpm-fill');
            var elGearNum = document.getElementById('gear-num');

            var TERRAIN = {
                asphalt: { name: '柏油路', color: '#26282e', lineColor: '#c8c2b4', speedMul: 1.0,  accMul: 1.0,  steerMul: 1.0,  friction: 0.020, grip: 1.0 },
                dirt:    { name: '土路',   color: '#a86a26', lineColor: '#9c8a68', speedMul: 0.85, accMul: 0.9,  steerMul: 0.85, friction: 0.025, grip: 0.75 },
                grass:   { name: '草地',   color: '#5d9138', lineColor: '#6d7a4e', speedMul: 0.7,  accMul: 0.8,  steerMul: 0.9,  friction: 0.030, grip: 0.65 },
                sand:    { name: '沙地',   color: '#efc765', lineColor: '#d6c9a4', speedMul: 0.55, accMul: 0.7,  steerMul: 0.7,  friction: 0.035, grip: 0.5 },
                snow:    { name: '雪地',   color: '#eef5fb', lineColor: '#f4f7fa', speedMul: 0.65, accMul: 0.75, steerMul: 0.6,  friction: 0.040, grip: 0.4 },
                mountain:{ name: '山地',   color: '#6b6259', lineColor: '#8d8478', speedMul: 0.5,  accMul: 0.6,  steerMul: 0.7,  friction: 0.045, grip: 0.55 },
                hill:    { name: '丘陵',   color: '#82a832', lineColor: '#77855a', speedMul: 0.75, accMul: 0.8,  steerMul: 0.85, friction: 0.032, grip: 0.7 },
                plateau: { name: '高原',   color: '#cfa96a', lineColor: '#a89d80', speedMul: 0.9,  accMul: 0.85, steerMul: 0.95, friction: 0.022, grip: 0.85 },
                forest:  { name: '林地',   color: '#2c5a26', lineColor: '#5f6c4a', speedMul: 0.6,  accMul: 0.72, steerMul: 0.78, friction: 0.038, grip: 0.58 },
                gravel:  { name: '碎石',   color: '#9d9a92', lineColor: '#9c988e', speedMul: 0.78, accMul: 0.82, steerMul: 0.8,  friction: 0.030, grip: 0.72 },
                mud:     { name: '泥地',   color: '#3d3020', lineColor: '#7d7059', speedMul: 0.45, accMul: 0.58, steerMul: 0.62, friction: 0.048, grip: 0.42 },
                water:   { name: '河流',   color: '#1a6fa8', lineColor: '#7fc4e8', speedMul: 0.32, accMul: 0.4,  steerMul: 0.5,  friction: 0.075, grip: 0.3 }
            };

            var WORLD_SIZE = 9000;
            var OUTSIDE_LIMIT = 14;
            var AI_FIGHT_INTERVAL = 30;

            var heightGrid = new Float32Array(GRID_RES * GRID_RES);
            var terrainGrid = new Uint8Array(GRID_RES * GRID_RES);
            var TERRAIN_KEYS = ['asphalt', 'dirt', 'grass', 'sand', 'snow', 'mountain', 'hill', 'plateau', 'forest', 'gravel', 'mud', 'water'];
            var TERRAIN_IDX = {};
            for (var _ti = 0; _ti < TERRAIN_KEYS.length; _ti++) TERRAIN_IDX[TERRAIN_KEYS[_ti]] = _ti;

            var mountains = [
                { x: -1750, z: -1250, radius: 1450, peak: 260, name: '鹰嘴峰',   snowLine: 165 },
                { x: 2250,  z: 1000,  radius: 1400, peak: 230, name: '青龙岭',   snowLine: 150 },
                { x: -1000, z: 2250,  radius: 1300, peak: 205, name: '白虎崖',   snowLine: 135 },
                { x: 2600,  z: -2400, radius: 1250, peak: 220, name: '苍狼雪山', snowLine: 145 },
                { x: -2800, z: 2400,  radius: 1350, peak: 195, name: '落日脊',   snowLine: 128 },
                { x: 100,   z: -3200, radius: 1200, peak: 185, name: '北风垭',   snowLine: 122 },
                { x: -3400, z: -300,  radius: 1150, peak: 175, name: '黑石岭',   snowLine: 118 },
                { x: 4350,  z: -4350, radius: 1950, peak: 445, name: '擎天巨峰', snowLine: 270 }
            ];

            var RIVER_BASE_Z = 1500, RIVER_AMP1 = 700, RIVER_AMP2 = 260, RIVER_HW = 125;
            function riverCenterZ(wx) {
                return RIVER_BASE_Z +
                    RIVER_AMP1 * Math.sin(wx * (Math.PI * 4 / (WORLD_SIZE * 2))) +
                    RIVER_AMP2 * Math.sin(wx * (Math.PI * 10 / (WORLD_SIZE * 2)));
            }

            var hills = [
                { x: 500, z: -2000, radius: 750, peak: 46 },
                { x: -3000, z: 500, radius: 700, peak: 42 },
                { x: 3750, z: -750, radius: 800, peak: 50 },
                { x: -2000, z: 3750, radius: 650, peak: 38 },
                { x: 1000, z: 3000, radius: 720, peak: 44 },
                { x: -1200, z: -3600, radius: 680, peak: 40 },
                { x: 3200, z: 3200, radius: 760, peak: 48 },
                { x: -3700, z: -2200, radius: 700, peak: 42 },
                { x: 2400, z: -900, radius: 620, peak: 36 },
                { x: -600, z: 1400, radius: 660, peak: 38 },
                { x: 1800, z: 2100, radius: 640, peak: 40 },
                { x: -2400, z: -1600, radius: 700, peak: 42 }
            ];

            var plateaus = [
                { x: -3500, z: -3000, radius: 1000, height: 64 },
                { x: 4000, z: 3500, radius: 950, height: 58 },
                { x: 1500, z: -3700, radius: 850, height: 52 },
                { x: -4200, z: 1200, radius: 900, height: 60 },
                { x: 600, z: 600, radius: 800, height: 48 }
            ];

            var trees = [];
            var buildings = [];
            var billboards = [];
            var particles = [];
            var skidMarks = [];
            var camShake = 0;
            var frameShakeX = 0, frameShakeY = 0;

            var _rgbCache = {};
            function parseRGB(str) {
                if (_rgbCache[str]) return _rgbCache[str];
                var r, g, b;
                if (str[0] === '#') {
                    var c = str.substr(1);
                    if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
                    r = parseInt(c.substr(0, 2), 16);
                    g = parseInt(c.substr(2, 2), 16);
                    b = parseInt(c.substr(4, 2), 16);
                } else {
                    var m = str.match(/(\d+)\D+(\d+)\D+(\d+)/);
                    if (!m) return [0, 0, 0];
                    r = +m[1]; g = +m[2]; b = +m[3];
                }
                var out = [r, g, b];
                if (str[0] === '#') _rgbCache[str] = out;
                return out;
            }
            function toHex(a) {
                return '#' + [0, 1, 2].map(function(i) {
                    var v = Math.max(0, Math.min(255, Math.round(a[i]))).toString(16);
                    return v.length < 2 ? '0' + v : v;
                }).join('');
            }
            function mixHex(c1, c2, t) {
                if (t <= 0) return c1;
                if (t >= 1) return toHex(parseRGB(c2));
                var a = parseRGB(c1), b = parseRGB(c2);
                return toHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
            }
            function rgbStr(r, g, b) {
                return 'rgb(' + (r < 0 ? 0 : r > 255 ? 255 : r | 0) + ',' +
                    (g < 0 ? 0 : g > 255 ? 255 : g | 0) + ',' +
                    (b < 0 ? 0 : b > 255 ? 255 : b | 0) + ')';
            }
            function addShake(v) { camShake = Math.min(1.2, camShake + v); }

            var sunDir = { x: 0.4, y: 0.8, z: -0.45 };
            var lightMul = 1;
            var fogArr = [136, 187, 238];
            var fogHex = '#88bbee';
            var nightGlow = 0;
            function fogT(dist) {
                var t = (dist - VIEW_DIST * 0.36) / (VIEW_DIST * 0.62);
                if (t < 0) t = 0;
                if (t > 0.92) t = 0.92;
                return t;
            }

            var TEX_SIZE = 256;
            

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

            

                /* 音频 base64 以纯文本块随页面下发，首次播放时才取用，避免启动时的字符串解析开销 */
                var BGM_B64 = window.BGM_B64 = window.BGM_B64 || {};
                var SFX_B64 = window.SFX_B64 = window.SFX_B64 || {};
                var _fhAudioReady = false;
                function ensureAudioB64() {
                    if (_fhAudioReady) return;
                    _fhAudioReady = true;
                    try {
                        var list = window.__FH_AUDIO || [];
                        for (var i = 0; i < list.length; i++) {
                            var el = document.getElementById(list[i][2]);
                            if (!el) continue;
                            var url = el.textContent, g = list[i][0], k = list[i][1];
                            if (g === 'bgm') BGM_B64[k] = url;
                            else if (g === 'bgm2') BGM_B64[k.slice(4)] = url;
                            else if (g === 'sfx') SFX_B64[k] = url;
                            else SFX_B64[k.slice(4)] = url;
                        }
                    } catch (e) {}
                }
            var bgmKey = null, bgmWant = null, bgmSrc = null, bgmG = null;
            var bgmCache = {}, sfxCache = {}, sfxPending = {}, audioHadAlive = null;
            function stopBgmSrc() {
                if (bgmSrc) { try { bgmSrc.stop(); } catch (e) {} try { bgmSrc.disconnect(); } catch (e) {} bgmSrc = null; }
            }
            function playBgm(key) {
                if (SET.musicOn === false) return;
                if (!key || bgmKey === key) return;
                if (!audioInit) initAudio();
                if (!actx || !masterG) return;
                bgmKey = key;
                try { if (actx.state === 'suspended') actx.resume(); } catch (e) {}
                var begin = function (buffer) {
                    if (bgmKey !== key) return;
                    stopBgmSrc();
                    if (!bgmG) { bgmG = actx.createGain(); bgmG.gain.value = SET.musicVol; bgmG.connect(masterG); }
                    bgmSrc = actx.createBufferSource();
                    bgmSrc.buffer = buffer;
                    bgmSrc.loop = true;
                    bgmSrc.connect(bgmG);
                    bgmSrc.start();
                };
                if (bgmCache[key]) { begin(bgmCache[key]); return; }
                ensureAudioB64();
                var url = BGM_B64[key];
                if (!url) { bgmKey = null; return; }
                fhFetchBuf(url)
                    .then(function (ab) { return actx.decodeAudioData(ab); })
                    .then(function (buf) { bgmCache[key] = buf; if (bgmKey === key) begin(buf); })
                    .catch(function () { if (bgmKey === key) bgmKey = null; });
            }
            /* 取二进制：fetch 优先，老浏览器（无 fetch）回落 XHR，保证音效在所有浏览器可用 */
            function fhFetchBuf(url) {
                if (typeof fetch === 'function') {
                    return fetch(url).then(function (r) {
                        if (!r.ok) throw new Error('http ' + r.status);
                        return r.arrayBuffer();
                    });
                }
                return new Promise(function (res, rej) {
                    try {
                        var x = new XMLHttpRequest();
                        x.open('GET', url, true);
                        x.responseType = 'arraybuffer';
                        x.onload = function () {
                            if (x.status >= 200 && x.status < 300) res(x.response);
                            else rej(new Error('http ' + x.status));
                        };
                        x.onerror = function () { rej(new Error('xhr fail')); };
                        x.send();
                    } catch (e) { rej(e); }
                });
            }
            function playSfx(key, vol) {
                if (!soundOn || !audioInit || !actx || !masterG) return;
                ensureAudioB64();
                var url = SFX_B64[key];
                if (!url) return;
                try {
                    var fire = function (buffer) {
                        var s = actx.createBufferSource();
                        s.buffer = buffer;
                        var g = actx.createGain();
                        g.gain.value = (vol === undefined ? 0.7 : vol);
                        s.connect(g); g.connect(masterG);
                        s.start();
                    };
                    if (sfxCache[key]) { fire(sfxCache[key]); return; }
                    if (sfxPending[key]) return;
                    sfxPending[key] = true;
                    fhFetchBuf(url)
                        .then(function (ab) { return actx.decodeAudioData(ab); })
                        .then(function (buf) { sfxCache[key] = buf; sfxPending[key] = false; })
                        .catch(function () { sfxPending[key] = false; });
                } catch (e) {}
            }
            document.addEventListener('pointerdown', function bgmGesture() {
                document.removeEventListener('pointerdown', bgmGesture);
                resumeAudio();
            });
            document.addEventListener('click', function (e) {
                var t = e.target;
                if (t && t.closest && t.closest('button, .menu-btn, .icon-btn, .set-btn')) playSfx('ui', 0.4);
            });

            var soundOn = true;
            var actx = null, audioInit = false;
            var masterG = null, engOsc = null, engOsc2 = null, engFilt = null, engG = null;
            var windG = null, scrG = null;
            function initAudio() {
                if (audioInit) return;
                audioInit = true;
                try {
                    var AC = window.AudioContext || window.webkitAudioContext;
                    if (!AC) return;
                    actx = new AC();
                    masterG = actx.createGain();
                    masterG.gain.value = soundOn ? 1 : 0;
                    masterG.connect(actx.destination);
                    engFilt = actx.createBiquadFilter();
                    engFilt.type = 'lowpass'; engFilt.frequency.value = 800; engFilt.Q.value = 5;
                    engG = actx.createGain(); engG.gain.value = 0;
                    engOsc = actx.createOscillator(); engOsc.type = 'sawtooth'; engOsc.frequency.value = 55;
                    engOsc2 = actx.createOscillator(); engOsc2.type = 'square'; engOsc2.frequency.value = 56;
                    var g2 = actx.createGain(); g2.gain.value = 0.35;
                    engOsc.connect(engG); engOsc2.connect(g2); g2.connect(engG);
                    engG.connect(engFilt); engFilt.connect(masterG);
                    engOsc.start(); engOsc2.start();
                    var len = actx.sampleRate * 2;
                    var buf = actx.createBuffer(1, len, actx.sampleRate);
                    var d = buf.getChannelData(0);
                    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
                    var windSrc = actx.createBufferSource(); windSrc.buffer = buf; windSrc.loop = true;
                    var wf = actx.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 550; wf.Q.value = 0.5;
                    windG = actx.createGain(); windG.gain.value = 0;
                    windSrc.connect(wf); wf.connect(windG); windG.connect(masterG); windSrc.start();
                    var scrSrc = actx.createBufferSource(); scrSrc.buffer = buf; scrSrc.loop = true;
                    var sf = actx.createBiquadFilter(); sf.type = 'bandpass'; sf.frequency.value = 2600; sf.Q.value = 1.4;
                    scrG = actx.createGain(); scrG.gain.value = 0;
                    scrSrc.connect(sf); sf.connect(scrG); scrG.connect(masterG); scrSrc.start();
                } catch (e) {}
            }
            function resumeAudio() {
                initAudio();
                if (actx && actx.state === 'suspended') { try { actx.resume(); } catch (e) {} }
            }
            function updateAudio() {
                if (!audioInit || !actx) return;
                var want2 = 'menu';
                if (gameActive) {
                    if (h2h && h2h.active) want2 = 'chase';
                    else if (gameMode === 'eliminator') want2 = 'race';
                    else if (getTerrainType(player.x, player.z) === 'snow') want2 = 'winter';
                    else {
                        var _bn15 = getBiomeName(player.x, player.z);
                        if (_bn15 === '高山雪原') want2 = 'alpine';
                        else if (_bn15 === '热带雨林') want2 = 'jungle';
                        else if (_bn15 === '现代住宅') want2 = 'neon';
                        else if (_bn15 === '荒漠戈壁') want2 = 'rally';
                        else want2 = (dayProgress < 0.12 || dayProgress > 0.89) ? 'night' : 'day';
                    }
                }
                if (want2 !== bgmWant) { bgmWant = want2; playBgm(want2); }
                if (audioHadAlive !== null && audioHadAlive && !player.alive && gameActive) playSfx('lose', 0.75);
                audioHadAlive = player.alive;
                var t = actx.currentTime;
                var rpm = player.engineRPM || 1000;
                var freq = 26 + rpm * 0.027;
                var running = gameActive && player.alive && soundOn;
                if (engOsc) {
                    engOsc.frequency.setTargetAtTime(freq, t, 0.045);
                    engOsc2.frequency.setTargetAtTime(freq * 1.011, t, 0.045);
                }
                if (engFilt) engFilt.frequency.setTargetAtTime(380 + rpm * 0.42, t, 0.09);
                if (engG) engG.gain.setTargetAtTime(running ? (0.042 + (keys.accel ? 0.062 : 0.012) + rpm / 7500 * 0.03) * SET.engVol : 0, t, 0.07);
                if (windG) windG.gain.setTargetAtTime(running ? Math.min(0.16, Math.pow(Math.abs(player.speed) / player.maxSpeed, 1.3) * 0.19) * SET.windVol : 0, t, 0.15);
                if (scrG) scrG.gain.setTargetAtTime(running ? (player.slipAudio || 0) * 0.11 * SET.windVol : 0, t, 0.06);
            }

            var SET = {
                steerSens: 1,
                steerReturn: 1,
                vol: 1,
                engVol: 1,
                windVol: 1,
                musicVol: 0.7,
                plate: '',
                quality: 2,
                shadow: 2,
                viewDist: 1,
                theme: 'orange',
                musicOn: true,
                adapt: true
            };
            var THEME_CLASS = { neon: 'theme-neon', aurora: 'theme-aurora', rose: 'theme-rose' };
            function loadSettings() {
                try {
                    var raw = localStorage.getItem('fh_settings');
                    if (raw) {
                        var o = JSON.parse(raw);
                        for (var k in SET) if (o[k] !== undefined && typeof o[k] === typeof SET[k]) SET[k] = o[k];
                    }
                } catch (e) {}
                SET.steerSens = Math.min(2, Math.max(0.4, +SET.steerSens || 1));
                SET.plate = String(SET.plate || '').toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 8);
            }
            function saveSettings() {
                try { localStorage.setItem('fh_settings', JSON.stringify(SET)); } catch (e) {}
            }
            function sanitizePlate(v) {
                return String(v || '').toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 8);
            }
            function applyTheme() {
                var b = document.body;
                b.classList.remove('theme-neon', 'theme-aurora', 'theme-rose');
                if (THEME_CLASS[SET.theme]) b.classList.add(THEME_CLASS[SET.theme]);
            }
            function applyVolumes() {
                if (masterG) masterG.gain.value = soundOn ? SET.vol : 0;
                if (bgmG) bgmG.gain.value = SET.musicVol;
            }
            var QUALITY_DPR = [1.0, 1.25, 1.6, 2.2];
            var QUALITY_SHADOW = [0, 1024, 2048, 4096];
            var perfScale = 1;
            function applyQuality() {
                if (!threeRenderer) return;
                var dpr = QUALITY_DPR[SET.quality] || 1.6;
                if (IS_MOBILE) dpr = Math.min(dpr, 1.5);
                dpr *= perfScale;
                try {
                    threeRenderer.setPixelRatio(dpr);
                    threeRenderer.setSize(window.innerWidth, window.innerHeight, false);
                } catch (e) {}
                try {
                    if (T3 && T3.dir && T3.dir.shadow) {
                        var want = SET.shadow === 0 ? 0 : (QUALITY_SHADOW[SET.shadow] || 2048);
                        if (want === 0) {
                            T3.dir.castShadow = false;
                        } else {
                            T3.dir.castShadow = true;
                            var cur = T3.dir.shadow.mapSize.x;
                            if (cur !== want && T3.dir.shadow.map) {
                                T3.dir.shadow.map.dispose();
                                T3.dir.shadow.map = null;
                            }
                            T3.dir.shadow.mapSize.set(want, want);
                        }
                        if (T3.gnd) T3.gnd.receiveShadow = want > 0;
                    }
                } catch (e) {}
                VIEW_DIST = Math.round(1100 * SET.viewDist);
            }

            var PERF_MIN = 0.85, PERF_MAX = 1.6;
            var PERF = { fps: 60, steps: 0, cool: 0, winT: 0, winN: 0, last: 0, applied: 1,
                         lock: 0, probeAt: 0, probeAge: 0, lastGood: 1 };
            var fpsEl = null, onlineFpsEl = null;
            function perfApply() {
                if (Math.abs(perfScale - PERF.applied) < 0.015) return;
                PERF.applied = perfScale;
                applyQuality();
            }
            function perfReset() {
                perfScale = 1; PERF.applied = 1; PERF.steps = 0; PERF.cool = 0; applyQuality();
            }
            function perfTick() {
                if (!fpsEl) fpsEl = document.getElementById('fps-val');
                var t = (window.performance && performance.now) ? performance.now() : Date.now();
                if (PERF.last) {
                    var d = (t - PERF.last) / 1000;
                    if (d > 0 && d < 2) { PERF.winT += d; PERF.winN++; }
                }
                PERF.last = t;
                if (PERF.winT < 1) return;
                var fps = PERF.winN / PERF.winT;
                var sparse = (PERF.winT / PERF.winN) > 0.4;
                PERF.winT = 0; PERF.winN = 0;
                if (fps < 15 && sparse) return;
                PERF.fps = PERF.fps * 0.55 + fps * 0.45;
                var f = Math.round(PERF.fps);
                if (fpsEl && fpsEl._v !== f) {
                    fpsEl._v = f; fpsEl.textContent = f;
                    fpsEl.style.color = f < 50 ? '#ff6b6b' : (f < 60 ? '#ffd257' : '#8effc1');
                }
                if (!onlineFpsEl) onlineFpsEl = document.getElementById('online-fps');
                if (onlineFpsEl && onlineFpsEl._v !== f) {
                    onlineFpsEl._v = f; onlineFpsEl.textContent = '客户端帧率 ' + f + ' FPS';
                }
                if (SET.adapt === false) return;
                if (PERF.cool > 0) { PERF.cool--; return; }
                if (PERF.probeAge > 0) PERF.probeAge--; else PERF.probeAt = 0;
                var s = perfScale;
                if (PERF.fps < 40) {
                    if (PERF.probeAt && s >= PERF.probeAt - 1e-6) {
                        s = PERF.lastGood;
                        PERF.probeAt = 0; PERF.lock = 40; PERF.steps = 0;
                    } else {
                        s = Math.max(PERF_MIN, s * 0.88); PERF.steps = 0;
                    }
                }
                else if (PERF.fps > 58) { if (++PERF.steps >= 2) { s = Math.min(PERF_MAX, s * 1.10); PERF.steps = 0; } }
                else if (PERF.lock > 0) { PERF.lock--; PERF.steps = 0; }
                else if (PERF.fps >= 48) {
                    if (++PERF.steps >= 3) {
                        PERF.lastGood = s;
                        s = Math.min(PERF_MAX, s * 1.12);
                        PERF.probeAt = s; PERF.probeAge = 8; PERF.steps = 0; PERF.cool = 2;
                    }
                }
                else PERF.steps = 0;
                if (s !== perfScale) { perfScale = s; PERF.cool = 1; perfApply(); }
            }
            loadSettings();
            applyTheme();

            var worldGenState = { gy: 0, done: false };
            var postAssetsReady = false;

            function noiseHash(x, y) {
                var n = (x | 0) * 374761393 + (y | 0) * 668265263;
                n = (n ^ (n >>> 13)) >>> 0;
                n = Math.imul(n, 1274126177) >>> 0;
                n = (n ^ (n >>> 16)) >>> 0;
                return n / 4294967296;
            }
            function valueNoise(x, y) {
                var xi = Math.floor(x), yi = Math.floor(y);
                var xf = x - xi, yf = y - yi;
                var u = xf * xf * (3 - 2 * xf);
                var v = yf * yf * (3 - 2 * yf);
                var a = noiseHash(xi, yi), b = noiseHash(xi + 1, yi);
                var c = noiseHash(xi, yi + 1), d = noiseHash(xi + 1, yi + 1);
                return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
            }
            function fbm(x, y, oct) {
                var sum = 0, amp = 0.5, freq = 1, norm = 0;
                for (var i = 0; i < oct; i++) {
                    sum += valueNoise(x * freq, y * freq) * amp;
                    norm += amp;
                    amp *= 0.5;
                    freq *= 2;
                }
                return sum / norm;
            }

            function refineTerrainClassification() {
                var cell = WORLD_SIZE * 2 / GRID_RES;
                var idxMountain = TERRAIN_KEYS.indexOf('mountain');
                var idxDirt = TERRAIN_KEYS.indexOf('dirt');
                var idxGrass = TERRAIN_KEYS.indexOf('grass');
                var idxHill = TERRAIN_KEYS.indexOf('hill');
                var idxSnow = TERRAIN_KEYS.indexOf('snow');
                var idxAsphalt = TERRAIN_KEYS.indexOf('asphalt');
                var idxSand = TERRAIN_KEYS.indexOf('sand');
                var idxPlateau = TERRAIN_KEYS.indexOf('plateau');
                var idxWater = TERRAIN_KEYS.indexOf('water');
                for (var gy = 0; gy < GRID_RES; gy++) {
                    for (var gx = 0; gx < GRID_RES; gx++) {
                        var id = gy * GRID_RES + gx;
                        var t = terrainGrid[id];
                        if (t === idxAsphalt || t === idxSand || t === idxWater) continue;
                        var hL = heightGrid[gy * GRID_RES + Math.max(0, gx - 1)];
                        var hR = heightGrid[gy * GRID_RES + Math.min(GRID_RES - 1, gx + 1)];
                        var hU = heightGrid[Math.max(0, gy - 1) * GRID_RES + gx];
                        var hD = heightGrid[Math.min(GRID_RES - 1, gy + 1) * GRID_RES + gx];
                        var slope = Math.max(Math.abs(hR - hL), Math.abs(hD - hU)) / (2 * cell);
                        var wx = (gx / GRID_RES - 0.5) * WORLD_SIZE * 2;
                        var wz = (gy / GRID_RES - 0.5) * WORLD_SIZE * 2;
                        var h = heightGrid[id];
                        var jitter = fbm(wx * 0.02 + 41.3, wz * 0.02 + 17.9, 3);

                        if (h > 150 && t !== idxSnow) {
                            if (slope > 0.55 || jitter > 0.4) t = idxMountain;
                        } else if (t === idxGrass || t === idxHill) {
                            if (slope > 1.05) t = idxMountain;
                            else if (slope > 0.62 && jitter > 0.35) t = idxDirt;
                            else if (slope < 0.18 && jitter > 0.62 && h > 25) t = idxHill;
                        } else if (t === idxDirt || t === idxMountain) {
                            if (slope < 0.3 && jitter < 0.34 && h < 90) t = idxGrass;
                        } else if (t === idxPlateau) {
                            if (slope > 0.85) t = idxDirt;
                        }
                        terrainGrid[id] = t;
                    }
                }
            }

            function generateWorldChunked(onProgress, onDone) {
                worldGenState.gy = 0;
                worldGenState.done = false;
                if (W15h && W15t) {
                    var idxAsphaltF = TERRAIN_KEYS.indexOf('asphalt');
                    var cellW = WORLD_SIZE * 2 / GRID_RES;
                    var sub = cellW * 0.32;
                    var offs = [-sub, 0, sub];
                    var votes = new Uint8Array(TERRAIN_KEYS.length);
                    for (var fy = 0; fy < GRID_RES; fy++) {
                        var fwy = (fy / GRID_RES - 0.5) * WORLD_SIZE * 2;
                        for (var fx2 = 0; fx2 < GRID_RES; fx2++) {
                            var fwx = (fx2 / GRID_RES - 0.5) * WORLD_SIZE * 2;
                            var fid = fy * GRID_RES + fx2;
                            votes.fill(0);
                            for (var oz = 0; oz < 3; oz++) {
                                for (var ox = 0; ox < 3; ox++) {
                                    votes[W15t[w15Idx(fwx + offs[ox], fwy + offs[oz])]]++;
                                }
                            }
                            var bestT = 0, bestC = -1;
                            for (var bv = 0; bv < votes.length; bv++) {
                                if (votes[bv] > bestC) { bestC = votes[bv]; bestT = bv; }
                            }
                            if (votes[idxAsphaltF] >= 2) bestT = idxAsphaltF;
                            terrainGrid[fid] = bestT;
                            heightGrid[fid] = getTerrainHeight(fwx, fwy);
                        }
                    }
                    worldGenState.gy = GRID_RES;
                    worldGenState.done = true;
                    if (onProgress) onProgress(1);
                    buildTerrainColorGrid();
                    onDone();
                    return;
                }
                var rowsPerFrame = 110;

                function step() {
                    if (worldGenState.done) { onDone(); return; }
                    var endY = Math.min(GRID_RES, worldGenState.gy + rowsPerFrame);
                    for (var gy = worldGenState.gy; gy < endY; gy++) {
                        for (var gx = 0; gx < GRID_RES; gx++) {
                            var wx = (gx / GRID_RES - 0.5) * WORLD_SIZE * 2;
                            var wz = (gy / GRID_RES - 0.5) * WORLD_SIZE * 2;
                            var h = 0;
                            var terrain = 'grass';
                            var maxMountainH = 0;

                            for (var i = 0; i < mountains.length; i++) {
                                var m = mountains[i];
                                var dx = wx - m.x;
                                var dz = wz - m.z;
                                var dist = Math.sqrt(dx * dx + dz * dz);
                                if (dist < m.radius) {
                                    var t = 1 - (dist / m.radius);
                                    var mh = m.peak * t * t * (3 - 2 * t);
                                    if (mh > maxMountainH) {
                                        maxMountainH = mh;
                                        if (mh > m.snowLine) terrain = 'snow';
                                        else if (mh > m.snowLine * 0.5) terrain = 'mountain';
                                        else terrain = 'dirt';
                                    }
                                }
                            }
                            if (maxMountainH > h) h = maxMountainH;

                            for (var j = 0; j < hills.length; j++) {
                                var hill = hills[j];
                                var hdx = wx - hill.x;
                                var hdz = wz - hill.z;
                                var hdist = Math.sqrt(hdx * hdx + hdz * hdz);
                                if (hdist < hill.radius) {
                                    var ht = 1 - (hdist / hill.radius);
                                    var hh = hill.peak * ht * ht;
                                    if (hh > 0) {
                                        h += hh;
                                        if (maxMountainH < 20) terrain = 'hill';
                                    }
                                }
                            }

                            for (var k = 0; k < plateaus.length; k++) {
                                var p = plateaus[k];
                                var pdx = wx - p.x;
                                var pdz = wz - p.z;
                                var pdist = Math.sqrt(pdx * pdx + pdz * pdz);
                                if (pdist < p.radius) {
                                    var pt = 1 - (pdist / p.radius);
                                    var ph = p.height * Math.min(1, pt * 3);
                                    if (ph > h) {
                                        h = ph;
                                        if (maxMountainH < 20) terrain = 'plateau';
                                    }
                                }
                            }

                            if (terrain === 'dirt' || terrain === 'mountain') {
                                for (var mi = 0; mi < mountains.length; mi++) {
                                    var mt = mountains[mi];
                                    var mdx = wx - mt.x;
                                    var mdz = wz - mt.z;
                                    var mdist = Math.sqrt(mdx * mdx + mdz * mdz);
                                    if (mdist < mt.radius && mdist > 40) {
                                        for (var r = 0; r < 6; r++) {
                                            var ringRadius = mt.radius * (0.18 + r * 0.14);
                                            if (Math.abs(mdist - ringRadius) < 30) {
                                                terrain = (r % 2 === 0) ? 'dirt' : 'asphalt';
                                                break;
                                            }
                                        }
                                    }
                                }
                            }

                            var distFromCenter = Math.sqrt(wx * wx + wz * wz);
                            if (distFromCenter > WORLD_SIZE * 0.7) {
                                if (wx < -WORLD_SIZE * 0.5 && wz > -WORLD_SIZE * 0.4) terrain = 'sand';
                            }
                            if (distFromCenter < WORLD_SIZE * 0.12 && terrain === 'grass') {
                                terrain = 'asphalt';
                            }

                            if (terrain === 'grass' || terrain === 'hill') {
                                var fN = fbm(wx * 0.0035 + 61.7, wz * 0.0035 + 27.1, 3);
                                if (fN > 0.60) terrain = 'forest';
                                else if (fN < 0.26 && maxMountainH < 10) terrain = 'mud';
                                else if (fN > 0.52 && fN <= 0.60) terrain = 'gravel';
                            }

                            var rd = Math.abs(wz - riverCenterZ(wx));
                            if (rd < RIVER_HW && terrain !== 'asphalt') {
                                var rt = rd / RIVER_HW;
                                var carve = 1 - rt * rt;
                                h = h * (0.22 + 0.78 * rt) - carve * 3.5;
                                if (h < 0.4) h = 0.4;
                                terrain = 'water';
                            } else if (rd < RIVER_HW + 46 && terrain !== 'asphalt' && terrain !== 'water') {
                                var be = (rd - RIVER_HW) / 46;
                                h -= (1 - be) * (1 - be) * 2.6;
                                if (h < 0.6) h = 0.6;
                            }

                            var rugged = Math.min(1, maxMountainH / 120);
                            var n1 = fbm(wx * 0.006 + 13.7, wz * 0.006 + 7.3, 4) - 0.5;
                            var n2 = fbm(wx * 0.028 + 3.1, wz * 0.028 + 9.9, 2) - 0.5;
                            var detail = n1 * (10 + rugged * 42) + n2 * (2.5 + rugged * 10);
                            if (terrain === 'asphalt') detail *= 0.1;
                            else if (terrain === 'water') detail *= 0.05;
                            else if (terrain === 'dirt' && maxMountainH > 20) detail *= 0.3;
                            h += detail;
                            if (h < 0) h = 0;

                            heightGrid[gy * GRID_RES + gx] = h;
                            terrainGrid[gy * GRID_RES + gx] = TERRAIN_IDX[terrain];
                        }
                    }
                    worldGenState.gy = endY;
                    if (onProgress) onProgress(worldGenState.gy / GRID_RES);
                    if (worldGenState.gy >= GRID_RES) {
                        worldGenState.done = true;
                        smoothHeightGrid();
                        refineTerrainClassification();
                        applyBiomeRegions();
                        buildTerrainColorGrid();
                        onDone();
                    } else {
                        requestAnimationFrame(step);
                    }
                }
                step();
            }

                var W15_N = 1376;
                

            /* ============================================================
             *  开放世界道路网络
             *  以「城镇 + 公路 + 城区街道」的方式程序化生成连贯路网，
             *  替换掉原本烘焙的、零散断裂的柏油路数据。
             *  生成结果写回 W15d（0 = 路面）与 W15t（asphalt），因此
             *  地形着色、小地图、碰撞、植被避让、房屋布置全部自动生效。
             * ============================================================ */

            var ROAD_N = 1376;
            var ROAD_SPAN = WORLD_SIZE * 2;
            var ROAD_CW = ROAD_SPAN / ROAD_N;          // 单格 ≈ 13.08 m
            var roadTowns = [];                        // 城镇中心 {x,z,r,ang}
            var ROAD_TOWN_NAMES = ['青云镇', '海风城', '金沙湾', '望山市', '星野镇', '临江城',
                '花田乡', '松林堡', '云顶城', '落日港', '水晶湖', '石桥镇',
                '枫叶市', '月牙湾', '铁山城', '百泉县', '春晓镇', '澜山市',
                '白沙洲', '梧桐里', '龙泉山', '三河口', '桐花镇', '北原市',
                '杏坛镇', '双溪口', '鹿鸣坡', '凤栖岭', '甘棠湖', '折柳驿',
                '芦花渡', '雪峰寨', '金鸡岭', '玉带河', '磨盘山', '晨曦堡'];
            var roadStreets = [];                      // 城区街道中心线 [{ax,az,bx,bz}]
            var roadHWPaths = [];                      // 公路干线折线（护栏/立交/出口牌用）
            var roadHWPathTowns = [];                  // 每条干线两端的城镇索引 [a, b]（出口牌地名用）
            var roadBuilt = false;

            function roadRng(seed) {
                var s = (seed >>> 0) || 1;
                return function () {
                    s = (s + 0x6D2B79F5) >>> 0;
                    var t = s;
                    t = Math.imul(t ^ (t >>> 15), t | 1);
                    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
                    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
                };
            }

            function roadIdxOf(wx, wz) {
                var fx = (wx / ROAD_SPAN + 0.5) * ROAD_N;
                var fz = (wz / ROAD_SPAN + 0.5) * ROAD_N;
                if (!(fx >= 0)) fx = 0; else if (fx >= ROAD_N) fx = ROAD_N - 1;
                if (!(fz >= 0)) fz = 0; else if (fz >= ROAD_N) fz = ROAD_N - 1;
                return (fz | 0) * ROAD_N + (fx | 0);
            }

            /* 以 (wx,wz) 为圆心、r 为半径压印路面格 */
            function roadStampDisc(wx, wz, r) {
                var cx = wx / ROAD_CW + ROAD_N * 0.5;
                var cz = wz / ROAD_CW + ROAD_N * 0.5;
                var cr = r / ROAD_CW;
                var i0 = Math.floor(cx - cr), i1 = Math.ceil(cx + cr);
                var j0 = Math.floor(cz - cr), j1 = Math.ceil(cz + cr);
                if (i0 < 0) i0 = 0; if (j0 < 0) j0 = 0;
                if (i1 > ROAD_N - 1) i1 = ROAD_N - 1;
                if (j1 > ROAD_N - 1) j1 = ROAD_N - 1;
                var cr2 = cr * cr;
                for (var j = j0; j <= j1; j++) {
                    var dz = (j + 0.5) - cz;
                    var row = j * ROAD_N;
                    for (var i = i0; i <= i1; i++) {
                        var dx = (i + 0.5) - cx;
                        if (dx * dx + dz * dz <= cr2) W15d[row + i] = 0;
                    }
                }
            }

            /* 沿折线压印路面 */
            function roadStampLine(pts, r) {
                for (var k = 1; k < pts.length; k++) {
                    var ax = pts[k - 1][0], az = pts[k - 1][1];
                    var bx = pts[k][0], bz = pts[k][1];
                    var dx = bx - ax, dz = bz - az;
                    var len = Math.sqrt(dx * dx + dz * dz);
                    var n = Math.max(1, Math.ceil(len / (ROAD_CW * 0.5)));
                    for (var s = 0; s <= n; s++) {
                        var t = s / n;
                        roadStampDisc(ax + dx * t, az + dz * t, r);
                    }
                }
            }

            /* 二次贝塞尔：给公路一个自然的弯度 */
            function roadPath(ax, az, bx, bz, bend) {
                var dx = bx - ax, dz = bz - az;
                var len = Math.sqrt(dx * dx + dz * dz) || 1;
                var nx = -dz / len, nz = dx / len;
                var c1x = ax + dx * 0.32 + nx * bend, c1z = az + dz * 0.32 + nz * bend;
                var c2x = ax + dx * 0.68 + nx * bend * 0.72, c2z = az + dz * 0.68 + nz * bend * 0.72;
                var steps = Math.max(6, Math.ceil(len / 16));
                var out = [];
                for (var i = 0; i <= steps; i++) {
                    var t = i / steps, u = 1 - t;
                    var w0 = u * u, w1 = 2 * u * t, w2 = t * t;
                    // 二次贝塞尔近似（更稳、无过冲）
                    var px = w0 * ax + w1 * c1x + w2 * bx;
                    var pz = w0 * az + w1 * c1z + w2 * bz;
                    out.push([px, pz]);
                }
                return out;
            }

            /* 河流桥梁：把跨水路面的地形抬升成平滑桥面 */
            function roadBuildBridges() {
                var N = ROAD_N, n = N * N;
                var isBridge = new Uint8Array(n);
                var cnt = 0;
                for (var i = 0; i < n; i++) {
                    if (W15d[i] === 0 && W15t[i] === 11) { isBridge[i] = 1; cnt++; }
                }
                if (!cnt) return;
                var deck = new Float32Array(n);
                var known = new Uint8Array(n);
                for (var i2 = 0; i2 < n; i2++) {
                    if (!isBridge[i2]) continue;
                    var zi = (i2 / N) | 0, xi = i2 - zi * N;
                    var sum = 0, k = 0;
                    for (var dz = -1; dz <= 1; dz++) {
                        var zz = zi + dz; if (zz < 0 || zz >= N) continue;
                        for (var dx = -1; dx <= 1; dx++) {
                            if (!dx && !dz) continue;
                            var xx = xi + dx; if (xx < 0 || xx >= N) continue;
                            var ni = zz * N + xx;
                            if (isBridge[ni]) continue;
                            if (W15t[ni] === 11) continue;   // 只以真正的岸作为边界
                            sum += W15h[ni]; k++;
                        }
                    }
                    if (k) { deck[i2] = sum / k; known[i2] = 1; }
                }
                var anyKnown = false;
                for (var i3 = 0; i3 < n; i3++) if (known[i3]) { anyKnown = true; break; }
                if (!anyKnown) return;
                var idxs = new Int32Array(cnt), p = 0;
                for (var i4 = 0; i4 < n; i4++) if (isBridge[i4]) idxs[p++] = i4;
                for (var pass = 0; pass < 96; pass++) {
                    var changed = false;
                    for (var q = 0; q < cnt; q++) {
                        var ci = idxs[q];
                        if (known[ci]) continue;
                        var cz2 = (ci / N) | 0, cx2 = ci - cz2 * N;
                        var s2 = 0, k2 = 0;
                        for (var d2z = -1; d2z <= 1; d2z++) {
                            var z2 = cz2 + d2z; if (z2 < 0 || z2 >= N) continue;
                            for (var d2x = -1; d2x <= 1; d2x++) {
                                if (!d2x && !d2z) continue;
                                var x2 = cx2 + d2x; if (x2 < 0 || x2 >= N) continue;
                                var ni2 = z2 * N + x2;
                                if (known[ni2]) { s2 += deck[ni2]; k2++; }
                            }
                        }
                        if (k2) { deck[ci] = s2 / k2; known[ci] = 1; changed = true; }
                    }
                    if (!changed) break;
                }
                var maxDeck = -1e9;
                for (var m = 0; m < cnt; m++) if (known[idxs[m]] && deck[idxs[m]] > maxDeck) maxDeck = deck[idxs[m]];
                /* 只抬不降：桥面永远不低于原河床，避免出现反向落差 */
                for (var c0 = 0; c0 < cnt; c0++) {
                    var i0b = idxs[c0];
                    var orig = W15h[i0b];
                    if (!known[i0b] || deck[i0b] < orig) { deck[i0b] = orig; known[i0b] = 1; }
                }
                /* 少量平滑，让桥面与两岸连续 */
                var sm = new Float32Array(cnt);
                for (var sp = 0; sp < 8; sp++) {
                    for (var q3 = 0; q3 < cnt; q3++) {
                        var ci3 = idxs[q3];
                        var cz3 = (ci3 / N) | 0, cx3 = ci3 - cz3 * N;
                        var s3 = 0, k3 = 0;
                        for (var d3z = -1; d3z <= 1; d3z++) {
                            var z3 = cz3 + d3z; if (z3 < 0 || z3 >= N) continue;
                            for (var d3x = -1; d3x <= 1; d3x++) {
                                if (!d3x && !d3z) continue;
                                var x3 = cx3 + d3x; if (x3 < 0 || x3 >= N) continue;
                                var ni3 = z3 * N + x3;
                                s3 += isBridge[ni3] ? deck[ni3] : W15h[ni3];
                                k3++;
                            }
                        }
                        if (k3) sm[q3] = deck[ci3] * 0.4 + (s3 / k3) * 0.6;
                        else sm[q3] = deck[ci3];
                    }
                    for (var q4 = 0; q4 < cnt; q4++) {
                        var bi4 = idxs[q4];
                        if (sm[q4] < W15h[bi4]) sm[q4] = W15h[bi4];
                        deck[bi4] = sm[q4];
                    }
                }
                for (var m2 = 0; m2 < cnt; m2++) {
                    var bi = idxs[m2];
                    var h = known[bi] ? deck[bi] : maxDeck;
                    if (h < -1e8) continue;
                    W15h[bi] = h;        // 单位：分米（与解码后的高度一致）
                    W15t[bi] = 0;        // 桥面 = 柏油
                }
            }

            /* 路基护坡：路贴着水面时抬高路床、把紧贴路缘的水格改成砾石坡脚，
               消除「路面直接浮在水面上」的观感（图1-①）。
               水陆原本几乎同高（水≈0.2m、路≈0.2m），只改颜色不改高度就会
               看起来像把沥青铺在浴缸里；这里把路床抬到水面之上并沿路网
               扩散出引道缓坡，两端自然接回原地面。 */
            function roadShoreEmbank() {
                var N = ROAD_N, n = N * N;
                var roadIdx = [];
                for (var i0 = 0; i0 < n; i0++) if (W15d[i0] === 0) roadIdx.push(i0);
                if (!roadIdx.length) return;
                var raise = new Float32Array(n);     /* 路面格抬升量（分米） */
                var tgt = new Float32Array(n);       /* 贴水格的保底抬升量 */
                var anyWet = false;
                for (var r = 0; r < roadIdx.length; r++) {
                    var i = roadIdx[r];
                    var zi = (i / N) | 0, xi = i - zi * N;
                    var wMax = -1e9, wCnt = 0, near = 0;
                    for (var dz = -3; dz <= 3; dz++) {
                        var zz = zi + dz; if (zz < 0 || zz >= N) continue;
                        for (var dx = -3; dx <= 3; dx++) {
                            var xx = xi + dx; if (xx < 0 || xx >= N) continue;
                            var ni = zz * N + xx;
                            if (W15t[ni] !== 11) continue;
                            wCnt++;
                            if (W15h[ni] > wMax) wMax = W15h[ni];
                            if (dx >= -1 && dx <= 1 && dz >= -1 && dz <= 1) near = 1;
                        }
                    }
                    if (!near || wCnt < 4) continue;
                    anyWet = true;
                    /* 四周水越多抬得越高：完全被水包围的路格抬到水面 +1.4m，
                       既离开水面又保持可驾驶的缓坡 */
                    var k = wCnt >= 14 ? 1 : (wCnt - 4) / 10;
                    var target = wMax + 4 + 10 * k;
                    if (target > W15h[i]) { raise[i] = target - W15h[i]; tgt[i] = raise[i]; }
                }
                if (!anyWet) return;
                /* 沿路网扩散抬升量：贴水格保底、干路格跟随邻居升高，
                   60 轮扩散≈ 7~9 格（约 100m）的引道缓坡，坡度 ≈2~3% */
                for (var pass = 0; pass < 60; pass++) {
                    var changed = false;
                    for (var r2 = 0; r2 < roadIdx.length; r2++) {
                        var ci = roadIdx[r2];
                        var cz = (ci / N) | 0, cx = ci - cz * N;
                        var s = 0, k2 = 0;
                        for (var d2z = -1; d2z <= 1; d2z++) {
                            var z2 = cz + d2z; if (z2 < 0 || z2 >= N) continue;
                            for (var d2x = -1; d2x <= 1; d2x++) {
                                if (!d2x && !d2z) continue;
                                var x2 = cx + d2x; if (x2 < 0 || x2 >= N) continue;
                                var ni2 = z2 * N + x2;
                                if (W15d[ni2] !== 0) continue;    /* 只沿路面扩散 */
                                s += raise[ni2]; k2++;
                            }
                        }
                        if (!k2) continue;
                        var avg = s / k2;
                        var nv = tgt[ci] > 0 ? (avg > tgt[ci] ? avg : tgt[ci]) : avg;
                        if (nv > raise[ci] + 0.05) { raise[ci] = nv; changed = true; }
                    }
                    if (!changed) break;
                }
                for (var r3 = 0; r3 < roadIdx.length; r3++) {
                    var i3 = roadIdx[r3];
                    if (raise[i3] >= 1) W15h[i3] += raise[i3];
                }
                /* 路缘放坡：抬高的路床两侧 3 格内让地面跟着降下来，避免出现
                   「路面悬空」的直立面；贴水两格改成砾石护坡 + 沙滩坡脚，
                   水不再直接贴着沥青（图1-①）。高架跨水（桥面高出水面
                   4.5m 以上）保持原样，仍是一座真正的桥。 */
                var idxGravel = TERRAIN_KEYS.indexOf('gravel');
                var idxSand = TERRAIN_KEYS.indexOf('sand');
                for (var r4 = 0; r4 < roadIdx.length; r4++) {
                    var i4 = roadIdx[r4];
                    if (raise[i4] < 1) continue;
                    var z4 = (i4 / N) | 0, x4 = i4 - z4 * N;
                    var top = W15h[i4];                  /* 抬升后的路床高度（分米） */
                    var step = raise[i4] / 3.5;          /* 每格允许下降量 */
                    for (var dz4 = -3; dz4 <= 3; dz4++) {
                        var zz4 = z4 + dz4; if (zz4 < 0 || zz4 >= N) continue;
                        for (var dx4 = -3; dx4 <= 3; dx4++) {
                            var adx = dx4 < 0 ? -dx4 : dx4;
                            var adz = dz4 < 0 ? -dz4 : dz4;
                            var dd4 = adx > adz ? adx : adz;      /* 切比雪夫距离 1..3 */
                            if (!dd4) continue;                   /* 跳过路面自身 */
                            var xx4 = x4 + dx4; if (xx4 < 0 || xx4 >= N) continue;
                            var ni4 = zz4 * N + xx4;
                            var isW4 = (W15t[ni4] === 11);
                            /* 高架跨水：桥面高出水面 4.5m 以上时，下方水面保持原样 */
                            if (isW4 && dd4 >= 3) continue;
                            if (W15d[ni4] === 0 && !isW4) continue;   /* 其它路面不参与放坡 */
                            var floorH = top - step * dd4;
                            if (isW4) {
                                /* 贴水两格 → 砾石护坡 + 沙滩坡脚，水不再贴着沥青 */
                                W15t[ni4] = (dd4 === 1) ? idxGravel : idxSand;
                            }
                            if (floorH > W15h[ni4]) W15h[ni4] = floorH;
                        }
                    }
                }
            }

            /* 立交桥：两条公路干线相交处，把后生成的一条在交叉点附近平滑抬升，
               从另一条上方跨过去（只抬不降，W15h 单位为分米） */
            function roadBuildOverpasses() {
                var paths = roadHWPaths;
                if (!paths || paths.length < 2) return;
                var CROSS_MAX = 500, raised = 0;
                function segInt(ax, az, bx, bz, cx, cz, dx2, dz2) {
                    var r1x = bx - ax, r1z = bz - az, r2x = dx2 - cx, r2z = dz2 - cz;
                    var den = r1x * r2z - r1z * r2x;
                    if (Math.abs(den) < 1e-6) return null;
                    var t2 = ((cx - ax) * r2z - (cz - az) * r2x) / den;
                    var u = ((cx - ax) * r1z - (cz - az) * r1x) / den;
                    if (t2 < 0 || t2 > 1 || u < 0 || u > 1) return null;
                    return [ax + r1x * t2, az + r1z * t2];
                }
                for (var i = 0; i < paths.length && raised < CROSS_MAX; i++) {
                    for (var j = i + 1; j < paths.length && raised < CROSS_MAX; j++) {
                        var A = paths[i], B = paths[j];
                        for (var a = 1; a < A.length && raised < CROSS_MAX; a++) {
                            var hit = null;
                            for (var b = 1; b < B.length; b++) {
                                hit = segInt(A[a - 1][0], A[a - 1][1], A[a][0], A[a][1],
                                             B[b - 1][0], B[b - 1][1], B[b][0], B[b][1]);
                                if (hit) break;
                            }
                            if (!hit) continue;
                            var cx2 = hit[0], cz2 = hit[1];
                            /* 交叉点处下层路的高度（分米） */
                            var xi = Math.floor(cx2 / ROAD_CW + ROAD_N * 0.5);
                            var zi = Math.floor(cz2 / ROAD_CW + ROAD_N * 0.5);
                            if (xi < 1 || zi < 1 || xi >= ROAD_N - 1 || zi >= ROAD_N - 1) continue;
                            var hUnder = W15h[zi * ROAD_N + xi];
                            /* 沿 A 路交叉点 ±80m 做余弦缓坡抬升，净空 7.8m */
                            var SPAN = 80, CLEAR = 78;
                            var target = hUnder + CLEAR;
                            for (var p = 0; p < A.length; p++) {
                                var px = A[p][0], pz = A[p][1];
                                var pd = Math.sqrt((px - cx2) * (px - cx2) + (pz - cz2) * (pz - cz2));
                                if (pd > SPAN) continue;
                                var fac = 0.5 + 0.5 * Math.cos(Math.PI * pd / SPAN);
                                var rr = (16) / ROAD_CW;   /* 覆盖路面半宽 9.2 + 余量 */
                                var ci0 = Math.floor(px / ROAD_CW + ROAD_N * 0.5 - rr);
                                var ci1 = Math.ceil(px / ROAD_CW + ROAD_N * 0.5 + rr);
                                var cj0 = Math.floor(pz / ROAD_CW + ROAD_N * 0.5 - rr);
                                var cj1 = Math.ceil(pz / ROAD_CW + ROAD_N * 0.5 + rr);
                                for (var cj = cj0; cj <= cj1; cj++) {
                                    if (cj < 0 || cj >= ROAD_N) continue;
                                    for (var ci = ci0; ci <= ci1; ci++) {
                                        if (ci < 0 || ci >= ROAD_N) continue;
                                        var idx = cj * ROAD_N + ci;
                                        if (W15d[idx] !== 0) continue;      /* 只抬路面格 */
                                        var nh = W15h[idx] + (target - W15h[idx]) * fac;
                                        if (nh > W15h[idx]) W15h[idx] = nh;
                                    }
                                }
                            }
                            raised++;
                        }
                    }
                }
            }

            /* ============================================================
             *  高速护栏段 + 出口牌（数据层）
             *  沿公路干线两侧每 8m 切一段护栏；路口/并线处按「路权格网」
             *  自动留缺口。几何渲染在 60_game_tail.js 的 rebuildGuardrails()，
             *  可撞断碰撞走 railGridMap 空间哈希（checkCollision）。
             * ============================================================ */
            var guardSegs = [];      // 护栏段 {x1,z1,x2,z2,broken,_v}
            var exitSigns = [];      // 出口牌 {x,z,ux,uz,a,b}
            var railGridMap = null;  // 'gx|gz' → 段索引数组（渲染与碰撞共用）
            var RAIL_CELL = 26;      // 护栏空间哈希边长（米）

            function roadBuildGuardrails() {
                guardSegs.length = 0;
                exitSigns.length = 0;
                railGridMap = {};
                if (!roadHWPaths.length) return;
                var N = ROAD_N;
                /* 路权格网：1..k = 第 k 条公路干线，-1 = 城区街道。
                   护栏只铺在「附近只有自己这条路」的地方，路口自然断开 */
                var owner = new Int16Array(N * N);
                function stampOwn(pts, id) {
                    for (var k = 1; k < pts.length; k++) {
                        var ax = pts[k - 1][0], az = pts[k - 1][1];
                        var bx = pts[k][0], bz = pts[k][1];
                        var dx = bx - ax, dz = bz - az;
                        var len = Math.sqrt(dx * dx + dz * dz);
                        var n = Math.max(1, Math.ceil(len / (ROAD_CW * 0.5)));
                        var rr = 9.2 / ROAD_CW + 1;
                        for (var s = 0; s <= n; s++) {
                            var t = s / n, cx = ax + dx * t, cz = az + dz * t;
                            var ci0 = Math.floor(cx / ROAD_CW + N * 0.5 - rr);
                            var ci1 = Math.ceil(cx / ROAD_CW + N * 0.5 + rr);
                            var cj0 = Math.floor(cz / ROAD_CW + N * 0.5 - rr);
                            var cj1 = Math.ceil(cz / ROAD_CW + N * 0.5 + rr);
                            for (var cj = cj0; cj <= cj1; cj++) {
                                if (cj < 0 || cj >= N) continue;
                                for (var ci = ci0; ci <= ci1; ci++) {
                                    if (ci < 0 || ci >= N) continue;
                                    owner[cj * N + ci] = id;
                                }
                            }
                        }
                    }
                }
                for (var i = 0; i < roadHWPaths.length; i++) stampOwn(roadHWPaths[i], i + 1);
                for (var s2 = 0; s2 < roadStreets.length; s2++) {
                    var st2 = roadStreets[s2];
                    stampOwn([[st2.ax, st2.az], [st2.bx, st2.bz]], -1);
                }
                /* 附近是否压着「别的路」（用于路口留缺口） */
                function otherRoadNear(px, pz, selfId) {
                    var ci = Math.floor(px / ROAD_CW + N * 0.5);
                    var cj = Math.floor(pz / ROAD_CW + N * 0.5);
                    for (var dz = -1; dz <= 1; dz++) {
                        var zz = cj + dz; if (zz < 0 || zz >= N) continue;
                        for (var dx = -1; dx <= 1; dx++) {
                            var xx = ci + dx; if (xx < 0 || xx >= N) continue;
                            var o = owner[zz * N + xx];
                            if (o && o !== selfId) return true;
                        }
                    }
                    return false;
                }
                /* 沿折线按弧长取点（出口牌定位用）：返回 [x, z, ux, uz] */
                function pathAt(P, tWant) {
                    var total = 0, k;
                    for (k = 1; k < P.length; k++) {
                        var tdx = P[k][0] - P[k - 1][0], tdz = P[k][1] - P[k - 1][1];
                        total += Math.sqrt(tdx * tdx + tdz * tdz);
                    }
                    var target = total * tWant, acc = 0;
                    for (k = 1; k < P.length; k++) {
                        var ax = P[k - 1][0], az = P[k - 1][1];
                        var bx = P[k][0], bz = P[k][1];
                        var ddx = bx - ax, ddz = bz - az;
                        var segLen = Math.sqrt(ddx * ddx + ddz * ddz) || 1;
                        if (acc + segLen >= target || k === P.length - 1) {
                            var u = Math.min(1, Math.max(0, (target - acc) / segLen));
                            return [ax + ddx * u, az + ddz * u, ddx / segLen, ddz / segLen];
                        }
                        acc += segLen;
                    }
                    return null;
                }
                var OFF = 12.6;   // 护栏离路中心的横向距离（米）
                var STEP = 8;     // 段长 = 立柱间距
                for (var pi = 0; pi < roadHWPaths.length; pi++) {
                    var P = roadHWPaths[pi], selfId = pi + 1;
                    for (var k = 1; k < P.length; k++) {
                        var ax = P[k - 1][0], az = P[k - 1][1], bx = P[k][0], bz = P[k][1];
                        var dx = bx - ax, dz = bz - az;
                        var len = Math.sqrt(dx * dx + dz * dz);
                        if (len < 1) continue;
                        var nx = -dz / len, nz = dx / len;        // 左法线
                        var sub = Math.max(1, Math.round(len / STEP));
                        for (var g = 0; g < sub; g++) {
                            var t0 = g / sub, t1 = (g + 1) / sub;
                            for (var side = -1; side <= 1; side += 2) {
                                var oX = nx * side * OFF, oZ = nz * side * OFF;
                                var g1x = ax + dx * t0 + oX, g1z = az + dz * t0 + oZ;
                                var g2x = ax + dx * t1 + oX, g2z = az + dz * t1 + oZ;
                                /* 路口 / 并线 / 桥头留缺口：中点附近有别的路就不铺 */
                                if (otherRoadNear((g1x + g2x) * 0.5, (g1z + g2z) * 0.5, selfId)) continue;
                                var idx = guardSegs.length;
                                guardSegs.push({ x1: g1x, z1: g1z, x2: g2x, z2: g2z, broken: false, _v: 0 });
                                /* 入空间哈希：两端点所在格（同格去重） */
                                for (var cc = 0; cc < 2; cc++) {
                                    var gx = Math.floor((cc ? g2x : g1x) / RAIL_CELL);
                                    var gz = Math.floor((cc ? g2z : g1z) / RAIL_CELL);
                                    var key = gx + '|' + gz;
                                    var arr = railGridMap[key] || (railGridMap[key] = []);
                                    if (arr.length && arr[arr.length - 1] === idx) continue;
                                    arr.push(idx);
                                }
                            }
                        }
                    }
                    /* 出口牌：全程 3 块，绿底白字双面（一面写起点镇、一面写终点镇） */
                    var tTowns = roadHWPathTowns[pi];
                    if (tTowns) {
                        var ts = [0.30, 0.58, 0.87];
                        for (var ti2 = 0; ti2 < ts.length; ti2++) {
                            var pa = pathAt(P, ts[ti2]);
                            if (!pa) continue;
                            var sgnx = -pa[3], sgnz = pa[2];
                            var sx = pa[0] + sgnx * 15.5, sz = pa[1] + sgnz * 15.5;
                            if (otherRoadNear(sx, sz, selfId)) continue;
                            exitSigns.push({ x: sx, z: sz, ux: pa[2], uz: pa[3], a: tTowns[0], b: tTowns[1] });
                        }
                    }
                }
            }

            function buildRoadNetwork() {
                if (roadBuilt) return;
                if (!W15t || !W15h) return;
                roadBuilt = true;
                var d = new Uint16Array(ROAD_N * ROAD_N);
                d.fill(1);
                W15d = d;

                var rnd = roadRng(0x5EED17);
                var HW = 9.2;      // 公路半宽（≈18 m 双车道）
                var TW = 7.4;      // 城区街道半宽

                /* ---------- 0. 清掉旧的、零散断裂的烘焙路面 ---------- */
                (function clearOldRoads() {
                    var n = ROAD_N * ROAD_N;
                    var src2 = new Uint8Array(W15t);
                    var idxA = TERRAIN_KEYS.indexOf('asphalt');
                    var idxG = TERRAIN_KEYS.indexOf('grass');
                    var hist = new Int32Array(TERRAIN_KEYS.length);
                    for (var i = 0; i < n; i++) {
                        if (src2[i] !== idxA) continue;
                        hist.fill(0);
                        var zi = (i / ROAD_N) | 0, xi = i - zi * ROAD_N;
                        for (var dz = -1; dz <= 1; dz++) {
                            var zz = zi + dz; if (zz < 0 || zz >= ROAD_N) continue;
                            for (var dx = -1; dx <= 1; dx++) {
                                if (!dx && !dz) continue;
                                var xx = xi + dx; if (xx < 0 || xx >= ROAD_N) continue;
                                var v = src2[zz * ROAD_N + xx];
                                if (v !== idxA) hist[v]++;
                            }
                        }
                        var best = idxG, bc = 0;
                        for (var h = 0; h < hist.length; h++) {
                            if (hist[h] > bc) { bc = hist[h]; best = h; }
                        }
                        W15t[i] = bc ? best : idxG;
                    }
                })();

                /* ---------- 1. 选址建镇 ---------- */
                var towns = [];
                var SPAN = WORLD_SIZE * 1.44;
                var GN = 6, stp = SPAN / GN;
                for (var gy = 0; gy < GN; gy++) {
                    for (var gx = 0; gx < GN; gx++) {
                        var cx = -SPAN / 2 + stp * (gx + 0.5) + (rnd() - 0.5) * stp * 0.62;
                        var cz = -SPAN / 2 + stp * (gy + 0.5) + (rnd() - 0.5) * stp * 0.62;
                        var dc = Math.sqrt(cx * cx + cz * cz);
                        if (dc < WORLD_SIZE * 0.09 || dc > WORLD_SIZE * 0.74) continue;
                        if (isOnMountain(cx, cz)) continue;
                        var tt = getTerrainType(cx, cz);
                        if (tt === 'water' || tt === 'snow' || tt === 'mountain') continue;
                        if (getTerrainHeight(cx, cz) > 135) continue;
                        towns.push({ x: cx, z: cz, r: 205 + rnd() * 210, ang: rnd() * Math.PI });
                    }
                }
                /* 西南「现代住宅」城区加密 */
                for (var sy = 0; sy < 3; sy++) {
                    for (var sx = 0; sx < 3; sx++) {
                        var ox = -6100 + sx * 1550 + (rnd() - 0.5) * 460;
                        var oz = 1750 + sy * 1550 + (rnd() - 0.5) * 460;
                        if (isOnMountain(ox, oz)) continue;
                        var ot = getTerrainType(ox, oz);
                        if (ot === 'water' || ot === 'snow' || ot === 'mountain') continue;
                        towns.push({ x: ox, z: oz, r: 250 + rnd() * 170, ang: rnd() * Math.PI });
                    }
                }
                if (towns.length < 4) { roadTowns = towns; return; }
                for (var ti = 0; ti < towns.length; ti++) towns[ti].id = ti;
                /* 城镇命名：出口牌 / 楼牌展示用 */
                for (var ni2 = 0; ni2 < towns.length; ni2++) {
                    towns[ni2].name = ROAD_TOWN_NAMES[ni2 % ROAD_TOWN_NAMES.length];
                }
                roadTowns = towns;

                /* ---------- 2. 公路干线（最小生成树 + 环线） ---------- */
                var nT = towns.length;
                var inTree = new Uint8Array(nT);
                var edges = [];
                inTree[0] = 1;
                for (var add = 1; add < nT; add++) {
                    var bestA = -1, bestB = -1, bestD = Infinity;
                    for (var a = 0; a < nT; a++) {
                        if (!inTree[a]) continue;
                        for (var b = 0; b < nT; b++) {
                            if (inTree[b]) continue;
                            var ddx = towns[a].x - towns[b].x, ddz = towns[a].z - towns[b].z;
                            var dd = ddx * ddx + ddz * ddz;
                            if (dd < bestD) { bestD = dd; bestA = a; bestB = b; }
                        }
                    }
                    if (bestA < 0) break;
                    inTree[bestB] = 1;
                    edges.push([bestA, bestB]);
                }
                /* 补环线，避免路网只有树状一条道 */
                for (var e1 = 0; e1 < nT; e1++) {
                    var order = [];
                    for (var e2 = 0; e2 < nT; e2++) {
                        if (e2 === e1) continue;
                        var qx = towns[e1].x - towns[e2].x, qz = towns[e1].z - towns[e2].z;
                        order.push([qx * qx + qz * qz, e2]);
                    }
                    order.sort(function (p, q) { return p[0] - q[0]; });
                    var want = e1 % 3 === 0 ? 2 : 1;
                    for (var oi = 0; oi < order.length && want > 0; oi++) {
                        var other = order[oi][1];
                        if (order[oi][0] > 4400 * 4400) break;
                        var dup = false;
                        for (var ei = 0; ei < edges.length; ei++) {
                            var ee = edges[ei];
                            if ((ee[0] === e1 && ee[1] === other) || (ee[0] === other && ee[1] === e1)) { dup = true; break; }
                        }
                        if (dup) continue;
                        if (rnd() < 0.35) continue;
                        edges.push([e1, other]);
                        want--;
                    }
                }
                for (var ei2 = 0; ei2 < edges.length; ei2++) {
                    var A = towns[edges[ei2][0]], B = towns[edges[ei2][1]];
                    var ex = B.x - A.x, ez = B.z - A.z;
                    var el = Math.sqrt(ex * ex + ez * ez) || 1;
                    var bend = (rnd() - 0.5) * el * 0.30;
                    var hwPts = roadPath(A.x, A.z, B.x, B.z, bend);
                    roadStampLine(hwPts, HW);
                    roadHWPaths.push(hwPts);           /* 留档：护栏/立交桥/出口牌沿它生成 */
                    roadHWPathTowns.push([edges[ei2][0], edges[ei2][1]]);
                }

                /* ---------- 3. 城镇街道 ---------- */
                for (var k2 = 0; k2 < towns.length; k2++) {
                    var tn = towns[k2];
                    var R = tn.r, ca = Math.cos(tn.ang), sa = Math.sin(tn.ang);
                    var spacing = 92;
                    var nS = Math.max(2, Math.floor(R / spacing));
                    for (var sIdx = -nS; sIdx <= nS; sIdx++) {
                        var off = sIdx * spacing;
                        var halfLen = Math.sqrt(Math.max(0, R * R - off * off));
                        if (halfLen < 60) continue;
                        /* 平行于 ang 的街 */
                        var ax1 = tn.x + (-sa) * off - ca * halfLen;
                        var az1 = tn.z + (ca) * off - sa * halfLen;
                        var bx1 = tn.x + (-sa) * off + ca * halfLen;
                        var bz1 = tn.z + (ca) * off + sa * halfLen;
                        roadStampLine([[ax1, az1], [bx1, bz1]], TW);
                        roadStreets.push({ ax: ax1, az: az1, bx: bx1, bz: bz1, town: k2 });
                        /* 垂直方向的街 */
                        var ax2 = tn.x + (-ca) * off - sa * halfLen;
                        var az2 = tn.z + (-sa) * off - ca * halfLen;
                        var bx2 = tn.x + (-ca) * off + sa * halfLen;
                        var bz2 = tn.z + (-sa) * off + ca * halfLen;
                        roadStampLine([[ax2, az2], [bx2, bz2]], TW);
                        roadStreets.push({ ax: ax2, az: az2, bx: bx2, bz: bz2, town: k2 });
                    }
                }

                /* ---------- 4. 立交桥 + 桥梁 + 路面写回地形类型 ---------- */
                roadBuildOverpasses();
                roadBuildBridges();
                roadShoreEmbank();
                for (var i5 = 0; i5 < d.length; i5++) {
                    if (d[i5] === 0) W15t[i5] = 0;
                }
                /* 最后铺护栏数据 + 出口牌（依赖路权格网与全部街道） */
                roadBuildGuardrails();
            }

                function w15decode(b, U, w) {
                    var n = b.length, i = 0, cnt = 0, t;
                    while (i < n) {
                        t = b[i++];
                        if (t & 128) {
                            if (t === 255) { cnt += (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]; i += 3; }
                            else cnt += (t & 127) + 2;
                            i += w;
                        } else { cnt += t + 1; i += (t + 1) * w; }
                    }
                    var u = new U(cnt), j = 0;
                    i = 0;
                    while (i < n) {
                        t = b[i++];
                        if (t & 128) {
                            var c;
                            if (t === 255) { c = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]; i += 3; }
                            else c = (t & 127) + 2;
                            var v = w === 1 ? b[i] : (b[i] | (b[i + 1] << 8));
                            i += w;
                            if (c > 32) { u.fill(v, j, j + c); j += c; }
                            else { while (c-- > 0) u[j++] = v; }
                        } else {
                            var c2 = t + 1;
                            while (c2-- > 0) {
                                u[j++] = w === 1 ? b[i] : (b[i] | (b[i + 1] << 8));
                                i += w;
                            }
                        }
                    }
                    return u;
                }
                function w15prep(s) {
                    var bin = atob(s), n = bin.length, u = new Uint8Array(n);
                    for (var i = 0; i < n; i++) u[i] = bin.charCodeAt(i);
                    return u;
                }
                /* 纯 JS gzip 解压：老浏览器没有 DecompressionStream / Blob.stream 时的降级路径，
                   覆盖 Chrome<80、Firefox<113、Safari<16.4 等，保证所有浏览器都能进游戏 */
                function w15gunzipJS(u) {
                    if (u[0] !== 0x1f || u[1] !== 0x8b) return null;
                    var p = 10, flg = u[3];
                    if (flg & 4) p += 2 + (u[p] | (u[p + 1] << 8));
                    if (flg & 8) { while (p < u.length && u[p]) p++; p++; }
                    if (flg & 16) { while (p < u.length && u[p]) p++; p++; }
                    if (flg & 2) p += 2;
                    var isize = (u[u.length - 4] | (u[u.length - 3] << 8) |
                                 (u[u.length - 2] << 16) | (u[u.length - 1] << 24)) >>> 0;
                    var out = new Uint8Array(isize || 65536), op = 0;
                    var bp = p, bb = 0, bc = 0;
                    function bits(n) {
                        while (bc < n) { bb |= u[bp++] << bc; bc += 8; }
                        var v = bb & ((1 << n) - 1);
                        bb >>>= n; bc -= n;
                        return v;
                    }
                    function grow(need) {
                        if (op + need <= out.length) return;
                        var cap = out.length;
                        while (cap < op + need) cap *= 2;
                        var b = new Uint8Array(cap);
                        b.set(out.subarray(0, op));
                        out = b;
                    }
                    var LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
                    var LEXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
                    var DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
                    var DEXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
                    var CLORD = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
                    var fixedLit = null, fixedDist = null;
                    function buildHuff(lengths, off, n) {
                        var count = new Int32Array(16), i;
                        for (i = 0; i < n; i++) count[lengths[off + i]]++;
                        count[0] = 0;
                        var offs = new Int32Array(16), total = 0;
                        for (i = 1; i < 16; i++) { offs[i] = total; total += count[i]; }
                        var sym = new Int32Array(total);
                        for (i = 0; i < n; i++) {
                            var l = lengths[off + i];
                            if (l) sym[offs[l]++] = i;
                        }
                        return { c: count, s: sym };
                    }
                    function dec(h) {
                        var code = 0, first = 0, index = 0;
                        for (var len = 1; len < 16; len++) {
                            code |= bits(1);
                            var cnt = h.c[len];
                            if (code - first < cnt) return h.s[index + (code - first)];
                            index += cnt;
                            first = (first + cnt) << 1;
                            code <<= 1;
                        }
                        return -1;
                    }
                    function getFixed() {
                        if (fixedLit) return;
                        var lens = new Uint8Array(320), i;
                        for (i = 0; i < 144; i++) lens[i] = 8;
                        for (; i < 256; i++) lens[i] = 9;
                        for (; i < 280; i++) lens[i] = 7;
                        for (; i < 320; i++) lens[i] = 8;
                        fixedLit = buildHuff(lens, 0, 288);
                        var dl = new Uint8Array(32);
                        for (i = 0; i < 32; i++) dl[i] = 5;
                        fixedDist = buildHuff(dl, 0, 32);
                    }
                    var fin;
                    do {
                        fin = bits(1);
                        var type = bits(2);
                        if (type === 0) {
                            var dd = bc & 7;
                            bb >>>= dd; bc -= dd;
                            bp -= bc >> 3; bb = 0; bc = 0;
                            var slen = u[bp] | (u[bp + 1] << 8);
                            bp += 4;
                            grow(slen);
                            out.set(u.subarray(bp, bp + slen), op);
                            op += slen; bp += slen;
                        } else {
                            var lit, dist;
                            if (type === 1) { getFixed(); lit = fixedLit; dist = fixedDist; }
                            else if (type === 2) {
                                var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
                                var cl = new Uint8Array(19), i2;
                                for (i2 = 0; i2 < hclen; i2++) cl[CLORD[i2]] = bits(3);
                                var clh = buildHuff(cl, 0, 19);
                                var lens = new Uint8Array(hlit + hdist), nn = 0;
                                while (nn < lens.length) {
                                    var s = dec(clh);
                                    if (s < 16) lens[nn++] = s;
                                    else if (s === 16) { var r = 3 + bits(2), pr = nn ? lens[nn - 1] : 0; while (r-- && nn < lens.length) lens[nn++] = pr; }
                                    else if (s === 17) { var r2 = 3 + bits(3); while (r2-- && nn < lens.length) lens[nn++] = 0; }
                                    else { var r3 = 11 + bits(7); while (r3-- && nn < lens.length) lens[nn++] = 0; }
                                }
                                lit = buildHuff(lens, 0, hlit);
                                dist = buildHuff(lens, hlit, hdist);
                            } else return null;
                            for (;;) {
                                var sym = dec(lit);
                                if (sym < 0) return null;
                                if (sym < 256) { grow(1); out[op++] = sym; }
                                else if (sym === 256) break;
                                else {
                                    sym -= 257;
                                    if (sym >= LBASE.length) return null;
                                    var len = LBASE[sym] + bits(LEXT[sym]);
                                    var ds = dec(dist);
                                    if (ds < 0 || ds >= DBASE.length) return null;
                                    var distv = DBASE[ds] + bits(DEXT[ds]);
                                    if (distv > op) return null;
                                    grow(len);
                                    var src = op - distv;
                                    while (len--) out[op++] = out[src++];
                                }
                            }
                        }
                    } while (!fin);
                    return out.subarray(0, op);
                }
                function w15unzip(u) {
                    /* 原生解压优先（快），不可用或失败时回落到纯 JS 解压 */
                    var hasNative = typeof DecompressionStream !== 'undefined' && typeof Response !== 'undefined' &&
                                    typeof Blob !== 'undefined' && Blob.prototype && Blob.prototype.stream;
                    if (hasNative) {
                        try {
                            return new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer().then(
                                function(ab) { return new Uint8Array(ab); },
                                function() { return w15gunzipJS(u); });
                        } catch (e) { /* 继续走 JS 降级 */ }
                    }
                    return Promise.resolve().then(function() { return w15gunzipJS(u); });
                }
                var W15_READY = Promise.resolve().then(function() {
                    var jobs = [
                        ['H', W15_H, Uint16Array, 2], ['T', W15_T, Uint8Array, 1],
                        ['R', W15_R, Uint16Array, 2], ['M', W15_M, Uint8Array, 1], ['K', W15_K, Uint8Array, 1],
                        ['Z', W17_HZ, Uint16Array, 2]
                    ];
                    var _unzipDone = 0;
                    /* 每个分片解压完成都推进进度条（供统一进度引擎读取） */
                    function _up() { window.__fhUnzipP = _unzipDone / (jobs.length + 1); }
                    _up();
                    return Promise.all(jobs.map(function(j) {
                        return (j[1] ? w15unzip(w15prep(j[1])) : Promise.resolve(null)).then(function(r) {
                            _unzipDone++; _up();
                            return r;
                        });
                    })).then(function(res) {
                        var d = {};
                        for (var di = 0; di < jobs.length; di++) d[jobs[di][0]] = res[di] ? w15decode(res[di], jobs[di][2], jobs[di][3]) : null;
                        W15h = d.H; W15t = d.T; W15d = null;
                        W15r = d.R; W15m = d.M; W15k = d.K; W17hz = d.Z;
                        for (var hi = 0; hi < W15h.length; hi++) {
                            var hv = W15h[hi];
                            W15h[hi] = hv <= 600 ? (hv * 0.5) : (300 + (hv - 600) * 0.85);
                        }
                        W15_H = W15_T = W15_R = W15_M = W15_K = W17_HZ = '';
                        try { buildRoadNetwork(); } catch (eRoad) { if (window.console) console.error('road gen failed:', eRoad); }
                        window.__fhUnzipP = 1;
                    });
                });
                function w15Idx(x, z) {
                    var fx = (x / (WORLD_SIZE * 2) + 0.5) * W15_N;
                    var fz = (z / (WORLD_SIZE * 2) + 0.5) * W15_N;
                    if (!(fx >= 0)) fx = 0; else if (fx >= W15_N) fx = W15_N - 1;
                    if (!(fz >= 0)) fz = 0; else if (fz >= W15_N) fz = W15_N - 1;
                    return (fz | 0) * W15_N + (fx | 0);
                }
                var _w17 = [1, 1];
                var _w17cos = null;
                function w17Plane(d, x0, z0, tx, tz) {
                    var n = W17_N, b = d * n;
                    var a = W17hz[(b + z0) * n + x0], c = W17hz[(b + z0) * n + x0 + 1];
                    var e = W17hz[(b + z0 + 1) * n + x0], f = W17hz[(b + z0 + 1) * n + x0 + 1];
                    var u = a + (c - a) * tx, v = e + (f - e) * tx;
                    return u + (v - u) * tz;
                }
                function w17Sample(x, z, out) {
                    out[0] = 1; out[1] = 1;
                    if (!W17hz) return;
                    if (!_w17cos) {
                        _w17cos = new Float32Array(1000);
                        for (var q = 0; q < 1000; q++) _w17cos[q] = Math.cos(q * 0.1 * Math.PI / 180);
                    }
                    var n = W17_N, s = WORLD_SIZE * 2;
                    var fx = (x / s + 0.5) * n, fz = (z / s + 0.5) * n;
                    if (!(fx >= 0)) fx = 0; else if (fx >= n - 1) fx = n - 1 - 1e-6;
                    if (!(fz >= 0)) fz = 0; else if (fz >= n - 1) fz = n - 1 - 1e-6;
                    var x0 = fx | 0, z0 = fz | 0, tx = fx - x0, tz = fz - z0;
                    var ao = 0;
                    for (var d = 0; d < 8; d++) ao += _w17cos[w17Plane(d, x0, z0, tx, tz) | 0];
                    ao *= 0.125;
                    var rel = (ao - 0.981) * 54.05;
                    if (!(rel >= 0)) rel = 0; else if (rel > 1) rel = 1;
                    out[0] = 0.70 + 0.32 * rel;
                    var hx = sunDir.x, hz = sunDir.z;
                    var hl = Math.sqrt(hx * hx + hz * hz);
                    if (hl < 1e-5) hl = 1;
                    var p = Math.atan2(hz / hl, hx / hl) / (Math.PI / 4);
                    var i0 = Math.floor(p), fr = p - i0;
                    i0 = ((i0 % 8) + 8) % 8;
                    var t0v = w17Plane(i0, x0, z0, tx, tz);
                    var th = t0v + (w17Plane((i0 + 1) % 8, x0, z0, tx, tz) - t0v) * fr;
                    var elev = Math.atan2(sunDir.y, hl) * 180 / Math.PI;
                    var sh = (elev * 0.6 - th * 0.1) / 8;
                    out[1] = sh < 0 ? 0 : (sh > 1 ? 1 : sh);
                }

                function getTerrainHeight(x, z) {
                x = wrapPos(x); z = wrapPos(z);
                if (W15h) {
                    var _fx = (x / (WORLD_SIZE * 2) + 0.5) * W15_N;
                    var _fz = (z / (WORLD_SIZE * 2) + 0.5) * W15_N;
                    if (!(_fx >= 0)) _fx = 0; else if (_fx >= W15_N - 1) _fx = W15_N - 1 - 1e-6;
                    if (!(_fz >= 0)) _fz = 0; else if (_fz >= W15_N - 1) _fz = W15_N - 1 - 1e-6;
                    var _x0 = _fx | 0, _z0 = _fz | 0, _tx = _fx - _x0, _tz = _fz - _z0, _s = W15_N;
                    var _a = W15h[_z0 * _s + _x0], _b = W15h[_z0 * _s + _x0 + 1];
                    var _c = W15h[(_z0 + 1) * _s + _x0], _e = W15h[(_z0 + 1) * _s + _x0 + 1];
                    var _u = _a + (_b - _a) * _tx, _v = _c + (_e - _c) * _tx;
                    return (_u + (_v - _u) * _tz) * 0.1;
                }
                var fx = (x / (WORLD_SIZE * 2) + 0.5) * (GRID_RES - 1);
                var fz = (z / (WORLD_SIZE * 2) + 0.5) * (GRID_RES - 1);
                if (fx < 0 || fx >= GRID_RES - 1 || fz < 0 || fz >= GRID_RES - 1) return 0;
                var x0 = Math.floor(fx);
                var z0 = Math.floor(fz);
                var tx = fx - x0;
                var tz = fz - z0;
                var h00 = heightGrid[z0 * GRID_RES + x0];
                var h10 = heightGrid[z0 * GRID_RES + x0 + 1];
                var h01 = heightGrid[(z0 + 1) * GRID_RES + x0];
                var h11 = heightGrid[(z0 + 1) * GRID_RES + x0 + 1];
                var h0 = h00 + (h10 - h00) * tx;
                var h1 = h01 + (h11 - h01) * tx;
                return h0 + (h1 - h0) * tz;
            }


            function groundH(x, z) {
                var st = T3_STEP;
                var fx = x / st, fz = z / st;
                var i0 = Math.floor(fx), j0 = Math.floor(fz);
                var tx = fx - i0, tz = fz - j0;
                var x0 = i0 * st, z0 = j0 * st;
                var h00 = getTerrainHeight(x0, z0);
                var h10 = getTerrainHeight(x0 + st, z0);
                var h01 = getTerrainHeight(x0, z0 + st);
                var h11 = getTerrainHeight(x0 + st, z0 + st);
                var ha = h00 + (h10 - h00) * tx;
                var hb = h01 + (h11 - h01) * tx;
                return ha + (hb - ha) * tz;
            }

            function getTerrainType(x, z) {
                x = wrapPos(x); z = wrapPos(z);
                if (W15t) return TERRAIN_KEYS[W15t[w15Idx(x, z)]];
                var fx = Math.floor((x / (WORLD_SIZE * 2) + 0.5) * GRID_RES);
                var fz = Math.floor((z / (WORLD_SIZE * 2) + 0.5) * GRID_RES);
                if (fx < 0) fx = 0; if (fx >= GRID_RES) fx = GRID_RES - 1;
                if (fz < 0) fz = 0; if (fz >= GRID_RES) fz = GRID_RES - 1;
                return TERRAIN_KEYS[terrainGrid[fz * GRID_RES + fx]];
            }

            function getTerrainInfo(x, z) {
                var type = getTerrainType(x, z);
                return TERRAIN[type] || TERRAIN.grass;
            }

            function smoothHeightGrid() {
                var n = GRID_RES * GRID_RES;
                var tmp = new Float32Array(n);
                var wgt = [1, 2, 1, 2, 4, 2, 1, 2, 1];
                for (var y = 0; y < GRID_RES; y++) {
                    for (var x = 0; x < GRID_RES; x++) {
                        var sum = 0, wsum = 0, wi = 0;
                        for (var dy = -1; dy <= 1; dy++) {
                            var yy = y + dy;
                            if (yy < 0 || yy >= GRID_RES) { wi += 3; continue; }
                            for (var dx = -1; dx <= 1; dx++) {
                                var xx = x + dx;
                                var ww = wgt[wi++];
                                if (xx < 0 || xx >= GRID_RES) continue;
                                sum += heightGrid[yy * GRID_RES + xx] * ww;
                                wsum += ww;
                            }
                        }
                        tmp[y * GRID_RES + x] = wsum ? sum / wsum : heightGrid[y * GRID_RES + x];
                    }
                }
                heightGrid.set(tmp);
            }

            var colorGrid = null;
            function buildTerrainColorGrid() {
                var n = GRID_RES * GRID_RES;
                colorGrid = new Uint8Array(n * 3);
                var i, o, c;
                var terrRGB = new Array(TERRAIN_KEYS.length);
                for (var ri = 0; ri < TERRAIN_KEYS.length; ri++) terrRGB[ri] = parseRGB(TERRAIN[TERRAIN_KEYS[ri]].color);
                for (i = 0; i < n; i++) {
                    c = terrRGB[terrainGrid[i]];
                    o = i * 3;
                    colorGrid[o] = c[0]; colorGrid[o + 1] = c[1]; colorGrid[o + 2] = c[2];
                }
                var idxW0 = TERRAIN_IDX.water, idxA0 = TERRAIN_IDX.asphalt, idxS0 = TERRAIN_IDX.snow;
                for (i = 0; i < n; i++) {
                    var gx0 = i % GRID_RES, gy0 = (i / GRID_RES) | 0;
                    var cg1 = (noiseHash(gx0, gy0) - 0.5) * 28;
                    var cg2 = (noiseHash((gx0 >> 3) + 91, (gy0 >> 3) + 17) - 0.5) * 34;
                    var cg3 = (noiseHash((gx0 >> 5) + 311, (gy0 >> 5) + 57) - 0.5) * 26;
                    var nv = cg1 + cg2 + cg3;
                    o = i * 3;
                    var st0 = terrainGrid[i], hh0 = heightGrid[i], eT = 0;
                    /* 海拔带来的干湿/冷暖过渡：低地更润更绿，高地更干更暖 */
                    if (st0 !== idxW0 && st0 !== idxA0 && st0 !== idxS0) {
                        eT = (hh0 - 30) * 0.55;
                        if (eT > 20) eT = 20; else if (eT < -14) eT = -14;
                    }
                    var r0 = colorGrid[o] + nv + eT;
                    var g0 = colorGrid[o + 1] + nv + eT * 0.55;
                    var b0 = colorGrid[o + 2] + nv * 0.9 - eT * 0.6;
                    colorGrid[o] = r0 < 0 ? 0 : (r0 > 255 ? 255 : r0);
                    colorGrid[o + 1] = g0 < 0 ? 0 : (g0 > 255 ? 255 : g0);
                    colorGrid[o + 2] = b0 < 0 ? 0 : (b0 > 255 ? 255 : b0);
                }
                var smoothGrid = new Uint8Array(colorGrid);
                var wts = [1, 2, 1, 2, 4, 2, 1, 2, 1];
                for (var sy = 0; sy < GRID_RES; sy++) {
                    for (var sx = 0; sx < GRID_RES; sx++) {
                        var sid = sy * GRID_RES + sx;
                        var stype = terrainGrid[sid];
                        if (stype === TERRAIN_IDX.asphalt || stype === TERRAIN_IDX.water) continue;
                        var sr = 0, sg = 0, sb = 0, sw = 0, wi = 0;
                        for (var sdy = -1; sdy <= 1; sdy++) {
                            var syy = sy + sdy;
                            if (syy < 0 || syy >= GRID_RES) { wi += 3; continue; }
                            for (var sdx = -1; sdx <= 1; sdx++) {
                                var sxx = sx + sdx;
                                var sww = wts[wi++];
                                if (sxx < 0 || sxx >= GRID_RES) continue;
                                var snid = syy * GRID_RES + sxx;
                                var snt = terrainGrid[snid];
                                if (snt !== stype) continue;
                                var so = snid * 3;
                                sr += colorGrid[so] * sww;
                                sg += colorGrid[so + 1] * sww;
                                sb += colorGrid[so + 2] * sww;
                                sw += sww;
                            }
                        }
                        if (!sw) continue;
                        var sdo = sid * 3;
                        smoothGrid[sdo] = sr / sw;
                        smoothGrid[sdo + 1] = sg / sw;
                        smoothGrid[sdo + 2] = sb / sw;
                    }
                }
                colorGrid = smoothGrid;
                paintRiverBanks();
            }

            /* 河流：按水深做明暗过渡，并在岸边铺出沙石浅滩，让河岸更接近真实冲积岸线 */
            function paintRiverBanks() {
                if (!colorGrid || !heightGrid) return;
                var GR = GRID_RES;
                var idxWater = TERRAIN_IDX.water;
                var idxAsphalt = TERRAIN_IDX.asphalt;
                if (idxWater === undefined) return;
                var wy, wx, wid, o, dy, dx, yy, xx, nid;
                for (wy = 0; wy < GR; wy++) {
                    for (wx = 0; wx < GR; wx++) {
                        wid = wy * GR + wx;
                        if (terrainGrid[wid] !== idxWater) continue;
                        var landMax = -1e9, hasLand = false;
                        for (dy = -2; dy <= 2; dy++) {
                            yy = wy + dy; if (yy < 0 || yy >= GR) continue;
                            for (dx = -2; dx <= 2; dx++) {
                                xx = wx + dx; if (xx < 0 || xx >= GR) continue;
                                nid = yy * GR + xx;
                                if (terrainGrid[nid] === idxWater) continue;
                                var hh = heightGrid[nid];
                                if (hh > landMax) landMax = hh;
                                hasLand = true;
                            }
                        }
                        var depth = hasLand ? landMax - heightGrid[wid] : 0;
                        if (depth < 0) depth = 0;
                        var df = depth / 14; if (df > 1) df = 1;
                        o = wid * 3;
                        colorGrid[o] = 74 + (14 - 74) * df;
                        colorGrid[o + 1] = 172 + (58 - 172) * df;
                        colorGrid[o + 2] = 178 + (120 - 178) * df;
                    }
                }
                var shore = [208, 192, 160];
                var out2 = new Uint8Array(colorGrid);
                for (wy = 0; wy < GR; wy++) {
                    for (wx = 0; wx < GR; wx++) {
                        wid = wy * GR + wx;
                        var t = terrainGrid[wid];
                        if (t === idxWater || t === idxAsphalt) continue;
                        var best = 9;
                        for (dy = -2; dy <= 2; dy++) {
                            yy = wy + dy; if (yy < 0 || yy >= GR) continue;
                            for (dx = -2; dx <= 2; dx++) {
                                xx = wx + dx; if (xx < 0 || xx >= GR) continue;
                                if (terrainGrid[yy * GR + xx] !== idxWater) continue;
                                var man = Math.abs(dx) + Math.abs(dy);
                                if (man < best) best = man;
                            }
                        }
                        if (best > 2) continue;
                        var k = best <= 1 ? 0.55 : 0.22;
                        o = wid * 3;
                        out2[o] = colorGrid[o] + (shore[0] - colorGrid[o]) * k;
                        out2[o + 1] = colorGrid[o + 1] + (shore[1] - colorGrid[o + 1]) * k;
                        out2[o + 2] = colorGrid[o + 2] + (shore[2] - colorGrid[o + 2]) * k;
                    }
                }
                colorGrid = out2;
            }
            /* 地表基色缓存：避免每次取色都去 parseRGB 字符串 */
            var _tcRGBCache = null;
            function tcRGB(type) {
                if (!_tcRGBCache) _tcRGBCache = {};
                var v = _tcRGBCache[type];
                if (!v) v = _tcRGBCache[type] = parseRGB((TERRAIN[type] || TERRAIN.grass).color);
                return v;
            }

            /* 盛行风向（世界坐标单位向量）：用来区分迎风坡与背风坡 */
            var WIND_X = 0.80, WIND_Z = 0.60;
            /* 山顶参考高度：整图采样一次，用于确定雪线 */
            var _hRef = 0, _hRefDone = false;
            function heightRef() {
                if (_hRefDone) return _hRef;
                if (typeof W15h === 'undefined' || !W15h) return 1e9;  /* 地形数据未就绪：先不采样 */
                var mx = 0;
                for (var a = 0; a < 40; a++) {
                    for (var b = 0; b < 40; b++) {
                        var hh = getTerrainHeight((a / 39 - 0.5) * WORLD_SIZE * 2, (b / 39 - 0.5) * WORLD_SIZE * 2);
                        if (hh > mx) mx = hh;
                    }
                }
                _hRef = mx > 1 ? mx : 1;
                _hRefDone = true;
                return _hRef;
            }

            function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
            function smooth01(v) { v = clamp01(v); return v * v * (3 - 2 * v); }

            /*
             * 地表取色：在「群系基色」之上叠加四层，让山体与群系有层次、有质感
             *   1) 坡度   —— 陡坡剥蚀出岩屑与碎石（灰褐、颗粒感）
             *   2) 海拔   —— 雪线以上逐渐被积雪覆盖，雪线附近先露岩石
             *   3) 坡向   —— 迎风坡干燥偏暖、背风坡湿润偏绿（迎风 / 背风）
             *   4) 水深   —— 河流由岸边浅滩到河心深水的青绿→深蓝过渡
             * 另叠加大尺度色斑与细颗粒噪声，地表不再是单色块。
             */
            function getTerrainColor(x, z) {
                var type = getTerrainType(x, z);
                var base = tcRGB(type);
                var r = base[0], g = base[1], b = base[2];
                var isWater = (type === 'water');
                var h = getTerrainHeight(x, z);

                var dd = 5;
                var hx = getTerrainHeight(x + dd, z) - getTerrainHeight(x - dd, z);
                var hz = getTerrainHeight(x, z + dd) - getTerrainHeight(x, z - dd);
                var sl = Math.sqrt(hx * hx + hz * hz);
                var slope = sl / (2 * dd);

                if (isWater) {
                    /* 水深：取四周陆地最高点作为岸高，浅滩偏青、河心偏深蓝 */
                    var landMax = -1e9;
                    for (var wi = 0; wi < 8; wi++) {
                        var ax = x + ((wi === 0 || wi === 1 || wi === 7) ? 9 : (wi === 3 || wi === 4 || wi === 5) ? -9 : 0);
                        var az = z + ((wi >= 1 && wi <= 3) ? 9 : (wi >= 5 && wi <= 7) ? -9 : 0);
                        if (getTerrainType(ax, az) !== 'water') {
                            var lh = getTerrainHeight(ax, az);
                            if (lh > landMax) landMax = lh;
                        }
                    }
                    var depth = landMax > -1e8 ? (landMax - h) : 6;
                    if (depth < 0) depth = 0;
                    var df = smooth01(depth / 11);
                    r = 96 + (14 - 96) * df;
                    g = 196 + (58 - 196) * df;
                    b = 204 + (124 - 204) * df;
                    /* 水面细波纹 */
                    var wn = (fbm(x * 0.06 + 21.3, z * 0.06 - 9.4, 2) - 0.5) * 26;
                    r += wn * 0.5; g += wn; b += wn * 1.2;
                } else {
                    /* 1) 陡坡 → 岩屑 */
                    var rockK = smooth01((slope - 0.38) / 0.55);
                    if (rockK > 0) {
                        var rk = fbm(x * 0.055 + 13.1, z * 0.055 - 4.3, 2);
                        var rrr = 92 + rk * 54, rgg = 84 + rk * 48, rbb = 74 + rk * 44;
                        r += (rrr - r) * rockK; g += (rgg - g) * rockK; b += (rbb - b) * rockK;
                    }

                    /* 2) 海拔 → 雪线 */
                    var href = heightRef();
                    var snowK = smooth01((h / href - 0.68) / 0.24);
                    if (snowK > 0) {
                        var sn = fbm(x * 0.07 - 3.7, z * 0.07 + 8.2, 2);
                        var sc = 198 + sn * 52;
                        r += (sc - r) * snowK; g += (sc + 4 - g) * snowK; b += (sc + 12 - b) * snowK;
                    }

                    /* 3) 迎风坡 / 背风坡 */
                    if (sl > 0.6) {
                        var wFace = (-hx * WIND_X - hz * WIND_Z) / (sl * 0.995);
                        if (wFace > 0) {
                            var kw = wFace * wFace;
                            r = r * (1 + 0.30 * kw) + 30 * kw;
                            g = g * (1 + 0.10 * kw) + 6 * kw;
                            b = b * (1 - 0.22 * kw);
                        } else {
                            var kl = wFace * wFace;
                            r = r * (1 - 0.20 * kl);
                            g = g * (1 + 0.17 * kl);
                            b = b * (1 + 0.07 * kl);
                        }
                    }
                }

                /* 4) 大尺度色斑 + 细颗粒：让地表有真实颗粒与色差 */
                var n1 = fbm(x * 0.011 + 7.7, z * 0.011 + 3.3, 3) - 0.5;
                var n2 = noiseHash((x * 0.06) | 0, (z * 0.06) | 0) - 0.5;
                r += n1 * 50 + n2 * 22;
                g += n1 * 46 + n2 * 21;
                b += n1 * 38 + n2 * 17;

                return [r < 0 ? 0 : (r > 255 ? 255 : r),
                        g < 0 ? 0 : (g > 255 ? 255 : g),
                        b < 0 ? 0 : (b > 255 ? 255 : b)];
            }


            function isOnMountain(x, z) {
                for (var i = 0; i < mountains.length; i++) {
                    var m = mountains[i];
                    var dx = x - m.x;
                    var dz = z - m.z;
                    if (Math.sqrt(dx * dx + dz * dz) < m.radius * 0.95) return true;
                }
                return false;
            }

            function isOnRoad(x, z) {
                if (W15d) return W15d[w15Idx(x, z)] === 0;
                return getTerrainType(x, z) === 'asphalt';
            }

            function biomeRegion(wx, wz, edge) {
                if (wx + edge > 1400 && wz - edge < -1400) return 'alpine';
                if (wx - edge > 1400 && wz + edge > 1400) return 'jungle';
                if (wx + edge < -1400 && wz + edge > 1400) return 'city';
                if (wx - edge < -1400 && wz - edge < -1400) return 'desert';
                return '';
            }
            function getBiomeName(x, z) {
                var t = getTerrainType(x, z);
                var h = groundH(x, z);
                if (t === 'snow') return '高山雪原';
                if (t === 'mountain') return h > 120 ? '高山岩脊' : '山地';
                if (t === 'forest') return '密林';
                if (t === 'sand') return '荒漠戈壁';
                if (t === 'dirt') return '荒土小径';
                if (t === 'plateau') return '高原台地';
                if (t === 'gravel') return '现代住宅';
                if (t === 'asphalt') return '城市公路';
                if (t === 'mud') return '湿地泥沼';
                if (t === 'water') return '河流湖泊';
                if (t === 'hill') return '丘陵草原';
                if (t === 'grass') {
                    var edge = (fbm(x * 0.0011 + 7.7, z * 0.0011 + 3.1, 3) - 0.5) * 1400;
                    return biomeRegion(x, z, edge) === 'city' ? '现代住宅' : '丘陵草原';
                }
                return '';
            }
            function applyBiomeRegions() {
                var idxSnow = TERRAIN_KEYS.indexOf('snow');
                var idxMountain = TERRAIN_KEYS.indexOf('mountain');
                var idxForest = TERRAIN_KEYS.indexOf('forest');
                var idxMud = TERRAIN_KEYS.indexOf('mud');
                var idxGrass = TERRAIN_KEYS.indexOf('grass');
                var idxPlateau = TERRAIN_KEYS.indexOf('plateau');
                var idxAsphalt = TERRAIN_KEYS.indexOf('asphalt');
                var idxSand = TERRAIN_KEYS.indexOf('sand');
                var idxDirt = TERRAIN_KEYS.indexOf('dirt');
                var idxHill = TERRAIN_KEYS.indexOf('hill');
                for (var gy = 0; gy < GRID_RES; gy++) {
                    for (var gx = 0; gx < GRID_RES; gx++) {
                        var id = gy * GRID_RES + gx;
                        var t = terrainGrid[id];
                        if (t === TERRAIN_IDX.water) continue;
                        var wx = (gx / GRID_RES - 0.5) * WORLD_SIZE * 2;
                        var wz = (gy / GRID_RES - 0.5) * WORLD_SIZE * 2;
                        var edge = (fbm(wx * 0.0011 + 7.7, wz * 0.0011 + 3.1, 3) - 0.5) * 1400;
                        var h = heightGrid[id];
                        var reg = biomeRegion(wx, wz, edge);
                        if (reg === 'alpine') {
                            if (t !== idxAsphalt) {
                                if (h > 150) t = idxSnow;
                                else if (h > 62) t = idxMountain;
                                else if (t === idxPlateau || t === idxSand) t = idxGrass;
                            }
                        } else if (reg === 'jungle') {
                            if (t !== idxAsphalt) {
                                if (t === idxSand || t === idxSnow || t === idxMountain) t = idxForest;
                                else if (t === idxPlateau || t === idxHill) t = idxGrass;
                                else if (t === idxGrass) t = edge > -260 ? idxForest : idxMud;
                            }
                        } else if (reg === 'city') {
                            if (t === idxMountain && h < 110) t = idxPlateau;
                            else if (t === idxSnow && h < 110) t = idxGrass;
                            var rn1 = fbm(wx * 0.0035 + 11.3, wz * 0.0035 + 5.9, 2) - 0.5;
                            var rn2 = fbm(wx * 0.0035 + 71.7, wz * 0.0035 + 43.1, 2) - 0.5;
                            var rx = ((wx + rn1 * 300 + 200000) % 640), rz = ((wz + rn2 * 300 + 200000) % 640);
                            var flatRoad = heightGrid[id] < 150 &&
                                Math.abs(heightGrid[id] - heightGrid[id + 1]) < 7 &&
                                Math.abs(heightGrid[id] - heightGrid[id + GRID_RES]) < 7;
                            if ((rx < 40 || rz < 40) && flatRoad) t = idxAsphalt;
                            else if (t === idxForest || t === idxHill || t === idxSand) t = idxGrass;
                        } else if (reg === 'desert') {
                            if (t !== idxAsphalt) {
                                if (t === idxForest || t === idxSnow) t = idxSand;
                                else if (t === idxGrass || t === idxHill) t = edge > 0 ? idxSand : idxDirt;
                                else if (t === idxPlateau) t = idxDirt;
                            }
                        }
                        terrainGrid[id] = t;
                    }
                }
            }

            function generateTrees() {
                trees = [];
                var attempts = 0;
                var maxAttempts = TREE_COUNT * 9;
                var SPECIES = [
                    { type: 'pine',   color: '#1a3a1a', color2: '#255025', hMin: 14, hMax: 30, w: 0.55 },
                    { type: 'pine',   color: '#14301c', color2: '#1e4428', hMin: 18, hMax: 36, w: 0.48 },
                    { type: 'oak',    color: '#2a4a2a', color2: '#4a6a30', hMin: 10, hMax: 20, w: 0.85 },
                    { type: 'oak',    color: '#3a5a24', color2: '#6a7a2e', hMin: 8,  hMax: 16, w: 1.0 },
                    { type: 'maple',  color: '#b0611d', color2: '#d68a2a', hMin: 11, hMax: 22, w: 0.9 },
                    { type: 'maple',  color: '#c07a22', color2: '#e0a534', hMin: 9,  hMax: 18, w: 0.95 },
                    { type: 'willow', color: '#3a6a4a', color2: '#4f8a5a', hMin: 10, hMax: 19, w: 1.1 },
                    { type: 'palm',   color: '#2a6a3a', color2: '#3a8a4a', hMin: 12, hMax: 24, w: 0.7 },
                    { type: 'birch',  color: '#8a8a3a', color2: '#c9b84a', hMin: 13, hMax: 26, w: 0.5 },
                    { type: 'bush',   color: '#2a4a26', color2: '#3a5f30', hMin: 4,  hMax: 8,  w: 1.2 }
                ];
                var DESERT_SPECIES = [
                    { type: 'bush', color: '#6e6a3c', color2: '#7f7442', hMin: 3, hMax: 6, w: 1.0 },
                    { type: 'bush', color: '#7a6a4a', color2: '#8a7a52', hMin: 2.5, hMax: 5, w: 1.15 },
                    { type: 'palm', color: '#4a6a3a', color2: '#5a7a42', hMin: 9, hMax: 16, w: 0.55 }
                ];
                /* 山地树种：耐寒针叶与高山灌木，个头矮、抗风，同样能被车撞断 */
                var MNT_SPECIES = [
                    { type: 'pine',  color: '#1c3a26', color2: '#2b4f33', hMin: 9,  hMax: 20, w: 0.50 },
                    { type: 'pine',  color: '#16301f', color2: '#24462c', hMin: 7,  hMax: 16, w: 0.44 },
                    { type: 'birch', color: '#7f8a4a', color2: '#a8a35a', hMin: 8,  hMax: 15, w: 0.50 },
                    { type: 'bush',  color: '#2f4a30', color2: '#41603a', hMin: 2.5, hMax: 6, w: 1.05 }
                ];
                while (trees.length < TREE_COUNT && attempts < maxAttempts) {
                    attempts++;
                    var x = (Math.random() - 0.5) * WORLD_SIZE * 1.8;
                    var z = (Math.random() - 0.5) * WORLD_SIZE * 1.8;
                    var distFromCenter = Math.sqrt(x * x + z * z);
                    if (distFromCenter < WORLD_SIZE * 0.14) continue;
                    if (isOnRoad(x, z)) continue;
                    var terrainType = getTerrainType(x, z);
                    var isMnt = isOnMountain(x, z) || terrainType === 'mountain';
                    var desert = (terrainType === 'sand' || terrainType === 'dirt');
                    if (isMnt) {
                        /* 山上也长树：稀疏、成小丛，越接近雪线越少 */
                        if (terrainType === 'water' || terrainType === 'sand' ||
                            terrainType === 'mud' || terrainType === 'plateau') continue;
                        if (terrainType === 'snow' && Math.random() < 0.72) continue;
                        if (Math.random() < 0.30) continue;
                    } else {
                        var allowed = (terrainType === 'forest' || terrainType === 'grass' ||
                                       terrainType === 'hill' || terrainType === 'mud' ||
                                       terrainType === 'plateau' || desert);
                        if (!allowed) continue;
                        if (desert) {
                            if (Math.random() < 0.92) continue;
                        } else if (terrainType !== 'forest' && Math.random() < 0.45) continue;
                    }
                    var clusterSize = isMnt ? 2 + Math.floor(Math.random() * 3)
                        : desert ? 1
                        : terrainType === 'forest'
                        ? 3 + Math.floor(Math.random() * 5)
                        : 1 + Math.floor(Math.random() * 3);
                    for (var c = 0; c < clusterSize; c++) {
                        var tx = x + (Math.random() - 0.5) * (isMnt ? 34 : 46);
                        var tz = z + (Math.random() - 0.5) * (isMnt ? 34 : 46);
                        var spPool = isMnt ? MNT_SPECIES : (desert ? DESERT_SPECIES : SPECIES);
                        var sp = spPool[Math.floor(Math.random() * spPool.length)];
                        trees.push({
                            x: tx, z: tz, y: groundH(tx, tz),
                            height: sp.hMin + Math.random() * (sp.hMax - sp.hMin),
                            type: sp.type,
                            w: sp.w * (0.8 + Math.random() * 0.45),
                            seed: Math.random() * 1000,
                            color: Math.random() < 0.7 ? sp.color : sp.color2
                        });
                        if (trees.length >= TREE_COUNT) break;
                    }
                }
                var jAt = 0, jMax = TREE_COUNT * 6;
                var jTarget = Math.floor(TREE_COUNT * 2);
                var jCount = 0;
                while (jCount < jTarget && jAt < jMax) {
                    jAt++;
                    var jx = 1200 + Math.random() * (WORLD_SIZE * 0.88 - 1200);
                    var jz = 1200 + Math.random() * (WORLD_SIZE * 0.88 - 1200);
                    if (isOnRoad(jx, jz) || isOnMountain(jx, jz)) continue;
                    var jt = getTerrainType(jx, jz);
                    if (jt !== 'forest' && jt !== 'grass' && jt !== 'mud' && jt !== 'hill') continue;
                    var jc = 6 + Math.floor(Math.random() * 9);
                    for (var jc2 = 0; jc2 < jc; jc2++) {
                        var jtx = jx + (Math.random() - 0.5) * 64;
                        var jtz = jz + (Math.random() - 0.5) * 64;
                        if (isOnRoad(jtx, jtz) || isOnMountain(jtx, jtz)) continue;
                        var jsp = SPECIES[Math.floor(Math.random() * SPECIES.length)];
                        trees.push({
                            x: jtx, z: jtz, y: groundH(jtx, jtz),
                            height: jsp.hMin + Math.random() * (jsp.hMax - jsp.hMin),
                            type: jsp.type,
                            w: jsp.w * (0.8 + Math.random() * 0.45),
                            seed: Math.random() * 1000,
                            color: Math.random() < 0.7 ? jsp.color : jsp.color2
                        });
                        jCount++;
                        if (jCount >= jTarget) break;
                    }
                }
                buildTreeGrid();
            }

            function generateBuildings() {
                buildings = [];
                var STYLES = [
                    { style: 'modern',  color: '#5a6a7a', roof: '#2a3a4a', w: [14, 26], d: [14, 26], h: [30, 70], tex: 'concrete' },
                    { style: 'modern',  color: '#7a8a9a', roof: '#3a4a5a', w: [12, 22], d: [12, 22], h: [40, 90], tex: 'stucco' },
                    { style: 'classic', color: '#8a6a4a', roof: '#5a3a2a', w: [16, 30], d: [14, 26], h: [16, 34], tex: 'brick' },
                    { style: 'classic', color: '#9a8a6a', roof: '#6a4a3a', w: [16, 32], d: [14, 28], h: [14, 30], tex: 'plaster' },
                    { style: 'house',   color: '#b08a5a', roof: '#8a3a2a', w: [12, 20], d: [10, 18], h: [8, 15],  tex: 'wood' },
                    { style: 'house',   color: '#c4a882', roof: '#7a4a3a', w: [11, 18], d: [10, 16], h: [7, 13],  tex: 'stucco' },
                    { style: 'warehouse', color: '#6a7a8a', roof: '#4a5a6a', w: [30, 55], d: [22, 40], h: [10, 18], tex: 'concrete' },
                    { style: 'brick',   color: '#7a4a3a', roof: '#4a2a22', w: [14, 24], d: [12, 22], h: [18, 40], tex: 'brick' },
                    { style: 'villa',   color: '#d8c8a8', roof: '#9a5a3a', w: [16, 26], d: [14, 24], h: [9, 16],  tex: 'plaster' },
                    { style: 'modern',  color: '#4a5a6e', roof: '#233040', w: [16, 30], d: [14, 26], h: [45, 95], tex: 'glass_facade' },
                    { style: 'modern',  color: '#3a4250', roof: '#1e2430', w: [14, 26], d: [12, 24], h: [30, 70], tex: 'neon_signwall' },
                    { style: 'warehouse', color: '#7a8490', roof: '#4a525c', w: [30, 55], d: [22, 40], h: [10, 18], tex: 'corrugated_metal' },
                    { style: 'warehouse', color: '#8a929c', roof: '#525a64', w: [26, 48], d: [20, 36], h: [9, 16], tex: 'metal_grate' },
                    { style: 'brick',   color: '#8a5a4a', roof: '#4a2a22', w: [14, 24], d: [12, 22], h: [18, 40], tex: 'brick_building' },
                    { style: 'brick',   color: '#6a5a52', roof: '#3a3230', w: [13, 22], d: [11, 20], h: [14, 34], tex: 'neon_graffiti' },
                    { style: 'classic', color: '#b8b4ac', roof: '#6a6a70', w: [18, 32], d: [14, 26], h: [20, 46], tex: 'concrete_wall' },
                    { style: 'house',   color: '#b09a7a', roof: '#7a4a3a', w: [12, 20], d: [10, 18], h: [8, 15],  tex: 'wood_plank' },
                    { style: 'house',   color: '#9a948a', roof: '#5a5048', w: [13, 22], d: [11, 18], h: [8, 16],  tex: 'rock_cliff' },
                    { style: 'villa',   color: '#d8d4cc', roof: '#9a9aa2', w: [16, 26], d: [14, 24], h: [10, 18], tex: 'marble_plaza' }
                ];
                var rndB = roadRng(0xB11D00);
                var target = Math.round(BUILDING_COUNT * 1.45);
                var attempts = 0;
                var maxAttempts = target * 60;
                if (!roadStreets.length) {
                    /* 兜底：路网缺失时按城镇中心生成简易街道 */
                    for (var fb0 = 0; fb0 < roadTowns.length; fb0++) {
                        var ft = roadTowns[fb0], fr = ft.r;
                        roadStreets.push({ ax: ft.x - fr, az: ft.z, bx: ft.x + fr, bz: ft.z, town: fb0 });
                        roadStreets.push({ ax: ft.x, az: ft.z - fr, bx: ft.x, bz: ft.z + fr, town: fb0 });
                    }
                }
                if (!roadStreets.length) return;
                while (buildings.length < target && attempts < maxAttempts) {
                    attempts++;
                    var st = roadStreets[(rndB() * roadStreets.length) | 0];
                    if (!st) break;
                    var sdx = st.bx - st.ax, sdz = st.bz - st.az;
                    var sLen = Math.sqrt(sdx * sdx + sdz * sdz);
                    if (sLen < 1) continue;
                    var t01 = 0.06 + rndB() * 0.88;
                    var sx = st.ax + sdx * t01, sz = st.az + sdz * t01;
                    var nx = -sdz / sLen, nz = sdx / sLen;
                    var side = rndB() < 0.5 ? -1 : 1;
                    var off = 27 + rndB() * 30;
                    var px = sx + nx * side * off, pz = sz + nz * side * off;
                    var dc = Math.sqrt(px * px + pz * pz);
                    if (dc < WORLD_SIZE * 0.05 || dc > WORLD_SIZE * 0.78) continue;
                    if (isOnRoad(px, pz)) continue;
                    if (isOnMountain(px, pz)) continue;
                    var ptt = getTerrainType(px, pz);
                    if (ptt !== 'grass' && ptt !== 'plateau' && ptt !== 'gravel' &&
                        ptt !== 'forest' && ptt !== 'hill' && ptt !== 'dirt') continue;
                    if (getTerrainHeight(px, pz) > 150) continue;
                    var pClose = false;
                    for (var cb = 0; cb < buildings.length; cb++) {
                        var cbx = buildings[cb].x - px, cbz = buildings[cb].z - pz;
                        if (cbx * cbx + cbz * cbz < 520) { pClose = true; break; }
                    }
                    if (pClose) continue;
                    /* 面朝街道 */
                    var fx2 = -nx * side, fz2 = -nz * side;
                    var rot = Math.atan2(fx2, fz2);
                    var st2 = STYLES[Math.floor(rndB() * STYLES.length)];
                    var jc = (rndB() - 0.5) * 30;
                    buildings.push({
                        x: px, z: pz, y: groundH(px, pz),
                        w: st2.w[0] + rndB() * (st2.w[1] - st2.w[0]),
                        d: st2.d[0] + rndB() * (st2.d[1] - st2.d[0]),
                        h: st2.h[0] + rndB() * (st2.h[1] - st2.h[0]),
                        color: shadeColor(st2.color, jc),
                        roofColor: shadeColor(st2.roof, jc * 0.5),
                        wallTex: st2.tex,
                        windowColor: rndB() < 0.5 ? '#ffaa44' : '#aaccff',
                        floors: 0, windowCols: 0,
                        style: st2.style,
                        rot: rot,
                        seed: rndB() * 1000
                    });
                    var b = buildings[buildings.length - 1];
                    b.floors = Math.max(1, Math.floor(b.h / 4));
                    b.windowCols = Math.max(1, Math.floor(b.w / 3));
                }
            }

            function generateBillboards() {
                billboards = [];
                var texts = ['FORZA', 'ELIMINATOR', 'HORIZON', '极速', '淘汰之王', '地平线', '速度', '冠军'];
                var colors = ['#ffaa00', '#ff3333', '#33aaff', '#33ff66', '#ff33aa', '#ffffff'];
                var attempts = 0;
                var maxAttempts = BILLBOARD_COUNT * 8;
                while (billboards.length < BILLBOARD_COUNT && attempts < maxAttempts) {
                    attempts++;
                    var x = (Math.random() - 0.5) * WORLD_SIZE * 1.4;
                    var z = (Math.random() - 0.5) * WORLD_SIZE * 1.4;
                    var distFromCenter = Math.sqrt(x * x + z * z);
                    if (distFromCenter < WORLD_SIZE * 0.2) continue;
                    if (isOnMountain(x, z)) continue;

                    billboards.push({
                        x: x, z: z, y: groundH(x, z),
                        w: 15 + Math.random() * 10,
                        h: 6 + Math.random() * 4,
                        text: texts[Math.floor(Math.random() * texts.length)],
                        color: colors[Math.floor(Math.random() * colors.length)]
                    });
                }
            }

            var CAR_PACKS = [
                { lv: 1, name: '本田 City',     spd: 150, acc: 0.50, str: 0.040, color: '#cc3333', bodyW: 1.75, bodyL: 3.9, bodyH: 0.75, roofStyle: 'box', tailStyle: 'square', spoiler: false, exhausts: 1, type: 'sedan', mass: 1100, drive: 'FWD' },
                { lv: 1, name: '丰田 Yaris',    spd: 148, acc: 0.52, str: 0.041, color: '#4477aa', bodyW: 1.72, bodyL: 3.8, bodyH: 0.72, roofStyle: 'round', tailStyle: 'led', spoiler: false, exhausts: 1, type: 'hatchback', mass: 1050, drive: 'FWD' },
                { lv: 2, name: '斯巴鲁 Legacy', spd: 165, acc: 0.55, str: 0.039, color: '#3366cc', bodyW: 1.85, bodyL: 4.2, bodyH: 0.78, roofStyle: 'smooth', tailStyle: 'square', spoiler: false, exhausts: 1, type: 'sedan', mass: 1350, drive: 'AWD' },
                { lv: 2, name: '大众 Golf',     spd: 160, acc: 0.57, str: 0.038, color: '#888888', bodyW: 1.80, bodyL: 4.0, bodyH: 0.75, roofStyle: 'box', tailStyle: 'led', spoiler: false, exhausts: 1, type: 'hatchback', mass: 1200, drive: 'FWD' },
                { lv: 3, name: '三菱 Lancer',   spd: 180, acc: 0.60, str: 0.037, color: '#cc6633', bodyW: 1.90, bodyL: 4.3, bodyH: 0.80, roofStyle: 'smooth', tailStyle: 'split', spoiler: true, exhausts: 1, type: 'sedan', mass: 1400, drive: 'AWD' },
                { lv: 3, name: '福特 Focus',    spd: 178, acc: 0.62, str: 0.036, color: '#3366aa', bodyW: 1.85, bodyL: 4.2, bodyH: 0.78, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'hatchback', mass: 1300, drive: 'FWD' },
                { lv: 4, name: '丰田 86',       spd: 195, acc: 0.65, str: 0.035, color: '#ff4477', bodyW: 1.88, bodyL: 4.2, bodyH: 0.72, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1250, drive: 'RWD' },
                { lv: 4, name: '马自达 MX-5',   spd: 190, acc: 0.66, str: 0.034, color: '#ff6633', bodyW: 1.78, bodyL: 3.9, bodyH: 0.68, roofStyle: 'round', tailStyle: 'quad', spoiler: false, exhausts: 1, type: 'convertible', mass: 1000, drive: 'RWD' },
                { lv: 5, name: '马自达 RX-7',   spd: 205, acc: 0.68, str: 0.034, color: '#ff2233', bodyW: 1.92, bodyL: 4.3, bodyH: 0.74, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'coupe', mass: 1280, drive: 'RWD' },
                { lv: 5, name: '本田 NSX',      spd: 200, acc: 0.70, str: 0.033, color: '#dddddd', bodyW: 1.88, bodyL: 4.4, bodyH: 0.70, roofStyle: 'smooth', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1350, drive: 'RWD' },
                { lv: 6, name: '奥迪 RS6',      spd: 220, acc: 0.72, str: 0.032, color: '#33cc66', bodyW: 2.0, bodyL: 4.5, bodyH: 0.82, roofStyle: 'smooth', tailStyle: 'led', spoiler: false, exhausts: 2, type: 'sedan', mass: 1850, drive: 'AWD' },
                { lv: 6, name: '宝马 M4',       spd: 218, acc: 0.74, str: 0.031, color: '#2255aa', bodyW: 1.95, bodyL: 4.6, bodyH: 0.78, roofStyle: 'smooth', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1600, drive: 'RWD' },
                { lv: 7, name: '福特拉力',      spd: 230, acc: 0.76, str: 0.031, color: '#cc33cc', bodyW: 2.05, bodyL: 4.4, bodyH: 0.85, roofStyle: 'box', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'hatchback', mass: 1400, drive: 'AWD' },
                { lv: 7, name: '斯巴鲁 WRX',    spd: 228, acc: 0.78, str: 0.030, color: '#ffaa00', bodyW: 2.0, bodyL: 4.5, bodyH: 0.82, roofStyle: 'smooth', tailStyle: 'split', spoiler: true, exhausts: 2, type: 'sedan', mass: 1500, drive: 'AWD' },
                { lv: 8, name: '保时捷 911',    spd: 245, acc: 0.80, str: 0.030, color: '#ffaa00', bodyW: 1.95, bodyL: 4.4, bodyH: 0.74, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1500, drive: 'RWD' },
                { lv: 8, name: '保时捷 Cayman', spd: 240, acc: 0.82, str: 0.029, color: '#ee5500', bodyW: 1.90, bodyL: 4.3, bodyH: 0.72, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1400, drive: 'RWD' },
                { lv: 9, name: '日产 GTR',      spd: 260, acc: 0.84, str: 0.028, color: '#33aaff', bodyW: 2.0, bodyL: 4.6, bodyH: 0.78, roofStyle: 'smooth', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'coupe', mass: 1750, drive: 'AWD' },
                { lv: 9, name: '日产 370Z',     spd: 255, acc: 0.86, str: 0.027, color: '#2255dd', bodyW: 1.92, bodyL: 4.4, bodyH: 0.75, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'coupe', mass: 1550, drive: 'RWD' },
                { lv: 10, name: '兰博 Urus',     spd: 275, acc: 0.88, str: 0.026, color: '#ff5500', bodyW: 2.15, bodyL: 4.8, bodyH: 0.90, roofStyle: 'smooth', tailStyle: 'y-shape', spoiler: true, exhausts: 4, type: 'suv', mass: 2200, drive: 'AWD' },
                { lv: 10, name: '兰博 Huracan', spd: 278, acc: 0.89, str: 0.025, color: '#ffaa00', bodyW: 2.0, bodyL: 4.5, bodyH: 0.72, roofStyle: 'smooth', tailStyle: 'y-shape', spoiler: true, exhausts: 2, type: 'coupe', mass: 1420, drive: 'AWD' },
                { lv: 11, name: '法拉利 SF90',   spd: 285, acc: 0.91, str: 0.024, color: '#ff3333', bodyW: 2.0, bodyL: 4.6, bodyH: 0.72, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'coupe', mass: 1570, drive: 'AWD' },
                { lv: 11, name: '法拉利 488',    spd: 282, acc: 0.92, str: 0.023, color: '#ee2222', bodyW: 1.98, bodyL: 4.5, bodyH: 0.70, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'coupe', mass: 1475, drive: 'RWD' },
                { lv: 12, name: '兰博 Aventador', spd: 292, acc: 0.93, str: 0.023, color: '#aaff22', bodyW: 2.1, bodyL: 4.7, bodyH: 0.72, roofStyle: 'smooth', tailStyle: 'y-shape', spoiler: true, exhausts: 4, type: 'coupe', mass: 1575, drive: 'AWD' },
                { lv: 12, name: '兰博 Sian',      spd: 290, acc: 0.94, str: 0.022, color: '#ccff00', bodyW: 2.08, bodyL: 4.6, bodyH: 0.70, roofStyle: 'smooth', tailStyle: 'y-shape', spoiler: true, exhausts: 2, type: 'coupe', mass: 1520, drive: 'AWD' },
                { lv: 13, name: '迈凯伦 720S',   spd: 298, acc: 0.95, str: 0.022, color: '#ff8800', bodyW: 2.05, bodyL: 4.6, bodyH: 0.72, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1419, drive: 'RWD' },
                { lv: 13, name: '迈凯伦 P1',     spd: 296, acc: 0.96, str: 0.021, color: '#ffaa22', bodyW: 2.02, bodyL: 4.5, bodyH: 0.70, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1490, drive: 'RWD' },
                { lv: 14, name: '布加迪 Chiron', spd: 305, acc: 0.97, str: 0.021, color: '#2244ff', bodyW: 2.2, bodyL: 4.9, bodyH: 0.78, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 4, type: 'hyper', mass: 1996, drive: 'AWD' },
                { lv: 14, name: '布加迪 Veyron', spd: 302, acc: 0.98, str: 0.020, color: '#3355ee', bodyW: 2.18, bodyL: 4.8, bodyH: 0.76, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 4, type: 'hyper', mass: 1888, drive: 'AWD' },
                { lv: 15, name: 'AMG One',       spd: 310, acc: 1.00, str: 0.020, color: '#ffffff', bodyW: 2.15, bodyL: 4.8, bodyH: 0.74, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 4, type: 'hyper', mass: 1695, drive: 'AWD' },
                { lv: 15, name: '红牛 RB17',     spd: 315, acc: 1.00, str: 0.019, color: '#ff2222', bodyW: 2.2, bodyL: 5.0, bodyH: 0.72, roofStyle: 'smooth', tailStyle: 'led', spoiler: true, exhausts: 4, type: 'hyper', mass: 900, drive: 'RWD' },
                { lv: 3, name: '大众 Golf GTI',  spd: 175, acc: 0.56, str: 0.038, color: '#dd2222', bodyW: 1.85, bodyL: 4.3, bodyH: 0.82, roofStyle: 'box', tailStyle: 'led', spoiler: false, exhausts: 2, type: 'hatchback', mass: 1350, drive: 'FWD' },
                { lv: 3, name: '马自达 MX-5',    spd: 170, acc: 0.55, str: 0.040, color: '#2277dd', bodyW: 1.78, bodyL: 4.0, bodyH: 0.70, roofStyle: 'round', tailStyle: 'round', spoiler: false, exhausts: 1, type: 'roadster', mass: 990, drive: 'RWD' },
                { lv: 4, name: '丰田 GR86',      spd: 188, acc: 0.60, str: 0.037, color: '#eeeeee', bodyW: 1.86, bodyL: 4.2, bodyH: 0.72, roofStyle: 'round', tailStyle: 'led', spoiler: false, exhausts: 2, type: 'coupe', mass: 1280, drive: 'RWD' },
                { lv: 4, name: '现代 Elantra N', spd: 192, acc: 0.62, str: 0.037, color: '#11bbdd', bodyW: 1.88, bodyL: 4.6, bodyH: 0.80, roofStyle: 'smooth', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'sedan', mass: 1450, drive: 'FWD' },
                { lv: 5, name: '雷克萨斯 RC F',  spd: 205, acc: 0.66, str: 0.035, color: '#223388', bodyW: 1.95, bodyL: 4.7, bodyH: 0.78, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'coupe', mass: 1700, drive: 'RWD' },
                { lv: 5, name: '宝马 M240i',     spd: 208, acc: 0.67, str: 0.035, color: '#88cc22', bodyW: 1.90, bodyL: 4.5, bodyH: 0.76, roofStyle: 'smooth', tailStyle: 'led', spoiler: false, exhausts: 2, type: 'coupe', mass: 1550, drive: 'RWD' },
                { lv: 6, name: '阿尔法 Giulia',  spd: 220, acc: 0.73, str: 0.032, color: '#cc1133', bodyW: 1.95, bodyL: 4.7, bodyH: 0.78, roofStyle: 'smooth', tailStyle: 'led', spoiler: false, exhausts: 2, type: 'sedan', mass: 1600, drive: 'RWD' },
                { lv: 6, name: '凯迪拉克 CT5-V', spd: 222, acc: 0.75, str: 0.032, color: '#556677', bodyW: 1.98, bodyL: 4.9, bodyH: 0.80, roofStyle: 'smooth', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'sedan', mass: 1750, drive: 'RWD' },
                { lv: 8, name: '奥迪 RS5',       spd: 250, acc: 0.83, str: 0.029, color: '#1155aa', bodyW: 1.96, bodyL: 4.7, bodyH: 0.76, roofStyle: 'smooth', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1720, drive: 'AWD' },
                { lv: 8, name: 'AMG C63',        spd: 252, acc: 0.84, str: 0.028, color: '#222222', bodyW: 1.98, bodyL: 4.8, bodyH: 0.78, roofStyle: 'smooth', tailStyle: 'quad', spoiler: true, exhausts: 4, type: 'sedan', mass: 1790, drive: 'RWD' },
                { lv: 10, name: '本田 NSX',      spd: 272, acc: 0.88, str: 0.026, color: '#dddddd', bodyW: 2.0, bodyL: 4.5, bodyH: 0.70, roofStyle: 'smooth', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'coupe', mass: 1490, drive: 'AWD' },
                { lv: 10, name: '雷克萨斯 LFA',  spd: 276, acc: 0.89, str: 0.026, color: '#ffffff', bodyW: 1.98, bodyL: 4.5, bodyH: 0.72, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'coupe', mass: 1480, drive: 'RWD' },
                { lv: 12, name: '科尼赛克 Jesko', spd: 300, acc: 0.95, str: 0.022, color: '#66ddee', bodyW: 2.1, bodyL: 4.7, bodyH: 0.70, roofStyle: 'round', tailStyle: 'led', spoiler: true, exhausts: 2, type: 'hyper', mass: 1420, drive: 'RWD' },
                { lv: 12, name: '帕加尼 Huayra', spd: 297, acc: 0.94, str: 0.023, color: '#cca366', bodyW: 2.05, bodyL: 4.6, bodyH: 0.70, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 4, type: 'hyper', mass: 1280, drive: 'RWD' },
                { lv: 14, name: '法拉利 LaFerrari', spd: 308, acc: 0.98, str: 0.021, color: '#ee1111', bodyW: 2.08, bodyL: 4.7, bodyH: 0.72, roofStyle: 'round', tailStyle: 'quad', spoiler: true, exhausts: 2, type: 'hyper', mass: 1255, drive: 'AWD' },
                { lv: 14, name: '迈凯伦 Speedtail', spd: 306, acc: 0.97, str: 0.021, color: '#ff7711', bodyW: 2.1, bodyL: 5.1, bodyH: 0.68, roofStyle: 'round', tailStyle: 'led', spoiler: false, exhausts: 2, type: 'hyper', mass: 1430, drive: 'RWD' }
            ];
            CAR_PACKS.sort(function(a, b) { return a.lv - b.lv; });
            /* 车漆统一校色：把过于鲜艳的“玩具色”收敛到真实车漆的饱和度/明度区间 */
            for (var _pcI = 0; _pcI < CAR_PACKS.length; _pcI++) {
                var _pcC = CAR_PACKS[_pcI];
                if (!_pcC.color) continue;
                try {
                    var _pcCol = new THREE.Color(_pcC.color), _pcHsl = { h: 0, s: 0, l: 0 };
                    _pcCol.getHSL(_pcHsl);
                    if (_pcHsl.s > 0.58) _pcHsl.s = 0.58;
                    if (_pcHsl.l > 0.56) _pcHsl.l = 0.56;
                    if (_pcHsl.l < 0.24) _pcHsl.l = 0.24;
                    _pcC.color = '#' + _pcCol.setHSL(_pcHsl.h, _pcHsl.s, _pcHsl.l).getHexString();
                } catch (ePc) { }
            }

            function getCarByLevel(level, variant) {
                var matches = CAR_PACKS.filter(function(c) { return c.lv === level; });
                if (matches.length === 0) return CAR_PACKS[0];
                return matches[variant % matches.length];
            }

            var OPP_COLORS = ['#33aaff', '#ff3333', '#33ff33', '#ffaa00', '#aa33ff', '#ff33aa', '#33ffaa', '#aa6633', '#3366aa', '#aa3366', '#66aa33', '#aa33aa'];

            var gameMode = 'eliminator';
            var freeAllCars = false;
            function setFreeAllCars(v) {
                freeAllCars = !!v;
                var fu = document.getElementById('free-unlock');
                if (fu) {
                    fu.classList.toggle('on', freeAllCars);
                    fu.querySelector('.fu-txt').textContent = freeAllCars
                        ? '自由驾驶 · 全车已解锁' : '点击解锁全部车辆';
                }
                buildCarPackList();
            }

            var player = {
                x: 0, z: 0, y: 0, angle: 0,
                speed: 0, maxSpeed: 150, accel: 0.5, steer: 0.04,
                level: 1, alive: true, inH2H: false,
                color: CAR_PACKS[0].color, pitchAngle: 0, rollAngle: 0,
                wheelOff: [0, 0, 0, 0],
                currentTerrain: 'asphalt', smoothY: 0,
                carConfig: CAR_PACKS[0],
                customColor: null,
                vy: 0, airborne: false, airborneTime: 0, lastGroundY: 0,
                suspension: 0, suspensionVel: 0,
                wheelSpin: 0, engineRPM: 0, gear: 1, slip: 0,
                steerInput: 0, drift: 0, driftYaw: 0, driftScore: 0, driftWasOn: false,
                gravity: 30,
                precheckSlope: 0, precheckWarning: false
            };

            var opponents = [];
            var drops = [];

            var zone = {
                cx: 0, cz: 0, radius: WORLD_SIZE * 0.45, targetRadius: WORLD_SIZE * 0.45,
                shrinkRate: 45, stage: 1, maxStage: 5,
                stageTimer: 0, stageDuration: 30,
                active: true, outsideTimeLeft: OUTSIDE_LIMIT
            };

            var finalShowdown = {
                active: false, triggered: false,
                centerX: 0, centerZ: 0, radius: 60,
                startTime: 0, playerStartDist: 1, finished: false
            };

            var h2h = {
                active: false, countdownActive: false, countdownStart: 0,
                countdownDuration: 5, opponent: null, tx: 0, tz: 0,
                startTime: 0, timeout: 75,
                playerStartDist: 1, oppStartDist: 1,
                playerLockX: 0, playerLockZ: 0, oppLockX: 0, oppLockZ: 0,
                cps: [], pCp: 0, oCp: 0, totalLen: 1, segLens: []
            };

            var gameActive = false;
            var gameFinished = false;
            var aliveCount = TOTAL_OPP + 1;

            var career = (function() {
                try {
                    var s = JSON.parse(localStorage.getItem('fh_career') || '{}');
                    return {
                        races: s.races || 0, wins: s.wins || 0,
                        kills: s.kills || 0, topSpeed: s.topSpeed || 0,
                        credits: s.credits || 0, level: s.level || 1,
                        xp: s.xp || 0,
                        levelMax: s.levelMax || 1,
                        ownedSkins: s.ownedSkins || [],
                        equippedSkin: s.equippedSkin || ''
                    };
                } catch (e) {
                    return { races: 0, wins: 0, kills: 0, topSpeed: 0, credits: 0, level: 1, xp: 0,
                        levelMax: 1, ownedSkins: [], equippedSkin: '' };
                }
            })();
            function saveCareer() {
                try { localStorage.setItem('fh_career', JSON.stringify(career)); } catch (e) {}
            }
            function addCareerXp(n) {
                career.xp += n;
                var need = career.level * 100;
                while (career.xp >= need) {
                    career.xp -= need;
                    career.level++;
                    need = career.level * 100;
                }
                saveCareer();
            }
            var rankedMatch = false;
            var matchKills = 0;
            var RANK_TIERS = [
                { min: 0,    name: '青铜', color: '#cd7f32' },
                { min: 1000, name: '白银', color: '#c9ced6' },
                { min: 1400, name: '黄金', color: '#ffd257' },
                { min: 1800, name: '铂金', color: '#7fffd4' },
                { min: 2200, name: '钻石', color: '#8fd3ff' },
                { min: 2600, name: '王者', color: '#ff6ad5' }
            ];
            var rankedMMR = 1200;
            try {
                var _mmr = localStorage.getItem('fh_mmr');
                if (_mmr) rankedMMR = Math.max(0, parseInt(_mmr, 10) || 1200);
            } catch (e) {}
            function rankTier(m) {
                var t = RANK_TIERS[0];
                for (var i = 0; i < RANK_TIERS.length; i++) if (m >= RANK_TIERS[i].min) t = RANK_TIERS[i];
                return t;
            }
            function saveMMR() {
                try { localStorage.setItem('fh_mmr', String(rankedMMR)); } catch (e) {}
            }
            function refreshRankUI() {
                var t = rankTier(rankedMMR);
                var el = document.getElementById('fh-rank');
                var txt = document.getElementById('fh-rank-txt');
                if (txt) txt.textContent = t.name + ' ' + rankedMMR;
                if (el) {
                    el.style.background = 'linear-gradient(135deg, ' + t.color + ', ' + t.color + 'cc)';
                    el.title = '排位赛段位：' + t.name + '（' + rankedMMR + ' 分）';
                }
            }
            var matchStartTime = 0;
            function applyRankedResult(win, kills) {
                hideLootChoice();   /* 对局结束：收起战利品二选一 */
                var elapsedS = matchStartTime ? (Date.now() - matchStartTime) / 1000 : 0;
                if (matchStartTime) {
                    try {
                        recordLeaderboard({
                            mode: gameMode,
                            win: win,
                            kills: kills,
                            time: elapsedS
                        });
                    } catch (e) {}
                    matchStartTime = 0;
                }
                if (!rankedMatch) return;

                /* ---------- 反作弊裁决：异常 → 成绩无效 + 全榜通报 ---------- */
                var cheat = acCheck(win);
                var delta = win ? 32 + kills * 3 : -18 + kills * 3;
                if (delta < -30) delta = -30;
                var before = rankTier(rankedMMR).name;
                if (!cheat) {
                    rankedMMR = Math.max(0, rankedMMR + delta);
                    saveMMR();
                }
                refreshRankUI();
                var after = rankTier(rankedMMR).name;

                /* ---------- 写入排位榜（含无效成绩标记） ---------- */
                var entry = {
                    n: getNick(), m: rankedMMR, k: Math.max(0, Math.round(kills || 0)),
                    w: !!win, t: Math.round(elapsedS), d: Date.now(), bad: cheat ? 1 : 0
                };
                if (!cheat && rkTrack.length > 8) {
                    /* 有效成绩才保存精彩回放轨迹（本局前 100% 过程采样） */
                    var rid = 'rk' + Date.now();
                    var reps = loadRK('fh_replays', []);
                    reps.push({ id: rid, pts: rkTrack.slice() });
                    while (reps.length > 4) reps.shift();
                    saveRK('fh_replays', reps);
                    entry.rid = rid;
                }
                var board = rkBoard();
                board.push(entry);
                board.sort(function(a, b) { return b.m - a.m; });
                while (board.length > 15) board.pop();
                saveRK(RK_BOARD_KEY, board);
                rkTrack = [];

                if (cheat) {
                    var reps2 = rkReports();
                    reps2.unshift({ n: entry.n, why: cheat, d: entry.d });
                    while (reps2.length > 6) reps2.pop();
                    saveRK(RK_REPORT_KEY, reps2);
                    showMsg('🛡️ 反作弊：' + cheat + ' —— 成绩无效，已全榜通报', 5200);
                    playSfx('deny', 0.8);
                    return;
                }
                var msg = '📈 排位 ' + (delta >= 0 ? '+' : '') + delta + ' · ' + after + ' ' + rankedMMR;
                if (before !== after) msg = '🎖️ 段位晋升 → ' + after + '！ ' + msg;
                showMsg(msg, 4000);
            }

            /* ================= 排位赛大厅：昵称 / 规则 / 榜单 / 回放 / 反作弊 ================= */
            var RK_BOARD_KEY = 'fh_ranked_board';
            var RK_REPORT_KEY = 'fh_ranked_reports';
            var RK_NICK_KEY = 'fh_nickname';
            var RK_RIVALS = [
                { n: '秋名山拓海', m: 1586 }, { n: 'ZeroCool', m: 1511 }, { n: '漂移教父', m: 1478 },
                { n: 'Nightrider', m: 1423 }, { n: '弯道之王', m: 1395 }, { n: 'GhostLine', m: 1352 },
                { n: '排水渠过弯', m: 1318 }, { n: 'ApexHunter', m: 1287 }, { n: '老司机阿强', m: 1241 },
                { n: 'Rookie_88', m: 1174 }
            ];
            function loadRK(key, dflt) {
                try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? dflt : v; }
                catch (e) { return dflt; }
            }
            function saveRK(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} }
            function getNick() {
                try { return localStorage.getItem(RK_NICK_KEY) || 'HORIZON DRIVER'; }
                catch (e) { return 'HORIZON DRIVER'; }
            }
            function setNick(n) {
                n = String(n || '').replace(/[<>&"]/g, '').slice(0, 14).trim() || 'HORIZON DRIVER';
                try { localStorage.setItem(RK_NICK_KEY, n); } catch (e) {}
                var el = document.querySelector('.fh-player-name');
                if (el) el.textContent = n;
                return n;
            }
            setNick(getNick());
            function rkBoard() {
                var arr = loadRK(RK_BOARD_KEY, null);
                if (!arr || !arr.length) {
                    arr = RK_RIVALS.map(function(r) {
                        return { n: r.n, m: r.m, k: 0, w: false, t: 0, d: 0, bad: 0 };
                    });
                    saveRK(RK_BOARD_KEY, arr);
                }
                return arr;
            }
            function rkReports() { return loadRK(RK_REPORT_KEY, []); }

            /* ---------- 反作弊遥测：排位局内每 0.5 秒采样速度与位移 ---------- */
            var acState = { lx: 0, lz: 0, lt: 0, maxV: 0, jumps: 0, samples: 0 };
            function acStart() {
                acState = {
                    lx: player.x, lz: player.z,
                    lt: (window.performance && performance.now) ? performance.now() : Date.now(),
                    maxV: 0, jumps: 0, samples: 0
                };
            }
            setInterval(function() {
                if (!rankedMatch || !gameActive) return;
                var now = (window.performance && performance.now) ? performance.now() : Date.now();
                var dt = (now - acState.lt) / 1000;
                if (dt < 0.4) return;
                var dx = player.x - acState.lx, dz = player.z - acState.lz;
                var dist = Math.sqrt(dx * dx + dz * dz);
                /* 正常极速约 40~110 米/秒；瞬移判定 >130 米/秒 */
                if (dt < 2 && dist / dt > 130) acState.jumps++;
                var v = Math.abs(player.speed);
                if (v > acState.maxV) acState.maxV = v;
                acState.lx = player.x; acState.lz = player.z; acState.lt = now;
                acState.samples++;
            }, 500);
            function acCheck(win) {
                var elapsed = matchStartTime ? (Date.now() - matchStartTime) / 1000 : 0;
                if (acState.maxV > player.maxSpeed * 1.6 + 80) {
                    return '异常速度 ' + Math.round(acState.maxV) + ' KM/H（上限 ' +
                        Math.round(player.maxSpeed) + '）';
                }
                if (acState.jumps >= 3) return '检测到瞬移（' + acState.jumps + ' 次位移异常）';
                if (win && elapsed > 0 && elapsed < 45) return '异常完赛时长 ' + Math.round(elapsed) + ' 秒';
                return null;
            }

            /* ---------- 精彩回放轨迹采样 ---------- */
            var rkTrack = [];
            setInterval(function() {
                if (!rankedMatch || !gameActive) return;
                rkTrack.push([Math.round(player.x), Math.round(player.z)]);
                if (rkTrack.length > 400) rkTrack.shift();
            }, 400);

            /* ---------- 回放画布：俯视轨迹动画 ---------- */
            var rkReplayRAF = 0;
            function rkFakePath(name) {
                /* 榜上对手没有本机轨迹：按名字哈希生成一条稳定的演示路线 */
                var h = 5381;
                for (var i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
                function rnd() { h = (h * 1103515245 + 12345) & 0x7fffffff; return h / 0x7fffffff; }
                var pts = [], r = 260 + rnd() * 380, wob = rnd() * 6.28;
                for (var j = 0; j < 170; j++) {
                    var a = wob + j * 0.055;
                    r += (rnd() - 0.5) * 14;
                    if (r < 170) r = 170; if (r > 720) r = 720;
                    pts.push([Math.round(Math.cos(a) * r + (rnd() - 0.5) * 40),
                              Math.round(Math.sin(a) * r * 0.72 + (rnd() - 0.5) * 40)]);
                }
                return pts;
            }
            function playRKReplay(entry) {
                var cv = document.getElementById('rk-replay');
                if (!cv || !entry) return;
                var g = cv.getContext('2d');
                var pts = null;
                if (entry.rid) {
                    var reps = loadRK('fh_replays', []);
                    for (var i = 0; i < reps.length; i++) {
                        if (reps[i].id === entry.rid) { pts = reps[i].pts; break; }
                    }
                }
                if (!pts || pts.length < 2) pts = rkFakePath(entry.n);
                var title = document.getElementById('rk-replay-title');
                if (title) {
                    title.textContent = '第 ' + entry.rank + ' 名 · ' + entry.n + ' · ' +
                        (entry.bad ? '⚠️ 成绩无效' : (entry.w ? '🏆 夺冠' : '🏁 完赛') +
                         (entry.rid ? ' · 实录回放' : ' · 演示路线'));
                }
                var minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9;
                for (var b = 0; b < pts.length; b++) {
                    if (pts[b][0] < minx) minx = pts[b][0];
                    if (pts[b][0] > maxx) maxx = pts[b][0];
                    if (pts[b][1] < minz) minz = pts[b][1];
                    if (pts[b][1] > maxz) maxz = pts[b][1];
                }
                var CW = cv.width, CH = cv.height, pad = 20;
                var sc = Math.min((CW - pad * 2) / Math.max(1, maxx - minx),
                                  (CH - pad * 2) / Math.max(1, maxz - minz));
                var ox = pad + ((CW - pad * 2) - (maxx - minx) * sc) / 2;
                var oz = pad + ((CH - pad * 2) - (maxz - minz) * sc) / 2;
                function P(p) { return [ox + (p[0] - minx) * sc, oz + (p[1] - minz) * sc]; }
                if (rkReplayRAF) cancelAnimationFrame(rkReplayRAF);
                var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
                var dur = 4200;
                (function step() {
                    var now = (window.performance && performance.now) ? performance.now() : Date.now();
                    var t = Math.min(1, (now - t0) / dur);
                    var n = Math.max(2, Math.ceil(t * pts.length));
                    g.fillStyle = '#060a16'; g.fillRect(0, 0, CW, CH);
                    g.strokeStyle = 'rgba(120,160,230,0.10)'; g.lineWidth = 1;
                    for (var gx = 0; gx < CW; gx += 32) { g.beginPath(); g.moveTo(gx, 0); g.lineTo(gx, CH); g.stroke(); }
                    for (var gy = 0; gy < CH; gy += 32) { g.beginPath(); g.moveTo(0, gy); g.lineTo(CW, gy); g.stroke(); }
                    g.lineWidth = 2.5; g.lineJoin = 'round';
                    g.strokeStyle = 'rgba(120,200,255,0.85)';
                    g.beginPath();
                    for (var i = 0; i < n; i++) {
                        var q = P(pts[i]);
                        if (i === 0) g.moveTo(q[0], q[1]); else g.lineTo(q[0], q[1]);
                    }
                    g.stroke();
                    var s0 = P(pts[0]);
                    g.fillStyle = '#7dffab';
                    g.beginPath(); g.arc(s0[0], s0[1], 5, 0, 6.2832); g.fill();
                    var e0 = P(pts[pts.length - 1]);
                    g.fillStyle = '#ff5a5a';
                    g.beginPath(); g.arc(e0[0], e0[1], 5, 0, 6.2832); g.fill();
                    var h0 = P(pts[n - 1]);
                    g.fillStyle = '#ffd257';
                    g.beginPath(); g.arc(h0[0], h0[1], 4 + Math.sin(now * 0.02) * 1.5, 0, 6.2832); g.fill();
                    if (t < 1) rkReplayRAF = requestAnimationFrame(step);
                })();
            }

            /* ---------- 面板渲染与开关 ---------- */
            function renderRankedPanel() {
                var t = rankTier(rankedMMR);
                var badge = document.getElementById('rk-tier-badge');
                if (badge) {
                    badge.textContent = t.name;
                    badge.style.background = 'linear-gradient(135deg, ' + t.color + ', ' + t.color + 'bb)';
                    badge.style.boxShadow = '0 0 16px ' + t.color + '88';
                }
                var mmrEl = document.getElementById('rk-mmr-num');
                if (mmrEl) mmrEl.textContent = rankedMMR;
                var ti = RANK_TIERS.indexOf(t);
                var nxt = ti >= 0 && ti < RANK_TIERS.length - 1 ? RANK_TIERS[ti + 1] : null;
                var nextTxt = document.getElementById('rk-next-txt');
                var nextFill = document.getElementById('rk-next-fill');
                if (nxt) {
                    var span = nxt.min - t.min;
                    var got = rankedMMR - t.min;
                    if (nextTxt) nextTxt.textContent = '距 ' + nxt.name + ' 还差 ' + (nxt.min - rankedMMR) + ' 分';
                    if (nextFill) nextFill.style.width = Math.max(0, Math.min(100, Math.round(got * 100 / span))) + '%';
                } else {
                    if (nextTxt) nextTxt.textContent = '已登顶最高段位 · 守住王座！';
                    if (nextFill) nextFill.style.width = '100%';
                }
                var tl = document.getElementById('rk-tier-list');
                if (tl) {
                    tl.innerHTML = RANK_TIERS.map(function(x) {
                        return '<span class="' + (x === t ? 'cur' : '') + '">' + x.name + ' ' + x.min + '</span>';
                    }).join('');
                }
                var nick = document.getElementById('ranked-name');
                if (nick && document.activeElement !== nick) nick.value = getNick();
                /* 排位榜（按排位分降序，前三名可点开回放） */
                var arr = rkBoard().slice().sort(function(a, b) { return b.m - a.m; }).slice(0, 10);
                var boardEl = document.getElementById('rk-board');
                if (boardEl) {
                    var html = '';
                    for (var i = 0; i < arr.length; i++) {
                        var r = arr[i];
                        r.rank = i + 1;
                        var me = r.n === getNick();
                        var cls = 'rk-brow' + (i < 3 ? ' top replay' : '') + (r.bad ? ' bad' : '');
                        var badge2 = r.bad ? '⚠️ 无效·通报' : (r.w ? '🏆 夺冠' : '🏁 完赛');
                        html += '<div class="' + cls + '" data-i="' + i + '">' +
                            '<span class="rb-r">' + (i + 1) + '</span>' +
                            '<span class="rb-n">' + r.n + (me ? '（你）' : '') +
                            '<span class="rb-sub"> · 淘汰 ' + r.k + (r.t ? ' · ' + Math.floor(r.t / 60) + ':' + String(r.t % 60).padStart(2, '0') : '') + '</span></span>' +
                            '<span class="rb-badge">' + badge2 + '</span>' +
                            '<span class="rb-s">' + r.m + '</span></div>';
                    }
                    boardEl.innerHTML = html;
                    boardEl.onclick = function(e) {
                        var row = e.target.closest ? e.target.closest('.rk-brow.replay') : null;
                        if (!row) return;
                        var idx = +row.getAttribute('data-i');
                        if (arr[idx]) { playRKReplay(arr[idx]); playSfx('ui', 0.5); }
                    };
                }
                var rp = document.getElementById('rk-report');
                if (rp) {
                    var reps = rkReports();
                    rp.innerHTML = reps.map(function(x) {
                        var dt = new Date(x.d);
                        return '⚠️ ' + x.n + '：' + x.why + '（' + (dt.getMonth() + 1) + '/' + dt.getDate() +
                            ' ' + String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0') + ' 全榜通报）';
                    }).join('<br>');
                }
                if (arr.length) playRKReplay(arr[0]);
            }
            function openRankedPanel() {
                var p = document.getElementById('ranked-panel');
                if (!p) return;
                renderRankedPanel();
                p.classList.add('open');
                playSfx('ui', 0.5);
            }
            function closeRankedPanel() {
                var p = document.getElementById('ranked-panel');
                if (p) p.classList.remove('open');
            }

            /* ---------- 排位光柱：地图上随机生成，抵达即可获得排位积分 ---------- */
            var rankPillars = [];
            var RANK_PILLAR_N = 12;
            var RANK_PILLAR_PTS = 20;
            var RANK_PILLAR_R = 26;

            function clearRankPillars() {
                rankPillars = [];
                if (T3 && T3.rankGrp && threeScene) {
                    threeScene.remove(T3.rankGrp);
                    T3.rankGrp.traverse(function(n) {
                        if (n.isMesh) { if (n.geometry) n.geometry.dispose(); if (n.material) n.material.dispose(); }
                    });
                }
                if (T3) T3.rankGrp = null;
            }

            function spawnRankPillars() {
                clearRankPillars();
                if (!rankedMatch || !three3dReady || !threeScene || !window.THREE) return;
                var rnd = roadRng(0x9A7110);
                var grp = new THREE.Group();
                var beamGeo = new THREE.CylinderGeometry(9, 15, 520, 16, 1, true);
                var beamMat = new THREE.MeshBasicMaterial({
                    color: 0xffd257, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
                    depthWrite: false, blending: THREE.AdditiveBlending, fog: false
                });
                var coreGeo = new THREE.CylinderGeometry(3.4, 5.4, 520, 10, 1, true);
                var coreMat = new THREE.MeshBasicMaterial({
                    color: 0xfff8e2, transparent: true, opacity: 0.85, side: THREE.DoubleSide,
                    depthWrite: false, blending: THREE.AdditiveBlending, fog: false
                });
                var ringGeo = new THREE.RingGeometry(12, 24, 44);
                ringGeo.rotateX(-Math.PI / 2);
                var ringMat = new THREE.MeshBasicMaterial({
                    color: 0xffe9a3, transparent: true, opacity: 0.85, side: THREE.DoubleSide,
                    depthWrite: false, blending: THREE.AdditiveBlending, fog: false
                });
                var tries = 0;
                while (rankPillars.length < RANK_PILLAR_N && tries < 900) {
                    tries++;
                    var ang = rnd() * Math.PI * 2;
                    var rad = WORLD_SIZE * (0.10 + rnd() * 0.58);
                    var px = Math.cos(ang) * rad, pz = Math.sin(ang) * rad;
                    if (isOnMountain(px, pz)) continue;
                    var tt = getTerrainType(px, pz);
                    if (tt === 'water' || tt === 'mountain' || tt === 'snow') continue;
                    if (getTerrainHeight(px, pz) > 150) continue;
                    var dup = false;
                    for (var i = 0; i < rankPillars.length; i++) {
                        var ddx = rankPillars[i].x - px, ddz = rankPillars[i].z - pz;
                        if (ddx * ddx + ddz * ddz < 1100 * 1100) { dup = true; break; }
                    }
                    if (dup) continue;
                    var py = getTerrainHeight(px, pz);
                    var beam = new THREE.Mesh(beamGeo, beamMat);
                    beam.position.set(px, py + 260, pz);
                    grp.add(beam);
                    var core = new THREE.Mesh(coreGeo, coreMat);
                    core.position.set(px, py + 260, pz);
                    grp.add(core);
                    var ring = new THREE.Mesh(ringGeo, ringMat);
                    ring.position.set(px, py + 1.5, pz);
                    grp.add(ring);
                    rankPillars.push({ x: px, z: pz, y: py, beam: beam, core: core, ring: ring, taken: false });
                }
                T3.rankGrp = grp;
                T3.rankBeamMat = beamMat;
                T3.rankRingMat = ringMat;
                threeScene.add(grp);
            }

            function updateRankPillars() {
                if (!rankedMatch || !rankPillars.length) return;
                var t = (typeof performance !== 'undefined' && performance.now) ? performance.now() * 0.001 : 0;
                var pulse = 0.72 + Math.sin(t * 3.4) * 0.28;
                if (T3.rankBeamMat) T3.rankBeamMat.opacity = 0.26 + pulse * 0.14;
                if (T3.rankRingMat) T3.rankRingMat.opacity = 0.5 + pulse * 0.4;
                if (!player.alive || !gameActive) return;
                for (var i = 0; i < rankPillars.length; i++) {
                    var p = rankPillars[i];
                    if (p.taken) continue;
                    var dx = p.x - player.x, dz = p.z - player.z;
                    if (dx * dx + dz * dz <= RANK_PILLAR_R * RANK_PILLAR_R) {
                        p.taken = true;
                        if (p.beam) p.beam.visible = false;
                        if (p.core) p.core.visible = false;
                        if (p.ring) p.ring.visible = false;
                        rankedMMR = Math.max(0, rankedMMR + RANK_PILLAR_PTS);
                        saveMMR();
                        refreshRankUI();
                        var left = 0;
                        for (var j = 0; j < rankPillars.length; j++) if (!rankPillars[j].taken) left++;
                        showMsg('⭐ 抵达光柱 +' + RANK_PILLAR_PTS + ' 排位积分 · ' + rankTier(rankedMMR).name + ' ' +
                                rankedMMR + ' · 剩余光柱 ' + left, 3600);
                        playSfx('go', 0.8);
                    }
                }
            }

            function crMul() {
                var d = new Date().getDay();
                return (d === 0 || d === 6) ? 2 : 1;
            }
            function seasonInfo() {
                var m = new Date().getMonth();
                var icon, name;
                if (m === 11 || m < 2) { icon = '❄'; name = '冬季 · 冰雪庆典'; }
                else if (m < 5) { icon = '🌸'; name = '春季 · 花海拉力'; }
                else if (m < 8) { icon = '☀'; name = '夏季 · 炎热嘉年华'; }
                else { icon = '🍂'; name = '秋季 · 枫叶巡回'; }
                return { icon: icon, name: name };
            }
            function refreshHomeStats() {
                var set = function(id, v) {
                    var el = document.getElementById(id);
                    if (el) el.textContent = v;
                };
                var sInf = seasonInfo();
                set('fh-season-name', sInf.name);
                var sNews = document.querySelectorAll('.js-season');
                for (var si = 0; si < sNews.length; si++) sNews[si].textContent = sInf.icon + ' ' + sInf.name + '进行中';
                var wkNews = document.querySelectorAll('.js-weekend');
                var wkTxt = crMul() > 1 ? '💰 周末双倍点数生效中：全场 ×2！' : '💰 周末双倍点数：周六周日全场 ×2';
                for (var wi = 0; wi < wkNews.length; wi++) wkNews[wi].textContent = wkTxt;
                set('fh-player-lv', 'Lv.' + career.level);
                set('fh-cr-num', career.credits.toLocaleString());
                set('fh-stat-races', career.races);
                set('fh-stat-wins', career.wins);
                set('fh-stat-kills', career.kills);
                set('fh-stat-topspd', Math.round(career.topSpeed));
                refreshRankUI();
                var fill = document.getElementById('fh-season-fill');
                if (fill) fill.style.width = Math.min(100, career.xp / (career.level * 100) * 100) + '%';
                var cfg = player.carConfig || CAR_PACKS[0];
                var setT = function(id, v) {
                    var el = document.getElementById(id);
                    if (el) el.textContent = v;
                };
                setT('fh-garage-name', cfg.name);
                setT('fh-garage-lv', 'Lv.' + cfg.lv);
                setT('fh-garage-stat', cfg.spd + ' KM/H · 加速 ' + Math.round(cfg.acc * 100) + ' · ' + cfg.drive);
                var spdPct = Math.max(6, Math.min(100, (cfg.spd - 130) / (315 - 130) * 100));
                var accPct = Math.max(6, Math.min(100, (cfg.acc - 0.45) / (1.0 - 0.45) * 100));
                var bsEl = document.getElementById('fh-bar-spd'); if (bsEl) bsEl.style.width = spdPct.toFixed(1) + '%';
                var baEl = document.getElementById('fh-bar-acc'); if (baEl) baEl.style.width = accPct.toFixed(1) + '%';
                var hintEl = document.querySelector('.fh-garage-hint');
                if (hintEl) hintEl.textContent = '🏁 淘汰对手解锁更高等级 ｜ 车牌 ' + (SET.plate || 'FH·' + cfg.lv);
                var recEl = document.getElementById('fh-best-rec');
                if (recEl) {
                    var lbArr = loadLeaderboard();
                    if (lbArr.length) {
                        var wins = 0, bestKills = 0;
                        for (var li = 0; li < lbArr.length; li++) {
                            if (lbArr[li].win) wins++;
                            if (lbArr[li].kills > bestKills) bestKills = lbArr[li].kills;
                        }
                        recEl.textContent = '🏆 本机夺冠 ' + wins + ' 次 ｜ 最多单场淘汰 ' + bestKills + ' ｜ 共 ' + lbArr.length + ' 条记录';
                        recEl.style.display = '';
                    } else {
                        recEl.style.display = 'none';
                    }
                }
                var gcar = document.getElementById('fh-garage-car');
                if (gcar) gcar.innerHTML = carSvgMarkup(player.customColor || cfg.color, 150, 51);
            }

            var dayProgress = 0.35;
            var daySpeed = 0.0018;

            var keys = { accel: false, brake: false, left: false, right: false, handbrake: false };

            var steeringWheel = document.getElementById('steering-wheel');
            var steerTouchId = null;
            var steerCenterX = 0, steerCenterY = 0;

            steeringWheel.addEventListener('touchstart', function(e) {
                e.preventDefault();
                var touch = e.changedTouches[0];
                steerTouchId = touch.identifier;
                var rect = steeringWheel.getBoundingClientRect();
                steerCenterX = rect.left + rect.width / 2;
                steerCenterY = rect.top + rect.height / 2;
                updateSteering(touch.clientX, touch.clientY);
            }, { passive: false });

            steeringWheel.addEventListener('touchmove', function(e) {
                e.preventDefault();
                for (var i = 0; i < e.changedTouches.length; i++) {
                    if (e.changedTouches[i].identifier === steerTouchId) {
                        updateSteering(e.changedTouches[i].clientX, e.changedTouches[i].clientY);
                    }
                }
            }, { passive: false });

            steeringWheel.addEventListener('touchend', function(e) {
                e.preventDefault();
                steerTouchId = null;
                keys.left = false;
                keys.right = false;
                steeringWheel.style.transform = 'rotate(0deg)';
            }, { passive: false });

            steeringWheel.addEventListener('touchcancel', function(e) {
                e.preventDefault();
                steerTouchId = null;
                keys.left = false;
                keys.right = false;
                steeringWheel.style.transform = 'rotate(0deg)';
            }, { passive: false });

            var steerMouse = false;
            steeringWheel.addEventListener('mousedown', function(e) {
                e.preventDefault();
                steerMouse = true;
                var rect = steeringWheel.getBoundingClientRect();
                steerCenterX = rect.left + rect.width / 2;
                steerCenterY = rect.top + rect.height / 2;
                updateSteering(e.clientX, e.clientY);
            });
            window.addEventListener('mousemove', function(e) {
                if (steerMouse) updateSteering(e.clientX, e.clientY);
            });
            window.addEventListener('mouseup', function() {
                if (!steerMouse) return;
                steerMouse = false;
                keys.left = false;
                keys.right = false;
                steeringWheel.style.transform = 'rotate(0deg)';
            });

            function updateSteering(touchX, touchY) {
                var dx = touchX - steerCenterX;
                var dist = Math.sqrt(dx * dx + (touchY - steerCenterY) * (touchY - steerCenterY));
                if (dist < 10) {
                    keys.left = false;
                    keys.right = false;
                    steeringWheel.style.transform = 'rotate(0deg)';
                    return;
                }
                if (dx > 0) {
                    keys.right = true;
                    keys.left = false;
                    steeringWheel.style.transform = 'rotate(' + Math.min(30, dx / 3) + 'deg)';
                } else {
                    keys.left = true;
                    keys.right = false;
                    steeringWheel.style.transform = 'rotate(' + Math.max(-30, dx / 3) + 'deg)';
                }
            }

            function bindPedal(id, key) {
                var el = document.getElementById(id);
                if (!el) return;
                var set = function(v) {
                    keys[key] = v;
                    el.classList.toggle('pressed', v);
                };
                el.addEventListener('touchstart', function(e) { e.preventDefault(); set(true); }, { passive: false });
                el.addEventListener('touchend', function(e) { e.preventDefault(); set(false); }, { passive: false });
                el.addEventListener('touchcancel', function(e) { e.preventDefault(); set(false); }, { passive: false });
                el.addEventListener('mousedown', function(e) { e.preventDefault(); set(true); });
                el.addEventListener('mouseup', function(e) { e.preventDefault(); set(false); });
                el.addEventListener('mouseleave', function() { set(false); });
            }
            bindPedal('pedal-accel', 'accel');
            bindPedal('pedal-brake', 'brake');
            bindPedal('pedal-handbrake', 'handbrake');

            var keybindings = {
                accel: ['w', 'arrowup'],
                brake: ['s', 'arrowdown'],
                left: ['a', 'arrowleft'],
                right: ['d', 'arrowright'],
                handbrake: [' ', 'shift'],
                reset: ['r'],
                view: ['v'],
                gearup: ['e'],
                geardown: ['q']
            };

            window.addEventListener('keydown', function(e) {
                var tgt = e.target && e.target.tagName;
                if (tgt === 'INPUT' || tgt === 'TEXTAREA') return;
                var k = e.key.toLowerCase();
                if (keybindings.accel.indexOf(k) >= 0) { keys.accel = true; e.preventDefault(); }
                if (keybindings.brake.indexOf(k) >= 0) { keys.brake = true; e.preventDefault(); }
                if (keybindings.left.indexOf(k) >= 0) { keys.left = true; e.preventDefault(); }
                if (keybindings.right.indexOf(k) >= 0) { keys.right = true; e.preventDefault(); }
                if (keybindings.handbrake.indexOf(k) >= 0) { keys.handbrake = true; e.preventDefault(); }
                if (keybindings.reset.indexOf(k) >= 0) { resetGame(); e.preventDefault(); }
                if (keybindings.view.indexOf(k) >= 0) { cycleView(); e.preventDefault(); }
                if (keybindings.gearup.indexOf(k) >= 0) { manualShift(1); e.preventDefault(); }
                if (keybindings.geardown.indexOf(k) >= 0) { manualShift(-1); e.preventDefault(); }
            });
            window.addEventListener('keyup', function(e) {
                var k = e.key.toLowerCase();
                if (keybindings.accel.indexOf(k) >= 0) keys.accel = false;
                if (keybindings.brake.indexOf(k) >= 0) keys.brake = false;
                if (keybindings.left.indexOf(k) >= 0) keys.left = false;
                if (keybindings.right.indexOf(k) >= 0) keys.right = false;
                if (keybindings.handbrake.indexOf(k) >= 0) keys.handbrake = false;
            });

            document.getElementById('reset-btn').addEventListener('touchstart', function(e) { e.preventDefault(); resetGame(); }, { passive: false });
            document.getElementById('reset-btn').addEventListener('click', function() { resetGame(); });

            var soundBtn = document.getElementById('sound-btn');
            function toggleSound() {
                soundOn = !soundOn;
                soundBtn.textContent = soundOn ? '🔊' : '🔇';
                soundBtn.classList.add('pressed');
                setTimeout(function() { soundBtn.classList.remove('pressed'); }, 150);
                if (soundOn) resumeAudio();
                if (masterG) masterG.gain.value = soundOn ? SET.vol : 0;
            }
            soundBtn.addEventListener('touchstart', function(e) { e.preventDefault(); toggleSound(); }, { passive: false });
            soundBtn.addEventListener('click', function() { toggleSound(); });

            var viewBtn = document.getElementById('view-btn');
            function pressFx(el) {
                el.classList.add('pressed');
                setTimeout(function() { el.classList.remove('pressed'); }, 140);
            }
            viewBtn.addEventListener('touchstart', function(e) { e.preventDefault(); pressFx(viewBtn); cycleView(); }, { passive: false });
            viewBtn.addEventListener('click', function() { pressFx(viewBtn); cycleView(); });

            var gearModeBtn = document.getElementById('gear-mode-btn');
            var gearMode = 'auto';
            try { gearMode = localStorage.getItem('fh_gearmode') || 'auto'; } catch (e) {}
            function applyGearMode() {
                var manual = gearMode === 'manual';
                gearModeBtn.textContent = manual ? 'MT' : 'AT';
                gearModeBtn.classList.toggle('manual', manual);
                document.body.classList.toggle('manual-gear', manual);
                if (!manual && player) player.gearManual = 1;
            }
            function toggleGearMode() {
                gearMode = gearMode === 'auto' ? 'manual' : 'auto';
                try { localStorage.setItem('fh_gearmode', gearMode); } catch (e) {}
                applyGearMode();
                showMsg(gearMode === 'manual' ? '手动挡 · E升 Q降' : '自动挡', 1200);
            }
            gearModeBtn.addEventListener('touchstart', function(e) { e.preventDefault(); pressFx(gearModeBtn); toggleGearMode(); }, { passive: false });
            gearModeBtn.addEventListener('click', function() { pressFx(gearModeBtn); toggleGearMode(); });

            function manualShift(dir) {
                if (gearMode !== 'manual' || !player) return;
                var g = (player.gearManual || 1) + dir;
                if (g < 1) g = 1;
                if (g > 6) g = 6;
                if (g === player.gearManual) return;
                player.gearManual = g;
                pressFx(document.getElementById(dir > 0 ? 'shift-up-btn' : 'shift-down-btn'));
                if (dir < 0 && Math.abs(player.speed) > 30) addShake(0.18);
            }
            var suBtn = document.getElementById('shift-up-btn'), sdBtn = document.getElementById('shift-down-btn');
            suBtn.addEventListener('touchstart', function(e) { e.preventDefault(); manualShift(1); }, { passive: false });
            suBtn.addEventListener('click', function() { manualShift(1); });
            sdBtn.addEventListener('touchstart', function(e) { e.preventDefault(); manualShift(-1); }, { passive: false });
            sdBtn.addEventListener('click', function() { manualShift(-1); });
            applyGearMode();

            document.getElementById('home-btn').addEventListener('touchstart', function(e) {
                e.preventDefault();
                document.getElementById('home-screen').classList.remove('hidden');
                gameActive = false;
            }, { passive: false });
            document.getElementById('home-btn').addEventListener('click', function() {
                document.getElementById('home-screen').classList.remove('hidden');
                gameActive = false;
                refreshHomeStats();
            });

            var listeningKey = null;
            document.querySelectorAll('#keybind-panel .key').forEach(function(el) {
                el.addEventListener('click', function() {
                    if (listeningKey) return;
                    listeningKey = el;
                    el.textContent = '...';
                    el.classList.add('listening');
                });
            });

            window.addEventListener('keydown', function(e) {
                if (!listeningKey) return;
                var ltg = e.target && e.target.tagName;
                if (ltg === 'INPUT' || ltg === 'TEXTAREA') return;
                e.preventDefault();
                var action = listeningKey.dataset.action;
                var k = e.key;
                keybindings[action] = [k.toLowerCase()];
                listeningKey.textContent = k.toUpperCase();
                listeningKey.classList.remove('listening');
                listeningKey = null;
            });

            document.getElementById('keybind-close').addEventListener('click', function() {
                document.getElementById('keybind-panel').classList.remove('open');
                if (!gameActive) {
                    document.getElementById('home-screen').classList.remove('hidden');
                }
            });

            window.addEventListener('keydown', function(e) {
                var ktg = e.target && e.target.tagName;
                if (ktg === 'INPUT' || ktg === 'TEXTAREA') return;
                if (e.key === 'Escape' && gameActive) {
                    document.getElementById('keybind-panel').classList.add('open');
                }
                if ((e.key === 'm' || e.key === 'M') && gameActive &&
                    document.getElementById('keybind-panel').classList.contains('open') === false &&
                    document.getElementById('settings-panel').classList.contains('open') === false) {
                    setMinimapExpanded(!mmExpanded);
                }
            });

            var LIVERY_COLORS = [
                '#cc3333', '#ff6633', '#ffaa00', '#aaff22', '#33cc66',
                '#33ffaa', '#33aaff', '#3366cc', '#aa33ff', '#ff33aa',
                '#ffffff', '#cccccc', '#888888', '#333333', '#000000',
                '#ff2222', '#2255aa', '#ff8800', '#ccff00', '#2244ff'
            ];

            function buildLiveryPanel() {
                var container = document.getElementById('livery-colors');
                container.innerHTML = '';
                LIVERY_COLORS.forEach(function(color) {
                    var swatch = document.createElement('div');
                    swatch.className = 'livery-swatch';
                    swatch.style.background = color;
                    if (player.customColor === color) swatch.classList.add('selected');
                    var check = document.createElement('div');
                    check.className = 'check';
                    check.textContent = '✓';
                    swatch.appendChild(check);
                    swatch.addEventListener('click', function() {
                        player.customColor = color;
                        updateLiveryPreview();
                        document.querySelectorAll('.livery-swatch').forEach(function(s) {
                            s.classList.remove('selected');
                        });
                        swatch.classList.add('selected');
                    });
                    container.appendChild(swatch);
                });
                buildCarPackList();
                updateLiveryPreview();
            }

            function buildCarPackList() {
                var list = document.getElementById('car-pack-list');
                if (!list) return;
                list.innerHTML = '';
                var curPack = player.carConfig;
                CAR_PACKS.forEach(function(pack, idx) {
                    var item = document.createElement('div');
                    var unlocked = freeAllCars || pack.lv <= (player.level || 1);
                    var isCurrent = pack === curPack;
                    item.className = 'car-pack-item' +
                        (unlocked ? '' : ' locked') + (isCurrent ? ' current' : '');
                    var tier = pack.lv <= 3 ? 'g1' : pack.lv <= 6 ? 'g2' :
                               pack.lv <= 9 ? 'g3' : pack.lv <= 12 ? 'g4' : 'g5';
                    var spdBar = Math.max(6, Math.min(100, Math.round((pack.spd - 140) / 175 * 100)));
                    item.innerHTML =
                        '<span class="pack-lv ' + tier + '">' + (unlocked ? '' : '🔒 ') + 'Lv.' + pack.lv + '</span>' +
                        '<span class="pack-name">' + pack.name + '</span>' +
                        '<span class="pack-stat">' + pack.spd + ' KM/H · ' + Math.round(pack.acc * 100) +
                            (unlocked ? '' : ' · 需 Lv.' + pack.lv) + '</span>' +
                        '<span class="pack-bar"><i style="width:' + spdBar + '%"></i></span>';
                    item.addEventListener('click', function() {
                        if (!unlocked) return;
                        player.carConfig = pack;
                        player.maxSpeed = pack.spd;
                        player.accel = pack.acc;
                        player.steer = pack.str;
                        player.color = pack.color;
                        player.customColor = pack.color;
                        buildCarPackList();
                        updateLiveryPreview();
                        refreshHomeStats();
                    });
                    list.appendChild(item);
                });
            }

            /* 车库展示用的车辆侧视 SVG：渐变车漆 + 流光高光 + 精致轮毂，主页和涂装预览共用 */
            var carSvgUid = 0;
            function carSvgMarkup(c, w, h) {
                var u = 'fhc' + (++carSvgUid);           /* 每次生成唯一 id，避免多处引用渐变冲突 */
                var cTop = shadeColorHex(c, 38);
                var cBot = shadeColorHex(c, -34);
                var cMid = shadeColorHex(c, 6);
                return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 220 76">' +
                    '<defs>' +
                        '<linearGradient id="bd' + u + '" x1="0" y1="0" x2="0" y2="1">' +
                            '<stop offset="0" stop-color="' + cTop + '"/>' +
                            '<stop offset="0.45" stop-color="' + cMid + '"/>' +
                            '<stop offset="1" stop-color="' + cBot + '"/>' +
                        '</linearGradient>' +
                        '<linearGradient id="gl' + u + '" x1="0" y1="0" x2="0" y2="1">' +
                            '<stop offset="0" stop-color="rgba(210,235,255,0.95)"/>' +
                            '<stop offset="0.55" stop-color="rgba(80,120,170,0.9)"/>' +
                            '<stop offset="1" stop-color="rgba(24,36,60,0.95)"/>' +
                        '</linearGradient>' +
                        '<linearGradient id="sh' + u + '" x1="0" y1="0" x2="1" y2="0">' +
                            '<stop offset="0" stop-color="rgba(255,255,255,0)"/>' +
                            '<stop offset="0.5" stop-color="rgba(255,255,255,0.55)"/>' +
                            '<stop offset="1" stop-color="rgba(255,255,255,0)"/>' +
                        '</linearGradient>' +
                        '<clipPath id="cp' + u + '">' +
                            '<path d="M14 56 Q14 38 40 35 L74 34 Q92 16 128 15 Q160 15 176 33 L198 37 Q208 40 207 50 L206 58 Q205 62 198 62 L22 62 Q15 62 14 56 Z"/>' +
                        '</clipPath>' +
                    '</defs>' +
                    '<ellipse cx="112" cy="68" rx="86" ry="6" fill="rgba(0,0,0,0.35)"/>' +
                    /* 车身主体 */
                    '<path d="M14 56 Q14 38 40 35 L74 34 Q92 16 128 15 Q160 15 176 33 L198 37 Q208 40 207 50 L206 58 Q205 62 198 62 L22 62 Q15 62 14 56 Z" fill="url(#bd' + u + ')"/>' +
                    /* 车窗玻璃 */
                    '<path d="M82 33 Q96 20 126 19 Q152 19 168 33 Z" fill="url(#gl' + u + ')"/>' +
                    '<path d="M124 19 L124 33 L168 33 Q152 19 126 19 Z" fill="rgba(10,18,34,0.35)"/>' +
                    /* 车门线与把手 */
                    '<path d="M110 36 L104 61" stroke="rgba(0,0,0,0.28)" stroke-width="1.4" fill="none"/>' +
                    '<path d="M156 36 L160 61" stroke="rgba(0,0,0,0.28)" stroke-width="1.4" fill="none"/>' +
                    '<rect x="126" y="42" width="16" height="4" rx="2" fill="rgba(255,255,255,0.55)"/>' +
                    /* 侧裙阴影与车身腰线高光 */
                    '<rect x="20" y="56" width="184" height="6" rx="3" fill="rgba(0,0,0,0.3)"/>' +
                    '<path d="M18 44 Q110 40 204 45" stroke="rgba(255,255,255,0.35)" stroke-width="1.6" fill="none"/>' +
                    /* 前大灯 / 尾灯 */
                    '<path d="M196 39 Q206 41 207 48 L195 47 Z" fill="#fff6c8"/>' +
                    '<path d="M196 39 Q206 41 207 48 L195 47 Z" fill="rgba(255,240,170,0.5)"><animate attributeName="opacity" values="1;0.45;1" dur="2.4s" repeatCount="indefinite"/></path>' +
                    '<rect x="14" y="42" width="9" height="8" rx="3" fill="#ff4d4d"/>' +
                    /* 流光高光扫过车身 */
                    '<g clip-path="url(#cp' + u + ')">' +
                        '<rect x="-70" y="10" width="52" height="56" fill="url(#sh' + u + ')" transform="skewX(-18)">' +
                            '<animate attributeName="x" values="-70;250" dur="3.6s" repeatCount="indefinite"/>' +
                        '</rect>' +
                    '</g>' +
                    /* 车轮：轮胎 + 轮毂辐条 */
                    '<g>' +
                        '<circle cx="58" cy="58" r="15" fill="#0e1014"/>' +
                        '<circle cx="58" cy="58" r="9.5" fill="#3a4048"/>' +
                        '<g stroke="#9aa4b2" stroke-width="1.6">' +
                            '<line x1="58" y1="50.5" x2="58" y2="65.5"/><line x1="50.5" y1="58" x2="65.5" y2="58"/>' +
                            '<line x1="52.7" y1="52.7" x2="63.3" y2="63.3"/><line x1="63.3" y1="52.7" x2="52.7" y2="63.3"/>' +
                        '</g>' +
                        '<circle cx="58" cy="58" r="3" fill="#e8edf3"/>' +
                        '<circle cx="168" cy="58" r="15" fill="#0e1014"/>' +
                        '<circle cx="168" cy="58" r="9.5" fill="#3a4048"/>' +
                        '<g stroke="#9aa4b2" stroke-width="1.6">' +
                            '<line x1="168" y1="50.5" x2="168" y2="65.5"/><line x1="160.5" y1="58" x2="175.5" y2="58"/>' +
                            '<line x1="162.7" y1="52.7" x2="173.3" y2="63.3"/><line x1="173.3" y1="52.7" x2="162.7" y2="63.3"/>' +
                        '</g>' +
                        '<circle cx="168" cy="58" r="3" fill="#e8edf3"/>' +
                    '</g>' +
                    '</svg>';
            }

            function updateLiveryPreview() {
                var preview = document.getElementById('livery-preview');
                var c = player.customColor || player.color;
                preview.innerHTML = carSvgMarkup(c, 220, 70);
            }

            function shadeColorHex(color, percent) {
                var c = color.replace('#', '');
                if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
                var r = parseInt(c.substr(0, 2), 16);
                var g = parseInt(c.substr(2, 2), 16);
                var b = parseInt(c.substr(4, 2), 16);
                r = Math.max(0, Math.min(255, r + Math.round(r * percent / 100)));
                g = Math.max(0, Math.min(255, g + Math.round(g * percent / 100)));
                b = Math.max(0, Math.min(255, b + Math.round(b * percent / 100)));
                return 'rgb(' + r + ',' + g + ',' + b + ')';
            }

            document.getElementById('menu-livery').addEventListener('click', function() {
                document.getElementById('home-screen').classList.add('hidden');
                document.getElementById('livery-panel').classList.add('open');
                buildLiveryPanel();
            });

            document.getElementById('free-unlock').addEventListener('click', function() {
                setFreeAllCars(!freeAllCars);
            });

            document.getElementById('livery-close').addEventListener('click', function() {
                document.getElementById('livery-panel').classList.remove('open');
                if (!gameActive) {
                    document.getElementById('home-screen').classList.remove('hidden');
                }
            });

            var timeSlider = document.getElementById('time-slider');
            var timeCurrent = document.getElementById('time-current');
            var timeSpeedBtns = document.querySelectorAll('.time-speed-btn');

            function updateTimeDisplay() {
                var p = dayProgress;
                var label = '';
                if (p < 0.1 || p > 0.9) label = '深夜';
                else if (p < 0.25) label = '清晨';
                else if (p < 0.45) label = '上午';
                else if (p < 0.6) label = '正午';
                else if (p < 0.75) label = '下午';
                else if (p < 0.9) label = '黄昏';
                timeCurrent.textContent = label;
                timeSlider.value = p * 100;
            }

            timeSlider.addEventListener('input', function() {
                dayProgress = parseInt(this.value) / 100;
                updateTimeDisplay();
            });

            timeSpeedBtns.forEach(function(btn) {
                btn.addEventListener('click', function() {
                    timeSpeedBtns.forEach(function(b) { b.classList.remove('active'); });
                    btn.classList.add('active');
                    daySpeed = parseFloat(btn.dataset.speed);
                });
            });

            document.getElementById('menu-time').addEventListener('click', function() {
                document.getElementById('home-screen').classList.add('hidden');
                document.getElementById('time-panel').classList.add('open');
                updateTimeDisplay();
            });

            document.getElementById('time-close').addEventListener('click', function() {
                document.getElementById('time-panel').classList.remove('open');
                if (!gameActive) {
                    document.getElementById('home-screen').classList.remove('hidden');
                }
            });

            function bindRange(id, valId, key, scale, onChange) {
                var el = document.getElementById(id), vl = document.getElementById(valId);
                if (!el) return;
                el.value = Math.round(SET[key] * (scale || 1));
                if (vl) vl.textContent = el.value + '%';
                el.addEventListener('input', function() {
                    var v = parseInt(el.value, 10);
                    if (vl) vl.textContent = v + '%';
                    SET[key] = v / (scale || 1);
                    saveSettings();
                    if (onChange) onChange();
                });
            }
            bindRange('set-steer', 'set-steer-val', 'steerSens', 100);
            bindRange('set-return', 'set-return-val', 'steerReturn', 100);
            bindRange('set-vol', 'set-vol-val', 'vol', 100, applyVolumes);
            bindRange('set-eng', 'set-eng-val', 'engVol', 100);
            bindRange('set-wind', 'set-wind-val', 'windVol', 100);
            bindRange('set-music', 'set-music-val', 'musicVol', 100, applyVolumes);
            bindRange('set-viewdist', 'set-viewdist-val', 'viewDist', 100, applyQuality);

            var plateInput = document.getElementById('set-plate');
            plateInput.value = SET.plate;
            plateInput.addEventListener('input', function() {
                var clean = sanitizePlate(plateInput.value);
                if (clean !== plateInput.value) plateInput.value = clean;
                SET.plate = clean;
                saveSettings();
            });
            plateInput.addEventListener('change', function() {
                showMsg(SET.plate ? '🖼️ 车牌已更新：' + SET.plate : '车牌已恢复默认', 2600);
            });

            function bindSeg(groupId, key, onChange) {
                var group = document.getElementById(groupId);
                if (!group) return;
                var btns = group.querySelectorAll('.seg-btn');
                btns.forEach(function(b) {
                    b.classList.toggle('active', parseInt(b.dataset.q !== undefined ? b.dataset.q : b.dataset.s, 10) === SET[key]);
                    b.addEventListener('click', function() {
                        btns.forEach(function(x) { x.classList.remove('active'); });
                        b.classList.add('active');
                        SET[key] = parseInt(b.dataset.q !== undefined ? b.dataset.q : b.dataset.s, 10);
                        saveSettings();
                        if (onChange) onChange();
                    });
                });
            }
            bindSeg('set-quality', 'quality', applyQuality);
            bindSeg('set-shadow', 'shadow', applyQuality);

            var themeDots = document.querySelectorAll('#set-theme .theme-dot');
            themeDots.forEach(function(d) {
                d.classList.toggle('active', d.dataset.t === SET.theme);
                d.addEventListener('click', function() {
                    themeDots.forEach(function(x) { x.classList.remove('active'); });
                    d.classList.add('active');
                    SET.theme = d.dataset.t;
                    saveSettings();
                    applyTheme();
                });
            });

            document.getElementById('menu-settings').addEventListener('click', function() {
                document.getElementById('home-screen').classList.add('hidden');
                document.getElementById('settings-panel').classList.add('open');
            });
            document.getElementById('settings-close').addEventListener('click', function() {
                saveSettings();
                document.getElementById('settings-panel').classList.remove('open');
                if (!gameActive) document.getElementById('home-screen').classList.remove('hidden');
                showMsg('✅ 设置已保存（本机生效）', 2200);
            });

            var LB_KEY = 'fh_leaderboard';
            function loadLeaderboard() {
                try {
                    var arr = JSON.parse(localStorage.getItem(LB_KEY) || '[]');
                    return Array.isArray(arr) ? arr : [];
                } catch (e) { return []; }
            }
            function saveLeaderboard(arr) {
                try { localStorage.setItem(LB_KEY, JSON.stringify(arr.slice(0, 20))); } catch (e) {}
            }
            function recordLeaderboard(entry) {
                if (!entry || typeof entry !== 'object') return;
                var rec = {
                    d: Date.now(),
                    mode: String(entry.mode || 'eliminator').slice(0, 20),
                    win: !!entry.win,
                    kills: Math.max(0, Math.min(99, Math.round(+entry.kills || 0))),
                    time: Math.max(0, Math.round(+entry.time || 0)),
                    score: 0
                };
                rec.score = rec.kills * 100 + (rec.win ? 500 : 0) + (rec.win ? Math.max(0, 300 - rec.time) : 0);
                var arr = loadLeaderboard();
                arr.push(rec);
                arr.sort(function(a, b) { return b.score - a.score; });
                saveLeaderboard(arr);
            }
            var LB_MODE_NAME = { eliminator: '淘汰之王', ranked: '排位赛', freeroam: '自由驾驶' };
            function renderLeaderboard() {
                var list = document.getElementById('lb-list');
                if (!list) return;
                var arr = loadLeaderboard();
                if (!arr.length) {
                    list.innerHTML = '<div class="lb-empty">暂无记录 · 完成比赛后自动上榜</div>';
                    return;
                }
                var html = '';
                for (var i = 0; i < Math.min(10, arr.length); i++) {
                    var r = arr[i];
                    var dt = new Date(r.d);
                    var dateStr = (dt.getMonth() + 1) + '/' + dt.getDate() + ' ' +
                        String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
                    var title = (r.win ? '🏆 夺冠' : '🏁 完赛') + ' · ' + (LB_MODE_NAME[r.mode] || r.mode);
                    var sub = dateStr + ' · 淘汰 ' + r.kills + (r.time ? ' · 用时 ' + Math.floor(r.time / 60) + ':' + String(r.time % 60).padStart(2, '0') : '');
                    html += '<div class="lb-row' + (i === 0 ? ' top1' : '') + '">' +
                        '<div class="lb-rank">' + (i + 1) + '</div>' +
                        '<div class="lb-main"><span class="lb-title">' + title + '</span><span class="lb-sub">' + sub + '</span></div>' +
                        '<div class="lb-score">' + r.score + '</div></div>';
                }
                list.innerHTML = html;
            }
            document.getElementById('menu-leaderboard').addEventListener('click', function() {
                document.getElementById('home-screen').classList.add('hidden');
                document.getElementById('leaderboard-panel').classList.add('open');
                renderLeaderboard();
            });
            document.getElementById('lb-close').addEventListener('click', function() {
                document.getElementById('leaderboard-panel').classList.remove('open');
                if (!gameActive) document.getElementById('home-screen').classList.remove('hidden');
            });
            document.getElementById('lb-clear').addEventListener('click', function() {
                saveLeaderboard([]);
                renderLeaderboard();
                showMsg('🗑️ 本地排行榜已清空', 2000);
            });

            var LEVEL_TOTAL = 100;
            var levelGoal = null;
            var pendingLevel = null;
            var lastMissionSave = 0;
            var lastLevelRetry = null;
            var LEVEL_TYPES = ['sprint', 'time', 'drift', 'speed', 'drag', 'gate'];
            var LEVEL_TYPE_NAMES = {
                sprint: '航点冲刺', time: '限时穿越', drift: '漂移大师',
                speed: '极速挑战', drag: '直线加速', gate: '过杆点'
            };

            function levelConfig(n) {
                var type = LEVEL_TYPES[(n - 1) % LEVEL_TYPES.length];
                var tier = Math.ceil(n / 25);
                /* 每关用关卡号做随机种子：布局/目标各不相同，但重玩时保持一致 */
                var rs = (n * 9301 + 49297) & 0x7fffffff;
                function lrnd() { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff; }
                var cfg = { id: n, type: type, tier: tier,
                    dir: (n % 8) * (Math.PI / 4),
                    name: '第' + n + '关 · ' + LEVEL_TYPE_NAMES[type],
                    reward: 300 + n * 35 };
                if (type === 'sprint') {
                    cfg.wps = 5 + tier * 2 + Math.floor(lrnd() * 3);
                    cfg.time = 65 + cfg.wps * 9 + Math.floor(lrnd() * 15);
                } else if (type === 'time') {
                    cfg.wps = 7 + tier * 3 + Math.floor(lrnd() * 4);
                    cfg.time = 75 + tier * 12 + Math.floor(lrnd() * 12);
                } else if (type === 'drift') {
                    cfg.need = 350 + n * 26 + Math.floor(lrnd() * 240);
                    cfg.time = 140 + Math.floor(lrnd() * 40);
                } else if (type === 'speed') {
                    cfg.need = 106 + tier * 18 + Math.floor(lrnd() * 16);
                    cfg.time = 140 + Math.floor(lrnd() * 40);
                } else if (type === 'drag') {
                    cfg.straight = true;
                    cfg.wps = 5 + tier + Math.floor(lrnd() * 2);
                    cfg.time = 55 + cfg.wps * 9;
                } else {
                    /* 过杆点：依次穿过检查杆，高速过杆额外奖励时间 */
                    cfg.wps = 6 + tier * 2 + Math.floor(lrnd() * 3);
                    cfg.time = 85 + cfg.wps * 7;
                    cfg.gateSpeed = 110 + tier * 8;
                }
                return cfg;
            }

            function buildWaypoints(count, straight, seed) {
                var wps = [], ang = player.angle, x = player.x, z = player.z;
                var half = WORLD_SIZE;
                /* 带种子的伪随机：同一关每次进入布局一致，不同关各不相同 */
                var rs = ((seed || 0) * 7919 + 104729) & 0x7fffffff;
                function rnd() { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff; }
                for (var i = 0; i < count; i++) {
                    if (!straight) ang += (rnd() - 0.5) * 1.1;
                    var step = straight ? 140 : (200 + rnd() * 170);
                    x += Math.sin(ang) * step;
                    z += Math.cos(ang) * step;
                    if (x > half) x -= half * 2; else if (x < -half) x += half * 2;
                    if (z > half) z -= half * 2; else if (z < -half) z += half * 2;
                    wps.push({ x: x, z: z, done: false });
                }
                return wps;
            }

            function setupLevelGoal(cfg) {
                var g = { n: cfg.id, type: cfg.type, name: cfg.name, reward: cfg.reward,
                    have: 0, need: cfg.wps || cfg.need || 0, timeLeft: cfg.time || 999,
                    wps: null, lastDrift: 0, gateSpeed: cfg.gateSpeed || 0 };
                if (cfg.wps) {
                    /* 每关固定出生朝向，配合种子生成独有路线 */
                    if (cfg.dir !== undefined && cfg.dir !== null) player.angle = cfg.dir;
                    g.wps = buildWaypoints(cfg.wps, cfg.straight,
                        cfg.seed !== undefined ? cfg.seed : (cfg.id || 0));
                }
                /* 好友对拼：记录起始时间，完赛时回传成绩 */
                if (cfg.ta) { g.ta = cfg.ta; g.t0 = Date.now(); }
                levelGoal = g;
                /* 未通关退出的关卡一律重置：不恢复 have / timeLeft，其余存档保持不变 */
                saveMission();
                applyLevel(Math.min(15, Math.max(1, 1 + Math.floor((cfg.id || 10) / 7))), 0);
                var chip = document.getElementById('level-chip');
                if (chip) {
                    chip.style.display = '';
                    document.getElementById('level-lbl').textContent = cfg.id ? '第' + cfg.id + '关' : '挑战';
                }
                showMsg('🏁 ' + cfg.name + ' · GO!', 3000);
                playSfx('go', 0.8);
            }

            function setLevelHud(txt) {
                var el = document.getElementById('level-val');
                if (el && el._t !== txt) { el.textContent = txt; el._t = txt; }
            }

            function updateLevelGoal(dt) {
                if (pendingLevel && gameActive && typeof T3 !== 'undefined' && T3.player) {
                    var cfg = pendingLevel; pendingLevel = null;
                    setupLevelGoal(cfg);
                }
                var g = levelGoal;
                if (!g || !gameActive) return;
                if (g.type === 'sprint' || g.type === 'time' || g.type === 'drag' || g.type === 'gate') {
                    g.timeLeft -= dt;
                    var wp = g.wps[g.have];
                    if (wp) {
                        var dx = wrapDelta(player.x - wp.x), dz = wrapDelta(player.z - wp.z);
                        if (dx * dx + dz * dz < 65 * 65) {
                            wp.done = true; g.have++;
                            playSfx('checkpoint', 0.7);
                            if (g.type === 'gate') {
                                /* 过杆点：达到目标速度过杆额外 +2 秒 */
                                var gspd = Math.abs(player.speed);
                                if (g.gateSpeed && gspd >= g.gateSpeed) {
                                    g.timeLeft += 2;
                                    showMsg('⚡ 高速过杆 +2s（' + Math.round(gspd) + ' km/h）', 1300);
                                } else {
                                    showMsg('🏁 过杆 ' + g.have + '/' + g.need +
                                        (g.gateSpeed ? ' · ' + Math.round(gspd) + '/' + g.gateSpeed + ' km/h 可+2s' : ''), 1100);
                                }
                            } else {
                                showMsg('🏁 航点 ' + g.have + '/' + g.need, 1000);
                            }
                        }
                    }
                    if (g.have >= g.need) return finishLevel(true);
                    if (g.timeLeft <= 0) return finishLevel(false, '时间到 · ' + g.have + '/' + g.need + (g.type === 'gate' ? ' 过杆' : ' 航点'));
                    setLevelHud((g.type === 'gate' ? '过杆 ' : g.type === 'drag' ? '路段 ' : '航点 ') +
                        g.have + '/' + g.need + ' · ' + Math.max(0, Math.ceil(g.timeLeft)) + 's');
                } else if (g.type === 'drift') {
                    g.timeLeft -= dt;
                    var d = player.driftScore - g.lastDrift;
                    if (d > 0) g.have += d;
                    g.lastDrift = player.driftScore;
                    if (g.have >= g.need) return finishLevel(true);
                    if (g.timeLeft <= 0) return finishLevel(false, '时间到 · 漂移分 ' + Math.round(g.have) + '/' + g.need);
                    setLevelHud('漂移 ' + Math.round(g.have) + '/' + g.need + ' · ' + Math.max(0, Math.ceil(g.timeLeft)) + 's');
                } else if (g.type === 'speed') {
                    g.timeLeft -= dt;
                    var kmh = Math.abs(player.speed);
                    if (kmh > g.have) g.have = kmh;
                    if (g.have >= g.need) return finishLevel(true);
                    if (g.timeLeft <= 0) return finishLevel(false, '时间到 · 极速 ' + Math.round(g.have) + '/' + g.need + ' km/h');
                    setLevelHud('极速 ' + Math.round(g.have) + '/' + g.need + ' · ' + Math.max(0, Math.ceil(g.timeLeft)) + 's');
                }
                var _mnow = performance.now();
                if (_mnow - lastMissionSave > 2000) {
                    lastMissionSave = _mnow;
                    saveMission();
                }
            }

            function finishLevel(win, reason) {
                var g = levelGoal;
                if (!g) return;
                levelGoal = null;
                if (g.ta) frFinishTA(win);
                gameActive = false;
                gameFinished = true;
                var chip = document.getElementById('level-chip');
                if (chip) chip.style.display = 'none';
                var reward = 0;
                if (win) {
                    reward = g.reward;
                    var rw1 = reward * crMul();
                    career.credits += rw1;
                    if (g.n && g.n >= (career.levelMax || 1)) career.levelMax = Math.min(LEVEL_TOTAL, g.n + 1);
                    addCareerXp(25 + Math.min(60, Math.floor((g.n || 10) / 2)));
                    saveCareer();
                    refreshHomeStats();
                    clearMission();
                    showMsg('🏁 关卡通过！+' + rw1 + ' 地平线点数' + (rw1 > reward ? '（周末双倍）' : ''), 5000);
                    playSfx('victory', 0.9);
                } else {
                    if (g.n > 0) {
                        try {
                            localStorage.setItem('fh_mission', JSON.stringify({
                                n: g.n,
                                have: Math.round(g.have),
                                timeLeft: Math.max(1, Math.round(g.timeLeft || 0))
                            }));
                        } catch (e) {}
                        updateResumeBtn();
                    }
                    showMsg('❌ 挑战失败：' + (reason || ''), 4000);
                    playSfx('defeat', 0.8);
                }
                lastLevelRetry = g.n ? (function(nn) { return function() { startLevel(nn); }; })(g.n) : null;
                var lr = document.getElementById('level-result');
                if (lr) {
                    document.getElementById('lr-title').textContent = win ? '🏁 关卡通过！' : '💥 挑战失败';
                    document.getElementById('lr-body').innerHTML =
                        '<div style="text-align:center;font-size:1rem;color:#dfeaff;">' + g.name + '</div>' +
                        '<div style="text-align:center;font-size:0.92rem;margin-top:10px;color:' + (win ? '#9dffce' : '#ff9a9a') + ';">' +
                        (win ? '奖励 +' + reward + ' 地平线点数 · 解锁进度 ' + Math.min(100, Math.max(0, (career.levelMax || 1) - 1)) + ' / 100'
                             : (reason || '')) + '</div>';
                    (function(el) { setTimeout(function() { el.classList.add('open'); }, 500); })(lr);
                }
            }

            function startLevel(n) {
                pendingLevel = levelConfig(n);
                closeHomePanels();
                startGame('level');
            }

            function startChallenge(type) {
                var t = type === 'drag' ? 'drag' : type;
                var cfg = { id: 0, type: t, straight: (type === 'drag'),
                    name: type === 'drag' ? '直线加速 · 0-840m'
                        : type === 'time' ? '计时赛 · 分秒必争'
                        : type === 'drift' ? '漂移赛 · 滑行积分' : '极速挑战 · 拉极速',
                    reward: 500 };
                if (t === 'sprint' || t === 'drag') { cfg.wps = 6; cfg.time = type === 'drag' ? 70 : 95; }
                else if (t === 'time') { cfg.wps = 8; cfg.time = 100; }
                else if (t === 'drift') { cfg.need = 900; cfg.time = 180; }
                else { cfg.need = 145; cfg.time = 180; }
                pendingLevel = cfg;
                closeHomePanels();
                startGame('level');
            }

            function loadMission() {
                try { return JSON.parse(localStorage.getItem('fh_mission') || 'null'); } catch (e) { return null; }
            }
            function saveMission() {
                try {
                    if (levelGoal && levelGoal.n > 0) {
                        localStorage.setItem('fh_mission', JSON.stringify({ n: levelGoal.n }));
                        updateResumeBtn();
                    }
                } catch (e) {}
            }
            function clearMission() {
                try { localStorage.removeItem('fh_mission'); } catch (e) {}
                updateResumeBtn();
            }
            function updateResumeBtn() {
                var el = document.getElementById('menu-resume');
                if (!el) return;
                var m = loadMission();
                if (m && m.n >= 1) {
                    el.style.display = '';
                    var sub = el.querySelector('.btn-sub');
                    if (sub) sub.textContent = '第' + m.n + '关 · 未通关 · 重新开始';
                } else {
                    el.style.display = 'none';
                }
            }
            updateResumeBtn();
            window.addEventListener('pagehide', function() { saveMission(); });
            document.getElementById('menu-resume').addEventListener('click', function() {
                var m = loadMission();
                if (!m || !m.n) return;
                startLevel(m.n);
            });

            function closeHomePanels() {
                var ids = ['level-panel', 'shop-panel', 'lottery-panel', 'level-result', 'friends-panel'];
                for (var i = 0; i < ids.length; i++) {
                    var el = document.getElementById(ids[i]);
                    if (el) el.classList.remove('open');
                }
                if (window.__closeMoreMenu) window.__closeMoreMenu();
            }

            function openLevelPanel() {
                closeHomePanels();
                var unlocked = Math.min(LEVEL_TOTAL, career.levelMax || 1);
                document.getElementById('lv-unlocked').textContent = unlocked;
                document.getElementById('lv-credits').textContent = career.credits;
                var grid = document.getElementById('level-grid');
                var html = '';
                for (var i = 1; i <= LEVEL_TOTAL; i++) {
                    var cls = i < unlocked ? 'done' : (i === unlocked ? 'open' : 'locked');
                    html += '<div class="lv-cell ' + cls + '" data-lv="' + i + '">' + i + '</div>';
                }
                grid.innerHTML = html;
                document.getElementById('level-panel').classList.add('open');
                playSfx('ui', 0.5);
            }

            var SHOP_SKINS = [
                { id: 'crimson',  name: '烈焰红',   color: '#e02424', price: 600,  pattern: 'flame_paint' },
                { id: 'ocean',    name: '深海蓝',   color: '#1f5fd0', price: 600,  pattern: 'race_stripes' },
                { id: 'venom',    name: '毒液绿',   color: '#28d06a', price: 800,  pattern: 'race_stripes' },
                { id: 'sunset',   name: '落日橙',   color: '#ff7a1a', price: 700,  pattern: 'flame_paint' },
                { id: 'ghost',    name: '幽灵白',   color: '#f2f4f8', price: 600,  pattern: 'carbon_fiber' },
                { id: 'midnight', name: '午夜紫',   color: '#7a2fd0', price: 900,  pattern: 'camo_craft' },
                { id: 'gold',     name: '鎏金',     color: '#e8b53a', price: 1500, pattern: 'race_stripes' },
                { id: 'camo',     name: '丛林迷彩', color: '#5a7a3a', price: 1200, pattern: 'camo_craft' },
                { id: 'flame',    name: '烈焰纹',   color: '#d04a10', price: 1600, pattern: 'flame_paint' },
                { id: 'mono',     name: '哑光黑',   color: '#26282e', price: 1000, pattern: 'carbon_fiber' },
                { id: 'ice',      name: '冰晶白',   color: '#cfe6ff', price: 1000, pattern: 'race_stripes' },
                { id: 'rose',     name: '玫瑰金',   color: '#e08a9a', price: 1300, pattern: 'race_stripes' },
                { id: 'violet',   name: '电光紫',   color: '#b03ae0', price: 1400, pattern: 'flame_paint' },
                { id: 'sand',     name: '沙漠黄',   color: '#d0a040', price: 700,  pattern: 'camo_craft' },
                { id: 'jade',     name: '翡翠绿',   color: '#20b090', price: 1100, pattern: 'camo_craft' },
                { id: 'blood',    name: '暗夜红',   color: '#8a1020', price: 1200, pattern: 'race_stripes' },
                { id: 'sky',      name: '天空蓝',   color: '#5ab0f0', price: 800,  pattern: 'race_stripes' },
                { id: 'carbon',   name: '碳纤黑',   color: '#1a1c22', price: 2000, pattern: 'camo_craft' },
                { id: 'aurora',   name: '极光',     color: '#50e0c0', price: 2500, pattern: 'flame_paint' },
                { id: 'horizon',  name: '地平线限定', color: '#ff4a00', price: 5000, pattern: 'race_stripes' }
            ];
            function skinById(id) {
                for (var i = 0; i < SHOP_SKINS.length; i++) if (SHOP_SKINS[i].id === id) return SHOP_SKINS[i];
                return null;
            }
            function openShopPanel() {
                closeHomePanels();
                document.getElementById('shop-credits').textContent = career.credits;
                var owned = career.ownedSkins || [];
                var eq = career.equippedSkin || '';
                var html = '';
                for (var i = 0; i < SHOP_SKINS.length; i++) {
                    var s = SHOP_SKINS[i];
                    var has = owned.indexOf(s.id) >= 0;
                    var isEq = eq === s.id;
                    var btn = isEq ? '<button class="skin-btn equipped" disabled>✓ 已装备</button>'
                        : has ? '<button class="skin-btn owned" data-skin="' + s.id + '" data-act="equip">装备</button>'
                        : '<button class="skin-btn" data-skin="' + s.id + '" data-act="buy">' + s.price + ' 点数</button>';
                    var swCss = 'background:' + s.color + ';';
                    if (s.pattern && typeof TEX_B64 !== 'undefined' && TEX_B64[s.pattern]) {
                        swCss += 'background-image:url(' + TEX_B64[s.pattern] + ');background-size:cover;background-blend-mode:overlay;';
                    }
                    html += '<div class="skin-card"><div class="skin-sw" style="' + swCss + '"></div>' +
                        '<div class="skin-name">' + s.name + '</div>' +
                        '<div class="skin-price">' + (has ? '已拥有' : s.price + ' 点数') + '</div>' + btn + '</div>';
                }
                document.getElementById('shop-list').innerHTML = html;
                document.getElementById('shop-panel').classList.add('open');
                playSfx('ui', 0.5);
            }

            var lotCells = [], lotSpinning = false, lotAngle = 0;
            function drawLottery(angle) {
                var c = document.getElementById('lot-canvas');
                if (!c || !c.getContext) return;
                var g = c.getContext('2d'), cx = 150, cy = 150, R = 140;
                g.clearRect(0, 0, 300, 300);
                var cols = ['#2f6fd8', '#d0451f', '#2a9a5a', '#8a45c9', '#c9a020', '#1f8a9a',
                            '#c93a7a', '#4a5ad0', '#3a9a3a', '#a06020', '#6a3ad0', '#a02060'];
                for (var i = 0; i < 12; i++) {
                    var a0 = angle + i * Math.PI / 6, a1 = a0 + Math.PI / 6;
                    g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, a0, a1); g.closePath();
                    g.fillStyle = cols[i % 12]; g.fill();
                    g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 1.5; g.stroke();
                    g.save(); g.translate(cx, cy); g.rotate(a0 + Math.PI / 12);
                    g.fillStyle = '#fff'; g.font = '800 13px "Segoe UI", sans-serif';
                    g.textAlign = 'right'; g.textBaseline = 'middle';
                    g.fillText('第' + lotCells[i] + '关', R - 10, 0);
                    g.restore();
                }
                g.beginPath(); g.arc(cx, cy, 26, 0, Math.PI * 2);
                g.fillStyle = '#111827'; g.fill();
                g.strokeStyle = '#ffd257'; g.lineWidth = 3; g.stroke();
                g.fillStyle = '#ffd257'; g.font = '800 17px sans-serif';
                g.textAlign = 'center'; g.textBaseline = 'middle';
                g.fillText('🎯', cx, cy + 1);
                g.beginPath();
                g.moveTo(cx + R + 10, cy); g.lineTo(cx + R - 16, cy - 13); g.lineTo(cx + R - 16, cy + 13);
                g.closePath(); g.fillStyle = '#fff'; g.fill();
                g.strokeStyle = '#111'; g.lineWidth = 2; g.stroke();
            }
            function openLotteryPanel() {
                closeHomePanels();
                document.getElementById('lot-credits').textContent = career.credits;
                if (!lotCells.length) {
                    for (var i = 0; i < 12; i++) lotCells.push(1 + Math.floor(Math.random() * LEVEL_TOTAL));
                    drawLottery(0);
                }
                document.getElementById('lottery-panel').classList.add('open');
                playSfx('ui', 0.5);
            }

            (function() {
                var moreBtn = document.getElementById('menu-more');
                if (!moreBtn) return;
                var m = document.getElementById('more-menu');
                function setMore(open) {
                    m.classList.toggle('open', open);
                    moreBtn.classList.toggle('open', open);
                    playSfx('ui', 0.5);
                }
                moreBtn.addEventListener('click', function() {
                    setMore(!m.classList.contains('open'));
                });
                /* 点遮罩空白处或关闭按钮收起弹窗 */
                m.addEventListener('click', function(e) {
                    if (e.target === m || (e.target.classList && e.target.classList.contains('more-close'))) setMore(false);
                });
                /* 供其它面板/开局流程统一关闭 */
                window.__closeMoreMenu = function() {
                    m.classList.remove('open');
                    moreBtn.classList.remove('open');
                };
            })();

            document.getElementById('menu-timer').addEventListener('click', function() { startChallenge('time'); });
            document.getElementById('menu-drag').addEventListener('click', function() { startChallenge('drag'); });
            document.getElementById('menu-drift').addEventListener('click', function() { startChallenge('drift'); });
            document.getElementById('menu-speed').addEventListener('click', function() { startChallenge('speed'); });
            document.getElementById('menu-level').addEventListener('click', openLevelPanel);
            document.getElementById('menu-shop').addEventListener('click', openShopPanel);
            document.getElementById('menu-lottery').addEventListener('click', openLotteryPanel);

            document.getElementById('level-grid').addEventListener('click', function(e) {
                var cell = e.target.closest ? e.target.closest('.lv-cell') : null;
                if (!cell) return;
                var n = +cell.getAttribute('data-lv');
                if (n > (career.levelMax || 1)) {
                    playSfx('deny', 0.7);
                    showMsg('🔒 先通过第 ' + (career.levelMax || 1) + ' 关', 2000);
                    return;
                }
                startLevel(n);
            });

            document.getElementById('shop-list').addEventListener('click', function(e) {
                var btn = e.target.closest ? e.target.closest('.skin-btn') : null;
                if (!btn || btn.disabled) return;
                var id = btn.getAttribute('data-skin');
                var s = skinById(id);
                if (!s) return;
                var owned = career.ownedSkins || [];
                if (btn.getAttribute('data-act') === 'equip' || owned.indexOf(id) >= 0) {
                    career.equippedSkin = id;
                    saveCareer();
                    playSfx('ui', 0.6);
                    showMsg('已装备：' + s.name + '（下一次进入游戏生效）', 2500);
                    openShopPanel();
                    return;
                }
                if (career.credits < s.price) {
                    playSfx('deny', 0.8);
                    showMsg('地平线点数不足，还差 ' + (s.price - career.credits) + ' 点数', 2200);
                    return;
                }
                career.credits -= s.price;
                owned.push(id);
                career.ownedSkins = owned;
                career.equippedSkin = id;
                saveCareer();
                refreshHomeStats();
                playSfx('purchase', 0.9);
                showMsg('购入并装备：' + s.name + '！', 2600);
                openShopPanel();
            });

            document.getElementById('lot-spin').addEventListener('click', function() {
                if (lotSpinning) return;
                if (career.credits < 500) {
                    playSfx('deny', 0.8);
                    showMsg('地平线点数不足 500（可过关/漂移赚取）', 2400);
                    return;
                }
                career.credits -= 500;
                saveCareer();
                document.getElementById('lot-credits').textContent = career.credits;
                lotSpinning = true;
                playSfx('spin', 0.9);
                var target = Math.floor(Math.random() * 12);
                var startA = lotAngle;
                var finalA = -target * Math.PI / 6 - Math.PI / 12 + Math.PI * 2 * 6;
                var t0 = performance.now(), dur = 3200;
                (function anim(now) {
                    var p = Math.min(1, (now - t0) / dur);
                    var e = 1 - Math.pow(1 - p, 3);
                    lotAngle = startA + (finalA - startA) * e;
                    drawLottery(lotAngle);
                    if (p < 1) { requestAnimationFrame(anim); return; }
                    lotSpinning = false;
                    var pick = lotCells[target];
                    document.getElementById('lot-result').textContent = '🎉 抽中第 ' + pick + ' 关！1.5 秒后开打';
                    playSfx('victory', 0.85);
                    setTimeout(function() { startLevel(pick); }, 1500);
                })(performance.now());
            });

            document.getElementById('lr-retry').addEventListener('click', function() {
                document.getElementById('level-result').classList.remove('open');
                if (lastLevelRetry) lastLevelRetry();
                else { closeHomePanels(); openLevelPanel(); }
            });
            document.getElementById('lr-home').addEventListener('click', function() {
                closeHomePanels();
                document.getElementById('home-screen').classList.remove('hidden');
                gameActive = false;
                refreshHomeStats();
            });

            (function() {
                var btn = document.getElementById('set-musicon');
                var val = document.getElementById('set-musicon-val');
                function sync() {
                    var on = SET.musicOn !== false;
                    if (btn) btn.textContent = on ? '开' : '关';
                    if (val) val.textContent = on ? '播放中' : '已关闭';
                }
                sync();
                if (btn) btn.addEventListener('click', function() {
                    SET.musicOn = !(SET.musicOn !== false);
                    saveSettings();
                    sync();
                    if (!SET.musicOn) { stopBgmSrc(); bgmKey = null; playSfx('ui', 0.4); }
                    else { bgmWant = ''; playSfx('ui', 0.5); }
                });
            })();

            (function() {
                var btn = document.getElementById('set-adapt');
                var val = document.getElementById('set-adapt-val');
                function sync() {
                    var on = SET.adapt !== false;
                    if (btn) btn.textContent = on ? '开' : '关';
                    if (val) val.textContent = on ? '自动保 60fps' : '固定画质';
                }
                sync();
                if (btn) btn.addEventListener('click', function() {
                    SET.adapt = !(SET.adapt !== false);
                    saveSettings(); sync(); playSfx('ui', 0.5);
                    perfReset();
                });
            })();

            document.getElementById('menu-eliminator').addEventListener('click', function() {
                startGame('eliminator');
            });
            document.getElementById('menu-ranked').addEventListener('click', function() {
                openRankedPanel();
            });
            (function() {
                var p = document.getElementById('ranked-panel');
                if (!p) return;
                document.getElementById('ranked-close').addEventListener('click', function() {
                    closeRankedPanel(); playSfx('ui', 0.5);
                });
                /* 点遮罩空白处关闭 */
                p.addEventListener('click', function(e) {
                    if (e.target === p) { closeRankedPanel(); playSfx('ui', 0.4); }
                });
                document.getElementById('ranked-name-save').addEventListener('click', function() {
                    var input = document.getElementById('ranked-name');
                    var n = setNick(input.value);
                    input.value = n;
                    playSfx('ui', 0.6);
                    showMsg('✅ 昵称已保存：' + n, 1800);
                    renderRankedPanel();
                });
                document.getElementById('ranked-name').addEventListener('keydown', function(e) {
                    if (e.keyCode === 13) document.getElementById('ranked-name-save').click();
                });
                document.getElementById('ranked-start').addEventListener('click', function() {
                    closeRankedPanel();
                    playSfx('ui', 0.7);
                    startGame('eliminator', true);
                });
            })();
            document.getElementById('menu-free').addEventListener('click', function() {
                startGame('freeroam');
            });
            document.getElementById('menu-online').addEventListener('click', function() {
                var _rid = document.getElementById('room-id-input');
                if (_rid && !_rid.value) _rid.value = getFriendCode();
                document.getElementById('online-modal').classList.add('open');
            });

            /* ================= 好友系统：自定义 ID / 在线状态 / 联机漫游 / 单挑 / 对拼 ================= */
            var FR_KEY = 'fh_friends';
            var FR_CODE_KEY = 'fh_friend_code';
            var FR_WL_KEY = 'fh_fr_wl';
            var frPending = null;        /* 等连接建立后要发送的动作 */
            var frProbePeer = null;      /* 在线状态探测用的临时 peer */
            var frStatus = {};           /* code -> 'on' | 'off' | 'probing' */
            var frTA = null;             /* 本局对拼状态 */
            var frTARes = null;          /* 对方对拼成绩（秒），null=未收到 */

            function getFriendCode() {
                var c = '';
                try { c = localStorage.getItem(FR_CODE_KEY) || ''; } catch (e) {}
                c = String(c).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
                if (!c) {
                    /* PeerJS 安全字符集：去掉易混淆的 I/O/0/1 */
                    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
                    for (var i = 0; i < 7; i++) c += alphabet[Math.floor(Math.random() * alphabet.length)];
                    try { localStorage.setItem(FR_CODE_KEY, c); } catch (e) {}
                }
                return c;
            }
            function frEsc(s) {
                return String(s == null ? '' : s).replace(/[&<>"]/g, function(ch) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
                });
            }
            function loadFriends() {
                try { var a = JSON.parse(localStorage.getItem(FR_KEY) || '[]'); return Array.isArray(a) ? a : []; }
                catch (e) { return []; }
            }
            function saveFriends(a) { try { localStorage.setItem(FR_KEY, JSON.stringify(a.slice(0, 40))); } catch (e) {} }
            function loadFrWL() {
                try { return JSON.parse(localStorage.getItem(FR_WL_KEY) || '{}') || {}; } catch (e) { return {}; }
            }
            function saveFrWL(o) { try { localStorage.setItem(FR_WL_KEY, JSON.stringify(o)); } catch (e) {} }
            function updateFriendNick(code, name) {
                if (!code || !name) return;
                var arr = loadFriends();
                for (var i = 0; i < arr.length; i++) {
                    if (arr[i].code === code) {
                        var nn = String(name).slice(0, 14);
                        if (arr[i].nick !== nn) { arr[i].nick = nn; saveFriends(arr); renderFriends(); }
                        return;
                    }
                }
            }

            /* ---------- 在线状态探测：向 forza-host-<ID> 发探针连接 ---------- */
            function stopFrProbe() {
                if (frProbePeer) { try { frProbePeer.destroy(); } catch (e) {} frProbePeer = null; }
            }
            function probeFriends() {
                var list = loadFriends();
                if (!list.length) { renderFriends(); return; }
                if (typeof Peer === 'undefined') {
                    list.forEach(function(f) { frStatus[f.code] = 'off'; });
                    renderFriends();
                    return;
                }
                list.forEach(function(f) {
                    /* 自己正用这个 ID 开房 → 必然在线 */
                    if (isHost && myRoomId === f.code) { frStatus[f.code] = 'on'; return; }
                    frStatus[f.code] = 'probing';
                });
                renderFriends();
                stopFrProbe();
                var pp;
                try { pp = frProbePeer = new Peer(PEER_OPTS); } catch (e) {
                    list.forEach(function(f) { if (frStatus[f.code] === 'probing') frStatus[f.code] = 'off'; });
                    renderFriends();
                    return;
                }
                pp.on('open', function() {
                    if (pp !== frProbePeer) return;
                    list.forEach(function(f) {
                        if (frStatus[f.code] === 'on') return;
                        var conn, settled = false;
                        try {
                            conn = pp.connect('forza-host-' + f.code, { reliable: true, metadata: { probe: 1 } });
                        } catch (e) { frStatus[f.code] = 'off'; renderFriends(); return; }
                        var done = function(ok) {
                            if (settled || pp !== frProbePeer) return;
                            settled = true;
                            frStatus[f.code] = ok ? 'on' : 'off';
                            try { conn.close(); } catch (e) {}
                            renderFriends();
                        };
                        conn.on('open', function() { done(true); });
                        conn.on('error', function() { done(false); });
                        conn.on('close', function() { done(false); });
                        setTimeout(function() { done(false); }, 9000);
                    });
                    setTimeout(stopFrProbe, 13000);
                });
                pp.on('error', function() {
                    if (pp !== frProbePeer) return;
                    list.forEach(function(f) { if (frStatus[f.code] === 'probing') frStatus[f.code] = 'off'; });
                    renderFriends();
                    stopFrProbe();
                });
            }

            /* ---------- 列表渲染 ---------- */
            function renderFriends() {
                var list = document.getElementById('fr-list');
                if (!list) return;
                var arr = loadFriends();
                var wl = loadFrWL();
                if (!arr.length) {
                    list.innerHTML = '<div class="fr-empty">还没有好友 · 输入对方 ID 添加</div>';
                    return;
                }
                var html = '';
                for (var i = 0; i < arr.length; i++) {
                    var f = arr[i];
                    var st = frStatus[f.code] || '';
                    var stCls = st === 'on' ? 'on' : (st === 'probing' ? 'probing' : '');
                    var stTxt = st === 'on' ? '● 在线' : (st === 'probing' ? '探测中…' : '离线');
                    var w = wl[f.code];
                    var inRoom = friendInRoom(f.code);
                    html += '<div class="fr-row" data-code="' + frEsc(f.code) + '">' +
                        '<div class="fr-row-top">' +
                        '<span class="fr-dot ' + stCls + '"></span>' +
                        '<span class="fr-name">' + frEsc(f.nick || f.code) + '</span>' +
                        '<span class="fr-code">' + frEsc(f.code) + '</span>' +
                        '<span class="fr-status' + (st === 'on' ? 'on' : '') + '">' + stTxt + '</span>' +
                        '<button class="fr-del" data-act="del" aria-label="删除">✕</button>' +
                        '</div>' +
                        '<div class="fr-acts">' +
                        '<button class="prime" data-act="join">🚗 申请联机·漫游</button>' +
                        '<button data-act="duel">⚔️ 1v1 单挑</button>' +
                        '<button data-act="ta-time">⏱ 圈速对拼</button>' +
                        '<button data-act="ta-drift">🌀 漂移对拼</button>' +
                        '</div>' +
                        '<div class="fr-wl">' + (w ? '对拼战绩 ' + w[0] + ' 胜 ' + w[1] + ' 负' : '暂无对拼记录') +
                        (inRoom ? ' · 🟢 当前同房' : '') + '</div>' +
                        '</div>';
                }
                list.innerHTML = html;
            }

            function friendInRoom(code) {
                if (!onlineConnected || !code) return false;
                if (myRoomId === code) return true;
                var found = false;
                remotePlayers.forEach(function(p) { if (p.fc === code) found = true; });
                return found;
            }

            function openFriendsPanel() {
                closeHomePanels();
                var el = document.getElementById('fr-my-code');
                if (el) el.textContent = getFriendCode();
                document.getElementById('friends-panel').classList.add('open');
                renderFriends();
                probeFriends();
                playSfx('ui', 0.5);
            }
            function joinFriendRoom(code) {
                document.getElementById('friends-panel').classList.remove('open');
                document.getElementById('online-modal').classList.add('open');
                var inp = document.getElementById('room-id-input');
                if (inp) inp.value = code;
                leaveRoom();
                setTimeout(function() { joinRoom(code); }, 120);
            }
            function frAction(act, code, nick) {
                if (act === 'join') { joinFriendRoom(code); return; }
                if (friendInRoom(code)) {
                    frDoAction(act, code, nick);
                } else {
                    frPending = { action: act, code: code, nick: nick };
                    joinFriendRoom(code);
                    showMsg('正在加入 ' + (nick || code) + ' 的房间，连接后开始…', 2800);
                }
            }
            function frDoAction(act, code, nick) {
                frPending = null;
                if (act === 'duel') {
                    broadcastToPeers({
                        type: 'fr-req', action: 'duel', from: getFriendCode(), to: code,
                        x: player.x, z: player.z, name: getNick()
                    });
                    showMsg('⚔️ 单挑申请已发送给 ' + (nick || code), 2400);
                } else {
                    broadcastToPeers({
                        type: 'fr-req', action: act, from: getFriendCode(), to: code, name: getNick()
                    });
                    frStartTA(act === 'ta-time' ? 'time' : 'drift', code);
                    showMsg('⚔️ 对拼开始：' + (act === 'ta-time' ? '圈速' : '漂移') +
                        '同路线 · 与 ' + (nick || '好友') + ' 比成绩', 3200);
                }
            }

            /* ---------- 对拼（圈速 / 漂移）：双方跑同一条种子路线，比用时 ---------- */
            function frStartTA(kind, otherCode) {
                frTA = { kind: kind, other: otherCode, done: false, myT: null, t0: Date.now() };
                frTARes = null;
                var cfg = kind === 'time'
                    ? { id: 0, type: 'sprint', wps: 8, time: 130, seed: 777, dir: 0, ta: 'time', reward: 0, name: '⚔️ 圈速对拼' }
                    : { id: 0, type: 'drift', need: 650, time: 160, ta: 'drift', reward: 0, name: '⚔️ 漂移对拼' };
                pendingLevel = cfg;
                closeHomePanels();
                startGame('level');
            }
            function frFinishTA(win) {
                if (!frTA || frTA.done) return;
                frTA.done = true;
                frTA.myT = win ? Math.round((Date.now() - frTA.t0) / 100) / 10 : null;
                broadcastToPeers({
                    type: 'fr-res', from: getFriendCode(), to: frTA.other,
                    t: frTA.myT, kind: frTA.kind, name: getNick()
                });
                if (frTARes !== null) frCompareTA();
                else showMsg(frTA.myT !== null ? '🏁 冲线！成绩 ' + frTA.myT + 's，等待对手…' : '❌ 未完赛…', 3000);
            }
            function frCompareTA() {
                if (!frTA || !frTA.done || frTARes === null) return;
                var mine = frTA.myT, theirs = frTARes, msg, win = false;
                if (mine === null && theirs === null) msg = '⚔️ 对拼结果：双双未完赛，平局！';
                else if (mine === null) msg = '⚔️ 对拼结果：你未完赛，' + frTA.other + ' 完赛获胜';
                else if (theirs === null || !isFinite(theirs)) { msg = '⚔️ 对拼结果：你 ' + mine.toFixed(1) + 's 完赛，对手未完赛 —— 你获胜！🎉'; win = true; }
                else if (mine < theirs) { msg = '⚔️ 对拼结果：你 ' + mine.toFixed(1) + 's vs 对手 ' + theirs.toFixed(1) + 's —— 你获胜！🎉'; win = true; }
                else if (mine > theirs) msg = '⚔️ 对拼结果：你 ' + mine.toFixed(1) + 's vs 对手 ' + theirs.toFixed(1) + 's —— 对手获胜';
                else msg = '⚔️ 对拼结果：双方 ' + mine.toFixed(1) + 's —— 平局！';
                var wl = loadFrWL();
                var w = wl[frTA.other] || [0, 0];
                if (win) w[0]++;
                else if (msg.indexOf('对手获胜') >= 0) w[1]++;
                wl[frTA.other] = w;
                saveFrWL(wl);
                showMsg(msg, 6000);
                playSfx(win ? 'victory' : 'defeat', 0.85);
                frTA = null;
                frTARes = null;
            }

            /* ---------- 面板事件 ---------- */
            document.getElementById('menu-friends').addEventListener('click', openFriendsPanel);
            document.getElementById('friends-close').addEventListener('click', function() {
                document.getElementById('friends-panel').classList.remove('open');
                stopFrProbe();
                playSfx('ui', 0.5);
            });
            document.getElementById('fr-copy').addEventListener('click', function() {
                var code = getFriendCode();
                var done = false;
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        navigator.clipboard.writeText(code);
                        done = true;
                    }
                } catch (e) {}
                if (!done) {
                    var ta = document.createElement('textarea');
                    ta.value = code;
                    document.body.appendChild(ta);
                    ta.select();
                    try { document.execCommand('copy'); } catch (e) {}
                    document.body.removeChild(ta);
                }
                showMsg('📋 ID 已复制：' + code, 2200);
            });
            document.getElementById('fr-add-btn').addEventListener('click', function() {
                var inp = document.getElementById('fr-search');
                var code = String(inp.value || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
                if (code.length < 4) { showMsg('⚠️ 请输入有效的好友 ID（至少 4 位）', 2600); return; }
                if (code === getFriendCode()) { showMsg('⚠️ 这是你自己的 ID', 2200); return; }
                var arr = loadFriends();
                for (var i = 0; i < arr.length; i++) {
                    if (arr[i].code === code) { showMsg('已经在好友列表里了', 2200); return; }
                }
                arr.push({ code: code, nick: 'ID·' + code.slice(0, 5), at: Date.now() });
                saveFriends(arr);
                inp.value = '';
                frStatus[code] = 'probing';
                renderFriends();
                probeFriends();
                showMsg('✅ 已添加 ' + code + ' · 让对方把昵称发你即可自动同步', 2800);
            });
            document.getElementById('fr-search').addEventListener('keydown', function(e) {
                if (e.keyCode === 13) document.getElementById('fr-add-btn').click();
            });
            document.getElementById('fr-list').addEventListener('click', function(e) {
                var btn = e.target.closest ? e.target.closest('button') : null;
                if (!btn) return;
                var row = e.target.closest('.fr-row');
                if (!row) return;
                var code = row.getAttribute('data-code');
                var arr = loadFriends(), nick = code;
                for (var i = 0; i < arr.length; i++) if (arr[i].code === code) nick = arr[i].nick || code;
                var act = btn.getAttribute('data-act');
                if (act === 'del') {
                    saveFriends(loadFriends().filter(function(f) { return f.code !== code; }));
                    delete frStatus[code];
                    renderFriends();
                    showMsg('已删除好友 ' + code, 1800);
                    return;
                }
                frAction(act, code, nick);
            });

            /* 房间号默认用自己的 ID：好友搜这个号即可加入 */
            (function() {
                var rid = document.getElementById('room-id-input');
                if (rid && !rid.value) rid.value = getFriendCode();
                var myc = document.getElementById('fr-my-code');
                if (myc) myc.textContent = getFriendCode();
            })();

            document.getElementById('menu-keybind').addEventListener('click', function() {
                document.getElementById('home-screen').classList.add('hidden');
                document.getElementById('keybind-panel').classList.add('open');
            });

            /* ---------- 进场过场（菜单 → 赛事的电影化入场） ---------- */
            var introTipTimer = null;
            function showIntroOverlay() {
                var ov = document.getElementById('intro-overlay');
                if (!ov) return;
                ov.classList.add('show');
                var tips = ['正在进入赛事…', '布置开放世界…', '点亮赛道与天气…', '准备发车！'];
                var ti = 0;
                var tipEl = document.getElementById('intro-tip');
                if (tipEl) tipEl.textContent = tips[0];
                if (introTipTimer) clearInterval(introTipTimer);
                introTipTimer = setInterval(function () {
                    ti++;
                    if (ti >= tips.length) { clearInterval(introTipTimer); introTipTimer = null; return; }
                    if (tipEl) tipEl.textContent = tips[ti];
                }, 640);
            }
            function hideIntroOverlay() {
                var ov = document.getElementById('intro-overlay');
                if (ov) ov.classList.remove('show');
                if (introTipTimer) { clearInterval(introTipTimer); introTipTimer = null; }
            }

            function startGame(mode, ranked, _noIntro) {
                /* 从菜单进入赛事时先播一段过场（「进地图那一刻播一段视频」），
                   过场期间 begin() 继续等待地图/赛道资源就绪；对局中重开不走这里 */
                if (window.__fhIntroing) return;
                var _hsEl = document.getElementById('home-screen');
                if (!_noIntro && _hsEl && !_hsEl.classList.contains('hidden')) {
                    window.__fhIntroing = true;
                    showIntroOverlay();
                    setTimeout(function () {
                        hideIntroOverlay();
                        window.__fhIntroing = false;
                        startGame(mode, ranked, true);   /* 过场只播一次，二次调用直接进正题 */
                    }, 1900);
                    return;
                }
                preloadModelTextures();
                gameMode = mode;
                rankedMatch = !!ranked;
                if (rankedMatch) { rkTrack = []; acStart(); }
                matchKills = 0;
                matchStartTime = Date.now();
                setFreeAllCars(mode === 'freeroam');
                var readyNow = (worldGenState.done && postAssetsReady);
                if (readyNow) document.getElementById('home-screen').classList.add('hidden');
                career.races++;
                saveCareer();
                resumeAudio();
                playSfx('engine_start', 0.7);
                function begin() {
                    if (worldGenState.done && postAssetsReady) {
                        document.getElementById('home-screen').classList.add('hidden');
                        init(mode);
                        if (rankedMatch) spawnRankPillars(); else clearRankPillars();
                        gameActive = true;
                    } else {
                        if (fhLoadEl) {
                            fhLoadEl.classList.remove('done');
                            var pct = Math.round((worldGenState.gy / GRID_RES) * 100);
                            fhLoadEl.textContent = worldGenState.done
                                ? '加载赛道资源…'
                                : '正在生成开放世界… ' + pct + '%';
                        }
                        setTimeout(begin, 80);
                    }
                }
                begin();
            }

            function init(mode) {
                player.x = 0; player.z = 0;
                player.y = groundH(0, 0);
                player.smoothY = player.y;
                player.lastGroundY = player.y;
                player.angle = 0; player.speed = 0;
                player.level = 1; player.alive = true; player.inH2H = false;
                player.pitchAngle = 0; player.rollAngle = 0;
                player.vy = 0; player.airborne = false; player.airborneTime = 0;
                player.suspension = 0; player.suspensionVel = 0;
                player.wheelSpin = 0;
                player.engineRPM = 0; player.gear = 1;
                player.slip = 0;
                player.precheckSlope = 0; player.precheckWarning = false;
                applyLevel(1, 0);

                if (mode === 'eliminator') {
                    opponents = [];
                    for (var i = 0; i < TOTAL_OPP; i++) spawnOpponent(i);
                    aliveCount = TOTAL_OPP + 1;
                    gameFinished = false;

                    /* 出生点：在四个群系 + 中部多样点位中随机空降（不再是固定原点） */
                    var _sp = pickElimSpawn();
                    player.x = _sp[0];
                    player.z = _sp[1];
                    player.y = groundH(_sp[0], _sp[1]);
                    camX = _sp[0];
                    camZ = _sp[1];
                    camY = player.y + 6;

                    zone.cx = 0; zone.cz = 0;
                    zone.radius = WORLD_SIZE * 0.45;
                    zone.targetRadius = WORLD_SIZE * 0.45;
                    zone.shrinkRate = 30;
                    zone.stage = 1;
                    zone.stageTimer = 0;
                    zone.stageDuration = 42;
                    zone.active = true;
                    zone.outsideTimeLeft = OUTSIDE_LIMIT;

                    finalShowdown.active = false;
                    finalShowdown.triggered = false;
                    finalShowdown.finished = false;

                    h2h.active = false;
                    h2h.countdownActive = false;
                    h2h.opponent = null;

                    document.getElementById('final-banner').classList.remove('active');
                    document.getElementById('final-progress').classList.remove('active');
                    /* 开局动画：全地图展示 + 高空俯冲入场（期间冻结物理） */
                    startElimIntro(_sp[0], _sp[1]);
                } else {
                    opponents = [];
                    aliveCount = 1;
                    gameFinished = false;
                    zone.active = false;
                    finalShowdown.active = false;
                    finalShowdown.triggered = false;
                }

                drops = [];
                var dropCount = 40;
                for (var j = 0; j < dropCount; j++) {
                    var dx = (Math.random() - 0.5) * WORLD_SIZE * 1.6;
                    var dz = (Math.random() - 0.5) * WORLD_SIZE * 1.6;
                    drops.push({
                        x: dx, z: dz,
                        y: groundH(dx, dz),
                        level: 1 + Math.floor(Math.random() * 14),
                        collected: false
                    });
                }

                particles = [];
                skidMarks = [];
                camShake = 0;
                if (!mmBase && worldGenState.done) buildMinimapBase();

                updateAliveUI();
                document.getElementById('h2h-bar').classList.remove('active');
                document.getElementById('h2h-countdown').classList.remove('active');
                document.getElementById('zone-val').textContent = '安全';
                document.getElementById('zone-val').style.color = '#ffaa00';

                camX = player.x;
                camZ = player.z;
                camY = player.y + 6;

                showMsg(mode === 'eliminator' ? '淘汰之王' : '自由驾驶', 1500);
                feedMode(mode);
            }

            function spawnOpponent(index) {
                var lv = 1 + Math.floor(Math.random() * 15);
                var variant = index % 2;
                var pack = getCarByLevel(lv, variant);
                var ox, oz, tries = 0;
                do {
                    ox = (Math.random() - 0.5) * WORLD_SIZE * 0.92;
                    oz = (Math.random() - 0.5) * WORLD_SIZE * 0.92;
                    tries++;
                } while (isOnMountain(ox, oz) && tries < 10);

                opponents.push({
                    x: ox, z: oz, y: groundH(ox, oz),
                    angle: Math.random() * Math.PI * 2,
                    speed: 0, level: lv,
                    maxSpeed: Math.min(pack.spd * (0.62 + Math.random() * 0.16), pack.spd * 0.78),
                    accel: pack.acc * (0.6 + Math.random() * 0.25),
                    alive: true, inH2H: false,
                    name: '对手' + (index + 1),
                    color: OPP_COLORS[index % OPP_COLORS.length],
                    carConfig: pack,
                    targetX: (Math.random() - 0.5) * WORLD_SIZE,
                    targetZ: (Math.random() - 0.5) * WORLD_SIZE,
                    retargetTimer: 3 + Math.random() * 5,
                    aiFightTimer: Math.random() * 2 + 1
                });
            }

            /* ================= 淘汰之王：多群系随机出生 + 开局全图展示动画 ================= */
            var ELIM_SPAWNS = [
                [2300, -2300], [-2400, -2400], [-2400, 2400], [2400, 2400],
                [600, -2700], [-2700, 400], [300, 2900], [-500, -3100],
                [2900, 300], [-300, 700], [1700, 900], [-1600, -900]
            ];
            function isWaterAt(x, z) {
                try {
                    var gi = w15Idx(x, z);
                    if (W15t && gi >= 0) return W15t[gi] === TERRAIN_IDX.water;
                    var GR = GRID_RES;
                    var fx = Math.floor((x / (WORLD_SIZE * 2) + 0.5) * GR);
                    var fz = Math.floor((z / (WORLD_SIZE * 2) + 0.5) * GR);
                    if (fx < 0) fx = 0; if (fx >= GR) fx = GR - 1;
                    if (fz < 0) fz = 0; if (fz >= GR) fz = GR - 1;
                    return terrainGrid[fz * GR + fx] === TERRAIN_IDX.water;
                } catch (e) { return false; }
            }
            function pickElimSpawn() {
                /* 在四个群系 + 中部多样点位里随机挑安全落点：避开山地、水域与河道 */
                var tries = 0;
                while (tries++ < 30) {
                    var p = ELIM_SPAWNS[Math.floor(Math.random() * ELIM_SPAWNS.length)];
                    var x = p[0] + (Math.random() - 0.5) * 420;
                    var z = p[1] + (Math.random() - 0.5) * 420;
                    if (Math.abs(x) > 4200 || Math.abs(z) > 4200) continue;
                    if (isOnMountain(x, z) || isWaterAt(x, z)) continue;
                    if (Math.abs(z - riverCenterZ(x)) < 380) continue;
                    return [x, z];
                }
                return [0, 0];
            }
            var elimIntro = { active: false, t: 0, sx: 0, sz: 0, name: '', faded: false };
            var ELIM_MAP_T = 2.4, ELIM_DIVE_T = 3.0;
            function startElimIntro(sx, sz) {
                elimIntro.active = true;
                elimIntro.t = 0;
                elimIntro.faded = false;
                elimIntro.sx = sx;
                elimIntro.sz = sz;
                elimIntro.name = getBiomeName(sx, sz) || '未知群系';
                var ov = document.getElementById('elim-intro');
                if (ov) {
                    ov.classList.remove('fade');
                    var sub = document.getElementById('ei-sub');
                    if (sub) sub.textContent = '空降坐标 · ' + elimIntro.name + ' · ' + TOTAL_OPP + ' 名对手已入场';
                    drawIntroMap(sx, sz);
                    ov.classList.add('active');
                }
                playSfx('ui', 0.7);
            }
            function drawIntroMap(sx, sz) {
                var cv = document.getElementById('ei-map');
                if (!cv) return;
                if (!mmBase && worldGenState.done) buildMinimapBase();
                if (!mmBase) return;
                var g = cv.getContext('2d');
                var S = cv.width;
                g.clearRect(0, 0, S, S);
                g.drawImage(mmBase, 0, 0, S, S);
                var scale = S / (WORLD_SIZE * 2);
                function MX(wx) { return (wx + WORLD_SIZE) * scale; }
                function MZ(wz) { return (WORLD_SIZE - wz) * scale; }
                /* 安全区紫圈 */
                g.strokeStyle = 'rgba(176,74,255,0.95)';
                g.lineWidth = 2.5;
                g.beginPath();
                g.arc(MX(zone.cx), MZ(zone.cz), zone.radius * scale, 0, 6.2832);
                g.stroke();
                /* 空降坐标脉冲标记 */
                var px = MX(sx), pz = MZ(sz);
                g.fillStyle = 'rgba(255,210,87,0.35)';
                g.beginPath(); g.arc(px, pz, 14, 0, 6.2832); g.fill();
                g.fillStyle = '#ffd257';
                g.beginPath(); g.arc(px, pz, 6, 0, 6.2832); g.fill();
                g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
            }
            function updateElimIntro(dt) {
                elimIntro.t += dt;
                var ov = document.getElementById('elim-intro');
                /* 地图展示结束 → 展示层淡出，3D 高空俯冲接管 */
                if (!elimIntro.faded && elimIntro.t >= ELIM_MAP_T * 0.92) {
                    elimIntro.faded = true;
                    if (ov) ov.classList.add('fade');
                }
                if (elimIntro.t >= ELIM_MAP_T + ELIM_DIVE_T) {
                    elimIntro.active = false;
                    if (ov) {
                        ov.classList.remove('active');
                        ov.classList.remove('fade');
                    }
                    showMsg('🏁 空降完成 · 求生开始！', 2600);
                    feedAdd('🪂 空降坐标：' + elimIntro.name);
                }
            }

            function applyLevel(lv, variant) {
                if (lv < 1) lv = 1;
                if (lv > 15) lv = 15;
                var p = getCarByLevel(lv, variant || 0);
                player.level = lv;
                player.maxSpeed = p.spd;
                player.accel = p.acc;
                player.steer = p.str;
                player.color = p.color;
                player.carConfig = p;
                var lvEl = document.getElementById('car-val');
                lvEl.textContent = 'Lv.' + lv + ' ' + (p.name || '');
                lvEl.style.color = lv >= 13 ? '#ff6ad5' : lv >= 10 ? '#ffd257' : lv >= 7 ? '#7fd4ff' : '';
                document.getElementById('car-chip').style.borderColor =
                    lv >= 13 ? 'rgba(255,106,213,0.65)' : lv >= 10 ? 'rgba(255,210,87,0.65)' : '';
                netSyncLevel();
            }

            function resetGame() {
                hideLootChoice();
                if (gameMode === 'eliminator') {
                    init('eliminator');
                } else {
                    init('freeroam');
                }
                gameActive = true;
            }

            function updateAliveUI() {
                document.getElementById('alive-val').textContent = aliveCount;
            }

            var statusTimer = null;
            function showMsg(text, dur) {
                if (dur === undefined) dur = 1800;
                var el = document.getElementById('status-message');
                el.textContent = text;
                el.style.opacity = '1';
                if (statusTimer) clearTimeout(statusTimer);
                if (dur > 0) {
                    statusTimer = setTimeout(function() { el.style.opacity = '0'; }, dur);
                }
            }

            function feedAdd(text, cls) {
                var box = document.getElementById('kill-feed');
                if (!box) return;
                var it = document.createElement('div');
                it.className = 'kf-item' + (cls ? ' ' + cls : '');
                it.textContent = text;
                box.appendChild(it);
                while (box.children.length > 7) box.removeChild(box.firstChild);
                setTimeout(function() {
                    it.classList.add('out');
                    setTimeout(function() { if (it.parentNode) it.parentNode.removeChild(it); }, 420);
                }, 7000);
            }
            function feedReset() {
                var box = document.getElementById('kill-feed');
                if (box) box.innerHTML = '';
            }
            function feedMode(mode) {
                var box = document.getElementById('kill-feed');
                if (!box) return;
                box.classList.toggle('on', mode === 'eliminator');
                feedReset();
            }

            var sparkCd = 0;                 /* 火花全局节流计时（秒） */
            function spawnParticles(x, z, y, terrainType, intensity, kind) {
                if (particles.length > 140) return;
                /* 火花全局节流：撞墙/碰撞每帧都会触发，不节流就会像图1
                   那样在楼边刷出一大片悬浮的橙色光点 */
                if (kind === 'spark') {
                    if (sparkCd > 0) return;
                    sparkCd = 0.14;
                }
                if (W15m) {
                    var _mi = w15Idx(x, z);
                    if (W15m[_mi] > 72 && (terrainType === 'grass' || terrainType === 'dirt')) terrainType = 'mud';
                    else if (W15r && W15r[_mi] < 165 && terrainType !== 'water' && terrainType !== 'snow') terrainType = 'water';
                }
                var count = Math.floor(3 + intensity * 7);
                var colors = {
                    mud: ['rgba(96,74,48,', 'rgba(78,60,38,'],
                    dirt: ['rgba(140,110,70,', 'rgba(120,90,50,'],
                    sand: ['rgba(200,170,100,', 'rgba(180,150,80,'],
                    snow: ['rgba(240,250,255,', 'rgba(200,220,240,'],
                    grass: ['rgba(80,120,60,', 'rgba(60,100,40,'],
                    asphalt: ['rgba(100,100,100,', 'rgba(80,80,80,'],
                    mountain: ['rgba(90,70,50,', 'rgba(70,50,30,'],
                    hill: ['rgba(70,110,50,', 'rgba(50,90,30,'],
                    plateau: ['rgba(130,110,70,', 'rgba(110,90,50,'],
                    water: ['rgba(210,238,255,', 'rgba(160,210,240,']
                };
                var c = colors[terrainType] || colors.asphalt;
                if (kind === 'splash') {
                    var spcount = Math.floor(8 + intensity * 16);
                    for (var wi = 0; wi < spcount; wi++) {
                        var wAng = Math.random() * Math.PI * 2;
                        var wPow = (0.25 + Math.random() * 0.75) * (1 + intensity);
                        particles.push({
                            x: x + Math.cos(wAng) * (0.5 + Math.random() * 2.5),
                            z: z + Math.sin(wAng) * (0.5 + Math.random() * 2.5),
                            y: y + 0.2 + Math.random() * 0.6,
                            vx: Math.cos(wAng) * 0.34 * wPow,
                            vy: 0.30 + Math.random() * 0.55 * wPow,
                            vz: Math.sin(wAng) * 0.34 * wPow,
                            life: 1.0,
                            decay: 0.018 + Math.random() * 0.02,
                            size: 1.4 + Math.random() * 2.6,
                            grow: 1.1 + Math.random(),
                            kind: 'dust',
                            color: Math.random() < 0.7 ? 'rgba(225,245,255,' : 'rgba(170,215,240,'
                        });
                    }
                    return;
                }
                if (kind === 'spark') {
                    var scount = Math.floor(4 + intensity * 9);
                    for (var si = 0; si < scount; si++) {
                        particles.push({
                            x: x + (Math.random() - 0.5) * 1.2,
                            z: z + (Math.random() - 0.5) * 1.2,
                            y: y + 0.3 + Math.random() * 1.2,
                            vx: (Math.random() - 0.5) * 0.9 * (1 + intensity),
                            vy: 0.12 + Math.random() * 0.42 * (1 + intensity),
                            vz: (Math.random() - 0.5) * 0.9 * (1 + intensity),
                            life: 1.0,
                            decay: 0.035 + Math.random() * 0.045,
                            size: 0.7 + Math.random() * 1.3,
                            grow: 0,
                            kind: 'spark',
                            color: Math.random() < 0.5 ? 'rgba(255,225,130,' : 'rgba(255,150,50,'
                        });
                    }
                    return;
                }
                for (var i = 0; i < count; i++) {
                    var spread = 1.5 + intensity * 1.5;
                    particles.push({
                        x: x + (Math.random() - 0.5) * spread,
                        z: z + (Math.random() - 0.5) * spread,
                        y: y + Math.random() * 0.3,
                        vx: (Math.random() - 0.5) * 0.22 * (1 + intensity),
                        vy: 0.05 + Math.random() * 0.13 * (1 + intensity),
                        vz: (Math.random() - 0.5) * 0.22 * (1 + intensity),
                        life: 1.0,
                        decay: 0.010 + Math.random() * 0.012,
                        size: 2.2 + Math.random() * 4 + intensity * 2.5,
                        grow: 1.8 + Math.random() * 2,
                        kind: 'dust',
                        color: c[Math.floor(Math.random() * c.length)]
                    });
                }
            }

            function updateParticles(dt) {
                if (sparkCd > 0) sparkCd -= dt;
                for (var i = particles.length - 1; i >= 0; i--) {
                    var p = particles[i];
                    var drag = Math.pow(p.kind === 'spark' ? 0.975 : 0.93, dt * 60);
                    p.vx *= drag;
                    p.vz *= drag;
                    p.x += p.vx * dt * 60;
                    p.z += p.vz * dt * 60;
                    p.y += p.vy * dt * 60;
                    p.vy -= (p.kind === 'spark' ? 0.022 : 0.004) * dt * 60;
                    if (p.kind !== 'spark' && p.vy < -0.03) p.vy = -0.03;
                    p.life -= p.decay * dt * 60;
                    if (p.life <= 0) {
                        particles.splice(i, 1);
                    }
                }
                for (var j = skidMarks.length - 1; j >= 0; j--) {
                    skidMarks[j].life -= dt * 0.045;
                    if (skidMarks[j].life <= 0) skidMarks.splice(j, 1);
                }
                if (camShake > 0) {
                    camShake -= dt * 2.6;
                    if (camShake < 0) camShake = 0;
                }
            }

            var peer = null;
            var isHost = false;
            var myRoomId = '';
            var myPeerId = '';
            var dataConnections = [];
            var hostConnection = null;
            var remotePlayers = new Map();
            var onlineConnected = false;

            var onlineModal = document.getElementById('online-modal');
            var onlineLog = document.getElementById('online-log');
            var onlineRoomInfo = document.getElementById('online-room-info');
            var roomIdInput = document.getElementById('room-id-input');

            function logOnline(msg) {
                var time = new Date().toLocaleTimeString();
                onlineLog.innerHTML = '[' + time + '] ' + msg + '<br>' + onlineLog.innerHTML;
                while (onlineLog.children.length > 10) onlineLog.removeChild(onlineLog.lastChild);
            }

            function updateOnlineUI() {
                var modeEl = document.getElementById('online-mode');
                var rowEl = document.getElementById('online-mode-row');
                var waitEl = document.getElementById('online-mode-wait');
                var fpsEl2 = document.getElementById('online-fps');
                if (myRoomId && onlineConnected) {
                    onlineRoomInfo.textContent = '房间: ' + myRoomId + ' · ' + (isHost ? '主机' : '客户端') + ' · ' + remotePlayers.size + ' 名远程玩家';
                    onlineRoomInfo.classList.add('show');
                } else {
                    onlineRoomInfo.classList.remove('show');
                }
                if (modeEl) modeEl.style.display = onlineConnected ? 'flex' : 'none';
                if (rowEl) rowEl.style.display = isHost ? 'flex' : 'none';
                var duelRow = document.getElementById('duel-row');
                if (duelRow) duelRow.style.display = (onlineConnected && remotePlayers.size >= 1) ? 'flex' : 'none';
                if (waitEl) waitEl.style.display = (!isHost && onlineConnected) ? 'block' : 'none';
                if (fpsEl2) fpsEl2.style.display = (!isHost && onlineConnected) ? 'block' : 'none';
                document.getElementById('create-room-btn').disabled = onlineConnected;
                document.getElementById('join-room-btn').disabled = onlineConnected;
                /* 聊天仅在联机房间中出现 */
                document.body.classList.toggle('online-mode', !!onlineConnected);
            }

            function generateRoomId() {
                return Math.random().toString(36).substr(2, 6).toUpperCase();
            }

            function createRemotePlayerMesh(peerId, level, plate, color) {
                if (remotePlayers.has(peerId)) {
                    var exist = remotePlayers.get(peerId);
                    if (plate !== undefined) exist.plate = sanitizePlate(plate);
                    if (color !== undefined && typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) exist.color = color;
                    return;
                }
                var lv = Math.min(Math.max(1, +level || 1), 15);
                var pack = getCarByLevel(lv, remotePlayers.size % 2);
                remotePlayers.set(peerId, {
                    x: (Math.random() - 0.5) * 60,
                    z: (Math.random() - 0.5) * 60,
                    y: groundH(0, 0),
                    angle: 0, level: lv,
                    alive: true,
                    plate: sanitizePlate(plate),
                    color: (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) ? color : OPP_COLORS[remotePlayers.size % OPP_COLORS.length],
                    carConfig: pack,
                    _lastStateT: 0, _lastX: 0, _lastZ: 0, _msgWindow: 0, _msgCount: 0
                });
                updateOnlineUI();
            }

            var AC_MAX_STATE_PER_SEC = 40;
            var AC_MAX_STEP = 160;
            function sanitizeStateMsg(data) {
                if (typeof data.x !== 'number' || typeof data.z !== 'number' || typeof data.angle !== 'number') return false;
                if (!isFinite(data.x) || !isFinite(data.z) || !isFinite(data.angle)) return false;
                var lim = WORLD_SIZE / 2 + 600;
                if (Math.abs(data.x) > lim || Math.abs(data.z) > lim) return false;
                data.angle = ((data.angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
                if (data.level !== undefined) {
                    var lv = +data.level;
                    if (!isFinite(lv)) return false;
                    data.level = Math.min(15, Math.max(1, Math.round(lv)));
                }
                if (data.plate !== undefined) data.plate = sanitizePlate(data.plate);
                if (data.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(data.color))) data.color = undefined;
                return true;
            }
            function rateLimitOk(p) {
                var now = Date.now();
                if (now - p._msgWindow > 1000) { p._msgWindow = now; p._msgCount = 0; }
                p._msgCount++;
                return p._msgCount <= AC_MAX_STATE_PER_SEC;
            }
            function movementOk(p, data) {
                if (!p._lastStateT) {
                    p._lastStateT = Date.now(); p._lastX = data.x; p._lastZ = data.z;
                    return true;
                }
                var dt = (Date.now() - p._lastStateT) / 1000;
                p._lastStateT = Date.now();
                if (dt <= 0) return true;
                var dx = data.x - p._lastX, dz = data.z - p._lastZ;
                var dist = Math.sqrt(dx * dx + dz * dz);
                p._lastX = data.x; p._lastZ = data.z;
                return dist <= Math.max(AC_MAX_STEP, 130 * dt + 40);
            }

            function removeRemotePlayer(peerId) {
                remotePlayers.delete(peerId);
                updateOnlineUI();
            }

            function broadcastToPeers(data) {
                var json = JSON.stringify(data);
                if (isHost) {
                    dataConnections.forEach(function(conn) {
                        if (conn.open) {
                            try { conn.send(json); } catch (e) {}
                        }
                    });
                } else if (hostConnection && hostConnection.open) {
                    try { hostConnection.send(json); } catch (e) {}
                }
            }

            function relayToOthers(data, excludeConn) {
                if (!isHost) return;
                var json = JSON.stringify(data);
                dataConnections.forEach(function(conn) {
                    if (conn !== excludeConn && conn.open) {
                        try { conn.send(json); } catch (e) {}
                    }
                });
            }

            function handlePeerMessage(data, fromConn) {
                if (!data || typeof data.type !== 'string' || data.type.length > 24) return;
                switch (data.type) {
                    case 'hello':
                        if (typeof data.peerId !== 'string' || data.peerId.length > 64) return;
                        createRemotePlayerMesh(data.peerId, data.level, data.plate, data.color);
                        /* 记录好友 ID，用于判断是否与某好友同房 */
                        if (typeof data.fc === 'string' && data.fc.length <= 12) {
                            var _fcrp = remotePlayers.get(data.peerId);
                            if (_fcrp) _fcrp.fc = data.fc;
                        }
                        if (isHost) {
                            dataConnections.forEach(function(c) {
                                if (c.peer !== data.peerId && c.open) {
                                    var rp = remotePlayers.get(c.peer);
                                    try {
                                        c.send(JSON.stringify({
                                            type: 'hello',
                                            peerId: c.peer,
                                            level: rp ? rp.level : 1,
                                            plate: rp ? rp.plate : '',
                                            color: rp ? rp.color : undefined
                                        }));
                                    } catch (e) {}
                                }
                            });
                            relayToOthers({ type: 'hello', peerId: data.peerId, level: data.level, plate: data.plate, color: data.color }, fromConn);
                        }
                        break;
                    case 'state':
                        if (typeof data.peerId !== 'string' || data.peerId.length > 64) return;
                        if (!remotePlayers.has(data.peerId)) return;
                        if (!sanitizeStateMsg(data)) return;
                        var p = remotePlayers.get(data.peerId);
                        if (!rateLimitOk(p)) return;
                        if (!movementOk(p, data)) return;
                        p.x = data.x; p.z = data.z; p.angle = data.angle;
                        p.y = groundH(data.x, data.z);
                        if (data.level) {
                            p.level = data.level;
                            p.carConfig = getCarByLevel(Math.min(15, data.level), 0);
                        }
                        if (data.plate !== undefined) p.plate = data.plate;
                        if (data.color !== undefined) p.color = data.color;
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        break;
                    case 'leave':
                        if (typeof data.peerId !== 'string') return;
                        removeRemotePlayer(data.peerId);
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        break;
                    case 'eliminated':
                        if (typeof data.peerId !== 'string') return;
                        if (remotePlayers.has(data.peerId)) remotePlayers.get(data.peerId).alive = false;
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        break;
                    case 'chat':
                        if (typeof data.text !== 'string' || typeof data.name !== 'string') break;
                        if (data.text.length > 160 || data.name.length > 24) break;
                        chatLine(String(data.name).slice(0, 16), String(data.text).slice(0, 120));
                        chatPing();
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        break;
                    case 'duel':
                        if (data.to && data.to !== getFriendCode()) break;
                        if (typeof data.x !== 'number' || typeof data.z !== 'number') break;
                        if (duel.active) break;
                        beginDuel(data.x, data.z, data.name || '对手');
                        logOnline('⚔️ 收到单挑邀请，比拼开始！');
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        break;
                    case 'fr-req':
                        /* 好友动作申请：单挑 / 对拼（定向给 to 指定的 ID） */
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        if (typeof data.from === 'string') updateFriendNick(data.from, data.name);
                        if (data.to && data.to !== getFriendCode()) break;
                        if (data.action === 'duel') {
                            if (duel.active) { showMsg('单挑进行中，无法应战', 2500); break; }
                            if (typeof data.x !== 'number' || typeof data.z !== 'number') break;
                            /* 用与发起方相同的对称算法算出双方起点 */
                            var _fdx = wrapDelta(data.x - player.x), _fdz = wrapDelta(data.z - player.z);
                            var _fmx = player.x + _fdx * 0.5, _fmz = player.z + _fdz * 0.5;
                            var _fba = Math.atan2(_fdx, _fdz);
                            var _fsd = Math.random() < 0.5 ? 1 : -1;
                            var _ftx = _fmx + Math.sin(_fba + _fsd * Math.PI / 2) * 420;
                            var _ftz = _fmz + Math.cos(_fba + _fsd * Math.PI / 2) * 420;
                            broadcastToPeers({ type: 'duel', x: _ftx, z: _ftz, to: data.from, name: data.name || '好友' });
                            beginDuel(_ftx, _ftz, data.name || '好友');
                            showMsg('⚔️ 应战！与 ' + (data.name || '好友') + ' 的1v1 单挑', 2800);
                        } else if (data.action === 'ta-time' || data.action === 'ta-drift') {
                            frStartTA(data.action === 'ta-time' ? 'time' : 'drift', data.from);
                            showMsg('⚔️ ' + (data.name || '好友') + ' 发起' +
                                (data.action === 'ta-time' ? '圈速' : '漂移') + '对拼！', 3200);
                        }
                        break;
                    case 'fr-res':
                        /* 对拼成绩回传 */
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        if (data.to && data.to !== getFriendCode()) break;
                        if (typeof data.from === 'string') updateFriendNick(data.from, data.name);
                        frTARes = (typeof data.t === 'number') ? data.t : null;
                        if (frTA && frTA.done) frCompareTA();
                        else showMsg('对手已完赛：' + (frTARes !== null ? frTARes.toFixed(1) + 's' : '未完成') +
                            ' —— 等你冲线！', 3600);
                        break;
                    case 'duelState':
                        if (duel.active && typeof data.prog === 'number' && !duel.finished) {
                            duel.oppProg = Math.max(0, Math.min(100, data.prog));
                        }
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        break;
                    case 'duelEnd':
                        if (duel.active && !duel.finished) endDuelLocal(false, data.name || '对手');
                        if (isHost && fromConn) relayToOthers(data, fromConn);
                        break;
                    case 'start':
                        if (isHost || typeof data.mode !== 'string') break;
                        var smode = data.mode === 'freeroam' ? 'freeroam' : 'eliminator';
                        stopLobbyScan();
                        if (!(gameActive && gameMode === smode)) startGame(smode, !!data.ranked);
                        onlineModal.classList.remove('open');
                        logOnline('主机已开局: ' + (smode === 'freeroam' ? '自由驾驶' : '淘汰之王'));
                        break;
                }
            }

            function setupConnection(conn) {
                /* 好友在线探测：立即应答 pong 并断开，不注册为玩家 */
                if (conn.metadata && conn.metadata.probe) {
                    conn.on('open', function() {
                        try { conn.send(JSON.stringify({ type: 'pong' })); } catch (e) {}
                        setTimeout(function() { try { conn.close(); } catch (e) {} }, 120);
                    });
                    conn.on('data', function() {});
                    conn.on('error', function() {});
                    conn.on('close', function() {});
                    return;
                }
                conn.on('open', function() {
                    onlineConnected = true;
                    updateOnlineUI();
                    try {
                        conn.send(JSON.stringify({
                            type: 'hello',
                            peerId: myPeerId,
                            level: player.level,
                            plate: SET.plate,
                            color: player.customColor || player.color,
                            fc: getFriendCode()
                        }));
                    } catch (e) {}
                    if (isHost) dataConnections.push(conn);
                    if (isHost && gameActive) {
                        try { conn.send(JSON.stringify({ type: 'start', mode: gameMode, ranked: !!rankedMatch })); } catch (e) {}
                    }
                    /* 通过好友面板进入的房间：连接建立后补发待处理的单挑/对拼申请 */
                    if (!isHost && frPending) {
                        var _fp = frPending;
                        setTimeout(function() {
                            if (frPending === _fp) frDoAction(_fp.action, _fp.code, _fp.nick);
                        }, 700);
                    }
                });
                conn.on('data', function(data) {
                    var msg;
                    try { msg = typeof data === 'string' ? JSON.parse(data) : data; } catch (e) { return; }
                    handlePeerMessage(msg, conn);
                });
                conn.on('close', function() {
                    removeRemotePlayer(conn.peer);
                    if (isHost) {
                        dataConnections = dataConnections.filter(function(c) { return c !== conn; });
                    }
                    if (!isHost && conn === hostConnection) {
                        hostConnection = null;
                        onlineConnected = false;
                        updateOnlineUI();
                    }
                });
                conn.on('error', function() {});
            }

            var ICE_SERVERS = [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' },
                { urls: 'stun:stun.cloudflare.com:3478' },
                {
                    urls: 'turn:openrelay.metered.ca:80',
                    username: 'openrelayproject',
                    credential: 'openrelayproject'
                },
                {
                    urls: 'turn:openrelay.metered.ca:443',
                    username: 'openrelayproject',
                    credential: 'openrelayproject'
                }
            ];
            var PEER_OPTS = { config: { iceServers: ICE_SERVERS } };

            function createRoom() {
                if (typeof Peer === 'undefined') {
                    logOnline('联机库加载失败，请刷新页面');
                    return;
                }
                if (peer) { try { peer.destroy(); } catch (e) {} }
                /* 房间号优先用输入框（默认 = 自己的好友 ID，好友搜这个号即可加入） */
                var _ridIn = String((document.getElementById('room-id-input') || {}).value || '')
                    .trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
                myRoomId = _ridIn || getFriendCode() || generateRoomId();
                isHost = true;
                myPeerId = 'forza-host-' + myRoomId;

                logOnline('创建房间: ' + myRoomId);
                peer = new Peer(myPeerId, PEER_OPTS);

                peer.on('open', function() {
                    onlineConnected = true;
                    updateOnlineUI();
                    logOnline('✅ 房间已就绪: ' + myRoomId);
                bindLobbySlot(1);
                });

                peer.on('connection', function(conn) {
                    setupConnection(conn);
                });

                peer.on('error', function(err) {
                    logOnline('Peer错误: ' + err.type + (err.type === 'unavailable-id' ? '（房间号冲突，点创建重试）' : ''));
                });
            }

            function joinRoom(roomId) {
                if (typeof Peer === 'undefined') {
                    logOnline('联机库加载失败，请刷新页面');
                    return;
                }
                if (peer) { try { peer.destroy(); } catch (e) {} }
                myRoomId = roomId;
                isHost = false;
                myPeerId = 'forza-client-' + Math.random().toString(36).substr(2, 9);

                logOnline('尝试加入房间: ' + roomId);
                peer = new Peer(myPeerId, PEER_OPTS);

                peer.on('open', function() {
                    logOnline('正在连接主机...');
                    var hostPeerId = 'forza-host-' + roomId;
                    var conn = peer.connect(hostPeerId, { reliable: true });
                    hostConnection = conn;
                    setupConnection(conn);

                    setTimeout(function() {
                        if (!onlineConnected) {
                            logOnline('连接超时');
                        }
                    }, 8000);
                });

                peer.on('error', function(err) {
                    logOnline('Peer错误: ' + err.type +
                        (err.type === 'peer-unavailable' ? '（房间不存在或房主离线）' : ''));
                    onlineConnected = false;
                    updateOnlineUI();
                });
            }

            function leaveRoom() {
                if (peer) {
                    try {
                        broadcastToPeers({ type: 'leave', peerId: myPeerId });
                        peer.destroy();
                    } catch (e) {}
                    peer = null;
                }
                if (lobbyPeer) { try { lobbyPeer.destroy(); } catch (e) {} lobbyPeer = null; }
                stopLobbyScan();
                remotePlayers.forEach(function(p, id) { removeRemotePlayer(id); });
                dataConnections = [];
                hostConnection = null;
                onlineConnected = false;
                myRoomId = '';
                duel.active = false;
                duel.finished = false;
                var _dbar = document.getElementById('h2h-bar');
                if (_dbar) _dbar.classList.remove('active');
                updateOnlineUI();
            }

            var lastNetSync = 0;
            function netSyncState() {
                if (!onlineConnected) return;
                var now = performance.now();
                if (now - lastNetSync < 120) return;
                lastNetSync = now;
                broadcastToPeers({
                    type: 'state',
                    peerId: myPeerId,
                    x: player.x, z: player.z,
                    angle: player.angle,
                    level: player.level,
                    plate: SET.plate,
                    color: player.customColor || player.color
                });
            }

            function netSyncLevel() {
                if (!onlineConnected) return;
                broadcastToPeers({
                    type: 'state',
                    peerId: myPeerId,
                    x: player.x, z: player.z,
                    angle: player.angle,
                    level: player.level
                });
            }

            var duel = { active: false, finished: false, tx: 0, tz: 0, startDist: 1, oppProg: 0, oppName: '' };
            var lastDuelSync = 0;

            function beginDuel(tx, tz, oppName) {
                duel.active = true;
                duel.finished = false;
                duel.tx = tx;
                duel.tz = tz;
                duel.oppName = oppName || '对手';
                duel.oppProg = 0;
                var ddx = wrapDelta(tx - player.x), ddz = wrapDelta(tz - player.z);
                duel.startDist = Math.max(1, Math.sqrt(ddx * ddx + ddz * ddz));
                var bar = document.getElementById('h2h-bar');
                if (bar) {
                    bar.classList.add('active');
                    document.getElementById('h2h-opp-name').textContent = duel.oppName;
                    document.getElementById('h2h-player-fill').style.width = '0%';
                    document.getElementById('h2h-opp-fill').style.width = '0%';
                    document.getElementById('h2h-player-dist').textContent = Math.round(duel.startDist) + 'm';
                    document.getElementById('h2h-opp-dist').textContent = Math.round(duel.startDist) + 'm';
                }
                showMsg('⚔️ 单挑开始！先到终点者胜', 2500);
                playSfx('go', 0.8);
                onlineModal.classList.remove('open');
            }

            function endDuelLocal(win, oppFirst) {
                duel.active = false;
                duel.finished = true;
                var bar = document.getElementById('h2h-bar');
                if (bar) bar.classList.remove('active');
                if (win) {
                    var rwD = 300 * crMul();
                    career.credits += rwD;
                    addCareerXp(20);
                    saveCareer();
                    showMsg('🏆 单挑获胜！+' + rwD + ' 地平线点数' + (rwD > 300 ? '（周末双倍）' : ''), 4000);
                    playSfx('victory', 0.9);
                    broadcastToPeers({ type: 'duelEnd', peerId: myPeerId, name: player.plate || '对手' });
                } else {
                    showMsg('💔 单挑落败：' + (oppFirst || '对手') + ' 先到达终点', 4000);
                    playSfx('defeat', 0.8);
                }
            }

            function updateDuel(dt) {
                if (!duel.active || duel.finished || !onlineConnected) return;
                var ddx = wrapDelta(duel.tx - player.x), ddz = wrapDelta(duel.tz - player.z);
                var d = Math.sqrt(ddx * ddx + ddz * ddz);
                var prog = Math.max(0, Math.min(100, (1 - d / duel.startDist) * 100));
                var pf = document.getElementById('h2h-player-fill');
                var of = document.getElementById('h2h-opp-fill');
                var pd = document.getElementById('h2h-player-dist');
                var od = document.getElementById('h2h-opp-dist');
                if (pf) pf.style.width = prog.toFixed(1) + '%';
                if (of) of.style.width = duel.oppProg.toFixed(1) + '%';
                if (pd) pd.textContent = Math.round(d) + 'm';
                if (od) od.textContent = Math.round(Math.max(0, (1 - duel.oppProg / 100) * duel.startDist)) + 'm';
                var now = performance.now();
                if (now - lastDuelSync > 500) {
                    lastDuelSync = now;
                    broadcastToPeers({ type: 'duelState', peerId: myPeerId, prog: prog });
                }
                if (d < 65) endDuelLocal(true);
            }

            document.getElementById('duel-btn').addEventListener('click', function() {
                if (!onlineConnected || remotePlayers.size < 1) {
                    logOnline('单挑需要至少 1 名对手加入房间');
                    return;
                }
                var rp = null;
                remotePlayers.forEach(function(v) { if (!rp) rp = v; });
                if (!rp) return;
                var mdx = wrapDelta(rp.x - player.x), mdz = wrapDelta(rp.z - player.z);
                var midx = player.x + mdx * 0.5, midz = player.z + mdz * 0.5;
                var baseAng = Math.atan2(mdx, mdz);
                var side = Math.random() < 0.5 ? 1 : -1;
                var tx = midx + Math.sin(baseAng + side * Math.PI / 2) * 420;
                var tz = midz + Math.cos(baseAng + side * Math.PI / 2) * 420;
                broadcastToPeers({ type: 'duel', peerId: myPeerId, x: tx, z: tz, name: player.plate || '我' });
                beginDuel(tx, tz, rp.plate || rp.name || '对手');
                logOnline('⚔️ 已发出单挑，先到终点者胜');
            });

            var LOBBY_SLOTS = 12;
            var lobbyPeer = null;
            var scanPeer = null;
            var scanTimer = 0, scanLeft = 0;
            var foundRooms = {};

            function lobbyRoomInfo() {
                return { id: myRoomId, mode: gameMode, players: remotePlayers.size + 1 };
            }
            function bindLobbySlot(n) {
                if (n > LOBBY_SLOTS) { logOnline('大厅繁忙，本房间可用房间号手动加入'); return; }
                var lp;
                try { lp = new Peer('forza-lobby-' + n, PEER_OPTS); } catch (e) { return; }
                var bound = false;
                lp.on('open', function() {
                    bound = true;
                    lobbyPeer = lp;
                    logOnline('已登记大厅槽位 ' + n + '，可被自动寻找');
                    lp.on('connection', function(conn) {
                        conn.on('open', function() {
                            try { conn.send(JSON.stringify({ type: 'lobby-rooms', rooms: [lobbyRoomInfo()] })); } catch (e) {}
                        });
                        conn.on('data', function() {});
                        conn.on('error', function() {});
                        conn.on('close', function() {});
                    });
                });
                lp.on('error', function(err) {
                    if (bound) return;
                    try { lp.destroy(); } catch (e) {}
                    if (err.type === 'unavailable-id') bindLobbySlot(n + 1);
                    else logOnline('大厅登记失败: ' + err.type);
                });
            }
            function stopLobbyScan() {
                if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
                if (scanPeer) { try { scanPeer.destroy(); } catch (e) {} scanPeer = null; }
                scanLeft = 0;
            }
            function renderRoomList() {
                var el = document.getElementById('room-list');
                if (!el) return;
                var now = Date.now(), ids = Object.keys(foundRooms), html = '', n = 0;
                for (var i2 = 0; i2 < ids.length; i2++) {
                    var r = foundRooms[ids[i2]];
                    if (!r || now - (r.at || 0) > 15000) { delete foundRooms[ids[i2]]; continue; }
                    html += '<div class="room-item" data-rid="' + r.id + '"><b>' + r.id + '</b><span>' +
                        (r.mode === 'freeroam' ? '自由驾驶' : '淘汰之王') + ' · ' + r.players + '人</span></div>';
                    n++;
                }
                el.classList.add('show');
                if (!n) { el.innerHTML = '<div class="room-empty">未发现房间，每 6 秒自动刷新…</div>'; return; }
                el.innerHTML = html;
                var items = el.querySelectorAll('.room-item');
                for (var j2 = 0; j2 < items.length; j2++) {
                    items[j2].addEventListener('click', function() {
                        var rid = this.getAttribute('data-rid');
                        stopLobbyScan();
                        leaveRoom();
                        setTimeout(function() { joinRoom(rid); }, 100);
                    });
                }
            }
            function autoFindRooms() {
                if (typeof Peer === 'undefined') { logOnline('联机库加载失败，请刷新页面'); return; }
                stopLobbyScan();
                renderRoomList();
                scanPeer = new Peer('forza-scan-' + Math.random().toString(36).substr(2, 8), PEER_OPTS);
                scanPeer.on('open', function() {
                    logOnline('自动寻找房间：扫描大厅 ' + LOBBY_SLOTS + ' 个槽位…');
                    scanLeft = LOBBY_SLOTS;
                    for (var n2 = 1; n2 <= LOBBY_SLOTS; n2++) probeLobbySlot(n2);
                });
                scanPeer.on('error', function(err) {
                    logOnline('扫描失败: ' + err.type);
                    stopLobbyScan();
                });
            }
            function probeLobbySlot(n) {
                var gp = scanPeer;
                if (!gp) { scanLeft = 0; return; }
                var settled = false, conn = null, timer = 0;
                function done() {
                    if (settled || gp !== scanPeer) return;
                    settled = true;
                    if (timer) clearTimeout(timer);
                    try { if (conn) conn.close(); } catch (e) {}
                    scanLeft--;
                    if (scanLeft <= 0 && scanPeer) {
                        renderRoomList();
                        scanTimer = setTimeout(autoFindRooms, 6000);
                    }
                }
                try { conn = scanPeer.connect('forza-lobby-' + n, { reliable: true }); }
                catch (e) { done(); return; }
                conn.on('data', function(d) {
                    var m;
                    try { m = typeof d === 'string' ? JSON.parse(d) : d; } catch (e) { return; }
                    if (!m || m.type !== 'lobby-rooms' || !m.rooms || !m.rooms.length) return;
                    var rid = String(m.rooms[0].id || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 12).toUpperCase();
                    if (rid && rid !== myRoomId) {
                        var isNew = !foundRooms[rid];
                        foundRooms[rid] = {
                            id: rid,
                            mode: m.rooms[0].mode === 'freeroam' ? 'freeroam' : 'eliminator',
                            players: Math.min(12, Math.max(1, +m.rooms[0].players || 1)),
                            at: Date.now()
                        };
                        if (isNew) logOnline('发现房间 ' + rid + '（' + (foundRooms[rid].mode === 'freeroam' ? '自由驾驶' : '淘汰之王') + '）');
                    } else if (foundRooms[rid]) {
                        foundRooms[rid].at = Date.now();
                    }
                    done();
                });
                conn.on('error', done);
                conn.on('close', done);
                timer = setTimeout(done, 3000);
            }

            var _omBtns = document.querySelectorAll('#online-mode-row .online-btn-primary');
            for (var _omi = 0; _omi < _omBtns.length; _omi++) {
                _omBtns[_omi].addEventListener('click', function() {
                    if (!onlineConnected || !isHost) return;
                    var mode = this.getAttribute('data-mode') === 'freeroam' ? 'freeroam' : 'eliminator';
                    broadcastToPeers({ type: 'start', mode: mode, ranked: false });
                    logOnline('开始游戏: ' + (mode === 'freeroam' ? '自由驾驶' : '淘汰之王'));
                    onlineModal.classList.remove('open');
                    startGame(mode);
                    playSfx('ui', 0.5);
                });
            }
            document.getElementById('auto-find-btn').addEventListener('click', function() {
                foundRooms = {};
                autoFindRooms();
                playSfx('ui', 0.5);
            });

            document.getElementById('create-room-btn').addEventListener('click', function() {
                leaveRoom();
                setTimeout(createRoom, 100);
            });

            document.getElementById('join-room-btn').addEventListener('click', function() {
                var rid = roomIdInput.value.trim().toUpperCase();
                if (!rid) { logOnline('请输入房间号'); return; }
                leaveRoom();
                setTimeout(function() { joinRoom(rid); }, 100);
            });

            document.getElementById('online-close-btn').addEventListener('click', function() {
                onlineModal.classList.remove('open');
                stopLobbyScan();
            });

            function chatName() {
                var n = SET.plate || '玩家';
                return String(n).slice(0, 12);
            }
            function chatLine(name, text, cls) {
                var log = document.getElementById('chat-log');
                if (!log) return;
                var d = document.createElement('div');
                d.className = 'cm' + (cls ? ' ' + cls : '');
                var b = document.createElement('b');
                b.textContent = name + '：';
                d.appendChild(b);
                d.appendChild(document.createTextNode(text));
                log.appendChild(d);
                while (log.children.length > 60) log.removeChild(log.firstChild);
                log.scrollTop = log.scrollHeight;
            }
            function chatSys(text) {
                var log = document.getElementById('chat-log');
                if (!log) return;
                var d = document.createElement('div');
                d.className = 'cm sys';
                d.textContent = text;
                log.appendChild(d);
                while (log.children.length > 60) log.removeChild(log.firstChild);
                log.scrollTop = log.scrollHeight;
            }
            function chatPing() {
                var panel = document.getElementById('chat-panel');
                var btn = document.getElementById('chat-btn');
                if (panel && panel.classList.contains('open')) return;
                if (btn) btn.classList.add('has-new');
            }
            function chatSend() {
                var inp = document.getElementById('chat-input');
                if (!inp) return;
                var txt = String(inp.value).replace(/\s+/g, ' ').trim().slice(0, 120);
                if (!txt) return;
                inp.value = '';
                chatLine(chatName(), txt, 'self');
                if (onlineConnected) {
                    broadcastToPeers({ type: 'chat', peerId: myPeerId, name: chatName(), text: txt });
                } else {
                    chatSys('未联机 · 消息仅自己可见');
                }
            }
            (function bindChat() {
                var btn = document.getElementById('chat-btn');
                var panel = document.getElementById('chat-panel');
                var inp = document.getElementById('chat-input');
                var send = document.getElementById('chat-send');
                if (!btn || !panel || !inp) return;
                btn.addEventListener('click', function() {
                    var open = panel.classList.toggle('open');
                    btn.classList.remove('has-new');
                    if (open) {
                        if (!onlineConnected) chatSys('未联机 · 创建/加入房间后可与房间内玩家聊天');
                        setTimeout(function() { inp.focus(); }, 30);
                    }
                });
                inp.addEventListener('keydown', function(e) {
                    e.stopPropagation();
                    if (e.key === 'Enter') { e.preventDefault(); chatSend(); }
                    else if (e.key === 'Escape') { panel.classList.remove('open'); inp.blur(); }
                });
                if (send) send.addEventListener('click', chatSend);
            })();

            window.addEventListener('beforeunload', function() {
                if (peer) {
                    try {
                        broadcastToPeers({ type: 'leave', peerId: myPeerId });
                        peer.destroy();
                    } catch (e) {}
                }
            });

            var SIM = (function () {
                'use strict';

                var TIRE = {
                    peakSlipLong: 0.12,
                    peakSlipLat: 0.16,
                    falloffLong: 2.1,
                    falloffLat: 1.6
                };

                function slipCurve(slip, peak, falloff) {
                    var s = Math.abs(slip) / peak;
                    if (s < 1) return Math.sin(s * Math.PI * 0.5);
                    return Math.max(0.35, Math.exp(-(s - 1) * falloff * 0.55));
                }

                function driveEfficiency(demand, supply) {
                    var slip = Math.max(0, demand / Math.max(0.2, supply) - 1);
                    if (slip <= 0.001) return 1;
                    return Math.max(0.86, Math.exp(-slip * TIRE.falloffLong * 0.62));
                }

                function lateralAuth(driftAmount) {
                    var slipAngle = Math.abs(driftAmount) * 0.5;
                    if (slipAngle <= TIRE.peakSlipLat) return 1;
                    var over = (slipAngle - TIRE.peakSlipLat) / TIRE.peakSlipLat;
                    return Math.max(0.86, Math.exp(-over * 0.42));
                }

                function smokeIntensity(driftAmount, speedNorm) {
                    if (driftAmount < 0.25) return 0;
                    var slide = Math.min(1, (driftAmount - 0.25) * 1.6);
                    var v = Math.max(0, Math.min(1, speedNorm));
                    return slide * (0.55 + 0.45 * v);
                }

                var SUSP = { stiff: 52, damp: 12.5 };

                function suspensionStep(dt, st, pitchTarget, rollTarget) {
                    var ap = (pitchTarget - st.pitch) * SUSP.stiff - st.pitchVel * SUSP.damp;
                    st.pitchVel += ap * dt;
                    st.pitch += st.pitchVel * dt;
                    var ar = (rollTarget - st.roll) * SUSP.stiff - st.rollVel * SUSP.damp;
                    st.rollVel += ar * dt;
                    st.roll += st.rollVel * dt;
                    return st;
                }

                function suspensionKick(st, pitchImpulse, rollImpulse) {
                    st.pitchVel += pitchImpulse;
                    st.rollVel += rollImpulse;
                }

                function suspensionRelax(dt, st) {
                    st.pitchVel *= Math.exp(-3.2 * dt);
                    st.rollVel *= Math.exp(-3.2 * dt);
                    st.pitch *= Math.exp(-2.4 * dt);
                    st.roll *= Math.exp(-2.4 * dt);
                }

                var AERO = { dragK: 0.00042, downforceMax: 0.12 };

                function dragDecel(speed) {
                    var v = Math.abs(speed);
                    return AERO.dragK * v * v * (speed >= 0 ? 1 : -1);
                }

                function downforce(speed) {
                    var v = Math.min(1, Math.abs(speed) / 260);
                    return AERO.downforceMax * v * v;
                }

                function steerFilter(dt, current, target, speed, returnRate) {
                    var vN = Math.min(1, Math.abs(speed) / 130);
                    var base = target === 0 ? 9 : 7.2 - 2.4 * vN;
                    var rate = base * Math.max(0.25, returnRate || 1);
                    var next = current + (target - current) * Math.min(1, dt * rate);
                    if (target === 0 && Math.abs(next) < 0.02) next = 0;
                    return next;
                }

                return {
                    TIRE: TIRE, SUSP: SUSP, AERO: AERO,
                    slipCurve: slipCurve,
                    driveEfficiency: driveEfficiency,
                    lateralAuth: lateralAuth,
                    smokeIntensity: smokeIntensity,
                    suspensionStep: suspensionStep,
                    suspensionKick: suspensionKick,
                    suspensionRelax: suspensionRelax,
                    dragDecel: dragDecel,
                    downforce: downforce,
                    steerFilter: steerFilter
                };
            })();

            var treeGridMap = null;
            var TREE_GRID_CELL = 16;
            function buildTreeGrid() {
                treeGridMap = {};
                for (var i = 0; i < trees.length; i++) {
                    var t = trees[i];
                    if (t.breakable === undefined) t.breakable = ((i * 2654435761) >>> 0) % 1000 < 450;
                    var k = Math.floor(t.x / TREE_GRID_CELL) + '|' + Math.floor(t.z / TREE_GRID_CELL);
                    if (!treeGridMap[k]) treeGridMap[k] = [];
                    treeGridMap[k].push(t);
                }
            }
            var lastHitTree = null;
            var lastHitRail = null;          // 本次碰撞命中的高速护栏段（可撞断）
            var treesFalling = [];
            var _treeDummy = null;
            function checkCollision(x, z) {
                lastHitTree = null;
                lastHitRail = null;
                var cx = Math.floor(x / TREE_GRID_CELL), cz = Math.floor(z / TREE_GRID_CELL);
                for (var gx = cx - 1; gx <= cx + 1; gx++) {
                    for (var gz = cz - 1; gz <= cz + 1; gz++) {
                        var arr = treeGridMap ? treeGridMap[gx + '|' + gz] : null;
                        if (!arr) continue;
                        for (var a = 0; a < arr.length; a++) {
                            var t = arr[a];
                            if (t.broken) continue;
                            var dx = x - t.x;
                            var dz = z - t.z;
                            if (dx * dx + dz * dz < 7.4) { lastHitTree = t; return true; }
                        }
                    }
                }
                for (var j = 0; j < buildings.length; j++) {
                    var b = buildings[j];
                    var bdx = x - b.x;
                    var bdz = z - b.z;
                    if (bdx * bdx + bdz * bdz > 3600) continue;
                    var bro = b.rot || 0;
                    if (bro) {
                        var bc = Math.cos(-bro), bs = Math.sin(-bro);
                        var rlx = bdx * bc - bdz * bs;
                        var rlz = bdx * bs + bdz * bc;
                        if (Math.abs(rlx) < b.w / 2 + 2.4 && Math.abs(rlz) < b.d / 2 + 2.4) return true;
                    } else if (Math.abs(bdx) < b.w / 2 + 2.4 && Math.abs(bdz) < b.d / 2 + 2.4) return true;
                }
                /* 前院绿篱：矮墙一样的庭院边界，撞上去会挡住车 */
                for (var yb = 0; yb < yardBlocks.length; yb++) {
                    var yblk = yardBlocks[yb];
                    var ydx = x - yblk.x, ydz = z - yblk.z;
                    if (ydx * ydx + ydz * ydz > 100) continue;
                    var yro = yblk.rot || 0;
                    var yc = Math.cos(-yro), ys = Math.sin(-yro);
                    var ylx = ydx * yc - ydz * ys;
                    var ylz = ydx * ys + ydz * yc;
                    if (Math.abs(ylx) < yblk.w / 2 + 1.6 && Math.abs(ylz) < yblk.d / 2 + 1.6) return true;
                }
                /* 高速护栏：空间哈希查段，点到线段距离 < 1.8m 即撞上。
                   撞断还是被挡住由 updatePlayerMovement 里的速度判定 */
                if (railGridMap) {
                    var rgx = Math.floor(x / RAIL_CELL), rgz = Math.floor(z / RAIL_CELL);
                    for (var ggx = rgx - 1; ggx <= rgx + 1; ggx++) {
                        for (var ggz = rgz - 1; ggz <= rgz + 1; ggz++) {
                            var rarr = railGridMap[ggx + '|' + ggz];
                            if (!rarr) continue;
                            for (var ra = 0; ra < rarr.length; ra++) {
                                var rsg = guardSegs[rarr[ra]];
                                if (!rsg || rsg.broken) continue;
                                var rdx = rsg.x2 - rsg.x1, rdz = rsg.z2 - rsg.z1;
                                var rl2 = rdx * rdx + rdz * rdz;
                                var rtt = rl2 > 0 ? ((x - rsg.x1) * rdx + (z - rsg.z1) * rdz) / rl2 : 0;
                                if (rtt < 0) rtt = 0; else if (rtt > 1) rtt = 1;
                                var rpx = rsg.x1 + rdx * rtt - x, rpz = rsg.z1 + rdz * rtt - z;
                                if (rpx * rpx + rpz * rpz < 3.24) { lastHitRail = rsg; return true; }
                            }
                        }
                    }
                }
                return false;
            }

            function checkSweep(x0, z0, x1, z1) {
                var dx = x1 - x0, dz = z1 - z0;
                var dist = Math.sqrt(dx * dx + dz * dz);
                var steps = dist > 1 ? Math.ceil(dist / 1.0) : 1;
                if (steps > 64) steps = 64;
                for (var i = 1; i <= steps; i++) {
                    var t = i / steps;
                    if (checkCollision(x0 + dx * t, z0 + dz * t)) return true;
                }
                return false;
            }

            function bodyLiftY(x, z, fx, fz, base) {
                var nH = groundH(x + fx * 2.2, z + fz * 2.2);
                var bH = groundH(x - fx * 2.2, z - fz * 2.2);
                var lH = groundH(x - fz * 1.1, z + fx * 1.1);
                var rH = groundH(x + fz * 1.1, z - fx * 1.1);
                var m = base > nH ? base : nH;
                if (bH > m) m = bH;
                if (lH > m) m = lH;
                if (rH > m) m = rH;
                return m - 0.26;
            }

            function updatePlayerMovement(dt) {
                if (!player.alive) return;

                var terrainInfo = getTerrainInfo(player.x, player.z);
                player.currentTerrain = getTerrainType(player.x, player.z);
                var _bioName = getBiomeName(player.x, player.z);
                elTerrainVal.textContent = _bioName || terrainInfo.name;

                if (player.currentTerrain === 'water' && player.prevTerrain !== 'water') {
                    var splashPow = Math.min(1.6, 0.35 + Math.abs(player.speed) / 45);
                    for (var sw = 0; sw < 3; sw++) {
                        spawnParticles(
                            player.x + (Math.random() - 0.5) * 4,
                            player.z + (Math.random() - 0.5) * 4,
                            player.y, 'water', splashPow, 'splash');
                    }
                    addShake(0.3 + splashPow * 0.35);
                    if (Math.abs(player.speed) > 25) showMsg('💦 冲进河流！', 900);
                }
                if (player.currentTerrain === 'water' && Math.abs(player.speed) > 14 && Math.random() < 0.55) {
                    spawnParticles(player.x, player.z, player.y, 'water',
                        Math.min(1.2, Math.abs(player.speed) / 60), 'splash');
                }
                player.prevTerrain = player.currentTerrain;

                var speedMul = terrainInfo.speedMul;
                var accMul = terrainInfo.accMul;
                var steerMul = terrainInfo.steerMul;
                var friction = terrainInfo.friction;

                var fx = Math.sin(player.angle);
                var fz = Math.cos(player.angle);

                var h = groundH(player.x, player.z);
                var hAhead1 = groundH(player.x + fx * 5, player.z + fz * 5);
                var hAhead2 = groundH(player.x + fx * 10, player.z + fz * 10);
                var hAhead3 = groundH(player.x + fx * 15, player.z + fz * 15);

                var slopeAhead = (hAhead1 + hAhead2 + hAhead3) / 3 - h;
                slopeAhead /= 10;
                var slopeNow = (hAhead1 - h) / 5;

                player.precheckSlope = slopeAhead;
                if (slopeAhead > 0.25 && player.speed > 50) {
                    if (!player.precheckWarning) {
                        player.precheckWarning = true;
                        showMsg('⚠️ 前方陡坡！', 1000);
                    }
                } else {
                    player.precheckWarning = false;
                }

                var groundY = h;

                if (player.airborne) {
                    player.vy -= player.gravity * dt;
                    player.y += player.vy * dt;
                    player.airborneTime += dt;

                    if (player.y <= groundY) {
                        var impactVel = Math.abs(player.vy);
                        player.y = Math.max(groundY, bodyLiftY(player.x, player.z, fx, fz, groundY));
                        player.airborne = false;

                        if (impactVel > 5) {
                            player.suspension = Math.min(1, impactVel / 20);
                            player.suspensionVel = impactVel;
                            if (player.simSusp) {
                                SIM.suspensionKick(player.simSusp,
                                    -Math.min(0.35, impactVel * 0.03),
                                    (Math.random() - 0.5) * Math.min(0.2, impactVel * 0.02));
                            }
                            player.speed *= Math.max(0.5, 1 - impactVel * 0.02);
                            spawnParticles(player.x, player.z, groundY, player.currentTerrain, Math.min(1, impactVel / 15));
                        }
                        player.vy = 0;
                        player.airborneTime = 0;
                    }
                } else {
                    if (player.suspension > 0) {
                        player.suspension -= dt * 3;
                        if (player.suspension < 0) player.suspension = 0;
                    }

                    var steerTarget = (keys.left ? 1 : 0) - (keys.right ? 1 : 0);
                    player.steerInput = SIM.steerFilter(dt, player.steerInput, steerTarget, Math.abs(player.speed), SET.steerReturn);

                    var speedAbs0 = Math.abs(player.speed);

                    var wantDrift = false;
                    if (keys.handbrake && speedAbs0 > 40 && Math.abs(player.steerInput) > 0.12) wantDrift = true;
                    else if (speedAbs0 > 55 && Math.abs(player.steerInput) > 0.55 && friction > 0.032) wantDrift = true;
                    else if (keys.brake && speedAbs0 > 65 && Math.abs(player.steerInput) > 0.4) wantDrift = true;
                    var driftTarget = wantDrift ? 1 : 0;
                    player.drift += (driftTarget - player.drift) * Math.min(1, dt * (driftTarget ? 7 : 3.5));
                    if (player.drift < 0.02) player.drift = 0;
                    if (player.drift > 0.35) player.driftWasOn = true;

                    if (player.drift > 0.3 && speedAbs0 > 30) {
                        player.driftScore += speedAbs0 * player.drift * dt * 0.55;
                        var dEl = document.getElementById('drift-chip');
                        if (dEl) {
                            dEl.classList.add('on');
                            dEl.querySelector('b').textContent = Math.round(player.driftScore);
                        }
                    } else if (player.driftWasOn && player.drift <= 0.05) {
                        var pts = Math.round(player.driftScore);
                        player.driftWasOn = false;
                        player.driftScore = 0;
                        var dEl2 = document.getElementById('drift-chip');
                        if (dEl2) dEl2.classList.remove('on');
                        if (pts >= 25) {
                            var ptsW = pts * crMul();
                            career.credits += ptsW;
                            addCareerXp(Math.min(40, Math.floor(pts / 25)));
                            saveCareer();
                            showMsg('🔥 漂移 +' + ptsW + ' 地平线点数' + (ptsW > pts ? '（周末双倍）' : ''), 1600);
                        }
                    }

                    if (keys.accel) {
                        if (player.speed < -0.5) {
                            player.speed += 2.4 * dt * 60;
                            if (player.speed > 0) player.speed = 0;
                        } else {
                            var upMax = player.maxSpeed * speedMul;
                            var tRatio = Math.min(1, Math.max(0, player.speed / Math.max(1, upMax)));
                            var torque = 1 - 0.75 * tRatio;
                            if (gearMode === 'manual' && player.gearTq !== undefined) torque *= player.gearTq;
                            var driveEff = SIM.driveEfficiency(player.accel * torque, accMul);
                            player.speed += player.accel * accMul * torque * driveEff * dt * 60;
                        }
                    } else if (keys.brake) {
                        var brakeForce = 2.6 * (0.55 + 0.45 * Math.min(1, speedAbs0 / 70));
                        if (player.speed > 0.05) player.speed -= brakeForce * dt * 60;
                        else player.speed -= 1.5 * dt * 60;
                    } else {
                        player.speed *= (1 - friction * dt * 60);
                        if (Math.abs(player.speed) < 0.3) player.speed = 0;
                    }

                    if (slopeNow > 0.02 && player.speed > 0) {
                        player.speed -= slopeNow * 2.1 * dt * 60;
                        if (player.speed < 0) player.speed = 0;
                    } else if (slopeNow < -0.02) {
                        player.speed -= slopeNow * 1.35 * dt * 60;
                    }

                    player.speed -= SIM.dragDecel(player.speed) * dt;

                    if (keys.handbrake && !wantDrift) {
                        player.speed *= (1 - 0.85 * dt);
                    }

                    var currentMax = player.maxSpeed * speedMul;
                    if (player.speed >= 0) {
                        player.speed = Math.min(currentMax, player.speed);
                    } else {
                        player.speed = Math.max(-30, player.speed);
                    }

                    if (Math.abs(player.speed) > 1) {
                        var dirSign = player.speed >= 0 ? 1 : -1;
                        var spS = Math.min(1, speedAbs0 / 90);
                        var speedSense = 0.55 + 0.9 * spS - 0.55 * spS * spS;
                        var driftBoost = 1 + 0.85 * player.drift;
                        var gripAuth = SIM.lateralAuth(player.drift) * (1 + SIM.downforce(speedAbs0));
                        var turnFactor = player.steer * steerMul * dt * 60 * speedSense * driftBoost * gripAuth * dirSign * SET.steerSens;
                        player.angle += player.steerInput * turnFactor;
                    }

                    var hNext = groundH(
                        player.x + fx * player.speed * dt * 1.25,
                        player.z + fz * player.speed * dt * 1.25
                    );
                    var dropRate = (h - hNext) / Math.max(0.01, player.speed * dt * 1.25);

                    if (player.speed > 36 && dropRate > 0.28 &&
                        Math.random() < Math.min(0.95, 0.3 + (dropRate - 0.28) * 1.8)) {
                        player.airborne = true;
                        player.vy = player.speed * Math.max(0.07, -slopeNow) * 0.62 + Math.random() * 2.5;
                        player.airborneTime = 0;
                    } else if (player.speed > 45 && (player.prevSlope || 0) > 0.055 &&
                        slopeNow < 0.015 && slopeNow < (player.prevSlope || 0) - 0.03) {
                        player.airborne = true;
                        player.vy = player.speed * player.prevSlope * 0.8;
                        player.airborneTime = 0;
                        playSfx('leap', 0.5);
                    }
                    player.prevSlope = slopeNow;
                }

                var stepX = fx * player.speed * dt * 1.25;
                var stepZ = fz * player.speed * dt * 1.25;
                var newX = player.x + stepX;
                var newZ = player.z + stepZ;

                if (checkSweep(player.x, player.z, newX, newZ)) {
                    var hitT = lastHitTree;
                    var hitR = lastHitRail;
                    var spd0 = Math.abs(player.speed);
                    var brokeRail = false;
                    if (hitR && !hitR.broken && spd0 > 13) {
                        /* 撞开护栏：速度够快直接冲过去，该段护栏留下缺口 */
                        hitR.broken = true;
                        railBX = 1e18;                    /* 立即触发下帧重建，缺口马上消失 */
                        brokeRail = true;
                        player.speed *= 0.66;
                        addShake(0.85);
                        var rmx = (hitR.x1 + hitR.x2) * 0.5, rmz = (hitR.z1 + hitR.z2) * 0.5;
                        spawnParticles(rmx, rmz, player.y + 1.0, 'dirt', 1.4);
                        spawnParticles(rmx, rmz, player.y + 1.1, 'dirt', 1.2, 'spark');
                        showMsg('🚧 撞开了护栏！', 900);
                    } else if (hitT && hitT.breakable && !hitT.broken && spd0 > 11) {
                        /* 撞树：足够快时把可折断的树直接撞倒 */
                        hitT.broken = true;
                        hitT.fallT = 0;
                        hitT.fallDir = Math.atan2(fx, fz) + (Math.random() - 0.5) * 0.7;
                        treesFalling.push(hitT);
                        player.speed *= 0.72;
                        addShake(0.7);
                        spawnParticles(hitT.x, hitT.z, (hitT.y || 0) + 2.4, 'grass', 1.6, 'spark');
                        spawnParticles(hitT.x, hitT.z, (hitT.y || 0) + 1.2, 'dirt', 1.1);
                        showMsg('🌳 撞断了树！', 900);
                        newX = player.x;
                        newZ = player.z;
                        addShake(0.5);
                        spawnParticles(player.x, player.z, player.y, player.currentTerrain, 0.8);
                        spawnParticles(player.x, player.z, player.y + 0.5, player.currentTerrain, 1, 'spark');
                    } else {
                        player.speed *= 0.4;
                        newX = player.x;
                        newZ = player.z;
                        addShake(0.5);
                        spawnParticles(player.x, player.z, player.y, player.currentTerrain, 0.8);
                        spawnParticles(player.x, player.z, player.y + 0.5, player.currentTerrain, 1, 'spark');
                    }
                }

                player.x = newX;
                player.z = newZ;

                if (!player.simSusp) player.simSusp = { pitch: 0, roll: 0, pitchVel: 0, rollVel: 0 };
                if (!player.airborne) {
                    /* 四个车轮各自采样地面高度：轮子始终贴地，只有车身做俯仰/侧倾 */
                    var cfgP = player.carConfig || CAR_PACKS[0];
                    var wb = (cfgP.bodyL || 4.5) * 0.31;
                    var tw = (cfgP.bodyW || 2) * 0.5;
                    var sA = fz * tw, sB = fx * tw, sC = fx * wb, sD = fz * wb;
                    var wH = [
                        groundH(player.x + sA - sC, player.z - sB - sD),
                        groundH(player.x + sA + sC, player.z - sB + sD),
                        groundH(player.x - sA - sC, player.z + sB - sD),
                        groundH(player.x - sA + sC, player.z + sB + sD)
                    ];
                    var bodyY = (wH[0] + wH[1] + wH[2] + wH[3]) * 0.25;
                    var liftY = bodyLiftY(player.x, player.z, fx, fz, h);
                    if (bodyY < liftY) bodyY = liftY;
                    player.y = bodyY;
                    player.wheelOff = [wH[0] - bodyY, wH[1] - bodyY, wH[2] - bodyY, wH[3] - bodyY];
                    var hFront = (wH[1] + wH[3]) * 0.5, hBack = (wH[0] + wH[2]) * 0.5;
                    var hXp = (wH[0] + wH[1]) * 0.5, hXm = (wH[2] + wH[3]) * 0.5;
                    var pitchTarget = Math.atan2(hFront - hBack, wb * 2);
                    var rollTarget = Math.atan2(hXp - hXm, tw * 2) * 0.62;
                    if (Math.abs(player.speed) > 10) {
                        rollTarget += player.steerInput * 0.05;
                    }
                    SIM.suspensionStep(dt, player.simSusp, pitchTarget, rollTarget);
                    player.pitchAngle = player.simSusp.pitch;
                    player.rollAngle = player.simSusp.roll;
                } else {
                    player.wheelOff = [0, 0, 0, 0];
                    SIM.suspensionRelax(dt, player.simSusp);
                    player.pitchAngle = player.simSusp.pitch;
                    player.rollAngle = player.simSusp.roll;
                }

                if (gameMode !== 'freeroam') {
                    var lim = WORLD_SIZE * 1.2;
                    player.x = Math.max(-lim, Math.min(lim, player.x));
                    player.z = Math.max(-lim, Math.min(lim, player.z));
                }

                elSpeedNum.textContent = Math.abs(Math.round(player.speed));
                if (gameActive && Math.abs(player.speed) > career.topSpeed) {
                    career.topSpeed = Math.abs(player.speed);
                    saveCareer();
                }

                var slip = 0;
                if (Math.abs(player.speed) > 20) {
                    if (keys.brake && player.speed > 30) slip = 1;
                    else if (Math.abs(player.speed) > player.maxSpeed * 0.8) slip = 0.5;
                    else if (player.currentTerrain === 'grass' || player.currentTerrain === 'sand' || player.currentTerrain === 'dirt') slip = 0.6;
                }
                slip = Math.max(slip, SIM.smokeIntensity(player.drift, Math.abs(player.speed) / 150));
                var yawTarget = player.steerInput * player.drift * 0.34;
                player.driftYaw += (yawTarget - player.driftYaw) * Math.min(1, dt * 7);
                if (keys.left || keys.right) {
                    if (Math.abs(player.speed) > player.maxSpeed * 0.55 && (player.currentTerrain === 'asphalt' || player.currentTerrain === 'plateau')) {
                        slip = Math.max(slip, 0.7);
                    }
                }
                player.slipAudio = slip;

                if (slip > 0 || (player.speed > 20 && Math.random() < 0.25)) {
                    var wheelOffset = 1.2;
                    var backOffset = 2;
                    var wheelLeftX = player.x - fx * backOffset - fz * wheelOffset;
                    var wheelLeftZ = player.z - fz * backOffset + fx * wheelOffset;
                    var wheelRightX = player.x - fx * backOffset + fz * wheelOffset;
                    var wheelRightZ = player.z - fz * backOffset - fx * wheelOffset;

                    spawnParticles(wheelLeftX, wheelLeftZ, player.y, player.currentTerrain, slip);
                    if (Math.random() < 0.7) {
                        spawnParticles(wheelRightX, wheelRightZ, player.y, player.currentTerrain, slip);
                    }

                    if (slip >= 0.6 && !player.airborne && player.speed > 30) {
                        if (skidMarks.length > 220) skidMarks.splice(0, 40);
                        skidMarks.push({ x: wheelLeftX, z: wheelLeftZ, y: player.y, a: player.angle, life: 1 });
                        skidMarks.push({ x: wheelRightX, z: wheelRightZ, y: player.y, a: player.angle, life: 1 });
                    }
                }

                if (player.suspension > 0.55) addShake(player.suspension * 0.35);

                var spdAbs = Math.abs(player.speed);
                var speedFrac = spdAbs / player.maxSpeed;
                if (gearMode === 'manual') {
                    if (!player.gearManual) player.gearManual = 1;
                    player.gear = player.gearManual;
                    var gLo = (player.gear - 1) / 6, gHi = player.gear / 6;
                    var inGear = Math.min(1, Math.max(0, (speedFrac - gLo) / Math.max(0.02, gHi - gLo)));
                    player.engineRPM = 950 + inGear * 6550;
                    player.gearTq = 1;
                    if (speedFrac > gHi + 0.015) player.gearTq = 0.12;
                    else if (speedFrac < gLo - 0.02 && player.gear > 1) player.gearTq = 0.45;
                } else {
                    if (!(player.gear >= 1)) player.gear = 1;
                    var nowG = performance.now();
                    if (speedFrac > player.gear / 6 + 0.03 && player.gear < 6) {
                        player.gear++;
                        player.gearLockT = nowG;
                    } else if (speedFrac < (player.gear - 1) / 6 - 0.03 && player.gear > 1 &&
                        (!player.gearLockT || nowG - player.gearLockT > 480)) {
                        player.gear--;
                        player.gearLockT = nowG;
                    }
                    var gLoA = (player.gear - 1) / 6, gHiA = player.gear / 6;
                    var inGearA = Math.min(1, Math.max(0, (speedFrac - gLoA) / Math.max(0.02, gHiA - gLoA)));
                    player.engineRPM = 1100 + inGearA * 6200;
                    player.gearTq = 1;
                }
                player.wheelSpin += player.speed * dt * 0.1;

                var rpmPct = Math.min(100, ((player.engineRPM - 950) / 6600) * 100);
                elRpmFill.style.width = rpmPct.toFixed(1) + '%';
                if (player.speed < -0.5) {
                    elGearNum.textContent = 'R';
                    elGearNum.style.color = '#66b3ff';
                } else if (gearMode === 'manual') {
                    elGearNum.textContent = 'M' + player.gear;
                    elGearNum.style.color = player.engineRPM > 6300 ? '#ff5a3c' : '';
                } else {
                    elGearNum.textContent = 'D' + player.gear;
                    elGearNum.style.color = '';
                }
            }

            function updatePlayer(dt) {
                if (!player.alive || !gameActive) return;

                if (h2h.countdownActive) {
                    player.speed = 0;
                    document.getElementById('speed-num').textContent = '0';
                    player.x = h2h.playerLockX;
                    player.z = h2h.playerLockZ;
                    player.y = groundH(player.x, player.z);
                    return;
                }

                updatePlayerMovement(dt);

                for (var i = 0; i < drops.length; i++) {
                    var d = drops[i];
                    if (d.collected) continue;
                    var dx = player.x - d.x;
                    var dz = player.z - d.z;
                    if (Math.sqrt(dx * dx + dz * dz) < 5) {
                        d.collected = true;
                        playSfx(d.level > player.level ? 'levelup' : 'coin', 0.7);
                        if (d.level > player.level) {
                            applyLevel(d.level, 0);
                            showMsg('🚗 升级至 Lv.' + d.level + ' ' + getCarByLevel(d.level, 0).name, 1600);
                            feedAdd('你 捡到 Lv.' + d.level + ' ' + getCarByLevel(d.level, 0).name + ' 车包', 'you');
                        } else {
                            showMsg('车包 Lv.' + d.level + '（低于当前）', 900);
                            feedAdd('你 捡到 Lv.' + d.level + ' 车包', 'you');
                        }
                    }
                }

                if (gameMode === 'eliminator' && !h2h.active && !h2h.countdownActive) {
                    for (var j = 0; j < opponents.length; j++) {
                        var opp = opponents[j];
                        if (!opp.alive || opp.inH2H) continue;
                        var dx2 = player.x - opp.x;
                        var dz2 = player.z - opp.z;
                        if (Math.sqrt(dx2 * dx2 + dz2 * dz2) < 20 && player.speed > 15) {
                            startH2HCountdown(opp);
                            break;
                        }
                    }
                }
            }

            function updateOpponents(dt) {
                for (var i = 0; i < opponents.length; i++) {
                    var opp = opponents[i];
                    if (!opp.alive || opp.inH2H) continue;

                    for (var di = 0; di < drops.length; di++) {
                        var od = drops[di];
                        if (od.collected) continue;
                        var odx = opp.x - od.x, odz = opp.z - od.z;
                        if (odx * odx + odz * odz < 42 && od.level > opp.level) {
                            od.collected = true;
                            var opk = getCarByLevel(od.level, 0);
                            opp.level = od.level;
                            opp.carConfig = opk;
                            opp.maxSpeed = opk.spd * 0.8;
                            opp.accel = opk.acc * 0.75;
                            feedAdd(opp.name + ' 捡到 Lv.' + od.level + ' ' + opk.name + ' 车包', 'pickup');
                            break;
                        }
                    }

                    var cpdx = wrapDelta(opp.x - player.x), cpdz = wrapDelta(opp.z - player.z);
                    var cpd2 = cpdx * cpdx + cpdz * cpdz;
                    if (player.alive && cpd2 < 21.16) {
                        var cpd = Math.sqrt(cpd2) || 0.01;
                        var cpush = (4.6 - cpd) * 0.5;
                        if (cpush > 0) {
                            var cnx = cpdx / cpd, cnz = cpdz / cpd;
                            player.x += cnx * cpush;
                            player.z += cnz * cpush;
                            opp.x -= cnx * cpush;
                            opp.z -= cnz * cpush;
                            opp.y = groundH(opp.x, opp.z);
                            if (cpd < 3.0) {
                                player.speed *= 0.97;
                                opp.speed *= 0.97;
                                if (cpd < 1.6) spawnParticles((player.x + opp.x) * 0.5, (player.z + opp.z) * 0.5, player.y, 'asphalt', 0.6, 'spark');
                            }
                        }
                    }

                    if (gameMode === 'freeroam') {
                        var farDx = wrapDelta(opp.x - player.x), farDz = wrapDelta(opp.z - player.z);
                        if (farDx * farDx + farDz * farDz > 3000 * 3000) {
                            var ra = Math.random() * Math.PI * 2, rr = 700 + Math.random() * 600;
                            opp.x = player.x + Math.sin(ra) * rr;
                            opp.z = player.z + Math.cos(ra) * rr;
                            opp.y = groundH(opp.x, opp.z);
                            opp.targetX = opp.x + (Math.random() - 0.5) * 400;
                            opp.targetZ = opp.z + (Math.random() - 0.5) * 400;
                        }
                    } else if (gameMode === 'eliminator') {
                        var eDx = wrapDelta(opp.x - player.x), eDz = wrapDelta(opp.z - player.z);
                        if (eDx * eDx + eDz * eDz > 2500 * 2500) {
                            var ea = Math.random() * Math.PI * 2, er = 800 + Math.random() * 500;
                            var nx2 = player.x + Math.sin(ea) * er;
                            var nz2 = player.z + Math.cos(ea) * er;
                            var czx = wrapDelta(zone.cx - nx2), czz = wrapDelta(zone.cz - nz2);
                            var cd = Math.sqrt(czx * czx + czz * czz) || 1;
                            var inner = Math.min(1, (zone.radius - 150) / cd);
                            if (inner < 1) { nx2 += czx * (1 - inner); nz2 += czz * (1 - inner); }
                            opp.x = nx2; opp.z = nz2;
                            opp.y = groundH(opp.x, opp.z);
                            opp.targetX = player.x;
                            opp.targetZ = player.z;
                        }
                    }

                    if (finalShowdown.active) {
                        var fdx = finalShowdown.centerX - opp.x;
                        var fdz = finalShowdown.centerZ - opp.z;
                        var fdist = Math.sqrt(fdx * fdx + fdz * fdz);
                        if (fdist > 8) {
                            var terrainInfo2 = getTerrainInfo(opp.x, opp.z);
                            opp.speed = Math.min(opp.maxSpeed * 1.0 * terrainInfo2.speedMul, opp.speed + opp.accel * terrainInfo2.accMul * dt * 30);
                            var fta = Math.atan2(fdx, fdz);
                            var fdiff = fta - opp.angle;
                            while (fdiff > Math.PI) fdiff -= Math.PI * 2;
                            while (fdiff < -Math.PI) fdiff += Math.PI * 2;
                            opp.angle += fdiff * 0.06;
                            opp.x += Math.sin(opp.angle) * opp.speed * dt * 1.25;
                            opp.z += Math.cos(opp.angle) * opp.speed * dt * 1.25;
                            opp.y = groundH(opp.x, opp.z);
                        }
                        if (fdist < 8 && !finalShowdown.finished) {
                            finalShowdown.finished = true;
                            gameActive = false;
                            gameFinished = true;
                            player.alive = false;
                            showMsg('💥 ' + opp.name + ' 先到达终点...', 5000);
                            applyRankedResult(false, matchKills);
                        }
                        continue;
                    }

                    opp.aiFightTimer -= dt;
                    if (opp.aiFightTimer <= 0) {
                        opp.aiFightTimer = AI_FIGHT_INTERVAL + Math.random() * AI_FIGHT_INTERVAL * 0.8;
                        var nearby = [];
                        for (var k = 0; k < opponents.length; k++) {
                            var o = opponents[k];
                            if (o === opp || !o.alive || o.inH2H) continue;
                            var ddx = o.x - opp.x;
                            var ddz = o.z - opp.z;
                            if (Math.sqrt(ddx * ddx + ddz * ddz) < 70) nearby.push(o);
                        }
                        if (nearby.length > 0 && Math.random() < 0.16) {
                            var victim = nearby[Math.floor(Math.random() * nearby.length)];
                            victim.alive = false;
                            aliveCount--;
                            updateAliveUI();
                            var mvx = wrapDelta(victim.x - player.x), mvz = wrapDelta(victim.z - player.z);
                            feedAdd(opp.name + ' 淘汰了 ' + victim.name);
                            if (mvx * mvx + mvz * mvz < 900 * 900) {
                                showMsg('⚔️ ' + opp.name + ' 淘汰了 ' + victim.name, 1200);
                            }
                        }
                        var apx0 = wrapDelta(player.x - opp.x), apz0 = wrapDelta(player.z - opp.z);
                        if (apx0 * apx0 + apz0 * apz0 < 700 * 700 && Math.random() < 0.35) {
                            opp.aggressive = 26;
                        }
                    }

                    if (opp.aggressive > 0) {
                        opp.aggressive -= dt;
                        var agx = wrapDelta(player.x - opp.x), agz = wrapDelta(player.z - opp.z);
                        var agDist = Math.sqrt(agx * agx + agz * agz);
                        if (agDist < 600) {
                            opp.targetX = player.x;
                            opp.targetZ = player.z;
                        }
                        if (agDist < 26 && !h2h.active && !h2h.countdownActive && gameMode === 'eliminator') {
                            opp.aggressive = 0;
                            startH2HCountdown(opp);
                        }
                        if (opp.aggressive <= 0) opp.aggressive = 0;
                    }

                    opp.retargetTimer -= dt;
                    if (opp.retargetTimer <= 0) {
                        opp.retargetTimer = 3 + Math.random() * 5;
                        var pDist0 = Math.sqrt(Math.pow(player.x - opp.x, 2) + Math.pow(player.z - opp.z, 2));
                        if (pDist0 > 250 && Math.random() < 0.45) {
                            opp.targetX = player.x + (Math.random() - 0.5) * 300;
                            opp.targetZ = player.z + (Math.random() - 0.5) * 300;
                        } else {
                            opp.targetX = player.x + (Math.random() - 0.5) * WORLD_SIZE * 1.5;
                            opp.targetZ = player.z + (Math.random() - 0.5) * WORLD_SIZE * 1.5;
                        }
                    }

                    if (gameMode === 'eliminator' && zone.active && !opp.aggressive) {
                        var ozx = wrapDelta(opp.x - zone.cx), ozz = wrapDelta(opp.z - zone.cz);
                        var od = Math.sqrt(ozx * ozx + ozz * ozz);
                        if (od > zone.radius * 0.72) {
                            var ttx = wrapDelta(opp.targetX - zone.cx), ttz = wrapDelta(opp.targetZ - zone.cz);
                            var ttd = Math.sqrt(ttx * ttx + ttz * ttz);
                            if (ttd > zone.radius * 0.55 || Math.random() < 0.02) {
                                var ra = Math.random() * Math.PI * 2;
                                var rr = Math.random() * zone.radius * 0.55;
                                opp.targetX = zone.cx + Math.cos(ra) * rr;
                                opp.targetZ = zone.cz + Math.sin(ra) * rr;
                            }
                        }
                    }

                    var dx = opp.targetX - opp.x;
                    var dz = opp.targetZ - opp.z;
                    var dist = Math.sqrt(dx * dx + dz * dz);
                    var terrainInfo = getTerrainInfo(opp.x, opp.z);

                    if (dist > 15) {
                        opp.speed = Math.min(opp.maxSpeed * 0.65 * terrainInfo.speedMul, opp.speed + opp.accel * terrainInfo.accMul * dt * 22);
                        var ta = Math.atan2(dx, dz);
                        var diff = ta - opp.angle;
                        while (diff > Math.PI) diff -= Math.PI * 2;
                        while (diff < -Math.PI) diff += Math.PI * 2;
                        opp.angle += diff * 0.035;
                        var nox = opp.x + Math.sin(opp.angle) * opp.speed * dt * 1.2;
                        var noz = opp.z + Math.cos(opp.angle) * opp.speed * dt * 1.2;
                        if (checkCollision(nox, noz)) {
                            opp.angle += (Math.random() - 0.5) * 1.4;
                            opp.speed *= 0.55;
                            nox = opp.x + Math.sin(opp.angle) * opp.speed * dt * 0.5;
                            noz = opp.z + Math.cos(opp.angle) * opp.speed * dt * 0.5;
                            if (checkCollision(nox, noz)) { nox = opp.x; noz = opp.z; }
                        }
                        opp.x = nox;
                        opp.z = noz;
                        opp.y = groundH(opp.x, opp.z);
                    } else {
                        opp.speed *= 0.95;
                    }

                    if (gameMode !== 'freeroam') {
                        var lim = WORLD_SIZE * 1.2;
                        opp.x = Math.max(-lim, Math.min(lim, opp.x));
                        opp.z = Math.max(-lim, Math.min(lim, opp.z));
                    }
                }
            }

            function startH2HCountdown(opp) {
                h2h.countdownActive = true;
                h2h.countdownStart = performance.now();
                h2h.opponent = opp;
                opp.inH2H = true;
                player.inH2H = true;
                h2h.playerLockX = player.x;
                h2h.playerLockZ = player.z;
                player.speed = 0;
                opp.speed = 0;

                var cps = [];
                var rx0 = player.x, rz0 = player.z;
                var rHead = Math.random() * Math.PI * 2;
                for (var ci = 0; ci < 5; ci++) {
                    rHead += (Math.random() - 0.5) * 1.1;
                    var seg = 250 + Math.random() * 150;
                    rx0 = wrapPos(rx0 + Math.sin(rHead) * seg);
                    rz0 = wrapPos(rz0 + Math.cos(rHead) * seg);
                    cps.push({ x: rx0, z: rz0 });
                }
                h2h.cps = cps;
                h2h.pCp = 0;
                h2h.oCp = 0;
                var tl = 0, sl = [];
                for (var cj = 0; cj < cps.length - 1; cj++) {
                    var sx = cps[cj + 1].x - cps[cj].x, sz = cps[cj + 1].z - cps[cj].z;
                    var sg = Math.max(50, Math.sqrt(sx * sx + sz * sz));
                    sl.push(sg);
                    tl += sg;
                }
                h2h.segLens = sl;
                h2h.totalLen = Math.max(1, tl);
                h2h.tx = cps[0].x;
                h2h.tz = cps[0].z;

                var dx = h2h.tx - player.x;
                var dz = h2h.tz - player.z;
                var targetAngle = Math.atan2(dx, dz);
                var angleDiff = targetAngle - player.angle;
                while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
                while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
                player.angle += angleDiff * 0.15;

                var odx = h2h.tx - opp.x;
                var odz = h2h.tz - opp.z;
                var oTargetAngle = Math.atan2(odx, odz);
                var oAngleDiff = oTargetAngle - opp.angle;
                while (oAngleDiff > Math.PI) oAngleDiff -= Math.PI * 2;
                while (oAngleDiff < -Math.PI) oAngleDiff += Math.PI * 2;
                opp.angle += oAngleDiff * 0.15;

                document.getElementById('h2h-countdown').classList.add('active');
                document.getElementById('h2h-countdown-num').textContent = '5';
                showMsg('⚡ 遭遇 ' + opp.name + '!', 2000);
            }

            function updateH2HCountdown() {
                if (!h2h.countdownActive) return;
                var dx = h2h.tx - player.x;
                var dz = h2h.tz - player.z;
                var targetAngle = Math.atan2(dx, dz);
                var angleDiff = targetAngle - player.angle;
                while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
                while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
                player.angle += angleDiff * 0.18;

                if (h2h.opponent) {
                    var odx = h2h.tx - h2h.opponent.x;
                    var odz = h2h.tz - h2h.opponent.z;
                    var oTargetAngle = Math.atan2(odx, odz);
                    var oAngleDiff = oTargetAngle - h2h.opponent.angle;
                    while (oAngleDiff > Math.PI) oAngleDiff -= Math.PI * 2;
                    while (oAngleDiff < -Math.PI) oAngleDiff += Math.PI * 2;
                    h2h.opponent.angle += oAngleDiff * 0.18;
                }

                var elapsed = (performance.now() - h2h.countdownStart) / 1000;
                var remaining = Math.ceil(h2h.countdownDuration - elapsed);
                if (remaining > 0 && remaining <= 5) {
                    document.getElementById('h2h-countdown-num').textContent = remaining;
                }
                if (elapsed >= h2h.countdownDuration) endH2HCountdown();
            }

            function endH2HCountdown() {
                if (!h2h.countdownActive) return;
                h2h.countdownActive = false;
                document.getElementById('h2h-countdown').classList.remove('active');
                h2h.active = true;
                h2h.startTime = performance.now();

                var pdx = player.x - h2h.tx;
                var pdz = player.z - h2h.tz;
                h2h.playerStartDist = Math.max(1, Math.sqrt(pdx * pdx + pdz * pdz));

                var odx = h2h.opponent.x - h2h.tx;
                var odz = h2h.opponent.z - h2h.tz;
                h2h.oppStartDist = Math.max(1, Math.sqrt(odx * odx + odz * odz));

                document.getElementById('h2h-bar').classList.add('active');
                document.getElementById('h2h-opp-name').textContent = h2h.opponent.name;
                document.getElementById('h2h-player-fill').style.width = '0%';
                document.getElementById('h2h-opp-fill').style.width = '0%';
                document.getElementById('h2h-player-dist').textContent = '0/' + (h2h.cps.length - 1);
                document.getElementById('h2h-opp-dist').textContent = '0/' + (h2h.cps.length - 1);
                showMsg('🏁 单挑：依次过 ' + (h2h.cps.length - 1) + ' 个标志点，最后冲线！', 2600);
            }

            function h2hPathLen(idx) {
                var l = 0;
                for (var i = 0; i < idx && i < h2h.segLens.length; i++) l += h2h.segLens[i];
                return l;
            }
            function updateH2H(dt) {
                if (!h2h.active) return;
                var opp = h2h.opponent;
                var cps = h2h.cps;
                if (!cps.length) { endH2H(true); return; }

                if (h2h.pCp < cps.length) {
                    var pdx0 = player.x - cps[h2h.pCp].x;
                    var pdz0 = player.z - cps[h2h.pCp].z;
                    if (pdx0 * pdx0 + pdz0 * pdz0 < 2025) {
                        h2h.pCp++;
                        if (h2h.pCp >= cps.length) { endH2H(true); return; }
                        h2h.tx = cps[h2h.pCp].x;
                        h2h.tz = cps[h2h.pCp].z;
                        showMsg(h2h.pCp >= cps.length - 1 ? '🏁 最后冲线！' : '✅ 标志点 ' + h2h.pCp + '/' + (cps.length - 1), 1300);
                        playSfx('checkpoint', 0.8);
                    }
                }
                if (h2h.oCp < cps.length) {
                    var odx0 = opp.x - cps[h2h.oCp].x;
                    var odz0 = opp.z - cps[h2h.oCp].z;
                    if (odx0 * odx0 + odz0 * odz0 < 2025) {
                        h2h.oCp++;
                        if (h2h.oCp >= cps.length) { endH2H(false); return; }
                    }
                }

                var pIdx = Math.min(h2h.pCp, cps.length - 1);
                var pSeg = h2h.pCp < cps.length ? h2h.segLens[Math.min(h2h.pCp, h2h.segLens.length - 1)] : 1;
                var pdx = player.x - cps[pIdx].x;
                var pdz = player.z - cps[pIdx].z;
                var pToNext = Math.sqrt(pdx * pdx + pdz * pdz);
                var pProg = (h2hPathLen(h2h.pCp) + Math.max(0, pSeg - pToNext)) / h2h.totalLen * 100;

                var oIdx = Math.min(h2h.oCp, cps.length - 1);
                var oSeg = h2h.oCp < cps.length ? h2h.segLens[Math.min(h2h.oCp, h2h.segLens.length - 1)] : 1;
                var odx = opp.x - cps[oIdx].x;
                var odz = opp.z - cps[oIdx].z;
                var oToNext = Math.sqrt(odx * odx + odz * odz);
                var oProg = (h2hPathLen(h2h.oCp) + Math.max(0, oSeg - oToNext)) / h2h.totalLen * 100;

                document.getElementById('h2h-player-fill').style.width = Math.min(100, pProg) + '%';
                document.getElementById('h2h-opp-fill').style.width = Math.min(100, oProg) + '%';
                document.getElementById('h2h-player-dist').textContent = h2h.pCp + '/' + (cps.length - 1);
                document.getElementById('h2h-opp-dist').textContent = h2h.oCp + '/' + (cps.length - 1);

                var tgt = cps[oIdx];
                var dx = tgt.x - opp.x;
                var dz = tgt.z - opp.z;
                var dtt = Math.sqrt(dx * dx + dz * dz);
                if (dtt > 5) {
                    opp.speed = Math.min(opp.maxSpeed * 0.8, opp.speed + opp.accel * dt * 24);
                    var ta = Math.atan2(dx, dz);
                    var diff = ta - opp.angle;
                    while (diff > Math.PI) diff -= Math.PI * 2;
                    while (diff < -Math.PI) diff += Math.PI * 2;
                    opp.angle += diff * 0.07;
                    opp.x += Math.sin(opp.angle) * opp.speed * dt * 1.2;
                    opp.z += Math.cos(opp.angle) * opp.speed * dt * 1.2;
                    opp.y = groundH(opp.x, opp.z);
                }

                if ((performance.now() - h2h.startTime) / 1000 > h2h.timeout) {
                    endH2H(pProg >= oProg);
                }
            }

            /* 击败对手后的战利品二选一：夺取对方车（不管等级）/ 升一级车（更高一级），8 秒未选默认升一级 */
            var lootTimer = null;
            function openLootChoice(opp) {
                var el = document.getElementById('loot-choice');
                if (!el) return;
                var oppLv = opp ? (opp.level || 1) : player.level;
                document.getElementById('lc-opp').textContent = opp ? opp.name : '对手';
                document.getElementById('lc-take-sub').textContent = 'Lv.' + oppLv +
                    (oppLv < player.level ? '（低于当前）' : ' · 不管等级');
                var upLv = Math.min(15, Math.max(player.level + 1, oppLv > player.level ? oppLv : player.level + 1));
                document.getElementById('lc-up-sub').textContent = 'Lv.' + upLv + '（更高一级）';
                el.classList.add('show');
                if (lootTimer) clearTimeout(lootTimer);
                lootTimer = setTimeout(function() { closeLootChoice('up'); }, 8000);
                el.onclick = null;
                document.getElementById('lc-take').onclick = function() {
                    closeLootChoice('take', oppLv);
                };
                document.getElementById('lc-up').onclick = function() {
                    closeLootChoice('up', upLv);
                };
            }
            function closeLootChoice(kind, lv) {
                var el = document.getElementById('loot-choice');
                if (lootTimer) { clearTimeout(lootTimer); lootTimer = null; }
                if (el) el.classList.remove('show');
                if (kind === 'none') return;
                if (kind === 'take') {
                    applyLevel(lv || 1, 0);
                    showMsg('🚗 夺取成功！驾驶 Lv.' + (lv || 1) + ' ' + getCarByLevel(lv || 1, 0).name, 2000);
                    feedAdd('你 夺取了对方的 Lv.' + (lv || 1) + ' ' + getCarByLevel(lv || 1, 0).name, 'you');
                    playSfx('levelup', 0.8);
                } else {
                    var newLv = Math.min(15, Math.max(player.level + 1, lv || 0));
                    applyLevel(newLv, 0);
                    showMsg('🏆 获胜! 升级至 Lv.' + newLv, 2000);
                    feedAdd('你 升级至 Lv.' + newLv + ' ' + getCarByLevel(newLv, 0).name, 'you');
                    playSfx('levelup', 0.7);
                }
            }

            function hideLootChoice() {
                closeLootChoice('none');
            }

            function endH2H(playerWins) {
                var opp = h2h.opponent;
                h2h.active = false;
                player.inH2H = false;
                document.getElementById('h2h-bar').classList.remove('active');
                if (opp) opp.inH2H = false;

                if (playerWins) {
                    if (opp) {
                        opp.alive = false;
                        aliveCount--;
                        updateAliveUI();
                        career.kills++; career.credits += 800 * crMul(); addCareerXp(40);
                        matchKills++;
                        feedAdd('你 淘汰了 ' + opp.name + '（+' + opp.level + ' 级车包）', 'you');
                    }
                    /* 不再自动升级：屏幕下方弹出二选一——夺取对方车（不管等级）或升一级车（更高一级） */
                    openLootChoice(opp);
                    checkGameEnd();
                } else {
                    player.alive = false;
                    gameActive = false;
                    gameFinished = true;
                    showMsg('💥 你被淘汰了...', 5000);
                    if (opp) feedAdd(opp.name + ' 淘汰了 你');
                    applyRankedResult(false, matchKills);
                }
                h2h.opponent = null;
            }

            function triggerFinalShowdown() {
                if (finalShowdown.triggered) return;
                finalShowdown.triggered = true;
                finalShowdown.active = true;
                finalShowdown.finished = false;
                finalShowdown.startTime = performance.now();

                var angle = Math.random() * Math.PI * 2;
                var dist = zone.radius * 0.3 + Math.random() * zone.radius * 0.5;
                finalShowdown.centerX = zone.cx + Math.cos(angle) * dist;
                finalShowdown.centerZ = zone.cz + Math.sin(angle) * dist;
                finalShowdown.radius = 50;

                var pdx = player.x - finalShowdown.centerX;
                var pdz = player.z - finalShowdown.centerZ;
                finalShowdown.playerStartDist = Math.max(1, Math.sqrt(pdx * pdx + pdz * pdz));

                document.getElementById('final-banner').classList.add('active');
                document.getElementById('final-progress').classList.add('active');
                showMsg('🔥 最终决赛! 冲向终点!', 3000);

                for (var i = 0; i < opponents.length; i++) {
                    var o = opponents[i];
                    if (!o.alive || o.inH2H) continue;
                    o.targetX = finalShowdown.centerX;
                    o.targetZ = finalShowdown.centerZ;
                    o.retargetTimer = 999;
                }
            }

            function updateFinalShowdown(dt) {
                if (!finalShowdown.active || !gameActive) return;
                var pdx = player.x - finalShowdown.centerX;
                var pdz = player.z - finalShowdown.centerZ;
                var pDist = Math.sqrt(pdx * pdx + pdz * pdz);

                var progress = Math.max(0, 1 - pDist / finalShowdown.playerStartDist) * 100;
                document.getElementById('final-fill').style.width = Math.min(100, progress) + '%';
                document.getElementById('final-dist').textContent = Math.round(pDist) + 'm';

                if (pDist < 8 && !finalShowdown.finished) {
                    finalShowdown.finished = true;
                    gameActive = false;
                    gameFinished = true;
                    career.wins++; career.credits += 5000 * crMul(); addCareerXp(120);
                    refreshHomeStats();
                    showMsg('🏆 冠军! 你是淘汰之王!' + (crMul() > 1 ? '（周末双倍）' : ''), 5000);
                    applyRankedResult(true, matchKills);
                    return;
                }

                var allReached = true;
                for (var i = 0; i < opponents.length; i++) {
                    var o = opponents[i];
                    if (!o.alive) continue;
                    var odx = o.x - finalShowdown.centerX;
                    var odz = o.z - finalShowdown.centerZ;
                    if (Math.sqrt(odx * odx + odz * odz) > 8) {
                        allReached = false;
                        break;
                    }
                }
                if (allReached && !finalShowdown.finished) {
                    finalShowdown.finished = true;
                    player.alive = false;
                    gameActive = false;
                    gameFinished = true;
                    showMsg('💥 被对手抢先到达终点...', 5000);
                    applyRankedResult(false, matchKills);
                }
            }

            function checkGameEnd() {
                if (!gameActive) return;
                if (aliveCount <= 1 && player.alive) {
                    gameActive = false;
                    gameFinished = true;
                    career.wins++; career.credits += 5000 * crMul(); addCareerXp(120);
                    refreshHomeStats();
                    showMsg('🏆 你是淘汰之王!' + (crMul() > 1 ? '（周末双倍）' : ''), 5000);
                    playSfx('win', 0.9);
                    applyRankedResult(true, matchKills);
                    return;
                }
                if (!finalShowdown.triggered && zone.stage >= zone.maxStage && aliveCount <= 8) {
                    triggerFinalShowdown();
                }
            }

            function updateZone(dt) {
                if (!zone.active || !gameActive) return;
                if (gameMode !== 'eliminator') return;
                if (finalShowdown.active) { updateFinalShowdown(dt); return; }

                zone.stageTimer += dt;
                if (zone.stageTimer >= zone.stageDuration && zone.stage < zone.maxStage) {
                    zone.stage++;
                    zone.stageTimer = 0;
                    zone.targetRadius = zone.radius * (0.55 + Math.random() * 0.1);
                    /* 缩圈速度减慢：给足转移时间（原为0.9 系数、下限15） */
                    zone.shrinkRate = Math.max(9, (zone.radius - zone.targetRadius) / (zone.stageDuration * 1.7));
                    var maxOff = (zone.radius - zone.targetRadius) * 0.9;
                    zone.cx += (Math.random() - 0.5) * maxOff * 2;
                    zone.cz += (Math.random() - 0.5) * maxOff * 2;
                    showMsg('⚠️ 缩圈 第 ' + zone.stage + ' 阶段', 2000);
                    playSfx('thunder', 0.5);
                    /* 每次缩圈刷新一批空投车包：越往后等级越高 */
                    var _dn = 6;
                    var _dlv = Math.min(14, 3 + zone.stage * 2);
                    var _dplaced = 0;
                    for (var _di = 0; _di < _dn; _di++) {
                        var _da = Math.random() * Math.PI * 2;
                        var _dr = zone.radius * (0.12 + Math.random() * 0.75);
                        var _dx = zone.cx + Math.cos(_da) * _dr;
                        var _dz = zone.cz + Math.sin(_da) * _dr;
                        if (Math.abs(_dx) > 4300 || Math.abs(_dz) > 4300) continue;
                        if (isOnMountain(_dx, _dz)) continue;
                        if (Math.abs(_dz - riverCenterZ(_dx)) < 170) continue;
                        drops.push({
                            x: _dx, y: 0, z: _dz,
                            level: Math.max(1, Math.min(20, _dlv + Math.floor(Math.random() * 3))),
                            collected: false
                        });
                        _dplaced++;
                    }
                    if (_dplaced) {
                        showMsg('📦 空投车包 ×' + _dplaced + ' 已投放！', 2600);
                        feedAdd('📦 空投车包 ×' + _dplaced + ' 投放（Lv.' + _dlv + '+）');
                    }
                }

                if (zone.radius > zone.targetRadius) {
                    zone.radius = Math.max(zone.targetRadius, zone.radius - zone.shrinkRate * dt);
                }

                var pdx = wrapDelta(player.x - zone.cx);
                var pdz = wrapDelta(player.z - zone.cz);
                var pd = Math.sqrt(pdx * pdx + pdz * pdz);
                var zv = document.getElementById('zone-val');

                if (pd > zone.radius && player.alive) {
                    zone.outsideTimeLeft -= dt;
                    zv.textContent = Math.ceil(zone.outsideTimeLeft) + 's';
                    zv.style.color = '#ff3333';
                    if (zone.outsideTimeLeft <= 0) {
                        player.alive = false;
                        gameActive = false;
                        gameFinished = true;
                        showMsg('💥 圈外' + OUTSIDE_LIMIT + '秒淘汰...', 5000);
                        applyRankedResult(false, matchKills);
                    }
                } else {
                    zone.outsideTimeLeft = OUTSIDE_LIMIT;
                    if (zone.stage >= zone.maxStage) {
                        zv.textContent = '决赛圈';
                        zv.style.color = '#ffaa00';
                    } else if (zone.radius > zone.targetRadius + 1) {
                        zv.textContent = '缩圈中';
                        zv.style.color = '#ff7700';
                    } else {
                        zv.textContent = Math.ceil(zone.stageDuration - zone.stageTimer) + 's';
                        zv.style.color = '#ffaa00';
                    }
                }

                for (var i = 0; i < opponents.length; i++) {
                    var o = opponents[i];
                    if (!o.alive) continue;
                    var ddx = o.x - zone.cx;
                    var ddz = o.z - zone.cz;
                    var d = Math.sqrt(ddx * ddx + ddz * ddz);
                    if (d > zone.radius + 30 && Math.random() < 0.0035) {
                        o.alive = false;
                        aliveCount--;
                        updateAliveUI();
                    }
                }
                checkGameEnd();
            }

            function dayEase(t) {
                t = t < 0 ? 0 : (t > 1 ? 1 : t);
                return t * t * (3 - 2 * t);
            }
            function getDayColors() {
                var p = dayProgress;
                var KN = { t: '#05051a', m: '#0a0a25', b: '#151530', g1: '#0a100a', g2: '#050a05', s: '#8899cc', x: 0.5, y: 0.1, i: 0.2 };
                var KA = { t: '#3a2a4a', m: '#cc6633', b: '#ffaa55', g1: '#2a2010', g2: '#150a05', s: '#ff8844', x: 0.34, y: 0.3, i: 0.72 };
                var KD = { t: '#1c5cbf', m: '#5aa5e8', b: '#d9edfb', g1: '#4e7c31', g2: '#23391c', s: '#fff4d8', x: 0.5, y: 0.15, i: 1 };
                var KS = { t: '#2a1a3a', m: '#ff5533', b: '#ffaa66', g1: '#2a1a0a', g2: '#0a0505', s: '#ff6633', x: 0.74, y: 0.32, i: 0.55 };
                var a, c, t;
                if (p < 0.12) { a = KN; c = KN; t = 0; }
                else if (p < 0.20) { a = KN; c = KA; t = dayEase((p - 0.12) / 0.08); }
                else if (p < 0.30) { a = KA; c = KD; t = dayEase((p - 0.20) / 0.10); }
                else if (p < 0.70) { a = KD; c = KD; t = 0; }
                else if (p < 0.81) { a = KD; c = KS; t = dayEase((p - 0.70) / 0.11); }
                else if (p < 0.89) { a = KS; c = KN; t = dayEase((p - 0.81) / 0.08); }
                else { a = KN; c = KN; t = 0; }
                var skyTop = lerpColor(a.t, c.t, t);
                var skyMid = lerpColor(a.m, c.m, t);
                var skyBot = lerpColor(a.b, c.b, t);
                var ground1 = lerpColor(a.g1, c.g1, t);
                var ground2 = lerpColor(a.g2, c.g2, t);
                var sunColor = lerpColor(a.s, c.s, t);
                var sunX = a.x + (c.x - a.x) * t;
                var sunY = a.y + (c.y - a.y) * t;
                var sunIntensity = a.i + (c.i - a.i) * t;
                if (p >= 0.14 && p < 0.87) {
                    var nt = (p - 0.14) / 0.73;
                    var arc = Math.sin(nt * Math.PI);
                    sunY = 0.34 - 0.20 * arc;
                    sunX = 0.14 + 0.72 * nt;
                    sunIntensity = Math.max(sunIntensity, 0.3 + 0.7 * Math.pow(arc, 0.55));
                }
                return { skyTop: skyTop, skyMid: skyMid, skyBot: skyBot, ground1: ground1, ground2: ground2,
                    sunColor: sunColor, sunX: sunX, sunY: sunY, sunIntensity: sunIntensity };
            }

            function lerpColor(c1, c2, t) {
                var a = parseRGB(c1);
                var b = parseRGB(c2);
                var r = Math.round(a[0] + (b[0] - a[0]) * t);
                var g = Math.round(a[1] + (b[1] - a[1]) * t);
                var bl = Math.round(a[2] + (b[2] - a[2]) * t);
                return 'rgb(' + r + ',' + g + ',' + bl + ')';
            }

            var camX = 0, camZ = 0, camY = 0;
            var camHeightOffset = 4.6;
            var camView = 0;
            var VIEW_NAMES = ['第三视角', '第二视角', '第一视角'];

            function cycleView() {
                camView = (camView + 1) % 3;
                showMsg(VIEW_NAMES[camView], 900);
                var vbt = document.getElementById('view-btn-txt');
                if (vbt) vbt.textContent = VIEW_NAMES[camView];
            }

            /* 相机防穿模：检测点是否陷在建筑体内（按楼体朝向换算到局部坐标） */
            function camFree(x, z, y) {
                for (var i = 0; i < buildings.length; i++) {
                    var b = buildings[i];
                    var dx = x - b.x, dz = z - b.z;
                    var rr = (b.w + b.d) * 0.6 + 1.2;
                    if (dx * dx + dz * dz > rr * rr) continue;
                    if (y > b.y + b.h + 1.0) continue;
                    var er = b.rot || 0, cs = Math.cos(er), sn = Math.sin(er);
                    var lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
                    if (Math.abs(lx) < b.w * 0.5 + 1.1 && Math.abs(lz) < b.d * 0.5 + 1.1) return false;
                }
                return true;
            }

            function updateCamera(dt) {
                /* 淘汰之王开局动画：先高空垂直俯瞰，再缓速俯冲到追车视角 */
                if (elimIntro.active) {
                    var it = elimIntro.t;
                    var itx = player.x - Math.sin(player.angle) * CAM_BACK;
                    var itz = player.z - Math.cos(player.angle) * CAM_BACK;
                    var ity = player.y + camHeightOffset;
                    if (it <= ELIM_MAP_T) {
                        camX = elimIntro.sx;
                        camZ = elimIntro.sz;
                        camY = 4300;
                    } else {
                        var iu = Math.min(1, (it - ELIM_MAP_T) / ELIM_DIVE_T);
                        var ie = 1 - (1 - iu) * (1 - iu) * (1 - iu);
                        camX = elimIntro.sx + (itx - elimIntro.sx) * ie;
                        camZ = elimIntro.sz + (itz - elimIntro.sz) * ie;
                        camY = 4300 + (ity - 4300) * ie;
                    }
                    var ig = groundH(camX, camZ) + 3.0;
                    if (camY < ig) camY = ig;
                    return;
                }
                var kFollow = 1 - Math.exp(-7.5 * dt);
                var kRigid = 1 - Math.exp(-16 * dt);
                /* 主页 / 结束画面：车辆环绕展示镜头，让主页背景里的 3D 车转起来 */
                if (!gameActive) {
                    window.__menuOrb = (window.__menuOrb || 0) + dt * 0.16;
                    var orb = window.__menuOrb;
                    camX = player.x + Math.sin(orb) * 10.5;
                    camZ = player.z + Math.cos(orb) * 10.5;
                    camY = player.y + 3.6;
                    var og = groundH(camX, camZ) + 2.2;
                    if (camY < og) camY = og;
                    return;
                }
                if (camView === 0) {
                    var extraDist = player.airborne ? player.airborneTime * 2 : 0;
                    var back = CAM_BACK + extraDist;
                    var targetX = player.x - Math.sin(player.angle) * back;
                    var targetZ = player.z - Math.cos(player.angle) * back;
                    camX += (targetX - camX) * kFollow;
                    camZ += (targetZ - camZ) * kFollow;
                    var targetY = player.y + camHeightOffset + (player.airborne ? 2 : 0);
                    camY += (targetY - camY) * kFollow;
                    var camGround = groundH(camX, camZ) + 3.0;
                    if (camY < camGround) camY = camGround;
                    /* 镜头沿视线向玩家收距，避免第三人称相机穿进楼里 */
                    if (!camFree(camX, camZ, camY)) {
                        var tFree = 1;
                        for (var cf = 0; cf < 10; cf++) {
                            tFree -= 0.1;
                            var cfx = player.x + (camX - player.x) * tFree;
                            var cfz = player.z + (camZ - player.z) * tFree;
                            if (camFree(cfx, cfz, camY)) { camX = cfx; camZ = cfz; break; }
                            if (cf === 9) { camX = player.x; camZ = player.z; }
                        }
                    }
                } else if (camView === 1) {
                    var tx1 = player.x + Math.sin(player.angle) * 1.9;
                    var tz1 = player.z + Math.cos(player.angle) * 1.9;
                    var ty1 = player.y + 1.55;
                    camX += (tx1 - camX) * kRigid;
                    camZ += (tz1 - camZ) * kRigid;
                    camY += (ty1 - camY) * kRigid;
                    var g1 = groundH(camX, camZ) + 1.2;
                    if (camY < g1) camY = g1;
                } else {
                    var tx2 = player.x + Math.sin(player.angle) * 0.15;
                    var tz2 = player.z + Math.cos(player.angle) * 0.15;
                    var ty2 = player.y + 1.38;
                    camX += (tx2 - camX) * kRigid;
                    camZ += (tz2 - camZ) * kRigid;
                    camY += (ty2 - camY) * kRigid;
                    var g2 = groundH(camX, camZ) + 1.05;
                    if (camY < g2) camY = g2;
                }
            }

            var WORLD_PERIOD = WORLD_SIZE * 2;
            function wrapDelta(v) {
                return v - WORLD_PERIOD * Math.round(v / WORLD_PERIOD);
            }
            function wrapPos(v) {
                var h = WORLD_SIZE;
                return (((v + h) % WORLD_PERIOD) + WORLD_PERIOD) % WORLD_PERIOD - h;
            }

            function worldToScreen(wx, wz, wy) {
                var dx = wrapDelta(wx - camX);
                var dz = wrapDelta(wz - camZ);
                if (wy === undefined) wy = groundH(wx, wz);
                if (three3dReady && threeCamera) {
                    _v3.set(camX + dx, wy, camZ + dz);
                    _v3.applyMatrix4(threeCamera.matrixWorldInverse);
                    if (_v3.z > -1.5) return null;
                    var depth = -_v3.z;
                    _v3.applyMatrix4(threeCamera.projectionMatrix);
                    return {
                        x: (_v3.x * 0.5 + 0.5) * W,
                        y: (0.5 - _v3.y * 0.5) * H,
                        scale: FOCAL / depth, dist: depth, worldY: wy
                    };
                }
                var cosA = Math.cos(player.angle);
                var sinA = Math.sin(player.angle);
                var rx = dz * sinA - dx * cosA;
                var rz = dx * sinA + dz * cosA;
                if (rz < 1.5) return null;
                var sx = W / 2 + (rx / rz) * FOCAL + frameShakeX;
                var heightDiff = camY - wy;
                var sy = HORIZON_Y + (heightDiff / rz) * FOCAL + frameShakeY;
                var scale = FOCAL / rz;
                return { x: sx, y: sy, scale: scale, dist: rz, worldY: wy };
            }

            function roundRect(c, x, y, w, h, r) {
                if (r > w / 2) r = w / 2;
                if (r > h / 2) r = h / 2;
                c.beginPath();
                c.moveTo(x + r, y);
                c.lineTo(x + w - r, y);
                c.quadraticCurveTo(x + w, y, x + w, y + r);
                c.lineTo(x + w, y + h - r);
                c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
                c.lineTo(x + r, y + h);
                c.quadraticCurveTo(x, y + h, x, y + h - r);
                c.lineTo(x, y + r);
                c.quadraticCurveTo(x, y, x + r, y);
                c.closePath();
            }

            function shadeColor(color, percent) {
                var src = parseRGB(color);
                var r = src[0], g = src[1], b = src[2];
                r = Math.max(0, Math.min(255, r + Math.round(r * percent / 100)));
                g = Math.max(0, Math.min(255, g + Math.round(g * percent / 100)));
                b = Math.max(0, Math.min(255, b + Math.round(b * percent / 100)));
                return 'rgb(' + r + ',' + g + ',' + b + ')';
            }

            var time = 0;

            /* GPU 路径兜底：修正被写坏的材质颜色（仅 WebGL 分支生效，不影响软件光栅化器） */
            var _bcTick = 0;
            function fixBadMaterialColors() {
                if (!window.__USE_GL) return;
                if ((_bcTick++ % 60) !== 0) return;
                threeScene.traverse(function (o) {
                    var m = o.material;
                    if (!m) return;
                    var arr = Array.isArray(m) ? m : [m];
                    for (var i = 0; i < arr.length; i++) {
                        var mm = arr[i];
                        var c = mm && mm.color;
                        if (c === undefined || c === null) continue;
                        if (typeof c !== 'object') {
                            /* 数字/字符串颜色：软件光栅化器算成 NaN → 纯黑（0 为 falsy → 白） */
                            mm.color = c ? new THREE.Color(0, 0, 0) : new THREE.Color(1, 1, 1);
                            if (mm.metalness !== undefined) mm.metalness = 1;
                            if (mm.emissive && mm.emissive.isColor) mm.emissive.setRGB(0, 0, 0);
                            if (mm.clearcoat !== undefined) mm.clearcoat = 0;
                            if (mm.fog !== false) { mm.fog = false; mm.needsUpdate = true; }
                        } else if (c.isColor && !(isFinite(c.r) && isFinite(c.g) && isFinite(c.b))) {
                            c.setRGB(0, 0, 0);
                            if (mm.emissive && mm.emissive.isColor) mm.emissive.setRGB(0, 0, 0);
                            if (mm.metalness !== undefined) mm.metalness = 1;
                            if (mm.specular && mm.specular.isColor) mm.specular.setRGB(0, 0, 0);
                            if (mm.clearcoat !== undefined) mm.clearcoat = 0;
                            if (mm.fog !== false) { mm.fog = false; mm.needsUpdate = true; }
                        }
                    }
                });
            }

            function render(dt) {
                time += dt || 0.016;
                dayProgress += daySpeed * (dt || 0.016);
                if (dayProgress >= 1) dayProgress -= 1;
                if (dayProgress < 0) dayProgress += 1;

                if (camShake > 0.001) {
                    var sh = camShake * camShake * 10;
                    frameShakeX = (Math.random() - 0.5) * sh;
                    frameShakeY = (Math.random() - 0.5) * sh;
                } else { frameShakeX = 0; frameShakeY = 0; }

                updateCamera(dt || 0.016);
                var colors = getDayColors();

                lightMul = 0.35 + 0.65 * colors.sunIntensity;
                var sxA = (colors.sunX - 0.5) * Math.PI * 1.6;
                sunDir.x = Math.sin(sxA) * 0.85;
                sunDir.z = -0.35;
                sunDir.y = 0.35 + 0.65 * Math.cos((colors.sunY - 0.2) * Math.PI);
                var sl = Math.sqrt(sunDir.x * sunDir.x + sunDir.y * sunDir.y + sunDir.z * sunDir.z);
                sunDir.x /= sl; sunDir.y /= sl; sunDir.z /= sl;
                var fc = parseRGB(colors.skyBot);
                fogArr[0] = fc[0]; fogArr[1] = fc[1]; fogArr[2] = fc[2];
                fogHex = colors.skyBot;
                nightGlow = colors.sunIntensity < 0.5 ? Math.min(1, (0.5 - colors.sunIntensity) / 0.32) : 0;

                if (three3dReady && threeRenderer) {
                    updateThree(dt, colors);
                    ctx.clearRect(0, 0, W, H);
                    if (!player.alive) {
                        ctx.fillStyle = 'rgba(0,0,0,0.6)';
                        ctx.fillRect(0, 0, W, H);
                        drawMinimap();
                        return;
                    }
                    drawHud3d();
                    drawMinimap();
                    return;
                }

                var skyGrad = ctx.createLinearGradient(0, 0, 0, HORIZON_Y);
                skyGrad.addColorStop(0, colors.skyTop);
                skyGrad.addColorStop(0.3, colors.skyMid);
                skyGrad.addColorStop(0.7, colors.skyBot);
                skyGrad.addColorStop(1, lerpColor(colors.skyBot, '#ffffff', 0.15));
                ctx.fillStyle = skyGrad;
                ctx.fillRect(0, 0, W, HORIZON_Y);

                drawSkyExtras(colors);

                var sunX = W * colors.sunX;
                var sunY = HORIZON_Y * colors.sunY;
                var sunSize = 30 + colors.sunIntensity * 20;
                var sunGlow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunSize * 6);
                sunGlow.addColorStop(0, colors.sunColor);
                sunGlow.addColorStop(0.1, 'rgba(255, 200, 100, ' + (colors.sunIntensity * 0.7) + ')');
                sunGlow.addColorStop(0.3, 'rgba(255, 160, 80, ' + (colors.sunIntensity * 0.35) + ')');
                sunGlow.addColorStop(1, 'rgba(255, 200, 100, 0)');
                ctx.fillStyle = sunGlow;
                ctx.beginPath();
                ctx.arc(sunX, sunY, sunSize * 6, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = colors.sunColor;
                ctx.beginPath();
                ctx.arc(sunX, sunY, sunSize, 0, Math.PI * 2);
                ctx.fill();

                var horizonGlow = ctx.createLinearGradient(0, HORIZON_Y - 80, 0, HORIZON_Y + 80);
                horizonGlow.addColorStop(0, 'rgba(255, 180, 80, 0)');
                horizonGlow.addColorStop(0.5, 'rgba(255, 180, 80, ' + (colors.sunIntensity * 0.25) + ')');
                horizonGlow.addColorStop(1, 'rgba(255, 180, 80, 0)');
                ctx.fillStyle = horizonGlow;
                ctx.fillRect(0, HORIZON_Y - 80, W, 160);

                var groundTop = lerpColor(colors.ground1, colors.skyBot, 0.88);
                var groundGrad = ctx.createLinearGradient(0, HORIZON_Y, 0, H);
                groundGrad.addColorStop(0, groundTop);
                groundGrad.addColorStop(0.1, lerpColor(groundTop, colors.ground1, 0.6));
                groundGrad.addColorStop(0.3, colors.ground1);
                groundGrad.addColorStop(0.6, colors.ground2);
                groundGrad.addColorStop(1, '#030503');
                ctx.fillStyle = groundGrad;
                ctx.fillRect(0, HORIZON_Y, W, H - HORIZON_Y);

                if (!player.alive) {
                    ctx.fillStyle = 'rgba(0,0,0,0.6)';
                    ctx.fillRect(0, 0, W, H);
                    drawMinimap();
                    return;
                }

                drawTerrain();
                drawSkidMarks();
                if (gameMode === 'eliminator') drawZoneRing();
                if (finalShowdown.active) drawFinalTarget();

                drawParticles();
                drawTargetIndicator();

                if (gameMode === 'eliminator' && zone.active && player.alive) {
                    var vgx = wrapDelta(player.x - zone.cx), vgz = wrapDelta(player.z - zone.cz);
                    if (vgx * vgx + vgz * vgz > zone.radius * zone.radius) {
                        var vg2 = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.max(W, H) * 0.72);
                        vg2.addColorStop(0, 'rgba(255,30,30,0)');
                        vg2.addColorStop(1, 'rgba(255,20,20,0.42)');
                        ctx.fillStyle = vg2;
                        ctx.fillRect(0, 0, W, H);
                        ctx.fillStyle = 'rgba(255,80,80,' + (0.55 + Math.sin(time * 6) * 0.35).toFixed(3) + ')';
                        ctx.font = '800 18px "Segoe UI", sans-serif';
                        ctx.textAlign = 'center';
                        ctx.fillText('⚠ 返回安全区！', W / 2, H * 0.22);
                        ctx.textAlign = 'left';
                    }
                }

                var renderList = [];

                for (var bi = 0; bi < billboards.length; bi++) {
                    var bb = billboards[bi];
                    var bbs = worldToScreen(bb.x, bb.z, bb.y);
                    if (bbs && bbs.dist < VIEW_DIST) renderList.push({ type: 'billboard', screen: bbs, data: bb });
                }

                for (var ti = 0; ti < trees.length; ti++) {
                    var t = trees[ti];
                    var ts = worldToScreen(t.x, t.z, t.y);
                    if (ts && ts.dist < VIEW_DIST) renderList.push({ type: 'tree', screen: ts, data: t });
                }

                for (var bj = 0; bj < buildings.length; bj++) {
                    var b = buildings[bj];
                    var bs = worldToScreen(b.x, b.z, b.y);
                    if (bs && bs.dist < VIEW_DIST) renderList.push({ type: 'building', screen: bs, data: b });
                }

                for (var i = 0; i < drops.length; i++) {
                    var d = drops[i];
                    if (d.collected) continue;
                    var s = worldToScreen(d.x, d.z, d.y);
                    if (s && s.dist < VIEW_DIST) renderList.push({ type: 'drop', screen: s, data: d });
                }

                for (var j = 0; j < opponents.length; j++) {
                    var o = opponents[j];
                    if (!o.alive) continue;
                    var s2 = worldToScreen(o.x, o.z, o.y);
                    if (s2 && s2.dist < VIEW_DIST) renderList.push({ type: 'opp', screen: s2, data: o });
                }

                remotePlayers.forEach(function(rp) {
                    if (!rp.alive) return;
                    var s3 = worldToScreen(rp.x, rp.z, rp.y);
                    if (s3 && s3.dist < VIEW_DIST) renderList.push({ type: 'remote', screen: s3, data: rp });
                });

                if (h2h.active) {
                    var s4 = worldToScreen(h2h.tx, h2h.tz);
                    if (s4 && s4.dist < VIEW_DIST) renderList.push({ type: 'target', screen: s4, data: null });
                }

                renderList.sort(function(a, b) { return b.screen.dist - a.screen.dist; });

                for (var k = 0; k < renderList.length; k++) {
                    var item = renderList[k];
                    if (item.type === 'billboard') drawBillboard(item.screen, item.data);
                    else if (item.type === 'tree') drawTree(item.screen, item.data);
                    else if (item.type === 'building') drawBuilding(item.screen, item.data);
                    else if (item.type === 'drop') drawDrop(item.screen);
                    else if (item.type === 'opp') {
                        drawCar3D(item.screen, item.data.color, false, false, item.data.carConfig);
                        drawLevelTag(item.screen, item.data.level, item.data.hp);
                    }
                    else if (item.type === 'remote') {
                        drawCar3D(item.screen, item.data.color || '#66ddff', false, true, item.data.carConfig || CAR_PACKS[0]);
                        drawLevelTag(item.screen, item.data.level || 1, null);
                    }
                    else if (item.type === 'target') drawTarget(item.screen);
                }

                drawPlayerCar();
                if (player.speed > player.maxSpeed * 0.5) drawSpeedLines();
                drawMinimap();
            }

            function drawHud3d() {
                drawSkidMarks();
                if (finalShowdown.active) drawFinalTarget();
                drawParticles();
                drawTargetIndicator();
                if (camView !== 0) drawCockpitOverlay();

                for (var j = 0; j < opponents.length; j++) {
                    var o = opponents[j];
                    if (!o.alive || o.inH2H) continue;
                    var s2 = worldToScreen(o.x, o.z, o.y);
                    if (s2 && s2.dist < VIEW_DIST) drawLevelTag(s2, o.level, o.hp);
                }
                remotePlayers.forEach(function(rp) {
                    if (!rp.alive) return;
                    var s3 = worldToScreen(rp.x, rp.z, rp.y);
                    if (s3 && s3.dist < VIEW_DIST) drawLevelTag(s3, rp.level || 1, null);
                });
                for (var i = 0; i < drops.length; i++) {
                    var d = drops[i];
                    if (d.collected) continue;
                    var s = worldToScreen(d.x, d.z, d.y + 1.6);
                    if (s && s.dist < VIEW_DIST) drawDrop(s);
                }
                if (h2h.active) {
                    var s4 = worldToScreen(h2h.tx, h2h.tz);
                    if (s4 && s4.dist < VIEW_DIST) drawTarget(s4);
                }
                if (duel.active) {
                    var s5 = worldToScreen(duel.tx, duel.tz);
                    if (s5 && s5.dist < VIEW_DIST) drawTarget(s5);
                }

                if (levelGoal && levelGoal.wps && gameActive) {
                    var _nwp = levelGoal.wps[levelGoal.have];
                    if (_nwp) {
                        var _wdx = wrapDelta(_nwp.x - player.x), _wdz = wrapDelta(_nwp.z - player.z);
                        var _wdist = Math.sqrt(_wdx * _wdx + _wdz * _wdz);
                        var _swp = worldToScreen(_nwp.x, _nwp.z, groundH(_nwp.x, _nwp.z) + 8);
                        var _mg = 70;
                        var _onScr = _swp && _swp.dist < VIEW_DIST * 2 &&
                            _swp.x > _mg && _swp.x < W - _mg && _swp.y > _mg && _swp.y < H - _mg;
                        if (_onScr) {
                            var _pr2 = 1 + Math.sin(time * 5) * 0.15;
                            var _rr2 = Math.max(12, _swp.scale * 3.0) * _pr2;
                            ctx.strokeStyle = 'rgba(40,230,255,0.30)'; ctx.lineWidth = 12;
                            ctx.beginPath(); ctx.arc(_swp.x, _swp.y, _rr2, 0, Math.PI * 2); ctx.stroke();
                            ctx.strokeStyle = '#28e6ff'; ctx.lineWidth = 3.5;
                            ctx.beginPath(); ctx.arc(_swp.x, _swp.y, _rr2, 0, Math.PI * 2); ctx.stroke();
                            ctx.fillStyle = 'rgba(40,230,255,0.85)';
                            ctx.beginPath(); ctx.arc(_swp.x, _swp.y, _rr2 * 0.28, 0, Math.PI * 2); ctx.fill();
                            ctx.fillStyle = 'rgba(210,250,255,0.95)';
                            ctx.font = '800 15px "Segoe UI", sans-serif';
                            ctx.textAlign = 'center';
                            ctx.fillText(Math.round(_wdist) + 'm', _swp.x, _swp.y - _rr2 - 9);
                            ctx.textAlign = 'left';
                        } else {
                            var _sx, _sy;
                            if (_swp && _swp.dist < VIEW_DIST * 2) {
                                _sx = _swp.x - W * 0.5; _sy = _swp.y - H * 0.5;
                            } else {
                                var _rel = Math.atan2(_wdx, _wdz) - (player.angle || 0);
                                _sx = Math.sin(_rel); _sy = -Math.cos(_rel);
                            }
                            var _ln = Math.sqrt(_sx * _sx + _sy * _sy);
                            if (_ln < 0.001) { _sx = 0; _sy = -1; _ln = 1; }
                            _sx /= _ln; _sy /= _ln;
                            var _rad = Math.min(W, H) * 0.37;
                            var _ax = W * 0.5 + _sx * _rad, _ay = H * 0.5 + _sy * _rad;
                            var _pa = Math.atan2(_sy, _sx);
                            ctx.save();
                            ctx.translate(_ax, _ay);
                            ctx.rotate(_pa);
                            ctx.fillStyle = 'rgba(40,230,255,0.28)';
                            ctx.beginPath(); ctx.moveTo(20, 0); ctx.lineTo(-12, -15); ctx.lineTo(-12, 15); ctx.closePath(); ctx.fill();
                            ctx.fillStyle = '#28e6ff';
                            ctx.beginPath(); ctx.moveTo(15, 0); ctx.lineTo(-9, -11); ctx.lineTo(-9, 11); ctx.closePath(); ctx.fill();
                            ctx.restore();
                            ctx.fillStyle = 'rgba(210,250,255,0.95)';
                            ctx.font = '800 14px "Segoe UI", sans-serif';
                            ctx.textAlign = 'center';
                            ctx.fillText(Math.round(_wdist) + 'm', _ax, _ay + 34);
                            ctx.textAlign = 'left';
                        }
                    }
                }

                if (gameMode === 'eliminator' && zone.active) {
                    var zdx = wrapDelta(player.x - zone.cx), zdz = wrapDelta(player.z - zone.cz);
                    if (zdx * zdx + zdz * zdz > zone.radius * zone.radius) {
                        var vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.max(W, H) * 0.72);
                        vg.addColorStop(0, 'rgba(255,30,30,0)');
                        vg.addColorStop(1, 'rgba(255,20,20,0.42)');
                        ctx.fillStyle = vg;
                        ctx.fillRect(0, 0, W, H);
                        ctx.fillStyle = 'rgba(255,80,80,' + (0.55 + Math.sin(time * 6) * 0.35).toFixed(3) + ')';
                        ctx.font = '800 18px "Segoe UI", sans-serif';
                        ctx.textAlign = 'center';
                        ctx.fillText('⚠ 返回安全区！', W / 2, H * 0.22);
                        ctx.textAlign = 'left';
                    }
                }

                if (player.speed > player.maxSpeed * 0.5) drawSpeedLines();
            }

            function drawLevelTag(screen, level, hp) {
                if (!screen || screen.dist > 700) return;
                var sc = screen.scale;
                if (sc < 0.55) return;
                var lv = level || 1;
                var tierCol = lv >= 16 ? '#c86bff' : lv >= 11 ? '#ffb020' : lv >= 6 ? '#4da6ff' : '#5ad85a';
                var y = screen.y - 26 * sc - 30;
                if (y < 12) return;
                var label = 'Lv.' + lv;
                ctx.font = '700 ' + Math.max(9, Math.min(15, 11 * sc)) + 'px "Segoe UI", sans-serif';
                var tw = ctx.measureText(label).width;
                /* 路过车是否可夺取：淘汰之王模式下靠近到挑战距离即显示“可夺取” */
                var seizable = gameMode === 'eliminator' && !h2h.active && !h2h.countdownActive &&
                               screen.dist < 130 && player.speed > 8;
                var seizeTxt = seizable ? '可夺取' : (screen.dist < 130 ? '正在接近…' : '');
                if (seizeTxt) {
                    ctx.font = '700 ' + Math.max(8, Math.min(12, 9.5 * sc)) + 'px "Segoe UI", sans-serif';
                    tw = Math.max(tw, ctx.measureText(seizeTxt).width);
                }
                var bw = tw + 14;
                var bh = 17;
                ctx.fillStyle = 'rgba(0,0,0,0.62)';
                ctx.beginPath();
                roundRect(ctx, screen.x - bw / 2, y, bw, bh, 5);
                ctx.fill();
                ctx.strokeStyle = tierCol;
                ctx.lineWidth = 1.5;
                ctx.stroke();
                ctx.fillStyle = tierCol;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(label, screen.x, y + bh / 2 + 0.5);
                if (hp !== null && hp !== undefined) {
                    var hpw = bw;
                    ctx.fillStyle = 'rgba(0,0,0,0.55)';
                    ctx.fillRect(screen.x - hpw / 2, y + bh + 3, hpw, 4);
                    ctx.fillStyle = hp > 0.6 ? '#5ad85a' : hp > 0.3 ? '#ffcc33' : '#ff4444';
                    ctx.fillRect(screen.x - hpw / 2, y + bh + 3, hpw * Math.max(0, Math.min(1, hp)), 4);
                }
                if (seizeTxt) {
                    var sy = y + bh + (hp !== null && hp !== undefined ? 11 : 3);
                    ctx.font = '800 ' + Math.max(8, Math.min(12, 9.5 * sc)) + 'px "Segoe UI", sans-serif';
                    var sw = ctx.measureText(seizeTxt).width + 12;
                    ctx.fillStyle = seizable ? 'rgba(20,120,60,0.85)' : 'rgba(40,40,50,0.75)';
                    ctx.beginPath();
                    roundRect(ctx, screen.x - sw / 2, sy, sw, 15, 7);
                    ctx.fill();
                    ctx.strokeStyle = seizable ? '#5aff9a' : 'rgba(255,255,255,0.3)';
                    ctx.lineWidth = 1.2;
                    ctx.stroke();
                    ctx.fillStyle = seizable ? '#c8ffdf' : 'rgba(255,255,255,0.65)';
                    ctx.fillText(seizeTxt, screen.x, sy + 7.5);
                }
                ctx.textAlign = 'left';
                ctx.textBaseline = 'alphabetic';
            }

            function drawTargetIndicator() {
                if (gameMode !== 'eliminator' || !gameActive || h2h.active || h2h.countdownActive) return;
                var best = null, bestD = Infinity;
                for (var i = 0; i < opponents.length; i++) {
                    var o = opponents[i];
                    if (!o.alive || o.inH2H) continue;
                    var tdx = wrapDelta(o.x - player.x), tdz = wrapDelta(o.z - player.z);
                    var dd = tdx * tdx + tdz * tdz;
                    if (dd < bestD) { bestD = dd; best = o; }
                }
                if (!best) return;
                var dx2 = wrapDelta(best.x - player.x), dz2 = wrapDelta(best.z - player.z);
                var cosA = Math.cos(player.angle), sinA = Math.sin(player.angle);
                var rx = dz2 * sinA - dx2 * cosA;
                var rz = dx2 * sinA + dz2 * cosA;
                var distM = Math.sqrt(bestD);
                if (rz > 5 && distM < VIEW_DIST) {
                    var sx = W / 2 + (rx / rz) * FOCAL;
                    if (sx > 70 && sx < W - 70) return;
                }
                var dirLen = Math.sqrt(rx * rx + rz * rz) || 1;
                var ux = rx / dirLen, uz = rz / dirLen;
                var R = Math.min(W, H) * 0.33;
                var ax = W / 2 + ux * R;
                var ay = H / 2 - uz * R;
                var lv = best.level || 1;
                var tierCol = lv <= 5 ? '#4be08a' : lv <= 10 ? '#58b6ff' : lv <= 15 ? '#ffd85c' : '#c07bff';
                ctx.save();
                ctx.translate(ax, ay);
                ctx.rotate(Math.atan2(-uz, ux) + Math.PI / 2);
                ctx.fillStyle = tierCol;
                ctx.globalAlpha = 0.92;
                ctx.beginPath();
                ctx.moveTo(0, -17);
                ctx.lineTo(11, 7);
                ctx.lineTo(0, 1);
                ctx.lineTo(-11, 7);
                ctx.closePath();
                ctx.fill();
                ctx.globalAlpha = 1;
                ctx.restore();
                ctx.font = 'bold 11px Arial';
                ctx.textAlign = 'center';
                ctx.fillStyle = tierCol;
                ctx.fillText('Lv.' + lv + ' · ' + Math.round(distM) + 'm', ax, ay + 26);
            }

            function drawParticles() {                for (var i = 0; i < particles.length; i++) {
                    var p = particles[i];
                    var s = worldToScreen(p.x, p.z, p.y);
                    if (!s || s.dist > VIEW_DIST) continue;
                    var growT = 1 - p.life;
                    var size = Math.min(46, Math.max(1, s.scale * p.size * 0.26 * (1 + growT * (p.grow || 0))));
                    var alpha = p.life * (p.kind === 'spark' ? 0.9 : 0.34);
                    if (s.dist > 380) alpha *= Math.max(0, 1 - (s.dist - 380) / 620);
                    if (alpha < 0.01) continue;
                    if (p.kind === 'spark') {
                        var sr2 = Math.max(1.2, size * 0.7);
                        var sg2 = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, sr2);
                        sg2.addColorStop(0, 'rgba(255,255,238,' + alpha.toFixed(3) + ')');
                        sg2.addColorStop(0.35, p.color + (alpha * 0.7).toFixed(3) + ')');
                        sg2.addColorStop(1, p.color + '0)');
                        ctx.fillStyle = sg2;
                        ctx.beginPath();
                        ctx.arc(s.x, s.y, sr2, 0, Math.PI * 2);
                        ctx.fill();
                        continue;
                    }
                    var r = size;
                    var grad = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
                    grad.addColorStop(0, p.color + (alpha * 0.78).toFixed(3) + ')');
                    grad.addColorStop(0.42, p.color + (alpha * 0.42).toFixed(3) + ')');
                    grad.addColorStop(0.72, p.color + (alpha * 0.15).toFixed(3) + ')');
                    grad.addColorStop(1, p.color + '0)');
                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            function drawTerrain() {
                var cellSize = TERRAIN_CELL;
                var range = RENDER_RANGE;
                var startX = Math.floor((camX - range * cellSize) / cellSize) * cellSize;
                var startZ = Math.floor((camZ - range * cellSize) / cellSize) * cellSize;

                var cells = [];
                for (var i = 0; i < range * 2; i++) {
                    for (var j = 0; j < range * 2; j++) {
                        var wx = startX + i * cellSize;
                        var wz = startZ + j * cellSize;
                        var cx = wx + cellSize / 2;
                        var cz = wz + cellSize / 2;
                        var ddx = cx - camX;
                        var ddz = cz - camZ;
                        var dist = Math.sqrt(ddx * ddx + ddz * ddz);
                        if (dist < VIEW_DIST * 1.2) {
                            cells.push({ wx: wx, wz: wz, dist: dist });
                        }
                    }
                }

                cells.sort(function(a, b) { return b.dist - a.dist; });

                var fr = fogArr[0], fg = fogArr[1], fb = fogArr[2];

                for (var c = 0; c < cells.length; c++) {
                    var cell = cells[c];
                    var wx2 = cell.wx;
                    var wz2 = cell.wz;

                    var p1 = worldToScreen(wx2, wz2);
                    var p2 = worldToScreen(wx2 + cellSize, wz2);
                    var p3 = worldToScreen(wx2 + cellSize, wz2 + cellSize);
                    var p4 = worldToScreen(wx2, wz2 + cellSize);

                    if (!p1 || !p2 || !p3 || !p4) continue;

                    var terrainType = getTerrainType(wx2 + cellSize / 2, wz2 + cellSize / 2);
                    var terrainInfo = TERRAIN[terrainType];

                    var hA = p1.worldY, hB = p2.worldY, hC = p3.worldY, hD = p4.worldY;
                    var nx = (hA + hD - hB - hC);
                    var nz = (hA + hB - hC - hD);
                    var ny = 2 * cellSize;
                    var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                    var diff = (nx * sunDir.x + ny * sunDir.y + nz * sunDir.z) / nl;
                    if (diff < 0) diff = 0;
                    w17Sample(wx2 + cellSize / 2, wz2 + cellSize / 2, _w17);
                    var aoK = _w17[0];
                    diff *= _w17[1];
                    var shade = ((0.45 * aoK + 0.75 * diff) * lightMul + 0.15 * aoK) * 1.22;
                    var hcC = groundH(wx2 + cellSize / 2, wz2 + cellSize / 2);
                    var rk = 1 - ((hA + hB + hC + hD) * 0.25 - hcC) * 0.02;
                    if (rk < 0.86) rk = 0.86; else if (rk > 1.14) rk = 1.14;
                    shade *= rk;
                    if (shade > 1.30) shade = 1.30;
                    if (shade < 0.20) shade = 0.20;

                    var base = getTerrainColor(wx2 + cellSize / 2, wz2 + cellSize / 2);
                    var r = base[0] * shade, g = base[1] * shade, b = base[2] * shade;

                    var avgY = (hA + hB + hC + hD) * 0.25;
                    var hB2 = avgY * 0.05;
                    r += hB2; g += hB2; b += hB2;

                    var mottle = fbm(wx2 * 0.014 + 7.7, wz2 * 0.014 + 3.3, 3) - 0.5;
                    var mo = mottle * 30;
                    r += mo; g += mo * 1.04; b += mo * 0.84;
                    var sunFace = (nx * sunDir.x + nz * sunDir.z) / (nl || 1);
                    r += sunFace * 10;
                    b -= sunFace * 8;

                    var ft = fogT(cell.dist);
                    if (ft > 0) {
                        r += (fr - r) * ft;
                        g += (fg - g) * ft;
                        b += (fb - b) * ft;
                    }

                    ctx.fillStyle = rgbStr(r, g, b);
                    ctx.beginPath();
                    ctx.moveTo(p1.x, p1.y);
                    ctx.lineTo(p2.x, p2.y);
                    ctx.lineTo(p3.x, p3.y);
                    ctx.lineTo(p4.x, p4.y);
                    ctx.closePath();
                    ctx.fill();
                    ctx.strokeStyle = ctx.fillStyle;
                    ctx.lineWidth = 1;
                    ctx.stroke();

                    var pat = terrainPatterns[terrainType];
                    if (pat && cell.dist < 620 && ft < 0.5) {
                        var texAlpha = (1 - cell.dist / 620) * 0.6 * (1 - ft);
                        if (texAlpha > 0.05) {
                            var ux = (p2.x - p1.x) / TEX_SIZE, uy = (p2.y - p1.y) / TEX_SIZE;
                            var vx = (p4.x - p1.x) / TEX_SIZE, vy = (p4.y - p1.y) / TEX_SIZE;
                            if (typeof pat.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
                                pat.setTransform(new DOMMatrix([ux, uy, vx, vy, p1.x, p1.y]));
                            }
                            ctx.globalAlpha = texAlpha;
                            ctx.fillStyle = pat;
                            ctx.beginPath();
                            ctx.moveTo(p1.x, p1.y);
                            ctx.lineTo(p2.x, p2.y);
                            ctx.lineTo(p3.x, p3.y);
                            ctx.lineTo(p4.x, p4.y);
                            ctx.closePath();
                            ctx.fill();
                            ctx.globalAlpha = 1;
                        }
                    }
                }
            }

            function drawBillboard(screen, bb) {
                if (!screen) return;
                var sc = screen.scale;
                if (sc < 0.2) return;
                var x = screen.x;
                var y = screen.y;
                var w = bb.w * sc * 0.8;
                var h = bb.h * sc * 0.8;
                if (w < 3) return;

                ctx.save();
                ctx.translate(x, y);

                ctx.fillStyle = 'rgba(0,0,0,0.4)';
                ctx.beginPath();
                ctx.ellipse(0, 0, w * 0.7, w * 0.15, 0, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = '#555555';
                ctx.fillRect(-w * 0.05, -h * 0.5, w * 0.1, h * 0.5);

                var boardGrad = ctx.createLinearGradient(-w / 2, -h, w / 2, 0);
                boardGrad.addColorStop(0, shadeColor(bb.color, 20));
                boardGrad.addColorStop(0.5, bb.color);
                boardGrad.addColorStop(1, shadeColor(bb.color, -20));
                ctx.fillStyle = boardGrad;
                ctx.fillRect(-w / 2, -h * 1.2, w, h);

                ctx.strokeStyle = 'rgba(255,255,255,0.4)';
                ctx.lineWidth = Math.max(1, w * 0.02);
                ctx.strokeRect(-w / 2, -h * 1.2, w, h);

                if (w > 20) {
                    ctx.fillStyle = '#ffffff';
                    ctx.font = 'bold ' + Math.max(6, w * 0.15) + 'px sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.shadowColor = 'rgba(0,0,0,0.8)';
                    ctx.shadowBlur = w * 0.05;
                    ctx.fillText(bb.text, 0, -h * 0.7);
                    ctx.shadowBlur = 0;
                }

                ctx.restore();
            }

            function drawTree(screen, tree) {
                if (!screen || tree.broken) return;
                var sc = screen.scale;
                if (sc < 0.3) return;
                var x = screen.x;
                var y = screen.y;
                var size = tree.height * sc * 0.5 * (tree.w || 1);
                if (size < 2) return;
                var fDist = fogT(screen.dist);
                var treeColor = fDist > 0 ? mixHex(tree.color, fogHex, fDist) : tree.color;
                var seed = tree.seed || 0;
                var type = tree.type || 'oak';

                ctx.save();
                ctx.translate(x, y);

                ctx.fillStyle = 'rgba(0,0,0,' + (0.4 * (1 - fDist) + 0.1).toFixed(3) + ')';
                ctx.beginPath();
                ctx.ellipse(0, 0, size * 0.5, size * 0.15, 0, 0, Math.PI * 2);
                ctx.fill();

                var trunkCol = fDist > 0 ? mixHex('#3a2a1a', fogHex, fDist) : '#3a2a1a';

                if (type === 'pine' || type === 'birch') {
                    ctx.fillStyle = type === 'birch'
                        ? (fDist > 0 ? mixHex('#c8c0b0', fogHex, fDist) : '#c8c0b0')
                        : trunkCol;
                    ctx.fillRect(-size * 0.06, -size * 0.9, size * 0.12, size * 1.1);
                    if (type === 'birch') {
                        ctx.fillStyle = treeColor;
                        ctx.beginPath();
                        ctx.ellipse(0, -size * 1.15, size * 0.42, size * 0.5, 0, 0, Math.PI * 2);
                        ctx.fill();
                        ctx.fillStyle = mixHex(treeColor, '#ffffff', 0.18);
                        ctx.beginPath();
                        ctx.ellipse(-size * 0.12, -size * 1.3, size * 0.26, size * 0.3, 0, 0, Math.PI * 2);
                        ctx.fill();
                    } else {
                        var tiers = 3 + ((seed | 0) % 2);
                        for (var t = 0; t < tiers; t++) {
                            var ty = -size * (0.45 + t * 0.32);
                            var tw = size * (0.62 - t * 0.11);
                            ctx.fillStyle = t % 2 === 0 ? treeColor : mixHex(treeColor, '#000000', 0.18);
                            ctx.beginPath();
                            ctx.moveTo(0, ty - size * 0.55);
                            ctx.lineTo(-tw, ty + size * 0.18);
                            ctx.lineTo(tw, ty + size * 0.18);
                            ctx.closePath();
                            ctx.fill();
                        }
                        ctx.fillStyle = mixHex(treeColor, '#ffffff', 0.22);
                        ctx.beginPath();
                        ctx.moveTo(0, -size * 1.62);
                        ctx.lineTo(-size * 0.2, -size * 1.15);
                        ctx.lineTo(size * 0.2, -size * 1.15);
                        ctx.closePath();
                        ctx.fill();
                    }
                } else if (type === 'palm') {
                    ctx.strokeStyle = trunkCol;
                    ctx.lineWidth = Math.max(1.5, size * 0.11);
                    ctx.beginPath();
                    ctx.moveTo(0, 0);
                    ctx.quadraticCurveTo(size * 0.18, -size * 0.7, size * 0.08, -size * 1.35);
                    ctx.stroke();
                    for (var fp = 0; fp < 6; fp++) {
                        var fa = (fp / 6) * Math.PI * 2 + seed;
                        var fx2 = Math.cos(fa) * size * 0.62;
                        var fy2 = -size * 1.35 + Math.sin(fa) * size * 0.22;
                        ctx.strokeStyle = fp % 2 === 0 ? treeColor : mixHex(treeColor, '#ffffff', 0.15);
                        ctx.lineWidth = Math.max(1.5, size * 0.1);
                        ctx.beginPath();
                        ctx.moveTo(size * 0.08, -size * 1.35);
                        ctx.quadraticCurveTo(fx2 * 0.5, fy2 - size * 0.2, fx2, fy2 + size * 0.12);
                        ctx.stroke();
                    }
                } else if (type === 'willow') {
                    ctx.fillStyle = trunkCol;
                    ctx.fillRect(-size * 0.07, -size * 0.75, size * 0.14, size * 0.95);
                    ctx.fillStyle = treeColor;
                    ctx.beginPath();
                    ctx.ellipse(0, -size * 1.0, size * 0.72, size * 0.5, 0, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.strokeStyle = mixHex(treeColor, '#000000', 0.2);
                    ctx.lineWidth = Math.max(1, size * 0.05);
                    for (var wd = 0; wd < 7; wd++) {
                        var wx2 = (wd / 6 - 0.5) * size * 1.2;
                        ctx.beginPath();
                        ctx.moveTo(wx2, -size * 1.1);
                        ctx.quadraticCurveTo(wx2 + size * 0.06, -size * 0.6, wx2, -size * 0.25);
                        ctx.stroke();
                    }
                    ctx.fillStyle = mixHex(treeColor, '#ffffff', 0.2);
                    ctx.beginPath();
                    ctx.ellipse(-size * 0.18, -size * 1.2, size * 0.34, size * 0.24, 0, 0, Math.PI * 2);
                    ctx.fill();
                } else if (type === 'bush') {
                    ctx.fillStyle = treeColor;
                    ctx.beginPath();
                    ctx.arc(-size * 0.3, -size * 0.3, size * 0.38, 0, Math.PI * 2);
                    ctx.arc(size * 0.3, -size * 0.28, size * 0.34, 0, Math.PI * 2);
                    ctx.arc(0, -size * 0.5, size * 0.42, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = mixHex(treeColor, '#ffffff', 0.2);
                    ctx.beginPath();
                    ctx.arc(-size * 0.1, -size * 0.6, size * 0.24, 0, Math.PI * 2);
                    ctx.fill();
                } else {
                    ctx.fillStyle = trunkCol;
                    ctx.fillRect(-size * 0.09, -size * 0.7, size * 0.18, size * 0.9);
                    var off = (seed % 10) / 10;
                    ctx.fillStyle = treeColor;
                    ctx.beginPath();
                    ctx.arc(0, -size * 0.95, size * (0.55 + off * 0.1), 0, Math.PI * 2);
                    ctx.arc(-size * 0.42, -size * 0.78, size * 0.36, 0, Math.PI * 2);
                    ctx.arc(size * 0.42, -size * 0.8, size * 0.34, 0, Math.PI * 2);
                    if (type === 'maple') ctx.arc(size * 0.1, -size * 1.3, size * 0.3, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = mixHex(treeColor, '#ffffff', 0.16);
                    ctx.beginPath();
                    ctx.arc(-size * 0.2, -size * 1.1, size * 0.32, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = mixHex(treeColor, '#ffffff', 0.3);
                    ctx.beginPath();
                    ctx.arc(-size * 0.28, -size * 1.18, size * 0.16, 0, Math.PI * 2);
                    ctx.fill();
                }

                ctx.restore();
            }

            function fillQuadPath(q) {
                ctx.beginPath();
                ctx.moveTo(q[0].x, q[0].y);
                ctx.lineTo(q[1].x, q[1].y);
                ctx.lineTo(q[2].x, q[2].y);
                ctx.lineTo(q[3].x, q[3].y);
                ctx.closePath();
            }
            function quadPt(q, u, v) {
                var tx = q[0].x + (q[1].x - q[0].x) * u, ty = q[0].y + (q[1].y - q[0].y) * u;
                var bx = q[3].x + (q[2].x - q[3].x) * u, by = q[3].y + (q[2].y - q[3].y) * u;
                return { x: tx + (bx - tx) * v, y: ty + (by - ty) * v };
            }
            function textureOnQuad(pat, quad, alpha, tilePx) {
                if (!pat || alpha <= 0.03) return;
                var minx = Math.min(quad[0].x, quad[1].x, quad[2].x, quad[3].x) - 2;
                var miny = Math.min(quad[0].y, quad[1].y, quad[2].y, quad[3].y) - 2;
                var maxx = Math.max(quad[0].x, quad[1].x, quad[2].x, quad[3].x) + 2;
                var maxy = Math.max(quad[0].y, quad[1].y, quad[2].y, quad[3].y) + 2;
                ctx.save();
                fillQuadPath(quad);
                ctx.clip();
                var s = Math.max(0.15, tilePx / 200);
                var ux = (quad[1].x - quad[0].x) / 200 * s, uy = (quad[1].y - quad[0].y) / 200 * s;
                var vx = (quad[3].x - quad[0].x) / 200 * s, vy = (quad[3].y - quad[0].y) / 200 * s;
                try {
                    if (pat.setTransform && typeof DOMMatrix !== 'undefined')
                        pat.setTransform(new DOMMatrix([ux, uy, vx, vy, quad[0].x, quad[0].y]));
                } catch (e) {}
                ctx.globalAlpha = alpha;
                ctx.fillStyle = pat;
                ctx.fillRect(minx, miny, maxx - minx, maxy - miny);
                ctx.globalAlpha = 1;
                ctx.restore();
            }

            function drawBuilding(screen, b) {
                if (!screen) return;
                var fDist = fogT(screen.dist);
                if (fDist > 0.94) return;
                var hw = b.w * 0.5, hd = b.d * 0.5;
                var rot = b.rot || 0;
                var ca = Math.cos(rot), sa = Math.sin(rot);
                var topY = b.y + b.h;
                var offs = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
                var pts = [];
                for (var i = 0; i < 4; i++) {
                    var wx = b.x + offs[i][0] * ca - offs[i][1] * sa;
                    var wz = b.z + offs[i][0] * sa + offs[i][1] * ca;
                    var pb = worldToScreen(wx, wz, groundH(wx, wz));
                    var pt = worldToScreen(wx, wz, topY);
                    if (!pb || !pt) return;
                    pts.push({ b: pb, t: pt, wx: wx, wz: wz });
                }

                ctx.save();
                ctx.fillStyle = 'rgba(0,0,0,' + (0.42 * (1 - fDist) + 0.06).toFixed(3) + ')';
                ctx.beginPath();
                ctx.ellipse(screen.x, screen.y, b.w * screen.scale * 0.6, b.w * screen.scale * 0.22, 0, 0, Math.PI * 2);
                ctx.fill();

                var bCol = fDist > 0 ? mixHex(b.color, fogHex, fDist) : b.color;
                var roofCol = fDist > 0 ? mixHex(b.roofColor, fogHex, fDist) : b.roofColor;

                var lx = -0.6, lz = -0.55;
                var faces = [];
                for (var f = 0; f < 4; f++) {
                    var a = pts[f], c = pts[(f + 1) % 4];
                    var nx = c.wz - a.wz, nz = -(c.wx - a.wx);
                    var ccx = wrapDelta((a.wx + c.wx) * 0.5 - camX);
                    var ccz = wrapDelta((a.wz + c.wz) * 0.5 - camZ);
                    if (nx * ccx + nz * ccz <= 0.001) continue;
                    var nl = Math.sqrt(nx * nx + nz * nz) || 1;
                    var lam = (nx * lx + nz * lz) / nl;
                    faces.push({ a: a, c: c, depth: (a.b.dist + c.b.dist) * 0.5, bright: 0.6 + 0.45 * Math.max(0, lam) });
                }
                faces.sort(function(p, q) { return q.depth - p.depth; });

                var wallPat = b.wallTex ? getPhotoPattern(b.wallTex) : null;
                for (var k = 0; k < faces.length; k++) {
                    var fc = faces[k];
                    var quad = [fc.a.t, fc.c.t, fc.c.b, fc.a.b];
                    ctx.fillStyle = shadeColor(bCol, Math.round((fc.bright - 0.85) * 90));
                    fillQuadPath(quad);
                    ctx.fill();
                    if (wallPat && fDist < 0.62) textureOnQuad(wallPat, quad, 0.46 * (1 - fDist), b.w * 2.2);

                    var rows = Math.max(1, Math.min(14, b.floors));
                    var cols = Math.max(1, Math.min(10, b.windowCols));
                    for (var r = 0; r < rows; r++) {
                        for (var cc = 0; cc < cols; cc++) {
                            var u0 = 0.1 + (cc / cols) * 0.8, u1 = u0 + (0.8 / cols) * 0.52;
                            var v0 = 0.07 + (r / rows) * 0.82, v1 = v0 + (0.82 / rows) * 0.5;
                            if (v1 > 0.94) continue;
                            var lit = ((r * 7 + cc * 3) % 5) === 0;
                            if (lit && nightGlow > 0.3) {
                                ctx.fillStyle = b.windowColor;
                                ctx.shadowColor = b.windowColor;
                                ctx.shadowBlur = Math.min(10, screen.scale * 6);
                            } else {
                                ctx.fillStyle = shadeColor(bCol, -62);
                                ctx.shadowBlur = 0;
                            }
                            var wq = [quadPt(quad, u0, v0), quadPt(quad, u1, v0),
                                      quadPt(quad, u1, v1), quadPt(quad, u0, v1)];
                            fillQuadPath(wq);
                            ctx.fill();
                            ctx.shadowBlur = 0;
                        }
                    }
                    ctx.strokeStyle = 'rgba(0,0,0,0.3)';
                    ctx.lineWidth = 1;
                    fillQuadPath(quad);
                    ctx.stroke();
                    if (k === 0 && rows >= 1) {
                        var dq = [quadPt(quad, 0.42, 0.74), quadPt(quad, 0.58, 0.74),
                                  quadPt(quad, 0.58, 0.99), quadPt(quad, 0.42, 0.99)];
                        ctx.fillStyle = shadeColor(bCol, -70);
                        fillQuadPath(dq);
                        ctx.fill();
                    }
                }

                var pitched = (b.style === 'house' || b.style === 'villa');
                var roofQuad = [pts[0].t, pts[1].t, pts[2].t, pts[3].t];
                if (camY > topY + 0.5) {
                    ctx.fillStyle = shadeColor(roofCol, -4);
                    fillQuadPath(roofQuad);
                    ctx.fill();
                    textureOnQuad(getPhotoPattern('roof_tile'), roofQuad, 0.4 * (1 - fDist), b.w * 1.6);
                    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
                    ctx.lineWidth = 1;
                    fillQuadPath(roofQuad);
                    ctx.stroke();
                }
                if (pitched) {
                    var rise = b.h * 0.32;
                    var rA = worldToScreen(b.x - hw * ca, b.z - hw * sa, topY + rise);
                    var rB = worldToScreen(b.x + hw * ca, b.z + hw * sa, topY + rise);
                    if (rA && rB) {
                        var slopes = [
                            [pts[0].t, pts[1].t, rB, rA],
                            [pts[3].t, pts[2].t, rB, rA]
                        ];
                        for (var si = 0; si < 2; si++) {
                            var sq = slopes[si];
                            ctx.fillStyle = si === 0 ? mixHex(roofCol, '#ffffff', 0.16) : shadeColor(roofCol, -18);
                            fillQuadPath(sq);
                            ctx.fill();
                            textureOnQuad(getPhotoPattern('roof_tile'), sq, 0.42 * (1 - fDist), b.w * 1.4);
                        }
                        var g1 = [pts[0].t, rA, pts[3].t];
                        var g2 = [pts[1].t, rB, pts[2].t];
                        ctx.fillStyle = shadeColor(bCol, -12);
                        for (var gi = 0; gi < 2; gi++) {
                            var gq = gi === 0 ? g1 : g2;
                            ctx.beginPath();
                            ctx.moveTo(gq[0].x, gq[0].y);
                            ctx.lineTo(gq[1].x, gq[1].y);
                            ctx.lineTo(gq[2].x, gq[2].y);
                            ctx.closePath();
                            ctx.fill();
                        }
                    }
                } else if (fDist < 0.6) {
                    ctx.strokeStyle = shadeColor(roofCol, 14);
                    ctx.lineWidth = Math.max(1, screen.scale * 0.5);
                    fillQuadPath(roofQuad);
                    ctx.stroke();
                }

                ctx.restore();
            }

            function drawZoneRing() {
                var zdx = wrapDelta(player.x - zone.cx), zdz = wrapDelta(player.z - zone.cz);
                var pcDist = Math.sqrt(zdx * zdx + zdz * zdz);
                var edgeDist = zone.radius - pcDist;
                var outside = edgeDist < 0;
                var d = Math.abs(edgeDist);
                if (!outside && d > 1500) return;
                var near = 1 - Math.min(1, d / 1500);
                var glowA = outside ? 0.26 : 0.04 + 0.14 * near;
                var coreA = outside ? 0.5 : 0.08 + 0.3 * near;

                var segments = 64;
                var points = [];
                for (var i = 0; i <= segments; i++) {
                    var a = (i / segments) * Math.PI * 2;
                    var wx = zone.cx + Math.cos(a) * zone.radius;
                    var wz = zone.cz + Math.sin(a) * zone.radius;
                    points.push(worldToScreen(wx, wz));
                }

                function ringPath() {
                    ctx.beginPath();
                    var started = false, px = 0, py = 0;
                    for (var j = 0; j < points.length; j++) {
                        var p = points[j];
                        if (!p) { started = false; continue; }
                        if (started) {
                            var sdx = p.x - px, sdy = p.y - py;
                            if (sdx * sdx + sdy * sdy > (W * 1.2) * (W * 1.2)) started = false;
                        }
                        if (!started) { ctx.moveTo(p.x, p.y); started = true; }
                        else ctx.lineTo(p.x, p.y);
                        px = p.x; py = p.y;
                    }
                }

                ctx.lineCap = 'round';
                ctx.strokeStyle = 'rgba(255, 170, 60, ' + glowA.toFixed(3) + ')';
                ctx.lineWidth = 8;
                ringPath();
                ctx.stroke();

                ctx.strokeStyle = outside
                    ? 'rgba(255, 90, 60, ' + coreA.toFixed(3) + ')'
                    : 'rgba(255, 165, 70, ' + coreA.toFixed(3) + ')';
                ctx.lineWidth = 2;
                ringPath();
                ctx.stroke();
            }

            function drawFinalTarget() {
                var s = worldToScreen(finalShowdown.centerX, finalShowdown.centerZ);
                if (!s) return;
                var pulse = 1 + Math.sin(time * 4) * 0.2;
                var r = Math.max(20, s.scale * 8) * pulse;

                var beamGrad = ctx.createLinearGradient(s.x, s.y - r * 20, s.x, s.y);
                beamGrad.addColorStop(0, 'rgba(255, 220, 0, 0)');
                beamGrad.addColorStop(0.5, 'rgba(255, 220, 0, 0.15)');
                beamGrad.addColorStop(1, 'rgba(255, 220, 0, 0.8)');
                ctx.fillStyle = beamGrad;
                ctx.fillRect(s.x - r, s.y - r * 20, r * 2, r * 20);

                ctx.strokeStyle = 'rgba(255, 220, 0, 0.5)';
                ctx.lineWidth = 20;
                ctx.beginPath();
                ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
                ctx.stroke();

                ctx.strokeStyle = '#ffdd00';
                ctx.lineWidth = 5;
                ctx.beginPath();
                ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
                ctx.stroke();

                ctx.fillStyle = '#ffdd00';
                ctx.beginPath();
                ctx.arc(s.x, s.y, r * 0.18, 0, Math.PI * 2);
                ctx.fill();
            }

            function drawDrop(screen) {
                var sc = screen.scale;
                if (sc < 1) return;
                var pulse = 1 + Math.sin(time * 4) * 0.2;
                var r = Math.max(3, sc * 0.9) * pulse;

                var grad = ctx.createRadialGradient(screen.x, screen.y - r, 0, screen.x, screen.y - r, r * 4);
                grad.addColorStop(0, 'rgba(220, 120, 255, 0.95)');
                grad.addColorStop(0.4, 'rgba(170, 68, 255, 0.5)');
                grad.addColorStop(1, 'rgba(170, 68, 255, 0)');
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(screen.x, screen.y - r, r * 4, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = '#dd88ff';
                ctx.beginPath();
                ctx.arc(screen.x, screen.y - r, r * 0.5, 0, Math.PI * 2);
                ctx.fill();
            }

            function drawTarget(screen) {
                var sc = screen.scale;
                if (sc < 1) return;
                var pulse = 1 + Math.sin(time * 5) * 0.15;
                var r = Math.max(5, sc * 1.8) * pulse;

                ctx.strokeStyle = 'rgba(255, 50, 50, 0.35)';
                ctx.lineWidth = 10;
                ctx.beginPath();
                ctx.arc(screen.x, screen.y, r, 0, Math.PI * 2);
                ctx.stroke();

                ctx.strokeStyle = '#ff3333';
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(screen.x, screen.y, r, 0, Math.PI * 2);
                ctx.stroke();

                ctx.fillStyle = '#ff3333';
                ctx.beginPath();
                ctx.arc(screen.x, screen.y, r * 0.3, 0, Math.PI * 2);
                ctx.fill();

                /* 过杆点：在航点上叠加立柱 + 横杆，一眼看出要从杆下穿过 */
                if (levelGoal && levelGoal.type === 'gate') {
                    var gw = Math.max(14, r * 2.2);
                    ctx.strokeStyle = '#e8eefc';
                    ctx.lineWidth = Math.max(2, r * 0.28);
                    ctx.beginPath();
                    ctx.moveTo(screen.x - gw, screen.y + r * 1.7);
                    ctx.lineTo(screen.x - gw, screen.y - r * 0.9);
                    ctx.moveTo(screen.x + gw, screen.y + r * 1.7);
                    ctx.lineTo(screen.x + gw, screen.y - r * 0.9);
                    ctx.stroke();
                    ctx.strokeStyle = '#ffd257';
                    ctx.lineWidth = Math.max(3, r * 0.42);
                    ctx.beginPath();
                    ctx.moveTo(screen.x - gw, screen.y - r * 0.9);
                    ctx.lineTo(screen.x + gw, screen.y - r * 0.9);
                    ctx.stroke();
                }
            }

            function drawCar3D(screen, color, isPlayer, isRemote, config) {
                if (!screen) return;
                var sc = screen.scale;
                if (sc < (gameMode === 'eliminator' ? 0.4 : 0.6)) return;
                if (!config) config = CAR_PACKS[0];

                if (isPlayer && player.customColor) {
                    color = player.customColor;
                }

                var carFog = fogT(screen.dist);
                if (carFog > 0) color = mixHex(color, fogHex, carFog);

                var carScale = (gameMode === 'eliminator' && !isPlayer) ? 1.55 : 1.0;
                var w = sc * config.bodyW * 0.5 * carScale;
                var h = sc * config.bodyL * 0.5 * carScale;
                if (w < 3) w = 3;
                if (h < 4) h = 4;

                var suspOffset = isPlayer ? player.suspension * h * 0.06 : 0;

                ctx.save();
                ctx.translate(screen.x, screen.y + suspOffset);

                if (isPlayer && player.airborne) {
                    ctx.rotate(-player.pitchAngle * 0.2);
                }

                var shadowGrad = ctx.createRadialGradient(0, h * 0.5, 0, 0, h * 0.5, w * 0.8);
                shadowGrad.addColorStop(0, 'rgba(0,0,0,0.55)');
                shadowGrad.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = shadowGrad;
                ctx.beginPath();
                ctx.ellipse(0, h * 0.5, w * 0.8, h * 0.15, 0, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = 'rgba(0,0,0,0.8)';
                ctx.fillRect(-w * 0.45, h * 0.22, w * 0.9, h * 0.22);

                var wheelW = w * 0.16;
                var wheelH = h * 0.26;
                ctx.fillStyle = '#080808';
                ctx.beginPath();
                roundRect(ctx, -w * 0.56, h * 0.12, wheelW, wheelH, 3);
                ctx.fill();
                ctx.beginPath();
                roundRect(ctx, w * 0.4, h * 0.12, wheelW, wheelH, 3);
                ctx.fill();

                ctx.fillStyle = 'rgba(220, 220, 220, 0.35)';
                ctx.beginPath();
                ctx.arc(-w * 0.48, h * 0.25, wheelW * 0.3, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                ctx.arc(w * 0.48, h * 0.25, wheelW * 0.3, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = shadeColor(color, -50);
                ctx.fillRect(-w * 0.5, h * 0.15, w, h * 0.13);

                var bodyGrad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
                bodyGrad.addColorStop(0, shadeColor(color, 55));
                bodyGrad.addColorStop(0.15, shadeColor(color, 30));
                bodyGrad.addColorStop(0.5, color);
                bodyGrad.addColorStop(0.85, shadeColor(color, -30));
                bodyGrad.addColorStop(1, shadeColor(color, -55));
                ctx.fillStyle = bodyGrad;
                ctx.beginPath();
                roundRect(ctx, -w / 2, -h * 0.26, w, h * 0.65, w * 0.12);
                ctx.fill();

                if (sc > 1.4) {
                    ctx.save();
                    ctx.beginPath();
                    roundRect(ctx, -w / 2, -h * 0.26, w, h * 0.65, w * 0.12);
                    ctx.clip();
                    if (paintOverlay('car_paint', 0.16, w * 1.7, -w / 2, -h * 0.26)) {
                        ctx.fillRect(-w / 2, -h * 0.26, w, h * 0.65);
                        ctx.globalAlpha = 1;
                    }
                    ctx.restore();
                }

                ctx.fillStyle = 'rgba(255,255,255,0.3)';
                ctx.fillRect(-w * 0.47, -h * 0.22, w * 0.03, h * 0.55);
                ctx.fillRect(w * 0.44, -h * 0.22, w * 0.03, h * 0.55);

                var roofGrad = ctx.createLinearGradient(0, -h * 0.55, 0, -h * 0.1);
                roofGrad.addColorStop(0, shadeColor(color, 75));
                roofGrad.addColorStop(0.4, shadeColor(color, 40));
                roofGrad.addColorStop(1, shadeColor(color, -15));
                ctx.fillStyle = roofGrad;

                if (config.roofStyle === 'round') {
                    ctx.beginPath();
                    ctx.ellipse(0, -h * 0.35, w * 0.36, h * 0.24, 0, 0, Math.PI * 2);
                    ctx.fill();
                } else if (config.roofStyle === 'box') {
                    ctx.beginPath();
                    roundRect(ctx, -w * 0.4, -h * 0.55, w * 0.8, h * 0.42, w * 0.05);
                    ctx.fill();
                } else {
                    ctx.beginPath();
                    roundRect(ctx, -w * 0.38, -h * 0.5, w * 0.76, h * 0.38, w * 0.16);
                    ctx.fill();
                }

                ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
                if (config.roofStyle === 'round') {
                    ctx.beginPath();
                    ctx.ellipse(-w * 0.12, -h * 0.42, w * 0.14, h * 0.08, 0, 0, Math.PI * 2);
                    ctx.fill();
                } else {
                    ctx.beginPath();
                    roundRect(ctx, -w * 0.32, -h * 0.52, w * 0.28, h * 0.2, w * 0.07);
                    ctx.fill();
                }

                var windowGrad = ctx.createLinearGradient(0, -h * 0.42, 0, -h * 0.15);
                windowGrad.addColorStop(0, 'rgba(6, 14, 32, 0.99)');
                windowGrad.addColorStop(0.35, 'rgba(18, 32, 55, 0.97)');
                windowGrad.addColorStop(1, 'rgba(45, 60, 90, 0.93)');
                ctx.fillStyle = windowGrad;
                ctx.beginPath();
                ctx.moveTo(-w * 0.33, -h * 0.44);
                ctx.lineTo(w * 0.33, -h * 0.44);
                ctx.lineTo(w * 0.38, -h * 0.16);
                ctx.lineTo(-w * 0.38, -h * 0.16);
                ctx.closePath();
                ctx.fill();

                ctx.fillStyle = 'rgba(180, 220, 255, 0.3)';
                ctx.beginPath();
                ctx.moveTo(-w * 0.3, -h * 0.42);
                ctx.lineTo(-w * 0.05, -h * 0.42);
                ctx.lineTo(-w * 0.1, -h * 0.2);
                ctx.lineTo(-w * 0.35, -h * 0.2);
                ctx.closePath();
                ctx.fill();

                var lightSize = Math.max(1.5, sc * 0.07);
                if (config.tailStyle === 'led') {
                    ctx.fillStyle = 'rgba(255, 40, 40, 0.45)';
                    ctx.fillRect(-w * 0.48, h * -0.01, w * 0.96, lightSize * 1.5);
                    ctx.fillStyle = '#ff2222';
                    ctx.fillRect(-w * 0.42, h * 0.02, w * 0.84, lightSize * 0.4);
                    for (var ld = 0; ld < 12; ld++) {
                        var lx = -w * 0.42 + (ld / 11) * w * 0.84;
                        ctx.fillStyle = 'rgba(255, 220, 220, 0.85)';
                        ctx.beginPath();
                        ctx.arc(lx, h * 0.02 + lightSize * 0.2, lightSize * 0.09, 0, Math.PI * 2);
                        ctx.fill();
                    }
                } else if (config.tailStyle === 'quad') {
                    for (var q = 0; q < 4; q++) {
                        var qx = q < 2 ? -w * 0.38 + q * w * 0.13 : w * 0.25 + (q - 2) * w * 0.13;
                        ctx.fillStyle = 'rgba(255, 50, 50, 0.45)';
                        ctx.beginPath();
                        ctx.arc(qx, h * 0.02, lightSize * 2, 0, Math.PI * 2);
                        ctx.fill();
                        ctx.fillStyle = '#ff2222';
                        ctx.beginPath();
                        ctx.arc(qx, h * 0.02, lightSize * 0.85, 0, Math.PI * 2);
                        ctx.fill();
                        ctx.fillStyle = 'rgba(255, 220, 220, 0.85)';
                        ctx.beginPath();
                        ctx.arc(qx, h * 0.02, lightSize * 0.3, 0, Math.PI * 2);
                        ctx.fill();
                    }
                } else {
                    ctx.fillStyle = 'rgba(255, 40, 40, 0.5)';
                    ctx.beginPath();
                    ctx.arc(-w * 0.35, h * 0.02, lightSize * 4, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.beginPath();
                    ctx.arc(w * 0.35, h * 0.02, lightSize * 4, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = '#ff2222';
                    ctx.beginPath();
                    ctx.arc(-w * 0.35, h * 0.02, lightSize, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.beginPath();
                    ctx.arc(w * 0.35, h * 0.02, lightSize, 0, Math.PI * 2);
                    ctx.fill();
                }

                if (config.spoiler) {
                    ctx.fillStyle = shadeColor(color, -40);
                    ctx.fillRect(-w * 0.45, -h * 0.3, w * 0.9, h * 0.06);
                }

                if (nightGlow > 0.15) {
                    var tg = ctx.createRadialGradient(0, h * 0.02, 0, 0, h * 0.02, w * 0.55);
                    tg.addColorStop(0, 'rgba(255,30,30,' + (0.5 * nightGlow).toFixed(3) + ')');
                    tg.addColorStop(1, 'rgba(255,30,30,0)');
                    ctx.fillStyle = tg;
                    ctx.fillRect(-w * 0.6, -h * 0.2, w * 1.2, h * 0.5);
                }

                ctx.fillStyle = '#f0f0f0';
                ctx.fillRect(-w * 0.13, h * 0.1, w * 0.26, h * 0.06);
                ctx.fillStyle = '#333';
                ctx.fillRect(-w * 0.1, h * 0.12, w * 0.2, h * 0.02);

                for (var e = 0; e < config.exhausts; e++) {
                    var ex = (e - (config.exhausts - 1) / 2) * w * 0.12;
                    ctx.fillStyle = '#222';
                    ctx.fillRect(ex - w * 0.03, h * 0.33, w * 0.06, h * 0.05);
                    ctx.fillStyle = '#777';
                    ctx.fillRect(ex - w * 0.02, h * 0.33, w * 0.02, h * 0.05);
                }

                if (isPlayer) {
                    var ms = Math.max(2, sc * 0.09);
                    ctx.fillStyle = 'rgba(255,170,0,0.4)';
                    ctx.beginPath();
                    ctx.arc(0, -h * 0.62, ms * 3, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = '#ffaa00';
                    ctx.beginPath();
                    ctx.arc(0, -h * 0.62, ms, 0, Math.PI * 2);
                    ctx.fill();
                } else if (isRemote) {
                    var ms2 = Math.max(1.5, sc * 0.07);
                    ctx.fillStyle = 'rgba(100, 220, 255, 0.35)';
                    ctx.beginPath();
                    ctx.arc(0, -h * 0.62, ms2 * 2.5, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = '#66ddff';
                    ctx.beginPath();
                    ctx.arc(0, -h * 0.62, ms2, 0, Math.PI * 2);
                    ctx.fill();
                }

                ctx.restore();
            }

            function drawCockpitOverlay() {
                var color = player.customColor || player.color || '#aa2233';
                if (camView === 1) {
                    var hoodH = H * 0.15;
                    var grd = ctx.createLinearGradient(0, H - hoodH, 0, H);
                    grd.addColorStop(0, shadeColor(color, -15));
                    grd.addColorStop(0.45, color);
                    grd.addColorStop(1, shadeColor(color, -48));
                    ctx.fillStyle = grd;
                    ctx.beginPath();
                    ctx.moveTo(W * 0.06, H);
                    ctx.lineTo(W * 0.23, H - hoodH * 0.7);
                    ctx.quadraticCurveTo(W * 0.5, H - hoodH, W * 0.77, H - hoodH * 0.7);
                    ctx.lineTo(W * 0.94, H);
                    ctx.closePath();
                    ctx.fill();
                    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.moveTo(W * 0.5, H - hoodH * 0.97);
                    ctx.lineTo(W * 0.5, H);
                    ctx.stroke();
                    ctx.fillStyle = 'rgba(0,0,0,0.4)';
                    roundRect(ctx, W * 0.42, H - hoodH * 0.55, W * 0.16, hoodH * 0.2, 4);
                    ctx.fill();
                } else {
                    var dashH = H * 0.20;
                    var dg = ctx.createLinearGradient(0, H - dashH, 0, H);
                    dg.addColorStop(0, '#1a1c22');
                    dg.addColorStop(1, '#0a0b0e');
                    ctx.fillStyle = dg;
                    ctx.beginPath();
                    ctx.moveTo(0, H);
                    ctx.lineTo(0, H - dashH * 0.55);
                    ctx.quadraticCurveTo(W * 0.5, H - dashH, W, H - dashH * 0.55);
                    ctx.lineTo(W, H);
                    ctx.closePath();
                    ctx.fill();
                    var pr = Math.min(W, H) * 0.055;
                    for (var s = 0; s < 2; s++) {
                        var px = W * (s ? 0.62 : 0.38), py = H - dashH * 0.42;
                        ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2);
                        ctx.fillStyle = '#05060a'; ctx.fill();
                        ctx.strokeStyle = 'rgba(255,255,255,0.3)'; ctx.lineWidth = 2; ctx.stroke();
                        var val = s ? Math.abs(player.speed) / player.maxSpeed : player.engineRPM / 7500;
                        var ang = Math.PI * 0.75 + Math.min(1, val) * Math.PI * 1.5;
                        ctx.strokeStyle = s ? '#7fd4ff' : '#ff6a3c';
                        ctx.lineWidth = 2.5;
                        ctx.beginPath(); ctx.moveTo(px, py);
                        ctx.lineTo(px + Math.cos(ang) * pr * 0.8, py + Math.sin(ang) * pr * 0.8);
                        ctx.stroke();
                    }
                    ctx.strokeStyle = '#14161c';
                    ctx.lineWidth = Math.min(W, H) * 0.035;
                    ctx.beginPath();
                    ctx.arc(W * 0.5, H + dashH * 0.35, Math.min(W, H) * 0.24, Math.PI * 1.15, Math.PI * 1.85);
                    ctx.stroke();
                    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
                    ctx.lineWidth = 2;
                    ctx.stroke();
                    var mw = W * 0.11, mh = mw * 0.3;
                    ctx.fillStyle = '#101318';
                    roundRect(ctx, W * 0.5 - mw * 0.5, H * 0.06, mw, mh, 5);
                    ctx.fill();
                    var mg = ctx.createLinearGradient(0, H * 0.06, 0, H * 0.06 + mh);
                    mg.addColorStop(0, '#8fb8d8'); mg.addColorStop(1, '#3a5570');
                    ctx.fillStyle = mg;
                    roundRect(ctx, W * 0.5 - mw * 0.44, H * 0.06 + mh * 0.15, mw * 0.88, mh * 0.7, 3);
                    ctx.fill();
                }
            }

            function drawPlayerCar() {
                if (camView !== 0) { drawCockpitOverlay(); return; }
                var cx = W / 2;
                var cy = H * 0.76;
                var config = player.carConfig;
                var color = player.customColor || player.color;
                var speedRatio = Math.abs(player.speed) / player.maxSpeed;
                var scale = 1.16 + speedRatio * 0.08;

                var w = 82 * config.bodyW / 2 * scale;
                var h = 115 * config.bodyL / 4 * scale;

                var suspY = player.suspension * h * 0.06;
                var airY = player.airborne ? (player.y - groundH(player.x, player.z)) * 2 : 0;
                if (airY > 40) airY = 40;

                ctx.save();
                ctx.translate(cx, cy + suspY - airY);

                if (Math.abs(player.pitchAngle) > 0.05) {
                    ctx.rotate(-player.pitchAngle * 0.24);
                }
                if (Math.abs(player.rollAngle) > 0.01) {
                    ctx.rotate(-player.rollAngle * 0.16);
                }
                if (Math.abs(player.driftYaw) > 0.004) ctx.rotate(-player.driftYaw);

                var shadowGrad = ctx.createRadialGradient(0, h * 0.42 + airY, 0, 0, h * 0.42 + airY, w * 0.85);
                shadowGrad.addColorStop(0, 'rgba(0,0,0,0.6)');
                shadowGrad.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = shadowGrad;
                ctx.beginPath();
                ctx.ellipse(0, h * 0.42 + airY, w * 0.85, h * 0.12, 0, 0, Math.PI * 2);
                ctx.fill();

                if (nightGlow > 0.2 && !player.airborne) {
                    var beamLen = h * 3.2;
                    var beamGrad = ctx.createLinearGradient(0, -h * 0.3, 0, -h * 0.3 - beamLen);
                    beamGrad.addColorStop(0, 'rgba(255,244,200,' + (0.4 * nightGlow).toFixed(3) + ')');
                    beamGrad.addColorStop(0.5, 'rgba(255,244,200,' + (0.16 * nightGlow).toFixed(3) + ')');
                    beamGrad.addColorStop(1, 'rgba(255,244,200,0)');
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(-W, HORIZON_Y - (cy + suspY - airY), W * 3, H * 2);
                    ctx.clip();
                    ctx.fillStyle = beamGrad;
                    ctx.beginPath();
                    ctx.moveTo(-w * 0.32, -h * 0.3);
                    ctx.lineTo(w * 0.32, -h * 0.3);
                    ctx.lineTo(w * 0.95, -h * 0.3 - beamLen);
                    ctx.lineTo(-w * 0.95, -h * 0.3 - beamLen);
                    ctx.closePath();
                    ctx.fill();
                    var lampG = ctx.createRadialGradient(0, -h * 0.3, 0, 0, -h * 0.3, w * 0.5);
                    lampG.addColorStop(0, 'rgba(255,250,220,' + (0.75 * nightGlow).toFixed(3) + ')');
                    lampG.addColorStop(1, 'rgba(255,250,220,0)');
                    ctx.fillStyle = lampG;
                    ctx.beginPath();
                    ctx.ellipse(0, -h * 0.3, w * 0.5, h * 0.12, 0, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.restore();
                }

                ctx.fillStyle = 'rgba(0,0,0,0.85)';
                roundRect(ctx, -w * 0.44, h * 0.2, w * 0.88, h * 0.2, w * 0.04);
                ctx.fill();

                var wheelW = w * 0.17;
                var wheelH = h * 0.26;
                var wheelTop = h * 0.12;
                var hubY = wheelTop + wheelH * 0.52;
                var rimR = wheelW * 0.34;
                var spin = player.wheelSpin;

                var bodyGrad = ctx.createLinearGradient(0, -h * 0.28, 0, h * 0.4);
                bodyGrad.addColorStop(0, shadeColor(color, 48));
                bodyGrad.addColorStop(0.22, shadeColor(color, 18));
                bodyGrad.addColorStop(0.55, color);
                bodyGrad.addColorStop(0.85, shadeColor(color, -34));
                bodyGrad.addColorStop(1, shadeColor(color, -58));
                ctx.fillStyle = bodyGrad;
                ctx.beginPath();
                roundRect(ctx, -w * 0.5, -h * 0.27, w, h * 0.66, w * 0.1);
                ctx.fill();

                ctx.save();
                ctx.beginPath();
                roundRect(ctx, -w * 0.5, -h * 0.27, w, h * 0.66, w * 0.1);
                ctx.clip();
                if (paintOverlay('car_paint', 0.17, w * 1.7, -w * 0.5, -h * 0.27)) {
                    ctx.fillRect(-w * 0.5, -h * 0.27, w, h * 0.66);
                    ctx.globalAlpha = 1;
                }
                if (paintOverlay('road_grime', 0.22, w * 1.3, -w * 0.5, h * 0.04)) {
                    ctx.fillRect(-w * 0.5, h * 0.04, w, h * 0.35);
                    ctx.globalAlpha = 1;
                }
                ctx.restore();

                ctx.fillStyle = shadeColor(color, -62);
                roundRect(ctx, -w * 0.5, h * 0.13, w, h * 0.15, w * 0.06);
                ctx.fill();
                ctx.save();
                roundRect(ctx, -w * 0.46, h * 0.17, w * 0.92, h * 0.12, w * 0.04);
                ctx.clip();
                ctx.fillStyle = 'rgba(0,0,0,0.55)';
                ctx.fillRect(-w * 0.46, h * 0.17, w * 0.92, h * 0.12);
                if (paintOverlay('carbon_weave', 0.5, w * 0.55, -w * 0.46, h * 0.17)) {
                    ctx.fillRect(-w * 0.46, h * 0.17, w * 0.92, h * 0.12);
                    ctx.globalAlpha = 1;
                }
                ctx.restore();
                ctx.fillStyle = 'rgba(0,0,0,0.55)';
                for (var df = -2; df <= 2; df++) {
                    ctx.fillRect(df * w * 0.085 - w * 0.012, h * 0.2, w * 0.024, h * 0.075);
                }

                ctx.fillStyle = 'rgba(255,255,255,0.22)';
                roundRect(ctx, -w * 0.42, -h * 0.25, w * 0.84, h * 0.028, h * 0.014);
                ctx.fill();

                ctx.strokeStyle = 'rgba(0,0,0,0.32)';
                ctx.lineWidth = Math.max(1, w * 0.012);
                ctx.beginPath();
                ctx.moveTo(-w * 0.3, -h * 0.24); ctx.lineTo(-w * 0.3, h * 0.1);
                ctx.moveTo(w * 0.3, -h * 0.24); ctx.lineTo(w * 0.3, h * 0.1);
                ctx.moveTo(-w * 0.3, -h * 0.24); ctx.lineTo(w * 0.3, -h * 0.24);
                ctx.stroke();

                ctx.fillStyle = 'rgba(255,255,255,0.16)';
                ctx.fillRect(-w * 0.48, -h * 0.055, w * 0.96, h * 0.016);
                ctx.fillStyle = 'rgba(0,0,0,0.28)';
                ctx.fillRect(-w * 0.48, -h * 0.039, w * 0.96, h * 0.014);

                ctx.fillStyle = 'rgba(255,255,255,0.32)';
                ctx.fillRect(-w * 0.47, -h * 0.21, w * 0.03, h * 0.5);
                ctx.fillRect(w * 0.44, -h * 0.21, w * 0.03, h * 0.5);

                var braking = keys.brake && player.speed > 5;
                var reversing = player.speed < -0.5;

                var roofGrad = ctx.createLinearGradient(0, -h * 0.58, 0, -h * 0.12);
                roofGrad.addColorStop(0, shadeColor(color, 70));
                roofGrad.addColorStop(0.45, shadeColor(color, 34));
                roofGrad.addColorStop(1, shadeColor(color, -18));
                ctx.fillStyle = roofGrad;

                if (config.roofStyle === 'round') {
                    ctx.beginPath();
                    ctx.ellipse(0, -h * 0.36, w * 0.37, h * 0.25, 0, 0, Math.PI * 2);
                    ctx.fill();
                } else if (config.roofStyle === 'box') {
                    ctx.beginPath();
                    roundRect(ctx, -w * 0.41, -h * 0.57, w * 0.82, h * 0.44, w * 0.05);
                    ctx.fill();
                } else {
                    ctx.beginPath();
                    roundRect(ctx, -w * 0.39, -h * 0.52, w * 0.78, h * 0.4, w * 0.15);
                    ctx.fill();
                }

                ctx.fillStyle = 'rgba(255,255,255,0.18)';
                if (config.roofStyle === 'round') {
                    ctx.beginPath();
                    ctx.ellipse(-w * 0.1, -h * 0.46, w * 0.16, h * 0.06, -0.2, 0, Math.PI * 2);
                    ctx.fill();
                } else {
                    roundRect(ctx, -w * 0.3, -h * 0.54, w * 0.5, h * 0.05, w * 0.025);
                    ctx.fill();
                }

                ctx.fillStyle = shadeColor(color, -26);
                ctx.beginPath();
                ctx.moveTo(-w * 0.39, -h * 0.42);
                ctx.lineTo(-w * 0.31, -h * 0.5);
                ctx.lineTo(-w * 0.3, -h * 0.17);
                ctx.lineTo(-w * 0.38, -h * 0.17);
                ctx.closePath();
                ctx.fill();
                ctx.beginPath();
                ctx.moveTo(w * 0.39, -h * 0.42);
                ctx.lineTo(w * 0.31, -h * 0.5);
                ctx.lineTo(w * 0.3, -h * 0.17);
                ctx.lineTo(w * 0.38, -h * 0.17);
                ctx.closePath();
                ctx.fill();

                var windowGrad = ctx.createLinearGradient(0, -h * 0.46, 0, -h * 0.15);
                windowGrad.addColorStop(0, 'rgba(8, 16, 34, 0.99)');
                windowGrad.addColorStop(0.4, 'rgba(22, 38, 62, 0.97)');
                windowGrad.addColorStop(1, 'rgba(52, 70, 100, 0.94)');
                ctx.fillStyle = windowGrad;
                ctx.beginPath();
                ctx.moveTo(-w * 0.31, -h * 0.46);
                ctx.lineTo(w * 0.31, -h * 0.46);
                ctx.lineTo(w * 0.3, -h * 0.17);
                ctx.lineTo(-w * 0.3, -h * 0.17);
                ctx.closePath();
                ctx.fill();
                ctx.strokeStyle = 'rgba(255,255,255,0.1)';
                ctx.lineWidth = 1;
                for (var dfr = 1; dfr <= 4; dfr++) {
                    var dy2 = -h * 0.46 + (h * 0.29) * (dfr / 5);
                    ctx.beginPath();
                    ctx.moveTo(-w * 0.3, dy2);
                    ctx.lineTo(w * 0.3, dy2);
                    ctx.stroke();
                }

                ctx.fillStyle = 'rgba(180, 220, 255, 0.26)';
                ctx.beginPath();
                ctx.moveTo(-w * 0.27, -h * 0.44);
                ctx.lineTo(-w * 0.04, -h * 0.44);
                ctx.lineTo(-w * 0.1, -h * 0.19);
                ctx.lineTo(-w * 0.33, -h * 0.19);
                ctx.closePath();
                ctx.fill();

                ctx.fillStyle = braking ? '#ff4444' : 'rgba(255,60,60,0.5)';
                roundRect(ctx, -w * 0.1, -h * 0.47, w * 0.2, h * 0.03, h * 0.012);
                ctx.fill();

                var lightSize = w * 0.075;
                if (braking) {
                    var bg2 = ctx.createRadialGradient(0, h * 0.02, 0, 0, h * 0.02, w * 0.6);
                    bg2.addColorStop(0, 'rgba(255,40,40,0.75)');
                    bg2.addColorStop(1, 'rgba(255,40,40,0)');
                    ctx.fillStyle = bg2;
                    ctx.fillRect(-w * 0.65, -h * 0.25, w * 1.3, h * 0.6);
                }
                if (reversing) {
                    ctx.fillStyle = 'rgba(255,255,255,0.9)';
                    ctx.beginPath();
                    ctx.arc(-w * 0.2, h * 0.05, lightSize * 0.7, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.beginPath();
                    ctx.arc(w * 0.2, h * 0.05, lightSize * 0.7, 0, Math.PI * 2);
                    ctx.fill();
                    var rgl = ctx.createRadialGradient(0, h * 0.3, 0, 0, h * 0.3, w * 0.7);
                    rgl.addColorStop(0, 'rgba(255,255,255,0.35)');
                    rgl.addColorStop(1, 'rgba(255,255,255,0)');
                    ctx.fillStyle = rgl;
                    ctx.fillRect(-w * 0.7, 0, w * 1.4, h * 0.5);
                }

                if (config.tailStyle === 'led') {
                    ctx.fillStyle = 'rgba(10,8,10,0.9)';
                    roundRect(ctx, -w * 0.49, h * -0.03, w * 0.98, lightSize * 1.9, lightSize * 0.5);
                    ctx.fill();
                    var ledGrad = ctx.createLinearGradient(0, h * -0.01, 0, h * 0.045);
                    ledGrad.addColorStop(0, braking ? 'rgba(255,90,90,0.95)' : 'rgba(255,55,55,0.6)');
                    ledGrad.addColorStop(1, braking ? 'rgba(220,20,20,0.95)' : 'rgba(180,15,15,0.55)');
                    ctx.fillStyle = ledGrad;
                    roundRect(ctx, -w * 0.45, h * -0.005, w * 0.9, lightSize * 0.85, lightSize * 0.35);
                    ctx.fill();
                    ctx.fillStyle = braking ? 'rgba(255,220,220,0.8)' : 'rgba(255,180,180,0.35)';
                    for (var li = 0; li < 9; li++) {
                        roundRect(ctx, -w * 0.42 + li * w * 0.095, h * 0.008, w * 0.06, lightSize * 0.3, 1.5);
                        ctx.fill();
                    }
                    if (braking) {
                        ctx.fillStyle = 'rgba(255,60,60,0.4)';
                        roundRect(ctx, -w * 0.5, h * -0.05, w, lightSize * 2.3, lightSize * 0.7);
                        ctx.fill();
                    }
                } else if (config.tailStyle === 'quad') {
                    for (var q2 = 0; q2 < 4; q2++) {
                        var qx2 = q2 < 2 ? -w * 0.38 + q2 * w * 0.13 : w * 0.25 + (q2 - 2) * w * 0.13;
                        ctx.fillStyle = 'rgba(8,8,10,0.92)';
                        ctx.beginPath();
                        ctx.arc(qx2, h * 0.02, lightSize * 1.3, 0, Math.PI * 2);
                        ctx.fill();
                        var qg = ctx.createRadialGradient(qx2 - lightSize * 0.3, h * 0.02 - lightSize * 0.3, 0, qx2, h * 0.02, lightSize * 1.05);
                        qg.addColorStop(0, braking ? '#ffaaaa' : '#ff7777');
                        qg.addColorStop(0.45, braking ? '#ff3b3b' : '#e02222');
                        qg.addColorStop(1, braking ? '#c81010' : '#8f0d0d');
                        ctx.fillStyle = qg;
                        ctx.beginPath();
                        ctx.arc(qx2, h * 0.02, braking ? lightSize * 1.05 : lightSize * 0.85, 0, Math.PI * 2);
                        ctx.fill();
                        if (braking) {
                            ctx.fillStyle = 'rgba(255,50,50,0.35)';
                            ctx.beginPath();
                            ctx.arc(qx2, h * 0.02, lightSize * 1.7, 0, Math.PI * 2);
                            ctx.fill();
                        }
                    }
                } else {
                    for (var ts = -1; ts <= 1; ts += 2) {
                        var tx = ts * w * 0.35;
                        ctx.fillStyle = 'rgba(8,8,10,0.92)';
                        roundRect(ctx, tx - lightSize * 1.5, h * 0.02 - lightSize * 1.2, lightSize * 3, lightSize * 2.4, lightSize * 0.7);
                        ctx.fill();
                        var tg = ctx.createRadialGradient(tx - lightSize * 0.3, h * 0.02 - lightSize * 0.3, 0, tx, h * 0.02, lightSize * 1.1);
                        tg.addColorStop(0, braking ? '#ffaaaa' : '#ff8888');
                        tg.addColorStop(1, braking ? '#d41414' : '#a51010');
                        ctx.fillStyle = tg;
                        ctx.beginPath();
                        ctx.arc(tx, h * 0.02, braking ? lightSize * 1.15 : lightSize * 0.9, 0, Math.PI * 2);
                        ctx.fill();
                        if (braking) {
                            ctx.fillStyle = 'rgba(255,50,50,0.32)';
                            ctx.beginPath();
                            ctx.arc(tx, h * 0.02, lightSize * 1.8, 0, Math.PI * 2);
                            ctx.fill();
                        }
                    }
                }

                for (var mi = -1; mi <= 1; mi += 2) {
                    ctx.fillStyle = shadeColor(color, -20);
                    roundRect(ctx, mi * (w * 0.5) - (mi > 0 ? 0 : w * 0.11), -h * 0.34, w * 0.11, h * 0.06, w * 0.03);
                    ctx.fill();
                    ctx.fillStyle = 'rgba(150,190,230,0.75)';
                    roundRect(ctx, mi * (w * 0.5) - (mi > 0 ? 0 : w * 0.09), -h * 0.33, w * 0.075, h * 0.035, w * 0.015);
                    ctx.fill();
                }

                if (config.spoiler) {
                    ctx.fillStyle = shadeColor(color, -45);
                    roundRect(ctx, -w * 0.46, -h * 0.32, w * 0.92, h * 0.05, h * 0.02);
                    ctx.fill();
                    ctx.save();
                    roundRect(ctx, -w * 0.46, -h * 0.32, w * 0.92, h * 0.05, h * 0.02);
                    ctx.clip();
                    if (paintOverlay('carbon_weave', 0.55, w * 0.5, -w * 0.46, -h * 0.32)) {
                        ctx.fillRect(-w * 0.46, -h * 0.32, w * 0.92, h * 0.05);
                        ctx.globalAlpha = 1;
                    }
                    ctx.restore();
                    ctx.fillStyle = 'rgba(255,255,255,0.14)';
                    roundRect(ctx, -w * 0.44, -h * 0.315, w * 0.88, h * 0.015, h * 0.007);
                    ctx.fill();
                    ctx.fillStyle = shadeColor(color, -60);
                    ctx.fillRect(-w * 0.34, -h * 0.27, w * 0.05, h * 0.07);
                    ctx.fillRect(w * 0.29, -h * 0.27, w * 0.05, h * 0.07);
                }

                ctx.fillStyle = '#f0f0f0';
                roundRect(ctx, -w * 0.13, h * 0.085, w * 0.26, h * 0.065, 2);
                ctx.fill();
                ctx.strokeStyle = 'rgba(0,0,0,0.35)';
                ctx.lineWidth = 1;
                ctx.strokeRect(-w * 0.13, h * 0.085, w * 0.26, h * 0.065);
                ctx.fillStyle = '#333';
                ctx.fillRect(-w * 0.095, h * 0.105, w * 0.19, h * 0.022);

                for (var e = 0; e < config.exhausts; e++) {
                    var ex = (e - (config.exhausts - 1) / 2) * w * 0.12;
                    ctx.fillStyle = '#1a1a1c';
                    ctx.beginPath();
                    ctx.ellipse(ex, h * 0.33, w * 0.038, h * 0.03, 0, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.strokeStyle = '#8a8a92';
                    ctx.lineWidth = 2;
                    ctx.stroke();
                    ctx.fillStyle = '#050506';
                    ctx.beginPath();
                    ctx.ellipse(ex, h * 0.33, w * 0.026, h * 0.02, 0, 0, Math.PI * 2);
                    ctx.fill();
                }

                if (keys.accel && player.speed > 10) {
                    var flamePulse = 1 + Math.sin(time * 15) * 0.3;
                    for (var f = 0; f < config.exhausts; f++) {
                        var fx = (f - (config.exhausts - 1) / 2) * w * 0.12;
                        var flGrad = ctx.createRadialGradient(fx, h * 0.36, 0, fx, h * 0.36, w * 0.07 * flamePulse);
                        flGrad.addColorStop(0, 'rgba(255,240,160,0.95)');
                        flGrad.addColorStop(0.4, 'rgba(255,140,30,0.8)');
                        flGrad.addColorStop(1, 'rgba(255,60,0,0)');
                        ctx.fillStyle = flGrad;
                        ctx.beginPath();
                        ctx.arc(fx, h * 0.36, w * 0.07 * flamePulse, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }

                for (var wi = 0; wi < 2; wi++) {
                    var wheelCX = wi === 0 ? -w * 0.47 : w * 0.47;
                    var wx0 = wheelCX - wheelW / 2;
                    ctx.fillStyle = '#0b0b0d';
                    roundRect(ctx, wx0, wheelTop, wheelW, wheelH, wheelW * 0.3);
                    ctx.fill();
                    ctx.save();
                    roundRect(ctx, wx0, wheelTop, wheelW, wheelH, wheelW * 0.3);
                    ctx.clip();
                    ctx.fillStyle = 'rgba(255,255,255,0.07)';
                    for (var tr = 0; tr < 5; tr++) {
                        var ty = wheelTop + (((spin * 26) % 1 + 1) % 1 * wheelH + tr * wheelH / 5) % wheelH;
                        ctx.fillRect(wx0 + wheelW * 0.08, ty, wheelW * 0.84, Math.max(1, wheelH * 0.035));
                    }
                    ctx.restore();
                    ctx.fillStyle = 'rgba(255,255,255,0.07)';
                    roundRect(ctx, wx0 + wheelW * 0.08, wheelTop + wheelH * 0.05, wheelW * 0.22, wheelH * 0.9, wheelW * 0.16);
                    ctx.fill();
                    ctx.fillStyle = '#33343a';
                    ctx.beginPath();
                    ctx.arc(wheelCX, hubY, rimR, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.strokeStyle = 'rgba(210,212,220,0.75)';
                    ctx.lineWidth = Math.max(1, wheelW * 0.09);
                    for (var sp = 0; sp < 5; sp++) {
                        var sa = spin + sp * Math.PI * 0.4;
                        ctx.beginPath();
                        ctx.moveTo(wheelCX + Math.cos(sa) * rimR * 0.92, hubY + Math.sin(sa) * rimR * 0.92);
                        ctx.lineTo(wheelCX - Math.cos(sa) * rimR * 0.92, hubY - Math.sin(sa) * rimR * 0.92);
                        ctx.stroke();
                    }
                    ctx.fillStyle = '#15151a';
                    ctx.beginPath();
                    ctx.arc(wheelCX, hubY, rimR * 0.28, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = 'rgba(0,0,0,0.55)';
                    roundRect(ctx, wx0 - wheelW * 0.1, wheelTop - 2, wheelW * 1.2, 3, 2);
                    ctx.fill();
                }

                ctx.restore();

                if (player.airborne) {
                    ctx.fillStyle = 'rgba(255, 200, 0, 0.6)';
                    ctx.font = 'bold 12px monospace';
                    ctx.textAlign = 'center';
                    ctx.fillText('空中 ' + player.airborneTime.toFixed(1) + 's', cx, cy - 80);
                }

                if (player.suspension > 0.1) {
                    ctx.fillStyle = 'rgba(255, 100, 0, ' + (player.suspension * 0.5) + ')';
                    ctx.fillRect(cx - 30, cy + 72, 60 * player.suspension, 3);
                }
            }

            function drawSpeedLines() {
                var intensity = (player.speed - player.maxSpeed * 0.5) / (player.maxSpeed * 0.5);
                if (intensity <= 0) return;
                var cxp = W * 0.5, cyp = H * 0.44;
                var reach = Math.max(W, H) * 0.5;
                var count = Math.floor(intensity * 9);
                ctx.lineCap = 'round';
                ctx.lineWidth = 0.8 + intensity * 0.8;
                for (var i = 0; i < count; i++) {
                    var ang = Math.random() * Math.PI * 2;
                    var ca = Math.cos(ang), sa = Math.sin(ang);
                    var r0 = reach * (0.34 + Math.random() * 0.4);
                    var x1 = cxp + ca * r0, y1 = cyp + sa * r0;
                    var len = (18 + Math.random() * 46) * intensity;
                    ctx.strokeStyle = 'rgba(255,255,255,' + (intensity * 0.09).toFixed(3) + ')';
                    ctx.beginPath();
                    ctx.moveTo(x1, y1);
                    ctx.lineTo(x1 + ca * len, y1 + sa * len);
                    ctx.stroke();
                }
            }

            var MM_SIZE = 200;
            var MM_RANGE = 2600;
            var mmBase = null;
            var mmExpanded = false;
            var mmWrap = document.getElementById('minimap-wrap');
            function setMinimapExpanded(on) {
                if (mmExpanded === on) return;
                mmExpanded = on;
                mmWrap.classList.toggle('expanded', on);
                MM_SIZE = on ? 640 : 200;
                MM_RANGE = on ? 5200 : 2600;
                mmCanvas.width = MM_SIZE;
                mmCanvas.height = MM_SIZE;
                try {
                    mmCtx.imageSmoothingEnabled = true;
                    mmCtx.imageSmoothingQuality = 'high';
                } catch (e) {}
            }
            function minimapToggle(e) {
                if (e) { e.preventDefault(); e.stopPropagation(); }
                setMinimapExpanded(!mmExpanded);
            }
            mmWrap.addEventListener('click', minimapToggle);
            mmWrap.addEventListener('touchstart', function(e) { e.preventDefault(); minimapToggle(e); }, { passive: false });

            function buildMinimapBase() {
                var BW = 720, BH = 720;
                var cv = document.createElement('canvas');
                cv.width = BW; cv.height = BH;
                var g = cv.getContext('2d');
                var img = g.createImageData(BW, BH);
                var data = img.data;
                var cols = new Array(TERRAIN_KEYS.length);
                for (var ti = 0; ti < TERRAIN_KEYS.length; ti++) {
                    cols[ti] = parseRGB(TERRAIN[TERRAIN_KEYS[ti]].color);
                }
                cols[TERRAIN_IDX.asphalt] = [138, 132, 122];
                cols[TERRAIN_IDX.water] = [58, 132, 176];
                var GR = GRID_RES, GRm = GR - 1;
                var span = WORLD_SIZE * 2;
                for (var py = 0; py < BH; py++) {
                    var wz = WORLD_SIZE - (py + 0.5) / BH * span;
                    var fz = Math.floor((wz / span + 0.5) * GR);
                    if (fz < 0) fz = 0; if (fz > GRm) fz = GRm;
                    var row = fz * GR, rowN = (fz < GRm ? fz + 1 : fz) * GR;
                    for (var px = 0; px < BW; px++) {
                        var wx = (px + 0.5) / BW * span - WORLD_SIZE;
                        var fx = Math.floor((wx / span + 0.5) * GR);
                        if (fx < 0) fx = 0; if (fx > GRm) fx = GRm;
                        var fxC = fx < GRm ? fx + 1 : fx;
                        var w15i = W15t ? w15Idx(wx, wz) : -1;
                        var col = cols[w15i >= 0 ? W15t[w15i] : terrainGrid[row + fx]];
                        var h = heightGrid[row + fx];
                        var hx = heightGrid[row + fxC];
                        var hz = heightGrid[rowN + fx];
                        var lit = 0.75 + (h - hx + h - hz) * 0.05 + h * 0.0022;
                        if (lit < 0.4) lit = 0.4;
                        else if (lit > 1.5) lit = 1.5;
                        var o = (py * BW + px) * 4;
                        data[o] = col[0] * lit > 255 ? 255 : col[0] * lit;
                        data[o + 1] = col[1] * lit > 255 ? 255 : col[1] * lit;
                        data[o + 2] = col[2] * lit > 255 ? 255 : col[2] * lit;
                        data[o + 3] = 255;
                    }
                }
                g.putImageData(img, 0, 0);
                mmBase = cv;
            }

            /* 主页背景地图：把世界底图铺满全屏，叠暗色蒙版保证文字可读，
               并标出城镇点位——满足「加载完成后背景是地图」的要求 */
            function renderMenuMap() {
                var cv = document.getElementById('menu-map');
                if (!cv || !mmBase) return;
                var dpr = Math.min(1.5, window.devicePixelRatio || 1);
                var w = Math.max(320, Math.floor(window.innerWidth * dpr));
                var h = Math.max(320, Math.floor(window.innerHeight * dpr));
                if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
                var g = cv.getContext('2d');
                g.clearRect(0, 0, w, h);
                /* 正方形世界图 → 视口 cover 铺满（中心裁切） */
                var s = Math.max(w / mmBase.width, h / mmBase.height) * 1.12;
                var dw = mmBase.width * s, dh = mmBase.height * s;
                g.drawImage(mmBase, (w - dw) / 2, (h - dh) / 2, dw, dh);
                /* 城镇点 + 名字（按当前世界数据标注） */
                if (roadTowns && roadTowns.length) {
                    var span = WORLD_SIZE * 2;
                    for (var i = 0; i < roadTowns.length; i++) {
                        var t = roadTowns[i];
                        var mx = ((t.x + WORLD_SIZE) / span) * dw + (w - dw) / 2;
                        var my = ((WORLD_SIZE - t.z) / span) * dh + (h - dh) / 2;
                        g.beginPath();
                        g.arc(mx, my, 3.2 * dpr, 0, Math.PI * 2);
                        g.fillStyle = 'rgba(255,190,90,0.95)';
                        g.fill();
                        g.beginPath();
                        g.arc(mx, my, 7 * dpr, 0, Math.PI * 2);
                        g.strokeStyle = 'rgba(255,170,70,0.4)';
                        g.lineWidth = 1.4 * dpr;
                        g.stroke();
                        if (t.name && dw > 900) {
                            g.font = '600 ' + (10.5 * dpr) + 'px "Segoe UI","Microsoft YaHei",sans-serif';
                            g.textAlign = 'left'; g.textBaseline = 'middle';
                            g.fillStyle = 'rgba(255,235,205,0.92)';
                            g.shadowColor = 'rgba(0,0,0,0.9)';
                            g.shadowBlur = 4 * dpr;
                            g.fillText(t.name, mx + 9 * dpr, my - 1 * dpr);
                            g.shadowBlur = 0;
                        }
                    }
                }
                /* 暗色蒙版：顶部最深（logo/按钮区），中部透气 */
                var lg = g.createLinearGradient(0, 0, 0, h);
                lg.addColorStop(0, 'rgba(5,7,16,0.88)');
                lg.addColorStop(0.42, 'rgba(6,8,18,0.60)');
                lg.addColorStop(1, 'rgba(4,5,12,0.90)');
                g.fillStyle = lg; g.fillRect(0, 0, w, h);
                /* 与主页呼应的橙色微光 */
                var rg = g.createRadialGradient(w * 0.78, -h * 0.12, 0, w * 0.78, -h * 0.12, Math.max(w, h) * 0.75);
                rg.addColorStop(0, 'rgba(255,120,50,0.18)');
                rg.addColorStop(1, 'rgba(255,120,50,0)');
                g.fillStyle = rg; g.fillRect(0, 0, w, h);
            }
            window.addEventListener('resize', function () {
                if (!document.getElementById('home-screen') ||
                    document.getElementById('home-screen').classList.contains('hidden')) return;
                renderMenuMap();
            });

            function drawMinimap() {
                var ctx2 = mmCtx;
                var ms = MM_SIZE / 200;
                ctx2.clearRect(0, 0, MM_SIZE, MM_SIZE);
                ctx2.fillStyle = 'rgba(8, 12, 20, 0.92)';
                ctx2.beginPath();
                if (mmExpanded) {
                    var rr = 19 * ms;
                    ctx2.moveTo(rr, 0);
                    ctx2.lineTo(MM_SIZE - rr, 0); ctx2.quadraticCurveTo(MM_SIZE, 0, MM_SIZE, rr);
                    ctx2.lineTo(MM_SIZE, MM_SIZE - rr); ctx2.quadraticCurveTo(MM_SIZE, MM_SIZE, MM_SIZE - rr, MM_SIZE);
                    ctx2.lineTo(rr, MM_SIZE); ctx2.quadraticCurveTo(0, MM_SIZE, 0, MM_SIZE - rr);
                    ctx2.lineTo(0, rr); ctx2.quadraticCurveTo(0, 0, rr, 0);
                } else {
                    ctx2.arc(MM_SIZE / 2, MM_SIZE / 2, MM_SIZE / 2 - 2, 0, Math.PI * 2);
                }
                ctx2.fill();
                ctx2.save();
                ctx2.beginPath();
                if (mmExpanded) {
                    var rr2 = 19 * ms;
                    ctx2.moveTo(rr2, 0);
                    ctx2.lineTo(MM_SIZE - rr2, 0); ctx2.quadraticCurveTo(MM_SIZE, 0, MM_SIZE, rr2);
                    ctx2.lineTo(MM_SIZE, MM_SIZE - rr2); ctx2.quadraticCurveTo(MM_SIZE, MM_SIZE, MM_SIZE - rr2, MM_SIZE);
                    ctx2.lineTo(rr2, MM_SIZE); ctx2.quadraticCurveTo(0, MM_SIZE, 0, MM_SIZE - rr2);
                    ctx2.lineTo(0, rr2); ctx2.quadraticCurveTo(0, 0, rr2, 0);
                } else {
                    ctx2.arc(MM_SIZE / 2, MM_SIZE / 2, MM_SIZE / 2 - 2, 0, Math.PI * 2);
                }
                ctx2.clip();

                var px = wrapPos(player.x);
                var pz = wrapPos(player.z);
                var sc = (MM_SIZE / 2 - 4) / MM_RANGE;
                function toMap(x, z) {
                    return { mx: MM_SIZE / 2 - wrapDelta(x - px) * sc, my: MM_SIZE / 2 - wrapDelta(z - pz) * sc };
                }

                if (mmBase) {
                    var BW = mmBase.width, BH = mmBase.height;
                    var sx = (px - MM_RANGE + WORLD_SIZE) / (WORLD_SIZE * 2) * BW;
                    var sy = (WORLD_SIZE - (pz + MM_RANGE)) / (WORLD_SIZE * 2) * BH;
                    var sw = MM_RANGE * 2 / (WORLD_SIZE * 2) * BW;
                    var sh = MM_RANGE * 2 / (WORLD_SIZE * 2) * BH;
                    var ox0 = Math.max(0, sx), oy0 = Math.max(0, sy);
                    var ox1 = Math.min(BW, sx + sw), oy1 = Math.min(BH, sy + sh);
                    if (ox1 > ox0 && oy1 > oy0) {
                        var u0 = (ox0 - sx) / sw, u1 = (ox1 - sx) / sw;
                        var v0 = (oy0 - sy) / sh, v1 = (oy1 - sy) / sh;
                        var D = MM_SIZE - 8;
                        ctx2.drawImage(mmBase, ox0, oy0, ox1 - ox0, oy1 - oy0,
                            4 + (1 - u1) * D, 4 + v0 * D, (u1 - u0) * D, (v1 - v0) * D);
                    }
                } else {
                    for (var m = 0; m < mountains.length; m++) {
                        var mt = mountains[m];
                        var mc = toMap(mt.x, mt.z);
                        var grad = ctx2.createRadialGradient(mc.mx, mc.my, 0, mc.mx, mc.my, mt.radius * sc);
                        grad.addColorStop(0, 'rgba(255, 255, 255, 0.8)');
                        grad.addColorStop(0.3, 'rgba(170, 150, 110, 0.8)');
                        grad.addColorStop(1, 'rgba(80, 60, 40, 0.3)');
                        ctx2.fillStyle = grad;
                        ctx2.beginPath();
                        ctx2.arc(mc.mx, mc.my, mt.radius * sc, 0, Math.PI * 2);
                        ctx2.fill();
                    }
                }

                if (gameMode === 'eliminator') {
                    var zdx2 = wrapDelta(player.x - zone.cx), zdz2 = wrapDelta(player.z - zone.cz);
                    var zEdge = zone.radius - Math.sqrt(zdx2 * zdx2 + zdz2 * zdz2);
                    if (Math.abs(zEdge) < MM_RANGE * 1.35) {
                        var zc = toMap(zone.cx, zone.cz);
                        ctx2.strokeStyle = 'rgba(176, 74, 255, 0.85)';
                        ctx2.lineWidth = 2.5;
                        ctx2.beginPath();
                        ctx2.arc(zc.mx, zc.my, zone.radius * sc, 0, Math.PI * 2);
                        ctx2.stroke();
                    }
                    if (zone.targetRadius < zone.radius * 0.999) {
                        var znEdge = zone.targetRadius - Math.sqrt(zdx2 * zdx2 + zdz2 * zdz2);
                        if (Math.abs(znEdge) < MM_RANGE * 1.6) {
                            var nc = toMap(zone.cx, zone.cz);
                            ctx2.strokeStyle = 'rgba(255,255,255,0.85)';
                            ctx2.lineWidth = 1.5;
                            ctx2.setLineDash([5, 4]);
                            ctx2.beginPath();
                            ctx2.arc(nc.mx, nc.my, zone.targetRadius * sc, 0, Math.PI * 2);
                            ctx2.stroke();
                            ctx2.setLineDash([]);
                        }
                    }
                }

                if (finalShowdown.active) {
                    var fc = toMap(finalShowdown.centerX, finalShowdown.centerZ);
                    ctx2.fillStyle = '#ffdd00';
                    ctx2.beginPath();
                    ctx2.arc(fc.mx, fc.my, 6 * ms, 0, Math.PI * 2);
                    ctx2.fill();
                }

                for (var i = 0; i < drops.length; i++) {
                    var d = drops[i];
                    if (d.collected) continue;
                    var m2 = toMap(d.x, d.z);
                    ctx2.fillStyle = '#aa44ff';
                    ctx2.beginPath();
                    ctx2.arc(m2.mx, m2.my, 2.5 * ms, 0, Math.PI * 2);
                    ctx2.fill();
                }

                for (var j = 0; j < opponents.length; j++) {
                    var o = opponents[j];
                    if (!o.alive) continue;
                    var m3 = toMap(o.x, o.z);
                    if (m3.mx < -5 || m3.mx > MM_SIZE + 5 || m3.my < -5 || m3.my > MM_SIZE + 5) continue;
                    ctx2.fillStyle = o.color;
                    ctx2.beginPath();
                    ctx2.arc(m3.mx, m3.my, 2 * ms, 0, Math.PI * 2);
                    ctx2.fill();
                }

                remotePlayers.forEach(function(rp) {
                    if (!rp.alive) return;
                    var m4 = toMap(rp.x, rp.z);
                    if (m4.mx < -5 || m4.mx > MM_SIZE + 5 || m4.my < -5 || m4.my > MM_SIZE + 5) return;
                    ctx2.fillStyle = '#66ddff';
                    ctx2.beginPath();
                    ctx2.arc(m4.mx, m4.my, 3.5 * ms, 0, Math.PI * 2);
                    ctx2.fill();
                });

                ctx2.fillStyle = '#ffaa00';
                ctx2.beginPath();
                ctx2.arc(MM_SIZE / 2, MM_SIZE / 2, 4.5 * ms, 0, Math.PI * 2);
                ctx2.fill();
                ctx2.save();
                ctx2.translate(MM_SIZE / 2, MM_SIZE / 2);
                ctx2.rotate(-player.angle);
                ctx2.fillStyle = '#ffaa00';
                ctx2.beginPath();
                ctx2.moveTo(0, -9 * ms);
                ctx2.lineTo(-4.5 * ms, 4.5 * ms);
                ctx2.lineTo(4.5 * ms, 4.5 * ms);
                ctx2.closePath();
                ctx2.fill();
                ctx2.restore();

                ctx2.restore();

                if (!mmExpanded) {
                    ctx2.strokeStyle = 'rgba(255, 255, 255, 0.22)';
                    ctx2.lineWidth = 1.5;
                    ctx2.beginPath();
                    ctx2.arc(MM_SIZE / 2, MM_SIZE / 2, MM_SIZE / 2 - 2, 0, Math.PI * 2);
                    ctx2.stroke();
                }
            }

            var lastT = ((window.performance && performance.now) ? performance.now() : Date.now()) / 1000;
            var loopErrAt = 0;

            function loop() {
                requestAnimationFrame(loop);
                try {
                    var now = ((window.performance && performance.now) ? performance.now() : Date.now()) / 1000;
                    var dt = Math.min(0.08, now - lastT);
                    lastT = now;
                    perfTick();

                    if (gameActive) {
                        if (elimIntro.active) {
                            /* 开局动画期间冻结物理与 AI，只推进镜头与动画 */
                            updateElimIntro(dt);
                            updateParticles(dt);
                            updateAudio();
                            render(dt);
                            return;
                        }
                        if (h2h.countdownActive) {
                            updateH2HCountdown();
                            updateParticles(dt);
                            updateAudio();
                            render(dt);
                            return;
                        }
                        updatePlayer(dt);
                        if (gameMode === 'eliminator') {
                            updateOpponents(dt);
                            updateH2H(dt);
                            updateZone(dt);
                        }
                        updateLevelGoal(dt);
                        updateDuel(dt);
                        updateParticles(dt);
                        netSyncState();
                    }

                    updateAudio();
                    render(dt);
                } catch (e) {
                    var lt = performance.now();
                    if (lt - loopErrAt > 2000) { loopErrAt = lt; console.error('loop error:', e); }
                }
            }

            var three3dReady = false;
            var threeRenderer = null, threeScene = null, threeCamera = null;
            var T3 = {
                sky: null, skyTex: null, skyCv: null, skyCx: null, skyTick: 0,
                amb: null, hemi: null, dir: null,
                terrain: null, tGeo: null, tPos: null, tCol: null,
                roads: null, rdPos: null, rdCol: null, rdUv: null, rdNr: null, rdIdx: null,
                roads2: null, rd2Pos: null, rd2Col: null, rd2Uv: null, rd2Nr: null, rd2Idx: null,
                zoneRing: null, zoneWall: null, zoneNext: null, cpRings: null,
                player: null, pshadow: null, opps: [], remotes: [], drops: [], boards: [], blds: [],
                railBeam: null, railPost: null, exitSigns: null, exitPost: null, bldSigns: null,
                pedBody: null, pedHead: null, pedLeg: null, rock: null,
                trunk: null, leaf: [null, null, null]
            };
            var _v3 = null, _dummy = null;
            var tCentX = 1e18, tCentZ = 1e18;
            var treeBX = 1e18, treeBZ = 1e18;
            var T3_SIZE = 2600, T3_SEG = 104, T3_STEP = T3_SIZE / T3_SEG;
            var LEAF_MAX = 2400;

            function makeGrainTexture() {
                /* 用类型数组直接生成颗粒噪声，不走 canvas getImageData：
                   软件渲染环境里 256×256 的像素读回要近 1 秒，纯数组生成只要十几毫秒 */
                var S = 256, N = 64, data = new Uint8Array(S * S * 4);
                var base = new Float32Array(N * N), i;
                for (i = 0; i < N * N; i++) base[i] = 214 + Math.random() * 34;
                for (var y = 0; y < S; y++) {
                    var fy = y * (N - 1) / (S - 1), y0 = fy | 0;
                    var y1 = y0 + 1; if (y1 >= N) y1 = N - 1;
                    var ty = fy - y0;
                    for (var x = 0; x < S; x++) {
                        var fx = x * (N - 1) / (S - 1), x0 = fx | 0;
                        var x1 = x0 + 1; if (x1 >= N) x1 = N - 1;
                        var tx = fx - x0;
                        var v0 = base[y0 * N + x0] + (base[y0 * N + x1] - base[y0 * N + x0]) * tx;
                        var v1 = base[y1 * N + x0] + (base[y1 * N + x1] - base[y1 * N + x0]) * tx;
                        var v = v0 + (v1 - v0) * ty + (Math.random() - 0.5) * 12;
                        if (v < 0) v = 0; else if (v > 255) v = 255;
                        var b4 = (y * S + x) * 4, vi = v | 0;
                        data[b4] = vi; data[b4 + 1] = vi; data[b4 + 2] = vi; data[b4 + 3] = 255;
                    }
                }
                var t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
                t.needsUpdate = true;
                t.anisotropy = 8;
                t.wrapS = t.wrapT = THREE.RepeatWrapping;
                t.repeat.set(T3_SEG, T3_SEG);
                return t;
            }

            function drawSkyCanvas(colors) {
                var c = T3.skyCv, g = T3.skyCx, w = c.width, h = c.height;
                var grd = g.createLinearGradient(0, 0, 0, h);
                grd.addColorStop(0, colors.skyTop);
                grd.addColorStop(0.34, colors.skyMid);
                grd.addColorStop(0.5, colors.skyBot);
                grd.addColorStop(0.66, lerpColor(colors.skyBot, colors.ground1, 0.5));
                grd.addColorStop(1, colors.ground2);
                g.fillStyle = grd;
                g.fillRect(0, 0, w, h);
                /* 地平线暖粉霞光：远处带上一层淡粉紫雾霭，接近地平线系列的通透感 */
                var haze = g.createLinearGradient(0, h * 0.36, 0, h * 0.60);
                haze.addColorStop(0, 'rgba(255,186,204,0)');
                haze.addColorStop(0.5, 'rgba(255,182,198,0.34)');
                haze.addColorStop(1, 'rgba(206,198,240,0.06)');
                g.fillStyle = haze;
                g.fillRect(0, h * 0.36, w, h * 0.24);
                var sci = getTexImg('sky_clouds');
                if (sci) {
                    g.save(); g.globalAlpha = 0.5;
                    g.drawImage(sci, 0, 0, w, Math.round(h * 0.52));
                    g.restore();
                }
                var aui = getTexImg('aurora_night');
                if (aui && colors.sunIntensity < 0.5) {
                    g.save();
                    g.globalAlpha = Math.min(0.85, (0.5 - colors.sunIntensity) * 1.9);
                    g.drawImage(aui, 0, 0, w, Math.round(h * 0.58));
                    g.restore();
                }
                var nightA = (0.5 - colors.sunIntensity) / 0.5;
                if (nightA > 0.02) {
                    if (nightA > 1) nightA = 1;
                    for (var si2 = 0; si2 < 110; si2++) {
                        var stx = noiseHash(si2 * 17 + 3, 991) * w;
                        var sty = noiseHash(si2 * 29 + 7, 733) * h * 0.44;
                        var sbr = (0.3 + 0.7 * noiseHash(si2 * 5 + 11, 417)) * nightA;
                        var twk = 0.72 + 0.28 * Math.sin(dayProgress * 5200 + si2 * 1.7);
                        g.fillStyle = 'rgba(255,253,240,' + (sbr * twk).toFixed(3) + ')';
                        var ssz = sbr > 0.78 ? 2 : 1;
                        g.fillRect(stx, sty, ssz, ssz);
                    }
                    var mx2 = (1 - colors.sunX) * w;
                    var my2 = (0.36 - 0.16 * Math.sin(Math.PI * 0.5)) * h * 0.48 + h * 0.06;
                    var mg2 = g.createRadialGradient(mx2, my2, 0, mx2, my2, 40);
                    mg2.addColorStop(0, 'rgba(244,247,255,' + (nightA * 0.95).toFixed(3) + ')');
                    mg2.addColorStop(0.4, 'rgba(224,232,252,' + (nightA * 0.42).toFixed(3) + ')');
                    mg2.addColorStop(1, 'rgba(210,224,255,0)');
                    g.fillStyle = mg2;
                    g.beginPath(); g.arc(mx2, my2, 40, 0, Math.PI * 2); g.fill();
                    g.fillStyle = 'rgba(255,255,255,' + (nightA * 0.9).toFixed(3) + ')';
                    g.beginPath(); g.arc(mx2, my2, 13, 0, Math.PI * 2); g.fill();
                    g.fillStyle = 'rgba(176,188,214,' + (nightA * 0.5).toFixed(3) + ')';
                    g.beginPath(); g.arc(mx2 - 4, my2 - 3, 3, 0, Math.PI * 2); g.fill();
                    g.beginPath(); g.arc(mx2 + 5, my2 + 4, 2, 0, Math.PI * 2); g.fill();
                }
                /* 积云：三层堆叠（云底灰蓝 / 云体白 / 云顶受光），位置固定缓慢漂移，
                   避免旧版按帧随机导致的云层闪烁；观感对齐 FH6 的立体云 */
                var sunUp = colors.sunIntensity;
                var drift = (dayProgress * 2.2) % 1;
                for (var k = 0; k < 34; k++) {
                    var cseed = noiseHash(k * 13 + 1, 7);
                    var depth = noiseHash(k * 7 + 5, 89);              /* 0 近 → 1 远 */
                    var rx = ((cseed + drift) % 1) * w;
                    var ry = 14 + depth * h * 0.30 + 10;
                    var rw = (72 + noiseHash(k * 3 + 9, 53) * 165) * (1 - depth * 0.45);
                    var baseA = (0.30 + 0.34 * sunUp) * (1 - depth * 0.5);
                    if (baseA < 0.05) continue;
                    /* 云底：偏灰蓝，压出体积感 */
                    g.fillStyle = 'rgba(166,180,208,' + (baseA * 0.52).toFixed(3) + ')';
                    for (var ox = -1; ox <= 1; ox++) {
                        g.beginPath();
                        g.ellipse(rx + ox * w, ry + rw * 0.11, rw, rw * 0.23, 0, 0, Math.PI * 2);
                        g.fill();
                    }
                    /* 云体 */
                    g.fillStyle = 'rgba(252,253,255,' + baseA.toFixed(3) + ')';
                    for (var ox2 = -1; ox2 <= 1; ox2++) {
                        g.beginPath();
                        g.ellipse(rx + ox2 * w, ry, rw * 0.9, rw * 0.26, 0, 0, Math.PI * 2);
                        g.fill();
                    }
                    /* 云顶受光面：更亮、更小，略偏向太阳一侧 */
                    var sunSide = colors.sunX > 0.5 ? -0.22 : 0.22;
                    g.fillStyle = 'rgba(255,255,255,' + Math.min(0.92, baseA * 1.65).toFixed(3) + ')';
                    for (var ox3 = -1; ox3 <= 1; ox3++) {
                        g.beginPath();
                        g.ellipse(rx + ox3 * w + rw * sunSide * 0.3, ry - rw * 0.15,
                                  rw * 0.5, rw * 0.17, 0, 0, Math.PI * 2);
                        g.fill();
                    }
                }
                var sx = colors.sunX * w, sy = colors.sunY * h * 0.48;
                var ss = 26 + colors.sunIntensity * 26;
                for (var sox = -1; sox <= 1; sox++) {
                    var sx2 = sx + sox * w;
                    var glow = g.createRadialGradient(sx2, sy, 0, sx2, sy, ss * 5);
                    glow.addColorStop(0, colors.sunColor);
                    glow.addColorStop(0.12, 'rgba(255,205,110,' + (colors.sunIntensity * 0.7).toFixed(3) + ')');
                    glow.addColorStop(0.4, 'rgba(255,170,90,' + (colors.sunIntensity * 0.28).toFixed(3) + ')');
                    glow.addColorStop(1, 'rgba(255,200,110,0)');
                    g.fillStyle = glow;
                    g.beginPath(); g.arc(sx2, sy, ss * 5, 0, Math.PI * 2); g.fill();
                    var disk = g.createRadialGradient(sx2, sy, 0, sx2, sy, ss * 1.5);
                    disk.addColorStop(0, colors.sunColor);
                    disk.addColorStop(0.55, colors.sunColor);
                    disk.addColorStop(1, 'rgba(255,225,160,0)');
                    g.fillStyle = disk;
                    g.beginPath(); g.arc(sx2, sy, ss * 1.5, 0, Math.PI * 2); g.fill();
                }
                T3.skyTex.needsUpdate = true;
                T3.skyCv.__softVer = (T3.skyCv.__softVer || 0) + 1;
            }

            function makeBillboardTexture(text, color) {
                var c = document.createElement('canvas'); c.width = 512; c.height = 256;
                var g = c.getContext('2d');
                /* 真实户外广告版式：照片感背景 + 品牌名 + 副标口号 + 底部信息条 */
                var bgk = ((text.length + (color.charCodeAt(1) || 0)) % 2) ? 'banner_race' : 'confetti_party';
                var bg = getTexImg(bgk);
                if (bg) {
                    g.drawImage(bg, 0, 0, 512, 256);
                    var gr = g.createLinearGradient(0, 0, 0, 256);
                    gr.addColorStop(0, 'rgba(8,12,20,0.30)');
                    gr.addColorStop(0.55, 'rgba(8,12,20,0.52)');
                    gr.addColorStop(1, 'rgba(8,12,20,0.82)');
                    g.fillStyle = gr; g.fillRect(0, 0, 512, 256);
                } else {
                    var gr2 = g.createLinearGradient(0, 0, 512, 256);
                    gr2.addColorStop(0, '#1b2436'); gr2.addColorStop(1, '#0d1118');
                    g.fillStyle = gr2; g.fillRect(0, 0, 512, 256);
                }
                /* 左侧品牌徽标圆 */
                g.beginPath(); g.arc(74, 108, 46, 0, Math.PI * 2);
                g.fillStyle = color; g.globalAlpha = 0.92; g.fill(); g.globalAlpha = 1;
                g.fillStyle = '#ffffff';
                g.font = 'bold 40px "Segoe UI", sans-serif';
                g.textAlign = 'center'; g.textBaseline = 'middle';
                g.fillText(text.charAt(0), 74, 110);
                /* 主标题：品牌名 */
                g.textAlign = 'left';
                g.fillStyle = '#ffffff';
                g.font = 'bold 64px "Segoe UI", "Microsoft YaHei", sans-serif';
                g.shadowColor = 'rgba(0,0,0,0.7)'; g.shadowBlur = 8;
                g.fillText(text, 140, 96);
                g.shadowBlur = 0;
                /* 副标口号 */
                g.fillStyle = color;
                g.font = '600 30px "Segoe UI", "Microsoft YaHei", sans-serif';
                g.fillText('驾驭 · 淘汰 · 加冕', 142, 148);
                /* 底部信息条：模拟真实广告的地址/电话/二维码 */
                g.fillStyle = 'rgba(255,255,255,0.16)';
                g.fillRect(0, 214, 512, 42);
                g.fillStyle = 'rgba(255,255,255,0.88)';
                g.font = '500 20px "Segoe UI", "Microsoft YaHei", sans-serif';
                g.fillText('www.horizon-fest.cn  ·  展位 A12  ·  400-880-1234', 24, 236);
                /* 二维码占位 */
                g.fillStyle = '#ffffff'; g.fillRect(452, 220, 30, 30);
                g.fillStyle = '#111';
                for (var q = 0; q < 9; q++) {
                    var qx = 455 + (q % 3) * 9, qy = 223 + ((q / 3) | 0) * 9;
                    if ((q * 7 + text.length) % 3) g.fillRect(qx, qy, 7, 7);
                }
                /* 外框：金属边框感 */
                g.strokeStyle = 'rgba(230,235,240,0.85)'; g.lineWidth = 6;
                g.strokeRect(3, 3, 506, 250);
                g.strokeStyle = 'rgba(0,0,0,0.45)'; g.lineWidth = 2;
                g.strokeRect(8, 8, 496, 240);
                return new THREE.CanvasTexture(c);
            }

            /* ============================================================
             *  招牌系统：图集（一张画布装下所有名字）+ 合并网格（一次画完）
             *  用于楼面招牌（小区/商场/店铺）与高速出口牌，省 draw call。
             * ============================================================ */
            var RAIL_MAX = 2400;                 // 护栏横梁/立柱实例上限
            var BLD_SIGN_NAMES = ['幸福里小区', '绿城花园', '万科城市花园', '保利中央公园',
                '中海国际社区', '龙湖春天里', '环球中心', '市民图书馆',
                '万象城', '万达广场', '大悦城', '环球港',
                '星巴克咖啡', '麦当劳', '海底捞火锅', '优衣库'];
            var BLD_SIGN_EN = ['XINGFULI GARDEN', 'GREENTOWN GARDEN', 'VANKE CITY', 'POLY CENTRAL PARK',
                'COLLECTION INTERNATIONAL', 'LONGFOR SPRING', 'GLOBAL CENTER', 'CITY LIBRARY',
                'MIXC PLAZA', 'WANDA PLAZA', 'JOY CITY', 'GRAND GATEWAY',
                'STARBUCKS', 'McDONALD\'S', 'HAIDILAO HOTPOT', 'UNIQLO'];
            var BLD_SIGN_PAL = ['#17518f', '#1a6b46', '#1d4e8a', '#27624a',
                '#155a7a', '#1c5e8f', '#4a3a8a', '#0f6a5a',
                '#a81f2d', '#b8410f', '#9a1c52', '#8a5a10',
                '#0b6a3a', '#c8a20a', '#a82218', '#1a1a20'];

            /* 画一张招牌图集：names 依次画进 cols 列的格子里（每格 512×128） */
            function makeSignAtlas(names, cols, painter) {
                var n = Math.min(names.length, cols * 8);          // 最多 8 行（画布高 ≤1024）
                var rows = Math.max(1, Math.ceil(n / cols));
                var CW = 512, CH = 128;
                var c = document.createElement('canvas');
                c.width = cols * CW; c.height = rows * CH;
                var g = c.getContext('2d');
                for (var i = 0; i < n; i++) {
                    g.save();
                    g.translate((i % cols) * CW, ((i / cols) | 0) * CH);
                    painter(g, names[i], i, CW, CH);
                    g.restore();
                }
                var t = new THREE.CanvasTexture(c);
                t.needsUpdate = true;
                t.anisotropy = 4;
                return { tex: t, cols: cols, rows: rows, n: n };
            }

            /* 高速出口牌：绿底白边 + 地名 + 「出口 EXIT」+ 斜向箭头 */
            function exitSignPaint(g, name, i, CW, CH) {
                g.clearRect(0, 0, CW, CH);
                var r = 12;
                g.beginPath();
                g.moveTo(r, 0); g.lineTo(CW - r, 0); g.quadraticCurveTo(CW, 0, CW, r);
                g.lineTo(CW, CH - r); g.quadraticCurveTo(CW, CH, CW - r, CH);
                g.lineTo(r, CH); g.quadraticCurveTo(0, CH, 0, CH - r);
                g.lineTo(0, r); g.quadraticCurveTo(0, 0, r, 0); g.closePath();
                var gr = g.createLinearGradient(0, 0, 0, CH);
                gr.addColorStop(0, '#0a8a45'); gr.addColorStop(1, '#04602f');
                g.fillStyle = gr; g.fill();
                g.strokeStyle = '#ffffff'; g.lineWidth = 6; g.stroke();
                g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 2;
                g.strokeRect(13, 13, CW - 26, CH - 26);
                g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.textAlign = 'left';
                g.font = 'bold 48px "Segoe UI", "Microsoft YaHei", sans-serif';
                g.shadowColor = 'rgba(0,0,0,0.4)'; g.shadowBlur = 4;
                g.fillText(name, 28, CH * 0.5);
                g.shadowBlur = 0;
                /* 右侧：分隔线 + 出口标识 + 斜向箭头 */
                g.fillRect(CW - 178, 18, 3, CH - 36);
                g.font = 'bold 27px "Segoe UI", "Microsoft YaHei", sans-serif';
                g.fillText('出口 EXIT', CW - 162, 40);
                g.strokeStyle = '#ffffff'; g.lineWidth = 8; g.lineCap = 'round'; g.lineJoin = 'round';
                g.beginPath();
                g.moveTo(CW - 152, 72); g.lineTo(CW - 66, 108);
                g.stroke();
                g.beginPath();                                   /* 箭头头部 */
                g.moveTo(CW - 66, 108); g.lineTo(CW - 96, 104);
                g.moveTo(CW - 66, 108); g.lineTo(CW - 70, 80);
                g.stroke();
            }

            /* 楼面招牌：色块底 + 白字地名 + 英文小字（按序号取配色） */
            function buildingSignPaint(g, name, i, CW, CH) {
                g.clearRect(0, 0, CW, CH);
                var base = BLD_SIGN_PAL[i % BLD_SIGN_PAL.length];
                var r = 8;
                g.beginPath();
                g.moveTo(r, 0); g.lineTo(CW - r, 0); g.quadraticCurveTo(CW, 0, CW, r);
                g.lineTo(CW, CH - r); g.quadraticCurveTo(CW, CH, CW - r, CH);
                g.lineTo(r, CH); g.quadraticCurveTo(0, CH, 0, CH - r);
                g.lineTo(0, r); g.quadraticCurveTo(0, 0, r, 0); g.closePath();
                var gr = g.createLinearGradient(0, 0, 0, CH);
                gr.addColorStop(0, base); gr.addColorStop(1, 'rgba(0,0,0,0.55)');
                g.fillStyle = gr; g.fill();
                g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 4; g.stroke();
                /* 左侧金色饰条 */
                g.fillStyle = '#e8c86a'; g.fillRect(18, 16, 5, CH - 32);
                g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.textAlign = 'left';
                g.font = 'bold 54px "Segoe UI", "Microsoft YaHei", sans-serif';
                g.shadowColor = 'rgba(0,0,0,0.5)'; g.shadowBlur = 5;
                g.fillText(name, 36, 54);
                g.shadowBlur = 0;
                g.fillStyle = 'rgba(255,255,255,0.82)';
                g.font = '500 21px "Segoe UI", sans-serif';
                g.fillText(BLD_SIGN_EN[i % BLD_SIGN_EN.length], 38, 100);
            }

            /* 把一批四边形（含图集格子号）合并成单个网格，一次绘制 */
            function buildSignQuadMesh(list, atlas) {
                if (!list || !list.length || !atlas) return null;
                var n = list.length;
                var pos = new Float32Array(n * 12);
                var uv = new Float32Array(n * 8);
                var idx = new Uint16Array(n * 6);
                var uW = 1 / atlas.cols, vH = 1 / atlas.rows;
                for (var i = 0; i < n; i++) {
                    var e = list[i];
                    var cs = Math.cos(e.ry), sn = Math.sin(e.ry);
                    var lx = cs, lz = -sn;                    /* 牌面横向（rotation.y=ry 后的局部 +X） */
                    var hw = e.w * 0.5, hh = e.h * 0.5;
                    var col = e.cell % atlas.cols, row = ((e.cell / atlas.cols) | 0) % atlas.rows;
                    var u0 = col * uW, u1 = u0 + uW;
                    var v1 = 1 - row * vH, v0 = v1 - vH;
                    var o = i * 4;
                    /* 四角：左上 / 右上 / 左下 / 右下（画布行 0 在顶部 → 对应 v1） */
                    pos[o * 3] = e.x - lx * hw; pos[o * 3 + 1] = e.y + hh; pos[o * 3 + 2] = e.z - lz * hw;
                    pos[o * 3 + 3] = e.x + lx * hw; pos[o * 3 + 4] = e.y + hh; pos[o * 3 + 5] = e.z + lz * hw;
                    pos[o * 3 + 6] = e.x - lx * hw; pos[o * 3 + 7] = e.y - hh; pos[o * 3 + 8] = e.z - lz * hw;
                    pos[o * 3 + 9] = e.x + lx * hw; pos[o * 3 + 10] = e.y - hh; pos[o * 3 + 11] = e.z + lz * hw;
                    uv[o * 2] = u0; uv[o * 2 + 1] = v1;
                    uv[o * 2 + 2] = u1; uv[o * 2 + 3] = v1;
                    uv[o * 2 + 4] = u0; uv[o * 2 + 5] = v0;
                    uv[o * 2 + 6] = u1; uv[o * 2 + 7] = v0;
                    var b = i * 6;
                    idx[b] = o; idx[b + 1] = o + 1; idx[b + 2] = o + 2;
                    idx[b + 3] = o + 2; idx[b + 4] = o + 1; idx[b + 5] = o + 3;
                }
                var g = new THREE.BufferGeometry();
                g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
                g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
                g.setIndex(new THREE.BufferAttribute(idx, 1));
                g.computeBoundingSphere();
                var m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
                    map: atlas.tex, side: THREE.DoubleSide, alphaTest: 0.4, fog: true
                }));
                m.matrixAutoUpdate = false; m.updateMatrix();
                return m;
            }
            function refreshBillboardTextures() {
                try {
                    for (var i = 0; i < T3.boards.length; i++) {
                        var m = T3.boards[i], ud = m.userData && m.userData.billboard;
                        if (!ud || !m.material || !m.material.map) continue;
                        m.material.map = makeBillboardTexture(ud.text, ud.color);
                        m.material.needsUpdate = true;
                    }
                } catch (e) {}
            }

            var _wallTexCache = {};
            function makeWallTexture(style, wallTex) {
                var wkey = (style || '') + '|' + (wallTex || '') + '|p';
                if (_wallTexCache[wkey]) return _wallTexCache[wkey];
                var skipNorm = /glass_facade|neon_signwall|neon_graffiti/.test(wallTex || '');
                var skipWin = /glass_facade/.test(wallTex || '');
                var WS = 512;
                var c = document.createElement('canvas'); c.width = WS; c.height = WS;
                var g = c.getContext('2d', { willReadFrequently: true });
                g.scale(WS / 128, WS / 128);
                g.imageSmoothingQuality = 'high';
                var base = '#9aa0a8';
                if (style === 'brick') base = '#a8705a';
                else if (style === 'plaster') base = '#d8d2c4';
                else if (style === 'concrete') base = '#a9adb3';
                else if (style === 'stucco') base = '#cfc4a8';
                else if (style === 'wood') base = '#b08a5c';
                var ph = getTexImg(wallTex);
                if (ph) {
                    try {
                        if (!skipNorm && typeof g.filter === 'string') {
                            /* 用缩略图估算亮度 + canvas filter 一次完成亮度归一化，省掉整幅逐像素扫描 */
                            var sc = 196 / estimateLuminance(ph);
                            if (sc < 0.3) sc = 0.3; else if (sc > 3.5) sc = 3.5;
                            g.filter = 'brightness(' + sc.toFixed(3) + ')';
                            g.drawImage(ph, 0, 0, 128, 128);
                            g.filter = 'none';
                        } else {
                            g.drawImage(ph, 0, 0, 128, 128);
                            if (!skipNorm) {
                                var id = g.getImageData(0, 0, WS, WS), d = id.data;
                                var sum = 0;
                                for (var pi = 0; pi < d.length; pi += 4) sum += d[pi] * 0.3 + d[pi + 1] * 0.59 + d[pi + 2] * 0.11;
                                var avg = sum / (WS * WS) || 128, sc2 = 196 / avg;
                                for (var pj = 0; pj < d.length; pj += 4) {
                                    d[pj] = Math.min(255, d[pj] * sc2);
                                    d[pj + 1] = Math.min(255, d[pj + 1] * sc2);
                                    d[pj + 2] = Math.min(255, d[pj + 2] * sc2);
                                }
                                g.putImageData(id, 0, 0);
                            }
                        }
                    } catch (e) { g.fillStyle = base; g.fillRect(0, 0, 128, 128); }
                } else {
                    g.fillStyle = base; g.fillRect(0, 0, 128, 128);
                    for (var i = 0; i < 900; i++) {
                        g.fillStyle = 'rgba(0,0,0,' + (Math.random() * 0.10).toFixed(3) + ')';
                        g.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
                    }
                    if (style === 'brick') {
                        g.strokeStyle = 'rgba(0,0,0,0.22)'; g.lineWidth = 1;
                        for (var y = 0; y < 128; y += 8) {
                            g.beginPath(); g.moveTo(0, y); g.lineTo(128, y); g.stroke();
                            var off = (y / 8) % 2 ? 8 : 0;
                            for (var x = off; x < 128; x += 16) {
                                g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 8); g.stroke();
                            }
                        }
                    }
                }
                if (!skipWin) {
                    var cols = 4, rows = 4;
                    for (var r = 0; r < rows; r++) {
                        for (var cc = 0; cc < cols; cc++) {
                            var wx = 10 + cc * 28, wy = 8 + r * 30;
                            g.fillStyle = 'rgba(20,28,40,0.92)';
                            g.fillRect(wx, wy, 20, 22);
                            g.fillStyle = 'rgba(150,190,230,0.35)';
                            g.fillRect(wx + 2, wy + 2, 16, 8);
                            g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1;
                            g.strokeRect(wx, wy, 20, 22);
                        }
                    }
                }
                g.strokeStyle = 'rgba(0,0,0,0.30)';
                g.lineWidth = 0.7;
                g.strokeRect(0.35, 0.35, 127.3, 127.3);
                var t = new THREE.CanvasTexture(c);
                t.wrapS = t.wrapT = THREE.RepeatWrapping;
                t.anisotropy = 16;
                _wallTexCache[wkey] = t;
                return t;
            }

            var _carTexCache = {};
            var _flakeNormal = null;
            function flakeNormalTex() {
                if (_flakeNormal) return _flakeNormal;
                var c = document.createElement('canvas'); c.width = 256; c.height = 128;
                var g = c.getContext('2d');
                var id = g.createImageData(256, 128);
                for (var i = 0; i < 256 * 128; i++) {
                    id.data[i * 4] = 128 + (Math.random() * 34 - 17);
                    id.data[i * 4 + 1] = 128 + (Math.random() * 34 - 17);
                    id.data[i * 4 + 2] = 245;
                    id.data[i * 4 + 3] = 255;
                }
                g.putImageData(id, 0, 0);
                _flakeNormal = new THREE.CanvasTexture(c);
                _flakeNormal.wrapS = _flakeNormal.wrapT = THREE.RepeatWrapping;
                _flakeNormal.repeat.set(6, 3);
                var pImg = getTexImg('paint_normal');
                if (pImg) { _flakeNormal.image = pImg; _flakeNormal.needsUpdate = true; }
                return _flakeNormal;
            }
            function carSeed(config) {
                var s = 0, n = String(config.name || ('C' + config.lv));
                for (var i = 0; i < n.length; i++) s = (s * 131 + n.charCodeAt(i)) >>> 0;
                s = (s * 131 + (config.lv || 1) * 7919) >>> 0;
                return s;
            }
            var SPONSORS = ['HORIZON', 'RALLY GT', 'NITRO-X', 'APEX', 'DRIFT CO', 'VORTEX', 'TURBO 9', 'SUNSET'];
            function makeCarBodyTextures(config, color, plateOverride, hiRes, patternOverride) {
                var seed = carSeed(config);
                var plateText = sanitizePlate(plateOverride) || SET.plate || ('FH·' + (config.lv || 7));
                var key = color + '|' + (config.bodyW || 2) + '|' + (config.bodyL || 4.5) + '|' + (config.spoiler ? 's' : '') +
 '|' + seed + '|' + plateText + '|' + (config.roofStyle || '') + '|' + (hiRes ? 'H' : 'S') +
 '|' + (patternOverride === undefined ? 'r' : (patternOverride || 'n'));
                if (_carTexCache[key]) return _carTexCache[key];
                var SS = hiRes ? 4 : 2;
                var W2 = 256, H2 = 128;
                var LW = W2 * SS, LH = H2 * SS;
                var spk1 = SPONSORS[seed % SPONSORS.length];
                var spk2 = SPONSORS[(seed >>> 3) % SPONSORS.length];
                var raceNum = 1 + ((seed >>> 5) % 99);
                var stripeStyle = (seed >>> 9) % 4;
                function newCanvas() {
                    var c = document.createElement('canvas'); c.width = LW; c.height = LH;
                    var g = c.getContext('2d');
                    g.scale(SS, SS);
                    return { c: c, g: g };
                }
                function base(g) {
                    var gr = g.createLinearGradient(0, 0, 0, H2);
                    gr.addColorStop(0, shadeColor(color, 34));
                    gr.addColorStop(0.42, color);
                    gr.addColorStop(0.78, shadeColor(color, -22));
                    gr.addColorStop(1, shadeColor(color, -42));
                    g.fillStyle = gr; g.fillRect(0, 0, W2, H2);
                    /* 默认不给民用车上花哨涂装：此前 hyper 默认 flame_paint（金黑虎纹），
                       整车像坏掉的货斗；只有玩家在涂装面板里主动选择时才贴图案 */
                    var ovk = patternOverride !== undefined ? patternOverride
                        : (config.type === 'suv' ? 'camo_craft'
                        : ((seed >>> 11) % 3 === 0 ? 'race_stripes' : null));
                    var ovi = ovk ? getTexImg(ovk) : null;
                    if (ovi) {
                        g.save(); g.globalAlpha = 0.55;
                        g.drawImage(ovi, 0, 0, W2, H2);
                        g.restore();
                        if (ovk === 'flame_paint') {
                            g.save(); g.globalAlpha = 0.55;
                            g.drawImage(ovi, 0, -H2 * 0.5, W2, H2);
                            g.drawImage(ovi, 0, H2 * 0.5, W2, H2);
                            g.restore();
                        }
                    }
                    g.fillStyle = 'rgba(255,255,255,0.16)';
                    g.fillRect(0, H2 * 0.30, W2, 6);
                    for (var i = 0; i < 350; i++) {
                        g.fillStyle = 'rgba(255,255,255,' + (Math.random() * 0.05).toFixed(3) + ')';
                        g.fillRect(Math.random() * W2, Math.random() * H2, 1.5, 1.5);
                    }
                }
                function seam(g, x) {
                    g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 2;
                    g.beginPath(); g.moveTo(x, 4); g.lineTo(x, H2 - 4); g.stroke();
                    g.strokeStyle = 'rgba(255,255,255,0.22)'; g.lineWidth = 1;
                    g.beginPath(); g.moveTo(x + 2, 4); g.lineTo(x + 2, H2 - 4); g.stroke();
                }
                var stP = carStyleProfile(config);
                function bodyMat(cv, extra) {
                    var o = {
                        map: new THREE.CanvasTexture(cv),
                        /* 车漆：压低金属度与清漆层、提高粗糙度 —— 高光更宽更柔，
                           是真实车漆的漫反射质感，而不是镜面反光 */
                        metalness: stP.matte ? 0.38 : 0.46,
                        roughness: stP.matte ? 0.60 : 0.44,
                        envMapIntensity: stP.matte ? 0.8 : 1.1,
                        normalMap: flakeNormalTex(),
                        normalScale: new THREE.Vector2(stP.matte ? 0.55 : 0.4, stP.matte ? 0.55 : 0.4),
                        clearcoat: stP.matte ? 0.18 : 0.5,
                        clearcoatRoughness: stP.matte ? 0.45 : 0.2
                    };
                    if (extra) for (var k in extra) o[k] = extra[k];
                    var m = new THREE.MeshPhysicalMaterial(o);
                    m.map.anisotropy = 8;
                    return m;
                }
                var mats = [];
                for (var side = 0; side < 2; side++) {
                    var cc = newCanvas(); var g = cc.g;
                    base(g);
                    seam(g, 74); seam(g, 176);
                    g.fillStyle = 'rgba(0,0,0,0.5)';
                    g.fillRect(110, 54, 30, 6); g.fillRect(196, 54, 26, 6);
                    g.fillStyle = 'rgba(15,20,28,0.85)';
                    g.fillRect(0, 0, W2, 16);
                    if (stripeStyle === 1) {
                        g.fillStyle = 'rgba(255,255,255,0.5)';
                        g.fillRect(0, 92, W2, 5); g.fillRect(0, 102, W2, 3);
                    } else if (stripeStyle === 3) {
                        g.save(); g.globalAlpha = 0.45; g.fillStyle = '#ffffff';
                        for (var sx = -40; sx < W2 + 40; sx += 34) {
                            g.beginPath(); g.moveTo(sx, H2); g.lineTo(sx + 16, H2); g.lineTo(sx + 46, 0); g.lineTo(sx + 30, 0);
                            g.closePath(); g.fill();
                        }
                        g.restore();
                    }
                    g.save();
                    g.translate(128, 84);
                    g.fillStyle = 'rgba(255,255,255,0.94)';
                    g.beginPath(); g.arc(0, 0, 26, 0, Math.PI * 2); g.fill();
                    g.strokeStyle = 'rgba(0,0,0,0.7)'; g.lineWidth = 2.5; g.stroke();
                    g.fillStyle = '#14161c';
                    g.font = '900 30px "Segoe UI", sans-serif';
                    g.textAlign = 'center'; g.textBaseline = 'middle';
                    g.fillText(String(raceNum), 0, 2);
                    g.restore();
                    g.fillStyle = 'rgba(255,255,255,0.75)';
                    g.fillRect(6, 100, 64, 12);
                    g.fillStyle = '#14161c';
                    g.font = '800 10px Arial'; g.textAlign = 'left'; g.textBaseline = 'middle';
                    g.fillText(spk1, 10, 106);
                    g.fillStyle = 'rgba(0,0,0,0.4)';
                    g.fillRect(W2 - 74, 100, 68, 12);
                    g.fillStyle = 'rgba(255,255,255,0.9)';
                    g.fillText(spk2, W2 - 70, 106);
                    g.fillStyle = 'rgba(0,0,0,0.35)';
                    g.fillRect(0, H2 - 12, W2, 12);
                    mats.push(bodyMat(cc.c));
                }
                var ctv = newCanvas(); var gt = ctv.g;
                base(gt);
                if (stripeStyle === 0 || stripeStyle === 3) {
                    gt.fillStyle = 'rgba(0,0,0,0.30)';
                    gt.fillRect(W2 / 2 - 14, 0, 28, H2);
                    gt.fillStyle = 'rgba(255,255,255,0.55)';
                    gt.fillRect(W2 / 2 - 4, 0, 8, H2);
                } else if (stripeStyle === 1) {
                    gt.fillStyle = 'rgba(255,255,255,0.45)';
                    gt.fillRect(W2 / 2 - 20, 0, 6, H2); gt.fillRect(W2 / 2 + 14, 0, 6, H2);
                }
                gt.strokeStyle = 'rgba(0,0,0,0.4)'; gt.lineWidth = 2;
                gt.strokeRect(70, 30, 116, 68);
                gt.fillStyle = 'rgba(255,255,255,0.9)';
                gt.font = '900 22px "Segoe UI", sans-serif'; gt.textAlign = 'center'; gt.textBaseline = 'middle';
                gt.fillText(String(raceNum), 128, 116);
                mats.push(bodyMat(ctv.c, { metalness: 0.66, roughness: 0.28, envMapIntensity: 1.2 }));
                var cb = document.createElement('canvas'); cb.width = 32; cb.height = 32;
                var gb = cb.getContext('2d');
                gb.fillStyle = '#1a1c20'; gb.fillRect(0, 0, 32, 32);
                gb.strokeStyle = 'rgba(40,44,52,0.9)'; gb.lineWidth = 2;
                for (var bi = 0; bi < 32; bi += 8) { gb.beginPath(); gb.moveTo(0, bi); gb.lineTo(32, bi); gb.stroke(); }
                mats.push(new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(cb), metalness: 0.2, roughness: 0.85 }));
                var cfv = newCanvas(); var gf = cfv.g;
                base(gf);
                gf.fillStyle = '#10141a';
                gf.fillRect(58, 62, 140, 44);
                gf.strokeStyle = 'rgba(180,190,200,0.5)'; gf.lineWidth = 2;
                for (var gy = 66; gy < 104; gy += 8) {
                    gf.beginPath(); gf.moveTo(60, gy); gf.lineTo(196, gy); gf.stroke();
                }
                var hlW = 52 - (seed % 3) * 8;
                for (var hs = -1; hs <= 1; hs += 2) {
                    var hx = 128 + hs * 88 - hlW / 2;
                    gf.fillStyle = 'rgba(18,22,30,0.95)';
                    gf.beginPath(); gf.roundRect ? gf.roundRect(hx, 34, hlW, 26, 6) : gf.rect(hx, 34, hlW, 26); gf.fill();
                    var lg = gf.createRadialGradient(hx + hlW / 2, 47, 2, hx + hlW / 2, 47, 24);
                    lg.addColorStop(0, 'rgba(255,255,235,0.98)');
                    lg.addColorStop(0.5, 'rgba(210,230,255,0.55)');
                    lg.addColorStop(1, 'rgba(160,200,255,0)');
                    gf.fillStyle = lg;
                    gf.beginPath(); gf.arc(hx + hlW / 2, 47, 24, 0, Math.PI * 2); gf.fill();
                }
                gf.fillStyle = '#e8e6da'; gf.fillRect(96, 110, 64, 14);
                gf.strokeStyle = '#888'; gf.lineWidth = 1; gf.strokeRect(96, 110, 64, 14);
                gf.fillStyle = '#14161c';
                gf.font = '800 ' + (plateText.length > 6 ? 9 : 11) + 'px Arial';
                gf.textAlign = 'center'; gf.textBaseline = 'middle';
                gf.fillText(plateText, 128, 117);
                mats.push(bodyMat(cfv.c, { metalness: 0.6, roughness: 0.34, envMapIntensity: 1.1 }));
                var crv = newCanvas(); var gr2 = crv.g;
                base(gr2);
                /* 尾灯总成：熏黑灯罩打底 + 双侧分段灯组 + 中央贯穿灯带 */
                gr2.fillStyle = 'rgba(10,12,16,0.92)';
                gr2.beginPath();
                if (gr2.roundRect) gr2.roundRect(14, 26, 228, 42, 6); else gr2.rect(14, 26, 228, 42);
                gr2.fill();
                for (var ts = -1; ts <= 1; ts += 2) {
                    var tx = 128 + ts * 64 - 34;
                    var tg = gr2.createLinearGradient(tx, 30, tx, 64);
                    tg.addColorStop(0, '#ff6a52');
                    tg.addColorStop(0.45, '#e62214');
                    tg.addColorStop(1, '#821008');
                    gr2.fillStyle = tg;
                    gr2.beginPath();
                    if (gr2.roundRect) gr2.roundRect(tx, 30, 68, 34, 5); else gr2.rect(tx, 30, 68, 34);
                    gr2.fill();
                    gr2.fillStyle = 'rgba(255,255,255,0.30)';
                    gr2.fillRect(tx + 3, 32, 62, 4);
                    gr2.fillStyle = 'rgba(0,0,0,0.32)';
                    for (var sg = 1; sg < 3; sg++) gr2.fillRect(tx + sg * 22, 34, 1.5, 27);
                }
                gr2.fillStyle = 'rgba(226,34,20,0.9)';
                gr2.fillRect(100, 40, 56, 10);
                gr2.fillStyle = 'rgba(255,255,255,0.22)';
                gr2.fillRect(100, 40, 56, 2);
                gr2.fillStyle = '#e8e6da'; gr2.fillRect(96, 72, 64, 14);
                gr2.strokeStyle = '#888'; gr2.lineWidth = 1; gr2.strokeRect(96, 72, 64, 14);
                gr2.fillStyle = '#14161c';
                gr2.font = '800 ' + (plateText.length > 6 ? 8 : 10) + 'px Arial';
                gr2.textAlign = 'center'; gr2.textBaseline = 'middle';
                gr2.fillText(plateText, 128, 79);
                gr2.fillStyle = 'rgba(230,230,224,0.8)';
                gr2.font = '800 11px Arial';
                gr2.fillText(spk2 + ' ' + String(raceNum), 128, 93);
                /* 下扩散器黑带 + 排气尾喉 */
                gr2.fillStyle = 'rgba(0,0,0,0.6)';
                gr2.fillRect(26, 98, 204, 24);
                gr2.fillStyle = '#3a3f46';
                var exN = config.exhausts || 2, exGap = 64 / Math.max(1, exN - 1 || 1);
                var exX0 = 128 - (exN - 1) * exGap / 2;
                for (var ei = 0; ei < exN; ei++) {
                    var ex = exX0 + ei * exGap;
                    gr2.beginPath(); gr2.arc(ex, 110, 9, 0, Math.PI * 2); gr2.fill();
                    gr2.fillStyle = '#0a0c0f';
                    gr2.beginPath(); gr2.arc(ex, 110, 5, 0, Math.PI * 2); gr2.fill();
                    gr2.fillStyle = '#3a3f46';
                }
                mats.push(bodyMat(crv.c, { metalness: 0.6, roughness: 0.34, envMapIntensity: 1.1 }));
                _carTexCache[key] = mats;
                return mats;
            }

            var _carGeo = { box: null, cyl: null };
            function carBoxGeo() { if (!_carGeo.box) _carGeo.box = new THREE.BoxGeometry(1, 1, 1); return _carGeo.box; }
            function carCylGeo() { if (!_carGeo.cyl) _carGeo.cyl = new THREE.CylinderGeometry(1, 1, 1, 24); return _carGeo.cyl; }
            var _carMat = {};
            function carMat(key, make) {
                if (!_carMat[key]) {
                    _carMat[key] = make();
                    if (typeof applyModelTextures === 'function' && MODEL_TEX_READY) applyModelTextures();
                }
                return _carMat[key];
            }

            function mergeGeo(list) {
                var gs = [], i;
                for (i = 0; i < list.length; i++) gs.push(list[i].index ? list[i].toNonIndexed() : list[i]);
                var total = 0;
                for (i = 0; i < gs.length; i++) total += gs[i].attributes.position.count;
                var pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), uv = new Float32Array(total * 2), off = 0;
                for (i = 0; i < gs.length; i++) {
                    var g = gs[i], n = g.attributes.position.count;
                    pos.set(g.attributes.position.array, off * 3);
                    if (g.attributes.normal) nor.set(g.attributes.normal.array, off * 3);
                    if (g.attributes.uv) uv.set(g.attributes.uv.array, off * 2);
                    off += n;
                }
                var out = new THREE.BufferGeometry();
                out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
                out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
                out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
                return out;
            }
            function taperPrism(bw, bh, bl, top) {
                var hw = bw / 2, hh = bh / 2, b0 = -bl / 2, b1 = bl / 2;
                var tw = (top && top.w != null ? top.w : bw) / 2;
                var t0 = top && top.z0 != null ? top.z0 : b0;
                var t1 = top && top.z1 != null ? top.z1 : b1;
                var v = [
                    [-hw, -hh, b0], [hw, -hh, b0], [hw, -hh, b1], [-hw, -hh, b1],
                    [-tw, hh, t0], [tw, hh, t0], [tw, hh, t1], [-tw, hh, t1]
                ];
                var quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]];
                var posArr = [], norArr = [];
                for (var q = 0; q < quads.length; q++) {
                    var f = quads[q];
                    var a = v[f[0]], b = v[f[1]], c = v[f[2]], d = v[f[3]];
                    var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
                    var wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2];
                    var nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
                    var cx = (a[0] + b[0] + c[0] + d[0]) / 4, cy = (a[1] + b[1] + c[1] + d[1]) / 4, cz = (a[2] + b[2] + c[2] + d[2]) / 4;
                    var flip = (nx * cx + ny * cy + nz * cz) < 0;
                    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
                    var tri = flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
                    for (var t = 0; t < 6; t++) {
                        posArr.push(tri[t][0], tri[t][1], tri[t][2]);
                        norArr.push(nx, ny, nz);
                    }
                }
                var geo = new THREE.BufferGeometry();
                geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
                geo.setAttribute('normal', new THREE.Float32BufferAttribute(norArr, 3));
                return geo;
            }
            function buildingWallTex(b) {
                var t = makeWallTexture(b.style || 'modern', b.wallTex);
                if (!t) return t;
                var nt = t.clone();
                nt.needsUpdate = true;
                nt.repeat.set(Math.max(1, Math.round((b.w || 10) / (b.wallTex && getTexImg(b.wallTex) ? 14 : 9))),
                              Math.max(1, Math.round((b.h || 10) / 13)));
                return nt;
            }

            function carStyleProfile(config) {
                var type = config.type || 'sedan';
                var lv = config.lv || 1;
                var isHyper = type === 'hyper';
                var isSuv = type === 'suv';
                var isSport = type === 'coupe' || isHyper || type === 'roadster' || type === 'convertible';
                var nm = String(config.name || '');
                var h = 0;
                for (var i = 0; i < nm.length; i++) h = (h * 31 + nm.charCodeAt(i)) >>> 0;
                var rimStyle = isHyper || (isSport && lv >= 8) ? 'race'
                    : isSuv ? 'offroad'
                    : isSport ? 'sport'
                    : (lv >= 6 || h % 2 === 0) ? 'luxury' : 'sport';
                var rimFinish = isHyper ? 'gold'
                    : (lv >= 9 || (lv >= 12 && h % 3 === 0)) ? 'black'
                    : isSuv ? (h % 2 ? 'black' : 'silver') : 'silver';
                var caliper = isHyper || (isSport && lv >= 7) ? 0xcc2222
                    : (type === 'sedan' || type === 'hatchback') ? (lv >= 6 ? 0xdd6611 : 0x55595f)
                    : 0x2266cc;
                var wing = !config.spoiler ? 'none'
                    : (isHyper || (isSport && lv >= 8)) ? 'gt'
                    : (h % 3 === 0) ? 'gt' : 'ducktail';
                var hoodScoop = !!config.spoiler && (type === 'sedan' || type === 'hatchback') && lv >= 3;
                var sideIntake = isHyper || (isSport && lv >= 10);
                var roofFin = !isSuv && type !== 'convertible' && type !== 'roadster';
                var grille = isSuv ? 'tower' : (isHyper || (isSport && lv >= 7)) ? 'mouth'
                    : (h % 4 === 0) ? 'mouth' : 'slat';
                var rearWide = (config.drive === 'RWD' || config.drive === 'AWD') && isSport;
                var matte = (h % 5) === 0;
                return { h: h, rimStyle: rimStyle, rimFinish: rimFinish, caliper: caliper, wing: wing,
                         hoodScoop: hoodScoop, sideIntake: sideIntake, roofFin: roofFin, grille: grille,
                         rearWide: rearWide, matte: matte };
            }

            function rimGeoFor(style) {
                if (_carGeo['rim_' + style]) return _carGeo['rim_' + style];
                var parts = [];
                function addBox(len, wid, th, rotX) {
                    var b = new THREE.BoxGeometry(len, wid, th);
                    b.rotateX(rotX);
                    parts.push(b);
                }
                function addHub(r, depth) {
                    var hub = new THREE.CylinderGeometry(r, r, depth, 16);
                    hub.rotateZ(Math.PI / 2);
                    parts.push(hub);
                }
                function addRing(r, tube, seg) {
                    var ring = new THREE.TorusGeometry(r, tube, 8, seg || 28);
                    ring.rotateY(Math.PI / 2);
                    parts.push(ring);
                }
                if (style === 'sport') {
                    addHub(0.16, 0.3);
                    for (var a = 0; a < 5; a++) {
                        var base = a * Math.PI * 2 / 5;
                        addBox(0.82, 0.1, 0.08, base + 0.14);
                        addBox(0.82, 0.1, 0.08, base - 0.14);
                    }
                    addRing(0.44, 0.05); addRing(0.5, 0.028, 32);
                } else if (style === 'luxury') {
                    addHub(0.15, 0.26);
                    for (var b2 = 0; b2 < 12; b2++) addBox(0.84, 0.055, 0.06, b2 * Math.PI / 6);
                    addRing(0.45, 0.045); addRing(0.5, 0.03, 32);
                } else if (style === 'race') {
                    addHub(0.14, 0.32);
                    for (var c2 = 0; c2 < 10; c2++) addBox(0.88, 0.07, 0.07, c2 * Math.PI / 5);
                    addRing(0.42, 0.055); addRing(0.5, 0.034, 34);
                } else if (style === 'offroad') {
                    addHub(0.2, 0.4);
                    for (var d2 = 0; d2 < 6; d2++) addBox(0.78, 0.17, 0.1, d2 * Math.PI / 3);
                    addRing(0.43, 0.06); addRing(0.5, 0.034, 30);
                } else {
                    var disc = new THREE.CylinderGeometry(0.4, 0.4, 0.1, 28);
                    disc.rotateZ(Math.PI / 2);
                    parts.push(disc);
                    addHub(0.15, 0.3);
                    for (var e2 = 0; e2 < 8; e2++) addBox(0.6, 0.07, 0.12, e2 * Math.PI / 4);
                    addRing(0.5, 0.03, 32);
                }
                _carGeo['rim_' + style] = mergeGeo(parts);
                return _carGeo['rim_' + style];
            }

            function buildCarObject(config, color, plateOverride, hiRes, patternOverride) {
                var grp = new THREE.Group();
                var bw = config.bodyW || 2, bl = config.bodyL || 4.5, bh = config.bodyH || 0.75;
                var type = config.type || 'sedan';
                var roofStyle = config.roofStyle || 'box';
                var tailStyle = config.tailStyle || 'square';
                var isConv = (type === 'convertible' || type === 'roadster');
                var isSuv = (type === 'suv');
                var isSport = (type === 'coupe' || type === 'hyper');
                var st = carStyleProfile(config);
                var bodyMat = new THREE.MeshPhysicalMaterial({ color: color, metalness: st.matte ? 0.38 : 0.46, roughness: st.matte ? 0.6 : 0.44, envMapIntensity: st.matte ? 0.8 : 1.1, clearcoat: st.matte ? 0.18 : 0.5, clearcoatRoughness: st.matte ? 0.45 : 0.2 });
                var body;
                try {
                    var texMats = makeCarBodyTextures(config, color, plateOverride, hiRes, patternOverride);
                    body = new THREE.Mesh(carBoxGeo(), texMats);
                } catch (e) {
                    body = new THREE.Mesh(carBoxGeo(), bodyMat);
                }
                var wr = Math.max(0.3, bw * 0.2);
                var bodyBot = wr * 0.66;
                var bodyH3 = bh * 0.66 + 0.16;
                var bodyTop = bodyBot + bodyH3;
                body.scale.set(bw, bodyH3, bl);
                body.position.y = bodyBot + bodyH3 / 2;
                grp.add(body);

                /* 外观细节：车门缝隙、门把手、下包围、排气 —— 让车身不再是一整块光面 */
                var trimMat = carMat('trimD', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x15171b, metalness: 0.3, roughness: 0.66 });
                });
                var handleMat = carMat('handleC', function() {
                    return new THREE.MeshStandardMaterial({ color: 0xaab2ba, metalness: 0.95, roughness: 0.28 });
                });
                for (var sSide = -1; sSide <= 1; sSide += 2) {
                    /* 门缝：把侧面分成前后两扇门 */
                    for (var dLi = 0; dLi < 3; dLi++) {
                        var dLine = new THREE.Mesh(carBoxGeo(), trimMat);
                        dLine.scale.set(0.014, bodyH3 * 0.92, 0.02);
                        dLine.position.set(sSide * (bw / 2 + 0.005), bodyBot + bodyH3 * 0.5,
                                           -bl * 0.26 + dLi * bl * 0.26);
                        grp.add(dLine);
                    }
                    /* 门把手：前后门各一个，略带外凸的镀铬件 */
                    for (var hI = 0; hI < 2; hI++) {
                        var hBar = new THREE.Mesh(carBoxGeo(), handleMat);
                        hBar.scale.set(0.035, 0.055, 0.17);
                        hBar.position.set(sSide * (bw / 2 + 0.018), bodyBot + bodyH3 * 0.74,
                                          -bl * 0.04 + hI * bl * 0.26);
                        grp.add(hBar);
                        var hBase = new THREE.Mesh(carBoxGeo(), trimMat);
                        hBase.scale.set(0.018, 0.085, 0.24);
                        hBase.position.set(sSide * (bw / 2 + 0.006), bodyBot + bodyH3 * 0.74,
                                           -bl * 0.04 + hI * bl * 0.26);
                        grp.add(hBase);
                    }
                    /* 侧裙：深色下包围，压低视觉重心 */
                    var skirt = new THREE.Mesh(carBoxGeo(), trimMat);
                    skirt.scale.set(0.05, bodyH3 * 0.26, bl * 0.84);
                    skirt.position.set(sSide * (bw / 2 - 0.012), bodyBot + bodyH3 * 0.13, 0);
                    grp.add(skirt);
                }
                /* 前后保险杠下沿 */
                var lipF = new THREE.Mesh(carBoxGeo(), trimMat);
                lipF.scale.set(bw * 0.95, bodyH3 * 0.22, 0.05);
                lipF.position.set(0, bodyBot + bodyH3 * 0.11, bl / 2 - 0.012);
                grp.add(lipF);
                var lipR = new THREE.Mesh(carBoxGeo(), trimMat);
                lipR.scale.set(bw * 0.95, bodyH3 * 0.22, 0.05);
                lipR.position.set(0, bodyBot + bodyH3 * 0.11, -bl / 2 + 0.012);
                grp.add(lipR);
                /* 排气尾喉 */
                var exhMat = carMat('exhT', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x9199a1, metalness: 0.95, roughness: 0.3 });
                });
                var exhN = Math.min(4, Math.max(1, config.exhausts || 1));
                for (var eI = 0; eI < exhN; eI++) {
                    var exOff = exhN === 1 ? 0 : (eI / (exhN - 1) - 0.5) * bw * 0.62;
                    var exh = new THREE.Mesh(carCylGeo(), exhMat);
                    exh.rotation.x = Math.PI / 2;
                    exh.scale.set(0.055, 0.13, 0.055);
                    exh.position.set(exOff, bodyBot + bodyH3 * 0.2, -bl / 2 - 0.045);
                    grp.add(exh);
                }

                var cabW = bw * 0.88;
                var cabH = bh * (isSuv ? 0.78 : isSport ? 0.5 : 0.62);
                var cabL = bl * (isSport ? 0.36 : (type === 'hatchback' || isSuv) ? 0.48 : 0.44);
                var cabZ = -bl * (isSport ? 0.12 : type === 'hatchback' ? 0.08 : 0.04);
                var topW = cabW * (roofStyle === 'box' ? 0.9 : roofStyle === 'smooth' ? 0.8 : 0.74);
                var frontInset = cabL * (roofStyle === 'box' ? 0.2 : 0.3);
                var rearInset = cabL * (type === 'hatchback' ? 0.34 : isSuv ? 0.26 : 0.22);
                var topLen = cabL - frontInset - rearInset;
                var topZc = (rearInset - frontInset) / 2;
                var glassMat = carMat('glass2', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x0d151f, metalness: 0.9, roughness: 0.07, envMapIntensity: 1.9 });
                });
                var cabMat = glassMat;
                if (!isConv) {
                    var cab = new THREE.Mesh(taperPrism(cabW, cabH, cabL,
                        { w: topW, z0: -cabL / 2 + rearInset, z1: cabL / 2 - frontInset }), cabMat);
                    cab.position.set(0, bodyTop + cabH / 2, cabZ);
                    grp.add(cab);
                    /* 缓存键带上颜色：否则换车/换漆后车顶、窗框仍是第一辆车的颜色 */
                    var roofMat = carMat('roofp_' + color, function() {
                        return new THREE.MeshPhysicalMaterial({ color: color, metalness: 0.46, roughness: 0.44, envMapIntensity: 1.1, clearcoat: 0.5, clearcoatRoughness: 0.2 });
                    });
                    if (roofStyle === 'round' || roofStyle === 'smooth') {
                        var rY = topW * (roofStyle === 'round' ? 0.17 : 0.11);
                        var dome = new THREE.Mesh(carCylGeo(), roofMat);
                        dome.rotation.x = Math.PI / 2;
                        dome.scale.set(topW * 0.5, topLen, rY);
                        dome.position.set(0, bodyTop + cabH - rY * 0.45, cabZ + topZc);
                        grp.add(dome);
                    } else {
                        var rfp = new THREE.Mesh(carBoxGeo(), roofMat);
                        rfp.scale.set(topW, 0.07, topLen);
                        rfp.position.set(0, bodyTop + cabH + 0.03, cabZ + topZc);
                        grp.add(rfp);
                    }
                    if (type === 'sedan') {
                        var deckZ0 = cabZ - cabL / 2, deckZ1 = -bl * 0.5 + 0.1;
                        if (deckZ0 - deckZ1 > 0.3) {
                            var deck = new THREE.Mesh(carBoxGeo(), roofMat);
                            deck.scale.set(bw * 0.97, 0.09, deckZ0 - deckZ1);
                            deck.position.set(0, bodyTop + 0.045, (deckZ0 + deckZ1) / 2);
                            grp.add(deck);
                        }
                    }
                    /* 肩线 + B 柱：把整块玻璃分出车窗，观感更接近真实车体 */
                    var belt = new THREE.Mesh(carBoxGeo(), roofMat);
                    belt.scale.set(cabW * 1.05, cabH * 0.19, cabL * 1.04);
                    belt.position.set(0, bodyTop + cabH * 0.09, cabZ);
                    grp.add(belt);
                    var bPillar = new THREE.Mesh(carBoxGeo(), roofMat);
                    bPillar.scale.set(cabW * 1.05, cabH * 0.74, Math.max(0.08, cabL * 0.045));
                    bPillar.position.set(0, bodyTop + cabH * 0.52, cabZ - cabL * 0.04);
                    grp.add(bPillar);
                } else {
                    var innerMat = carMat('inner', function() {
                        return new THREE.MeshStandardMaterial({ color: 0x1a1c22, metalness: 0.1, roughness: 0.85 });
                    });
                    var tub = new THREE.Mesh(carBoxGeo(), innerMat);
                    tub.scale.set(cabW * 0.96, 0.06, cabL);
                    tub.position.set(0, bodyTop + 0.03, cabZ);
                    grp.add(tub);
                    for (var si = -1; si <= 1; si += 2) {
                        var seat = new THREE.Mesh(carBoxGeo(), innerMat);
                        seat.scale.set(bw * 0.17, bh * 0.4, bl * 0.055);
                        seat.rotation.x = 0.16;
                        seat.position.set(si * bw * 0.21, bodyTop + bh * 0.25, cabZ - cabL * 0.2);
                        grp.add(seat);
                    }
                    var wsc = new THREE.Mesh(carBoxGeo(), glassMat);
                    wsc.scale.set(cabW * 0.94, bh * 0.44, 0.05);
                    wsc.rotation.x = -0.5;
                    wsc.position.set(0, bodyTop + bh * 0.3, cabZ + cabL * 0.44);
                    grp.add(wsc);
                }

                var tireMat = carMat('tire2', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x0e0e11, metalness: 0.0, roughness: 0.92 });
                });
                var RIM_FINISH = {
                    silver: { color: 0xc4cad2, roughness: 0.22 },
                    black: { color: 0x2a2d33, roughness: 0.3 },
                    gold:  { color: 0xd8b04a, roughness: 0.24 }
                };
                var rimMat = carMat('rim_' + st.rimFinish, function() {
                    var f = RIM_FINISH[st.rimFinish] || RIM_FINISH.silver;
                    return new THREE.MeshStandardMaterial({ color: f.color, metalness: 0.94, roughness: f.roughness, envMapIntensity: 1.6 });
                });
                var calMat = carMat('cal_' + st.caliper, function() {
                    return new THREE.MeshStandardMaterial({ color: st.caliper, metalness: 0.35, roughness: 0.45 });
                });
                var discMat = carMat('bdisc', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x5a5f66, metalness: 0.7, roughness: 0.55 });
                });
                var spokeGeo = rimGeoFor(st.rimStyle);
                var wx = bw * 0.5, wz = bl * 0.31;
                /* 每个车轮打包成一个 Group：轮胎/轮毂/刹车盘/卡钳整体升降，
                   避免各部件分别取不同轮高偏移导致转弯时轮子“分家”一高一低 */
                var wheelMeshes = [];
                for (var i = 0; i < 4; i++) {
                    var wpx = i < 2 ? wx : -wx, wpz = i % 2 ? wz : -wz;
                    var isRear = wpz < 0;
                    var wgrp = new THREE.Group();
                    var tire = new THREE.Mesh(carCylGeo(), tireMat);
                    tire.rotation.z = Math.PI / 2;
                    tire.scale.set(wr, wr * 0.82 * (isRear && st.rearWide ? 1.18 : 1), wr);
                    tire.position.set(wpx, wr, wpz);
                    wgrp.add(tire);
                    var rim = new THREE.Mesh(spokeGeo, rimMat);
                    rim.scale.set(wr * 1.3, wr * 1.3, wr * 1.3);
                    rim.position.set(wpx + (i < 2 ? 1 : -1) * wr * 0.06, wr, wpz);
                    wgrp.add(rim);
                    var bdisc = new THREE.Mesh(carCylGeo(), discMat);
                    bdisc.rotation.z = Math.PI / 2;
                    bdisc.scale.set(wr * 0.1, wr * 0.62, wr * 0.62);
                    bdisc.position.set(wpx + (i < 2 ? 1 : -1) * -wr * 0.1, wr, wpz);
                    wgrp.add(bdisc);
                    var cal = new THREE.Mesh(carBoxGeo(), calMat);
                    cal.scale.set(wr * 0.16, wr * 0.34, wr * 0.2);
                    cal.position.set(wpx + (i < 2 ? 1 : -1) * -wr * 0.12, wr + wr * 0.3, wpz - wr * 0.42);
                    wgrp.add(cal);
                    grp.add(wgrp);
                    wheelMeshes.push(wgrp);
                    var arch = new THREE.Mesh(carBoxGeo(), carMat('arch', function() {
                        return new THREE.MeshStandardMaterial({ color: 0x14161a, metalness: 0.2, roughness: 0.8 });
                    }));
                    arch.scale.set(bw * 0.06, wr * 0.5, wr * 2.3);
                    arch.position.set((i < 2 ? 1 : -1) * (wx + bw * 0.01), wr * 1.9, tire.position.z);
                    grp.add(arch);
                }
                var bumpMat = carMat('bump2', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x17191d, metalness: 0.25, roughness: 0.7 });
                });
                var fb = new THREE.Mesh(carBoxGeo(), bumpMat);
                fb.scale.set(bw * 1.02, bh * 0.3, bl * 0.07);
                fb.position.set(0, bodyBot + bh * 0.14, bl * 0.5);
                grp.add(fb);
                var lip = new THREE.Mesh(carBoxGeo(), bumpMat);
                lip.scale.set(bw * 1.06, 0.07, bl * 0.05);
                lip.position.set(0, bodyBot - 0.02, bl * 0.53);
                grp.add(lip);
                var rb = new THREE.Mesh(carBoxGeo(), bumpMat);
                rb.scale.set(bw * 1.02, bh * 0.3, bl * 0.07);
                rb.position.set(0, bodyBot + bh * 0.14, -bl * 0.5);
                grp.add(rb);
                var diff = new THREE.Mesh(carBoxGeo(), bumpMat);
                diff.scale.set(bw * 0.9, 0.08, bl * 0.1);
                diff.position.set(0, bodyBot - 0.01, -bl * 0.48);
                grp.add(diff);
                for (var fn = -1; fn <= 1; fn++) {
                    var fin = new THREE.Mesh(carBoxGeo(), bumpMat);
                    fin.scale.set(0.05, 0.14, bl * 0.09);
                    fin.position.set(fn * bw * 0.22, bodyBot + 0.05, -bl * 0.48);
                    grp.add(fin);
                }
                for (var sk = -1; sk <= 1; sk += 2) {
                    var skirt = new THREE.Mesh(carBoxGeo(), bumpMat);
                    skirt.scale.set(bw * 0.05, bh * 0.18, bl * 0.5);
                    skirt.position.set(sk * bw * 0.5, bodyBot + bh * 0.09, 0);
                    grp.add(skirt);
                }
                var mirMat = carMat('mirror2', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.3, roughness: 0.6 });
                });
                for (var mi = -1; mi <= 1; mi += 2) {
                    var arm = new THREE.Mesh(carBoxGeo(), mirMat);
                    arm.scale.set(bw * 0.07, 0.05, 0.1);
                    arm.position.set(mi * bw * 0.52, bodyTop + cabH * 0.28, cabZ + cabL * 0.42);
                    grp.add(arm);
                    var mir = new THREE.Mesh(carBoxGeo(), mirMat);
                    mir.scale.set(bw * 0.11, bh * 0.13, bl * 0.05);
                    mir.position.set(mi * bw * 0.58, bodyTop + cabH * 0.3, cabZ + cabL * 0.4);
                    grp.add(mir);
                }
                var headMat = carMat('head2', function() {
                    return new THREE.MeshBasicMaterial({ color: 0xfff4d0 });
                });
                var headDark = carMat('headd', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x10141a, metalness: 0.6, roughness: 0.3 });
                });
                for (var hi = -1; hi <= 1; hi += 2) {
                    var hsg = new THREE.Mesh(carBoxGeo(), headDark);
                    hsg.scale.set(bw * 0.26, bh * 0.17, 0.07);
                    hsg.position.set(hi * bw * 0.32, bodyTop - bh * 0.1, bl * 0.5 + 0.02);
                    grp.add(hsg);
                    var hl = new THREE.Mesh(carBoxGeo(), headMat);
                    hl.scale.set(bw * 0.2, bh * 0.08, 0.06);
                    hl.position.set(hi * bw * 0.32, bodyTop - bh * 0.1, bl * 0.5 + 0.045);
                    grp.add(hl);
                }
                var exhMat = carMat('exh2', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 1.0, roughness: 0.22, envMapIntensity: 1.4 });
                });
                var exhN = config.exhausts || 1;
                var exhPos = exhN === 1 ? [0] : exhN === 4 ? [-0.36, -0.2, 0.2, 0.36] : [-0.26, 0.26];
                for (var ei = 0; ei < exhPos.length; ei++) {
                    var ex = new THREE.Mesh(carCylGeo(), exhMat);
                    ex.rotation.x = Math.PI / 2;
                    ex.scale.set(bh * 0.1, bl * 0.03, bh * 0.1);
                    ex.position.set(exhPos[ei] * bw, bodyBot + bh * 0.1, -bl * 0.53);
                    grp.add(ex);
                }
                if (st.wing !== 'none') {
                    var spMat = carMat('spoilm', function() {
                        return new THREE.MeshStandardMaterial({ color: 0x14161a, metalness: 0.35, roughness: 0.55 });
                    });
                    if (st.wing === 'ducktail') {
                        var duck = new THREE.Mesh(carBoxGeo(), spMat);
                        duck.scale.set(bw * 0.92, bh * 0.09, bl * 0.1);
                        duck.rotation.x = -0.22;
                        duck.position.set(0, bodyTop + bh * 0.1, -bl * 0.46);
                        grp.add(duck);
                    } else {
                        for (var sw = -1; sw <= 1; sw += 2) {
                            var strut = new THREE.Mesh(carBoxGeo(), spMat);
                            strut.scale.set(0.06, bh * 0.5, bl * 0.05);
                            strut.position.set(sw * bw * 0.36, bodyTop + bh * 0.38, -bl * 0.42);
                            grp.add(strut);
                            var ep = new THREE.Mesh(carBoxGeo(), spMat);
                            ep.scale.set(0.04, bh * 0.2, bl * 0.12);
                            ep.position.set(sw * bw * 0.47, bodyTop + bh * 0.52, -bl * 0.45);
                            grp.add(ep);
                        }
                        var sp = new THREE.Mesh(carBoxGeo(), spMat);
                        sp.scale.set(bw * 0.94, 0.05, bl * 0.10);
                        sp.rotation.x = -0.14;
                        sp.position.set(0, bodyTop + bh * 0.52, -bl * 0.45);
                        grp.add(sp);
                    }
                }
                var lampMat = carMat('lamp', function() {
                    return new THREE.MeshBasicMaterial({ color: 0xff2a1a });
                });
                var lampY = bodyTop - bh * 0.06;
                if (tailStyle === 'led') {
                    var bar = new THREE.Mesh(carBoxGeo(), lampMat);
                    bar.scale.set(bw * 0.86, bh * 0.1, 0.09);
                    bar.position.set(0, lampY, -bl * 0.5 - 0.02);
                    grp.add(bar);
                } else if (tailStyle === 'quad') {
                    for (var q = -1; q <= 1; q += 2) for (var q2 = -1; q2 <= 1; q2 += 2) {
                        var ql = new THREE.Mesh(carCylGeo(), lampMat);
                        ql.rotation.x = Math.PI / 2;
                        ql.scale.set(bh * 0.1, 0.05, bh * 0.1);
                        ql.position.set(q * bw * 0.2 + q2 * bw * 0.14, lampY, -bl * 0.5 - 0.02);
                        grp.add(ql);
                    }
                } else if (tailStyle === 'y-shape') {
                    var yc = new THREE.Mesh(carBoxGeo(), lampMat);
                    yc.scale.set(bw * 0.5, bh * 0.09, 0.09);
                    yc.position.set(0, lampY, -bl * 0.5 - 0.02);
                    grp.add(yc);
                    for (var ys = -1; ys <= 1; ys += 2) {
                        var ya = new THREE.Mesh(carBoxGeo(), lampMat);
                        ya.scale.set(bw * 0.3, bh * 0.09, 0.09);
                        ya.rotation.z = ys * 0.55;
                        ya.position.set(ys * bw * 0.33, lampY + bh * 0.12, -bl * 0.5 - 0.02);
                        grp.add(ya);
                    }
                } else if (tailStyle === 'split') {
                    for (var ss = -1; ss <= 1; ss += 2) for (var sv = -1; sv <= 1; sv += 2) {
                        var sl = new THREE.Mesh(carBoxGeo(), lampMat);
                        sl.scale.set(bw * 0.24, bh * 0.1, 0.09);
                        sl.position.set(ss * bw * 0.31, lampY + sv * bh * 0.13, -bl * 0.5 - 0.02);
                        grp.add(sl);
                    }
                } else {
                    for (var s = -1; s <= 1; s += 2) {
                        var lamp = new THREE.Mesh(carBoxGeo(), lampMat);
                        lamp.scale.set(bw * 0.28, bh * 0.18, 0.1);
                        lamp.position.set(s * bw * 0.3, lampY, -bl * 0.5 - 0.02);
                        grp.add(lamp);
                    }
                }
                if (isSuv) {
                    var railMat = carMat('rail', function() {
                        return new THREE.MeshStandardMaterial({ color: 0x8a9098, metalness: 0.9, roughness: 0.3 });
                    });
                    for (var rl = -1; rl <= 1; rl += 2) {
                        var rail = new THREE.Mesh(carBoxGeo(), railMat);
                        rail.scale.set(0.08, 0.07, cabL * 0.86);
                        rail.position.set(rl * topW * 0.4, bodyTop + cabH + 0.1, cabZ + topZc);
                        grp.add(rail);
                    }
                }
                var featMat = carMat('feat', function() {
                    return new THREE.MeshStandardMaterial({ color: 0x14161a, metalness: 0.4, roughness: 0.55 });
                });
                if (st.hoodScoop) {
                    var scoop = new THREE.Mesh(carBoxGeo(), featMat);
                    scoop.scale.set(bw * 0.3, bh * 0.14, bl * 0.14);
                    scoop.rotation.x = -0.1;
                    scoop.position.set(0, bodyTop + bh * 0.06, bl * 0.3);
                    grp.add(scoop);
                    var scoopMouth = new THREE.Mesh(carBoxGeo(), featMat);
                    scoopMouth.scale.set(bw * 0.24, bh * 0.1, 0.05);
                    scoopMouth.position.set(0, bodyTop + bh * 0.07, bl * 0.37);
                    grp.add(scoopMouth);
                }
                if (st.sideIntake) {
                    for (var si2 = -1; si2 <= 1; si2 += 2) {
                        var intake = new THREE.Mesh(carBoxGeo(), featMat);
                        intake.scale.set(bw * 0.05, bh * 0.3, bl * 0.14);
                        intake.position.set(si2 * bw * 0.5, bodyTop - bh * 0.12, -bl * 0.16);
                        grp.add(intake);
                    }
                }
                if (st.roofFin && !isConv) {
                    var fin = new THREE.Mesh(carBoxGeo(), featMat);
                    fin.scale.set(0.06, bh * 0.12, bl * 0.07);
                    fin.rotation.x = 0.5;
                    fin.position.set(0, bodyTop + cabH + (roofStyle === 'box' ? 0.09 : 0.05), cabZ + topZc + topLen * 0.42);
                    grp.add(fin);
                }
                var chromeMat = carMat('chrome', function() {
                    return new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.95, roughness: 0.2, envMapIntensity: 1.5 });
                });
                if (st.grille === 'slat') {
                    for (var gs = 0; gs < 3; gs++) {
                        var slat = new THREE.Mesh(carBoxGeo(), chromeMat);
                        slat.scale.set(bw * 0.44, bh * 0.045, 0.05);
                        slat.position.set(0, bodyBot + bh * (0.34 + gs * 0.1), bl * 0.53);
                        grp.add(slat);
                    }
                } else if (st.grille === 'mouth') {
                    var mouth = new THREE.Mesh(carBoxGeo(), featMat);
                    mouth.scale.set(bw * 0.6, bh * 0.24, 0.06);
                    mouth.position.set(0, bodyBot + bh * 0.3, bl * 0.53);
                    grp.add(mouth);
                    var mouthBar = new THREE.Mesh(carBoxGeo(), chromeMat);
                    mouthBar.scale.set(bw * 0.56, bh * 0.03, 0.05);
                    mouthBar.position.set(0, bodyBot + bh * 0.42, bl * 0.538);
                    grp.add(mouthBar);
                } else {
                    for (var vt = -2; vt <= 2; vt++) {
                        var vs = new THREE.Mesh(carBoxGeo(), chromeMat);
                        vs.scale.set(bw * 0.03, bh * 0.3, 0.05);
                        vs.position.set(vt * bw * 0.1, bodyBot + bh * 0.42, bl * 0.53);
                        grp.add(vs);
                    }
                }
                if (type === 'hyper') {
                    for (var cw = -1; cw <= 1; cw += 2) {
                        var winglet = new THREE.Mesh(carBoxGeo(), featMat);
                        winglet.scale.set(bw * 0.14, 0.05, bl * 0.07);
                        winglet.rotation.z = cw * 0.3;
                        winglet.position.set(cw * bw * 0.5, bodyBot + 0.02, bl * 0.49);
                        grp.add(winglet);
                    }
                }
                /* 车身 / 车轮分离：车轮单独贴合地面，车身负责俯仰与侧倾 */
                var bodyGrp = new THREE.Group();
                var bodyKids = [];
                for (var ci = grp.children.length - 1; ci >= 0; ci--) {
                    var chd = grp.children[ci];
                    if (wheelMeshes.indexOf(chd) < 0) bodyKids.push(chd);
                }
                for (var ck = 0; ck < bodyKids.length; ck++) {
                    grp.remove(bodyKids[ck]);
                    bodyGrp.add(bodyKids[ck]);
                }
                grp.add(bodyGrp);
                grp.userData.body = bodyGrp;
                grp.userData.wheels = wheelMeshes;
                grp.userData.wheelY0 = 0;   /* 车轮已打包成 Group，组内部件自带初始高度，组偏移从 0 起算 */
                grp.traverse(function(n) { if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; } });
                return grp;
            }

            function showWebGLRequired(errMsg) {
                if (document.getElementById('gl-required')) return;
                var d = document.createElement('div');
                d.id = 'gl-required';
                d.style.cssText = 'position:fixed;inset:0;z-index:2000;display:flex;flex-direction:column;align-items:center;justify-content:center;' +
                    'background:radial-gradient(ellipse at 50% 30%, rgba(46,24,66,0.97), rgba(6,8,14,0.985));' +
                    'color:#fff;text-align:center;padding:24px;font-family:"Segoe UI",Arial,sans-serif;';
                d.innerHTML =
                    '<div style="font-size:clamp(1.4rem,5vw,2.4rem);font-weight:900;letter-spacing:6px;background:linear-gradient(135deg,#ffd97a,#ff7a3c);' +
                    '-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;margin-bottom:18px;">需要 WebGL 才能运行</div>' +
                    '<div style="max-width:560px;font-size:0.95rem;line-height:1.9;color:rgba(255,255,255,0.82);">' +
                    '本游戏为全 3D 渲染（three.js 已完整内嵌，无需联网），需要浏览器启用 WebGL 硬件加速。<br>' +
                    '请使用最新版 Chrome / Edge / Safari / Firefox，并在系统或浏览器设置中开启硬件加速（GPU）。<br>' +
                    '笔记本用户请确认显卡驱动已安装、未被禁用。</div>' +
                    (errMsg ? '<div style="margin-top:16px;font-size:0.8rem;color:#ff9a8a;max-width:560px;word-break:break-all;">' +
                        String(errMsg).replace(/[<>&]/g, '').slice(0, 300) + '</div>' : '');
                document.body.appendChild(d);
            }


            function createSoftRenderer(canvas) {
                var ctx = canvas.getContext('2d', { alpha: false });
                var pr = 1, rw = 2, rh = 2;
                var img = null, px = null, zb = null;
                var R = {
                    domElement: canvas,
                    shadowMap: { enabled: false, type: 0 },
                    outputEncoding: 0, toneMapping: 0, toneMappingExposure: 1,
                    info: { render: { calls: 0, triangles: 0, points: 0, lines: 0 } },
                    setPixelRatio: function (v) { pr = v; resize(curW, curH); },
                    setSize: function (w, h) { resize(w, h); },
                    setRenderTarget: function () {},
                    getContext: function () { return null; },
                    dispose: function () {},
                    render: render
                };
                var curW = 960, curH = 540;

                function resize(cssW, cssH) {
                    curW = cssW || 960; curH = cssH || 540;
                    var scale = 0.55 * pr + 0.30;
                    if (typeof IS_MOBILE !== 'undefined' && IS_MOBILE) scale = Math.min(scale, 0.85);
                    var w = Math.round(curW * scale);
                    if (w < 340) w = 340; else if (w > 1920) w = 1920;
                    var h = Math.round(w * curH / Math.max(1, curW));
                    if (h < 190) h = 190;
                    if (w === rw && h === rh) return;
                    rw = w; rh = h;
                    canvas.width = w; canvas.height = h;
                    img = ctx.createImageData(w, h);
                    px = new Uint32Array(img.data.buffer);
                    zb = new Float32Array(w * h);
                }

                var texCache = new Map();
                var mipQ = [];
                var scratchCv = document.createElement('canvas');
                var scratchCx = scratchCv.getContext('2d', { willReadFrequently: true });
                function texPixels(tex) {
                    var im = tex && tex.image;
                    if (!im) return null;
                    var w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
                    if (!w || !h) return null;
                    var ver = im.__softVer || 0;
                    var e = texCache.get(im);
                    if (e && e.ver === ver) return e;
                    var u32;
                    if (typeof im.getContext === 'function') {
                        /* 统一走 willReadFrequently 中转画布读像素，避免 GPU 回读造成的卡顿 */
                        if (scratchCv.width !== w || scratchCv.height !== h) { scratchCv.width = w; scratchCv.height = h; }
                        scratchCx.clearRect(0, 0, w, h);
                        scratchCx.drawImage(im, 0, 0);
                        u32 = new Uint32Array(scratchCx.getImageData(0, 0, w, h).data.buffer);
                    } else if (im.data && im.data.length === w * h * 4) {
                        u32 = new Uint32Array(im.data.buffer);
                    } else {
                        if (!im.complete) return null;
                        if (scratchCv.width !== w || scratchCv.height !== h) { scratchCv.width = w; scratchCv.height = h; }
                        scratchCx.clearRect(0, 0, w, h);
                        scratchCx.drawImage(im, 0, 0);
                        u32 = new Uint32Array(scratchCx.getImageData(0, 0, w, h).data.buffer);
                    }
                    e = { u32: u32, w: w, h: h, ver: ver, mips: [{ u32: u32, w: w, h: h }] };
                    texCache.set(im, e);
                    /* 一次性建完整 MIP 链：否则远处墙面会因为 LOD 被钳到 1/4 分辨率而糊成马赛克 */
                    while (e.mips[e.mips.length - 1].w > 1 || e.mips[e.mips.length - 1].h > 1) mipNext(e);
                    return e;
                }

                function mipNext(e) {
                    var s = e.mips[e.mips.length - 1];
                    var w = s.w > 1 ? s.w >> 1 : 1, h = s.h > 1 ? s.h >> 1 : 1;
                    var srcA = s.u32, dst = new Uint32Array(w * h);
                    for (var y = 0; y < h; y++) {
                        var y0 = y * 2, y1 = y0 + 1 < s.h ? y0 + 1 : s.h - 1;
                        var row0 = y0 * s.w, row1 = y1 * s.w, rowD = y * w;
                        for (var x = 0; x < w; x++) {
                            var x0 = x * 2, x1 = x0 + 1 < s.w ? x0 + 1 : s.w - 1;
                            var a = srcA[row0 + x0], b = srcA[row0 + x1], c = srcA[row1 + x0], d = srcA[row1 + x1];
                            var rr = ((a & 255) + (b & 255) + (c & 255) + (d & 255)) >> 2;
                            var gg = (((a >> 8) & 255) + ((b >> 8) & 255) + ((c >> 8) & 255) + ((d >> 8) & 255)) >> 2;
                            var bb = (((a >> 16) & 255) + ((b >> 16) & 255) + ((c >> 16) & 255) + ((d >> 16) & 255)) >> 2;
                            var aa = ((a >>> 24) + (b >>> 24) + (c >>> 24) + (d >>> 24)) >> 2;
                            dst[rowD + x] = (aa << 24) | (bb << 16) | (gg << 8) | rr;
                        }
                    }
                    e.mips.push({ u32: dst, w: w, h: h });
                }
                function mipPump() {
                    if (!mipQ.length) return;
                    var t0 = performance.now();
                    while (mipQ.length && performance.now() - t0 < 3) {
                        var e = mipQ[0], s = e.mips[e.mips.length - 1];
                        if (s.w > 1 || s.h > 1) mipNext(e);
                        else mipQ.shift();
                    }
                }

                function mul4(out, a, b) {
                    for (var i = 0; i < 4; i++) {
                        var a0 = a[i], a1 = a[4 + i], a2 = a[8 + i], a3 = a[12 + i];
                        for (var j = 0; j < 4; j++) {
                            out[j * 4 + i] = a0 * b[j * 4] + a1 * b[j * 4 + 1] + a2 * b[j * 4 + 2] + a3 * b[j * 4 + 3];
                        }
                    }
                    return out;
                }
                function mul4Inst(out, a, arr, o) {
                    for (var i = 0; i < 4; i++) {
                        var a0 = a[i], a1 = a[4 + i], a2 = a[8 + i], a3 = a[12 + i];
                        for (var j = 0; j < 4; j++) {
                            out[j * 4 + i] = a0 * arr[o + j * 4] + a1 * arr[o + j * 4 + 1] + a2 * arr[o + j * 4 + 2] + a3 * arr[o + j * 4 + 3];
                        }
                    }
                    return out;
                }
                var nrmM = new Float32Array(9);
                function normalMat3(m) {
                    var m0 = m[0], m1 = m[4], m2 = m[8],
                        m3 = m[1], m4 = m[5], m5 = m[9],
                        m6 = m[2], m7 = m[6], m8 = m[10];
                    var c00 = m4 * m8 - m5 * m7, c01 = m5 * m6 - m3 * m8, c02 = m3 * m7 - m4 * m6;
                    var c10 = m2 * m7 - m1 * m8, c11 = m0 * m8 - m2 * m6, c12 = m1 * m6 - m0 * m7;
                    var c20 = m1 * m5 - m2 * m4, c21 = m2 * m3 - m0 * m5, c22 = m0 * m4 - m1 * m3;
                    var det = m0 * c00 + m1 * c01 + m2 * c02;
                    if (!det || !isFinite(det)) { nrmM[0] = 1; nrmM[1] = 0; nrmM[2] = 0; nrmM[3] = 0; nrmM[4] = 1; nrmM[5] = 0; nrmM[6] = 0; nrmM[7] = 0; nrmM[8] = 1; return nrmM; }
                    var id = 1 / det;
                    nrmM[0] = c00 * id; nrmM[1] = c01 * id; nrmM[2] = c02 * id;
                    nrmM[3] = c10 * id; nrmM[4] = c11 * id; nrmM[5] = c12 * id;
                    nrmM[6] = c20 * id; nrmM[7] = c21 * id; nrmM[8] = c22 * id;
                    return nrmM;
                }
                function maxScale(m) {
                    var x = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
                    var y = Math.sqrt(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]);
                    var z = Math.sqrt(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);
                    return x > y ? (x > z ? x : z) : (y > z ? y : z);
                }
                function maxScaleAt(arr, o) {
                    var x = Math.sqrt(arr[o] * arr[o] + arr[o + 1] * arr[o + 1] + arr[o + 2] * arr[o + 2]);
                    var y = Math.sqrt(arr[o + 4] * arr[o + 4] + arr[o + 5] * arr[o + 5] + arr[o + 6] * arr[o + 6]);
                    var z = Math.sqrt(arr[o + 8] * arr[o + 8] + arr[o + 9] * arr[o + 9] + arr[o + 10] * arr[o + 10]);
                    return x > y ? (x > z ? x : z) : (y > z ? y : z);
                }
                function aces(x) {
                    if (x <= 0) return 0;
                    var y = x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14);
                    return y > 1 ? 1 : y;
                }

                var curV = null;
                var ambR = 0, ambG = 0, ambB = 0;
                var hSR = 0, hSG = 0, hSB = 0, hGR = 0, hGG = 0, hGB = 0, hemiOn = false;
                var dirN = 0;
                var dCR = new Float32Array(8), dCG = new Float32Array(8), dCB = new Float32Array(8);
                var dVX = new Float32Array(8), dVY = new Float32Array(8), dVZ = new Float32Array(8);
                var fogOn = true, fogNear = 220, fogFar = 1100;
                var fogR = 0.5, fogG = 0.7, fogB = 0.9;
                var fogR255 = 128, fogG255 = 178, fogB255 = 230;
                var PVf = new Float32Array(16);
                var tmpMV = new Float32Array(16), tmpPV = new Float32Array(16);
                var instMV = new Float32Array(16), instPV = new Float32Array(16);
                var frustum = new Float32Array(24);

                var STR = 15;
                var vbA = new Float32Array(8 * STR), vbB = new Float32Array(8 * STR);
                var clipBuf = null, clipN = 0;
                var SX = new Float32Array(8), SY = new Float32Array(8), SZ = new Float32Array(8);
                var CR = new Float32Array(8), CG = new Float32Array(8), CB = new Float32Array(8);
                var FCR = new Float32Array(8), FCG = new Float32Array(8), FCB = new Float32Array(8);
                var UW = new Float32Array(8), VW = new Float32Array(8), IW = new Float32Array(8);

                var D = {
                    mv: null, pv: null, nm: null, unlit: false, tex: null,
                    specK: 0, specExp: 16, sR: 1, sG: 1, sB: 1,
                    eR: 0, eG: 0, eB: 0, fogM: true, side: 0,
                    blend: false, alphaOp: 1, alphaTest: 0, zwrite: true,
                    repX: 1, repY: 1, offX: 0, offY: 0, flipY: true,
                    wrapS: 1000, wrapT: 1000, mR: 1, mG: 1, mB: 1, flipN: false
                };

                function buildFrustum(E) {
                    var p = [
                        E[0] + E[3], E[4] + E[7], E[8] + E[11], E[12] + E[15],
                        -E[0] + E[3], -E[4] + E[7], -E[8] + E[11], -E[12] + E[15],
                        E[1] + E[3], E[5] + E[7], E[9] + E[11], E[13] + E[15],
                        -E[1] + E[3], -E[5] + E[7], -E[9] + E[11], -E[13] + E[15],
                        E[2] + E[3], E[6] + E[7], E[10] + E[11], E[14] + E[15],
                        -E[2] + E[3], -E[6] + E[7], -E[10] + E[11], -E[14] + E[15]
                    ];
                    for (var i = 0; i < 6; i++) {
                        var o = i * 4;
                        var l = Math.sqrt(p[o] * p[o] + p[o + 1] * p[o + 1] + p[o + 2] * p[o + 2]) || 1;
                        frustum[o] = p[o] / l; frustum[o + 1] = p[o + 1] / l;
                        frustum[o + 2] = p[o + 2] / l; frustum[o + 3] = p[o + 3] / l;
                    }
                }
                function sphereVisible(cx, cy, cz, r) {
                    for (var i = 0; i < 6; i++) {
                        var o = i * 4;
                        if (frustum[o] * cx + frustum[o + 1] * cy + frustum[o + 2] * cz + frustum[o + 3] < -r) return false;
                    }
                    return true;
                }

                var opq = [], trn = [], lts = [];
                function walk(o) {
                    if (o.visible === false) return;
                    if (o.isLight) { if (lts.length < 16) lts.push(o); return; }
                    if (o.isMesh && o.material) {
                        var mt = o.material;
                        var isT = mt.transparent === true || (mt.opacity !== undefined && mt.opacity < 1);
                        (isT ? trn : opq).push(o);
                    }
                    var ch = o.children;
                    for (var i = 0; i < ch.length; i++) walk(ch[i]);
                }
                function byRenderOrder(a, b) { return (a.renderOrder || 0) - (b.renderOrder || 0); }
                function byDepthFar(a, b) { return b.__softDepth - a.__softDepth; }

                function prepLights() {
                    ambR = ambG = ambB = 0; hSR = hSG = hSB = hGR = hGG = hGB = 0; hemiOn = false; dirN = 0;
                    for (var i = 0; i < lts.length; i++) {
                        var L = lts[i], it = L.intensity;
                        if (L.isAmbientLight) {
                            ambR += L.color.r * it; ambG += L.color.g * it; ambB += L.color.b * it;
                        } else if (L.isHemisphereLight) {
                            hSR += L.color.r * it; hSG += L.color.g * it; hSB += L.color.b * it;
                            hGR += L.groundColor.r * it; hGG += L.groundColor.g * it; hGB += L.groundColor.b * it;
                            hemiOn = true;
                        } else if (L.isDirectionalLight && dirN < 8) {
                            var tg = L.target;
                            var dx = L.position.x - (tg ? tg.position.x : 0);
                            var dy = L.position.y - (tg ? tg.position.y : 0);
                            var dz = L.position.z - (tg ? tg.position.z : 0);
                            var dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
                            dx /= dl; dy /= dl; dz /= dl;
                            dVX[dirN] = curV[0] * dx + curV[4] * dy + curV[8] * dz;
                            dVY[dirN] = curV[1] * dx + curV[5] * dy + curV[9] * dz;
                            dVZ[dirN] = curV[2] * dx + curV[6] * dy + curV[10] * dz;
                            dCR[dirN] = L.color.r * it; dCG[dirN] = L.color.g * it; dCB[dirN] = L.color.b * it;
                            dirN++;
                        }
                    }
                }

                function transformV(dst, o, p, vi) {
                    var x = p[vi * 3], y = p[vi * 3 + 1], z = p[vi * 3 + 2];
                    var pv = D.pv;
                    dst[o] = pv[0] * x + pv[4] * y + pv[8] * z + pv[12];
                    dst[o + 1] = pv[1] * x + pv[5] * y + pv[9] * z + pv[13];
                    dst[o + 2] = pv[2] * x + pv[6] * y + pv[10] * z + pv[14];
                    dst[o + 3] = pv[3] * x + pv[7] * y + pv[11] * z + pv[15];
                    var mv = D.mv;
                    dst[o + 4] = mv[0] * x + mv[4] * y + mv[8] * z + mv[12];
                    dst[o + 5] = mv[1] * x + mv[5] * y + mv[9] * z + mv[13];
                    dst[o + 6] = mv[2] * x + mv[6] * y + mv[10] * z + mv[14];
                }
                function planeVal(s, o, pl) {
                    if (pl === 0) return s[o + 3] - 0.02;
                    if (pl === 1) return s[o + 2] + s[o + 3];
                    return s[o + 3] - s[o + 2];
                }
                function clipPass(src, n, pl) {
                    var dst = (src === vbA) ? vbB : vbA;
                    var out = 0, pi = (n - 1) * STR, f, o;
                    var fp = planeVal(src, pi, pl);
                    var fpIn = fp >= 0;
                    for (var i = 0; i < n; i++) {
                        var pj = i * STR;
                        var fc = planeVal(src, pj, pl);
                        var fcIn = fc >= 0;
                        if (fcIn !== fpIn) {
                            var t = fp / (fp - fc);
                            o = out * STR;
                            for (f = 0; f < STR; f++) dst[o + f] = src[pi + f] + (src[pj + f] - src[pi + f]) * t;
                            out++;
                        }
                        if (fcIn) {
                            o = out * STR;
                            for (f = 0; f < STR; f++) dst[o + f] = src[pj + f];
                            out++;
                        }
                        pi = pj; fp = fc; fpIn = fcIn;
                    }
                    clipBuf = dst; clipN = out;
                    return out;
                }
                function anyFail(src, n, pl) {
                    for (var i = 0; i < n; i++) if (planeVal(src, i * STR, pl) < 0) return true;
                    return false;
                }

                function shadeVert(s, o, k) {
                    var nx = s[o + 7], ny = s[o + 8], nz = s[o + 9];
                    var nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
                    if (nl > 1e-6) { nx /= nl; ny /= nl; nz /= nl; } else { nx = 0; ny = 1; nz = 0; }
                    if (D.flipN) { nx = -nx; ny = -ny; nz = -nz; }
                    var lr, lg, lb;
                    if (D.unlit) { lr = 1; lg = 1; lb = 1; }
                    else {
                        lr = ambR; lg = ambG; lb = ambB;
                        if (hemiOn) {
                            var hy = 0.5 + 0.5 * (curV[1] * nx + curV[5] * ny + curV[9] * nz);
                            lr += hSR + (hGR - hSR) * hy;
                            lg += hSG + (hGG - hSG) * hy;
                            lb += hSB + (hGB - hSB) * hy;
                        }
                        var vx = -s[o + 4], vy = -s[o + 5], vz = -s[o + 6];
                        var vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
                        if (vl < 1e-5) vl = 1;
                        vx /= vl; vy /= vl; vz /= vl;
                        var specK = D.specK;
                        for (var d = 0; d < dirN; d++) {
                            var dp = nx * dVX[d] + ny * dVY[d] + nz * dVZ[d];
                            if (dp > 0) {
                                lr += dCR[d] * dp; lg += dCG[d] * dp; lb += dCB[d] * dp;
                                if (specK > 0) {
                                    var hx = dVX[d] + vx, hy2 = dVY[d] + vy, hz = dVZ[d] + vz;
                                    var hl = Math.sqrt(hx * hx + hy2 * hy2 + hz * hz);
                                    if (hl < 1e-5) hl = 1;
                                    var hd = (nx * hx + ny * hy2 + nz * hz) / hl;
                                    if (hd > 0.25) {
                                        var sp = Math.pow(hd, D.specExp) * specK;
                                        lr += dCR[d] * sp * D.sR; lg += dCG[d] * sp * D.sG; lb += dCB[d] * sp * D.sB;
                                    }
                                }
                            }
                        }
                    }
                    var rr = s[o + 10] * lr + D.eR, rg = s[o + 11] * lg + D.eG, rb = s[o + 12] * lb + D.eB;
                    rr = aces(rr); rg = aces(rg); rb = aces(rb);
                    var t = 0;
                    if (fogOn && D.fogM) {
                        var dpt = -s[o + 6];
                        t = (dpt - fogNear) / (fogFar - fogNear);
                        if (t <= 0) t = 0; else if (t >= 1) t = 1; else t = t * t * (3 - 2 * t);
                    }
                    if (D.tex) {
                        var q = 255 * (1 - t);
                        CR[k] = rr * q; CG[k] = rg * q; CB[k] = rb * q;
                        FCR[k] = fogR255 * t; FCG[k] = fogG255 * t; FCB[k] = fogB255 * t;
                    } else {
                        CR[k] = (rr * (1 - t) + fogR * t) * 255;
                        CG[k] = (rg * (1 - t) + fogG * t) * 255;
                        CB[k] = (rb * (1 - t) + fogB * t) * 255;
                        FCR[k] = 0; FCG[k] = 0; FCB[k] = 0;
                    }
                }

                function rasterTri(i0, i1, i2) {
                    var x0 = SX[i0], y0 = SY[i0], x1 = SX[i1], y1 = SY[i1], x2 = SX[i2], y2 = SY[i2];
                    var Dn = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
                    if (Dn === 0) return;
                    var side = D.side;
                    if (side === 0) { if (Dn >= 0) return; }
                    else if (side === 1) { if (Dn <= 0) return; }
                    var minx = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
                    var maxx = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
                    var miny = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
                    var maxy = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
                    var ix0 = Math.ceil(minx - 0.5), ix1 = Math.floor(maxx - 0.5);
                    var iy0 = Math.ceil(miny - 0.5), iy1 = Math.floor(maxy - 0.5);
                    if (ix0 < 0) ix0 = 0; if (iy0 < 0) iy0 = 0;
                    if (ix1 > rw - 1) ix1 = rw - 1; if (iy1 > rh - 1) iy1 = rh - 1;
                    if (ix0 > ix1 || iy0 > iy1) return;
                    var iDn = 1 / Dn;
                    var a0 = (y1 - y2) * iDn, b0 = (x2 - x1) * iDn, c0 = (x1 * y2 - x2 * y1) * iDn;
                    var a1 = (y2 - y0) * iDn, b1 = (x0 - x2) * iDn, c1 = (x2 * y0 - x0 * y2) * iDn;
                    var a2 = -a0 - a1, b2 = -b0 - b1, c2 = 1 - c0 - c1;
                    var x = ix0 + 0.5, y = iy0 + 0.5;
                    var zA = a0 * SZ[i0] + a1 * SZ[i1] + a2 * SZ[i2], zB = b0 * SZ[i0] + b1 * SZ[i1] + b2 * SZ[i2], zC = c0 * SZ[i0] + c1 * SZ[i1] + c2 * SZ[i2];
                    var rA = a0 * CR[i0] + a1 * CR[i1] + a2 * CR[i2], rB = b0 * CR[i0] + b1 * CR[i1] + b2 * CR[i2], rC = c0 * CR[i0] + c1 * CR[i1] + c2 * CR[i2];
                    var gA = a0 * CG[i0] + a1 * CG[i1] + a2 * CG[i2], gB = b0 * CG[i0] + b1 * CG[i1] + b2 * CG[i2], gC = c0 * CG[i0] + c1 * CG[i1] + c2 * CG[i2];
                    var bA = a0 * CB[i0] + a1 * CB[i1] + a2 * CB[i2], bB = b0 * CB[i0] + b1 * CB[i1] + b2 * CB[i2], bC = c0 * CB[i0] + c1 * CB[i1] + c2 * CB[i2];
                    var tex = D.tex, frA = 0, frB = 0, frC = 0, fgA = 0, fgB = 0, fgC = 0, fbA = 0, fbB = 0, fbC = 0;
                    var uwA = 0, uwB = 0, uwC = 0, vwA = 0, vwB = 0, vwC = 0, iwA = 0, iwB = 0, iwC = 0;
                    if (tex) {
                        frA = a0 * FCR[i0] + a1 * FCR[i1] + a2 * FCR[i2]; frB = b0 * FCR[i0] + b1 * FCR[i1] + b2 * FCR[i2]; frC = c0 * FCR[i0] + c1 * FCR[i1] + c2 * FCR[i2];
                        fgA = a0 * FCG[i0] + a1 * FCG[i1] + a2 * FCG[i2]; fgB = b0 * FCG[i0] + b1 * FCG[i1] + b2 * FCG[i2]; fgC = c0 * FCG[i0] + c1 * FCG[i1] + c2 * FCG[i2];
                        fbA = a0 * FCB[i0] + a1 * FCB[i1] + a2 * FCB[i2]; fbB = b0 * FCB[i0] + b1 * FCB[i1] + b2 * FCB[i2]; fbC = c0 * FCB[i0] + c1 * FCB[i1] + c2 * FCB[i2];
                        uwA = a0 * UW[i0] + a1 * UW[i1] + a2 * UW[i2]; uwB = b0 * UW[i0] + b1 * UW[i1] + b2 * UW[i2]; uwC = c0 * UW[i0] + c1 * UW[i1] + c2 * UW[i2];
                        vwA = a0 * VW[i0] + a1 * VW[i1] + a2 * VW[i2]; vwB = b0 * VW[i0] + b1 * VW[i1] + b2 * VW[i2]; vwC = c0 * VW[i0] + c1 * VW[i1] + c2 * VW[i2];
                        iwA = a0 * IW[i0] + a1 * IW[i1] + a2 * IW[i2]; iwB = b0 * IW[i0] + b1 * IW[i1] + b2 * IW[i2]; iwC = c0 * IW[i0] + c1 * IW[i1] + c2 * IW[i2];
                    }
                    var blend = D.blend, alphaOp = D.alphaOp, alphaTest = D.alphaTest;
                    var zwrite = D.zwrite;
                    var texU32 = tex ? tex.u32 : null, tw = tex ? tex.w : 0, th = tex ? tex.h : 0;
                    var tw0 = tw, th0 = th, mipN = tex ? tex.mips.length : 0;
                    var repX = D.repX, repY = D.repY, offX = D.offX, offY = D.offY;
                    var wrapS = D.wrapS, wrapT = D.wrapT, flipY = D.flipY;
                    /* 热路径特化：不透明 + 有纹理 + 重复环绕 + 写深度 + 无 alpha 测试
                       结果与通用路径逐位一致（原通用路径里 wrap 分支中恒不成立的判断在此被裁掉） */
                    var fastTex = !!tex && !blend && alphaTest === 0 && zwrite && wrapS === 1000 && wrapT === 1000;
                    var rowIdx = iy0 * rw;
                    var zv = zA * x + zB * y + zC, rv = rA * x + rB * y + rC, gv = gA * x + gB * y + gC, bv = bA * x + bB * y + bC;
                    var l0 = a0 * x + b0 * y + c0, l1 = a1 * x + b1 * y + c1;
                    var frv = 0, fgv = 0, fbv = 0, uwv = 0, vvw = 0, iwv = 0;
                    if (tex) {
                        frv = frA * x + frB * y + frC; fgv = fgA * x + fgB * y + fgC; fbv = fbA * x + fbB * y + fbC;
                        uwv = uwA * x + uwB * y + uwC; vvw = vwA * x + vwB * y + vwC; iwv = iwA * x + iwB * y + iwC;
                    }
                    var md0 = a0 > 0 ? 1 : (a0 < 0 ? -1 : 0), sl0 = 0, ip0 = 0;
                    if (md0) { sl0 = -b0 / a0; ip0 = -c0 / a0; }
                    var md1 = a1 > 0 ? 1 : (a1 < 0 ? -1 : 0), sl1 = 0, ip1 = 0;
                    if (md1) { sl1 = -b1 / a1; ip1 = -c1 / a1; }
                    var md2 = a2 > 0 ? 1 : (a2 < 0 ? -1 : 0), sl2 = 0, ip2 = 0;
                    if (md2) { sl2 = -b2 / a2; ip2 = -c2 / a2; }
                    for (var yy = iy0; yy <= iy1; yy++) {
                        var yc = yy + 0.5, bn;
                        var xs = ix0, xe = ix1;
                        if (md0) {
                            bn = sl0 * yc + ip0;
                            if (bn > 65536) bn = 65536; else if (bn < -65536) bn = -65536;
                            bn = bn | 0;
                            if (md0 > 0) { if (bn > xs) xs = bn; } else if (bn < xe) xe = bn;
                        }
                        if (md1) {
                            bn = sl1 * yc + ip1;
                            if (bn > 65536) bn = 65536; else if (bn < -65536) bn = -65536;
                            bn = bn | 0;
                            if (md1 > 0) { if (bn > xs) xs = bn; } else if (bn < xe) xe = bn;
                        }
                        if (md2) {
                            bn = sl2 * yc + ip2;
                            if (bn > 65536) bn = 65536; else if (bn < -65536) bn = -65536;
                            bn = bn | 0;
                            if (md2 > 0) { if (bn > xs) xs = bn; } else if (bn < xe) xe = bn;
                        }
                        if (mipN > 1 && xs <= xe) {
                            var xm = (xs + xe) * 0.5 + 0.5;
                            var iw0 = iwA * xm + iwB * yc + iwC;
                            if (iw0 > 1e-7) {
                                var u0w = uwA * xm + uwB * yc + uwC, v0w = vwA * xm + vwB * yc + vwC;
                                var invW = 1 / (iw0 * iw0);
                                var gU = Math.abs((uwA * iw0 - u0w * iwA) * invW);
                                var gU2 = Math.abs((uwB * iw0 - u0w * iwB) * invW);
                                if (gU2 > gU) gU = gU2;
                                var gV = Math.abs((vwA * iw0 - v0w * iwA) * invW);
                                var gV2 = Math.abs((vwB * iw0 - v0w * iwB) * invW);
                                if (gV2 > gV) gV = gV2;
                                gU *= repX * tw0; gV *= repY * th0;
                                var gLod = gU > gV ? gU : gV;
                                if (gLod > 1) {
                                    var lod = Math.floor(Math.log(gLod) * 1.4426950408889634 - 0.25);
                                    if (lod < 0) lod = 0; else if (lod > mipN - 1) lod = mipN - 1;
                                    var tmip = tex.mips[lod];
                                    texU32 = tmip.u32; tw = tmip.w; th = tmip.h;
                                } else {
                                    texU32 = tex.u32; tw = tw0; th = th0;
                                }
                            }
                        }
                        if (xs <= xe) {
                        var dxs = xs - ix0;
                        var xi = rowIdx + xs;
                        var zz = zv + zA * dxs, rr = rv + rA * dxs, gg = gv + gA * dxs, bb2 = bv + bA * dxs;
                        var q0 = l0 + a0 * dxs, q1 = l1 + a1 * dxs;
                        var fr2 = frv + frA * dxs, fg2 = fgv + fgA * dxs, fb2 = fbv + fbA * dxs;
                        var uw2 = uwv + uwA * dxs, vw2 = vvw + vwA * dxs, iw2 = iwv + iwA * dxs;
                        if (fastTex) {
                        for (var xx = xs; xx <= xe; xx++) {
                            if (zz < zb[xi] && q0 >= 0 && q1 >= 0 && q0 + q1 <= 1) {
                                var wv = 1 / iw2;
                                var u = uw2 * wv * repX + offX;
                                u -= u | 0; if (u < 0) u += 1;
                                var v = vw2 * wv * repY + offY;
                                v -= v | 0; if (v < 0) v += 1;
                                if (flipY) v = 1 - v;
                                var fxU = u * tw - 0.5, fyU = v * th - 0.5;
                                var bx0 = fxU >= 0 ? (fxU | 0) : -1, by0 = fyU >= 0 ? (fyU | 0) : -1;
                                var btx = fxU - bx0, bty = fyU - by0;
                                var bx1 = bx0 + 1, by1 = by0 + 1;
                                if (bx0 < 0) bx0 += tw; if (bx1 >= tw) bx1 -= tw;
                                if (by0 < 0) by0 += th; if (by1 >= th) by1 -= th;
                                var b00 = texU32[by0 * tw + bx0], b10 = texU32[by0 * tw + bx1];
                                var b01 = texU32[by1 * tw + bx0], b11 = texU32[by1 * tw + bx1];
                                var tr = (b00 & 255) + ((((b10 & 255) - (b00 & 255)) * btx) | 0);
                                var tg2 = (((b00 >> 8) & 255) + ((((b10 >> 8) & 255) - ((b00 >> 8) & 255)) * btx) | 0);
                                var tb2 = (((b00 >> 16) & 255) + ((((b10 >> 16) & 255) - ((b00 >> 16) & 255)) * btx) | 0);
                                var tr1 = (b01 & 255) + ((((b11 & 255) - (b01 & 255)) * btx) | 0);
                                var tg1 = (((b01 >> 8) & 255) + ((((b11 >> 8) & 255) - ((b01 >> 8) & 255)) * btx) | 0);
                                var tb1 = (((b01 >> 16) & 255) + ((((b11 >> 16) & 255) - ((b01 >> 16) & 255)) * btx) | 0);
                                tr = tr + (((tr1 - tr) * bty) | 0);
                                tg2 = tg2 + (((tg1 - tg2) * bty) | 0);
                                tb2 = tb2 + (((tb1 - tb2) * bty) | 0);
                                var cr2 = tr * rr * 0.0039215686 + fr2;
                                var cg2 = tg2 * gg * 0.0039215686 + fg2;
                                var cb3 = tb2 * bb2 * 0.0039215686 + fb2;
                                cr2 = cr2 < 0 ? 0 : cr2 > 255 ? 255 : cr2 | 0;
                                cg2 = cg2 < 0 ? 0 : cg2 > 255 ? 255 : cg2 | 0;
                                cb3 = cb3 < 0 ? 0 : cb3 > 255 ? 255 : cb3 | 0;
                                px[xi] = 0xFF000000 | (cb3 << 16) | (cg2 << 8) | cr2;
                                zb[xi] = zz;
                            }
                            zz += zA; rr += rA; gg += gA; bb2 += bA;
                            fr2 += frA; fg2 += fgA; fb2 += fbA;
                            uw2 += uwA; vw2 += vwA; iw2 += iwA;
                            q0 += a0; q1 += a1;
                            xi++;
                        }
                        } else {
                        for (var xx = xs; xx <= xe; xx++) {
                            if (q0 >= 0 && q1 >= 0 && q0 + q1 <= 1 && zz < zb[xi]) {
                                if (!tex) {
                                    var cr = rr < 0 ? 0 : rr > 255 ? 255 : rr | 0;
                                    var cg = gg < 0 ? 0 : gg > 255 ? 255 : gg | 0;
                                    var cb = bb2 < 0 ? 0 : bb2 > 255 ? 255 : bb2 | 0;
                                    if (!blend) {
                                        px[xi] = 0xFF000000 | (cb << 16) | (cg << 8) | cr;
                                        if (zwrite) zb[xi] = zz;
                                    } else {
                                        var dstc = px[xi], ia = 1 - alphaOp;
                                        var nr = cr * alphaOp + (dstc & 255) * ia;
                                        var ng = cg * alphaOp + ((dstc >> 8) & 255) * ia;
                                        var nb = cb * alphaOp + ((dstc >> 16) & 255) * ia;
                                        px[xi] = 0xFF000000 | ((nb | 0) << 16) | ((ng | 0) << 8) | (nr | 0);
                                    }
                                } else {
                                    var wv = 1 / iw2;
                                    var u = uw2 * wv, v = vw2 * wv;
                                    u = u * repX + offX; v = v * repY + offY;
                                    if (wrapS === 1000) { u -= u | 0; if (u < 0) u += 1; }
                                    else if (wrapS === 1002) { u = u - 2 * Math.floor(u * 0.5); if (u > 1) u = 2 - u; }
                                    else { if (u < 0) u = 0; else if (u > 1) u = 1; }
                                    if (wrapT === 1000) { v -= v | 0; if (v < 0) v += 1; }
                                    else if (wrapT === 1002) { v = v - 2 * Math.floor(v * 0.5); if (v > 1) v = 2 - v; }
                                    else { if (v < 0) v = 0; else if (v > 1) v = 1; }
                                    if (flipY) v = 1 - v;
                                    var fxU = u * tw - 0.5, fyU = v * th - 0.5;
                                    var bx0 = fxU >= 0 ? (fxU | 0) : -1, by0 = fyU >= 0 ? (fyU | 0) : -1;
                                    var btx = fxU - bx0, bty = fyU - by0;
                                    var bx1 = bx0 + 1, by1 = by0 + 1;
                                    if (wrapS === 1000) {
                                        if (bx0 < 0) bx0 += tw; else if (bx0 >= tw) bx0 -= tw;
                                        if (bx1 < 0) bx1 += tw; else if (bx1 >= tw) bx1 -= tw;
                                    } else {
                                        if (bx0 < 0) bx0 = 0; else if (bx0 >= tw) bx0 = tw - 1;
                                        if (bx1 < 0) bx1 = 0; else if (bx1 >= tw) bx1 = tw - 1;
                                    }
                                    if (wrapT === 1000) {
                                        if (by0 < 0) by0 += th; else if (by0 >= th) by0 -= th;
                                        if (by1 < 0) by1 += th; else if (by1 >= th) by1 -= th;
                                    } else {
                                        if (by0 < 0) by0 = 0; else if (by0 >= th) by0 = th - 1;
                                        if (by1 < 0) by1 = 0; else if (by1 >= th) by1 = th - 1;
                                    }
                                    var b00 = texU32[by0 * tw + bx0], b10 = texU32[by0 * tw + bx1];
                                    var b01 = texU32[by1 * tw + bx0], b11 = texU32[by1 * tw + bx1];
                                    var ta = 255;
                                    if (alphaTest > 0 || blend) {
                                        ta = (b00 >>> 24) + ((((b10 >>> 24) - (b00 >>> 24)) * btx) | 0);
                                        var ta1 = (b01 >>> 24) + ((((b11 >>> 24) - (b01 >>> 24)) * btx) | 0);
                                        ta = ta + (((ta1 - ta) * bty) | 0);
                                    }
                                    if (alphaTest > 0 && ta < alphaTest) {  }
                                    else {
                                        var tr = (b00 & 255) + ((((b10 & 255) - (b00 & 255)) * btx) | 0);
                                        var tg2 = (((b00 >> 8) & 255) + ((((b10 >> 8) & 255) - ((b00 >> 8) & 255)) * btx) | 0);
                                        var tb2 = (((b00 >> 16) & 255) + ((((b10 >> 16) & 255) - ((b00 >> 16) & 255)) * btx) | 0);
                                        var tr1 = (b01 & 255) + ((((b11 & 255) - (b01 & 255)) * btx) | 0);
                                        var tg1 = (((b01 >> 8) & 255) + ((((b11 >> 8) & 255) - ((b01 >> 8) & 255)) * btx) | 0);
                                        var tb1 = (((b01 >> 16) & 255) + ((((b11 >> 16) & 255) - ((b01 >> 16) & 255)) * btx) | 0);
                                        tr = tr + (((tr1 - tr) * bty) | 0);
                                        tg2 = tg2 + (((tg1 - tg2) * bty) | 0);
                                        tb2 = tb2 + (((tb1 - tb2) * bty) | 0);
                                        var cr2 = tr * rr * 0.0039215686 + fr2;
                                        var cg2 = tg2 * gg * 0.0039215686 + fg2;
                                        var cb3 = tb2 * bb2 * 0.0039215686 + fb2;
                                        cr2 = cr2 < 0 ? 0 : cr2 > 255 ? 255 : cr2 | 0;
                                        cg2 = cg2 < 0 ? 0 : cg2 > 255 ? 255 : cg2 | 0;
                                        cb3 = cb3 < 0 ? 0 : cb3 > 255 ? 255 : cb3 | 0;
                                        if (!blend) {
                                            px[xi] = 0xFF000000 | (cb3 << 16) | (cg2 << 8) | cr2;
                                            if (zwrite) zb[xi] = zz;
                                        } else {
                                            var sa = ta * alphaOp * 0.0039215686;
                                            var dstc2 = px[xi], ia2 = 1 - sa;
                                            var nr2 = cr2 * sa + (dstc2 & 255) * ia2;
                                            var ng2 = cg2 * sa + ((dstc2 >> 8) & 255) * ia2;
                                            var nb2 = cb3 * sa + ((dstc2 >> 16) & 255) * ia2;
                                            px[xi] = 0xFF000000 | ((nb2 | 0) << 16) | ((ng2 | 0) << 8) | (nr2 | 0);
                                        }
                                    }
                                }
                            }
                            zz += zA; rr += rA; gg += gA; bb2 += bA;
                            if (tex) { fr2 += frA; fg2 += fgA; fb2 += fbA; uw2 += uwA; vw2 += vwA; iw2 += iwA; }
                            q0 += a0; q1 += a1;
                            xi++;
                        }
                        }
                        }
                        zv += zB; rv += rB; gv += gB; bv += bB;
                        l0 += b0; l1 += b1;
                        if (tex) { frv += frB; fgv += fgB; fbv += fbB; uwv += uwB; vvw += vwB; iwv += iwB; }
                        rowIdx += rw;
                    }
                }

                function drawOne(m, matOv, t0, t1) {
                    var mat = matOv;
                    if (!mat) {
                        mat = m.material;
                        /* 多材质网格（几何 groups）：按面片组分别用对应材质绘制，
                           否则整块会退化成“无贴图纯白”（原版 26 轮之后车身就是这么糊掉的） */
                        if (Array.isArray(mat)) {
                            var grp = m.geometry && m.geometry.groups;
                            if (grp && grp.length) {
                                for (var gi = 0; gi < grp.length; gi++) {
                                    var gm = mat[grp[gi].materialIndex];
                                    if (gm) drawOne(m, gm, grp[gi].start / 3, (grp[gi].start + grp[gi].count) / 3);
                                }
                                return;
                            }
                            mat = mat[0];
                        }
                    }
                    if (!mat || mat.visible === false) return;
                    var geo = m.geometry;
                    var posA = geo && geo.attributes && geo.attributes.position;
                    if (!posA) return;
                    var M = m.matrixWorld.elements;
                    var PV = mul4(tmpPV, PVf, M);
                    var MV = mul4(tmpMV, curV, M);
                    var inst = m.isInstancedMesh ? m : null;
                    var bs = geo.boundingSphere;
                    if (!bs) { geo.computeBoundingSphere(); bs = geo.boundingSphere; }
                    if (!inst && bs && m.frustumCulled !== false) {
                        var sc = maxScale(M);
                        var wx = M[0] * bs.center.x + M[4] * bs.center.y + M[8] * bs.center.z + M[12];
                        var wy = M[1] * bs.center.x + M[5] * bs.center.y + M[9] * bs.center.z + M[13];
                        var wz = M[2] * bs.center.x + M[6] * bs.center.y + M[10] * bs.center.z + M[14];
                        if (!sphereVisible(wx, wy, wz, bs.radius * sc)) return;
                    }

                    var mt = mat;
                    D.unlit = mt.isMeshBasicMaterial === true;
                    var opacity = mt.opacity === undefined ? 1 : mt.opacity;
                    var isT = mt.transparent === true || opacity < 1;
                    D.blend = isT;
                    D.alphaOp = opacity;
                    D.alphaTest = mt.alphaTest || 0;
                    D.zwrite = isT ? false : (mt.depthWrite !== false);
                    D.side = mt.side === undefined ? 0 : mt.side;
                    D.fogM = mt.fog !== false;
                    var tex = null, map = mt.map;
                    var uvA = geo.attributes.uv;
                    if (map && uvA) {
                        tex = texPixels(map);
                        D.repX = map.repeat ? map.repeat.x : 1; D.repY = map.repeat ? map.repeat.y : 1;
                        D.offX = map.offset ? map.offset.x : 0; D.offY = map.offset ? map.offset.y : 0;
                        D.wrapS = map.wrapS; D.wrapT = map.wrapT;
                        D.flipY = map.flipY !== false;
                    }
                    D.tex = tex;
                    var mc = mt.color;
                    D.mR = mc ? mc.r : 1; D.mG = mc ? mc.g : 1; D.mB = mc ? mc.b : 1;
                    var em = mt.emissive;
                    D.eR = em ? em.r : 0; D.eG = em ? em.g : 0; D.eB = em ? em.b : 0;
                    D.specK = 0; D.specExp = 16; D.sR = 1; D.sG = 1; D.sB = 1;
                    if (!D.unlit) {
                        if (mt.isMeshPhongMaterial) {
                            D.specExp = mt.shininess || 1;
                            D.specK = D.specExp > 0.5 ? 1 : 0;
                            var spc = mt.specular;
                            if (spc) { D.sR = spc.r; D.sG = spc.g; D.sB = spc.b; }
                        } else if (mt.isMeshStandardMaterial) {
                            var rough = mt.roughness === undefined ? 1 : mt.roughness;
                            var metal = mt.metalness === undefined ? 0 : mt.metalness;
                            var gg = 1 - rough;
                            D.specExp = 4 + 220 * gg * gg;
                            D.specK = 0.1 + 0.9 * metal + (mt.clearcoat || 0) * 0.55;
                            D.sR = 1 + (D.mR - 1) * metal;
                            D.sG = 1 + (D.mG - 1) * metal;
                            D.sB = 1 + (D.mB - 1) * metal;
                        }
                    }

                    var idxA = geo.index;
                    var idxArr = idxA ? idxA.array : null;
                    var vcount = posA.count;
                    var triN = (idxArr ? idxA.count : vcount) / 3 | 0;
                    if (triN <= 0) return;
                    var tA = t0 || 0;
                    var tB = (t1 === undefined || t1 > triN) ? triN : t1;
                    if (tB <= tA) return;
                    var norA = geo.attributes.normal;
                    var colA = mt.vertexColors === true ? geo.attributes.color : null;
                    var instArr = inst ? m.instanceMatrix.array : null;
                    var iCol = inst && m.instanceColor ? m.instanceColor.array : null;
                    var instCount = inst ? Math.min(m.count || 0, (instArr.length / 16) | 0) : 1;
                    if (inst && instCount <= 0) return;
                    var p = posA.array;
                    var bsI = bs;
                    var objScale = maxScale(M);

                    D.mv = MV; D.pv = PV;
                    R.info.render.calls++;

                    for (var ii = 0; ii < instCount; ii++) {
                        var icol3 = 0;
                        if (inst) {
                            var io = ii * 16;
                            var ox = instArr[io + 12], oy = instArr[io + 13], oz = instArr[io + 14];
                            var iwx = M[0] * ox + M[4] * oy + M[8] * oz + M[12];
                            var iwy = M[1] * ox + M[5] * oy + M[9] * oz + M[13];
                            var iwz = M[2] * ox + M[6] * oy + M[10] * oz + M[14];
                            var isc = maxScaleAt(instArr, io) * objScale;
                            if (bsI && !sphereVisible(iwx, iwy, iwz, bsI.radius * isc)) continue;
                            mul4Inst(instMV, MV, instArr, io);
                            mul4Inst(instPV, PV, instArr, io);
                            D.mv = instMV; D.pv = instPV;
                            D.nm = normalMat3(instMV);
                            icol3 = iCol ? ii * 3 : -1;
                        } else {
                            D.nm = normalMat3(MV);
                        }
                        drawTris(p, idxArr, norA, uvA, colA, iCol, icol3, tA, tB);
                    }
                    D.mv = MV; D.pv = PV;
                }

                function drawTris(p, idxArr, norA, uvA, colA, iCol, icol3, tA, tB) {
                    var norR = norA ? norA.array : null;
                    var uvR = uvA ? uvA.array : null;
                    var colR = colA ? colA.array : null;
                    for (var t = tA; t < tB; t++) {
                        var i0, i1, i2;
                        if (idxArr) { i0 = idxArr[t * 3]; i1 = idxArr[t * 3 + 1]; i2 = idxArr[t * 3 + 2]; }
                        else { i0 = t * 3; i1 = t * 3 + 1; i2 = t * 3 + 2; }
                        transformV(vbA, 0, p, i0);
                        transformV(vbA, STR, p, i1);
                        transformV(vbA, STR * 2, p, i2);
                        var nm = D.nm, mv = D.mv;
                        var k;
                        for (k = 0; k < 3; k++) {
                            var vi = k === 0 ? i0 : (k === 1 ? i1 : i2);
                            var o = k * STR;
                            if (norR) {
                                var nx = norR[vi * 3], ny = norR[vi * 3 + 1], nz = norR[vi * 3 + 2];
                                vbA[o + 7] = nm[0] * nx + nm[1] * ny + nm[2] * nz;
                                vbA[o + 8] = nm[3] * nx + nm[4] * ny + nm[5] * nz;
                                vbA[o + 9] = nm[6] * nx + nm[7] * ny + nm[8] * nz;
                            } else {
                                vbA[o + 7] = 0; vbA[o + 8] = 1; vbA[o + 9] = 0;
                            }
                            var br = D.mR, bg = D.mG, bb = D.mB;
                            if (colR) { br *= colR[vi * 3]; bg *= colR[vi * 3 + 1]; bb *= colR[vi * 3 + 2]; }
                            if (iCol && icol3 >= 0) { br *= iCol[icol3]; bg *= iCol[icol3 + 1]; bb *= iCol[icol3 + 2]; }
                            vbA[o + 10] = br; vbA[o + 11] = bg; vbA[o + 12] = bb;
                            if (uvR) { vbA[o + 13] = uvR[vi * 2]; vbA[o + 14] = uvR[vi * 2 + 1]; }
                            else { vbA[o + 13] = 0; vbA[o + 14] = 0; }
                        }
                        if (!norA) {
                            var e1x = vbA[STR + 4] - vbA[4], e1y = vbA[STR + 5] - vbA[5], e1z = vbA[STR + 6] - vbA[6];
                            var e2x = vbA[STR * 2 + 4] - vbA[4], e2y = vbA[STR * 2 + 5] - vbA[5], e2z = vbA[STR * 2 + 6] - vbA[6];
                            var fx = e1y * e2z - e1z * e2y, fy = e1z * e2x - e1x * e2z, fz = e1x * e2y - e1y * e2x;
                            var fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
                            if (fl > 1e-6) { fx /= fl; fy /= fl; fz /= fl; } else { fx = 0; fy = 1; fz = 0; }
                            for (k = 0; k < 3; k++) { vbA[k * STR + 7] = fx; vbA[k * STR + 8] = fy; vbA[k * STR + 9] = fz; }
                        }
                        var src = vbA, n = 3;
                        var cm = clipMode3();
                        if (cm === 2) continue;
                        if (cm === 1) {
                            clipPass(vbA, 3, 0); n = clipN; src = clipBuf;
                            if (n < 3) continue;
                            if (anyFail(src, n, 1)) { clipPass(src, n, 1); n = clipN; src = clipBuf; if (n < 3) continue; }
                            if (anyFail(src, n, 2)) { clipPass(src, n, 2); n = clipN; src = clipBuf; if (n < 3) continue; }
                        }
                        for (k = 0; k < n; k++) {
                            var oo = k * STR;
                            var cw = src[oo + 3];
                            var iw = 1 / cw;
                            SX[k] = (src[oo] * iw * 0.5 + 0.5) * rw;
                            SY[k] = (0.5 - src[oo + 1] * iw * 0.5) * rh;
                            SZ[k] = src[oo + 2] * iw;
                            UW[k] = src[oo + 13] * iw;
                            VW[k] = src[oo + 14] * iw;
                            IW[k] = iw;
                        }
                        if (!isFinite(SX[0]) || !isFinite(SY[0]) || !isFinite(SZ[0])) { continue; }
                        if (offscreenN(n)) { continue; }
                        var ar = (SX[1] - SX[0]) * (SY[2] - SY[0]) - (SX[2] - SX[0]) * (SY[1] - SY[0]);
                        if (D.side === 0) { if (ar >= 0) continue; }
                        else if (D.side === 1) { if (ar <= 0) continue; }
                        D.flipN = (D.side === 2 && !D.unlit) ? ar > 0 : false;
                        for (k = 0; k < n; k++) shadeVert(src, k * STR, k);
                        for (k = 1; k < n - 1; k++) rasterTri(0, k, k + 1);
                        R.info.render.triangles++;
                    }
                }
                function clipMode3() {
                    var a = 0, b = 0, c = 0;
                    for (var k = 0; k < 3; k++) {
                        var o = k * STR;
                        var w = vbA[o + 3], z = vbA[o + 2];
                        if (w < 0.02) a++;
                        if (z + w < 0) b++;
                        if (w - z < 0) c++;
                    }
                    if (a === 3 || b === 3 || c === 3) return 2;
                    if (a || b || c) return 1;
                    return 0;
                }
                function offscreenN(n) {
                    var mnx = 1e30, mxx = -1e30, mny = 1e30, mxy = -1e30;
                    for (var k = 0; k < n; k++) {
                        var sxk = SX[k], syk = SY[k];
                        if (sxk < mnx) mnx = sxk; if (sxk > mxx) mxx = sxk;
                        if (syk < mny) mny = syk; if (syk > mxy) mxy = syk;
                    }
                    if (mnx > rw || mxx < 0 || mny > rh || mxy < 0) return true;
                    return false;
                }

                function render(scene, camera) {
                    if (!img) resize(curW, curH);
                    mipPump();
                    if (scene.matrixWorldAutoUpdate !== false) scene.updateMatrixWorld();
                    if (camera.parent === null && camera.matrixWorldAutoUpdate !== false) camera.updateMatrixWorld();
                    else camera.updateMatrixWorld();
                    curV = camera.matrixWorldInverse.elements;
                    mul4(PVf, camera.projectionMatrix.elements, curV);
                    buildFrustum(PVf);
                    opq.length = 0; trn.length = 0; lts.length = 0;
                    walk(scene);
                    prepLights();
                    var fog = scene.fog;
                    if (fog) {
                        fogOn = true; fogNear = fog.near; fogFar = fog.far;
                        fogR = fog.color.r; fogG = fog.color.g; fogB = fog.color.b;
                        fogR255 = fogR * 255; fogG255 = fogG * 255; fogB255 = fogB * 255;
                        if (W15k) {
                            var _t15 = W15k[w15Idx(camX, camZ)] - 4.5;
                            fogR = Math.max(0, Math.min(1, fogR - _t15 * 0.016));
                            fogG = Math.max(0, Math.min(1, fogG - _t15 * 0.006));
                            fogB = Math.max(0, Math.min(1, fogB + _t15 * 0.014));
                            fogR255 = fogR * 255; fogG255 = fogG * 255; fogB255 = fogB * 255;
                        }
                    } else fogOn = false;
                    var clrR = (fogOn ? fogR : 0.47) * 255 | 0;
                    var clrG = (fogOn ? fogG : 0.66) * 255 | 0;
                    var clrB = (fogOn ? fogB : 0.86) * 255 | 0;
                    px.fill(0xFF000000 | (clrB << 16) | (clrG << 8) | clrR);
                    zb.fill(1);
                    R.info.render.calls = 0; R.info.render.triangles = 0;
                    if (opq.length > 1) opq.sort(byRenderOrder);
                    for (var i = 0; i < opq.length; i++) {
                        drawOne(opq[i]);
                    }
                    if (trn.length) {
                        for (i = 0; i < trn.length; i++) {
                            var tm = trn[i], tbs = tm.geometry && tm.geometry.boundingSphere;
                            if (!tbs) { if (tm.geometry) tm.geometry.computeBoundingSphere(); tbs = tm.geometry.boundingSphere; }
                            var TM = tm.matrixWorld.elements;
                            var cwx = TM[0] * tbs.center.x + TM[4] * tbs.center.y + TM[8] * tbs.center.z + TM[12];
                            var cwy = TM[1] * tbs.center.x + TM[5] * tbs.center.y + TM[9] * tbs.center.z + TM[13];
                            var cwz = TM[2] * tbs.center.x + TM[6] * tbs.center.y + TM[10] * tbs.center.z + TM[14];
                            tm.__softDepth = -(curV[2] * cwx + curV[6] * cwy + curV[10] * cwz + curV[14]);
                        }
                        trn.sort(byDepthFar);
                        for (i = 0; i < trn.length; i++) drawOne(trn[i]);
                    }
                    ctx.putImageData(img, 0, 0);
                }

                return R;
            }

            /* ==================== WebGL 快速路径 ====================
               软件光栅化器 createSoftRenderer 的着色模型（shadeVert / drawOne / rasterTri）：
                 lr  = amb + hemi + Σ dir*(dp>0?dp:0)      // 高光只在 dp>0 内：pow(hd,specExp)*specK*specColor
                 rr  = matColor*vertexColor*instanceColor*lr + emissive
                 rr  = aces(rr)                            // Narkowicz，逐通道，顶点上，纹理之前
                 t   = smoothstep(fogNear,fogFar,-viewZ)   // 顶点上
                 像素 = texel*(rr*(1-t)) + fogColor*t       // 两份分别线性插值后相加
               下面用同一套数学在 WebGL 里逐位复刻它：
                 · 无 1/π、无 three.js 矩阵版 ACES、无 IBL / 法线贴图 / 阴影
                 · 法线矩阵取 M^-T（与软光栅 normalMat3 一致），实例矩阵取 inst^-T
                 · 纹理 LOD 用 bias -0.25 + LINEAR_MIPMAP_NEAREST，对齐软光栅 floor(log2 ρ - 0.25) */
            var _sgBlack = new THREE.Color(0, 0, 0);
            var _sgWhite = new THREE.Color(1, 1, 1);
            var _sgU = {
                sgAmb: { value: new THREE.Color(0, 0, 0) },
                sgHSky: { value: new THREE.Color(0, 0, 0) },
                sgHGnd: { value: new THREE.Color(0, 0, 0) },
                sgDC0: { value: new THREE.Color(0, 0, 0) }, sgDD0: { value: new THREE.Vector3(0, 1, 0) },
                sgDC1: { value: new THREE.Color(0, 0, 0) }, sgDD1: { value: new THREE.Vector3(0, 1, 0) },
                sgDC2: { value: new THREE.Color(0, 0, 0) }, sgDD2: { value: new THREE.Vector3(0, 1, 0) },
                sgDC3: { value: new THREE.Color(0, 0, 0) }, sgDD3: { value: new THREE.Vector3(0, 1, 0) },
                sgFogN: { value: 220 }, sgFogF: { value: 1100 },
                sgFogC: { value: new THREE.Color(0, 0, 0) }
            };

            function _sgLight(i) {
                return [
'    if ( sgDC' + i + '.r + sgDC' + i + '.g + sgDC' + i + '.b > 0.0 ) {',
'      float dp' + i + ' = dot( N, sgDD' + i + ' );',
'      if ( dp' + i + ' > 0.0 ) {',
'        lit += sgDC' + i + ' * dp' + i + ';',
'        if ( sgSK > 0.0 ) {',
'          vec3 hv' + i + ' = sgDD' + i + ' + vd;',
'          float hl' + i + ' = length( hv' + i + ' );',
'          if ( hl' + i + ' < 1e-5 ) hl' + i + ' = 1.0;',
'          float hd' + i + ' = dot( N, hv' + i + ' ) / hl' + i + ';',
'          if ( hd' + i + ' > 0.25 ) lit += sgDC' + i + ' * ( pow( hd' + i + ', sgSE ) * sgSK ) * sCol;',
'        }',
'      }',
'    }'
                ].join('\n');
            }

            var _sgVS = [
'uniform vec3 sgAmb;', 'uniform vec3 sgHSky;', 'uniform vec3 sgHGnd;',
'uniform vec3 sgDC0;', 'uniform vec3 sgDD0;',
'uniform vec3 sgDC1;', 'uniform vec3 sgDD1;',
'uniform vec3 sgDC2;', 'uniform vec3 sgDD2;',
'uniform vec3 sgDC3;', 'uniform vec3 sgDD3;',
'uniform vec3 sgCol;', 'uniform vec3 sgEmis;', 'uniform vec3 sgSpecRaw;',
'uniform float sgUnlit;', 'uniform float sgSK;', 'uniform float sgSE;',
'uniform float sgMode;', 'uniform float sgMetal;',
'uniform float sgFogN;', 'uniform float sgFogF;', 'uniform float sgFogM;',
'uniform vec3 sgFogC;',
'varying vec3 sgVB;', 'varying vec3 sgVF;',
'float sgAces( float x ) {',
'  if ( x <= 0.0 ) return 0.0;',
'  float y = x * ( 2.51 * x + 0.03 ) / ( x * ( 2.43 * x + 0.59 ) + 0.14 );',
'  return y > 1.0 ? 1.0 : y;',
'}',
'mat3 sgIT( mat3 m ) {',
'  vec3 c0 = m[ 0 ], c1 = m[ 1 ], c2 = m[ 2 ];',
'  vec3 r0 = cross( c1, c2 );',
'  float d = dot( c0, r0 );',
'  if ( abs( d ) < 1e-20 ) return mat3( 1.0 );',
'  return mat3( r0, cross( c2, c0 ), cross( c0, c1 ) ) / d;',
'}',
'void main() {',
'#ifdef USE_UV',
'  vUv = ( uvTransform * vec3( uv, 1 ) ).xy;',
'#endif',
'#if defined( USE_COLOR_ALPHA )',
'  vColor = vec4( 1.0 );',
'#elif defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )',
'  vColor = vec3( 1.0 );',
'#endif',
'#ifdef USE_COLOR',
'  vColor *= color;',
'#endif',
'#ifdef USE_INSTANCING_COLOR',
'  vColor.xyz *= instanceColor.xyz;',
'#endif',
'  vec4 mvPosition = vec4( position, 1.0 );',
'#ifdef USE_INSTANCING',
'  mvPosition = instanceMatrix * mvPosition;',
'#endif',
'  mvPosition = modelViewMatrix * mvPosition;',
'  gl_Position = projectionMatrix * mvPosition;',
'  vec3 tN = normalMatrix * normal;',
'#ifdef USE_INSTANCING',
'  tN = sgIT( mat3( instanceMatrix ) ) * tN;',
'#endif',
'  float nl = length( tN );',
'  vec3 N = nl > 1e-6 ? tN / nl : vec3( 0.0, 1.0, 0.0 );',
/* 软光栅只对「DoubleSide 且受光」的材质翻法线（gl_FrontFacing 是片元内置，顶点里不可用；
   本作所有 DoubleSide 材质都是 MeshBasicMaterial 即不受光，等价于不翻） */
'  vec3 sCol = ( sgMode > 1.5 ) ? ( vec3( 1.0 ) + ( sgCol - vec3( 1.0 ) ) * sgMetal ) : sgSpecRaw;',
'  vec3 lit;',
'  if ( sgUnlit > 0.5 ) {',
'    lit = vec3( 1.0 );',
'  } else {',
'    lit = sgAmb;',
'    float hy = 0.5 + 0.5 * dot( N, vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] ) );',
'    lit += sgHSky + ( sgHGnd - sgHSky ) * hy;',
'    vec3 vd = normalize( - mvPosition.xyz );',
_sgLight(0), _sgLight(1), _sgLight(2), _sgLight(3),
'  }',
'  vec3 mc = sgCol;',
'#if defined( USE_COLOR_ALPHA )',
'  mc *= vColor.rgb;',
'#elif defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )',
'  mc *= vColor;',
'#endif',
'  vec3 base = mc * lit + sgEmis;',
'  base = vec3( sgAces( base.r ), sgAces( base.g ), sgAces( base.b ) );',
'  float ft = 0.0;',
'  if ( sgFogM > 0.5 ) {',
'    ft = ( - mvPosition.z - sgFogN ) / ( sgFogF - sgFogN );',
'    if ( ft <= 0.0 ) ft = 0.0; else if ( ft >= 1.0 ) ft = 1.0; else ft = ft * ft * ( 3.0 - 2.0 * ft );',
'  }',
'#if defined( USE_MAP ) && defined( USE_UV )',
'  sgVB = base * ( 1.0 - ft );',
'  sgVF = sgFogC * ft;',
'#else',
'  sgVB = base * ( 1.0 - ft ) + sgFogC * ft;',
'  sgVF = vec3( 0.0 );',
'#endif',
'}'
].join('\n');

            var _sgFS = [
'uniform float sgAT;',
'varying vec3 sgVB;', 'varying vec3 sgVF;',
'void main() {',
'  vec3 texel = vec3( 1.0 );',
'  float ta = 1.0;',
'#if defined( USE_MAP ) && defined( USE_UV )',
'  vec4 tc = texture2D( map, vUv, -0.25 );',
'  texel = tc.rgb;',
'  ta = tc.a;',
'#endif',
'  if ( sgAT > 0.0 && ta * 255.0 < sgAT ) discard;',
/* 软光栅最终像素用 `|0` 截断，GL 帧缓冲是四舍五入 —— 减去半个 LSB 让取整结果一致 */
'  gl_FragColor = vec4( texel * sgVB + sgVF - vec3( 0.00196078431 ), opacity * ta );',
'}'
].join('\n');

            function _sgGet(fn) {
                var o = {};
                Object.defineProperty(o, 'value', { get: fn, configurable: true });
                return o;
            }
            function _sgNeutralize(m) {
                if (m.emissive && m.emissive.isColor) m.emissive.setRGB(0, 0, 0);
                if (m.metalness !== undefined) m.metalness = 1;
                if (m.specular && m.specular.isColor) m.specular.setRGB(0, 0, 0);
                if (m.clearcoat !== undefined) m.clearcoat = 0;
                if (m.fog !== false) m.fog = false;
            }
            function _sgFixTex(t) {
                if (!t || !t.isTexture) return;
                var ch = false;
                if (t.anisotropy !== 1) { t.anisotropy = 1; ch = true; }
                if (t.generateMipmaps !== false && t.minFilter !== THREE.LinearMipmapNearestFilter) { t.minFilter = THREE.LinearMipmapNearestFilter; ch = true; }
                if (t.magFilter !== THREE.LinearFilter) { t.magFilter = THREE.LinearFilter; ch = true; }
                if (ch) t.needsUpdate = true;
            }
            function sgCompile(shader) {
                var m = this;
                if (!m || m.isShaderMaterial || m.isRawShaderMaterial) return;
                /* 软光栅把数字/非有限颜色算成 NaN → 纯黑（且雾一起被吃掉）；falsy 数字则按“无颜色”取纯白 */
                var c = m.color;
                if (c !== undefined && c !== null && typeof c !== 'object') {
                    if (c) { m.color = new THREE.Color(0, 0, 0); _sgNeutralize(m); }
                    else { m.color = new THREE.Color(1, 1, 1); }
                } else if (c && typeof c === 'object' && !(isFinite(c.r) && isFinite(c.g) && isFinite(c.b))) {
                    c.setRGB(0, 0, 0);
                    _sgNeutralize(m);
                }
                /* 软光栅：透明即混合且关深度写 */
                var op = m.opacity === undefined ? 1 : m.opacity;
                if (m.transparent === true || op < 1) {
                    if (m.transparent !== true) m.transparent = true;
                    if (m.depthWrite !== false) m.depthWrite = false;
                }
                _sgFixTex(m.map);

                var unlit = m.isMeshBasicMaterial === true;
                var sk = 0, se = 16, mode = 0, metal = 0;
                if (!unlit) {
                    if (m.isMeshPhongMaterial) {
                        se = m.shininess || 1; sk = se > 0.5 ? 1 : 0; mode = 1;
                    } else if (m.isMeshStandardMaterial) {
                        var rough = m.roughness === undefined ? 1 : m.roughness;
                        metal = m.metalness === undefined ? 0 : m.metalness;
                        var gg = 1 - rough;
                        se = 4 + 220 * gg * gg;
                        sk = 0.1 + 0.9 * metal + (m.clearcoat || 0) * 0.55;
                        mode = 2;
                    }
                }
                var u = shader.uniforms, k;
                for (k in _sgU) u[k] = _sgU[k];
                u.sgCol = _sgGet(function () { return m.color; });
                u.sgEmis = _sgGet(function () { return (m.emissive && m.emissive.isColor) ? m.emissive : _sgBlack; });
                u.sgSpecRaw = _sgGet(function () { return (m.specular && m.specular.isColor) ? m.specular : _sgWhite; });
                u.sgFogM = _sgGet(function () { return (m.fog !== false && threeScene && threeScene.fog) ? 1 : 0; });
                u.sgAT = _sgGet(function () { return m.alphaTest || 0; });
                u.sgUnlit = { value: unlit ? 1 : 0 };
                u.sgSK = { value: sk };
                u.sgSE = { value: se };
                u.sgMode = { value: mode };
                u.sgMetal = { value: metal };

                var i0 = shader.vertexShader.indexOf('void main');
                var i1 = shader.fragmentShader.indexOf('void main');
                if (i0 < 0 || i1 < 0) return;
                shader.vertexShader = shader.vertexShader.slice(0, i0) + _sgVS;
                shader.fragmentShader = shader.fragmentShader.slice(0, i1) + _sgFS;
            }
            function installSoftGL() {
                if (!window.THREE || !THREE.Material) return;
                THREE.Material.prototype.onBeforeCompile = sgCompile;
            }

            /* 每帧把光照/雾灌进所有材质共享的 uniform（软光栅 prepLights + 雾色 W15k 偏移的等价实现） */
            function softGLFrame() {
                if (!window.__USE_GL || !threeScene || !threeRenderer) return;
                var fog = threeScene.fog;
                var fr = 0.47, fg = 0.66, fb = 0.86;
                if (fog) {
                    fr = fog.color.r; fg = fog.color.g; fb = fog.color.b;
                    if (typeof W15k !== 'undefined' && W15k) {
                        var t15 = W15k[w15Idx(camX, camZ)] - 4.5;
                        fr = Math.max(0, Math.min(1, fr - t15 * 0.016));
                        fg = Math.max(0, Math.min(1, fg - t15 * 0.006));
                        fb = Math.max(0, Math.min(1, fb + t15 * 0.014));
                    }
                    _sgU.sgFogN.value = fog.near;
                    _sgU.sgFogF.value = fog.far;
                } else {
                    _sgU.sgFogN.value = 1e9;
                    _sgU.sgFogF.value = 1e9 + 1;
                }
                _sgU.sgFogC.value.setRGB(fr, fg, fb);

                var amb = _sgU.sgAmb.value, hs = _sgU.sgHSky.value, hg = _sgU.sgHGnd.value;
                amb.setRGB(0, 0, 0); hs.setRGB(0, 0, 0); hg.setRGB(0, 0, 0);
                var dc = [_sgU.sgDC0.value, _sgU.sgDC1.value, _sgU.sgDC2.value, _sgU.sgDC3.value];
                var dd = [_sgU.sgDD0.value, _sgU.sgDD1.value, _sgU.sgDD2.value, _sgU.sgDD3.value];
                for (var i = 0; i < 4; i++) { dc[i].setRGB(0, 0, 0); dd[i].set(0, 1, 0); }
                var n = 0;
                var ve = threeCamera.matrixWorldInverse.elements;
                (function walk(o) {
                    if (o.visible === false) return;
                    if (o.isLight) {
                        var it = o.intensity;
                        if (o.isAmbientLight) {
                            amb.r += o.color.r * it; amb.g += o.color.g * it; amb.b += o.color.b * it;
                        } else if (o.isHemisphereLight) {
                            hs.r += o.color.r * it; hs.g += o.color.g * it; hs.b += o.color.b * it;
                            hg.r += o.groundColor.r * it; hg.g += o.groundColor.g * it; hg.b += o.groundColor.b * it;
                        } else if (o.isDirectionalLight && n < 4) {
                            var tg = o.target;
                            var dx = o.position.x - (tg ? tg.position.x : 0);
                            var dy = o.position.y - (tg ? tg.position.y : 0);
                            var dz = o.position.z - (tg ? tg.position.z : 0);
                            var dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
                            dx /= dl; dy /= dl; dz /= dl;
                            dc[n].setRGB(o.color.r * it, o.color.g * it, o.color.b * it);
                            dd[n].set(ve[0] * dx + ve[4] * dy + ve[8] * dz,
                                      ve[1] * dx + ve[5] * dy + ve[9] * dz,
                                      ve[2] * dx + ve[6] * dy + ve[10] * dz);
                            n++;
                        }
                        return;
                    }
                    var ch = o.children;
                    for (var ci = 0; ci < ch.length; ci++) walk(ch[ci]);
                })(threeScene);
                threeRenderer.setClearColor(_sgU.sgFogC.value, 1);
            }

            function initThree() {
                if (!window.THREE) { showWebGLRequired('three.js 未加载'); return false; }
                /* 能力探测推迟到此处：不阻塞首屏进度，且探测上下文紧邻渲染器创建
                   （软件渲染下闲置过久的上下文会被回收，首用反而更慢） */
                if (!window.__GL_PROBED) {
                    window.__GL_PROBED = true;
                    if (location.search.indexOf('soft=1') < 0) {
                        try {
                            var _pcv0 = document.createElement('canvas');
                            _pcv0.width = 16; _pcv0.height = 16;
                            /* 属性与渲染器一致，探测结果直接复用，省掉第二次创建上下文；
                               注意不要带 powerPreference:'high-performance' —— 首次调用会
                               触发 GPU 适配器枚举，软件渲染下要多花 1~9 秒 */
                            var _pattr0 = { antialias: false, alpha: false, stencil: false, depth: true };
                            var _pctx0 = _pcv0.getContext('webgl2', _pattr0) || _pcv0.getContext('webgl', _pattr0);
                            if (_pctx0) {
                                window.__USE_GL = true;
                                window.__GL_PROBE = { canvas: _pcv0, context: _pctx0 };
                            }
                        } catch (eP0) { window.__USE_GL = false; window.__GL_PROBE = null; }
                    }
                }
                var _m3t = fhNow(), _m3n = function (n) { var t = fhNow(); if (window.__loadSteps) window.__loadSteps.push(['3D·' + n, Math.round(t - _m3t)]); _m3t = t; };
                try {
                    threeScene = new THREE.Scene();
                    threeCamera = new THREE.PerspectiveCamera(t3Fov(), W / H, 1, 14000);
                    threeCamera.rotation.order = 'YXZ';
                    applyCamShift();

                    threeScene.fog = new THREE.Fog(0x88bbee, 220, VIEW_DIST);
                    T3.amb = new THREE.AmbientLight(0xffffff, 0.55);
                    threeScene.add(T3.amb);
                    T3.hemi = new THREE.HemisphereLight(0xbcd8ff, 0x4a5238, 0.6);
                    threeScene.add(T3.hemi);
                    T3.dir = new THREE.DirectionalLight(0xffffff, 1.0);
                    T3.dir.castShadow = true;
                    T3.dir.shadow.mapSize.set(2048, 2048);
                    T3.dir.shadow.camera.near = 50;
                    T3.dir.shadow.camera.far = 900;
                    T3.dir.shadow.camera.left = -160;
                    T3.dir.shadow.camera.right = 160;
                    T3.dir.shadow.camera.top = 160;
                    T3.dir.shadow.camera.bottom = -160;
                    T3.dir.shadow.bias = -0.0004;
                    if ('normalBias' in T3.dir.shadow) T3.dir.shadow.normalBias = 0.03;
                    threeScene.add(T3.dir);
                    T3.fill = new THREE.DirectionalLight(0xffe9d2, 0.18);
                    T3.fill.position.set(-140, 90, -110);
                    threeScene.add(T3.fill);
                    threeScene.add(T3.dir.target);
                    _m3n('灯光');

                    T3.skyCv = document.createElement('canvas');
                    T3.skyCv.width = 1280; T3.skyCv.height = 640;
                    T3.skyCx = T3.skyCv.getContext('2d');
                    T3.skyTex = new THREE.CanvasTexture(T3.skyCv);
                    var skyGeo = new THREE.SphereGeometry(9000, 32, 16);
                    var skyMat = new THREE.MeshBasicMaterial({ map: T3.skyTex, side: THREE.BackSide, fog: false, depthWrite: false });
                    T3.sky = new THREE.Mesh(skyGeo, skyMat);
                    T3.sky.renderOrder = 900;
                    threeScene.add(T3.sky);

                    var tg = new THREE.PlaneGeometry(T3_SIZE, T3_SIZE, T3_SEG, T3_SEG);
                    tg.rotateX(-Math.PI / 2);
                    var vcount = tg.attributes.position.count;
                    tg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vcount * 3), 3));
                    T3.tGeo = tg;
                    T3.tPos = tg.attributes.position;
                    T3.tCol = tg.attributes.color;
                    var tmat = new THREE.MeshPhongMaterial({ vertexColors: true, map: makeGrainTexture(), specular: 0x15181d, shininess: 6 });
                    T3.terrain = new THREE.Mesh(tg, tmat);
                    T3.terrain.frustumCulled = false;
                    T3.terrain.receiveShadow = true;
                    threeScene.add(T3.terrain);

                    var rg = new THREE.BufferGeometry();
                    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ * 12), 3));
                    rg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ * 12), 3));
                    rg.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ * 8), 2));
                    rg.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ * 12), 3));
                    rg.setIndex(new THREE.BufferAttribute(new Uint16Array(ROAD_MAXQ * 6), 1));
                    rg.setDrawRange(0, 0);
                    T3.rdPos = rg.attributes.position;
                    T3.rdCol = rg.attributes.color;
                    T3.rdUv = rg.attributes.uv;
                    T3.rdNr = rg.attributes.normal;
                    T3.rdIdx = rg.index;
                    T3.roads = new THREE.Mesh(rg, new THREE.MeshLambertMaterial({
                        map: roadTexture(), vertexColors: true,
                        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4
                    }));
                    T3.roads.frustumCulled = false;
                    T3.roads.receiveShadow = true;
                    threeScene.add(T3.roads);

                    var rg2 = new THREE.BufferGeometry();
                    rg2.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ2 * 12), 3));
                    rg2.setAttribute('color', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ2 * 12), 3));
                    rg2.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ2 * 8), 2));
                    rg2.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(ROAD_MAXQ2 * 12), 3));
                    rg2.setIndex(new THREE.BufferAttribute(new Uint16Array(ROAD_MAXQ2 * 6), 1));
                    rg2.setDrawRange(0, 0);
                    T3.rd2Pos = rg2.attributes.position;
                    T3.rd2Col = rg2.attributes.color;
                    T3.rd2Uv = rg2.attributes.uv;
                    T3.rd2Nr = rg2.attributes.normal;
                    T3.rd2Idx = rg2.index;
                    T3.roads2 = new THREE.Mesh(rg2, new THREE.MeshLambertMaterial({
                        map: roadOpenTexture(), vertexColors: true,
                        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4
                    }));
                    T3.roads2.frustumCulled = false;
                    T3.roads2.receiveShadow = true;
                    threeScene.add(T3.roads2);

                    T3.zoneRing = makeZoneRing(0xb04aff, 0.85, 0.94, 1.0);
                    T3.zoneNext = makeZoneRing(0xffffff, 0.5, 0.965, 1.0);
                    T3.zoneWall = makeZoneWall(0xa832ff);
                    threeScene.add(T3.zoneRing); threeScene.add(T3.zoneNext); threeScene.add(T3.zoneWall);
                    T3.cpRings = [];
                    for (var cri = 0; cri < 6; cri++) {
                        var crm = makeZoneRing(0x66ccff, 0.8, 0.7, 1.0);
                        crm.visible = false;
                        threeScene.add(crm);
                        T3.cpRings.push(crm);
                    }

                    var trunkGeo = new THREE.CylinderGeometry(0.5, 0.62, 1, 6);
                    trunkGeo.translate(0, 0.5, 0);
                    T3.trunk = new THREE.InstancedMesh(trunkGeo,
                        new THREE.MeshLambertMaterial({ color: 0xffffff }), LEAF_MAX);
                    T3.trunk.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(LEAF_MAX * 3).fill(1), 3);
                    threeScene.add(T3.trunk);
                    var pineA = new THREE.ConeGeometry(1, 0.5, 7); pineA.translate(0, 0.25, 0);
                    var pineB = new THREE.ConeGeometry(0.74, 0.42, 7); pineB.translate(0, 0.56, 0);
                    var pineC = new THREE.ConeGeometry(0.48, 0.36, 7); pineC.translate(0, 0.86, 0);
                    var oakA = new THREE.SphereGeometry(0.62, 8, 6); oakA.translate(0, 0.5, 0);
                    var oakB = new THREE.SphereGeometry(0.44, 7, 5); oakB.translate(0.34, 0.4, 0.12);
                    var oakC = new THREE.SphereGeometry(0.4, 7, 5); oakC.translate(-0.3, 0.46, -0.1);
                    var oakD = new THREE.SphereGeometry(0.36, 7, 5); oakD.translate(0.05, 0.78, -0.05);
                    var palmA = new THREE.SphereGeometry(1, 8, 5); palmA.scale(1, 0.34, 1); palmA.translate(0, 0.55, 0);
                    var palmB = new THREE.SphereGeometry(0.3, 7, 5); palmB.translate(0, 0.78, 0);
                    var leafGeos = [
                        mergeGeo([pineA, pineB, pineC]),
                        mergeGeo([oakA, oakB, oakC, oakD]),
                        mergeGeo([palmA, palmB])
                    ];
                    for (var li = 0; li < 3; li++) {
                        T3.leaf[li] = new THREE.InstancedMesh(leafGeos[li],
                            new THREE.MeshLambertMaterial({ color: 0xffffff }), LEAF_MAX);
                        T3.leaf[li].instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(LEAF_MAX * 3).fill(1), 3);
                        threeScene.add(T3.leaf[li]);
                    }

                    /* 草叶贴图：程序化画一束成束草叶（根暗尖亮、宽窄高低各异），
                       并手工生成 mipmap —— 每层都保底叶片最小宽度，使远距离的
                       平均 alpha 不跌破阈值，草不会在远处整片消失 */
                    function makeGrassBladeTex() {
                        var S = 128;
                        function drawBlades(size) {
                            var c = document.createElement('canvas');
                            c.width = c.height = size;
                            var g = c.getContext('2d');
                            g.clearRect(0, 0, size, size);
                            var rnd = function (n) {
                                var x = Math.sin((n + 1) * 127.1) * 43758.5453;
                                return x - Math.floor(x);
                            };
                            var nB = 11;
                            var bw0 = Math.max(size * 0.05, 1.4);      /* 叶基宽：小层级保底 1.4px */
                            for (var i = 0; i < nB; i++) {
                                var x0 = (i + 0.5) / nB * size + (rnd(i) - 0.5) * size * 0.05;
                                var h = size * (0.52 + rnd(i + 40) * 0.45);
                                var lean = (rnd(i + 80) - 0.5) * size * 0.30;
                                var lum = Math.round(150 + rnd(i + 120) * 95);
                                var lo = Math.round(lum * 0.5);
                                g.beginPath();
                                var steps = 6, s, t, y, cx, w;
                                for (s = 0; s <= steps; s++) {
                                    t = s / steps;
                                    y = size - t * h;
                                    cx = x0 + lean * t * t;
                                    w = bw0 * (1 - t * 0.9) + 0.5;
                                    if (s === 0) g.moveTo(cx - w, y); else g.lineTo(cx - w, y);
                                }
                                for (s = steps; s >= 0; s--) {
                                    t = s / steps;
                                    y = size - t * h;
                                    cx = x0 + lean * t * t;
                                    w = bw0 * (1 - t * 0.9) + 0.5;
                                    g.lineTo(cx + w, y);
                                }
                                g.closePath();
                                var grad = g.createLinearGradient(0, size, 0, size - h);
                                grad.addColorStop(0, 'rgb(' + lo + ',' + lo + ',' + lo + ')');
                                grad.addColorStop(1, 'rgb(' + lum + ',' + lum + ',' + lum + ')');
                                g.fillStyle = grad;
                                g.fill();
                            }
                            return c;
                        }
                        var mips = [];
                        for (var lv2 = 0; lv2 <= 7; lv2++) mips.push(drawBlades(S >> lv2));
                        var t = new THREE.CanvasTexture(mips[0]);
                        t.mipmaps = mips;
                        t.generateMipmaps = false;
                        t.minFilter = THREE.LinearMipmapLinearFilter;
                        t.magFilter = THREE.LinearFilter;
                        t.anisotropy = 8;
                        t.needsUpdate = true;
                        return t;
                    }

                    /* 地表覆盖：立体草 / 麦田（见 rebuildCover）
                       每丛 = 4 张交叉的「叶片贴图卡片」：草叶形状由贴图给出，
                       几何只负责空间朝向、收分与大幅弯垂；alphaTest 丢掉全透明背景；
                       双面渲染保证任何朝向都有面片；根暗尖亮的渐变写进顶点色 */
                    (function() {
                        var LEAF_N = 4, verts = [], norms = [], cols = [], uvs = [];
                        /* 各片相对高度错开：剪影不再是整齐的圆锥 */
                        var LEAF_H = [1, 0.66, 0.86, 0.74];
                        for (var lf = 0; lf < LEAF_N; lf++) {
                            var rot = lf * 1.5708;                 /* 四片各差 90° */
                            var cs = Math.cos(rot), sn = Math.sin(rot);
                            var lh = LEAF_H[lf];
                            /* 卡片四角 [x, y, z, 顶点色, u, v]：底略宽于顶（收分），
                               向背侧大幅弯垂成拱形；u/v 对应贴图四角 */
                            var quad = [
                                [-1, 0, 0, 0, 0, 0], [1, 0, 0, 0, 1, 0],
                                [0.85, lh, 1.9 * lh, 1, 1, 1], [-0.85, lh, 1.9 * lh, 1, 0, 1]
                            ];
                            var nx = sn, nz = cs;                  /* 叶面法线 = 垂直于叶平面 */
                            var order = [0, 1, 2, 0, 2, 3];
                            for (var oi = 0; oi < 6; oi++) {
                                var q = quad[order[oi]];
                                var wx = q[0] * cs + q[2] * sn;
                                var wz = -q[0] * sn + q[2] * cs;
                                verts.push(wx, q[1], wz);
                                /* 法线略向上倾：叶片侧面也能接到阳光，草丛有明暗层次而非一片平色 */
                                norms.push(nx * 0.7, 0.58, nz * 0.7);
                                var ct = q[3];
                                cols.push(0.55 + 0.45 * ct, 0.58 + 0.42 * ct, 0.5 + 0.5 * ct);
                                uvs.push(q[4], q[5]);
                            }
                        }
                        var cg = new THREE.BufferGeometry();
                        cg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
                        cg.setAttribute('normal', new THREE.Float32BufferAttribute(norms, 3));
                        cg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
                        cg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
                        T3.grass = new THREE.InstancedMesh(cg,
                            new THREE.MeshLambertMaterial({ map: makeGrassBladeTex(), alphaTest: 0.5,
                                vertexColors: true, side: THREE.DoubleSide }), COVER_MAX);
                        T3.grass.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(COVER_MAX * 3).fill(1), 3);
                        T3.grass.frustumCulled = false;
                        T3.grass.count = 0;
                        threeScene.add(T3.grass);

                        /* 野花：贴图上画茎+花瓣，实例色给花瓣上色，零星点缀在草丛里 */
                        function makeFlowerTex() {
                            var c = document.createElement('canvas');
                            c.width = c.height = 64;
                            var g = c.getContext('2d');
                            g.clearRect(0, 0, 64, 64);
                            g.strokeStyle = '#3f7a2e'; g.lineWidth = 3;
                            g.beginPath(); g.moveTo(32, 64); g.quadraticCurveTo(30, 44, 32, 32); g.stroke();
                            g.fillStyle = '#ffffff';
                            for (var a = 0; a < 6; a++) {
                                var an = a * Math.PI / 3;
                                g.beginPath();
                                g.ellipse(32 + Math.cos(an) * 9, 24 + Math.sin(an) * 9, 7, 7, an, 0, Math.PI * 2);
                                g.fill();
                            }
                            g.fillStyle = '#ffd23a';
                            g.beginPath(); g.arc(32, 24, 7, 0, Math.PI * 2); g.fill();
                            var t = new THREE.CanvasTexture(c);
                            t.needsUpdate = true;
                            return t;
                        }
                        var FLOWER_MAX = 420;
                        var fg = new THREE.PlaneGeometry(1, 1);
                        fg.translate(0, 0.5, 0);
                        T3.flower = new THREE.InstancedMesh(fg,
                            new THREE.MeshLambertMaterial({ map: makeFlowerTex(), alphaTest: 0.4,
                                side: THREE.DoubleSide, transparent: false }), FLOWER_MAX);
                        T3.flower.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(FLOWER_MAX * 3).fill(1), 3);
                        T3.flower.frustumCulled = false;
                        T3.flower.count = 0;
                        threeScene.add(T3.flower);

                        /* 坡地碎石：山体与陡坡上散落的石头 */
                        var rg = new THREE.TetrahedronGeometry(0.5, 0);
                        T3.rock = new THREE.InstancedMesh(rg,
                            new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.93, metalness: 0.04 }),
                            ROCK_MAX);
                        T3.rock.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(ROCK_MAX * 3).fill(1), 3);
                        T3.rock.frustumCulled = false;
                        T3.rock.count = 0;
                        threeScene.add(T3.rock);
                    })();

                    var boxGeo = new THREE.BoxGeometry(1, 1, 1);
                    _m3n('地形植被');
                    var roofGeo = new THREE.BoxGeometry(1, 1, 1);
                    var roofDetGeo = new THREE.BoxGeometry(1, 1, 1);
                    /* 屋顶配件/基座/大门用 instanceColor 上色：需要顶点色通道才生效 */
                    var _rdp = roofDetGeo.attributes.position;
                    roofDetGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(_rdp.count * 3).fill(1), 3));
                    var roofDetMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
                    var roofDets = [];
                    var _rdDummy = new THREE.Object3D();
                    /* 楼面招牌：先收集四边形，循环结束后合并成一个网格 */
                    var bSignQuads = [];
                    var bldSignAtlas = makeSignAtlas(BLD_SIGN_NAMES, 4, buildingSignPaint);
                    function pushRoofDet(x, y, z, ry, sx, sy, sz, col) {
                        _rdDummy.position.set(x, y, z);
                        _rdDummy.rotation.set(0, ry || 0, 0);
                        _rdDummy.scale.set(sx, sy, sz);
                        _rdDummy.updateMatrix();
                        roofDets.push({ m: _rdDummy.matrix.clone(), c: col || '#8a9098' });
                    }
                    for (var bi = 0; bi < buildings.length; bi++) {
                        var b = buildings[bi];
                        var wt = buildingWallTex(b);
                        var wmat = new THREE.MeshLambertMaterial({ map: wt, color: new THREE.Color(b.color || '#aaaaaa') });
                        var mesh = new THREE.Mesh(boxGeo, wmat);
                        mesh.scale.set(b.w, b.h, b.d);
                        mesh.position.set(b.x, b.y + b.h / 2, b.z);
                        mesh.rotation.y = b.rot || 0;
                        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
                        mesh.userData.bld = b;
                        threeScene.add(mesh);
                        T3.blds.push(mesh);
                        /* 基座（裙墙）+ 正门：楼不是直接插进地里，沿街面有门可进 */
                        var plinthH = Math.max(0.9, Math.min(2.2, b.h * 0.06));
                        var pc1 = shadeColor('#55585e', ((b.seed || 0) % 200) / 200 * 30 - 15);
                        pushRoofDet(b.x, b.y + plinthH * 0.5, b.z, b.rot || 0,
                                    b.w + 0.7, plinthH, b.d + 0.7, pc1);
                        var dOx = Math.sin(b.rot || 0), dOz = Math.cos(b.rot || 0);
                        pushRoofDet(b.x + dOx * (b.d * 0.5 + 0.42), b.y + plinthH + 1.15,
                                    b.z + dOz * (b.d * 0.5 + 0.42), b.rot || 0,
                                    Math.min(2.4, b.w * 0.3), 2.3, 0.16, '#39291f');
                        /* 楼面招牌：按楼的体量选 小区 / 商场 / 沿街店铺 名（贴在大门上方） */
                        if (b.h >= 6.5) {
                            var sCell;
                            if ((b.h >= 24 && b.w >= 16) || (b.style === 'warehouse' && b.w >= 30)) {
                                sCell = 8 + (((b.seed || 0) | 0) % 4);           /* 商场 */
                            } else if (b.h >= 13) {
                                sCell = ((((b.seed || 0) | 0) + bi) % 8);         /* 小区 / 公共建筑 */
                            } else {
                                sCell = 12 + ((((b.seed || 0) | 0) + (bi >> 1)) % 4); /* 沿街店铺 */
                            }
                            bSignQuads.push({
                                x: b.x + dOx * (b.d * 0.5 + 0.14),
                                y: b.y + Math.min(b.h - 1.5, plinthH + 4.4),
                                z: b.z + dOz * (b.d * 0.5 + 0.14),
                                w: Math.min(b.w * 0.84, 15), h: 2.6,
                                ry: b.rot || 0, cell: sCell
                            });
                        }
                        var rmat = new THREE.MeshLambertMaterial({ color: new THREE.Color(b.roofColor || '#555555') });
                        var pitched = (b.style === 'house' || b.style === 'villa');
                        var roof;
                        var roofTopY = b.y + b.h;
                        if (pitched) {
                            roof = new THREE.Mesh(new THREE.ConeGeometry(0.75, 1, 4), rmat);
                            roof.scale.set(b.w * 1.5, b.h * 0.5, b.d * 1.5);
                            roof.position.set(b.x, b.y + b.h + b.h * 0.25, b.z);
                            roof.rotation.y = (b.rot || 0) + Math.PI / 4;
                            roofTopY = b.y + b.h + b.h * 0.5;
                            var chA = Math.random() * Math.PI * 2;
                            pushRoofDet(b.x + Math.cos(chA) * b.w * 0.22, b.y + b.h + b.h * 0.34,
                                b.z + Math.sin(chA) * b.d * 0.22, b.rot, 1.1, b.h * 0.42, 1.1, '#6a5a52');
                        } else {
                            roof = new THREE.Mesh(roofGeo, rmat);
                            roof.scale.set(b.w * 1.03, Math.max(1.2, b.h * 0.06), b.d * 1.03);
                            roof.position.set(b.x, b.y + b.h + Math.max(1.2, b.h * 0.06) / 2, b.z);
                            roof.rotation.y = b.rot || 0;
                            roofTopY = b.y + b.h + Math.max(1.2, b.h * 0.06);
                            var e = b.rot || 0, cs = Math.cos(e), sn = Math.sin(e);
                            var hw = b.w * 0.515, hd = b.d * 0.515, ph = 1.1, pt = 0.5;
                            var cx = b.x, cz = b.z, cy = roofTopY + ph * 0.5;
                            pushRoofDet(cx + sn * hd, cy, cz + cs * hd, e, b.w * 1.03, ph, pt, b.roofColor);
                            pushRoofDet(cx - sn * hd, cy, cz - cs * hd, e, b.w * 1.03, ph, pt, b.roofColor);
                            pushRoofDet(cx + cs * hw, cy, cz - sn * hw, e, pt, ph, b.d * 1.03, b.roofColor);
                            pushRoofDet(cx - cs * hw, cy, cz + sn * hw, e, pt, ph, b.d * 1.03, b.roofColor);
                            if (b.h > 22) {
                                var ux = (Math.random() - 0.5) * b.w * 0.4, uz = (Math.random() - 0.5) * b.d * 0.4;
                                var urx = cx + cs * ux + sn * uz, urz = cz - sn * ux + cs * uz;
                                pushRoofDet(urx, roofTopY + 1.6, urz, e, Math.min(6, b.w * 0.3), 3.2, Math.min(5, b.d * 0.3), '#7a828c');
                                if (Math.random() < 0.5) {
                                    pushRoofDet(urx + 2.5, roofTopY + 4.4, urz, e, 2.2, 2.4, 2.2, '#9aa2aa');
                                }
                                if (Math.random() < 0.45) {
                                    pushRoofDet(cx - cs * ux + sn * uz, roofTopY + 5, cz + sn * ux + cs * uz, e, 0.28, 10, 0.28, '#555c64');
                                }
                            }
                        }
                        roof.matrixAutoUpdate = false; roof.updateMatrix();
                        roof.userData.bld = b;
                        roof.userData.isRoof = true;
                        threeScene.add(roof);
                        T3.blds.push(roof);
                    }
                    /* 楼面招牌合并网格：小区 / 商场 / 店铺一次画完 */
                    var _bsMesh = buildSignQuadMesh(bSignQuads, bldSignAtlas);
                    if (_bsMesh) { threeScene.add(_bsMesh); T3.bldSigns = _bsMesh; }
                    _m3n('建筑');
                    if (roofDets.length) {
                        T3.roofDet = new THREE.InstancedMesh(roofDetGeo, roofDetMat, roofDets.length);
                        var _rdCol = new THREE.Color();
                        for (var rdi = 0; rdi < roofDets.length; rdi++) {
                            T3.roofDet.setMatrixAt(rdi, roofDets[rdi].m);
                            T3.roofDet.setColorAt(rdi, _rdCol.set(roofDets[rdi].c));
                        }
                        T3.roofDet.instanceMatrix.needsUpdate = true;
                        if (T3.roofDet.instanceColor) T3.roofDet.instanceColor.needsUpdate = true;
                        T3.roofDet.castShadow = true;
                        T3.roofDet.receiveShadow = true;
                        T3.roofDet.frustumCulled = false;
                        threeScene.add(T3.roofDet);
                    }

                    /* ==================== 城区街区：人行道 / 路灯 / 庭院 ====================
                       沿城镇街道两侧铺硬化人行道（带路缘），街边立挑臂路灯，
                       楼房门前补门阶与前院绿篱 —— 让房区读起来是
                       「柏油路 + 街道 + 楼房 + 社区」，而不是散落的盒子。 */
                    (function () {
                        function flatGeo() {
                            var g = new THREE.BoxGeometry(1, 1, 1);
                            var p = g.attributes.position;
                            g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
                            return g;
                        }
                        var wm = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
                        T3.walk = new THREE.InstancedMesh(flatGeo(), wm, TOWN_WALK_MAX);
                        T3.walk.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(TOWN_WALK_MAX * 3).fill(1), 3);
                        T3.walk.frustumCulled = false; T3.walk.count = 0;
                        threeScene.add(T3.walk);

                        T3.pole = new THREE.InstancedMesh(flatGeo(), wm, TOWN_POLE_MAX);
                        T3.pole.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(TOWN_POLE_MAX * 3).fill(1), 3);
                        T3.pole.frustumCulled = false; T3.pole.count = 0;
                        threeScene.add(T3.pole);

                        /* 灯头自发光感：Basic 材质不受日夜光照影响，夜里也是暖白光 */
                        T3.head = new THREE.InstancedMesh(flatGeo(),
                            new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true }), TOWN_POLE_MAX);
                        T3.head.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(TOWN_POLE_MAX * 3).fill(1), 3);
                        T3.head.frustumCulled = false; T3.head.count = 0;
                        threeScene.add(T3.head);

                        T3.hedge = new THREE.InstancedMesh(flatGeo(), wm, TOWN_YARD_MAX);
                        T3.hedge.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(TOWN_YARD_MAX * 3).fill(1), 3);
                        T3.hedge.frustumCulled = false; T3.hedge.count = 0;
                        threeScene.add(T3.hedge);
                    })();
                    _m3n('街区');

                    var boardTexCache = {};
                    for (var ci2 = 0; ci2 < billboards.length; ci2++) {
                        var bb = billboards[ci2];
                        var key = bb.text + '|' + bb.color;
                        if (!boardTexCache[key]) boardTexCache[key] = makeBillboardTexture(bb.text, bb.color);
                        var bmat = new THREE.MeshBasicMaterial({ map: boardTexCache[key], side: THREE.DoubleSide, fog: true });
                        var bmesh = new THREE.Mesh(new THREE.PlaneGeometry(bb.w, bb.h), bmat);
                        bmesh.position.set(bb.x, bb.y + bb.h * 0.75, bb.z);
                        bmesh.userData.billboard = { text: bb.text, color: bb.color };
                        threeScene.add(bmesh);
                        T3.boards.push(bmesh);
                        var post = new THREE.Mesh(new THREE.BoxGeometry(0.5, bb.h * 1.5, 0.5),
                            new THREE.MeshLambertMaterial({ color: 0x444a52 }));
                        post.position.set(bb.x, bb.y + bb.h * 0.75, bb.z);
                        post.matrixAutoUpdate = false; post.updateMatrix();
                        threeScene.add(post);
                        T3.boards.push(post);
                    }

                    /* ==================== 高速护栏实例网格 ====================
                       段数据 guardSegs 在路网生成时算好；几何按相机邻近
                       在 rebuildGuardrails() 里填充（横梁 + 立柱，可撞断） */
                    (function () {
                        function colBoxGeo() {
                            var g = new THREE.BoxGeometry(1, 1, 1);
                            var p = g.attributes.position;
                            g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
                            return g;
                        }
                        var rmat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
                        T3.railBeam = new THREE.InstancedMesh(colBoxGeo(), rmat, RAIL_MAX);
                        T3.railBeam.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(RAIL_MAX * 3).fill(1), 3);
                        T3.railBeam.frustumCulled = false; T3.railBeam.count = 0;
                        threeScene.add(T3.railBeam);
                        T3.railPost = new THREE.InstancedMesh(colBoxGeo(), rmat, RAIL_MAX);
                        T3.railPost.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(RAIL_MAX * 3).fill(1), 3);
                        T3.railPost.frustumCulled = false; T3.railPost.count = 0;
                        threeScene.add(T3.railPost);
                    })();

                    /* ==================== 山地巨石实例网格 ====================
                       群系辨识度：大山有巨石；几何按相机邻近在 rebuildRocks 填充 */
                    (function () {
                        var rg = new THREE.IcosahedronGeometry(1, 0);
                        rg.setAttribute('color', new THREE.BufferAttribute(
                            new Float32Array(rg.attributes.position.count * 3).fill(1), 3));
                        T3.rock = new THREE.InstancedMesh(rg,
                            new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, flatShading: true }),
                            ROCK_MAX);
                        T3.rock.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(ROCK_MAX * 3).fill(1), 3);
                        T3.rock.frustumCulled = false; T3.rock.count = 0;
                        threeScene.add(T3.rock);
                    })();

                    /* ==================== 高速出口牌 ====================
                       绿底白字双面（一面写起点镇、一面写终点镇），合并成单网格；
                       每块牌两根立柱走实例化 */
                    if (exitSigns.length) {
                        var _exNames = [];
                        for (var _ti = 0; _ti < roadTowns.length && _ti < 32; _ti++) {
                            _exNames.push(roadTowns[_ti].name || ('出口' + (_ti + 1)));
                        }
                        var exAtlas = makeSignAtlas(_exNames, 4, exitSignPaint);
                        var _exN = exAtlas.n || 1;
                        var exQuads = [];
                        for (var _esi = 0; _esi < exitSigns.length; _esi++) {
                            var _es = exitSigns[_esi];
                            var _esY = getTerrainHeight(_es.x, _es.z) + 4.6;
                            var _ryA = Math.atan2(_es.ux, _es.uz);      /* 法线朝 +切向：面向 A 镇方向来车 */
                            var _ryB = Math.atan2(-_es.ux, -_es.uz);
                            exQuads.push({ x: _es.x + _es.ux * 0.07, y: _esY, z: _es.z + _es.uz * 0.07,
                                           w: 7.2, h: 3.4, ry: _ryA, cell: _es.a % _exN });
                            exQuads.push({ x: _es.x - _es.ux * 0.07, y: _esY, z: _es.z - _es.uz * 0.07,
                                           w: 7.2, h: 3.4, ry: _ryB, cell: _es.b % _exN });
                        }
                        var exMesh = buildSignQuadMesh(exQuads, exAtlas);
                        if (exMesh) { threeScene.add(exMesh); T3.exitSigns = exMesh; }
                        /* 立柱：从地面撑到牌底 */
                        var exPostGeo = new THREE.BoxGeometry(1, 1, 1);
                        exPostGeo.setAttribute('color', new THREE.BufferAttribute(
                            new Float32Array(exPostGeo.attributes.position.count * 3).fill(1), 3));
                        var exPostN = exitSigns.length * 2;
                        T3.exitPost = new THREE.InstancedMesh(exPostGeo,
                            new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true }), exPostN);
                        T3.exitPost.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(exPostN * 3).fill(1), 3);
                        T3.exitPost.frustumCulled = false;
                        var _epd = new THREE.Object3D(), _epc = new THREE.Color();
                        for (var _epi = 0; _epi < exitSigns.length; _epi++) {
                            var _eps = exitSigns[_epi];
                            var _egy = getTerrainHeight(_eps.x, _eps.z);
                            var _elry = Math.atan2(_eps.ux, _eps.uz);
                            var _elx = Math.cos(_elry), _elz = -Math.sin(_elry);   /* 牌面横向 */
                            for (var _esd = -1; _esd <= 1; _esd += 2) {
                                _epd.position.set(_eps.x + _elx * 3.0 * _esd, _egy + 1.45, _eps.z + _elz * 3.0 * _esd);
                                _epd.rotation.set(0, 0, 0);
                                _epd.scale.set(0.17, 2.9, 0.17);
                                _epd.updateMatrix();
                                var _epi2 = _epi * 2 + (_esd + 1) / 2;
                                T3.exitPost.setMatrixAt(_epi2, _epd.matrix);
                                T3.exitPost.setColorAt(_epi2, _epc.setRGB(0.52, 0.55, 0.58));
                            }
                        }
                        T3.exitPost.instanceMatrix.needsUpdate = true;
                        if (T3.exitPost.instanceColor) T3.exitPost.instanceColor.needsUpdate = true;
                        threeScene.add(T3.exitPost);
                    }

                    var _eqSkin = (typeof career !== 'undefined' && career.equippedSkin) ? skinById(career.equippedSkin) : null;
                    var _pColor = _eqSkin ? _eqSkin.color : (player.customColor || player.color);
                    var _pPattern = _eqSkin ? (_eqSkin.pattern === undefined ? null : _eqSkin.pattern) : undefined;
                    T3.player = buildCarObject(player.carConfig || CAR_PACKS[0], _pColor, SET.plate, true, _pPattern);
                    var _shCv = document.createElement('canvas'); _shCv.width = _shCv.height = 128;
                    var _shG = _shCv.getContext('2d');
                    var _shGrad = _shG.createRadialGradient(64, 64, 3, 64, 64, 63);
                    _shGrad.addColorStop(0, 'rgba(0,0,0,0.95)');
                    _shGrad.addColorStop(0.5, 'rgba(0,0,0,0.5)');
                    _shGrad.addColorStop(1, 'rgba(0,0,0,0)');
                    _shG.fillStyle = _shGrad; _shG.fillRect(0, 0, 128, 128);
                    var _shGeo = new THREE.PlaneGeometry(3.6, 6.4); _shGeo.rotateX(-Math.PI / 2);
                    T3.pshadow = new THREE.Mesh(_shGeo, new THREE.MeshBasicMaterial({
                        map: new THREE.CanvasTexture(_shCv), color: 0x000000,
                        transparent: true, opacity: 0.6, depthWrite: false
                    }));
                    T3.pshadow.renderOrder = 2;
                    threeScene.add(T3.pshadow);
                    T3.player.userData.cfg = player.carConfig || CAR_PACKS[0];
                    T3.player.userData.pKey = (player.carConfig || CAR_PACKS[0]).name + '|' + (_pColor || '') + '|' + (SET.plate || '') + '|sk:' + (career.equippedSkin || '');
                    threeScene.add(T3.player);
                    for (var oi = 0; oi < opponents.length; oi++) {
                        var oc = buildCarObject(opponents[oi].carConfig || CAR_PACKS[0], opponents[oi].color || '#cccccc');
                        oc.visible = false;
                        threeScene.add(oc);
                        T3.opps.push(oc);
                    }
                    _v3 = new THREE.Vector3();
                    _dummy = new THREE.Object3D();
                    _col = new THREE.Color();
                } catch (e) {
                    if (window.console) console.error('three.js scene build failed:', e);
                    three3dReady = false;
                    showWebGLRequired('场景初始化失败: ' + (e && e.message));
                    return false;
                }

                try {
                    var glc = document.getElementById('gl-canvas');
                    threeRenderer = null;
                    try {
                        if (window.__USE_GL) {
                            var _gp0 = window.__GL_PROBE;
                            if (_gp0 && _gp0.context) {
                                /* 复用能力探测时创建的上下文：探测画布顶替 #gl-canvas，
                                   避免二次创建上下文（软件渲染下要多花数秒） */
                                if (glc && glc.parentNode) {
                                    _gp0.canvas.id = 'gl-canvas';
                                    glc.parentNode.replaceChild(_gp0.canvas, glc);
                                }
                                glc = _gp0.canvas;
                                threeRenderer = new THREE.WebGLRenderer({ canvas: glc, context: _gp0.context, antialias: false, alpha: false, stencil: false, depth: true, powerPreference: 'high-performance' });
                            } else {
                                threeRenderer = new THREE.WebGLRenderer({ canvas: glc, antialias: false, alpha: false, stencil: false, depth: true, powerPreference: 'high-performance' });
                            }
                        }
                    } catch (eGL) {
                        threeRenderer = null; window.__USE_GL = false; window.__GL_PROBE = null;
                        /* 探测画布已占用 WebGL 上下文，软光栅化需要一张全新画布 */
                        if (glc && glc.parentNode) {
                            var _fc0 = document.createElement('canvas');
                            _fc0.id = 'gl-canvas';
                            glc.parentNode.replaceChild(_fc0, glc);
                            glc = _fc0;
                        }
                    }
                    if (!threeRenderer) { window.__USE_GL = false; threeRenderer = createSoftRenderer(glc); }
                    if (window.__USE_GL) {
                        /* 与软件光栅化器保持相同内部分辨率：scale = 0.55 * dpr + 0.30 */
                        var _sprGL = threeRenderer.setPixelRatio.bind(threeRenderer);
                        threeRenderer.setPixelRatio = function (v) { _sprGL(0.55 * v + 0.30); };
                        threeRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
                        threeRenderer.setSize(W, H, false);
                        threeRenderer.shadowMap.enabled = false;
                        /* 走自定义着色（复刻软件光栅模型），不再需要 three.js 的 1/π 补偿 */
                        installSoftGL();
                        if (THREE.ACESFilmicToneMapping !== undefined) {
                            threeRenderer.toneMapping = THREE.ACESFilmicToneMapping;
                            threeRenderer.toneMappingExposure = 1.08;
                        }
                    } else {
                        threeRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
                        threeRenderer.setSize(W, H, false);
                        if (THREE.sRGBEncoding !== undefined) threeRenderer.outputEncoding = THREE.sRGBEncoding;
                        if (THREE.ACESFilmicToneMapping !== undefined) {
                            threeRenderer.toneMapping = THREE.ACESFilmicToneMapping;
                            threeRenderer.toneMappingExposure = 1.08;
                        }
                        if (THREE.PCFSoftShadowMap !== undefined) {
                            threeRenderer.shadowMap.enabled = true;
                            threeRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
                        }
                    }
                    try { applyQuality(); } catch (eQ) { if (window.console) console.warn('applyQuality:', eQ); }
                    _m3n('渲染器');
                    try {
                        drawSkyCanvas(getDayColors());                    } catch (e2) { if (window.console) console.warn('PMREM env skipped:', e2); }
                    _m3n('天空');
                    three3dReady = true;
                    return true;
                } catch (e) {
                    if (window.console) console.error('three.js renderer failed:', e);
                    three3dReady = false;
                    showWebGLRequired('渲染器创建失败: ' + (e && e.message));
                    return false;
                }
            }

            function makeZoneRing(color, opacity, inner, outer) {
                var g = new THREE.RingGeometry(inner, outer, 128);
                g.rotateX(-Math.PI / 2);
                var m = new THREE.MeshBasicMaterial({
                    color: color, transparent: true, opacity: opacity,
                    side: THREE.DoubleSide, depthWrite: false, fog: false
                });
                var mesh = new THREE.Mesh(g, m);
                mesh.renderOrder = 6;
                return mesh;
            }
            function makeZoneWall(color) {
                var g = new THREE.CylinderGeometry(1, 1, 1, 96, 1, true);
                var m = new THREE.MeshBasicMaterial({
                    color: color, transparent: true, opacity: 0.16,
                    side: THREE.DoubleSide, depthWrite: false, fog: false
                });
                var mesh = new THREE.Mesh(g, m);
                mesh.renderOrder = 5;
                return mesh;
            }

            function paintAsphalt(g) {
                g.fillStyle = '#55575d';
                g.fillRect(0, 0, 256, 128);
                var dots = ['#4b4d53', '#5d5f66', '#65676e', '#46484e', '#5a5c62', '#6a6c72'];
                for (var i = 0; i < 2600; i++) {
                    g.fillStyle = dots[i % 6];
                    g.fillRect((Math.random() * 256) | 0, (Math.random() * 128) | 0, 1 + ((Math.random() * 2) | 0), 1);
                }
                for (var b = 0; b < 26; b++) {
                    g.fillStyle = 'rgba(' + ((Math.random() * 40) | 0) + ',' + ((Math.random() * 40) | 0) + ',' + ((Math.random() * 44) | 0) + ',0.09)';
                    var bw = 14 + ((Math.random() * 40) | 0), bh = 8 + ((Math.random() * 24) | 0);
                    g.fillRect((Math.random() * 256) | 0, (Math.random() * 128) | 0, bw, bh);
                }
                g.fillStyle = 'rgba(0,0,0,0.055)';
                g.fillRect(0, 28, 256, 18);
                g.fillRect(0, 82, 256, 18);
            }
            var _roadTex = null;
            function roadTexture() {
                if (_roadTex) return _roadTex;
                var c = document.createElement('canvas');
                c.width = 256; c.height = 128;
                var g = c.getContext('2d');
                paintAsphalt(g);
                /* 车道线做细做旧：线宽 2px（约 0.2~0.4 m），不再是一米宽的亮白带；
                   去掉多余的内侧细线，只保留路缘实线 + 中央虚线 */
                g.fillStyle = 'rgba(232,232,224,0.85)';
                g.fillRect(0, 4, 256, 2);
                g.fillRect(0, 122, 256, 2);
                g.fillStyle = 'rgba(236,236,228,0.88)';
                for (var d = 0; d < 2; d++) g.fillRect(d * 128 + 10, 62, 34, 3);
                var t = new THREE.CanvasTexture(c);
                t.wrapS = t.wrapT = THREE.RepeatWrapping;
                t.anisotropy = 16;
                _roadTex = t;
                return t;
            }
            var _roadOpenTex = null;
            function roadOpenTexture() {
                if (_roadOpenTex) return _roadOpenTex;
                var c = document.createElement('canvas');
                c.width = 256; c.height = 128;
                var g = c.getContext('2d');
                paintAsphalt(g);
                g.fillStyle = 'rgba(232,232,224,0.8)';
                g.fillRect(0, 4, 256, 2);
                g.fillRect(0, 122, 256, 2);
                g.fillStyle = 'rgba(0,0,0,0.14)';
                g.fillRect(0, 44, 256, 1.5);
                g.fillRect(0, 84, 256, 1.5);
                var t = new THREE.CanvasTexture(c);
                t.wrapS = t.wrapT = THREE.RepeatWrapping;
                t.anisotropy = 16;
                _roadOpenTex = t;
                return t;
            }
            var ROAD_CELL = (WORLD_SIZE * 2) / 1376;
            var ROAD_MAXQ = 11000;
            var ROAD_MAXQ2 = 4500;
            var _roadOpen = {};
            function roadOn(x, z) {
                if (W15d) return W15d[w15Idx(x, z)] === 0;
                return getTerrainType(x, z) === 'asphalt';
            }
            function roadShadeAt(wx, wz, hc) {
                var dd = 7;
                var hx = getTerrainHeight(wx + dd, wz) - getTerrainHeight(wx - dd, wz);
                var hz = getTerrainHeight(wx, wz + dd) - getTerrainHeight(wx, wz - dd);
                var nx = -hx, ny = 2 * dd, nz = -hz;
                var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                var diff = (nx * sunDir.x + ny * sunDir.y + nz * sunDir.z) / nl;
                w17Sample(wx, wz, _w17);
                var aoK = _w17[0];
                if (diff < 0) diff = -diff * 0.35;
                else diff *= _w17[1];
                var shade = (0.45 * aoK + 0.75 * diff) * lightMul * 1.22 + 0.15 * aoK;
                var hb = getTerrainHeight(wx + 48, wz) + getTerrainHeight(wx - 48, wz)
                       + getTerrainHeight(wx, wz + 48) + getTerrainHeight(wx, wz - 48);
                var rk = 1 - (hb - 4 * hc) / 2304 * 30;
                if (rk < 0.86) rk = 0.86; else if (rk > 1.14) rk = 1.14;
                shade *= rk;
                if (shade > 1.38) shade = 1.38;
                if (shade < 0.16) shade = 0.16;
                roadNr[0] = nx / nl; roadNr[1] = ny / nl; roadNr[2] = nz / nl;
                return shade;
            }
            var roadNr = [0, 1, 0];
            var ROAD_MAXSEG = 46 * ROAD_CELL;
            function flushRoadRect(fa, fb, za, zb, B1, B2, tcx, tcz) {
                /* 过长的路面矩形切开，保证贴地、贴合起伏，不会出现断层 */
                var xa0 = fa * ROAD_CELL - WORLD_SIZE, xb0 = (fb + 1) * ROAD_CELL - WORLD_SIZE;
                if (xb0 - xa0 > ROAD_MAXSEG) {
                    var fm = (fa + fb) >> 1;
                    if (fm >= fa && fm < fb) {
                        flushRoadRect(fa, fm, za, zb, B1, B2, tcx, tcz);
                        flushRoadRect(fm + 1, fb, za, zb, B1, B2, tcx, tcz);
                    }
                    return;
                }
                if (zb - za > ROAD_MAXSEG) {
                    var zm = (za + zb) * 0.5;
                    flushRoadRect(fa, fb, za, zm, B1, B2, tcx, tcz);
                    flushRoadRect(fa, fb, zm, zb, B1, B2, tcx, tcz);
                    return;
                }
                var xa = fa * ROAD_CELL - WORLD_SIZE, xb = (fb + 1) * ROAD_CELL - WORLD_SIZE;
                var lenX = xb - xa, lenZ = zb - za;
                var B = (lenX < lenZ ? lenX : lenZ) > 26.5 ? B2 : B1;
                if (B.qc >= B.max) return;
                var ns;
                if (lenX >= lenZ * 1.3) ns = false;
                else if (lenZ >= lenX * 1.3) ns = true;
                else {
                    var mx = (xa + xb) * 0.5, mz = (za + zb) * 0.5;
                    ns = roadOn(mx, mz - ROAD_CELL * 1.5) || roadOn(mx, mz + ROAD_CELL * 1.5);
                }
                var hA = groundH(xa, za), hB = groundH(xb, za);
                var hC = groundH(xa, zb), hD = groundH(xb, zb);
                var hMin = Math.min(hA, hB, hC, hD), hMax = Math.max(hA, hB, hC, hD);
                var hDiff = hMax - hMin;
                var dxc = (xa + xb) * 0.5 - tcx, dzc = (za + zb) * 0.5 - tcz;
                var dist2 = dxc * dxc + dzc * dzc;
                var nx = 1, nz = 1;
                if (hDiff > 0.6 && (dist2 < 640000 || hDiff > 2.0)) {
                    var st = (hDiff > 2.0 && dist2 < 160000) ? ROAD_CELL * 0.5 : ROAD_CELL;
                    nx = Math.round(lenX / st); if (nx < 1) nx = 1; else if (nx > 40) nx = 40;
                    nz = Math.round(lenZ / st); if (nz < 1) nz = 1; else if (nz > 40) nz = 40;
                    if (B.qc + nx * nz > B.max) {
                        nx = Math.round(lenX / ROAD_CELL); if (nx < 1) nx = 1; else if (nx > 40) nx = 40;
                        nz = Math.round(lenZ / ROAD_CELL); if (nz < 1) nz = 1; else if (nz > 40) nz = 40;
                        if (B.qc + nx * nz > B.max) { nx = 1; nz = 1; }
                    }
                }
                var pos = B.pos, col = B.col, uv = B.uv, nr = B.nr, idx = B.idx;
                var vi = B.vi, ii = B.ii;
                /* 先算每个子四边形的“中心凸起”抬升量，再取相邻四边形的最大值给共享顶点，
                   保证同一顶点在所有相邻面片上抬升一致——消除路面一块一块的错台接缝 */
                var bulge = null;
                if (nx * nz > 1) {
                    bulge = new Float32Array(nx * nz);
                    for (var bgx = 0; bgx < nx; bgx++) {
                        var bx0 = xa + lenX * bgx / nx, bx1 = xa + lenX * (bgx + 1) / nx;
                        for (var bgz = 0; bgz < nz; bgz++) {
                            var bz0 = za + lenZ * bgz / nz, bz1 = za + lenZ * (bgz + 1) / nz;
                            var bhq0 = groundH(bx0, bz0), bhq1 = groundH(bx1, bz0),
                                bhq2 = groundH(bx1, bz1), bhq3 = groundH(bx0, bz1);
                            var bface = (bhq0 + bhq1 + bhq2 + bhq3) * 0.25;
                            var bb = groundH((bx0 + bx1) * 0.5, (bz0 + bz1) * 0.5) - bface;
                            if (bb < 0) bb = 0; else if (bb > 1.32) bb = 1.32;
                            bulge[bgx * nz + bgz] = bb;
                        }
                    }
                }
                for (var gx = 0; gx < nx; gx++) {
                    var qx0 = xa + lenX * gx / nx, qx1 = xa + lenX * (gx + 1) / nx;
                    for (var gz = 0; gz < nz; gz++) {
                        var qz0 = za + lenZ * gz / nz, qz1 = za + lenZ * (gz + 1) / nz;
                        var hq = [
                            groundH(qx0, qz0), groundH(qx1, qz0),
                            groundH(qx1, qz1), groundH(qx0, qz1)
                        ];
                        /* 顶点抬升 = 0.18 + 相邻子面凸起的最大值（与位置连续，无错台） */
                        var need = 0.18;
                        if (bulge) {
                            for (var ax2 = gx - 1; ax2 <= gx; ax2++) {
                                if (ax2 < 0) continue;
                                for (var az2 = gz - 1; az2 <= gz; az2++) {
                                    if (az2 < 0) continue;
                                    var bv = bulge[ax2 * nz + az2];
                                    if (bv > need - 0.18) need = 0.18 + bv;
                                }
                            }
                        }
                        var cw = [[qx0, qz0], [qx1, qz0], [qx1, qz1], [qx0, qz1]];
                        var base = vi;
                        for (var k = 0; k < 4; k++) {
                            var wx = cw[k][0], wz = cw[k][1];
                            var hc = hq[k];
                            var sh = roadShadeAt(wx, wz, hc);
                            /* 亮度改为世界坐标平滑噪声：之前按“矩形块”独立取随机，
                               相邻矩形明暗跳变，路面看起来一段一段像补丁 */
                            var mo = 1 + (fbm(wx * 0.012, wz * 0.012, 1) - 0.5) * 0.09;
                            var cv = Math.min(1, sh * mo);
                            pos[vi * 3] = wx;
                            pos[vi * 3 + 1] = hc + need;
                            pos[vi * 3 + 2] = wz;
                            col[vi * 3] = cv; col[vi * 3 + 1] = cv; col[vi * 3 + 2] = cv;
                            nr[vi * 3] = roadNr[0]; nr[vi * 3 + 1] = roadNr[1]; nr[vi * 3 + 2] = roadNr[2];
                            if (ns) {
                                uv[vi * 2] = wz / 24;
                                uv[vi * 2 + 1] = (wx - xa) / (lenX || 1);
                            } else {
                                uv[vi * 2] = wx / 24;
                                uv[vi * 2 + 1] = (wz - za) / (lenZ || 1);
                            }
                            vi++;
                        }
                        idx[ii] = base; idx[ii + 1] = base + 2; idx[ii + 2] = base + 1;
                        idx[ii + 3] = base; idx[ii + 4] = base + 3; idx[ii + 5] = base + 2;
                        ii += 6;
                    }
                }
                B.vi = vi; B.ii = ii; B.qc += nx * nz;
            }
            function rebuildRoads(cx, cz) {
                if (!T3.roads || !T3.rdPos || !T3.roads2 || !T3.rd2Pos) return;
                var B1 = {
                    pos: T3.rdPos.array, col: T3.rdCol.array, uv: T3.rdUv.array,
                    nr: T3.rdNr.array, idx: T3.rdIdx.array, vi: 0, ii: 0, qc: 0, max: ROAD_MAXQ
                };
                var B2 = {
                    pos: T3.rd2Pos.array, col: T3.rd2Col.array, uv: T3.rd2Uv.array,
                    nr: T3.rd2Nr.array, idx: T3.rd2Idx.array, vi: 0, ii: 0, qc: 0, max: ROAD_MAXQ2
                };
                var half = T3_SIZE / 2;
                var fiA = Math.floor((cx - half + WORLD_SIZE) / ROAD_CELL);
                var fiB = Math.floor((cx + half + WORLD_SIZE) / ROAD_CELL);
                var fjA = Math.floor((cz - half + WORLD_SIZE) / ROAD_CELL);
                var fjB = Math.floor((cz + half + WORLD_SIZE) / ROAD_CELL);
                if (fiA < 0) fiA = 0; if (fjA < 0) fjA = 0;
                if (fiB > 1375) fiB = 1375; if (fjB > 1375) fjB = 1375;
                _roadOpen = {};
                var _seen = {};
                for (var fj = fjA; fj <= fjB; fj++) {
                    var wzC = (fj + 0.5) * ROAD_CELL - WORLD_SIZE;
                    var za = fj * ROAD_CELL - WORLD_SIZE, zb = za + ROAD_CELL;
                    var runA = -1;
                    for (var fi = fiA; fi <= fiB + 1; fi++) {
                        var on = false;
                        if (fi <= fiB) {
                            var wxC = (fi + 0.5) * ROAD_CELL - WORLD_SIZE;
                            on = roadOn(wxC, wzC);
                        }
                        if (on && runA < 0) runA = fi;
                        else if (!on && runA >= 0) {
                            var fb2 = fi - 1;
                            var sig = runA * 2048 + fb2;
                            _seen[sig] = 1;
                            var op = _roadOpen[sig];
                            if (op) op[1] = zb;
                            else _roadOpen[sig] = [za, zb, runA, fb2];
                            runA = -1;
                        }
                    }
                    for (var sk in _roadOpen) {
                        if (!_seen[sk]) {
                            var rect = _roadOpen[sk];
                            flushRoadRect(rect[2], rect[3], rect[0], rect[1], B1, B2, cx, cz);
                            delete _roadOpen[sk];
                        }
                    }
                    _seen = {};
                }
                var openKeys = Object.keys(_roadOpen);
                for (var ok = 0; ok < openKeys.length; ok++) {
                    var rect2 = _roadOpen[openKeys[ok]];
                    flushRoadRect(rect2[2], rect2[3], rect2[0], rect2[1], B1, B2, cx, cz);
                }
                _roadOpen = {};
                T3.rdPos.needsUpdate = true;
                T3.rdCol.needsUpdate = true;
                T3.rdUv.needsUpdate = true;
                T3.rdNr.needsUpdate = true;
                T3.rdIdx.needsUpdate = true;
                T3.rd2Pos.needsUpdate = true;
                T3.rd2Col.needsUpdate = true;
                T3.rd2Uv.needsUpdate = true;
                T3.rd2Nr.needsUpdate = true;
                T3.rd2Idx.needsUpdate = true;
                T3.roads.geometry.setDrawRange(0, B1.ii);
                T3.roads2.geometry.setDrawRange(0, B2.ii);
            }

            function rebuildTerrain() {
                var cx = Math.round(camX / T3_STEP) * T3_STEP;
                var cz = Math.round(camZ / T3_STEP) * T3_STEP;
                if (cx === tCentX && cz === tCentZ) return;
                tCentX = cx; tCentZ = cz;
                var pos = T3.tPos.array, col = T3.tCol.array;
                var n = T3_SEG + 1;
                var wIdx = [], wPos = [], wBase = [];   /* 水面顶点收集，供流动动画使用 */
                var sx = sunDir.x, sy = sunDir.y, sz = sunDir.z, lm = lightMul;
                for (var j = 0; j < n; j++) {
                    var lz = -T3_SIZE / 2 + j * T3_STEP;
                    for (var i = 0; i < n; i++) {
                        var lx = -T3_SIZE / 2 + i * T3_STEP;
                        var wx = cx + lx, wz = cz + lz;
                        var idx = (j * n + i) * 3;
                        pos[idx] = lx;
                        pos[idx + 1] = getTerrainHeight(wx, wz);
                        pos[idx + 2] = lz;
                        var dd = 7;
                        var hx = getTerrainHeight(wx + dd, wz) - getTerrainHeight(wx - dd, wz);
                        var hz = getTerrainHeight(wx, wz + dd) - getTerrainHeight(wx, wz - dd);
                        var nx = -hx, ny = 2 * dd, nz = -hz;
                        var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                        var diff = (nx * sx + ny * sy + nz * sz) / nl;
                        w17Sample(wx, wz, _w17);
                        var aoK = _w17[0];
                        if (diff < 0) diff = -diff * 0.35;
                        else diff *= _w17[1];
                        var shade = (0.45 * aoK + 0.75 * diff) * lm * 1.22 + 0.15 * aoK;
                        var hc = pos[idx + 1];
                        var hb = getTerrainHeight(wx + 48, wz) + getTerrainHeight(wx - 48, wz)
                               + getTerrainHeight(wx, wz + 48) + getTerrainHeight(wx, wz - 48);
                        var rk = 1 - (hb - 4 * hc) / 2304 * 30;
                        if (rk < 0.86) rk = 0.86; else if (rk > 1.14) rk = 1.14;
                        shade *= rk;
                        if (shade > 1.38) shade = 1.38;
                        if (shade < 0.16) shade = 0.16;
                        var cc = getTerrainColor(wx, wz);
                        var mo = 1 + (noiseHash(i * 7 + 3, j * 11 + 5) - 0.5) * 0.17;
                        col[idx] = Math.min(1, (cc[0] / 255) * shade * mo);
                        col[idx + 1] = Math.min(1, (cc[1] / 255) * shade * mo);
                        col[idx + 2] = Math.min(1, (cc[2] / 255) * shade * mo);
                        if (getTerrainType(wx, wz) === 'water') {
                            wIdx.push(idx);
                            wPos.push(wx, wz);
                            wBase.push(col[idx], col[idx + 1], col[idx + 2]);
                        }
                    }
                }
                T3.wIdx = wIdx; T3.wPos = wPos; T3.wBase = wBase;
                T3.tGeo.attributes.position.needsUpdate = true;
                T3.tGeo.attributes.color.needsUpdate = true;
                T3.tGeo.computeVertexNormals();
                T3.terrain.position.set(cx, 0, cz);
                rebuildRoads(cx, cz);
            }

            /* 河流/水面流动动画：按时间推移调制水面顶点颜色，形成顺流波纹（两条路径都走这里） */
            var _wfLast = 0;
            function animateWater(now) {
                if (!T3 || !T3.wIdx || !T3.wIdx.length || !T3.tCol) return;
                if (now - _wfLast < 120) return;   /* 限频：120ms 一帧足够肉眼看出流动 */
                _wfLast = now;
                var t = now * 0.001;
                var col = T3.tCol.array;
                var idx = T3.wIdx, pos = T3.wPos, base = T3.wBase;
                for (var i = 0; i < idx.length; i++) {
                    var vi = idx[i];
                    var wx = pos[i * 2], wz = pos[i * 2 + 1];
                    /* 沿世界 Z 方向推进的双叠加波：亮暗交替模拟水流 */
                    var w = Math.sin(wz * 0.11 - t * 2.1 + wx * 0.03) * 0.5 +
                            Math.sin(wz * 0.043 - t * 1.15 - wx * 0.05) * 0.5;
                    var k = 1 + w * 0.24;
                    var r = base[i * 3] * k, g = base[i * 3 + 1] * k + w * 0.03, b = base[i * 3 + 2] * k + w * 0.06;
                    col[vi] = r > 1 ? 1 : r;
                    col[vi + 1] = g > 1 ? 1 : (g < 0 ? 0 : g);
                    col[vi + 2] = b > 1 ? 1 : b;
                }
                T3.tGeo.attributes.color.needsUpdate = true;
            }

            var leafBase = null;
            function ensureLeafBase() {
                if (leafBase) return leafBase;
                leafBase = [];
                for (var k = 0; k < 3; k++) {
                    leafBase.push({
                        n: 0,
                        px: new Float32Array(LEAF_MAX), py: new Float32Array(LEAF_MAX), pz: new Float32Array(LEAF_MAX),
                        sx: new Float32Array(LEAF_MAX), sy: new Float32Array(LEAF_MAX), sz: new Float32Array(LEAF_MAX),
                        ry: new Float32Array(LEAF_MAX), ph: new Float32Array(LEAF_MAX)
                    });
                }
                return leafBase;
            }
            function rebuildTrees() {
                var bx = Math.round(camX / 34) * 34, bz = Math.round(camZ / 34) * 34;
                if (bx === treeBX && bz === treeBZ) return;
                treeBX = bx; treeBZ = bz;
                var counts = [0, 0, 0], trunkN = 0;
                ensureLeafBase();
                var dummy = _treeDummy || (_treeDummy = new THREE.Object3D());
                dummy.rotation.order = 'YXZ';
                var maxD = 980 * 980;
                for (var i = 0; i < trees.length; i++) {
                    var t = trees[i];
                    var dx = wrapDelta(t.x - camX), dz = wrapDelta(t.z - camZ);
                    if (dx * dx + dz * dz > maxD) continue;
                    var wx = camX + dx, wz = camZ + dz;
                    var ty = t.y, hgt = t.height || 6;
                    var trunkH = hgt * 0.42;
                    var tw = t.w || 1;
                    var typ = t.type || 'oak';
                    var lt = (typ === 'pine' || typ === 'spruce' || typ === 'birch') ? 0 : (typ === 'palm' ? 2 : 1);
                    if (trunkN >= LEAF_MAX || counts[lt] >= LEAF_MAX) continue;
                    var crownH = hgt * 0.72;
                    if (t.broken) {
                        /* 被撞断的树：沿撞倒方向倒在地上 */
                        var ft = t.fallT === undefined ? 1 : (t.fallT < 0 ? 0 : (t.fallT > 1 ? 1 : t.fallT));
                        var lean = ft * 1.42;
                        var yawD = t.fallDir || 0;
                        var axX = Math.sin(lean) * Math.sin(yawD);
                        var axY = Math.cos(lean);
                        var axZ = Math.sin(lean) * Math.cos(yawD);
                        dummy.position.set(wx + axX * trunkH * 0.5, ty + axY * trunkH * 0.5 + 0.1, wz + axZ * trunkH * 0.5);
                        dummy.rotation.set(lean, yawD, 0);
                        dummy.scale.set(tw * 0.5, trunkH, tw * 0.5);
                        dummy.updateMatrix();
                        T3.trunk.setMatrixAt(trunkN, dummy.matrix);
                        T3.trunk.setColorAt(trunkN, _col.setHex(0x6a5238));
                        trunkN++;
                        var cs = 1 - ft * 0.6;
                        var cxp = wx + axX * trunkH * 0.95, cyp = ty + axY * trunkH * 0.95 + 0.3, czp = wz + axZ * trunkH * 0.95;
                        dummy.position.set(cxp, cyp, czp);
                        dummy.rotation.set(lean * 0.7, (t.seed || 0) * 1.7, 0);
                        if (lt === 0) dummy.scale.set(tw * 1.5 * cs, crownH * cs, tw * 1.5 * cs);
                        else if (lt === 2) dummy.scale.set(tw * 2.1 * cs, crownH * 0.5 * cs, tw * 2.1 * cs);
                        else dummy.scale.set(tw * 1.9 * cs, crownH * 0.9 * cs, tw * 1.9 * cs);
                        dummy.updateMatrix();
                        T3.leaf[lt].setMatrixAt(counts[lt], dummy.matrix);
                        T3.leaf[lt].setColorAt(counts[lt], _col.set(t.color || '#3f6a34'));
                        var lbB = leafBase[lt], liB = counts[lt];
                        lbB.px[liB] = cxp; lbB.py[liB] = cyp; lbB.pz[liB] = czp;
                        lbB.sx[liB] = dummy.scale.x; lbB.sy[liB] = dummy.scale.y; lbB.sz[liB] = dummy.scale.z;
                        lbB.ry[liB] = (t.seed || 0) * 1.7; lbB.ph[liB] = (t.seed || 0) * 7.3;
                        counts[lt]++;
                        continue;
                    }
                    dummy.position.set(wx, ty, wz);
                    dummy.rotation.set(0, t.seed || 0, 0);
                    dummy.scale.set(tw * 0.5, trunkH, tw * 0.5);
                    dummy.updateMatrix();
                    T3.trunk.setMatrixAt(trunkN, dummy.matrix);
                    T3.trunk.setColorAt(trunkN, _col.setHex(0x6a5238));
                    trunkN++;
                    dummy.position.set(wx, ty + trunkH * 0.9, wz);
                    dummy.rotation.set(0, (t.seed || 0) * 1.7, 0);
                    if (lt === 0) dummy.scale.set(tw * 1.5, crownH, tw * 1.5);
                    else if (lt === 2) dummy.scale.set(tw * 2.1, crownH * 0.5, tw * 2.1);
                    else dummy.scale.set(tw * 1.9, crownH * 0.9, tw * 1.9);
                    dummy.updateMatrix();
                    T3.leaf[lt].setMatrixAt(counts[lt], dummy.matrix);
                    T3.leaf[lt].setColorAt(counts[lt], _col.set(t.color || '#3f6a34'));
                    var lb = leafBase[lt];
                    var li = counts[lt];
                    lb.px[li] = wx; lb.py[li] = ty + trunkH * 0.9; lb.pz[li] = wz;
                    lb.sx[li] = dummy.scale.x; lb.sy[li] = dummy.scale.y; lb.sz[li] = dummy.scale.z;
                    lb.ry[li] = (t.seed || 0) * 1.7;
                    lb.ph[li] = (t.seed || 0) * 7.3;
                    counts[lt]++;
                }
                T3.trunk.count = trunkN;
                T3.trunk.instanceMatrix.needsUpdate = true;
                if (T3.trunk.instanceColor) T3.trunk.instanceColor.needsUpdate = true;
                for (var k = 0; k < 3; k++) {
                    T3.leaf[k].count = counts[k];
                    T3.leaf[k].instanceMatrix.needsUpdate = true;
                    if (T3.leaf[k].instanceColor) T3.leaf[k].instanceColor.needsUpdate = true;
                    leafBase[k].n = counts[k];
                }
            }

            function applyLeafWind(tm) {
                if (!leafBase || !T3.leaf) return;
                for (var k = 0; k < 3; k++) {
                    var lb = leafBase[k];
                    var mesh = T3.leaf[k];
                    if (!mesh || !lb.n) continue;
                    var arr = mesh.instanceMatrix.array;
                    for (var i = 0; i < lb.n; i++) {
                        var ph = lb.ph[i];
                        var tilt = Math.sin(tm * 1.35 + ph) * 0.055 + Math.sin(tm * 2.7 + ph * 1.7) * 0.024;
                        var yaw = lb.ry[i] + Math.sin(tm * 0.9 + ph * 0.6) * 0.05;
                        var tlS = Math.sin(tilt), tlC = Math.cos(tilt);
                        var ywS = Math.sin(yaw), ywC = Math.cos(yaw);
                        var sX = lb.sx[i], sY = lb.sy[i], sZ = lb.sz[i];
                        var o = i * 16;
                        arr[o] = tlC * ywC * sX;
                        arr[o + 1] = tlS * ywC * sX;
                        arr[o + 2] = -ywS * sX;
                        arr[o + 3] = 0;
                        arr[o + 4] = -tlS * sY;
                        arr[o + 5] = tlC * sY;
                        arr[o + 6] = 0;
                        arr[o + 7] = 0;
                        arr[o + 8] = tlC * ywS * sZ;
                        arr[o + 9] = tlS * ywS * sZ;
                        arr[o + 10] = ywC * sZ;
                        arr[o + 11] = 0;
                        arr[o + 12] = lb.px[i];
                        arr[o + 13] = lb.py[i];
                        arr[o + 14] = lb.pz[i];
                        arr[o + 15] = 1;
                    }
                    mesh.instanceMatrix.needsUpdate = true;
                }
            }

            var _col = null;
            function t3Fov() { return 2 * Math.atan(H / (2 * FOCAL)) * 180 / Math.PI; }
            function applyCamShift() {
                if (!threeCamera) return;
                threeCamera.fov = t3Fov();
                threeCamera.aspect = W / H;
                threeCamera.updateProjectionMatrix();
                threeCamera.projectionMatrix.elements[9] -= 0.20;
                threeCamera.projectionMatrixInverse.copy(threeCamera.projectionMatrix).invert();
            }

            /* ==================== 地表覆盖：立体草 / 麦田 ====================
               草叶与麦穗贴着地形成片生长，让地面不再是单色色块；
               靠近车轮的会伏倒并向两侧分开，离开后慢慢回弹。 */
            var COVER_MAX = 18000;
            var ROCK_MAX = 300;
            var rockN = 0, rockBX = 1e9, rockBZ = 1e9;
            var coverN = 0, covBX = 1e9, covBZ = 1e9;
            var coverX = null, coverY = null, coverZ = null, coverSc = null;
            var coverRot = null, coverFlat = null, coverOx = null, coverOz = null;
            var coverTx = null, coverTz = null;
            var coverPerm = null;      /* 1 = 车轮压出的持久草径，不再回弹 */
            var _covDummy = null;
            /* 车轮压过的草径：位置持久记录，重新铺草时按它把草压弯，
               这样开过去之后会留下一道明显的草痕，而不是几秒就弹回 */
            var grassTrail = [];
            var _gtLastX = 1e9, _gtLastZ = 1e9;
            function recordGrassTrail() {
                if (player.currentTerrain !== 'grass' && player.currentTerrain !== 'hill' &&
                    player.currentTerrain !== 'plateau') return;
                var sp = Math.abs(player.speed);
                if (sp < 4) return;
                var dx = player.x - _gtLastX, dz = player.z - _gtLastZ;
                if (dx * dx + dz * dz < 9) return;      /* 每 3 米记一个点 */
                _gtLastX = player.x; _gtLastZ = player.z;
                grassTrail.push(player.x, player.z);
                if (grassTrail.length > 900) grassTrail.splice(0, grassTrail.length - 900);
            }
            /* 把草径点按 8 米网格分桶，铺草时只查附近 9 个格子 */
            function buildTrailGrid() {
                var m = {};
                for (var t = 0; t < grassTrail.length; t += 2) {
                    var k = Math.floor(grassTrail[t] / 8) * 4096 + Math.floor(grassTrail[t + 1] / 8);
                    (m[k] || (m[k] = [])).push(grassTrail[t], grassTrail[t + 1]);
                }
                return m;
            }
            function trailNear(grid, x, z, r2) {
                var cx = Math.floor(x / 8), cz = Math.floor(z / 8);
                for (var a = -1; a <= 1; a++) {
                    for (var b = -1; b <= 1; b++) {
                        var arr = grid[(cx + a) * 4096 + (cz + b)];
                        if (!arr) continue;
                        for (var t = 0; t < arr.length; t += 2) {
                            var dx = arr[t] - x, dz = arr[t + 1] - z;
                            if (dx * dx + dz * dz < r2) return true;
                        }
                    }
                }
                return false;
            }

            function rebuildCover() {
                if (!T3.grass) return;
                var bx = Math.round(camX / 26) * 26, bz = Math.round(camZ / 26) * 26;
                if (bx === covBX && bz === covBZ) return;
                covBX = bx; covBZ = bz;
                if (!coverX) {
                    coverX = new Float32Array(COVER_MAX); coverY = new Float32Array(COVER_MAX);
                    coverZ = new Float32Array(COVER_MAX); coverSc = new Float32Array(COVER_MAX * 3);
                    coverRot = new Float32Array(COVER_MAX); coverFlat = new Float32Array(COVER_MAX);
                    coverOx = new Float32Array(COVER_MAX); coverOz = new Float32Array(COVER_MAX);
                    coverTx = new Float32Array(COVER_MAX); coverTz = new Float32Array(COVER_MAX);
                    coverPerm = new Uint8Array(COVER_MAX);
                }
                var dummy = _covDummy || (_covDummy = new THREE.Object3D());
                /* 双圈铺设：近圈密、远圈疏——把草预先铺到 130m 外，
                   而不是开到跟前才长出来；远圈草丛放大补偿密度 */
                var R = 130, R2 = R * R;
                var R_NEAR = 44, R_NEAR2 = R_NEAR * R_NEAR;
                var trailGrid = grassTrail.length ? buildTrailGrid() : null;
                /* 城区人行道带内不长草：下面是硬化的路面，草会穿模出来 */
                var cwStreets = null;
                if (roadStreets && roadStreets.length) {
                    cwStreets = [];
                    for (var s1 = 0; s1 < roadStreets.length && cwStreets.length < 18; s1++) {
                        var q1 = roadStreets[s1];
                        var qlx = (q1.bx - q1.ax) * 0.5, qlz = (q1.bz - q1.az) * 0.5;
                        var ql = Math.sqrt(qlx * qlx + qlz * qlz) + R + 24;
                        var qdx = wrapDelta((q1.ax + q1.bx) * 0.5 - camX);
                        var qdz = wrapDelta((q1.az + q1.bz) * 0.5 - camZ);
                        if (qdx * qdx + qdz * qdz > ql * ql) continue;
                        cwStreets.push(q1);
                    }
                    if (!cwStreets.length) cwStreets = null;
                }
                var n = 0, maxN = COVER_MAX;
                /* 两趟循环：[半径, 步长, 是否远圈]；远圈从近圈外沿开始铺 */
                var passes = [[R_NEAR, 0.85, 0], [R, 2.9, 1]];
                for (var pi = 0; pi < 2 && n < maxN; pi++) {
                var R_p = passes[pi][0], step = passes[pi][1], farTier = passes[pi][2];
                var Rp2 = R_p * R_p;
                var i0 = Math.floor((camX - R_p) / step), i1 = Math.ceil((camX + R_p) / step);
                var j0 = Math.floor((camZ - R_p) / step), j1 = Math.ceil((camZ + R_p) / step);
                for (var j = j0; j <= j1 && n < maxN; j++) {
                    for (var i = i0; i <= i1 && n < maxN; i++) {
                        var x = i * step + (noiseHash(i * 3 + 1, j * 7 + 2) - 0.5) * step * 1.5;
                        var z = j * step + (noiseHash(i * 5 + 9, j * 2 + 4) - 0.5) * step * 1.5;
                        var dx = x - camX, dz = z - camZ;
                        var d2 = dx * dx + dz * dz;
                        if (d2 > Rp2) continue;
                        if (farTier && d2 < R_NEAR2) continue;    /* 远圈跳过近圈已铺区域 */
                        if (cwStreets) {
                            var onWalk = false;
                            for (var s2 = 0; s2 < cwStreets.length; s2++) {
                                var q2 = cwStreets[s2];
                                var qx = q2.bx - q2.ax, qz = q2.bz - q2.az;
                                var ql2 = qx * qx + qz * qz;
                                if (ql2 < 1) continue;
                                var tp = ((x - q2.ax) * qx + (z - q2.az) * qz) / ql2;
                                if (tp < 0) tp = 0; else if (tp > 1) tp = 1;
                                var ex2 = x - (q2.ax + qx * tp), ez2 = z - (q2.az + qz * tp);
                                var dd2 = Math.sqrt(ex2 * ex2 + ez2 * ez2);
                                if (dd2 > 14.3 && dd2 < 18.5) { onWalk = true; break; }
                            }
                            if (onWalk) continue;
                        }
                        var tt = getTerrainType(x, z);
                        if (tt === 'water' || tt === 'asphalt' || tt === 'gravel' ||
                            tt === 'mud' || tt === 'snow' || tt === 'sand') continue;
                        var dd = 4;
                        var hx = getTerrainHeight(x + dd, z) - getTerrainHeight(x - dd, z);
                        var hz = getTerrainHeight(x, z + dd) - getTerrainHeight(x, z - dd);
                        var slope = Math.sqrt(hx * hx + hz * hz) / (2 * dd);
                        if (slope > 0.55) continue;
                        var isWheat = false;
                        if (slope < 0.13 && (tt === 'grass' || tt === 'hill' || tt === 'plateau') &&
                            fbm(x * 0.0042 + 41.7, z * 0.0042 - 17.3, 2) > 0.70) {
                            isWheat = true;                       /* 麦田：连片的平坦耕地 */
                        } else if (fbm(x * 0.03 + 5.1, z * 0.03 - 2.6, 2) > 0.63) {
                            continue;                              /* 草径：噪声高处不长草，踩出天然小路 */
                        } else if (fbm(x * 0.115 - 8.4, z * 0.115 + 3.9, 2) < 0.38) {
                            continue;                              /* 成簇生长：留出裸土空隙，草是一丛一丛的 */
                        }
                        var dist = Math.sqrt(d2);
                        var fade = 1 - smooth01((dist - R_p * 0.78) / (R_p * 0.22));
                        if (fade <= 0.03) continue;
                        /* 长短不一：高度三档混合（短/中/长），粗细保持基本均匀 */
                        var hR = noiseHash(i + 7, j + 13);
                        var hgt;
                        if (isWheat) hgt = 1.05 + hR * 0.55;
                        else if (hR < 0.34) hgt = 0.20 + hR * 0.42;          /* 矮草 */
                        else if (hR < 0.74) hgt = 0.42 + (hR - 0.34) * 0.75; /* 中等 */
                        else hgt = 0.72 + (hR - 0.74) * 1.15;                 /* 长草 */
                        var wid = isWheat ? 0.17 + noiseHash(i + 3, j + 5) * 0.07
                                          : 0.155 + noiseHash(i + 11, j + 19) * 0.045;
                        var y = getTerrainHeight(x, z) - 0.06;
                        var rot = noiseHash(i * 13 + 2, j * 17 + 8) * 6.283;
                        /* 轻微歪斜：让草丛看起来自然生长，而不是整齐的锥体 */
                        var tX = (noiseHash(i * 17 + 6, j * 3 + 21) - 0.5) * 0.42;
                        var tZ = (noiseHash(i * 23 + 14, j * 29 + 5) - 0.5) * 0.42;
                        /* 远圈草丛整体放大：远处密度低，用体积补足视觉覆盖 */
                        if (farTier) { hgt *= 1.5; wid *= 1.45; }
                        /* 车轮压过的草径：这里直接铺成伏倒状态，留下持久草痕 */
                        var onTrail = trailGrid && trailNear(trailGrid, x, z, 3.2 * 3.2);
                        var fLv = onTrail ? 1 : 0;
                        var oX = 0, oZ = 0;
                        if (onTrail) {
                            var td = Math.sqrt((x - player.x) * (x - player.x) + (z - player.z) * (z - player.z)) || 1;
                            oX = (player.x - x) / td * 0.55; oZ = (player.z - z) / td * 0.55;
                        }
                        coverX[n] = x; coverY[n] = y; coverZ[n] = z; coverRot[n] = rot;
                        coverTx[n] = tX; coverTz[n] = tZ;
                        coverSc[n * 3] = wid; coverSc[n * 3 + 1] = hgt * fade; coverSc[n * 3 + 2] = wid;
                        coverFlat[n] = fLv; coverOx[n] = oX; coverOz[n] = oZ;
                        coverPerm[n] = onTrail ? 1 : 0;
                        dummy.position.set(x + oX, y - fLv * 0.05, z + oZ);
                        dummy.rotation.set(tX + fLv * 0.95, rot, tZ);
                        dummy.scale.set(wid * (1 + fLv * 0.55), hgt * fade * (1 - fLv * 0.88), wid * (1 + fLv * 0.55));
                        dummy.updateMatrix();
                        T3.grass.setMatrixAt(n, dummy.matrix);
                        var gk = noiseHash(i * 7 + 41, j * 11 + 23);
                        var yk = noiseHash(i * 13 + 71, j * 5 + 29);   /* 部分草偏黄绿，色相有变化 */
                        if (isWheat) {
                            /* 贴图是灰度草叶：实例色负责把草染成麦金 */
                            T3.grass.setColorAt(n, _col.setRGB(1.15 - gk * 0.16, 0.98 - gk * 0.14, 0.40 - gk * 0.10));
                        } else if (onTrail) {
                            /* 压过的草径发黄发干，和周围绿草区分开 */
                            T3.grass.setColorAt(n, _col.setRGB(0.62 + gk * 0.14, 0.60 + yk * 0.12, 0.24));
                        } else {
                            /* 绿→黄绿连续过渡：yk 越大越偏黄，模拟枯荣混生 */
                            T3.grass.setColorAt(n, _col.setRGB(0.30 + gk * 0.12 + yk * 0.24,
                                                               0.70 + gk * 0.28 - yk * 0.24,
                                                               0.24 + gk * 0.12 - yk * 0.14));
                        }
                        n++;
                    }
                }
                }   /* 双圈 passes 结束 */
                /* 野花：近圈内零星点缀，红/黄/紫/白四色，贴着草长 */
                if (T3.flower) {
                    var fn = 0, FMAX = 420;
                    var fi0 = Math.floor((camX - R_NEAR) / 3.1), fi1 = Math.ceil((camX + R_NEAR) / 3.1);
                    var fj0 = Math.floor((camZ - R_NEAR) / 3.1), fj1 = Math.ceil((camZ + R_NEAR) / 3.1);
                    for (var fj2 = fj0; fj2 <= fj1 && fn < FMAX; fj2++) {
                        for (var fi2 = fi0; fi2 <= fi1 && fn < FMAX; fi2++) {
                            if (noiseHash(fi2 * 47 + 13, fj2 * 53 + 29) > 0.055) continue;
                            var fx2 = fi2 * 3.1 + (noiseHash(fi2 + 3, fj2 + 7) - 0.5) * 2.4;
                            var fz2 = fj2 * 3.1 + (noiseHash(fi2 + 11, fj2 + 17) - 0.5) * 2.4;
                            var fdx = fx2 - camX, fdz = fz2 - camZ;
                            if (fdx * fdx + fdz * fdz > R_NEAR2) continue;
                            var ftt = getTerrainType(fx2, fz2);
                            if (ftt !== 'grass' && ftt !== 'hill' && ftt !== 'plateau') continue;
                            if (trailGrid && trailNear(trailGrid, fx2, fz2, 2.5 * 2.5)) continue;
                            var fy2 = getTerrainHeight(fx2, fz2);
                            var fh2 = 0.42 + noiseHash(fi2 + 5, fj2 + 3) * 0.3;
                            _covDummy.position.set(fx2, fy2 - 0.04, fz2);
                            _covDummy.rotation.set(0, noiseHash(fi2 * 3, fj2 * 5) * 6.283, 0);
                            _covDummy.scale.set(fh2 * 0.8, fh2, fh2 * 0.8);
                            _covDummy.updateMatrix();
                            T3.flower.setMatrixAt(fn, _covDummy.matrix);
                            var fk = noiseHash(fi2 + 21, fj2 + 33);
                            if (fk < 0.3) _col.setRGB(1.0, 0.32, 0.36);          /* 红 */
                            else if (fk < 0.55) _col.setRGB(1.0, 0.85, 0.28);    /* 黄 */
                            else if (fk < 0.78) _col.setRGB(0.78, 0.45, 1.0);    /* 紫 */
                            else _col.setRGB(0.96, 0.96, 0.96);                  /* 白 */
                            T3.flower.setColorAt(fn, _col);
                            fn++;
                        }
                    }
                    T3.flower.count = fn;
                    T3.flower.instanceMatrix.needsUpdate = true;
                    if (T3.flower.instanceColor) T3.flower.instanceColor.needsUpdate = true;
                    T3.flower.visible = fn > 0;
                }
                coverN = n;
                T3.grass.count = n;
                T3.grass.instanceMatrix.needsUpdate = true;
                if (T3.grass.instanceColor) T3.grass.instanceColor.needsUpdate = true;
                T3.grass.visible = n > 0;
            }

            /* 坡地碎石：山体、陡坡与砾石地上散落的石头，让山不再是一整块光面 */
            function rebuildRocks() {
                if (!T3.rock) return;
                var bx = Math.round(camX / 44) * 44, bz = Math.round(camZ / 44) * 44;
                if (bx === rockBX && bz === rockBZ) return;
                rockBX = bx; rockBZ = bz;
                var dummy = _covDummy || (_covDummy = new THREE.Object3D());
                var R = 88, R2 = R * R, step = 7;
                var i0 = Math.floor((camX - R) / step), i1 = Math.ceil((camX + R) / step);
                var j0 = Math.floor((camZ - R) / step), j1 = Math.ceil((camZ + R) / step);
                var n = 0;
                for (var j = j0; j <= j1 && n < ROCK_MAX; j++) {
                    for (var i = i0; i <= i1 && n < ROCK_MAX; i++) {
                        var x = i * step + (noiseHash(i * 3 + 5, j * 7 + 11) - 0.5) * step * 1.4;
                        var z = j * step + (noiseHash(i * 5 + 2, j * 2 + 3) - 0.5) * step * 1.4;
                        var dx = x - camX, dz = z - camZ;
                        if (dx * dx + dz * dz > R2) continue;
                        var tt = getTerrainType(x, z);
                        if (tt === 'water' || tt === 'asphalt') continue;
                        var dd = 4;
                        var hx = getTerrainHeight(x + dd, z) - getTerrainHeight(x - dd, z);
                        var hz = getTerrainHeight(x, z + dd) - getTerrainHeight(x, z - dd);
                        var slope = Math.sqrt(hx * hx + hz * hz) / (2 * dd);
                        var rk = fbm(x * 0.02 + 61.3, z * 0.02 - 33.7, 2);
                        /* 只在陡坡 / 山体 / 砾石地，且噪声成簇的地方出石头 */
                        if (!(slope > 0.34 || tt === 'mountain' || tt === 'gravel')) continue;
                        if (rk < 0.56) continue;
                        var dist = Math.sqrt(dx * dx + dz * dz);
                        var fade = 1 - smooth01((dist - R * 0.78) / (R * 0.22));
                        if (fade <= 0.05) continue;
                        var sc = (0.45 + noiseHash(i * 7 + 13, j * 11 + 29) * 1.9) * fade;
                        var y = getTerrainHeight(x, z) - sc * 0.16;
                        dummy.position.set(x, y, z);
                        dummy.rotation.set(noiseHash(i + 3, j + 7) * 3.1,
                                          noiseHash(i + 17, j + 23) * 6.283,
                                          noiseHash(i + 29, j + 31) * 3.1);
                        dummy.scale.set(sc * (0.8 + noiseHash(i + 41, j + 5) * 0.7),
                                        sc * (0.55 + noiseHash(i + 43, j + 9) * 0.6),
                                        sc * (0.8 + noiseHash(i + 47, j + 13) * 0.7));
                        dummy.updateMatrix();
                        T3.rock.setMatrixAt(n, dummy.matrix);
                        var gk = noiseHash(i * 13 + 3, j * 17 + 7);
                        T3.rock.setColorAt(n, _col.setRGB(0.44 + gk * 0.26, 0.41 + gk * 0.24, 0.36 + gk * 0.22));
                        n++;
                    }
                }
                rockN = n;
                T3.rock.count = n;
                T3.rock.instanceMatrix.needsUpdate = true;
                if (T3.rock.instanceColor) T3.rock.instanceColor.needsUpdate = true;
                T3.rock.visible = n > 0;
            }

            /* ==================== 城区街区：人行道 / 路灯 / 庭院 ====================
               沿城镇街道两侧铺硬化人行道（草不长在上面），街边立挑臂路灯，
               楼房门前补门阶与前院绿篱，让房区成为完整的社区而不是散落的盒子。 */
            var TOWN_WALK_MAX = 1500, TOWN_POLE_MAX = 420, TOWN_YARD_MAX = 640;
            var townBX = 1e9, townBZ = 1e9;
            var yardBlocks = [];                    /* 绿篱等庭院障碍（供碰撞检测） */
            /* 柏油路是按 13m 路格绘制的，路缘最远可到中线 13.9m 外，
               所以人行道从 16.4m 起铺，保证既贴着路、又不压在路面上 */
            var SW_OFF = 16.4, LAMP_OFF = 15.2;
            function townBlocked(px, pz, margin) {
                for (var i = 0; i < buildings.length; i++) {
                    var b = buildings[i];
                    var bdx = px - b.x, bdz = pz - b.z;
                    if (bdx * bdx + bdz * bdz > 3600) continue;
                    var e = b.rot || 0;
                    var c = Math.cos(e), s = Math.sin(e);
                    var lx = bdx * c - bdz * s;
                    var lz = bdx * s + bdz * c;
                    if (Math.abs(lx) < b.w * 0.5 + margin && Math.abs(lz) < b.d * 0.5 + margin) return true;
                }
                return false;
            }
            function rebuildTown() {
                if (!T3.walk) return;
                var bx = Math.round(camX / 40) * 40, bz = Math.round(camZ / 40) * 40;
                if (bx === townBX && bz === townBZ) return;
                townBX = bx; townBZ = bz;
                var dummy = _covDummy || (_covDummy = new THREE.Object3D());
                var R = 150, R2 = R * R;
                var nW = 0, nP = 0, nY = 0;
                var d4 = 4;
                yardBlocks.length = 0;

                function flatOK(px, pz, maxSlope) {
                    var tt = getTerrainType(px, pz);
                    if (tt === 'water' || tt === 'asphalt' || tt === 'snow') return false;
                    var slx = getTerrainHeight(px + d4, pz) - getTerrainHeight(px - d4, pz);
                    var slz = getTerrainHeight(px, pz + d4) - getTerrainHeight(px, pz - d4);
                    if (Math.sqrt(slx * slx + slz * slz) / (2 * d4) > maxSlope) return false;
                    return true;
                }
                /* 取板子四角的最低地面高度，让铺装贴地而不是悬空 */
                function slabMinY(cx, cz, yaw, hw, hl) {
                    var c = Math.cos(yaw), s = Math.sin(yaw);
                    var m = 1e9;
                    for (var q = 0; q < 4; q++) {
                        var lx = (q & 1) ? hw : -hw;
                        var lz = (q & 2) ? hl : -hl;
                        var h = getTerrainHeight(cx + lx * c + lz * s, cz - lx * s + lz * c);
                        if (h < m) m = h;
                    }
                    return m;
                }

                /* ---------- 沿街人行道 + 路灯 ---------- */
                for (var si = 0; si < roadStreets.length && nW < TOWN_WALK_MAX; si++) {
                    var st = roadStreets[si];
                    var sdx = st.bx - st.ax, sdz = st.bz - st.az;
                    var sLen = Math.sqrt(sdx * sdx + sdz * sdz);
                    if (sLen < 1) continue;
                    /* 粗筛：只处理相机附近的街道段 */
                    var mdx = wrapDelta((st.ax + st.bx) * 0.5 - camX);
                    var mdz = wrapDelta((st.az + st.bz) * 0.5 - camZ);
                    var reach = sLen * 0.5 + R + 24;
                    if (mdx * mdx + mdz * mdz > reach * reach) continue;
                    var ux = sdx / sLen, uz = sdz / sLen;
                    var nx = -uz, nz = ux;
                    var yaw = Math.atan2(ux, uz);
                    var STEP = 7;
                    var nSeg = Math.floor(sLen / STEP);
                    for (var k = 0; k <= nSeg && nW < TOWN_WALK_MAX; k++) {
                        var t01 = k * STEP / sLen;
                        if (t01 > 1) t01 = 1;
                        var sx = st.ax + sdx * t01, sz = st.az + sdz * t01;
                        for (var side = -1; side <= 1 && nW < TOWN_WALK_MAX; side += 2) {
                            var dxw = wrapDelta(sx + nx * side * SW_OFF - camX);
                            var dzw = wrapDelta(sz + nz * side * SW_OFF - camZ);
                            if (dxw * dxw + dzw * dzw > R2) continue;
                            var px = camX + dxw, pz = camZ + dzw;
                            if (!flatOK(px, pz, 0.30)) continue;
                            if (townBlocked(px, pz, 2.4)) continue;
                            var gh = slabMinY(px, pz, yaw, 1.7, 3.5);
                            dummy.position.set(px, gh + 0.10, pz);
                            dummy.rotation.set(0, yaw, 0);
                            dummy.scale.set(3.4, 0.30, 7.0);
                            dummy.updateMatrix();
                            T3.walk.setMatrixAt(nW, dummy.matrix);
                            var wk = noiseHash(k * 7 + (side > 0 ? 3 : 19), si * 13 + 5);
                            T3.walk.setColorAt(nW, _col.setRGB(0.40 + wk * 0.12, 0.39 + wk * 0.12, 0.37 + wk * 0.11));
                            nW++;
                        }
                        /* 路灯：约每 63m 一根，两侧交替，灯头挑向路心 */
                        if (nP < TOWN_POLE_MAX && k % 9 === 0) {
                            var lside = (((k / 9) | 0) % 2) ? 1 : -1;
                            var ldxw = wrapDelta(sx + nx * lside * LAMP_OFF - camX);
                            var ldzw = wrapDelta(sz + nz * lside * LAMP_OFF - camZ);
                            if (ldxw * ldxw + ldzw * ldzw > R2) continue;
                            var lx = camX + ldxw, lz = camZ + ldzw;
                            if (flatOK(lx, lz, 0.34) && !townBlocked(lx, lz, 1.6)) {
                                var ly = getTerrainHeight(lx, lz);
                                dummy.position.set(lx, ly + 0.1, lz);
                                dummy.rotation.set(0, 0, 0);
                                dummy.scale.set(0.24, 7.2, 0.24);
                                dummy.updateMatrix();
                                T3.pole.setMatrixAt(nP, dummy.matrix);
                                T3.pole.setColorAt(nP, _col.setHex(0x3a4046));
                                dummy.position.set(lx - nx * lside * 1.1, ly + 7.1, lz - nz * lside * 1.1);
                                dummy.rotation.set(0, yaw, 0);
                                dummy.scale.set(1.6, 0.34, 0.62);
                                dummy.updateMatrix();
                                T3.head.setMatrixAt(nP, dummy.matrix);
                                var hk = noiseHash(k * 3 + 7, si * 5 + 11);
                                T3.head.setColorAt(nP, _col.setRGB(1.0, 0.93 - hk * 0.06, 0.76 - hk * 0.10));
                                nP++;
                            }
                        }
                    }
                }

                /* ---------- 楼房门前：门阶 + 前院绿篱（社区边界） ---------- */
                /* 点是否落在城镇硬化面上（车行道 / 人行道带 / 水面）：
                   绿篱与门阶绝不能摆上去，否则就像图1那样长在马路上 */
                function onTownPavement(x, z) {
                    var t0 = getTerrainType(x, z);
                    if (t0 === 'asphalt' || t0 === 'gravel' || t0 === 'water' || t0 === 'mud') return true;
                    if (roadStreets) {
                        for (var i = 0; i < roadStreets.length; i++) {
                            var s = roadStreets[i];
                            var qx = s.bx - s.ax, qz = s.bz - s.az;
                            var ql2 = qx * qx + qz * qz;
                            if (ql2 < 1) continue;
                            var tp = ((x - s.ax) * qx + (z - s.az) * qz) / ql2;
                            if (tp < 0) tp = 0; else if (tp > 1) tp = 1;
                            var ex = x - (s.ax + qx * tp), ez = z - (s.az + qz * tp);
                            if (ex * ex + ez * ez < 342) return true;   /* 18.5m 内 = 车道 + 人行道 */
                        }
                    }
                    return false;
                }
                for (var bi = 0; bi < buildings.length && nY < TOWN_YARD_MAX; bi++) {
                    var b = buildings[bi];
                    var bdx = wrapDelta(b.x - camX), bdz = wrapDelta(b.z - camZ);
                    var brr = Math.max(b.w, b.d) * 0.5 + 34;
                    if (bdx * bdx + bdz * bdz > (R + brr) * (R + brr)) continue;
                    var e = b.rot || 0;
                    var fwx = Math.sin(e), fwz = Math.cos(e);      /* 正面（朝街）方向 */
                    var sxx = Math.cos(e), szz = -Math.sin(e);      /* 正面内的横向 */
                    var dHalf = b.d * 0.5;

                    /* 门阶 / 车道：从大门向外接一步台阶 */
                    if (nW < TOWN_WALK_MAX) {
                        var gx = b.x + fwx * (dHalf + 2.4), gz = b.z + fwz * (dHalf + 2.4);
                        var gdx = wrapDelta(gx - camX), gdz = wrapDelta(gz - camZ);
                        if (gdx * gdx + gdz * gdz < (R + brr) * (R + brr) && flatOK(gx, gz, 0.26) &&
                            !onTownPavement(gx, gz)) {
                            var ghW = Math.min(b.w * 0.78, 11) * 0.5;
                            var gy = slabMinY(gx, gz, e, ghW, 2.6);
                            dummy.position.set(gx, gy + 0.09, gz);
                            dummy.rotation.set(0, e, 0);
                            dummy.scale.set(ghW * 2, 0.24, 5.2);
                            dummy.updateMatrix();
                            T3.walk.setMatrixAt(nW, dummy.matrix);
                            var gk = noiseHash(bi * 11 + 3, 7);
                            T3.walk.setColorAt(nW, _col.setRGB(0.45 + gk * 0.13, 0.44 + gk * 0.13, 0.42 + gk * 0.11));
                            nW++;
                        }
                    }

                    /* 前院绿篱：贴着宅基地前缘两段，中间留出大门 / 车道口 */
                    var hz = dHalf + 1.6;
                    for (var hs = -1; hs <= 1 && nY < TOWN_YARD_MAX; hs += 2) {
                        var hx = b.x + fwx * hz + sxx * (b.w * 0.5 + 1.5) * hs;
                        var hzz = b.z + fwz * hz + szz * (b.w * 0.5 + 1.5) * hs;
                        var hdx = wrapDelta(hx - camX), hdz = wrapDelta(hzz - camZ);
                        if (hdx * hdx + hdz * hdz > (R + brr) * (R + brr)) continue;
                        if (!flatOK(hx, hzz, 0.3)) continue;
                        if (onTownPavement(hx, hzz)) continue;      /* 不压车行道/人行道 */
                        var hy = slabMinY(hx, hzz, e, 3.25, 0.3);
                        dummy.position.set(hx, hy + 0.4, hzz);
                        dummy.rotation.set(0, e, 0);
                        dummy.scale.set(6.5, 0.82, 0.55);
                        dummy.updateMatrix();
                        T3.hedge.setMatrixAt(nY, dummy.matrix);
                        var gk2 = noiseHash(bi * 5 + hs + 2, 13);
                        T3.hedge.setColorAt(nY, _col.setRGB(0.14 + gk2 * 0.10, 0.30 + gk2 * 0.16, 0.12 + gk2 * 0.08));
                        yardBlocks.push({ x: hx, z: hzz, rot: e, w: 6.5, d: 0.55 });
                        nY++;
                    }
                }

                T3.walk.count = nW;
                T3.walk.instanceMatrix.needsUpdate = true;
                if (T3.walk.instanceColor) T3.walk.instanceColor.needsUpdate = true;
                T3.walk.visible = nW > 0;
                T3.pole.count = nP;
                T3.pole.instanceMatrix.needsUpdate = true;
                if (T3.pole.instanceColor) T3.pole.instanceColor.needsUpdate = true;
                T3.pole.visible = nP > 0;
                T3.head.count = nP;
                T3.head.instanceMatrix.needsUpdate = true;
                if (T3.head.instanceColor) T3.head.instanceColor.needsUpdate = true;
                T3.head.visible = nP > 0;
                T3.hedge.count = nY;
                T3.hedge.instanceMatrix.needsUpdate = true;
                if (T3.hedge.instanceColor) T3.hedge.instanceColor.needsUpdate = true;
                T3.hedge.visible = nY > 0;
            }

            /* ============================================================
             *  高速护栏渲染：按相机邻近填充横梁 + 立柱实例。
             *  段数据 guardSegs / 空间哈希 railGridMap 由路网生成时算好，
             *  撞断的段（broken）直接跳过 —— 缺口就是撞出来的。
             * ============================================================ */
            var railBX = 1e18, railBZ = 1e18, railStamp = 0;
            function rebuildGuardrails() {
                if (!T3.railBeam || !guardSegs.length || !railGridMap) return;
                var bx = Math.round(camX / 48) * 48, bz = Math.round(camZ / 48) * 48;
                if (bx === railBX && bz === railBZ) return;
                railBX = bx; railBZ = bz;
                railStamp++;                                  /* 每次重建自增，给段做去重标记 */
                var dummy = _covDummy || (_covDummy = new THREE.Object3D());
                var steel = _col || (_col = new THREE.Color());
                var R = 178, R2 = R * R;
                var nB = 0, nP = 0;
                var gcx = Math.floor(camX / RAIL_CELL), gcz = Math.floor(camZ / RAIL_CELL);
                var span = Math.ceil(R / RAIL_CELL) + 1;
                for (var gz = gcz - span; gz <= gcz + span; gz++) {
                    for (var gx = gcx - span; gx <= gcx + span; gx++) {
                        var arr = railGridMap[gx + '|' + gz];
                        if (!arr) continue;
                        for (var ai = 0; ai < arr.length; ai++) {
                            var sg = guardSegs[arr[ai]];
                            if (!sg || sg.broken || sg._v === railStamp) continue;
                            sg._v = railStamp;                /* 同段可能占多个格，去重 */
                            var mx = (sg.x1 + sg.x2) * 0.5, mz = (sg.z1 + sg.z2) * 0.5;
                            var ddx = wrapDelta(mx - camX), ddz = wrapDelta(mz - camZ);
                            if (ddx * ddx + ddz * ddz > R2) continue;
                            var sdx = sg.x2 - sg.x1, sdz = sg.z2 - sg.z1;
                            var sLen = Math.sqrt(sdx * sdx + sdz * sdz) || 1;
                            var yaw = Math.atan2(sdx, sdz);
                            if (nB < RAIL_MAX) {
                                /* 横梁：路面以上 0.74~1.26m 的镀锌钢板 */
                                dummy.position.set(mx, getTerrainHeight(mx, mz) + 1.0, mz);
                                dummy.rotation.set(0, yaw, 0);
                                dummy.scale.set(0.15, 0.52, sLen + 0.14);
                                dummy.updateMatrix();
                                T3.railBeam.setMatrixAt(nB, dummy.matrix);
                                var vk = (Math.abs((sg.x1 * 13 + sg.z1 * 7) | 0) & 15) / 15;
                                steel.setRGB(0.72 + vk * 0.12, 0.74 + vk * 0.11, 0.76 + vk * 0.1);
                                T3.railBeam.setColorAt(nB, steel);
                                nB++;
                            }
                            if (nP < RAIL_MAX) {
                                /* 立柱：挂在段起点，被撞段连柱一起消失 */
                                dummy.position.set(sg.x1, getTerrainHeight(sg.x1, sg.z1) + 0.52, sg.z1);
                                dummy.rotation.set(0, 0, 0);
                                dummy.scale.set(0.17, 1.04, 0.17);
                                dummy.updateMatrix();
                                T3.railPost.setMatrixAt(nP, dummy.matrix);
                                steel.setRGB(0.5, 0.52, 0.55);
                                T3.railPost.setColorAt(nP, steel);
                                nP++;
                            }
                        }
                    }
                }
                T3.railBeam.count = nB;
                T3.railBeam.instanceMatrix.needsUpdate = true;
                if (T3.railBeam.instanceColor) T3.railBeam.instanceColor.needsUpdate = true;
                T3.railBeam.visible = nB > 0;
                T3.railPost.count = nP;
                T3.railPost.instanceMatrix.needsUpdate = true;
                if (T3.railPost.instanceColor) T3.railPost.instanceColor.needsUpdate = true;
                T3.railPost.visible = nP > 0;
            }

            /* ============================================================
             *  行人：在城镇街道两侧的人行道上来回走。
             *  实例化三件套（身体 / 头 / 双腿），每帧只更新矩阵与计数，
             *  离相机 165m 外的不画；水面位置直接跳过。
             * ============================================================ */
            var PED_MAX = 200, peds = null;
            function initPeds() {
                if (peds || !roadStreets.length) return;
                var SHIRTS = ['#e0523c', '#3b7dd8', '#2f9e5f', '#e0a12c',
                              '#8a4fc4', '#d8d8de', '#2b2f36', '#d86fa0'];
                var PANTS = ['#2b3038', '#3a4452', '#54483a', '#1f2937'];
                var SKINS = ['#e8b98a', '#d9a06b', '#c98a5a', '#f0c9a0'];
                peds = [];
                var tries = 0;
                while (peds.length < PED_MAX && tries < PED_MAX * 30) {
                    tries++;
                    var si = (Math.random() * roadStreets.length) | 0;
                    var st = roadStreets[si];
                    if (!st) continue;
                    var sdx = st.bx - st.ax, sdz = st.bz - st.az;
                    var sLen = Math.sqrt(sdx * sdx + sdz * sdz);
                    if (sLen < 70) continue;                  /* 太短的街不放人 */
                    peds.push({
                        si: si, t: 0.06 + Math.random() * 0.88,
                        dir: Math.random() < 0.5 ? -1 : 1,
                        speed: 1.0 + Math.random() * 1.1,
                        side: Math.random() < 0.5 ? -1 : 1,
                        ph: Math.random() * 6.28,
                        ux: sdx / sLen, uz: sdz / sLen, len: sLen,
                        shirt: SHIRTS[(Math.random() * SHIRTS.length) | 0],
                        pants: PANTS[(Math.random() * PANTS.length) | 0],
                        skin: SKINS[(Math.random() * SKINS.length) | 0]
                    });
                }
                function pedGeo(g) {
                    var p = g.attributes.position;
                    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
                    return g;
                }
                var pmat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
                var n = peds.length;
                T3.pedBody = new THREE.InstancedMesh(pedGeo(new THREE.CylinderGeometry(0.15, 0.22, 0.7, 6)), pmat, n);
                T3.pedHead = new THREE.InstancedMesh(pedGeo(new THREE.SphereGeometry(0.145, 6, 5)), pmat, n);
                var legGeo = pedGeo(new THREE.BoxGeometry(0.14, 0.56, 0.16));
                legGeo.translate(0, -0.28, 0);               /* 原点挪到髋部，摆腿绕这里转 */
                T3.pedLeg = new THREE.InstancedMesh(legGeo, pmat, n * 2);
                var meshes = [T3.pedBody, T3.pedHead, T3.pedLeg];
                for (var mi = 0; mi < meshes.length; mi++) {
                    meshes[mi].instanceColor = new THREE.InstancedBufferAttribute(
                        new Float32Array(meshes[mi].count * 3).fill(1), 3);
                    meshes[mi].frustumCulled = false;
                    meshes[mi].count = 0;
                    threeScene.add(meshes[mi]);
                }
            }
            function updatePedestrians(dt, time) {
                initPeds();
                if (!peds || !T3.pedBody) return;
                var dummy = _covDummy || (_covDummy = new THREE.Object3D());
                var col = _col || (_col = new THREE.Color());
                var stp = dt > 0 ? (dt > 0.1 ? 0.1 : dt) : 0.016;
                var R2 = 165 * 165;
                var n = 0, nl = 0;
                for (var i = 0; i < peds.length; i++) {
                    var pd = peds[i];
                    var st = roadStreets[pd.si];
                    if (!st) continue;
                    pd.t += pd.dir * pd.speed * stp / pd.len;         /* 沿街推进，端点折返 */
                    if (pd.t > 0.97) { pd.t = 0.97; pd.dir = -1; }
                    else if (pd.t < 0.03) { pd.t = 0.03; pd.dir = 1; }
                    var wx = st.ax + (st.bx - st.ax) * pd.t + (-pd.uz) * pd.side * SW_OFF;
                    var wz = st.az + (st.bz - st.az) * pd.t + (pd.ux) * pd.side * SW_OFF;
                    var ddx = wrapDelta(wx - camX), ddz = wrapDelta(wz - camZ);
                    if (ddx * ddx + ddz * ddz > R2) continue;
                    if (getTerrainType(wx, wz) === 'water') continue;
                    var gy = getTerrainHeight(wx, wz) + 0.24;         /* 人行道板面高度 */
                    var face = Math.atan2(pd.ux * pd.dir, pd.uz * pd.dir);
                    var stride = time * pd.speed * 3.1 + pd.ph;
                    var swA = Math.sin(stride) * 0.6;
                    var bob = Math.abs(Math.cos(stride)) * 0.035;
                    /* 身体 */
                    dummy.position.set(wx, gy + 0.98 + bob, wz);
                    dummy.rotation.set(0, face, 0, 'YXZ');
                    dummy.scale.set(1, 1, 1);
                    dummy.updateMatrix();
                    T3.pedBody.setMatrixAt(n, dummy.matrix);
                    T3.pedBody.setColorAt(n, col.set(pd.shirt));
                    /* 头 */
                    dummy.position.set(wx, gy + 1.5 + bob, wz);
                    dummy.updateMatrix();
                    T3.pedHead.setMatrixAt(n, dummy.matrix);
                    T3.pedHead.setColorAt(n, col.set(pd.skin));
                    /* 双腿：绕髋前后摆，形成走路姿态 */
                    var latx = Math.cos(face) * 0.09, latz = -Math.sin(face) * 0.09;
                    for (var sgn = -1; sgn <= 1; sgn += 2) {
                        dummy.position.set(wx + latx * sgn, gy + 0.62 + bob, wz + latz * sgn);
                        dummy.rotation.set(swA * sgn, face, 0, 'YXZ');
                        dummy.updateMatrix();
                        T3.pedLeg.setMatrixAt(nl, dummy.matrix);
                        T3.pedLeg.setColorAt(nl, col.set(pd.pants));
                        nl++;
                    }
                    n++;
                }
                T3.pedBody.count = n; T3.pedHead.count = n; T3.pedLeg.count = nl;
                T3.pedBody.instanceMatrix.needsUpdate = true;
                T3.pedHead.instanceMatrix.needsUpdate = true;
                T3.pedLeg.instanceMatrix.needsUpdate = true;
                if (T3.pedBody.instanceColor) T3.pedBody.instanceColor.needsUpdate = true;
                if (T3.pedHead.instanceColor) T3.pedHead.instanceColor.needsUpdate = true;
                if (T3.pedLeg.instanceColor) T3.pedLeg.instanceColor.needsUpdate = true;
                T3.pedBody.visible = n > 0;
                T3.pedHead.visible = n > 0;
                T3.pedLeg.visible = n > 0;
            }

            /* ============================================================
             *  山地巨石：给 mountain/hill/plateau 群系加巨石点缀（各群系
             *  要有各群系的特征，大山也有巨石），按相机邻近实例化重建。
             * ============================================================ */
            var ROCK_MAX = 420, rockBX = 1e18, rockBZ = 1e18;
            function rebuildRocks() {
                if (!T3.rock) return;
                var bx = Math.round(camX / 44) * 44, bz = Math.round(camZ / 44) * 44;
                if (bx === rockBX && bz === rockBZ) return;
                rockBX = bx; rockBZ = bz;
                var dummy = _covDummy || (_covDummy = new THREE.Object3D());
                var col = _col || (_col = new THREE.Color());
                var R = 150, R2 = R * R, n = 0, step = 7;
                var i0 = Math.floor((camX - R) / step), i1 = Math.ceil((camX + R) / step);
                var j0 = Math.floor((camZ - R) / step), j1 = Math.ceil((camZ + R) / step);
                for (var j = j0; j <= j1 && n < ROCK_MAX; j++) {
                    for (var i = i0; i <= i1 && n < ROCK_MAX; i++) {
                        var rx = i * step + (noiseHash(i * 7 + 3, j * 11 + 5) - 0.5) * step * 1.6;
                        var rz = j * step + (noiseHash(i * 5 + 9, j * 2 + 1) - 0.5) * step * 1.6;
                        var dx = rx - camX, dz = rz - camZ;
                        if (dx * dx + dz * dz > R2) continue;
                        var tt = getTerrainType(rx, rz);
                        var nk = noiseHash(i * 13, j * 17);
                        if (tt === 'mountain') { if (nk <= 0.30) continue; }
                        else if (tt === 'hill') { if (nk <= 0.86) continue; }     /* 丘陵少量点缀 */
                        else if (tt === 'plateau') { if (nk <= 0.93) continue; }  /* 高原更稀疏 */
                        else continue;                                            /* 路面/水面/林地不放 */
                        var hs = 1.1 + noiseHash(i * 3 + 7, j * 5 + 13) * 3.4;   /* 1.1~4.5m */
                        var gy = getTerrainHeight(rx, rz);
                        dummy.position.set(rx, gy + hs * 0.16, rz);
                        dummy.rotation.set(noiseHash(i, j) * 0.7 - 0.35,
                                           noiseHash(i + 4, j + 9) * 6.28,
                                           noiseHash(i + 2, j + 3) * 0.7 - 0.35);
                        dummy.scale.set(hs * (0.8 + noiseHash(i + 11, j) * 0.7),
                                        hs * (0.55 + noiseHash(i, j + 7) * 0.5),
                                        hs * (0.8 + noiseHash(i + 6, j + 4) * 0.7));
                        dummy.updateMatrix();
                        T3.rock.setMatrixAt(n, dummy.matrix);
                        var rk = noiseHash(i * 19 + 1, j * 23 + 2);
                        col.setRGB(0.42 + rk * 0.20, 0.40 + rk * 0.18, 0.37 + rk * 0.16);
                        T3.rock.setColorAt(n, col);
                        n++;
                    }
                }
                T3.rock.count = n;
                T3.rock.instanceMatrix.needsUpdate = true;
                if (T3.rock.instanceColor) T3.rock.instanceColor.needsUpdate = true;
                T3.rock.visible = n > 0;
            }

            function updateCover(dt) {
                if (!T3.grass || !coverN || !coverX) return;
                var st = dt > 0 ? (dt > 0.1 ? 0.1 : dt) : 0.016;
                var px = player.x, pz = player.z;
                var dR2 = 2.6 * 2.6;
                var dummy = _covDummy;
                var changed = false;
                for (var i = 0; i < coverN; i++) {
                    var dx = wrapDelta(coverX[i] - px), dz = wrapDelta(coverZ[i] - pz);
                    var d2 = dx * dx + dz * dz;
                    var f = coverFlat[i], nf = f;
                    var ox = coverOx[i], oz = coverOz[i];
                    if (d2 < dR2) {
                        nf = 1;                                   /* 被车压倒 */
                        var d = Math.sqrt(d2) || 1;
                        var push = st * 3.0;                      /* 同时向两侧分开 */
                        ox += dx / d * push; oz += dz / d * push;
                        var om = Math.sqrt(ox * ox + oz * oz);
                        if (om > 1.0) { ox *= 1.0 / om; oz *= 1.0 / om; }
                    } else {
                        /* 持久草径不回弹；普通被压草慢慢恢复 */
                        if (f > 0 && !coverPerm[i]) { nf = f - st * 0.32; if (nf < 0) nf = 0; }
                        if ((ox !== 0 || oz !== 0) && !coverPerm[i]) {
                            var dk = st * 0.75;
                            ox = ox > dk ? ox - dk : (ox < -dk ? ox + dk : 0);
                            oz = oz > dk ? oz - dk : (oz < -dk ? oz + dk : 0);
                        }
                    }
                    if (nf === f && ox === coverOx[i] && oz === coverOz[i]) continue;
                    coverFlat[i] = nf; coverOx[i] = ox; coverOz[i] = oz;
                    changed = true;
                    var k = nf * 0.88;
                    dummy.position.set(coverX[i] + ox, coverY[i] - nf * 0.05, coverZ[i] + oz);
                    dummy.rotation.set(nf * 0.95 + coverTx[i], coverRot[i], coverTz[i]);
                    dummy.scale.set(coverSc[i * 3] * (1 + nf * 0.55),
                                    coverSc[i * 3 + 1] * (1 - k),
                                    coverSc[i * 3 + 2] * (1 + nf * 0.55));
                    dummy.updateMatrix();
                    T3.grass.setMatrixAt(i, dummy.matrix);
                }
                if (changed) T3.grass.instanceMatrix.needsUpdate = true;
            }

            function updateThree(dt, colors) {
                updateRankPillars();
                if (treesFalling.length) {
                    var _fd = (dt > 0 ? dt : 0.016) * 2.4;
                    for (var fi = treesFalling.length - 1; fi >= 0; fi--) {
                        var _ft = treesFalling[fi];
                        _ft.fallT = (_ft.fallT || 0) + _fd;
                        if (_ft.fallT >= 1) { _ft.fallT = 1; treesFalling.splice(fi, 1); }
                    }
                    treeBX = -999999;
                }
                threeCamera.position.set(camX, camY, camZ);
                if (T3.player) {
                    if (camView === 0) {
                        var _cdx = T3.player.position.x - camX, _cdz = T3.player.position.z - camZ;
                        var _chd = Math.sqrt(_cdx * _cdx + _cdz * _cdz) || 9;
                        threeCamera.lookAt(T3.player.position.x, camY - _chd * 0.21, T3.player.position.z);
                    } else {
                        var _fw = 60;
                        var _lx = camX + Math.sin(player.angle) * _fw;
                        var _lz = camZ + Math.cos(player.angle) * _fw;
                        var _ly = camY - (camView === 1 ? 4.2 : 2.6);
                        threeCamera.lookAt(_lx, _ly, _lz);
                    }
                    threeCamera.rotation.x += frameShakeY * 0.0009;
                    threeCamera.rotation.z += frameShakeX * 0.0009;
                    T3.player.visible = (camView !== 2);
                } else {
                    threeCamera.rotation.set(
                        frameShakeY * 0.0009,
                        player.angle + Math.PI,
                        frameShakeX * 0.0009
                    );
                }
                threeCamera.updateMatrixWorld();

                var si = colors.sunIntensity;
                /* 光照总量压到真实曝光范围：此前白天三灯叠加超过 2.5 倍，
                   地表/车漆/墙面全部过曝成苍白白色，细节被冲掉 */
                T3.amb.intensity = 0.17 + 0.19 * si;
                T3.hemi.intensity = 0.24 + 0.28 * si;
                T3.dir.intensity = 0.34 + 0.66 * si;
                T3.dir.color.set(colors.sunColor);
                T3.dir.position.set(camX + sunDir.x * 400, camY + sunDir.y * 400 + 120, camZ + sunDir.z * 400);
                T3.dir.target.position.set(camX, 0, camZ);
                T3.dir.target.updateMatrixWorld();
                var fc = parseRGB(colors.skyBot);
                threeScene.fog.color.setRGB(fc[0] / 255, fc[1] / 255, fc[2] / 255);
                if (elimIntro.active) {
                    /* 开局俯冲动画：高空拉远雾效，随俯冲渐回，避免高空白茫茫与结束时突变 */
                    var iuf = Math.min(1, Math.max(0, (elimIntro.t - ELIM_MAP_T * 0.4) / (ELIM_MAP_T + ELIM_DIVE_T * 0.9)));
                    var iue = iuf * iuf * (3 - 2 * iuf);
                    var fogNearN = Math.max(240, Math.min(430, VIEW_DIST * 0.36));
                    threeScene.fog.near = 3000 + (fogNearN - 3000) * iue;
                    threeScene.fog.far = 15000 + (VIEW_DIST * 0.98 - 15000) * iue;
                } else {
                    threeScene.fog.near = Math.max(240, Math.min(430, VIEW_DIST * 0.36));
                    threeScene.fog.far = VIEW_DIST * 0.98;
                }

                T3.skyTick++;
                if (T3.skyTick % 10 === 0 || T3.skyTick < 3) drawSkyCanvas(colors);
                T3.sky.position.set(camX, 0, camZ);

                rebuildTerrain();
                animateWater(performance.now());
                rebuildTrees();
                rebuildRocks();
                rebuildCover();
                rebuildRocks();
                rebuildTown();
                rebuildGuardrails();
                updatePedestrians(dt, time);
                recordGrassTrail();
                updateCover(dt);
                applyLeafWind(performance.now() * 0.001);

                if (T3.player) {
                    var cfg = player.carConfig || CAR_PACKS[0];
                    var pKey = cfg.name + '|' + (player.customColor || cfg.color || '') + '|' + (SET.plate || '');
                    if (T3.player.userData.cfg !== cfg || T3.player.userData.pKey !== pKey) {
                        threeScene.remove(T3.player);
                        T3.player = buildCarObject(cfg, player.customColor || cfg.color, SET.plate, true);
                        T3.player.userData.cfg = cfg;
                        T3.player.userData.pKey = pKey;
                        threeScene.add(T3.player);
                    }
                    T3.player.position.set(player.x, player.y, player.z);
                    if (T3.pshadow) {
                        var _shOn = SET.shadow !== 0 && player.alive;
                        T3.pshadow.visible = !!_shOn;
                        if (_shOn) {
                            T3.pshadow.position.set(player.x, player.y + 0.03, player.z);
                            T3.pshadow.rotation.y = player.angle;
                            var _shM = T3.pshadow.material;
                            _shM.opacity = SET.shadow >= 2 ? 0.62 : 0.4;
                            var _shS = SET.shadow >= 2 ? 1 : 0.82;
                            if (_shM._s !== _shS) { _shM._s = _shS; T3.pshadow.scale.set(_shS, 1, _shS); }
                        }
                    }
                    T3.player.rotation.set(0, player.angle, 0);
                    var _pud = T3.player.userData;
                    if (_pud.body) {
                        _pud.body.rotation.set(-(player.pitchAngle || 0), 0, player.rollAngle || 0);
                    }
                    if (_pud.wheels && player.wheelOff) {
                        for (var wci = 0; wci < 4 && wci < _pud.wheels.length; wci++) {
                            _pud.wheels[wci].position.y = _pud.wheelY0 + player.wheelOff[wci];
                        }
                    }
                    T3.player.visible = player.alive && camView !== 2;
                }

                for (var i = 0; i < opponents.length; i++) {
                    var o = opponents[i], m = T3.opps[i];
                    var oCfg = o.carConfig || CAR_PACKS[0];
                    if (!m || m.userData.cfg !== oCfg) {
                        if (m) { threeScene.remove(m); }
                        m = buildCarObject(oCfg, o.color || '#cccccc');
                        m.userData.cfg = oCfg;
                        m.visible = false;
                        threeScene.add(m);
                        T3.opps[i] = m;
                    }
                    if (!o.alive || o.inH2H) { m.visible = false; continue; }
                    var dx = wrapDelta(o.x - camX), dz = wrapDelta(o.z - camZ);
                    var d2 = dx * dx + dz * dz;
                    if (d2 > 1500 * 1500) { m.visible = false; continue; }
                    m.visible = true;
                    m.position.set(camX + dx, o.y, camZ + dz);
                    m.rotation.set(0, o.angle, 0);
                }
                for (var oi2 = opponents.length; oi2 < T3.opps.length; oi2++) T3.opps[oi2].visible = false;

                var ri = 0;
                remotePlayers.forEach(function(rp) {
                    while (T3.remotes.length <= ri) {
                        var nm = buildCarObject(CAR_PACKS[0], '#66ddff');
                        nm.visible = false; threeScene.add(nm); T3.remotes.push(nm);
                    }
                    var mm = T3.remotes[ri]; ri++;
                    var rcfg = rp.carConfig || CAR_PACKS[0];
                    var rkey = rcfg.name + '|' + (rp.color || '') + '|' + (rp.plate || '') + '|' + rp.level;
                    if (mm.userData.rkey !== rkey) {
                        threeScene.remove(mm);
                        mm = buildCarObject(rcfg, rp.color || '#66ddff', rp.plate, true);
                        mm.visible = false; threeScene.add(mm);
                        mm.userData.rkey = rkey;
                        T3.remotes[ri - 1] = mm;
                    }
                    if (!rp.alive) { mm.visible = false; return; }
                    var rdx = wrapDelta(rp.x - camX), rdz = wrapDelta(rp.z - camZ);
                    if (rdx * rdx + rdz * rdz > 1500 * 1500) { mm.visible = false; return; }
                    mm.visible = true;
                    mm.position.set(camX + rdx, rp.y, camZ + rdz);
                    mm.rotation.set(0, rp.angle || 0, 0);
                });
                for (var z = ri; z < T3.remotes.length; z++) T3.remotes[z].visible = false;

                for (var d = 0; d < drops.length; d++) {
                    var dr = drops[d];
                    var dmesh = T3.drops[d];
                    if (!dmesh) {
                        dmesh = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.4, 2.4),
                            new THREE.MeshPhongMaterial({ color: 0xffcc33, emissive: 0x553300, shininess: 80 }));
                        dmesh.visible = false;
                        threeScene.add(dmesh);
                        T3.drops[d] = dmesh;
                    }
                    if (dr.collected) { dmesh.visible = false; continue; }
                    var ddx = wrapDelta(dr.x - camX), ddz = wrapDelta(dr.z - camZ);
                    if (ddx * ddx + ddz * ddz > 1400 * 1400) { dmesh.visible = false; continue; }
                    dmesh.visible = true;
                    dmesh.position.set(camX + ddx, dr.y + 1.6 + Math.sin(time * 2 + d) * 0.4, camZ + ddz);
                    dmesh.rotation.y = time * 1.4;
                }
                for (var d2b = drops.length; d2b < T3.drops.length; d2b++) T3.drops[d2b].visible = false;

                for (var b2 = 0; b2 < billboards.length; b2++) {
                    var bb = billboards[b2];
                    var meshB = T3.boards[b2 * 2];
                    if (!meshB) continue;
                    var bdx2 = wrapDelta(bb.x - camX), bdz2 = wrapDelta(bb.z - camZ);
                    var far = (bdx2 * bdx2 + bdz2 * bdz2) > 1500 * 1500;
                    meshB.visible = !far;
                    T3.boards[b2 * 2 + 1].visible = !far;
                    if (far) continue;
                    meshB.position.set(camX + bdx2, bb.y + bb.h * 0.75, camZ + bdz2);
                    meshB.lookAt(camX, meshB.position.y, camZ);
                    T3.boards[b2 * 2 + 1].position.set(camX + bdx2, bb.y + bb.h * 0.75, camZ + bdz2);
                }

                for (var k2 = 0; k2 < T3.blds.length; k2 += 2) {
                    var bm2 = T3.blds[k2];
                    var bdx3 = wrapDelta(bm2.position.x - camX), bdz3 = wrapDelta(bm2.position.z - camZ);
                    var vis = (bdx3 * bdx3 + bdz3 * bdz3) < 1500 * 1500;
                    bm2.visible = vis;
                    T3.blds[k2 + 1].visible = vis;
                }

                if (gameMode === 'eliminator' && zone.active) {
                    var zcx = camX + wrapDelta(zone.cx - camX);
                    var zcz = camZ + wrapDelta(zone.cz - camZ);
                    var zy = groundH(zcx, zcz);
                    T3.zoneRing.visible = true;
                    T3.zoneRing.position.set(zcx, zy + 1.2, zcz);
                    T3.zoneRing.scale.set(zone.radius, 1, zone.radius);
                    T3.zoneWall.visible = true;
                    /* 毒圈光墙：紫色且直冲云霄（约1200 米高） */
                    T3.zoneWall.position.set(zcx, zy + 600, zcz);
                    T3.zoneWall.scale.set(zone.radius, 1200, zone.radius);
                    var shrink = zone.radius > zone.targetRadius;
                    T3.zoneWall.material.opacity = shrink ? 0.34 : 0.2;
                    T3.zoneNext.visible = (zone.targetRadius < zone.radius * 0.999);
                    if (T3.zoneNext.visible) {
                        T3.zoneNext.position.set(zcx, zy + 1.6, zcz);
                        T3.zoneNext.scale.set(zone.targetRadius, 1, zone.targetRadius);
                    }
                } else {
                    T3.zoneRing.visible = false;
                    T3.zoneWall.visible = false;
                    T3.zoneNext.visible = false;
                }

                if (T3.cpRings) {
                    var showCp = h2h.active && h2h.cps && h2h.cps.length;
                    for (var ci4 = 0; ci4 < T3.cpRings.length; ci4++) {
                        var cr4 = T3.cpRings[ci4];
                        var cp4 = showCp ? h2h.cps[ci4] : null;
                        if (!cp4) { cr4.visible = false; continue; }
                        cr4.visible = true;
                        var cy4 = groundH(cp4.x, cp4.z) + 1.1;
                        cr4.position.set(cp4.x, cy4, cp4.z);
                        var isFin = (ci4 === h2h.cps.length - 1);
                        var isNext = (ci4 === h2h.pCp);
                        cr4.material.color.setHex(isFin ? 0xffffff : (isNext ? 0xffd257 : 0x3a86ff));
                        var sc4 = isNext ? 46 + Math.sin(performance.now() * 0.007) * 5 : 42;
                        cr4.scale.set(sc4, 1, sc4);
                    }
                }

                fixBadMaterialColors();
                softGLFrame();
                threeRenderer.render(threeScene, threeCamera);
            }

            var fhLoadEl = document.getElementById('fh-load');
            var FH_T0 = (window.performance && performance.now) ? performance.now() : Date.now();
            var fhStepLog = [];
            window.__loadSteps = fhStepLog;
            function fhNow() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

            /* ===== 统一进度引擎 =====
               下载（字节）→ 解压（分片）→ 生成世界（分块）→ 启动步骤（分段），
               所有阶段映射到同一条只增不减的百分比，每 200ms 连续刷新，
               任何阶段都不会让进度条停住不动。 */
            window.__fhGameTicker = 1;
            var FH_DLW = window.__fhBytes ? 0.66 : 0;   /* 分包版：下载占前 66%；单文件版没有下载阶段 */
            var FH_SB0 = FH_DLW + 0.17;                 /* 启动步骤起点 */
            var fhProg = { name: '解压地形数据', a: FH_DLW, b: FH_DLW + 0.09, frac: 0, e: 0 };
            var fhProgErr = false;
            var fhLastTxt = '';
            var fhPhaseT0 = fhNow();
            function fhSetPhase(name, a, b, frac, expectMs) {
                fhProg.name = name; fhProg.a = a; fhProg.b = b;
                if (frac !== undefined) fhProg.frac = frac;
                fhProg.e = expectMs || 0;
                fhPhaseT0 = fhNow();
            }
            function fhSetFrac(frac) { fhProg.frac = frac; }
            window.__fhSetPhase = fhSetPhase;
            window.__fhSetFrac = fhSetFrac;
            function fhRenderProgress() {
                try {
                    if (fhProgErr || !fhLoadEl || fhLoadEl.classList.contains('done')) return;
                    var p = 0, mb = '';
                    if (window.__fhBytes) {
                        var b = window.__fhBytes();
                        p = b[0] / Math.max(1, b[1]) * FH_DLW;
                        mb = ' ' + (b[0] / 1048576).toFixed(1) + ' / ' + (b[1] / 1048576).toFixed(1) + ' MB';
                    }
                    var f = fhProg.frac;
                    if (fhProg.name === '解压地形数据' && window.__fhUnzipP !== undefined) f = window.__fhUnzipP;
                    /* 启动步骤阶段：子进度静止时按预期耗时向上微爬，整数百分比变化才会写 DOM，
                       既保证进度条持续前进，又不会因频繁重光栅拖慢加载 */
                    if (fhProg.e > 0 && fhProg.a >= FH_SB0 - 1e-9) {
                        var cf = (fhNow() - fhPhaseT0) / fhProg.e;
                        if (cf > 0.97) cf = 0.97;
                        if (cf > f) f = cf;
                    }
                    if (f < 0) f = 0; else if (f > 1) f = 1;
                    var pp = fhProg.a + (fhProg.b - fhProg.a) * f;
                    if (pp > p) p = pp;
                    var pct = Math.round(p * 100);
                    if (pct > 100) pct = 100;
                    var txt = '正在加载游戏资源… ' + fhProg.name + mb + '（' + pct + '%）';
                    /* 文本没变就不写 DOM：每次 textContent 写入都会触发整页重光栅，
                       在软件渲染下一次就要 ~200ms，会和解压线程抢 CPU 把加载拖慢数倍 */
                    if (txt !== fhLastTxt) {
                        fhLastTxt = txt;
                        fhLoadEl.textContent = txt;
                    }
                } catch (e) {}
            }
            setInterval(fhRenderProgress, 200);
            fhRenderProgress();

            W15_READY.then(function() {
            fhStepLog.push(['解压地形数据', Math.round(fhNow() - FH_T0)]);
            var _worldT0 = fhNow();
            generateWorldChunked(
                function(progress) {
                    fhSetPhase('生成开放世界', FH_DLW + 0.09, FH_SB0, progress);
                    fhRenderProgress();
                },
                function() {
                    fhStepLog.push(['生成开放世界', Math.round(fhNow() - _worldT0)]);
                    try {
                        document.getElementById('home-screen').classList.remove('hidden');
                        refreshHomeStats();
                        gameActive = false;
                    } catch (e) { console.error('启动初始化失败:', e); }
                    var steps = [
                        ['加载地表贴图', function() {
                            var go = function() {
                                if (!texBuilt) { texBuilt = true; buildTerrainTextures(); loadRealTerrainTextures(); preloadPhotoTextures(); }
                            };
                            /* 分包构建时贴图是独立文件、异步到达，必须等它就绪再建纹理。
                               等待期间用真实字节进度推进本阶段百分比 */
                            if (window.__TEX_READY) {
                                var pv = null;
                                if (window.__fhBytes) {
                                    var bStart = window.__fhBytes()[0];
                                    pv = setInterval(function() {
                                        try {
                                            var bb = window.__fhBytes();
                                            var span = bb[1] - bStart;
                                            fhSetFrac(span > 0 ? (bb[0] - bStart) / span : (bb[0] >= bb[1] ? 1 : 0));
                                        } catch (e) {}
                                    }, 200);
                                }
                                var done = function() { if (pv) clearInterval(pv); fhSetFrac(1); go(); };
                                return window.__TEX_READY.then(done, done);
                            }
                            go();
                        }],
                        ['种植植被', generateTrees],
                        ['建造城市', generateBuildings],
                        ['架设广告牌', generateBillboards],
                        ['启动3D引擎', function() { try { initThree(); } catch (e) { console.error('3D init failed:', e); showWebGLRequired('初始化异常: ' + (e && e.message)); } refreshPhotoMeshTextures(); }],
                        ['绘制小地图', buildMinimapBase],
                        ['', function() {
                            if (!three3dReady) {
                                try { initThree(); } catch (e) { console.error('3D retry failed:', e); }
                            }
                            postAssetsReady = true;
                            requestAnimationFrame(loop);
                            if (window.__AUDIO_EXT) {
                                var loadAudioExt = function() {
                                    var sc = document.createElement('script');
                                    sc.src = 'audio.js';
                                    sc.onload = function() { bgmWant = null; };
                                    document.head.appendChild(sc);
                                };
                                if (window.requestIdleCallback) requestIdleCallback(loadAudioExt, { timeout: 2000 });
                                else setTimeout(loadAudioExt, 400);
                            }
                            setTimeout(function() { try { refreshPhotoMeshTextures(); } catch (e) {} }, 2500);
                        }]
                    ];
                    var si = 0;
                    var FH_SSPAN = (1 - FH_SB0) / steps.length;
                    /* 各步骤预期耗时（毫秒）：用于进度微爬，长步骤也保持百分比前进 */
                    var FH_SEXP = [6000, 800, 800, 800, 9000, 800, 500];
                    function nextStep() {
                        if (si >= steps.length) {
                            window.__loadMs = Math.round(fhNow() - FH_T0);
                            if (window.console) console.log('[load] 总耗时 ' + window.__loadMs + ' ms', JSON.stringify(fhStepLog));
                            if (fhLoadEl) fhLoadEl.classList.add('done');
                            try { renderMenuMap(); } catch (eMap) { console.warn('菜单地图绘制失败', eMap); }
                            return;
                        }
                        var st = steps[si++];
                        /* 每个步骤占一段固定百分比区间，步骤内再用子进度细分 */
                        fhSetPhase(st[0] || '完成', FH_SB0 + FH_SSPAN * (si - 1), FH_SB0 + FH_SSPAN * si, 0,
                                   FH_SEXP[si - 1] || 1000);
                        fhRenderProgress();
                        var _st0 = fhNow();
                        var _ret;
                        try { _ret = st[1](); } catch (e) { console.error('启动步骤失败:', st[0], e); }
                        fhStepLog.push([st[0] || '完成', Math.round(fhNow() - _st0)]);
                        /* 步骤可以返回 Promise（例如等待异步分包资源），完成后再推进 */
                        if (_ret && typeof _ret.then === 'function') {
                            _ret.then(function() { setTimeout(nextStep, 12); }, function() { setTimeout(nextStep, 12); });
                        } else setTimeout(nextStep, 12);
                    }
                    setTimeout(nextStep, 12);
                }
            );
            }, function() {
                fhProgErr = true;
                if (fhLoadEl) fhLoadEl.textContent = '浏览器过旧，请升级 Chrome / Edge 后重试';
            });
        })();
    
