/* ================= 视频编码兼容性（0.1.3b） =================
 * 目标：HEVC 等浏览器无法解码的视频，不能“只有声音、一直转圈”。判断依据（按可信度）：
 *   1) MediaCapabilities.decodingInfo（带分辨率 / 位深 / HDR 配置）   2) canPlayType(video/mp4; codecs="…")   3) 播放后 videoWidth === 0
 * 绝不通过改写 MIME / Codec 字符串去“假装” HEVC 变成 H.264；Gitpan 不转码。 */
var FAMILY_NAME = { h264: 'H.264 / AVC', hevc: 'HEVC / H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4 Visual', prores: 'Apple ProRes', encrypted: '加密（DRM）', unknown: '未知编码' };
function trackLabel(t) {
  if (!t) return '';
  var p = [FAMILY_NAME[t.family] || t.fourcc || '未知编码'];
  if (t.family === 'hevc' || t.family === 'av1' || t.family === 'vp9') p.push(t.bitDepth + '-bit');
  if (t.hdr) p.push(t.hdr === 'DolbyVision' ? 'Dolby Vision' : (t.hdr === 'PQ' ? 'HDR10 / PQ' : 'HLG HDR'));
  if (t.w && t.h) p.push(Math.round(t.w) + '×' + Math.round(t.h));
  if (t.codec && t.codec !== t.fourcc) p.push(t.codec);
  return p.join(' · ');
}
/**
 * 评估视频轨能否在当前浏览器解码。env = { canPlayType(type), decodingInfo(config) }（可注入，便于测试）。
 * 返回 { state: 'supported' | 'maybe' | 'unsupported' | 'unknown' | 'none', how, label, detail }
 */
async function assessVideo(track, env, fps) {
  if (!track) return { state: 'none', how: '', label: '', detail: '没有视频轨' };
  var label = trackLabel(track);
  if (track.family === 'encrypted') return { state: 'unsupported', how: 'drm', label: label, detail: '视频轨受 DRM 加密保护，无法在网页中解码播放。' };
  if (track.family === 'unknown' || !track.codec) return { state: 'unknown', how: '', label: label, detail: '无法识别的视频编码（' + (track.fourcc || '?') + '），将交给浏览器尝试播放。' };
  var mime = 'video/mp4; codecs="' + track.codec + '"';
  var cpt = '';
  try { cpt = env.canPlayType ? env.canPlayType(mime) : ''; } catch (e) {}
  var di = null;
  if (env.decodingInfo) {
    try {
      var cfg = { type: 'file', video: { contentType: mime, width: Math.round(track.w) || 1920, height: Math.round(track.h) || 1080, bitrate: 8e6, framerate: fps || 30 } };
      if (track.hdr === 'PQ') { cfg.video.transferFunction = 'pq'; cfg.video.colorGamut = 'rec2020'; }
      else if (track.hdr === 'HLG') { cfg.video.transferFunction = 'hlg'; cfg.video.colorGamut = 'rec2020'; }
      di = await env.decodingInfo(cfg);
    } catch (e) { di = null; }
  }
  if (di && di.supported === false) return { state: 'unsupported', how: 'mediacapabilities', label: label, detail: unsupportedHelp(track) };
  if (di && di.supported) return { state: 'supported', how: 'mediacapabilities', label: label, detail: '', smooth: !!di.smooth, efficient: !!di.powerEfficient };
  if (cpt === '') return { state: 'unsupported', how: 'canPlayType', label: label, detail: unsupportedHelp(track) };
  return { state: cpt === 'probably' ? 'supported' : 'maybe', how: 'canPlayType', label: label, detail: '' };
}
function unsupportedHelp(t) {
  var name = FAMILY_NAME[t.family] || t.fourcc;
  var s = '此视频的画面轨道（' + trackLabel(t) + '）当前浏览器无法解码，所以只能听到声音、看不到画面。';
  if (t.family === 'hevc') s += '可以尝试：① 使用支持 HEVC 的浏览器（Safari；新版 Chrome / Edge 在有硬件解码的电脑上通常可用）；② Windows 上安装“HEVC 视频扩展”并确认显卡支持；③ 下载原文件，用本地播放器（VLC、PotPlayer 等）播放。' + (t.bitDepth > 8 || t.hdr ? '该视频为 ' + t.bitDepth + '-bit' + (t.hdr ? ' HDR' : '') + '，对解码器要求更高，部分设备只支持普通 8-bit HEVC。' : '');
  else if (t.family === 'av1') s += '请使用较新的 Chrome / Edge / Firefox，或下载原文件播放。';
  else s += '请下载原文件，用本地播放器播放。';
  return s + ' Gitpan 不会也无法在服务端转码。';
}
/** 播放后仍然没有画面（videoWidth === 0）但有声音 / 时间在走：视频轨没有被解码 */
function noPictureAfterPlay(vd) { return vd.readyState >= 2 && vd.videoWidth === 0 && vd.duration > 0; }

