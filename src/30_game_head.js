<script>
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
            