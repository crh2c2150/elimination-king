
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
            var roadStreets = [];                      // 城区街道中心线 [{ax,az,bx,bz}]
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
                    roadStampLine(roadPath(A.x, A.z, B.x, B.z, bend), HW);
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

                /* ---------- 4. 桥梁 + 路面写回地形类型 ---------- */
                roadBuildBridges();
                for (var i5 = 0; i5 < d.length; i5++) {
                    if (d[i5] === 0) W15t[i5] = 0;
                }
            }
