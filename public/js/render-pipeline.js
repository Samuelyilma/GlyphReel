/*
 * GlyphReel - offline frame-by-frame render pipeline
 * ------------------------------------------------------------------
 * Renders one frame at a time (never in real time), so slow machines stay
 * responsive and the output is frame-accurate:
 *
 *   seek hidden video -> draw glyphs into an offscreen canvas -> toBlob
 *   -> POST the image to the server -> FFmpeg turns the images into MP4
 *
 * PNG is used for High/Ultra and high-quality JPEG for Low/Medium.
 */

'use strict';

(function () {
  // Image format, JPEG quality and H.264 quality for each level.
  const FORMATS = {
    low:    { mime: 'image/jpeg', quality: 0.92, crf: 26 },
    medium: { mime: 'image/jpeg', quality: 0.94, crf: 23 },
    high:   { mime: 'image/png',  quality: undefined, crf: 20 },
    ultra:  { mime: 'image/png',  quality: undefined, crf: 18 }
  };

  class CancelledError extends Error {
    constructor() { super('Render cancelled'); this.name = 'CancelledError'; }
  }

  class RenderPipeline {
    constructor(state, sourceVideo, callbacks) {
      this.state = state;
      this.video = sourceVideo;
      this.cb = callbacks || {};
      this.cancelled = false;
      this.controller = new AbortController();
      this.jobId = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      this.thumbUrl = null;

      // A second, off-screen renderer uses the same settings object as the
      // live preview, so the export looks exactly like what the user saw.
      this.canvas = document.createElement('canvas');
      const R = window.GlyphRenderer;
      try {
        this.renderer = new R.GlyphRenderer(this.canvas, state, sourceVideo);
      } catch (_) {
        this.renderer = new R.GlyphRenderer2D(this.canvas, state, sourceVideo);
      }
      // Exports always use the Glyph/Cutout composite, even if the user was
      // looking at Original in the preview when they hit Render.
      this.renderer.forceGlyph = true;
    }

    // Wait until the hidden source video has decoded a frame.
    waitReady() {
      const v = this.video;
      if (v.readyState >= 2 && v.videoWidth) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error('The video could not be decoded.')); }, 10000);
        const ok = () => { cleanup(); resolve(); };
        const bad = () => { cleanup(); reject(new Error('The video could not be decoded.')); };
        function cleanup() { clearTimeout(timer); v.removeEventListener('loadeddata', ok); v.removeEventListener('error', bad); }
        v.addEventListener('loadeddata', ok);
        v.addEventListener('error', bad);
      });
    }

    // Seek to an exact time and wait for the browser to finish decoding it.
    seek(time) {
      const v = this.video;
      const target = Math.max(0, Math.min(v.duration || 0, time));
      if (Math.abs(v.currentTime - target) < 0.0001) return Promise.resolve();
      return new Promise(resolve => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          v.removeEventListener('seeked', finish);
          resolve();
        };
        const timer = setTimeout(finish, 5000); // never hang on a stubborn seek
        v.addEventListener('seeked', finish);
        try { v.currentTime = target; } catch (_) { finish(); }
      });
    }

    async post(route, body, headers) {
      const res = await fetch(route, {
        method: 'POST',
        headers: headers || {},
        body,
        signal: this.controller.signal
      });
      let data = {};
      try { data = await res.json(); } catch (_) { /* empty response */ }
      if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
      return data;
    }

    postJson(route, object) {
      return this.post(route, JSON.stringify(object), { 'Content-Type': 'application/json' });
    }

    async captureFrame(time, format) {
      await this.seek(time);
      if (this.cancelled) throw new CancelledError();
      this.renderer.render();
      return new Promise(resolve => this.canvas.toBlob(resolve, format.mime, format.quality));
    }

    // Main loop. `options`:
    //   file, quality, width, height, fps, startFrame, frameCount,
    //   filename, keepAudio
    async run(options) {
      const format = FORMATS[options.quality] || FORMATS.high;
      this.renderer.resize(options.width, options.height);
      await this.waitReady();
      // Rebuild the mask for this output aspect so it matches the preview.
      this.renderer.setShape();

      if (this.cb.onPhase) this.cb.onPhase('Uploading source video…');
      await this.post('/api/render/source', options.file, {
        'Content-Type': 'application/octet-stream',
        'x-job-id': this.jobId,
        'x-filename': options.file.name || 'video.mp4'
      });
      if (this.cancelled) throw new CancelledError();

      if (this.cb.onPhase) this.cb.onPhase('Starting encoder…');
      await this.postJson('/api/render/start', {
        jobId: this.jobId,
        filename: options.filename,
        fps: options.fps,
        frameCount: options.frameCount,
        keepAudio: options.keepAudio,
        crf: format.crf
      });

      const started = Date.now();
      for (let i = 0; i < options.frameCount; i++) {
        if (this.cancelled) throw new CancelledError();

        const time = (options.startFrame + i) / options.fps;
        const blob = await this.captureFrame(time, format);
        if (!blob) throw new Error('Could not export frame ' + i);
        if (this.cancelled) throw new CancelledError();

        await this.post('/api/render/frame', blob, {
          'Content-Type': format.mime,
          'x-job-id': this.jobId
        });

        // A fresh thumbnail every few frames keeps the DOM cheap.
        if (i % 5 === 0 && this.cb.onThumb) {
          const url = URL.createObjectURL(blob);
          if (this.thumbUrl) URL.revokeObjectURL(this.thumbUrl);
          this.thumbUrl = url;
          this.cb.onThumb(url);
        }

        if (this.cb.onProgress) {
          const elapsed = (Date.now() - started) / 1000;
          const doneFrames = i + 1;
          const eta = elapsed > 0.2 ? Math.round((elapsed / doneFrames) * (options.frameCount - doneFrames)) : null;
          this.cb.onProgress({
            percent: Math.round((doneFrames / options.frameCount) * 100),
            frame: doneFrames,
            total: options.frameCount,
            eta
          });
        }
      }

      if (this.cb.onPhase) this.cb.onPhase('Finalising MP4…');
      const result = await this.postJson('/api/render/finish', { jobId: this.jobId });
      return result;
    }

    cancel() {
      if (this.cancelled) return;
      this.cancelled = true;
      try { this.controller.abort(); } catch (_) { /* fine */ }
      // keepalive so the cleanup request still goes out if the page closes.
      fetch('/api/render/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: this.jobId }),
        keepalive: true
      }).catch(() => {});
    }

    dispose() {
      try { this.renderer.destroy(); } catch (_) { /* fine */ }
      if (this.thumbUrl) URL.revokeObjectURL(this.thumbUrl);
      this.thumbUrl = null;
    }
  }

  window.GlyphRenderPipeline = RenderPipeline;
})();
