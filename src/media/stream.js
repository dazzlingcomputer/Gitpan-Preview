/* ================= Gitpan（2.0.1 引入）：MKV / MPEG-TS / 分片 MP4 播放扩展 =================
 * 原播放器只能解析普通 MP4 / MOV。这个模块在浏览器里把其他容器实时“重封装”为分片数据交给 MSE，
 * 不转码。界面、快捷键、播放进度、缩小化等全部沿用原播放器；MP4 / MOV 不经过这里。
 * 由 /gp-stream.js 提供（与 src/vendor/mediabunny.min.js 拼接），只在需要时加载。 */
(function () {
  'use strict';
  var FAMILY = { avc: 'h264', hevc: 'hevc', vp9: 'vp9', vp8: 'vp8', av1: 'av1', aac: 'aac', opus: 'opus', mp3: 'mp3', flac: 'flac', vorbis: 'vorbis', ac3: 'ac3', eac3: 'eac3' };
  var WEBM_ONLY = { vp8: 1, vorbis: 1 }; // 这两种编码只能以 WebM 形式送入 MSE

  /* Chrome 要求同一页面里多路 WebM 的时间原点一致，而封装器写入的是“当前时间”(DateUTC)：
     把该元素原地换成等长的 Void 元素（播放不需要它） */
  function stripWebmDate(b) {
    for (var i = 0; i + 11 <= b.length && i < 4096; i++) {
      if (b[i] === 0x44 && b[i + 1] === 0x61 && b[i + 2] === 0x88) { b[i] = 0xec; b[i + 1] = 0x89; b.fill(0, i + 2, i + 11); break; }
      if (b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75) break; // 到了媒体簇，文件头里没有该元素
    }
    return b;
  }

  /** 按文件头识别容器；返回 null 表示这里不处理（沿用原播放器的错误提示） */
  function sniff(h, errorCode) {
    if (h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3) return 'Matroska / WebM';
    if ((h[0] === 0x47 && h[188] === 0x47 && h[376] === 0x47) || (h[4] === 0x47 && h[196] === 0x47 && h[388] === 0x47)) return 'MPEG-TS';
    if (errorCode === 'fragmented-mp4' || errorCode === 'no-tracks' || errorCode === 'empty-sample-table') return '分片 MP4';
    return null;
  }

  /** 解析器会发出大量很小的读取，而播放器加载器每次读取都会拼接并安排预读：这里按 1MB 对齐缓冲，避免重复开销 */
  function blockReader(loader, size, signal) {
    var BLOCK = 1048576, cache = new Map();
    function block(i) {
      var p = cache.get(i);
      if (p) { cache.delete(i); cache.set(i, p); return p; }
      p = loader.readRange(i * BLOCK, Math.min(size, (i + 1) * BLOCK) - 1, { priority: 1, signal: signal });
      p.catch(function () { if (cache.get(i) === p) cache.delete(i); });
      cache.set(i, p);
      if (cache.size > 16) cache.delete(cache.keys().next().value);
      return p;
    }
    return function (start, end) {
      var a = Math.floor(start / BLOCK), b = Math.floor((end - 1) / BLOCK);
      if (a === b) return block(a).then(function (d) { return d.slice(start - a * BLOCK, end - a * BLOCK); });
      var list = [];
      for (var i = a; i <= b; i++) list.push(block(i));
      return Promise.all(list).then(function (parts) {
        var out = new Uint8Array(end - start);
        parts.forEach(function (d, k) {
          var base = (a + k) * BLOCK;
          out.set(d.subarray(Math.max(0, start - base), Math.min(d.length, end - base)), Math.max(0, base - start));
        });
        return out;
      });
    };
  }

  async function open(ctx) {
    var MB = window.GPMediaLib, loader = ctx.loader, size = loader.getFileInfo().size;
    var head = await loader.readRange(0, Math.min(size, 512) - 1, { priority: 0, signal: ctx.signal });
    var container = sniff(head, ctx.cause && ctx.cause.code);
    if (!container) throw ctx.cause;

    var input = new MB.Input({
      formats: [MB.MATROSKA, MB.WEBM, MB.MPEG_TS, MB.MP4, MB.QTFF],
      source: new MB.CustomSource({
        getSize: function () { return size; },
        read: blockReader(loader, size, ctx.signal),
        maxCacheSize: 16 * 1048576
      })
    });
    var video = null, audios = [];
    try { video = await input.getPrimaryVideoTrack(); audios = await input.getAudioTracks(); }
    catch (e) {
      if (container === '分片 MP4') throw ctx.cause;
      if (e && (e.kind || e.name === 'AbortError' || e.code === 'aborted')) throw e; // 网络 / 取消：保留原始错误
      throw new ctx.Err('container-unsupported', '无法解析此 ' + container + ' 文件：可能不完整或已损坏，请下载后用本地播放器打开', false, e);
    }
    var raw = (video ? [video] : []).concat(audios);
    if (!raw.length && container === '分片 MP4') throw ctx.cause; // 本来就是没有轨道的 MP4：沿用原来的提示
    if (!raw.length) throw new ctx.Err('no-playable-track', container + ' 文件里没有可识别的音视频轨道', false);

    var t0 = Infinity;
    for (var i = 0; i < raw.length; i++) t0 = Math.min(t0, Math.max(0, await raw[i].getFirstTimestamp()));
    var end = await input.getDurationFromMetadata(raw);
    if (!(end > 0)) end = await input.computeDuration(raw);
    var duration = Math.max(0, end - t0);

    var MSE = globalThis.ManagedMediaSource || globalThis.MediaSource, byId = new Map(), byCodec = {}, tracks = [];
    for (var j = 0; j < raw.length; j++) {
      var tr = raw[j], kind = tr === video ? 'video' : 'audio';
      var codecName = await tr.getCodec(), family = FAMILY[codecName] || 'unknown';
      var codec = codecName ? await tr.getCodecParameterString() : '';
      var internal = await tr.getInternalCodecId();
      var config = codecName ? await tr.getDecoderConfig() : null;
      var id = j + 1;
      var mime = codecName === 'mp3' ? 'audio/mpeg' : kind + '/' + (WEBM_ONLY[codecName] ? 'webm' : 'mp4') + '; codecs="' + codec + '"'; // MP3 直接送原始帧
      var info = {
        id: id, kind: kind, duration: duration, bitrate: (await tr.getBitrate()) || 0,
        codec: { family: codec ? family : 'unknown', codec: codec || '', fourcc: String(typeof internal === 'string' || typeof internal === 'number' ? internal : codecName || '?'), profile: '', bitDepth: 8, description: config && config.description }
      };
      if (kind === 'video') {
        info.width = await tr.getDisplayWidth(); info.height = await tr.getDisplayHeight();
        info.rotation = await tr.getRotation(); info.sampleCount = Math.round(duration * 30);
      } else { info.sampleRate = await tr.getSampleRate(); info.channels = await tr.getNumberOfChannels(); }
      tracks.push(info);
      byId.set(id, { info: info, track: tr, kind: kind, codecName: codecName, config: config, mime: mime });
      if (codec) byCodec[codec] = mime;
    }

    var meta = { duration: duration, brands: [container], container: container, fileSize: size, moovOffset: 0, moovSize: 0, moovAtEnd: false, tracks: tracks, fragmented: false };
    var demuxer = {
      stream: true, warnings: [], info: null, t0: t0, input: input, byId: byId,
      init: async function () { demuxer.info = meta; return meta; },
      /* 能力检测沿用原播放器的逻辑；重封装后的数据只走 MSE */
      env: function (env) {
        return Object.assign({}, env, {
          videoDecoder: false, audioDecoder: false, mediaCapabilities: false,
          mediaSource: env.mediaSource && {
            isTypeSupported: function (m) {
              var c = /codecs="([^"]*)"/.exec(m);
              return !!(c && byCodec[c[1]] && MSE && MSE.isTypeSupported(byCodec[c[1]]));
            }
          }
        });
      },
      /** 播放缓存清理：按播放时间估算字节位置（只影响缓存，估算偏差不影响播放） */
      evictOffset: function (t) { return duration > 0 ? Math.max(0, Math.floor(size * (t / duration)) - 48 * 1048576) : 0; },
      createBackend: function (deps) { return new (backendClass(ctx))(deps); }
    };
    return demuxer;
  }

  var cached = null, cachedBase = null;
  function backendClass(ctx) {
    if (cached && cachedBase === ctx.Base) return cached;
    var MB = window.GPMediaLib, Err = ctx.Err, Queue = ctx.Queue, Policy = ctx.Policy;
    var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

    function concat(list) {
      if (list.length === 1) return list[0];
      var n = 0; list.forEach(function (a) { n += a.byteLength; });
      var out = new Uint8Array(n), at = 0;
      list.forEach(function (a) { out.set(a, at); at += a.byteLength; });
      return out;
    }

    /** MP3：MSE 直接接收原始帧（audio/mpeg），不需要封装；按约 0.5 秒一段送入 */
    function rawFeed(chunks) {
      var pending = [], from = null;
      function flush() { if (pending.length) chunks.push(concat(pending)); pending = []; from = null; }
      return {
        out: { finalize: async function () { flush(); }, cancel: async function () { pending = []; } },
        source: { add: async function (p) { if (from === null) from = p.timestamp; pending.push(p.data); if (p.timestamp + p.duration - from >= 0.5) flush(); } }
      };
    }

    /** 一条轨道从某个数据包开始的封装流水线 */
    async function makeFeed(cur, first) {
      var chunks = [];
      function state(out, source) { return { out: out, source: source, chunks: chunks, next: first, added: false, isFirst: true, finished: false, hi: cur.appendedEnd, ready: cur.appendedEnd }; }
      if (cur.spec.mime === 'audio/mpeg') { var r = rawFeed(chunks); return state(r.out, r.source); }
      var webm = /\/webm/.test(cur.spec.mime);
      var target = new MB.StreamTarget(new WritableStream({ write: function (c) { var d = c.data.slice(); chunks.push(webm ? stripWebmDate(d) : d); } }));
      var format = webm
        ? new MB.WebMOutputFormat({ appendOnly: true, minimumClusterDuration: 0.5 })
        : new MB.Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 0.5 });
      var out = new MB.Output({ format: format, target: target });
      var source = cur.spec.kind === 'video' ? new MB.EncodedVideoPacketSource(cur.spec.codecName) : new MB.EncodedAudioPacketSource(cur.spec.codecName);
      if (cur.spec.kind === 'video') out.addVideoTrack(source, { rotation: cur.spec.info.rotation || 0 });
      else out.addAudioTrack(source);
      await out.start();
      return state(out, source);
    }

    function cancelFeed(feed) { if (feed) { try { feed.out.cancel().catch(function () {}); } catch (e) {} } }

    cachedBase = ctx.Base;
    cached = class StreamBackend extends ctx.Base {
      prepare(container) {
        super.prepare(container);
        // iPhone / iPad 只有 ManagedMediaSource，需要关闭远程播放才能打开
        if (globalThis.ManagedMediaSource) this.video.disableRemotePlayback = true;
      }

      async init(startTime) {
        var d = this.d.demuxer, plan = this.d.plan;
        if (!this.video || !this.ms) throw new Err('not-prepared', 'MSE 后端尚未 prepare', false);
        await this.opened;
        if (this.destroyed) return;
        var specs = [plan.videoTrackId, plan.audioTrackId].filter(function (x) { return x !== undefined; }).map(function (id) { return d.byId.get(id); }).filter(Boolean);
        if (!specs.length) throw new Err('no-playable-track', '没有可播放的轨道', false);
        var duration = d.info.duration;
        this.buf = new Policy({ bitrate: duration > 0 ? d.info.fileSize * 8 / duration : 4e6, memoryGB: this.d.memoryGB });
        var MSE = globalThis.ManagedMediaSource || MediaSource;
        for (var i = 0; i < specs.length; i++) {
          var s = specs[i];
          if (!MSE.isTypeSupported(s.mime)) throw new Err('codec-unsupported', 'MSE 不支持 ' + s.mime, false);
          this.cursors.push({
            spec: s, track: { info: { kind: s.kind } }, q: new Queue(this.ms.addSourceBuffer(s.mime), s.kind),
            sink: new MB.EncodedPacketSink(s.track), feed: null, appendedEnd: 0, fragments: 0, quota: 0
          });
        }
        if (duration > 0) { try { this.ms.duration = duration; } catch (e) {} }
        this.d.events.onMetadata && this.d.events.onMetadata();
        var at = Math.max(0, Math.min(startTime, Math.max(0, duration - 0.1)));
        await this.startAt(at);
        if (this.destroyed) return;
        var self = this;
        this.timer = setInterval(function () { self.tick(); }, 250);
        this.video.volume = this.volume; this.video.muted = this.muted;
        if (at > 0) this.video.currentTime = at;
        this.kick();
        await this.waitForData(at, 25000, function () { return self.destroyed; });
      }

      /** 定位到时间 t：视频从它之前最近的关键帧开始，音频对齐到同一时刻 */
      async startAt(t) {
        var d = this.d.demuxer, token = this.startToken = (this.startToken || 0) + 1, self = this;
        var ordered = this.cursors.slice().sort(function (a, b) { return (a.spec.kind === 'video' ? 0 : 1) - (b.spec.kind === 'video' ? 0 : 1); });
        var from = t + d.t0;
        for (var i = 0; i < ordered.length; i++) {
          var cur = ordered[i], video = cur.spec.kind === 'video';
          var pkt = video ? await cur.sink.getKeyPacket(from, { verifyKeyPackets: true }) : await cur.sink.getPacket(from);
          if (!pkt) pkt = video ? await cur.sink.getFirstKeyPacket({ verifyKeyPackets: true }) : await cur.sink.getFirstPacket();
          if (token !== this.startToken || this.destroyed) return;
          if (video && pkt) from = pkt.timestamp;
          cancelFeed(cur.feed);
          cur.appendedEnd = pkt ? Math.max(0, pkt.timestamp - d.t0) : d.info.duration;
          var feed = await makeFeed(cur, pkt);
          if (token !== self.startToken || self.destroyed) { cancelFeed(feed); return; }
          cur.feed = feed;
          if (cur.spec.mime === 'audio/mpeg') await cur.q.setTimestampOffset(cur.appendedEnd, this.fillGen); // 原始帧没有时间戳：指定起点
        }
      }

      /** 取下一段封装好的数据（可能是初始化段或一个媒体分片） */
      async produce(cur, gen) {
        var feed = cur.feed, d = this.d.demuxer;
        while (!feed.chunks.length && !feed.finished) {
          if (this.destroyed || gen !== this.fillGen) return;
          if (feed.added) { // 读取下一个包失败重试时，不能把上一个包重复写入
            feed.next = await cur.sink.getNextPacket(feed.next, cur.spec.kind === 'video' ? { verifyKeyPackets: true } : undefined);
            feed.added = false;
            continue;
          }
          if (!feed.next) { await feed.out.finalize(); feed.finished = true; feed.ready = feed.hi; break; }
          var p = feed.next, ts = Math.max(0, p.timestamp - d.t0);
          var before = feed.hi;
          await feed.source.add(p.clone({ timestamp: ts }), feed.isFirst ? { decoderConfig: cur.spec.config } : undefined);
          feed.isFirst = false; feed.added = true;
          if (feed.chunks.length) feed.ready = before; // 分片在遇到下一个关键帧时输出，不含当前这个包
          feed.hi = Math.max(before, ts + p.duration);
        }
      }

      async pumpOnce() {
        var gen = this.fillGen, video = this.video;
        if (!video || !this.ms) return;
        var self = this;
        while (!this.destroyed && gen === this.fillGen) {
          var now = video.currentTime;
          var need = this.cursors.filter(function (c) { return c.feed && (c.feed.chunks.length || (!c.feed.finished && c.appendedEnd - now < self.buf.aheadSec)); });
          if (!need.length) break;
          var cur = need.reduce(function (a, b) { return a.appendedEnd <= b.appendedEnd ? a : b; }), feed = cur.feed;
          try {
            await this.produce(cur, gen);
            if (this.destroyed || gen !== this.fillGen || cur.feed !== feed) return;
            if (feed.chunks.length) {
              var count = feed.chunks.length;
              await cur.q.append(concat(feed.chunks.slice(0, count)), gen);
              feed.chunks.splice(0, count); // 成功写入后才丢弃，配额不足时可以重试
              cur.appendedEnd = Math.max(cur.appendedEnd, feed.ready);
              cur.fragments++; cur.quota = 0;
              this.sendFirstFrame();
            }
            this.failures = 0; this.buf.relax();
          } catch (err) {
            if (this.destroyed || gen !== this.fillGen || (err && (err.name === 'AbortError' || err.code === 'aborted' || err.code === 'destroyed'))) return;
            if (err && err.code === 'quota-exceeded' && ++cur.quota < 8) {
              this.buf.onQuotaExceeded();
              await this.buf.evictBehind(this.cursors.map(function (c) { return c.q; }), video.currentTime, gen);
              await sleep(250);
              continue;
            }
            var known = err instanceof Err;
            var fatal = known ? !err.retriable : !(err && err.kind);
            var wrapped = known ? err : new Err(err && err.kind ? 'network-error' : 'media-error', String((err && err.message) || err), !fatal, err);
            if (fatal || ++this.failures > 3) { this.d.events.onError(wrapped, true); return; }
            this.d.events.onError(wrapped, false);
            await sleep(500 * this.failures);
          }
        }
        if (!this.destroyed && gen === this.fillGen) this.maybeEnd();
      }

      maybeEnd() {
        var ms = this.ms;
        if (!ms || ms.readyState !== 'open') return;
        if (this.cursors.every(function (c) { return c.feed && c.feed.finished && !c.feed.chunks.length && !c.q.sb.updating && c.q.pending === 0; })) {
          try { ms.endOfStream(); } catch (e) {}
        }
      }

      async seek(t, gen) {
        var video = this.video, self = this;
        if (!video || this.destroyed || !this.cursors.length) return;
        this.latestSeek = gen;
        var stale = function () { return self.destroyed || gen !== self.latestSeek || !self.d.session.isCurrentSeek(gen); };
        var dur = this.d.demuxer.info.duration, at = Math.max(0, Math.min(t, Math.max(0, dur - 0.05)));
        this.fillGen++;
        this.d.loader.cancelObsolete(gen);
        this.cursors.forEach(function (c) { c.q.dropPending(self.fillGen); });
        var have = this.cursors.every(function (c) {
          return c.q.ranges().some(function (r) { return at >= r.start - 0.1 && at < r.end - 0.05 && r.end >= c.appendedEnd - 1.5; });
        });
        if (have) video.currentTime = at;
        else {
          this.cursors.forEach(function (c) { c.q.abortCurrent(); cancelFeed(c.feed); c.feed = null; });
          await Promise.all(this.cursors.map(function (c) { return c.q.whenIdle(); }));
          if (stale()) return;
          try {
            await Promise.all(this.cursors.map(function (c) { return c.q.ranges().length ? c.q.remove(0, 1e9, self.fillGen) : Promise.resolve(); }));
          } catch (e) { if (stale()) return; throw e; }
          if (stale()) return;
          await this.startAt(at);
          if (stale()) return;
          this.ended = false;
          video.currentTime = at;
        }
        this.fillGen++;
        this.kick();
        var since = Date.now();
        for (;;) {
          if (stale()) return;
          if (video.ended || (!video.seeking && video.readyState >= 2 && (this.isBuffered(at) || (at >= dur - 0.1 && this.isBuffered(at - 0.1))))) break;
          if (Date.now() - since > 20000) throw new Err('seek-timeout', 'Seek 超时（数据未能及时到达）', true);
          await sleep(30);
        }
        this.d.events.onSeeked(gen);
      }

      async destroy() {
        this.startToken = (this.startToken || 0) + 1;
        var feeds = this.cursors.map(function (c) { return c.feed; });
        await super.destroy();
        feeds.forEach(cancelFeed);
      }
    };
    return cached;
  }

  window.GPStream = { open: open };
})();
