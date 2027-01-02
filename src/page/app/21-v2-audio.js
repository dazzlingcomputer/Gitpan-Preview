/* ================= 2.0.0：全新音频播放器 ================= */
function latinStr(u) { var s = ''; for (var i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return s; }
function decodeText(u, enc) {
  try { return new TextDecoder(enc === 1 ? 'utf-16' : (enc === 2 ? 'utf-16be' : (enc === 3 ? 'utf-8' : 'windows-1252'))).decode(u).replace(/\u0000+$/, ''); } catch (e) { return latinStr(u); }
}
function be32(u, o) { return ((u[o] << 24) >>> 0) + (u[o + 1] << 16) + (u[o + 2] << 8) + u[o + 3]; }
function syncsafe(u, o) { return (u[o] & 127) * 2097152 + (u[o + 1] & 127) * 16384 + (u[o + 2] & 127) * 128 + (u[o + 3] & 127); }
/** 解析内嵌歌词与标题：ID3v2 USLT / SYLT、FLAC Vorbis Comment、MP4 ©lyr */
async function readTags(url) {
  var out = { lyrics: '', synced: null, title: '', artist: '' };
  async function range(a, b) {
    var r = await fetch(url, { headers: { Range: 'bytes=' + a + '-' + b } });
    if (!r.ok) throw new Error('read');
    return new Uint8Array(await r.arrayBuffer());
  }
  var h = await range(0, 11);
  if (latinStr(h.subarray(0, 3)) === 'ID3') {
    var ver = h[3], size = Math.min(syncsafe(h, 6) + 10, 12 * 1048576), d = await range(0, size - 1), p = 10;
    if (h[5] & 64) p += ver === 4 ? syncsafe(d, p) : be32(d, p) + 4;
    while (p + 10 < d.length) {
      var id = latinStr(d.subarray(p, p + (ver === 2 ? 3 : 4)));
      if (!/^[A-Z0-9]+$/.test(id)) break;
      var len = ver === 2 ? (d[p + 3] << 16) + (d[p + 4] << 8) + d[p + 5] : (ver === 4 ? syncsafe(d, p + 4) : be32(d, p + 4));
      var st = p + (ver === 2 ? 6 : 10), f = d.subarray(st, st + len); p = st + len;
      if (!len) continue;
      var enc = f[0], wide = enc === 1 || enc === 2;
      var term = function (from) { for (var i = from; i < f.length; i += wide ? 2 : 1) if (!f[i] && (!wide || !f[i + 1])) return i + (wide ? 2 : 1); return f.length; };
      if (id === 'TIT2' || id === 'TT2') out.title = decodeText(f.subarray(1), enc);
      else if (id === 'TPE1' || id === 'TP1') out.artist = decodeText(f.subarray(1), enc);
      else if (id === 'USLT' || id === 'ULT') out.lyrics = decodeText(f.subarray(term(4)), enc);
      else if ((id === 'SYLT' || id === 'SLT') && f[4] === 2) {
        var q = term(6), list = [];
        while (q < f.length - 4) { var e = term(q), tx = decodeText(f.subarray(q, e - (wide ? 2 : 1)), enc); if (e + 4 > f.length) break; list.push({ t: be32(f, e) / 1000, s: tx.trim() }); q = e + 4; }
        if (list.length) out.synced = list;
      }
    }
  } else if (latinStr(h.subarray(0, 4)) === 'fLaC') {
    var off = 4;
    for (var n = 0; n < 32; n++) {
      var bh = await range(off, off + 3), type = bh[0] & 127, bl = (bh[1] << 16) + (bh[2] << 8) + bh[3];
      if (type === 4) {
        var c = await range(off + 4, off + 3 + bl), dv = new DataView(c.buffer), o = 4 + dv.getUint32(0, true), cnt = dv.getUint32(o, true); o += 4;
        for (var i = 0; i < cnt && o < c.length; i++) {
          var l = dv.getUint32(o, true), kv = decodeText(c.subarray(o + 4, o + 4 + l), 3); o += 4 + l;
          var eq = kv.indexOf('='), k = kv.slice(0, eq).toUpperCase(), v = kv.slice(eq + 1);
          if (k === 'LYRICS' || k === 'UNSYNCEDLYRICS') out.lyrics = v; else if (k === 'TITLE') out.title = v; else if (k === 'ARTIST') out.artist = v;
        }
      }
      if (bh[0] & 128 || type === 4) break;
      off += 4 + bl;
    }
  } else if (latinStr(h.subarray(4, 8)) === 'ftyp') {
    var pos = 0;
    for (var j = 0; j < 24; j++) {
      var box = await range(pos, pos + 15), sz = be32(box, 0);
      if (sz === 1) sz = be32(box, 8) * 4294967296 + be32(box, 12);
      if (latinStr(box.subarray(4, 8)) === 'moov') {
        var mv = await range(pos, pos + Math.min(sz, 12 * 1048576) - 1), s = latinStr(mv);
        var tag = function (name) { var a = s.indexOf(name); if (a < 0) return ''; var at = a + 4; if (s.substr(at + 4, 4) !== 'data') return ''; var ln = be32(mv, at); return decodeText(mv.subarray(at + 16, at + ln), 3); };
        out.lyrics = tag('\u00a9lyr'); out.title = tag('\u00a9nam'); out.artist = tag('\u00a9ART');
        break;
      }
      if (!sz) break;
      pos += sz;
    }
  }
  return out;
}
function parseLrc(text) {
  var out = [], plain = [];
  String(text).split(/\r\n|\r|\n/).forEach(function (line) {
    var re = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g, m, times = [];
    while ((m = re.exec(line))) times.push(+m[1] * 60 + parseFloat(m[2].replace(':', '.')));
    var s = line.replace(/\[[^\]]*\]/g, '').trim();
    if (times.length) times.forEach(function (t) { out.push({ t: t, s: s }); });
    else if (s) plain.push({ t: -1, s: s });
  });
  return out.length ? out.sort(function (a, b) { return a.t - b.t; }) : plain;
}
async function coverBlob(it, url) {
  var ext = extOf(it.n);
  if (!AUDIO_COVER_EXT[ext]) return null;
  var raw = await audioCover(bufReader({ url: url, size: it.s }, new AbortController().signal), it.s, ext);
  return raw && raw.length > 16 ? new Blob([raw], { type: coverMime(raw) }) : null;
}
function dominant(img) {
  var c = mkCanvas(24, 24), g = c.getContext('2d'); g.drawImage(img, 0, 0, 24, 24);
  var d = g.getImageData(0, 0, 24, 24).data, r = 0, gg = 0, b = 0, w = 0;
  for (var i = 0; i < d.length; i += 4) { var mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]), k = (mx - mn) + 8; r += d[i] * k; gg += d[i + 1] * k; b += d[i + 2] * k; w += k; }
  return 'rgb(' + Math.round(r / w) + ',' + Math.round(gg / w) + ',' + Math.round(b / w) + ')';
}
var PLAY_MODE_LIST = [['loop', 'repeat', '列表循环'], ['one', 'repeat1', '单曲循环'], ['shuffle', 'shuffle', '列表随机'], ['off', 'noswitch', '禁用切换']];
function playMode() { var m = (S.share && ls('gp_playmode')) || S.cfg.playMode || 'loop'; return PLAY_MODE_LIST.some(function (x) { return x[0] === m; }) ? m : 'loop'; }
var pmSaving = Promise.resolve();
/** 播放模式：立即生效；登录用户写入站点设置（全局），分享页访客只记在本设备 */
function setPlayMode(m) {
  S.cfg.playMode = m;
  if (S.share) { ls('gp_playmode', m); return; }
  clearTimeout(setPlayMode.t);
  setPlayMode.t = setTimeout(function () {
    var v = S.cfg.playMode;
    pmSaving = pmSaving.then(function () { return putConfig({ playMode: v }); }).catch(function () { toast('播放模式保存失败', 'err'); });
  }, 800);
}
/** 挂载播放器；返回清理函数。o = { wrap, it, holder, onSkip(dir, ended), onMedia } */
function audioPlayer(o) {
  var it = o.it, url = fileURL(it.id), dead = false, urls = [], raf = 0, actx = null, analyser = null, lines = [], cur = -1, userScroll = 0;
  // 同一个预览窗口里切歌时复用 <audio>：手机浏览器在后台 / 缩小化状态下也允许它自动续播
  var a = o.holder._au || (o.holder._au = el('audio', { preload: 'auto' })), bound = [];
  function on(ev, fn) { a.addEventListener(ev, fn); bound.push([ev, fn]); }
  /* 默认多线程缓冲：Service Worker 已接管时分段并发读取，并发数按网络情况自动调整（au=1）；否则直接读取 */
  var sid = uid(), key = fileURL(it.id);
  a.src = swCtl() && !it.virt ? url + '&mt=4&au=1&sg=1&cm=' + (DEV.mobile ? 24 : 48) + '&sid=' + sid : url;
  a.playbackRate = 1;
  var vol = parseFloat(ls('gp_volume')); a.volume = vol >= 0 && vol <= 1 ? vol : 1; a.muted = ls('gp_muted') === '1';
  var bg = el('div', { class: 'ap-bg' }), art = el('div', { class: 'ap-art' }, icon('music'));
  var sub = el('div', { class: 'ap-sub', text: fmtSize(it.s) });
  var lyr = el('div', { class: 'ap-lyr' }, el('div', { class: 'ap-none', text: '正在读取歌词…' }));
  var viz = el('canvas', { class: 'ap-viz' });
  var seek = el('input', { type: 'range', class: 'ap-seek', min: '0', max: '1000', value: '0', 'aria-label': '播放进度' });
  var t1 = el('span', { text: '0:00' }), t2 = el('span', { text: '0:00' });
  function btn(ic, label, fn, cls) { return el('button', { class: 'ap-b ' + (cls || ''), type: 'button', title: label, 'aria-label': label, onclick: fn }, icon(ic)); }
  var rates = [.5, .75, 1, 1.25, 1.5, 2], rate = 1;
  var rb = el('button', { class: 'ap-b ap-rate', type: 'button', title: '倍速', text: '1×', onclick: function () { rate = rates[(rates.indexOf(rate) + 1) % rates.length]; a.playbackRate = rate; rb.textContent = rate + '×'; } });
  var mdb = el('button', { class: 'ap-b ap-mode', type: 'button' });
  function paintMode() {
    var x = PLAY_MODE_LIST.filter(function (v) { return v[0] === playMode(); })[0];
    mdb.innerHTML = ''; mdb.appendChild(icon(x[1])); mdb.title = '播放模式：' + x[2]; mdb.setAttribute('aria-label', '播放模式：' + x[2]); mdb.dataset.mode = x[0];
  }
  mdb.onclick = function () {
    var i = PLAY_MODE_LIST.map(function (v) { return v[0]; }).indexOf(playMode()), n = PLAY_MODE_LIST[(i + 1) % PLAY_MODE_LIST.length];
    setPlayMode(n[0]); paintMode(); toast(n[2], 'ok', 1400);
  };
  paintMode();
  var vr = el('input', { type: 'range', min: '0', max: '1', step: '0.02', 'aria-label': '音量' }); vr.value = a.muted ? 0 : a.volume;
  vr.oninput = function () { a.volume = +vr.value; a.muted = false; };
  var volw = el('div', { class: 'ap-vol' }, btn('vol', '音量', function () { if (matchMedia('(max-width:700px)').matches) volw.classList.toggle('open'); else { a.muted = !a.muted; vr.value = a.muted ? 0 : a.volume; } }), el('div', { class: 'ap-volp' }, vr));
  on('volumechange', function () { ls('gp_volume', String(a.volume)); ls('gp_muted', a.muted ? '1' : '0'); volw.classList.toggle('mute', a.muted || !a.volume); });
  var vizOn = ls('gp_viz') === '1';
  var vb = btn('wave', '音频可视化', function () { vizOn = !vizOn; ls('gp_viz', vizOn ? '1' : '0'); paintViz(); }, 'ap-vizb');
  var pb = btn('play', '播放 / 暂停', function () { toggle(); }, 'ap-play');
  var root = el('div', { class: 'ap' }, bg,
    el('div', { class: 'ap-main' }, el('div', { class: 'ap-left' }, art, sub), lyr),
    viz,
    el('div', { class: 'ap-bar' },
      el('div', { class: 'ap-row' }, el('div', { class: 'ap-pwrap' }, el('div', { class: 'ap-tools' }, rb, mdb, volw, vb), el('div', { class: 'ap-prog' }, t1, seek, t2)),
        el('div', { class: 'ap-ctl' }, btn('prev', '上一首', function () { o.onSkip(-1); }), pb, btn('next', '下一首', function () { o.onSkip(1); })))));
  o.wrap.appendChild(root);
  function setupViz() {
    if (actx) return;
    if (a._actx) { actx = a._actx; analyser = a._an; return; } // 复用的 <audio> 只能接入一次
    if (!vizOn) return;
    try {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      var src = actx.createMediaElementSource(a); analyser = actx.createAnalyser(); analyser.fftSize = 256; analyser.smoothingTimeConstant = .82;
      src.connect(analyser); analyser.connect(actx.destination);
      a._actx = actx; a._an = analyser;
    } catch (e) { actx = null; }
  }
  function paintViz() {
    vb.classList.toggle('on', vizOn); viz.classList.toggle('on', vizOn);
    cancelAnimationFrame(raf);
    if (!vizOn) return;
    if (!a.paused) { setupViz(); if (actx) actx.resume(); }
    var data = new Uint8Array(128);
    (function frame(ts) {
      if (dead || !vizOn) return;
      raf = requestAnimationFrame(frame);
      if (viz.closest('.mask.gone')) return; // 缩小化后看不见：不绘制
      var w = viz.clientWidth, h = viz.clientHeight, g = viz.getContext('2d');
      if (viz.width !== w || viz.height !== h) { viz.width = w; viz.height = h; }
      g.clearRect(0, 0, w, h);
      if (analyser) analyser.getByteFrequencyData(data);
      [[.35, 1], [.6, .68], [.9, .42]].forEach(function (layer, li) {
        g.beginPath(); g.moveTo(0, h);
        var N = 32;
        for (var i = 0; i <= N; i++) {
          var v = analyser && !a.paused ? data[(i * 2 + li * 3) % 96] / 255 : 0.03;
          var y = h - v * h * layer[1] - 3 - Math.sin((ts || 0) / 600 + i * .7 + li) * 2;
          var x = i / N * w;
          if (!i) g.lineTo(0, y); else g.quadraticCurveTo(x - w / N / 2, y, x, y);
        }
        g.lineTo(w, h); g.closePath(); g.fillStyle = 'rgba(255,255,255,' + (.08 + li * .07) + ')'; g.fill();
      });
    })();
  }
  function toggle() { if (a.paused) a.play().catch(function () {}); else a.pause(); }
  function paintPlay() { pb.innerHTML = ''; pb.appendChild(icon(a.paused ? 'play' : 'pause')); root.classList.toggle('playing', !a.paused); }
  on('play', function () { paintPlay(); if (vizOn) setupViz(); if (a._actx) { setupViz(); actx.resume(); } });
  on('pause', paintPlay);
  on('ended', function () {
    var m = playMode();
    if (m === 'off') return;
    if (m === 'one' || !o.onSkip(1, true)) { a.currentTime = 0; a.play().catch(function () {}); } // 单曲循环 / 列表里只有这一首
  });
  on('loadedmetadata', function () { t2.textContent = fmtDur(a.duration); });
  on('error', function () {
    if (dead || !a.getAttribute('src')) return;
    if (a.src.indexOf('&mt=') > 0) { // 多线程读取失败：退回浏览器直接读取，保持位置
      var at = a.currentTime; a.src = url; a.addEventListener('loadedmetadata', function () { if (!dead && at) a.currentTime = at; a.play().catch(function () {}); }, { once: true });
      return;
    }
    toast('无法播放这个音频', 'err');
  });
  var dragging = false;
  seek.addEventListener('input', function () { dragging = true; if (a.duration) t1.textContent = fmtDur(a.duration * seek.value / 1000); seek.style.setProperty('--p', seek.value / 10 + '%'); });
  seek.addEventListener('change', function () { dragging = false; if (a.duration) a.currentTime = a.duration * seek.value / 1000; });
  on('timeupdate', function () {
    if (!dragging && a.duration) { seek.value = String(a.currentTime / a.duration * 1000); seek.style.setProperty('--p', a.currentTime / a.duration * 100 + '%'); t1.textContent = fmtDur(a.currentTime); }
    var i = -1;
    while (i + 1 < lines.length && lines[i + 1].t >= 0 && lines[i + 1].t <= a.currentTime + .15) i++;
    if (i !== cur) {
      if (cur >= 0 && lines[cur]) lines[cur].el.classList.remove('on');
      cur = i;
      if (i >= 0) { var e = lines[i].el; e.classList.add('on'); if (Date.now() - userScroll > 3000) lyr.scrollTo({ top: e.offsetTop - lyr.clientHeight * .4, behavior: 'smooth' }); }
    }
  });
  lyr.addEventListener('wheel', function () { userScroll = Date.now(); }, { passive: true });
  lyr.addEventListener('touchmove', function () { userScroll = Date.now(); }, { passive: true });
  var coverImg = null;
  if (o.onMedia) o.onMedia({ kind: 'audio', progress: function () { return a.duration ? a.currentTime / a.duration : 0; }, playing: function () { return !a.paused; }, image: function () { return coverImg; } });
  function setCover(u) {
    var img = el('img', { alt: '' });
    img.onload = function () { if (dead) return; coverImg = img; art.innerHTML = ''; art.appendChild(img); bg.style.backgroundImage = 'url("' + u + '")'; try { root.style.setProperty('--cov', dominant(img)); } catch (e) {} root.classList.add('hascov'); };
    img.src = u;
  }
  coverBlob(it, url).then(function (b) { if (!b || dead) return; var u = URL.createObjectURL(b); urls.push(u); setCover(u); }).catch(function () {});
  readTags(url).then(function (tags) {
    if (dead) return;
    if (tags.artist || tags.title) sub.textContent = [tags.title, tags.artist].filter(Boolean).join(' — ');
    var list = tags.synced || (tags.lyrics ? parseLrc(tags.lyrics) : []);
    showLyrics(list);
  }).catch(function () { if (!dead) showLyrics([]); });
  function showLyrics(list) {
    lyr.innerHTML = ''; lines = []; cur = -1;
    if (!list.length) { lyr.appendChild(el('div', { class: 'ap-none', text: '暂无歌词' })); root.classList.add('nolyr'); return; }
    list.forEach(function (l) {
      var e = el('button', { class: 'ap-l' + (l.t < 0 ? ' plain' : ''), type: 'button', text: l.s || '♪', onclick: function () { if (l.t >= 0) { a.currentTime = l.t; userScroll = 0; a.play().catch(function () {}); } } });
      lines.push({ t: l.t, el: e }); lyr.appendChild(e);
    });
  }
  function onKey(e) {
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
    if (MINI.mask && MINI.mask.contains(root)) return;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
  }
  document.addEventListener('keydown', onKey);
  paintViz();
  paintPlay();
  var unbind = progressBind({ id: it.id, media: { time: function () { return a.currentTime; }, duration: function () { return isFinite(a.duration) ? a.duration : 0; }, seek: function (t) { a.currentTime = t; }, playing: function () { return !a.paused && !a.seeking; } } });
  if (ls('gp_autoplay') !== '0') a.play().catch(function () {});
  return function () {
    unbind(); // 先记录进度，再释放
    dead = true; cancelAnimationFrame(raf); document.removeEventListener('keydown', onKey);
    bound.forEach(function (b) { a.removeEventListener(b[0], b[1]); });
    a.pause(); a.removeAttribute('src'); a.load();
    swPost({ t: 'release', k: fileURL(it.id), sid: sid });
    urls.forEach(URL.revokeObjectURL);
  };
}
