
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
