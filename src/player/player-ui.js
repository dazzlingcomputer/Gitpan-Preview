/* ============================================================================
 * 播放器界面（无引擎选择菜单、无右下角关闭按钮；窗口顶部的关闭按钮由预览窗口提供）
 *   · 首帧出现之前只显示播放器背景 + 居中加载动画（不显示缩略图）
 *   · 手机：控制栏分两行（进度条一行，按钮一行），音量滑块始终可见、可触摸（touch-action:none，不被进度条遮挡），横竖屏都不会消失
 *   · 信息面板（按 I / 点 ⓘ）：初始化时间线 5 段 + 播放统计 + 网络连接速度（四个口径分开）
 * ========================================================================== */
import { fmtMbps, fmtMBps, fmtMB, fmtMs } from './diagnostics.js';

const CSS = `
.gq{position:relative;width:100%;height:100%;min-height:220px;background:#0b0d12;color:#fff;overflow:hidden;user-select:none;-webkit-user-select:none;font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;touch-action:manipulation}
.gq *{box-sizing:border-box}
.gq-stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#0b0d12}
.gq-stage canvas,.gq-stage video{max-width:100%;max-height:100%;width:100%;height:100%;object-fit:contain;background:#000;display:block}
.gq-ld{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#0b0d12;z-index:3;transition:opacity .2s}
.gq-ld.mid{background:rgba(11,13,18,.35);pointer-events:none}
.gq-ld.off{opacity:0;pointer-events:none}
.gq-sp{width:44px;height:44px;border-radius:50%;border:3px solid rgba(255,255,255,.18);border-top-color:#fff;animation:gqs .8s linear infinite}
@keyframes gqs{to{transform:rotate(360deg)}}
.gq-ldt{font-size:13px;color:rgba(255,255,255,.7);max-width:80%;text-align:center}
.gq-big{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:76px;height:76px;border-radius:50%;background:rgba(0,0,0,.55);border:0;color:#fff;display:none;align-items:center;justify-content:center;z-index:4;cursor:pointer}
.gq-big.on{display:flex}
.gq-bar{position:absolute;left:0;right:0;bottom:0;z-index:6;padding:28px 10px 8px;background:linear-gradient(transparent,rgba(0,0,0,.72));transition:opacity .25s;display:flex;flex-direction:column;gap:4px}
.gq.hide .gq-bar{opacity:0;pointer-events:none}
.gq.hide{cursor:none}
.gq-prog{position:relative;height:22px;display:flex;align-items:center;cursor:pointer;touch-action:none}
.gq-tr{position:relative;width:100%;height:4px;border-radius:2px;background:rgba(255,255,255,.25);transition:height .12s}
.gq-prog:hover .gq-tr,.gq-prog.drag .gq-tr{height:6px}
.gq-bf{position:absolute;top:0;bottom:0;background:rgba(255,255,255,.35);border-radius:2px}
.gq-pl{position:absolute;left:0;top:0;bottom:0;background:#4f8cff;border-radius:2px;width:0}
.gq-th{position:absolute;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;background:#fff;left:0;box-shadow:0 0 4px rgba(0,0,0,.5)}
.gq-tip{position:absolute;bottom:22px;transform:translateX(-50%);background:rgba(0,0,0,.8);padding:2px 6px;border-radius:4px;font-size:12px;display:none;white-space:nowrap}
.gq-row{display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0}
.gq-b{flex:0 0 auto;width:36px;height:36px;border:0;background:transparent;color:#fff;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;font:600 12px system-ui}
.gq-b:hover{background:rgba(255,255,255,.14)}
.gq-b svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.gq-tm{flex:0 1 auto;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:12.5px;padding:0 4px;overflow:hidden;text-overflow:ellipsis}
.gq-sp1{flex:1 1 0;min-width:0}
.gq-vol{flex:0 0 auto;display:flex;align-items:center;gap:2px;position:relative;z-index:2}
.gq-vs{flex:0 0 auto;width:84px;min-width:56px;height:36px;margin:0;background:transparent;touch-action:none;pointer-events:auto;cursor:pointer;-webkit-appearance:none;appearance:none;accent-color:#4f8cff}
.gq-vs::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:rgba(255,255,255,.35)}
.gq-vs::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;background:#fff;margin-top:-6px}
.gq-vs::-moz-range-track{height:4px;border-radius:2px;background:rgba(255,255,255,.35)}
.gq-vs::-moz-range-thumb{width:16px;height:16px;border:0;border-radius:50%;background:#fff}
.gq-rt{min-width:44px;width:auto;padding:0 6px}
@media (max-width:560px){.gq-bar{padding:24px 6px 6px}.gq-b{width:34px;height:34px}.gq-vs{width:72px}.gq-tm{font-size:12px;padding:0 2px}.gq-rt{min-width:38px;padding:0 3px}}
@media (max-width:380px){.gq-vs{width:56px}.gq-b{width:32px}}
@media (max-height:420px) and (orientation:landscape){.gq-bar{padding-top:14px}.gq-b{height:32px}}
.gq-err{position:absolute;inset:0;z-index:8;display:none;align-items:center;justify-content:center;background:rgba(11,13,18,.92);padding:16px}
.gq-err.on{display:flex}
.gq-eb{max-width:560px;width:100%;background:#171a22;border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:18px 18px 14px;box-shadow:0 12px 40px rgba(0,0,0,.5)}
.gq-eb h3{margin:0 0 8px;font-size:16px}
.gq-eb p{margin:6px 0;color:rgba(255,255,255,.75);font-size:13px;word-break:break-word}
.gq-eb .tip{color:#ffd27a}
.gq-ea{display:flex;gap:8px;margin-top:12px;justify-content:flex-end;flex-wrap:wrap}
.gq-eb button{border:0;border-radius:8px;padding:8px 14px;font-weight:600;cursor:pointer;background:#2b303c;color:#fff}
.gq-eb button.pri{background:#4f8cff}
.gq-info{position:absolute;left:8px;top:8px;z-index:7;max-width:min(520px,calc(100% - 16px));max-height:calc(100% - 90px);overflow:auto;background:rgba(10,12,18,.88);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:10px 12px;display:none;font:12px/1.65 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-all;-webkit-overflow-scrolling:touch}
.gq-info.on{display:block}
.gq-nt{position:absolute;left:50%;top:12px;transform:translateX(-50%);z-index:7;background:rgba(0,0,0,.72);padding:6px 12px;border-radius:8px;font-size:12.5px;display:none;max-width:90%;text-align:center}
.gq-nt.on{display:block}
`;
const ICO = {
  play: '<svg viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
  fs: '<svg viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
};
const fmt = (s) => { if (!isFinite(s) || s < 0) s = 0; s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

export function buildUI(host, o) {
  if (!document.getElementById('gq-css')) { const st = document.createElement('style'); st.id = 'gq-css'; st.textContent = CSS; document.head.appendChild(st); }
  const root = h('div', 'gq'), stage = h('div', 'gq-stage'), ld = h('div', 'gq-ld', '<div class="gq-sp"></div><div class="gq-ldt"></div>'), ldt = ld.querySelector('.gq-ldt');
  const big = h('button', 'gq-big', ICO.play), nt = h('div', 'gq-nt'), info = h('div', 'gq-info');
  const err = h('div', 'gq-err'), bar = h('div', 'gq-bar');
  const prog = h('div', 'gq-prog', '<div class="gq-tr"><div class="gq-bfs"></div><div class="gq-pl"></div><div class="gq-th"></div></div><div class="gq-tip"></div>');
  const row = h('div', 'gq-row'), bPlay = h('button', 'gq-b', ICO.play), tm = h('div', 'gq-tm', '0:00 / 0:00'), sp = h('div', 'gq-sp1');
  const vol = h('div', 'gq-vol'), bMute = h('button', 'gq-b', ICO.vol), vs = h('input', 'gq-vs');
  vs.type = 'range'; vs.min = '0'; vs.max = '1'; vs.step = '0.01'; vs.setAttribute('aria-label', '音量');
  const bRate = h('button', 'gq-b gq-rt', '1x'), bInfo = h('button', 'gq-b', ICO.info), bFs = h('button', 'gq-b', ICO.fs);
  bPlay.title = '播放 / 暂停（空格）'; bMute.title = '静音（M）'; bRate.title = '倍速'; bInfo.title = '播放信息（I）'; bFs.title = '全屏（F）';
  vol.append(bMute, vs); row.append(bPlay, tm, sp, vol, bRate, bInfo, bFs); bar.append(prog, row);
  root.append(stage, ld, big, nt, info, err, bar); host.appendChild(root);
  const tr = prog.querySelector('.gq-tr'), bfs = prog.querySelector('.gq-bfs'), pl = prog.querySelector('.gq-pl'), th = prog.querySelector('.gq-th'), tip = prog.querySelector('.gq-tip');

  const U = { root, stage, eng: null, act: null, ctx: null, dur: 0, drag: false, dragT: 0, vol: 1, muted: false, timer: 0, hideT: 0, infoOn: false, state: 'loading', gest: null, raf: 0, rate: 1 };
  let canvas = null, video = null;
  U.useCanvas = (kind) => {
    if (canvas) { canvas.remove(); canvas = null; } if (video) { try { video.pause(); } catch (_) {} video.remove(); video = null; }
    if (kind === 'canvas') { canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 9; stage.appendChild(canvas); return canvas; }
    if (kind === 'video') { video = document.createElement('video'); video.playsInline = true; video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', ''); video.controls = false; stage.appendChild(video); return video; }
    return null;
  };
  U.loading = (on, text) => { ld.classList.toggle('off', !on); ld.classList.remove('mid'); if (text != null) ldt.textContent = text; };
  U.notice = (t, ms) => { nt.textContent = t; nt.classList.add('on'); clearTimeout(U._nt); U._nt = setTimeout(() => nt.classList.remove('on'), ms || 3000); };
  U.showBigPlay = (on) => big.classList.toggle('on', !!on);
  U.hideError = () => err.classList.remove('on');
  U.showError = (title, lines, tip2, a) => {
    err.innerHTML = ''; const b = h('div', 'gq-eb'); b.appendChild(h('h3', '', '')).textContent = title;
    lines.forEach((l) => { const p = h('p'); p.textContent = l; b.appendChild(p); });
    if (tip2) { const p = h('p', 'tip'); p.textContent = tip2; b.appendChild(p); }
    const ac = h('div', 'gq-ea'), d = h('button', '', '下载文件'), r = h('button', 'pri', '重试');
    d.onclick = a.download; r.onclick = a.retry; ac.append(d, r); b.appendChild(ac); err.appendChild(b); err.classList.add('on');
  };
  U.setDuration = (d) => { U.dur = d || 0; paint(); };
  U.onGesture = (fn) => { U.gest = fn; };
  U.setState = (s, eng) => {
    U.state = s;
    bPlay.innerHTML = s === 'playing' || (s === 'buffering' && U.eng && U.eng.wantPlay) ? ICO.pause : ICO.play;
    if (s === 'buffering' || s === 'seeking') { ld.classList.remove('off'); ld.classList.add('mid'); ldt.textContent = ''; } else if (U.eng) { ld.classList.add('off'); }
    if (s === 'playing') big.classList.remove('on');
    kick();
  };
  function kick() { root.classList.remove('hide'); clearTimeout(U.hideT); if (U.state === 'playing' && !U.infoOn) U.hideT = setTimeout(() => { if (!U.drag) root.classList.add('hide'); }, 3000); }
  function paint() {
    const e = U.eng; if (!e) { tm.textContent = '0:00 / ' + fmt(U.dur); return; }
    const t = U.drag ? U.dragT : e.currentTime(), d = U.dur || e.duration || 0, p = d ? Math.min(1, t / d) : 0;
    pl.style.width = p * 100 + '%'; th.style.left = p * 100 + '%';
    tm.textContent = fmt(t) + ' / ' + fmt(d);
    let html = ''; try { for (const [a, b] of e.bufferedRanges()) if (d) html += '<i class="gq-bf" style="left:' + a / d * 100 + '%;width:' + Math.max(0, (b - a) / d * 100) + '%"></i>'; } catch (_) {}
    if (bfs._h !== html) { bfs.innerHTML = html; bfs._h = html; }
  }
  function loop() { paint(); if (U.infoOn && performance.now() - (U._ip || 0) > 500) { U._ip = performance.now(); paintInfo(); } U.raf = requestAnimationFrame(loop); }
  function seekFromEvent(ev) { const r = tr.getBoundingClientRect(), p = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)); return p * (U.dur || (U.eng && U.eng.duration) || 0); }
  prog.addEventListener('pointerdown', (ev) => { if (!U.eng) return; U.drag = true; prog.classList.add('drag'); try { prog.setPointerCapture(ev.pointerId); } catch (_) {} U.dragT = seekFromEvent(ev); showTip(ev); paint(); });
  prog.addEventListener('pointermove', (ev) => { if (U.drag) { U.dragT = seekFromEvent(ev); paint(); } showTip(ev); });
  prog.addEventListener('pointerup', (ev) => { if (!U.drag) return; U.drag = false; prog.classList.remove('drag'); U.act && U.act.seek(seekFromEvent(ev)); tip.style.display = 'none'; kick(); });
  prog.addEventListener('pointercancel', () => { U.drag = false; prog.classList.remove('drag'); });
  prog.addEventListener('pointerleave', () => { if (!U.drag) tip.style.display = 'none'; });
  function showTip(ev) { const r = tr.getBoundingClientRect(), x = Math.max(0, Math.min(r.width, ev.clientX - r.left)); tip.style.display = 'block'; tip.style.left = x + 'px'; tip.textContent = fmt(x / r.width * (U.dur || 0)); }

  const toggle = () => { U.gest && U.gest(); if (!U.act) return; if (U.state === 'playing' || (U.state === 'buffering' && U.eng.wantPlay)) U.act.pause(); else U.act.play(); };
  bPlay.onclick = toggle; big.onclick = () => { big.classList.remove('on'); toggle(); };
  const setVol = (v, m) => { U.vol = v; U.muted = m; vs.value = String(m ? 0 : v); bMute.innerHTML = m || v === 0 ? ICO.mute : ICO.vol; U.act && U.act.volume(v, m); };
  vs.addEventListener('input', () => { const v = parseFloat(vs.value); setVol(v, v === 0); });
  bMute.onclick = () => { if (U.muted || U.vol === 0) setVol(U.vol || 1, false); else setVol(U.vol, true); };
  const rates = [1, 1.25, 1.5, 2, 0.5, 0.75];
  bRate.onclick = () => { const i = rates.indexOf(U.rate); U.rate = rates[(i + 1) % rates.length]; bRate.textContent = U.rate + 'x'; U.act && U.act.rate(U.rate); };
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
  bFs.onclick = () => { if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document); else { const f = root.requestFullscreen || root.webkitRequestFullscreen; if (f) f.call(root).catch(() => {}); } };
  bInfo.onclick = () => { U.infoOn = !U.infoOn; info.classList.toggle('on', U.infoOn); if (U.infoOn) { paintInfo(); if (U.ctx && U.ctx.probe) U.ctx.probe.poll(); } kick(); };
  // 点击画面：播放 / 暂停；触屏双击左 / 右半屏：后退 / 快进 10 秒
  let lastTap = 0;
  stage.addEventListener('click', (ev) => {
    U.gest && U.gest(); const now = Date.now(), r = stage.getBoundingClientRect(), left = ev.clientX < r.left + r.width / 2;
    if (now - lastTap < 300 && U.eng) { U.act.seek(Math.max(0, Math.min(U.dur, U.eng.currentTime() + (left ? -10 : 10)))); U.notice(left ? '后退 10 秒' : '快进 10 秒', 700); lastTap = 0; return; }
    lastTap = now; setTimeout(() => { if (lastTap === now) { if (o.mobile && !root.classList.contains('hide') && U.state === 'playing') root.classList.add('hide'); else if (o.mobile && root.classList.contains('hide')) kick(); else toggle(); lastTap = 0; } }, 300);
  });
  root.addEventListener('mousemove', kick); root.addEventListener('touchstart', kick, { passive: true });
  const onKey = (e) => {
    if (!root.isConnected || (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target !== vs)) return;
    const k = e.key;
    if (k === ' ' || k === 'k') { e.preventDefault(); toggle(); } else if (k === 'ArrowRight' && U.eng) { e.stopPropagation(); U.act.seek(Math.min(U.dur, U.eng.currentTime() + 5)); } else if (k === 'ArrowLeft' && U.eng) { e.stopPropagation(); U.act.seek(Math.max(0, U.eng.currentTime() - 5)); }
    else if (k === 'f') bFs.click(); else if (k === 'm') bMute.click(); else if (k === 'i') bInfo.click();
    else if (k === 'ArrowUp') { e.preventDefault(); setVol(Math.min(1, U.vol + 0.05), false); } else if (k === 'ArrowDown') { e.preventDefault(); setVol(Math.max(0, U.vol - 0.05), false); }
  };
  document.addEventListener('keydown', onKey, true);

  U.attach = (eng, act, ctx) => { U.eng = eng; U.act = act; U.ctx = ctx; setVol(ctx.volume, ctx.muted); U.rate = eng.o && eng.o.rate || 1; bRate.textContent = U.rate + 'x'; if (!U.raf) loop(); paint(); kick(); };
  function paintInfo() {
    const c = U.ctx; if (!c) return; const L = [];
    L.push('【初始化时间线】');
    for (const r of c.tl.rows()) L.push(r.name + '  ' + (r.err ? '失败：' + r.err : r.ms != null ? fmtMs(r.ms) : r.running ? '进行中…' : '--') + (r.note ? '\n    ' + r.note : '') + '\n    · ' + r.desc);
    const tot = c.tl.total(); L.push('合计到首帧：' + (tot != null ? fmtMs(tot) : '--'), '');
    if (U.eng) {
      const s = U.eng.stats(), sp = c.probe ? c.probe.speeds() : null;
      L.push('【播放】' + s.engine + (s.codec ? ' · ' + s.codec : '') + (s.hw ? ' · 解码：' + s.hw : ''), s.res + (s.fps ? ' · ' + s.fps.toFixed(1) + ' fps' : '') + (s.bitrate ? ' · 码率 ' + fmtMbps(s.bitrate / 8) : ''));
      if (s.decIn != null) L.push('Decoder 输入 ' + s.decIn + ' fps · 输出 ' + s.decOut + ' fps · 呈现 ' + s.present + ' fps · 显示器 ' + (s.refresh || '--') + ' Hz');
      L.push('丢帧 ' + s.dropped + '（迟到）· 显示跳过 ' + s.skipped + '（刷新率低于帧率时属正常）' + (s.frames != null ? ' · 已解码帧 ' + s.frames : ''));
      L.push('缓冲 ' + s.stalls + ' 次 / 累计 ' + fmtMs(s.stallMs) + ' · 前瞻 ' + (s.ahead != null ? s.ahead.toFixed(1) : '--') + ' s' + (s.aheadTarget ? '（目标 ' + s.aheadTarget.toFixed(1) + ' s）' : '') + (s.seekMs != null ? ' · 最近 Seek ' + fmtMs(s.seekMs) : ''));
      L.push('音频 ' + s.audio + (s.actx !== '--' ? ' · AudioContext ' + s.actx + ' · 缓冲 ' + s.aBuf.toFixed(2) + ' s' : ''), '');
      if (sp) {
        const l = sp.loader;
        L.push('【网络连接速度】（来源：' + sp.source + '）');
        L.push('实时速度：' + fmtMbps(sp.now) + '（' + fmtMBps(sp.now) + '）', '平均速度：' + fmtMbps(sp.avg), '峰值速度：' + fmtMbps(sp.peak));
        L.push('缓存读取：' + fmtMBps(sp.cacheNow) + '（内存缓存，不是网络流量）', '上游下载：' + fmtMBps(sp.upstream) + '（Worker→GitHub' + (sp.upstreamTtfb != null ? '，首字节 ' + sp.upstreamTtfb + ' ms' : '') + (sp.upstreamPeak ? '，峰值 ' + fmtMBps(sp.upstreamPeak) : '') + '）', '有效数据：' + fmtMB(sp.validBytes));
        L.push('视频码率：' + (s.bitrate ? fmtMbps(s.bitrate / 8) : '--') + '  ← 与实时速度比较可判断是否够用');
        if (sp.conn) L.push('系统估计（navigator.connection，非实测）：' + (sp.conn.type || '--') + (sp.conn.down ? ' · 估计下行 ' + sp.conn.down + ' Mbps' : '') + (sp.conn.rtt ? ' · RTT ' + sp.conn.rtt + ' ms' : '') + (sp.conn.save ? ' · 省流量模式' : ''));
        L.push('', '【缓存】' + fmtMB(l.cacheBytes) + ' / ' + fmtMB(l.budget) + ' · 命中率 ' + (l.hitRate * 100).toFixed(0) + '% · 请求 ' + l.reqs + '（重试 ' + l.retries + '，失败 ' + l.fails + '，取消 ' + l.cancelled + '）· 被丢弃 ' + fmtMB(l.wasted) + ' · 淘汰 ' + l.evicted + ' 块');
      }
    }
    const ev = c.tl.events.slice(-6); if (ev.length) { L.push('', '【事件】'); ev.forEach((e) => L.push('+' + e.t + 'ms ' + e.name + (e.info ? ' ' + e.info : ''))); }
    info.textContent = L.join('\n');
  }
  U.destroy = () => { cancelAnimationFrame(U.raf); clearTimeout(U.hideT); clearTimeout(U._nt); document.removeEventListener('keydown', onKey, true); root.remove(); };
  return U;
}
