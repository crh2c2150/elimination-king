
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
                