                        /* 资源尚未加载完成时也要显示正确季节（与游戏内 seasonInfo() 同一套规则） */
                        (function () {
                            var m = new Date().getMonth(), n;
                            if (m === 11 || m < 2) n = '冬季 · 冰雪庆典';
                            else if (m < 5) n = '春季 · 花海拉力';
                            else if (m < 8) n = '夏季 · 炎热嘉年华';
                            else n = '秋季 · 枫叶巡回';
                            var e = document.getElementById('fh-season-name');
                            if (e) e.textContent = n;
                        })();
                    
