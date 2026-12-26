/* ================= 播放器状态机（纯函数，便于测试） =================
 * 每个播放会话有唯一 sid；事件带 sid，不属于当前会话的事件（上一个视频 / 上一次打开遗留的 loadedmetadata、canplay、seeked、error…）一律忽略。
 * 状态：idle / loading-metadata / loading-first-frame / ready / playing / buffering / seeking / paused / unsupported / error */
var PS_SPIN = { 'loading-metadata': 1, 'loading-first-frame': 1, buffering: 1, seeking: 1 };
function psNew(sid) { return { sid: sid, state: 'idle', want: false, started: false, meta: false, first: false, needClick: false, seekGen: 0, target: -1, recoveries: 0, fx: '', err: '', audioOnly: false, waits: 0, slow: false }; }
function psClassify(code) { // MediaError.code
  return code === 4 ? 'src' : (code === 3 ? 'decode' : (code === 2 ? 'network' : (code === 1 ? 'aborted' : 'unknown')));
}
function psReduce(s, ev) {
  if (ev.sid !== undefined && ev.sid !== s.sid) return s; // 旧会话的事件
  var n = {}, k; for (k in s) n[k] = s[k];
  n.fx = '';
  if (s.state === 'unsupported' && ev.t !== 'open' && ev.t !== 'retry' && ev.t !== 'error') { // 已判定视频轨不可解码：后续播放事件只更新标记，不把界面改回“播放中”
    if (ev.t === 'playing') n.started = true;
    if (ev.t === 'seeking') { n.seekGen++; n.target = ev.time; }
    return n;
  }
  switch (ev.t) {
    case 'open': n.state = 'loading-metadata'; n.want = !!ev.autoplay; break;
    case 'metadata':
      n.meta = true; n.slow = false;
      if (n.state === 'loading-metadata') n.state = 'loading-first-frame';
      break;
    case 'loadeddata':
      n.first = true; n.slow = false;
      if (n.state === 'loading-metadata' || n.state === 'loading-first-frame') n.state = n.want && !n.needClick ? 'loading-first-frame' : 'ready';
      break;
    case 'canplay':
      n.slow = false;
      if (ev.playingNow && (n.state === 'loading-metadata' || n.state === 'loading-first-frame' || n.state === 'buffering' || n.state === 'seeking')) { n.state = 'playing'; n.started = true; }
      else if (!ev.playingNow && !n.want && (n.state === 'loading-metadata' || n.state === 'loading-first-frame')) n.state = 'ready';
      break;
    case 'play-requested': n.want = true; n.needClick = false; break;
    case 'play-rejected':
      if (ev.name === 'NotAllowedError') { n.want = false; n.needClick = true; n.state = n.first || n.meta ? 'ready' : n.state; }
      else if (ev.name === 'NotSupportedError') { n.state = 'error'; n.err = '浏览器无法播放此视频（不支持的格式或编码）'; }
      // AbortError：play() 被后来的 load() / seek 打断，属于正常现象，不是错误
      break;
    case 'playing': n.state = 'playing'; n.started = true; n.want = true; n.needClick = false; n.slow = false; break;
    case 'pause': if (n.state === 'playing' || n.state === 'buffering') { n.state = 'paused'; n.want = false; } break;
    case 'ended': n.state = 'paused'; n.want = false; break;
    case 'waiting': n.waits++; if (n.state === 'playing') n.state = 'buffering'; break;
    case 'seeking': n.seekGen++; n.target = ev.time; if (n.meta && n.state !== 'unsupported' && n.state !== 'error') n.state = 'seeking'; break;
    case 'seeked':
      if (ev.gen !== undefined && ev.gen !== n.seekGen) break; // 过期代数的 seeked：连续拖动时只有最后一次有效，旧的完成事件不能改变状态 / 清除目标
      if (n.state === 'seeking') n.state = ev.playingNow ? 'playing' : (n.want ? 'buffering' : (n.started ? 'paused' : 'ready'));
      n.target = -1;
      break;
    case 'stall': if (n.state !== 'playing' && n.state !== 'paused' && n.state !== 'ready') { if (ev.level === 'hard') { n.state = 'error'; n.err = ev.msg || '长时间没有收到数据，请检查网络后重试'; } else n.slow = true; } break;
    case 'unsupported-video': n.state = 'unsupported'; n.err = ev.msg || ''; n.audioOnly = !!ev.audioOk; n.want = false; break;
    case 'error': {
      var kind = psClassify(ev.code);
      if (kind === 'aborted') break;
      if (kind === 'src' && ev.codecBad) { n.state = 'unsupported'; n.err = ev.msg || ''; break; }
      if ((kind === 'network' || kind === 'decode' || (kind === 'src' && !ev.codecBad)) && n.recoveries < 2 && n.meta) { n.recoveries++; n.fx = 'recover'; n.state = 'loading-metadata'; break; } // 受控重建：保留目标时间
      n.state = 'error'; n.err = ev.msg || (kind === 'src' ? '浏览器无法播放此视频格式' : '视频加载失败');
      break;
    }
    case 'retry': n.state = 'loading-metadata'; n.err = ''; n.recoveries = 0; n.fx = 'recover'; break;
    default: break;
  }
  return n;
}
/** 看门狗：根据当前状态已持续的毫秒数给出提示级别（soft：显示“仍在等待”，hard：转为错误并提供重试，不会无限转圈） */
function psStallLevel(state, ms) {
  var lim = { 'loading-metadata': [12000, 45000], 'loading-first-frame': [10000, 40000], buffering: [10000, 40000], seeking: [8000, 30000] }[state];
  if (!lim) return '';
  return ms >= lim[1] ? 'hard' : (ms >= lim[0] ? 'soft' : '');
}
function psLabel(s, hasMoovTail) {
  var m = { idle: '', 'loading-metadata': hasMoovTail ? '正在读取视频信息（元数据在文件末尾，需要先读取尾部）…' : '正在读取视频信息…', 'loading-first-frame': '正在加载首帧…', ready: s.needClick ? '浏览器阻止了自动播放，请点击播放' : '就绪', playing: '', buffering: '缓冲中…', seeking: '正在跳转…', paused: '', unsupported: s.err, error: s.err }[s.state] || '';
  if (s.slow && PS_SPIN[s.state]) m += '（比平时慢，仍在等待数据…）';
  return m;
}
/** 拖动代数：连续拖动时只有最后一次是有效的；用它保护所有异步续作（恢复位置、预取提示等） */
function seekTracker() {
  var gen = 0, target = -1;
  return {
    start: function (t) { gen++; target = t; return gen; },
    isCurrent: function (g) { return g === gen; },
    done: function (g) { if (g === gen) target = -1; },
    get gen() { return gen; },
    get target() { return target; },
  };
}
/** 受控重建时应该回到的时间：如果还有未完成的拖动，目标就是最后一次拖动的位置，而不是旧位置 */
function resumeTime(tracker, currentTime) { return tracker.target >= 0 ? tracker.target : (currentTime || 0); }
/** 页面端请求重试的退避：指数 + 0.5–1 倍随机抖动，有上限 */
function backoffMs(a) { return Math.round(Math.min(3000, 250 * Math.pow(2, a)) * (0.5 + Math.random() * 0.5)); }
/* @@PURE-END */
