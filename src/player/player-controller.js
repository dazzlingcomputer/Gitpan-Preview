/* ============================================================================
 * PlayerController —— 默认 WebCodecs，失败自动回退 MSE，MSE 也失败才弹错误窗口
 *
 *   打开视频 → 初始化 WebCodecs → 实际解码验证（首帧）
 *        成功 → 正常播放（没有任何“引擎”提示，也没有引擎选择菜单）
 *        失败 → 销毁 WebCodecs，保存 位置 / 音量 / 倍速 / 播放状态 → 初始化 MSE 并恢复播放
 *               MSE 也失败 → 错误窗口（给出 WebCodecs 与 MSE 各自的真实失败原因）+ 重试 / 下载
 *   正常 WebCodecs 播放过程中不会无故切换到 MSE；只有“解码器致命错误 / 音频确实无法输出”才会触发受控回退。
 *   MP4 以外的容器（WebM / MKV …）直接用原生 <video>（仍经 Service Worker 分段缓存）。
 * ========================================================================== */
import { RangeLoader } from './loader.js';
import { openMp4 } from './mp4.js';
import { WebCodecsEngine } from './webcodecs-engine.js';
import { MseEngine, NativeEngine } from './mse-engine.js';
import { AudioRenderer } from './audio-renderer.js';
import { Timeline, NetProbe } from './diagnostics.js';
import { buildUI } from './player-ui.js';

const CHUNK = 20 * 1024 * 1024;
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) {} return null; };
const isMobile = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

export function mount(host, o) {
  const mobile = isMobile(), mem = navigator.deviceMemory || (mobile ? 3 : 8);
  const sid = Math.random().toString(36).slice(2, 10);
  const swOn = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  // 与 Service Worker 约定的分段参数（1/2/4MB 分段、并发、SW 缓存上限）；播放器自己的块缓存已承担大部分缓存，SW 缓存取较小值避免重复占用内存
  const prof = mobile ? (mem <= 2 ? { seg: 1, conc: 3, cm: 16 } : { seg: 2, conc: 4, cm: 24 }) : (mem >= 8 ? { seg: 4, conc: 6, cm: 48 } : { seg: 2, conc: 5, cm: 32 });
  const pt = parseInt(ls('gp_pthreads') || '', 10); if (pt >= 2 && pt <= 8) prof.conc = pt;
  const url = o.url + (o.url.indexOf('?') < 0 ? '?' : '&') + 'mt=' + prof.conc + '&sg=' + prof.seg + '&cm=' + prof.cm + '&sid=' + sid;
  const S = {
    destroyed: false, engine: null, loader: null, mp4: null, tl: new Timeline(), audio: null, probe: null, ui: null, gen: 0,
    volume: Math.min(1, Math.max(0, isFinite(parseFloat(ls('gp_volume'))) ? parseFloat(ls('gp_volume')) : 1)), muted: ls('gp_muted') === '1', rate: 1,
    wantPlay: o.autoplay !== false, startTime: 0, wcErr: null, mseErr: null, kind: '', notices: [], lastT: 0, duration: 0, state: 'loading',
  };
  const ui = S.ui = buildUI(host, { mobile, name: o.name, onClose: o.onClose });
  // 手势内同步创建并解锁 AudioContext（手机端“没有声音”的首要原因是 AudioContext 一直 suspended）
  S.audio = new AudioRenderer().prepare();
  const unlock = () => { if (S.audio && S.audio.ctx) S.audio.resume(); };
  ['pointerdown', 'touchend', 'keydown'].forEach((e) => host.addEventListener(e, unlock, { passive: true }));

  const emit = (name, data) => {
    if (S.destroyed) return;
    if (name === 'state') { S.state = data; ui.setState(data, S.engine); }
    else if (name === 'fatal') onFatal(data, S.engine);
    else if (name === 'audio-dead') onAudioDead(data);
    else if (name === 'audio-recovered') ui.notice('音频已切换到兼容模式（' + data + '）', 3000);
    else if (name === 'need-gesture') ui.showBigPlay(true);
    else if (name === 'duration') { S.duration = data; ui.setDuration(data); }
    else if (name === 'io-error') S.tl.ev('io-error', data && data.message);
  };
  const common = () => ({ loader: S.loader, mp4: S.mp4, tl: S.tl, emit, opts: { startTime: S.startTime, volume: S.volume, muted: S.muted, rate: S.rate, mobile }, audio: S.audio });

  async function ensureMeta() {
    if (S.mp4) return;
    const tl = S.tl; tl.begin('file');
    let size = o.size;
    if (!(size > 0)) { const r = await fetch(url, { headers: { Range: 'bytes=0-0', 'X-Gp-Sw': '1' }, credentials: 'same-origin' }); const m = /\/(\d+)$/.exec(r.headers.get('Content-Range') || ''); try { await r.body.cancel(); } catch (_) {} size = m ? +m[1] : 0; }
    if (!(size > 0)) throw Object.assign(new Error('无法获取文件大小'), { code: 'no-size' });
    const pc = parseInt(ls('gp_pcache') || '', 10); // 设置 → 高级选项 → 播放器缓存上限（自动 = 按设备内存）
    S.loader = new RangeLoader(url, size, { conc: prof.conc, mobile, sid, budget: (pc >= 24 && pc <= 512 ? pc : (mobile ? (mem <= 2 ? 48 : 72) : mem >= 8 ? 128 : 96)) * 1048576 });
    tl.end('file', '大小 ' + (size / 1048576).toFixed(1) + ' MB · ' + Math.ceil(size / CHUNK) + ' 个 20MB 存储分片 · 经 ' + (swOn ? 'Service Worker' : '直连 Worker（SW 未接管）'));
    tl.begin('meta');
    S.mp4 = await openMp4(S.loader, size, { gen: 0 });
    const m = S.mp4, v = m.video;
    tl.end('meta', 'moov 在' + (m.layout.moovAt === 'head' ? '文件开头' : '文件末尾') + '（' + (m.layout.moovSize / 1024).toFixed(0) + ' KB）· ' + (v ? v.codec + (v.info.profile ? ' ' + v.info.profile + ' ' + v.info.bitDepth + '-bit' : '') + ' ' + Math.round(v.width) + '×' + Math.round(v.height) + ' ' + v.fps.toFixed(1) + 'fps' : '无视频') + (m.audio ? ' · ' + m.audio.codec : ''));
    S.duration = m.duration; ui.setDuration(m.duration);
    S.probe = new NetProbe(S.loader);
  }
  function teardownEngine() {
    if (S.engine) { try { S.lastT = S.engine.currentTime(); } catch (_) {} try { S.engine.destroy(); } catch (_) {} S.engine = null; }
    ui.useCanvas(null);
  }
  /** 启动：WebCodecs →（失败）MSE →（失败）错误窗口 */
  async function boot(why) {
    const my = ++S.gen; ui.loading(true, '正在读取视频信息…'); ui.hideError();
    try { await ensureMeta(); }
    catch (e) {
      if (my !== S.gen || S.destroyed) return;
      if (e && (e.code === 'not-mp4' || e.code === 'fragmented')) return bootNative(e);
      return showFail(e, '读取视频信息失败');
    }
    if (my !== S.gen || S.destroyed) return;
    if (!S.mp4.video) { S.wcErr = Object.assign(new Error('文件没有视频轨道'), { code: 'no-video' }); return bootMse(my); }
    try {
      ui.loading(true, '正在初始化解码器…');
      const eng = new WebCodecsEngine({ ...common(), canvas: ui.useCanvas('canvas'), box: ui.stage, video: null });
      S.engine = eng; S.kind = 'webcodecs';
      eng.vr.onFirst = () => { S.tl.end('frame', '首帧已显示'); ui.loading(false); };
      await eng.init();
      if (my !== S.gen || S.destroyed) { eng.destroy(); return; }
      attach(eng);
      if (S.wantPlay) eng.play();
    } catch (e) {
      if (my !== S.gen || S.destroyed) return;
      S.wcErr = e; S.tl.fail('frame', (e && e.message) || String(e)); S.tl.ev('webcodecs-failed', (e && e.code) + ': ' + (e && e.message));
      teardownEngine();
      return bootMse(my);
    }
  }
  async function bootMse(my) {
    ui.loading(true, '正在切换到兼容播放…');
    try {
      const vd = ui.useCanvas('video');
      const eng = new MseEngine({ ...common(), video: vd });
      S.engine = eng; S.kind = 'mse';
      await eng.init();
      if (my !== S.gen || S.destroyed) { eng.destroy(); return; }
      ui.loading(false); attach(eng);
      if (S.wantPlay) eng.play();
    } catch (e) {
      if (my !== S.gen || S.destroyed) return;
      S.mseErr = e; teardownEngine();
      if (S.audioDeadFallback) { // 音频无法输出才触发的 MSE 尝试失败：回到“有画面、无声音”的 WebCodecs，而不是弹错误
        S.audioDeadFallback = false; return bootVideoOnly(my);
      }
      showFail(e, '无法播放该视频');
    }
  }
  async function bootVideoOnly(my) {
    try {
      S.audio.destroy(); S.audio = null;
      const eng = new WebCodecsEngine({ ...common(), audio: null, canvas: ui.useCanvas('canvas'), box: ui.stage, video: null });
      S.engine = eng; S.kind = 'webcodecs';
      eng.vr.onFirst = () => { S.tl.end('frame', '首帧已显示'); ui.loading(false); };
      await eng.init(); attach(eng); ui.notice('此设备无法输出声音，已继续播放画面（' + (S.audioReason || '') + '）', 6000);
      if (S.wantPlay) eng.play();
    } catch (e) { showFail(e, '无法播放该视频'); }
  }
  async function bootNative(why) {
    const my = S.gen;
    try {
      ui.loading(true, '正在加载…');
      const vd = ui.useCanvas('video');
      const eng = new NativeEngine({ ...common(), video: vd, url });
      S.engine = eng; S.kind = 'native'; await eng.init();
      if (my !== S.gen || S.destroyed) { eng.destroy(); return; }
      ui.loading(false); attach(eng); if (S.wantPlay) eng.play();
    } catch (e) { S.mseErr = e; S.wcErr = why; teardownEngine(); showFail(e, '无法播放该文件'); }
  }
  function attach(eng) {
    ui.attach(eng, {
      seek: (t) => { S.engine && S.engine.seek(t); }, play: () => { S.wantPlay = true; unlock(); S.engine && S.engine.play(); }, pause: () => { S.wantPlay = false; S.engine && S.engine.pause(); },
      volume: (v, m) => { S.volume = v; S.muted = m; ls('gp_volume', String(v)); ls('gp_muted', m ? '1' : '0'); S.engine && S.engine.setVolume(v, m); unlock(); },
      rate: (r) => { S.rate = r; S.engine && S.engine.setRate(r); },
      retry: () => restart('retry'), download: () => { if (o.downloadUrl) { const a = document.createElement('a'); a.href = o.downloadUrl; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); } },
    }, { volume: S.volume, muted: S.muted, tl: S.tl, probe: S.probe, loader: S.loader, mp4: S.mp4, getKind: () => S.kind, notices: () => S.notices });
    ui.setDuration(eng.duration || S.mp4.duration);
    S.probe && S.probe.start();
  }
  function onFatal(err, eng) {
    if (S.destroyed || eng !== S.engine) return;
    const t = (() => { try { return eng.currentTime(); } catch (_) { return S.lastT; } })();
    S.startTime = t; S.wantPlay = eng.wantPlay || S.state === 'playing' || S.state === 'buffering'; S.rate = S.rate || 1;
    S.tl.ev('fatal:' + S.kind, err && err.message);
    if (S.kind === 'webcodecs') { S.wcErr = err; teardownEngine(); const my = ++S.gen; ui.loading(true, '正在切换到兼容播放…'); bootMse(my); }
    else { S.mseErr = err; teardownEngine(); showFail(err, '播放出错'); }
  }
  function onAudioDead(reason) {
    if (S.destroyed || S.kind !== 'webcodecs' || S.audioDeadHandled) return;
    S.audioDeadHandled = true; S.audioReason = reason;
    S.tl.ev('audio-dead', reason);
    // 视频继续（静音）。有音轨时尝试 MSE 获得声音；MSE 失败则回到有画面无声音的 WebCodecs
    const eng = S.engine; S.startTime = eng.currentTime(); S.wantPlay = eng.wantPlay;
    S.wcErr = Object.assign(new Error('WebCodecs 音频不可用：' + reason), { code: 'audio-dead' }); S.audioDeadFallback = true;
    teardownEngine(); const my = ++S.gen; ui.loading(true, '正在切换以恢复声音…'); bootMse(my);
  }
  function reason(e) { return e ? ((e.code ? '[' + e.code + '] ' : '') + (e.message || String(e))) : ''; }
  function showFail(e, title) {
    ui.loading(false);
    const lines = [];
    if (S.wcErr && S.wcErr !== e) lines.push('WebCodecs：' + reason(S.wcErr));
    if (S.mseErr && S.mseErr !== e) lines.push('MSE：' + reason(S.mseErr));
    lines.push((S.mseErr === e ? (S.kind === 'native' ? '原生播放：' : 'MSE：') : '') + reason(e));
    const hevc = S.mp4 && S.mp4.video && S.mp4.video.configType === 'hvcC';
    const tip = hevc ? '这是 H.265 / HEVC 视频。若设备或浏览器没有 HEVC 解码能力（例如未安装 Windows 的 HEVC 扩展），WebCodecs 与 MSE 都无法解码；可以下载后用本地播放器观看。' : '';
    ui.showError(title, lines, tip, { retry: () => restart('retry'), download: () => o.downloadUrl && window.open(o.downloadUrl, '_blank') });
    S.tl.ev('error', lines.join(' | '));
  }
  function restart() { teardownEngine(); S.wcErr = S.mseErr = null; S.audioDeadHandled = false; S.mp4 = S.mp4 && S.mp4; S.tl = new Timeline(); if (S.loader) { S.loader.destroy(); S.loader = null; S.mp4 = null; } if (!S.audio || !S.audio.ctx) { S.audio = new AudioRenderer().prepare(); } boot(); }

  ui.onGesture(unlock);
  ui.setNameTitle && ui.setNameTitle(o.name);
  boot();
  return {
    destroy() { S.destroyed = true; S.gen++; if (S.probe) S.probe.stop(); teardownEngine(); if (S.audio) { try { S.audio.destroy(); } catch (_) {} } if (S.loader) S.loader.destroy(); ui.destroy(); },
    setPoster() { /* 0.1.6：加载期间不显示缩略图（首帧出现前统一使用播放器背景 + 居中加载动画） */ },
    getTimeline: () => S.tl,
  };
}
