    (function () {
        var t0 = Date.now(), pct = 0, displayPct = 0, hidden = false, pkEl = document.getElementById('bl-pkgs');
        var tips = [
            '小贴士：车库已升级成 46 辆全收录 3D 实体展厅，点车就能 360° 看车！',
            '小贴士：击败对手不再自动换车——可夺取对方原车，也可升更高一级或往低换',
            '小贴士：路边车包头顶有等级与车名牌子，按 E 手动换，低级车也允许换',
            '小贴士：联机已支持好友列表与真 P2P 语音电话，先在「好友与电话」里加好友吧',
            '小贴士：小地图点一下就能插导航光柱，所有对手与队友位置实时显示',
            '小贴士：超车加速时排气管会喷出蓝色/橙色火焰，给油回火也有放炮特效',
            '小贴士：河边现在是颗粒碎石滩，碾过去会颠簸、飞溅碎石并有咯吱碾压声'
        ];
        var tipIdx = 0;
        var tipTimer = setInterval(function () {
            tipIdx = (tipIdx + 1) % tips.length;
            var e = document.getElementById('bl-tip');
            if (e) e.textContent = tips[tipIdx];
        }, 3800);

        /* 加载小游戏：霓虹小车躲障碍吃能量豆 */
        var cv = document.getElementById('bl-canvas'), cx = cv.getContext('2d');
        var carX = 290, items = [], score = 0, frame = 0, boostT = 0, steerL = false, steerR = false;
        function spawnItem() {
            items.push({ x: 20 + Math.random() * 580, y: -12, v: 1.8 + Math.random() * 1.5, gold: Math.random() < 0.62 });
        }
        function drawGame() {
            if (hidden) return;
            requestAnimationFrame(drawGame);
            frame++;
            if (frame % 26 === 0) spawnItem();
            if (steerL) carX -= 6; if (steerR) carX += 6;
            carX = Math.max(18, Math.min(602, carX));
            if (boostT > 0) { boostT--; carX = Math.max(18, Math.min(602, carX + Math.sin(frame * 0.4) * 5)); }
            cx.clearRect(0, 0, 620, 112);
            /* 移动赛博网格路面 */
            cx.strokeStyle = 'rgba(56,189,248,0.22)'; cx.lineWidth = 1;
            var off = (frame * (boostT > 0 ? 7 : 3.5)) % 24;
            for (var y = -24 + off; y < 112; y += 24) { cx.beginPath(); cx.moveTo(0, y); cx.lineTo(620, y); cx.stroke(); }
            cx.fillStyle = 'rgba(255,255,255,0.5)';
            cx.fillRect(205, 0, 2, 112); cx.fillRect(415, 0, 2, 112);
            for (var i = items.length - 1; i >= 0; i--) {
                var it = items[i]; it.y += it.v * (boostT > 0 ? 1.8 : 1);
                cx.beginPath(); cx.arc(it.x, it.y, 6, 0, Math.PI * 2);
                cx.fillStyle = it.gold ? '#fbbf24' : '#f43f5e';
                cx.shadowColor = cx.fillStyle; cx.shadowBlur = 10; cx.fill(); cx.shadowBlur = 0;
                if (Math.abs(it.x - carX) < 25 && Math.abs(it.y - 92) < 18) {
                    if (it.gold) { score += 10; pct = Math.min(99, pct + 0.35); }
                    items.splice(i, 1); continue;
                }
                if (it.y > 125) items.splice(i, 1);
            }
            /* 霓虹小跑车 */
            cx.fillStyle = boostT > 0 ? '#22d3ee' : '#a855f7';
            cx.shadowColor = '#38bdf8'; cx.shadowBlur = 14;
            cx.beginPath(); cx.roundRect ? cx.roundRect(carX - 20, 80, 40, 24, 7) : cx.rect(carX - 20, 80, 40, 24); cx.fill();
            cx.shadowBlur = 0; cx.fillStyle = '#0b1026'; cx.fillRect(carX - 13, 85, 26, 8);
            cx.fillStyle = '#fff'; cx.font = 'bold 12px sans-serif'; cx.fillText('已吃能量豆 +' + score, 10, 20);
            cx.textAlign = 'right'; cx.fillText('速度 ' + (boostT > 0 ? '380' : '220') + ' km/h', 610, 20); cx.textAlign = 'left';
        }
        requestAnimationFrame(drawGame);

        document.addEventListener('keydown', function (e) {
            if (hidden) return;
            if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') steerL = true;
            if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') steerR = true;
            if (e.code === 'Space') { boostT = 22; e.preventDefault(); }
        });
        document.addEventListener('keyup', function (e) {
            if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') steerL = false;
            if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') steerR = false;
        });
        cv.addEventListener('pointermove', function (e) {
            if (e.buttons === 0 && e.pointerType !== 'touch') return;
            var r = cv.getBoundingClientRect(); carX = (e.clientX - r.left) / r.width * 620;
        });
        cv.addEventListener('pointerdown', function (e) {
            var r = cv.getBoundingClientRect(); carX = (e.clientX - r.left) / r.width * 620;
        });
        document.getElementById('bl-boost').onclick = function () { boostT = 26; };

        var pkSeen = {};
        window.BootLoader = {
            getGameState: function () {
                return { carX: carX, score: score, items: items.length, frames: frame, hidden: hidden, pkgsLoaded: pkEl ? pkEl.children.length : 0, pct: pct };
            },
            testSteer: function (dir, ms) {
                steerL = dir < 0; steerR = dir > 0;
                setTimeout(function () { steerL = false; steerR = false; }, ms || 300);
            },
            addPackage: function (name, sizeKB) {
                if (!pkEl || pkSeen[name]) return;
                pkSeen[name] = 1;
                var s = document.createElement('span'); s.className = 'bl-pk';
                s.textContent = '✓ ' + name + (sizeKB ? ' ' + Math.round(sizeKB) + 'KB' : '');
                pkEl.appendChild(s);
            },
            setProgress: function (p, text, extra) {
                if (hidden || typeof p !== 'number' || isNaN(p)) return;
                pct = Math.max(pct, Math.min(99.5, p));
                if (text) document.getElementById('bl-stage').textContent = text;
                if (extra !== undefined) document.getElementById('bl-meta').textContent = extra;
                else document.getElementById('bl-meta').textContent = '已用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒 · 加载时小游戏可随时玩';
            },
            done: function () {
                if (hidden) return;
                hidden = true;
                clearInterval(tipTimer);
                pct = 100;
                var b = document.getElementById('bl-bar'), pe = document.getElementById('bl-pct'), st = document.getElementById('bl-stage');
                if (b) b.style.width = '100%';
                if (pe) pe.textContent = '100%';
                if (st) st.textContent = '装载完成，欢迎来到地平线！';
                var el = document.getElementById('boot-loader');
                if (el) { el.classList.add('boot-hide'); setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 650); }
            }
        };
        /* 平滑滚动的百分比数字 */
        setInterval(function () {
            if (hidden) return;
            if (displayPct < pct) displayPct = Math.min(pct, displayPct + Math.max(0.3, (pct - displayPct) * 0.25));
            var b = document.getElementById('bl-bar'), pe = document.getElementById('bl-pct');
            if (b) b.style.width = displayPct.toFixed(1) + '%';
            if (pe) pe.textContent = Math.round(displayPct) + '%';
        }, 120);
        /* 兜底：最多 5 分钟未触发完成也允许点按任意处关闭遮罩 */
        setTimeout(function () { var el = document.getElementById('boot-loader'); if (el) el.title = '双击可跳过遮罩'; }, 30000);
        document.getElementById('boot-loader').ondblclick = function () { window.BootLoader.done(); };
    })();
    
