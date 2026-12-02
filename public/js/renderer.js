/*
 * GlyphReel - character renderer
 * ------------------------------------------------------------------
 * WebGL2 renderer:
 *   - builds a glyph atlas from the chosen character ramp using the
 *     bundled JetBrains Mono font (cell size measured from font metrics,
 *     so characters are never stretched),
 *   - runs one fragment per character cell: samples the video at the cell
 *     centre, applies brightness/contrast/saturation, picks a glyph by
 *     luminance, then multiplies that glyph's shape by the cell's colour.
 *
 * Canvas 2D fallback:
 *   - same visual idea, drawn with fillText, used only when WebGL2 is
 *     unavailable. Slower, but keeps the app usable everywhere.
 */

'use strict';

(function () {
  // Quality changes how dense the characters are on top of the slider.
  const QUALITY_SCALE = { low: 1.6, medium: 1.3, high: 1.0, ultra: 0.75 };

  const COLOR_MODES = { original: 0, matrix: 1, amber: 2, mono: 3, duotone: 4 };
  const BG_MODES = { black: 0, custom: 1, dim: 2 };

  const VERTEX_SHADER = `#version 300 es
  in vec2 a_pos;
  out vec2 v_uv;
  void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }`;

  const FRAGMENT_SHADER = `#version 300 es
  precision highp float;

  in vec2 v_uv;
  out vec4 outColor;

  uniform sampler2D u_video;
  uniform sampler2D u_atlas;
  uniform sampler2D u_mask;
  uniform float u_useShape;
  uniform float u_shapeInvert;
  uniform float u_viewOriginal;
  uniform vec2  u_grid;
  uniform float u_glyphCount;
  uniform float u_customMode;
  uniform float u_brightness;
  uniform float u_contrast;
  uniform float u_saturation;
  uniform float u_highlight;
  uniform float u_invert;
  uniform float u_shadowLift;
  uniform int   u_colorMode;
  uniform int   u_bgMode;
  uniform vec3  u_duoDark;
  uniform vec3  u_duoLight;
  uniform vec3  u_bgColor;
  uniform float u_videoAspect;
  uniform float u_outputAspect;
  uniform float u_rotation;
  uniform float u_fit;

  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

  // Map an output pixel position into the video texture. This single
  // formula handles Fit/Fill AND all four 90-degree rotations: we first
  // rotate the output rectangle into the video's orientation, then work
  // out how much to scale it so the video is either contained or covers.
  vec2 toVideoUV(vec2 p) {
    float oa = u_outputAspect;   // output width / height
    float va = u_videoAspect;    // source width / height (unrotated)
    float cr = cos(u_rotation);
    float sr = sin(u_rotation);

    vec2 q = (p - 0.5) * vec2(oa, 1.0);
    // Rotate the sample point into the video's own orientation.
    vec2 r = vec2(cr * q.x - sr * q.y, sr * q.x + cr * q.y);

    // How far the rotated output rectangle reaches in each video axis.
    float ac = abs(cr), as = abs(sr);
    float termX = (ac * oa + as) / va;
    float termY = as * oa + ac;
    float s = (u_fit < 0.5) ? min(termX, termY) : max(termX, termY);

    return vec2(r.x / (s * va), r.y / s) + 0.5;
  }

  bool inside(vec2 uv) {
    return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  }

  void main() {
    // Original view is a full override: plain video everywhere, no glyph
    // layer, no cutout mask, no background treatment.
    if (u_viewOriginal > 0.5) {
      vec2 ouv = toVideoUV(v_uv);
      outColor = vec4(inside(ouv) ? texture(u_video, ouv).rgb : vec3(0.0), 1.0);
      return;
    }

    vec2 grid = u_grid;
    vec2 cellId = floor(v_uv * grid);
    vec2 local = fract(v_uv * grid);
    vec2 centre = (cellId + 0.5) / grid;

    // --- sample the source video at this character's centre -----------
    vec2 vuv = toVideoUV(centre);
    vec3 col = vec3(0.0);
    if (inside(vuv)) col = texture(u_video, vuv).rgb;

    // --- live adjustments -------------------------------------------
    col *= (u_brightness / 50.0);
    col = (col - 0.5) * (u_contrast / 50.0) + 0.5;
    col = clamp(col, 0.0, 1.0);
    float lum = dot(col, LUMA);
    col = mix(vec3(lum), col, u_saturation / 50.0);
    col = clamp(col, 0.0, 1.0);
    lum = dot(col, LUMA);

    // --- shadow lift -------------------------------------------------
    // Only cells that actually sample the video are lifted. Bars and the
    // area outside the frame (col == 0) stay pure black. The ramp lookup is
    // raised so a dark cell selects a visible character, and a small floor
    // keeps the resulting glyph dim but never invisible. Applied before
    // Invert so Invert keeps behaving exactly as it did before.
    float lift = u_shadowLift;
    float floorLum = 0.0;
    if (lift > 0.0 && inside(vuv)) {
      lum = mix(lum, max(lum, 0.14), lift);
      floorLum = lift * 0.16;
      col = max(col, vec3(floorLum));
    }
    if (u_invert > 0.5) lum = 1.0 - lum;

    // --- pick a glyph from the ramp ----------------------------------
    float index;
    if (u_customMode > 0.5) {
      // Custom text is placed in reading order: left-to-right, row by row
      // from the top, repeating from the start when the text runs out.
      // v_uv.y grows upward, hence row 0 is the highest cell row.
      float cx = min(cellId.x, grid.x - 1.0);
      float row = grid.y - 1.0 - min(cellId.y, grid.y - 1.0);
      index = mod(row * grid.x + cx, u_glyphCount);
    } else {
      index = floor(clamp(lum, 0.0, 0.9999) * u_glyphCount);
      index = min(index, u_glyphCount - 1.0);
    }
    // The tiny inset stops linear filtering from bleeding into the
    // neighbouring glyph in the atlas.
    vec2 auv = vec2((index + clamp(local.x, 0.02, 0.98)) / u_glyphCount, local.y);
    float mask = texture(u_atlas, auv).r;

    // Highlight makes bright glyphs thicker and slightly glowing.
    mask = pow(mask, 1.0 - u_highlight * 0.32);
    col *= 1.0 + u_highlight * lum * 0.45;

    // --- colour mode --------------------------------------------------
    vec3 glyphColor;
    if (u_colorMode == 1)      glyphColor = vec3(0.10, 1.0, 0.42) * (0.25 + lum * 1.10);
    else if (u_colorMode == 2) glyphColor = vec3(1.0, 0.60, 0.10) * (0.25 + lum * 1.10);
    else if (u_colorMode == 3) glyphColor = vec3(lum);
    else if (u_colorMode == 4) glyphColor = mix(u_duoDark, u_duoLight, lum);
    else                       glyphColor = col;

    // The dim floor applies to every colour mode and to custom text, whose
    // character is chosen by position rather than by luminance.
    if (floorLum > 0.0) glyphColor = max(glyphColor, vec3(floorLum));

    // --- background ---------------------------------------------------
    vec3 bg = vec3(0.0);
    if (u_bgMode == 1) bg = u_bgColor;
    else if (u_bgMode == 2) {
      vec2 puv = toVideoUV(v_uv);
      if (inside(puv)) bg = texture(u_video, puv).rgb * 0.16;
    }

    vec3 glyphLayer = bg + glyphColor * mask;

    // Cutout: original video underneath, glyph layer on top through the
    // mask (or the reverse when inverted). With no shape the output is
    // exactly the same as before this feature existed.
    if (u_useShape > 0.5) {
      vec2 muv = toVideoUV(v_uv);
      bool inVideo = inside(muv);
      // The mask is built in output UV space, so sample it with v_uv. The
      // outline uses the very same video->output mapping when it is built.
      float a = texture(u_mask, v_uv).r;
      if (u_shapeInvert > 0.5) a = inVideo ? 1.0 - a : 0.0;
      if (!inVideo) a = 0.0;
      vec3 original = inVideo ? texture(u_video, muv).rgb : vec3(0.0);
      outColor = vec4(mix(original, glyphLayer, a), 1.0);
    } else {
      outColor = vec4(glyphLayer, 1.0);
    }
  }`;

  function hexToRgb(hex) {
    const h = String(hex || '#000000').replace('#', '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    const n = parseInt(full, 16);
    if (!isFinite(n)) return [0, 0, 0];
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error('Shader compile failed: ' + message);
    }
    return shader;
  }

  // Measure the atlas cell from the font itself. In custom mode the font
  // stack falls back to a system sans-serif so scripts such as Amharic get
  // real glyphs, and the cell grows to fit the widest character.
  function measureRamp(ramp, custom) {
    const fontPx = 64;
    const fontStack = '400 ' + fontPx + 'px "JetBrains Mono", ' + (custom ? 'sans-serif' : 'monospace');
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = fontStack;
    if (!custom) {
      return {
        fontPx, fontStack,
        cellW: Math.max(8, Math.ceil(measure.measureText('M').width)),
        cellH: Math.round(fontPx * 1.05)
      };
    }
    let maxAdvance = 0;
    let maxHeight = 0;
    Array.from(ramp).forEach(ch => {
      const m = measure.measureText(ch);
      maxAdvance = Math.max(maxAdvance, m.width);
      const ascent = m.actualBoundingBoxAscent || fontPx * 0.75;
      const descent = m.actualBoundingBoxDescent || fontPx * 0.25;
      maxHeight = Math.max(maxHeight, ascent + descent);
    });
    return {
      fontPx, fontStack,
      cellW: Math.max(8, Math.ceil(maxAdvance) + 2),
      cellH: Math.max(Math.round(fontPx * 1.05), Math.ceil(maxHeight) + 4)
    };
  }

  // One grid calculation for the live preview, the export renderer and the
  // Canvas 2D fallback. Cell sizes are whole pixels; cols/rows are derived
  // from them, and the shader/fallback divide the canvas evenly by cols/rows
  // so there is never an uncovered strip at the right or bottom edge.
  function computeGrid(canvas, state, cellAspect) {
    const scale = QUALITY_SCALE[state.quality] || 1;
    const cellH = Math.max(4, Math.round(state.charSize * scale * (canvas.height / 720)));
    const cellW = Math.max(4, Math.round(cellH * cellAspect));
    return {
      cellW, cellH,
      cols: Math.max(1, Math.floor(canvas.width / cellW)),
      rows: Math.max(1, Math.floor(canvas.height / cellH))
    };
  }

  // Draw one glyph so its INK fills its cell. Monospace advance widths
  // include large side bearings (e.g. 'i' is ~11px of ink in a 39px cell);
  // centring the ink in the cell leaves black margins which, repeated on a
  // regular grid, look like thin black stripes at high resolution.
  function drawFittedGlyph(ctx, ch, cx, cy, cellW, cellH, fontPx) {
    const m = ctx.measureText(ch);
    const left = m.actualBoundingBoxLeft || 0;
    const right = m.actualBoundingBoxRight || 0;
    const asc = m.actualBoundingBoxAscent || fontPx * 0.75;
    const desc = m.actualBoundingBoxDescent || fontPx * 0.25;
    const inkW = Math.max(1, left + right);
    const inkH = Math.max(1, asc + desc);
    // One scale factor keeps the character's proportions intact.
    // A small overflow closes the seam between neighbouring cells without
    // changing the glyph's proportions; the atlas clips it to the cell.
    const scale = Math.min((cellW / inkW) * 1.18, cellH / inkH, 2.5);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    // Align the ink box's centre, not the advance box's centre. With an
    // alphabetic baseline the ink centre sits above the baseline, so the
    // vertical correction is positive.
    ctx.translate(-(right - left) / 2, (asc - desc) / 2);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
  }

  // Shared coordinate mapping, used by the outline (app.js), pointer hit
  // testing, the mask builder and the Canvas 2D draw paths. This is the JS
  // twin of the shader's toVideoUV() scale - keep the two in lockstep.
  //
  // The rotated output rectangle reaches these extents in video axes:
  //   termX = (|cos| * oa + |sin|) / va
  //   termY =  |sin| * oa + |cos|
  // At 0/180 that reduces to oa/va and 1; at 90/270 the two swap. Using the
  // old oa/va-only formula after a quarter turn made every cutout path use
  // a smaller, stale content rect, so shapes could not reach the edges.
  function fitScale(state, oa, va) {
    const a = (state.rotation || 0) * Math.PI / 180;
    const ac = Math.abs(Math.cos(a)), as = Math.abs(Math.sin(a));
    const termX = (ac * oa + as) / va;
    const termY = as * oa + ac;
    return state.fit === 'fill' ? Math.max(termX, termY) : Math.min(termX, termY);
  }
  function outputToVideoUV(u, v, state, oa, va) {
    const a = state.rotation * Math.PI / 180, cr = Math.cos(a), sr = Math.sin(a);
    const qx = (u - 0.5) * oa, qy = v - 0.5;
    const rx = cr * qx - sr * qy, ry = sr * qx + cr * qy;
    const s = fitScale(state, oa, va);
    return { u: rx / (s * va) + 0.5, v: ry / s + 0.5 };
  }
  function videoToOutputUV(u, v, state, oa, va) {
    const s = fitScale(state, oa, va);
    const rx = (u - 0.5) * s * va, ry = (v - 0.5) * s;
    const a = -state.rotation * Math.PI / 180, cr = Math.cos(a), sr = Math.sin(a);
    return { u: (cr * rx - sr * ry) / oa + 0.5, v: sr * rx + cr * ry + 0.5 };
  }

  // Draw the untouched source video full-frame (used by Original view and
  // as the base layer of a cutout).
  function drawFullVideo(ctx, video, state, w, h) {
    const va = video.videoWidth / video.videoHeight;
    const oa = w / h;
    const sr = fitScale(state, oa, va);
    const dw = w * sr * va, dh = h * sr;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(state.rotation * Math.PI / 180);
    ctx.translate(-w / 2, -h / 2);
    ctx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
    ctx.restore();
  }

  // Shapes are stored in normalized video coordinates so they work at any
  // resolution and follow rotation / Fit / Fill. Any number of them may be
  // present; they are combined (union) into a single mask.
  function hasShape(state) {
    return !!(state.shapes && state.shapes.length);
  }

  function drawShapePath(ctx, shape, W, H, map) {
    // All shapes are drawn through the SAME video->output mapping used by
    // the editor outline, so the mask can never end up smaller or shifted.
    const point = (u, v) => {
      const p = map(u, v);
      return [p.u * W, (1 - p.v) * H];
    };
    if (shape.type === 'rectangle' && shape.rect) {
      const r = shape.rect;
      const x0 = Math.min(r.x0, r.x1), x1 = Math.max(r.x0, r.x1);
      const y0 = Math.min(r.y0, r.y1), y1 = Math.max(r.y0, r.y1);
      const pts = [point(x0, y1), point(x1, y1), point(x1, y0), point(x0, y0)];
      ctx.beginPath();
      pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
      ctx.closePath();
      ctx.fill();
    } else if (shape.type === 'ellipse' && shape.ellipse) {
      const e = shape.ellipse;
      ctx.beginPath();
      for (let i = 0; i <= 72; i++) {
        const t = i / 72 * Math.PI * 2;
        const p = point(e.cx + e.rx * Math.cos(t), e.cy + e.ry * Math.sin(t));
        i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
      }
      ctx.closePath();
      ctx.fill();
    } else if (shape.type === 'freehand' && shape.points && shape.points.length >= 3) {
      ctx.beginPath();
      shape.points.forEach((p, i) => {
        const q = point(p.u, p.v);
        i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]);
      });
      ctx.closePath();
      ctx.fill();
    } else if (shape.type === 'brush' && shape.points && shape.points.length) {
      const ru = shape.ru || 0.02, rv = shape.rv || 0.02;
      shape.points.forEach(p => {
        ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const t = i / 24 * Math.PI * 2;
          const q = point(p.u + ru * Math.cos(t), p.v + rv * Math.sin(t));
          i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]);
        }
        ctx.closePath();
        ctx.fill();
      });
    }
  }

  // Rasterise all shapes into one mask texture. Softness is applied to the
  // combined mask, then invert flips the whole thing.
  function buildMaskCanvas(state, invert, oa, va) {
    const W = 1024;
    const H = Math.max(64, Math.round(W / Math.max(0.1, oa || 1.7778)));
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    if (!hasShape(state)) return c;

    const sharp = document.createElement('canvas');
    sharp.width = W; sharp.height = H;
    const sctx = sharp.getContext('2d');
    sctx.fillStyle = '#000';
    sctx.fillRect(0, 0, W, H);
    const map = (u, v) => videoToOutputUV(u, v, state, oa || 1.7778, va || 1.7778);
    // Build the mask strictly in draw order. Normal entries add with
    // source-over; eraser entries remove with destination-out. Softness and
    // invert are applied afterwards, to the finished combined mask.
    state.shapes.forEach(shape => {
      sctx.globalCompositeOperation = shape.erase ? 'destination-out' : 'source-over';
      sctx.fillStyle = '#fff';
      drawShapePath(sctx, shape, W, H, map);
    });
    sctx.globalCompositeOperation = 'source-over';

    const soft = Number(state.shapeSoft) || 0;
    ctx.save();
    if (soft > 0 && typeof ctx.filter === 'string') {
      ctx.filter = 'blur(' + (soft / 100 * 40).toFixed(1) + 'px)';
    }
    ctx.drawImage(sharp, 0, 0);
    ctx.restore();

    if (invert) {
      ctx.globalCompositeOperation = 'difference';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    return c;
  }

  // ======================================================================
  // WebGL2 renderer (the normal path)
  // ======================================================================
  class GlyphRenderer {
    static isSupported() {
      try {
        const c = document.createElement('canvas');
        return !!c.getContext('webgl2');
      } catch (_) { return false; }
    }

    constructor(canvas, state, video) {
      this.canvas = canvas;
      this.state = state;
      this.video = video;
      this.kind = 'webgl2';
      this.cols = 1;
      this.rows = 1;
      this.cellAspect = 0.6;
      this.ramp = '';

      const gl = canvas.getContext('webgl2', {
        alpha: false, antialias: false, depth: false,
        preserveDrawingBuffer: true // needed to capture a frame when rendering
      });
      if (!gl) throw new Error('WebGL2 is not available');
      this.gl = gl;

      const program = gl.createProgram();
      gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
      gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error('Shader link failed: ' + gl.getProgramInfoLog(program));
      }
      this.program = program;
      gl.useProgram(program);

      // Full-screen quad.
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(program, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      this.buffer = buffer;

      // Uniform locations.
      const names = ['u_video', 'u_atlas', 'u_mask', 'u_useShape', 'u_shapeInvert', 'u_viewOriginal',
        'u_grid', 'u_glyphCount', 'u_customMode', 'u_brightness',
        'u_contrast', 'u_saturation', 'u_highlight', 'u_invert', 'u_shadowLift', 'u_colorMode',
        'u_bgMode', 'u_duoDark', 'u_duoLight', 'u_bgColor', 'u_videoAspect',
        'u_outputAspect', 'u_rotation', 'u_fit'];
      this.u = {};
      names.forEach(n => { this.u[n] = gl.getUniformLocation(program, n); });

      // Textures.
      this.videoTexture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array([0, 0, 0, 255]));

      this.atlasTexture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      this.maskTexture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      gl.uniform1i(this.u.u_video, 0);
      gl.uniform1i(this.u.u_atlas, 1);
      gl.uniform1i(this.u.u_mask, 2);
      gl.clearColor(0, 0, 0, 1);

      // Wait for the bundled mono font before drawing the atlas.
      const info = window.GlyphPresets.getActiveRamp(state);
      if (document.fonts && document.fonts.load) {
        document.fonts.load('400 64px "JetBrains Mono"').then(() => this.setRamp(info.chars, info.custom));
      }
      this.setRamp(info.chars, info.custom);
      this.setShape();
    }

    // Build (or rebuild) the glyph atlas texture.
    setRamp(ramp, custom) {
      if (!ramp || !ramp.length) return;
      this.ramp = ramp;
      this.customMode = !!custom;
      const gl = this.gl;
      const metrics = measureRamp(ramp, this.customMode);
      const fontPx = metrics.fontPx;
      // Advance width and line height come from the font itself, so the
      // on-screen cells keep exactly the same proportions as the glyphs.
      const cellH = metrics.cellH;
      const cellW = metrics.cellW;
      this.cellAspect = cellW / cellH;
      this.atlasCellW = cellW;
      this.atlasCellH = cellH;

      const atlas = document.createElement('canvas');
      atlas.width = cellW * ramp.length;
      atlas.height = cellH;
      const ctx = atlas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, atlas.width, atlas.height);
      ctx.fillStyle = '#fff';
      ctx.font = metrics.fontStack;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      for (let i = 0; i < ramp.length; i++) {
        const ch = ramp[i];
        if (ch !== ' ' && ch !== '\t') {
          // Clip each glyph to its own atlas cell so the slight overflow
          // cannot bleed into the neighbouring character.
          ctx.save();
          ctx.beginPath();
          ctx.rect(i * cellW, 0, cellW, cellH);
          ctx.clip();
          drawFittedGlyph(ctx, ch, i * cellW + cellW / 2, cellH / 2, cellW, cellH, fontPx);
          ctx.restore();
        }
      }

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }

    // Rebuild the cutout mask after drawing/clearing a shape or changing
    // softness. The export renderer calls this too, from its constructor.
    setShape() {
      const gl = this.gl;
      const video = this.video;
      const oa = this.canvas.width / Math.max(1, this.canvas.height);
      const va = (video && video.videoWidth && video.videoHeight)
        ? video.videoWidth / video.videoHeight : 16 / 9;
      this._maskOa = oa;
      this._maskVa = va;
      // Invert is applied in the shader from state.shapeInvert, so bake the
      // raw (union) mask here. The 2D fallback bakes it instead.
      const canvas = buildMaskCanvas(this.state, false, oa, va);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }

    // Clear every mask-related cache and upload a blank mask, so nothing
    // from a previous shape can survive a Clear / Reset cycle.
    clearShape() {
      this.maskCanvas = null;
      this.setShape();
    }

    resize(width, height) {
      const w = Math.max(1, Math.round(width));
      const h = Math.max(1, Math.round(height));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      this._updateGrid();
    }

    _updateGrid() {
      // Cell size is measured against a 720px-tall reference frame, so the
      // composition is identical in the preview and the final export.
      const grid = computeGrid(this.canvas, this.state, this.cellAspect);
      this.cellW = grid.cellW;
      this.cellH = grid.cellH;
      this.cols = grid.cols;
      this.rows = grid.rows;
    }

    render() {
      const gl = this.gl;
      const video = this.video;
      if (!video || video.readyState < 2 || !video.videoWidth) return;

      this._updateGrid();
      // Rebuild the mask once the video dimensions are known, or whenever
      // the canvas aspect changes (e.g. a different export resolution).
      const oaNow = this.canvas.width / Math.max(1, this.canvas.height);
      const vaNow = video.videoWidth / video.videoHeight;
      if (!this._maskReady || Math.abs(oaNow - (this._maskOa || 0)) > 0.001 ||
          Math.abs(vaNow - (this._maskVa || 0)) > 0.001) {
        this.setShape();
        this._maskReady = true;
      }
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.useProgram(this.program);

      // Upload the current video frame, but skip the (fairly expensive)
      // upload when a paused video is sitting on the same frame. Uniform
      // changes still redraw at full speed.
      if (!video.paused || video.currentTime !== this._lastTime || video.src !== this._lastSrc) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        this._lastTime = video.currentTime;
        this._lastSrc = video.src;
      }

      const st = this.state;
      const u = this.u;
      gl.uniform2f(u.u_grid, this.cols, this.rows);
      gl.uniform1f(u.u_glyphCount, this.ramp.length);
      gl.uniform1f(u.u_customMode, this.customMode ? 1 : 0);
      const shapeOn = (st.shapeType || 'none') !== 'none' && hasShape(st);
      gl.uniform1f(u.u_useShape, shapeOn ? 1 : 0);
      gl.uniform1f(u.u_shapeInvert, st.shapeInvert ? 1 : 0);
      gl.uniform1f(u.u_viewOriginal, (!this.forceGlyph && st.view === 'original') ? 1 : 0);
      gl.uniform1f(u.u_brightness, st.brightness);
      gl.uniform1f(u.u_contrast, st.contrast);
      gl.uniform1f(u.u_saturation, st.saturation);
      gl.uniform1f(u.u_highlight, st.highlight / 100);
      gl.uniform1f(u.u_invert, st.invert ? 1 : 0);
      gl.uniform1f(u.u_shadowLift, (st.shadowLift || 0) / 100);
      gl.uniform1i(u.u_colorMode, COLOR_MODES[st.colorMode] || 0);
      gl.uniform1i(u.u_bgMode, BG_MODES[st.background] || 0);
      gl.uniform3fv(u.u_duoDark, hexToRgb(st.duoDark));
      gl.uniform3fv(u.u_duoLight, hexToRgb(st.duoLight));
      gl.uniform3fv(u.u_bgColor, hexToRgb(st.bgColor));

      const va = video.videoWidth / video.videoHeight;
      const rotation = ((st.rotation % 360) + 360) % 360;
      const rad = rotation * Math.PI / 180;
      gl.uniform1f(u.u_videoAspect, va);
      gl.uniform1f(u.u_outputAspect, this.canvas.width / this.canvas.height);
      gl.uniform1f(u.u_rotation, rad);
      gl.uniform1f(u.u_fit, st.fit === 'fill' ? 1 : 0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    destroy() {
      const gl = this.gl;
      gl.deleteTexture(this.videoTexture);
      gl.deleteTexture(this.atlasTexture);
      gl.deleteTexture(this.maskTexture);
      gl.deleteBuffer(this.buffer);
      gl.deleteProgram(this.program);
    }
  }

  // ======================================================================
  // Canvas 2D fallback (used only if WebGL2 is missing)
  // ======================================================================
  class GlyphRenderer2D {
    constructor(canvas, state, video) {
      this.canvas = canvas;
      this.state = state;
      this.video = video;
      this.kind = 'canvas2d';
      this.cols = 1;
      this.rows = 1;
      this.cellAspect = 0.6;
      const info = window.GlyphPresets.getActiveRamp(state);
      this.ramp = info.chars;
      this.customMode = info.custom;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.sample = document.createElement('canvas');
      this.sampleCtx = this.sample.getContext('2d', { willReadFrequently: true });
      if (document.fonts && document.fonts.load) {
        document.fonts.load('400 64px "JetBrains Mono"').then(() => this.setRamp(this.ramp, this.customMode));
      }
    }

    setRamp(ramp, custom) {
      if (ramp && ramp.length) this.ramp = ramp;
      if (custom !== undefined) this.customMode = !!custom;
      const metrics = measureRamp(this.ramp, this.customMode);
      this.fontFamily = this.customMode
        ? '"JetBrains Mono", sans-serif'
        : '"JetBrains Mono", monospace';
      this.cellAspect = metrics.cellW / metrics.cellH;
    }

    setShape() { /* the fallback rebuilds its mask each frame */ }

    clearShape() {
      // No cached mask in this path, but drop the glyph layer too so a
      // cleared shape cannot leave a stale layer behind.
      this.glyphCanvas = null;
    }

    resize(width, height) {
      const w = Math.max(1, Math.round(width));
      const h = Math.max(1, Math.round(height));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      const metrics = measureRamp(this.ramp, this.customMode);
      this.cellAspect = metrics.cellW / metrics.cellH;
      this._updateGrid();
    }

    _updateGrid() {
      const grid = computeGrid(this.canvas, this.state, this.cellAspect);
      this.cols = grid.cols;
      this.rows = grid.rows;
      this.cellH = grid.cellH;
      this.cellW = grid.cellW;
    }

    render() {
      const video = this.video;
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      this._updateGrid();

      const st = this.state;
      const ctx = this.ctx;
      const w = this.canvas.width;
      const h = this.canvas.height;

      // Original is a full override: plain video, no glyphs, no mask.
      if (st.view === 'original' && !this.forceGlyph) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, h);
        drawFullVideo(ctx, video, st, w, h);
        return;
      }

      // Draw the video small, then read one pixel per cell.
      this.sample.width = this.cols;
      this.sample.height = this.rows;
      const sctx = this.sampleCtx;
      sctx.save();
      if (st.background === 'black') { sctx.fillStyle = '#000'; sctx.fillRect(0, 0, this.cols, this.rows); }
      const va = video.videoWidth / video.videoHeight;
      const oa = w / h;
      const sr = fitScale(st, oa, va);
      const dw = this.cols * sr * va;
      const dh = this.rows * sr;
      const dx = (this.cols - dw) / 2;
      const dy = (this.rows - dh) / 2;
      const rot = st.rotation * Math.PI / 180;
      sctx.translate(this.cols / 2, this.rows / 2);
      sctx.rotate(rot);
      sctx.translate(-this.cols / 2, -this.rows / 2);
      sctx.drawImage(video, dx, dy, dw, dh);
      sctx.restore();

      const pixels = sctx.getImageData(0, 0, this.cols, this.rows).data;
      const ramp = this.ramp;
      const cw = w / this.cols;
      const ch = h / this.rows;

      // Cutout: original video becomes the base layer and glyphs are drawn
      // into a separate layer that is masked back on at the end.
      const shapeOn = (st.shapeType || 'none') !== 'none' && hasShape(st);
      let gctx = ctx;
      if (shapeOn) {
        drawFullVideo(ctx, video, st, w, h);
        if (!this.glyphCanvas) this.glyphCanvas = document.createElement('canvas');
        this.glyphCanvas.width = w; this.glyphCanvas.height = h;
        gctx = this.glyphCanvas.getContext('2d');
        gctx.clearRect(0, 0, w, h);
      } else {
        ctx.fillStyle = st.background === 'custom' ? st.bgColor : '#000000';
        ctx.fillRect(0, 0, w, h);
      }
      gctx.textAlign = 'center';
      gctx.textBaseline = 'alphabetic';
      const glyphFontPx = Math.max(4, ch * 0.92);
      gctx.font = '400 ' + glyphFontPx + 'px ' +
        (this.fontFamily || '"JetBrains Mono", monospace');

      for (let y = 0; y < this.rows; y++) {
        for (let x = 0; x < this.cols; x++) {
          const i = (y * this.cols + x) * 4;
          let r = pixels[i] / 255, g = pixels[i + 1] / 255, b = pixels[i + 2] / 255;
          r *= st.brightness / 50; g *= st.brightness / 50; b *= st.brightness / 50;
          const k = st.contrast / 50;
          r = (r - 0.5) * k + 0.5; g = (g - 0.5) * k + 0.5; b = (b - 0.5) * k + 0.5;
          r = Math.min(1, Math.max(0, r)); g = Math.min(1, Math.max(0, g)); b = Math.min(1, Math.max(0, b));
          let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const sat = st.saturation / 50;
          r = lum + (r - lum) * sat; g = lum + (g - lum) * sat; b = lum + (b - lum) * sat;
          lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          // Shadow lift: mirror the shader, applied before Invert. Only
          // cells inside the video area (non-zero sample) receive the lift.
          const lift = (st.shadowLift || 0) / 100;
          const inVideo = pixels[i] + pixels[i + 1] + pixels[i + 2] > 0;
          let floorLum = 0;
          if (lift > 0 && inVideo) {
            lum += (Math.max(lum, 0.14) - lum) * lift;
            floorLum = lift * 0.16;
            r = Math.max(r, floorLum); g = Math.max(g, floorLum); b = Math.max(b, floorLum);
          }
          if (st.invert) lum = 1 - lum;

          // Custom text repeats in reading order; normal ramps still use
          // the cell's luminance to choose a character.
          const idx = this.customMode
            ? (y * this.cols + x) % ramp.length
            : Math.min(ramp.length - 1, Math.floor(lum * ramp.length));
          const chGlyph = ramp[idx];
          if (!chGlyph || chGlyph === ' ') continue;

          let cr = r, cg = g, cb = b;
          if (st.colorMode === 'matrix') { cr = 0.10 * (0.25 + lum * 1.1); cg = 1.0 * (0.25 + lum * 1.1); cb = 0.42 * (0.25 + lum * 1.1); }
          else if (st.colorMode === 'amber') { cr = 1.0 * (0.25 + lum * 1.1); cg = 0.60 * (0.25 + lum * 1.1); cb = 0.10 * (0.25 + lum * 1.1); }
          else if (st.colorMode === 'mono') { cr = cg = cb = lum; }
          else if (st.colorMode === 'duotone') {
            const a = hexToRgb(st.duoDark), bb = hexToRgb(st.duoLight);
            cr = a[0] + (bb[0] - a[0]) * lum; cg = a[1] + (bb[1] - a[1]) * lum; cb = a[2] + (bb[2] - a[2]) * lum;
          }
          if (floorLum > 0) { cr = Math.max(cr, floorLum); cg = Math.max(cg, floorLum); cb = Math.max(cb, floorLum); }
          const boost = 1 + st.highlight * lum * 0.45 / 100;
          gctx.fillStyle = 'rgb(' + Math.round(Math.min(1, cr * boost) * 255) + ',' +
            Math.round(Math.min(1, cg * boost) * 255) + ',' + Math.round(Math.min(1, cb * boost) * 255) + ')';
          drawFittedGlyph(gctx, chGlyph, x * cw + cw / 2, y * ch + ch / 2, cw, ch, glyphFontPx);
        }
      }

      if (shapeOn) {
        // Keep only the part of the glyph layer inside the feathered mask.
        gctx.globalCompositeOperation = 'destination-in';
        gctx.drawImage(buildMaskCanvas(st, st.shapeInvert, w / h,
          video.videoWidth / video.videoHeight), 0, 0, w, h);
        gctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(this.glyphCanvas, 0, 0);
      }
    }

    destroy() { /* nothing to release */ }
  }

  window.GlyphRenderer = {
    GlyphRenderer, GlyphRenderer2D, QUALITY_SCALE,
    outputToVideoUV, videoToOutputUV, fitScale, drawFullVideo
  };
})();
