/*
 * GlyphReel - app controller (Stage 1)
 * ------------------------------------------------------------------
 * Handles the two screens, video upload, plain-video playback and all of
 * the little UI details (sliders, switches, tooltips, help, shortcuts).
 *
 * Stage 2 will read `state` to drive the WebGL character renderer, and
 * Stage 3 will use it for encoding. Keeping every control's value in one
 * object now means those stages do not need to rewire the interface.
 */

'use strict';

(function () {
  // ---- Tiny DOM helpers ----------------------------------------------------
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  // ---- Default settings ----------------------------------------------------
  // Every default, range and option comes from the shared schema. The UI,
  // reset feature and MCP server all read the same definitions.
  const SCHEMA = window.GlyphSettingsSchema;
  // Schema defaults are expressed in UI units; convert scaled settings
  // (trim) to their internal state values before using them as defaults.
  const RAW_DEFAULTS = SCHEMA.defaults();
  const DEFAULTS = {};
  SCHEMA.keys().forEach(k => { DEFAULTS[k] = SCHEMA.toState(k, RAW_DEFAULTS[k]); });
  // Runtime values are not settings, so they are not in the schema.
  const RUNTIME = { fileName: '', duration: 0, loop: false, view: 'glyph', shapes: [] };
  const state = Object.assign({}, DEFAULTS, RUNTIME);

  const QUALITY = {
    low:    { w: 1280, h: 720,  label: '1280 × 720' },
    medium: { w: 1920, h: 1080, label: '1920 × 1080' },
    high:   { w: 2560, h: 1440, label: '2560 × 1440' },
    ultra:  { w: 3840, h: 2160, label: '3840 × 2160' }
  };

  // ---- Cached elements -----------------------------------------------------
  const el = {
    landing: $('#landing'),
    editor: $('#editor'),
    fallingBg: $('#falling-bg'),
    fileInput: $('#file-input'),
    dropZone: $('#drop-zone'),
    chooseBtn: $('#choose-btn'),
    newVideoBtn: $('#new-video-btn'),
    fileName: $('#file-name'),
    sourceVideo: $('#source-video'),
    previewVideo: $('#preview-video'),
    previewCanvas: $('#preview-canvas'),
    shapeOverlay: $('#shape-overlay'),
    shapeType: $('#shape-type'),
    shapeInvert: $('#shape-invert'),
    shapeSoft: $('#shape-soft'),
    shapeSoftOut: $('#shape-soft-out'),
    brushControls: $('#brush-controls'),
    brushSize: $('#brush-size'),
    brushSizeOut: $('#brush-size-out'),
    brushErase: $('#brush-erase'),
    shapeOutline: $('#shape-outline'),
    shapeList: $('#shape-list'),
    shapeUndo: $('#shape-undo'),
    shapeClear: $('#shape-clear'),
    previewFrame: $('#preview-frame'),
    previewBadge: $('#preview-badge'),
    playBtn: $('#play-btn'),
    seek: $('#seek'),
    timeCurrent: $('#time-current'),
    timeTotal: $('#time-total'),
    loopBtn: $('#loop-btn'),
    rotateLeft: $('#rotate-left-btn'),
    rotateRight: $('#rotate-right-btn'),
    fullscreenBtn: $('#fullscreen-btn'),
    frameRotateLeft: $('#frame-rotate-left'),
    frameRotateRight: $('#frame-rotate-right'),
    rotationValue: $('#rotation-value'),
    aspect: $('#aspect'),
    charset: $('#charset'),
    customField: $('#custom-charset-field'),
    customCharset: $('#custom-charset'),
    customText: $('#custom-text'),
    invert: $('#invert'),
    keepAudio: $('#keep-audio'),
    charSize: $('#char-size'),
    brightness: $('#brightness'),
    contrast: $('#contrast'),
    saturation: $('#saturation'),
    highlight: $('#highlight'),
    duoDark: $('#duo-dark'),
    duoLight: $('#duo-light'),
    bgColor: $('#bg-color'),
    duotoneColors: $('#duotone-colors'),
    bgCustomRow: $('#bg-custom-row'),
    qualityInfo: $('#quality-info'),
    trimStart: $('#trim-start'),
    trimEnd: $('#trim-end'),
    trimStartOut: $('#trim-start-out'),
    trimEndOut: $('#trim-end-out'),
    estimateText: $('#estimate-text'),
    renderBtn: $('#render-btn'),
    progressBox: $('#progress-box'),
    progressLabel: $('#progress-label'),
    progressPercent: $('#progress-percent'),
    progressFill: $('#progress-fill'),
    progressEta: $('#progress-eta'),
    progressThumb: $('#progress-thumb'),
    cancelBtn: $('#cancel-btn'),
    doneBox: $('#done-box'),
    doneFile: $('#done-file'),
    downloadBtn: $('#download-btn'),
    openFolderBtn: $('#open-folder-btn'),
    helpOverlay: $('#help-overlay'),
    presetOverlay: $('#preset-overlay'),
    helpBtn: $('#help-btn'),
    landingHelp: $('#landing-help'),
    helpClose: $('#help-close'),
    presetBtn: $('#preset-btn'),
    presetClose: $('#preset-close'),
    saveStyleBtn: $('#save-style-btn'),
    resetBtn: $('#reset-btn'),
    mcpEnabled: $('#mcp-enabled'),
    mcpAddress: $('#mcp-address'),
    mcpConfig: $('#mcp-config'),
    mcpPrompt: $('#mcp-prompt'),
    savePresetOverlay: $('#save-preset-overlay'),
    presetName: $('#preset-name'),
    savePresetClose: $('#save-preset-close'),
    presetSaveCancel: $('#preset-save-cancel'),
    presetSaveConfirm: $('#preset-save-confirm'),
    toast: $('#toast')
  };

  let objectUrl = null;
  let toastTimer = null;
  let falling = null; // animation handle for the landing background
  let renderer = null;
  let renderRAF = 0;
  let currentFile = null;   // the original File, needed to mux its audio
  let pipeline = null;      // active render job
  let rendering = false;
  let mcpRenderState = { status: 'idle', percent: 0, message: '', name: null, size: null };

  function postMcpRenderState() {
    try {
      fetch('/api/mcp/render_state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ rendering }, mcpRenderState))
      }).catch(() => {});
    } catch (_) { /* MCP may be disabled or the server restarting */ }
  }

  // Local storage keys (everything stays in this browser, nothing online).
  const STORAGE_PRESETS = 'glyphreel.presets.v1';
  const STORAGE_LAST = 'glyphreel.last.v1';
  // Only these values are safe to save/restore. Runtime data like the
  // current file or duration is deliberately excluded.
  const SAVED_KEYS = SCHEMA.keys();

  // ---- General helpers -----------------------------------------------------
  function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) seconds = 0;
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function toast(message, isError) {
    el.toast.textContent = message;
    el.toast.classList.toggle('error', !!isError);
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 3800);
  }

  // Paints the filled part of a range input using a CSS variable.
  function updateRangeFill(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const pct = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty('--fill', pct + '%');
  }

  function setActiveInGroup(nodes, node) {
    nodes.forEach(n => n.classList.toggle('active', n === node));
  }

  // ---- Character renderer --------------------------------------------------
  function initRenderer() {
    try {
      if (window.GlyphRenderer.GlyphRenderer.isSupported()) {
        renderer = new window.GlyphRenderer.GlyphRenderer(el.previewCanvas, state, el.previewVideo);
      } else {
        renderer = new window.GlyphRenderer.GlyphRenderer2D(el.previewCanvas, state, el.previewVideo);
        toast('WebGL2 is unavailable here — using the Canvas 2D fallback.');
      }
    } catch (err) {
      // If WebGL exists but fails for some reason, still try the fallback.
      try {
        renderer = new window.GlyphRenderer.GlyphRenderer2D(el.previewCanvas, state, el.previewVideo);
      } catch (err2) {
        toast('Could not start the character renderer: ' + err.message, true);
        return;
      }
    }
    resizeRenderer();
    renderLoop();
  }

  function resizeRenderer() {
    if (!renderer || el.editor.classList.contains('hidden')) return;
    // Use the overlay's content rect: canvas, shader and outline then all
    // share one aspect ratio (the frame's border is not part of the picture).
    const rect = overlayRect();
    // Cap device pixel ratio: a retina-scale preview can otherwise stutter.
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.resize(Math.max(1, rect.w * dpr), Math.max(1, rect.h * dpr));
    drawShapeOverlay();
  }

  function renderLoop() {
    // Keep the canvas current in BOTH views. In Original the renderer itself
    // draws plain video (it skips glyphs and cutout entirely).
    if (renderer && !el.editor.classList.contains('hidden')) {
      renderer.render();
    }
    renderRAF = requestAnimationFrame(renderLoop);
  }

  function rebuildRamp() {
    if (!renderer) return;
    const info = window.GlyphPresets.getActiveRamp(state);
    renderer.setRamp(info.chars, info.custom);
  }

  function syncViewUI() {
    setActiveInGroup($$('[data-view]'), $('[data-view="' + state.view + '"]'));
  }

  function applyView() {
    const glyph = state.view === 'glyph';
    el.previewCanvas.classList.toggle('hidden', !glyph);
    el.previewVideo.classList.toggle('hidden', glyph);
    syncViewUI();
    resizeRenderer();
    if (renderer) renderer.render(); // no stale composited frame on switch
    drawShapeOverlay();
  }

  // ---- Cutout shapes -------------------------------------------------------
  let draftShape = null;
  let drawingShape = false;
  let activePointerId = null;
  let brushCursor = null; // screen UV of the pointer, for the editor-only brush preview
  let suppressPlayClick = false;
  let nextShapeId = 1;
  const MAX_SHAPES = 20;

  // Always leave drawing mode cleanly, releasing any pointer capture.
  function resetDrawing() {
    drawingShape = false;
    draftShape = null;
    if (activePointerId !== null) {
      try {
        if (el.previewFrame.hasPointerCapture && el.previewFrame.hasPointerCapture(activePointerId)) {
          el.previewFrame.releasePointerCapture(activePointerId);
        }
      } catch (_) { /* capture may already be gone */ }
      activePointerId = null;
    }
  }

  // One clearing routine shared by Clear shape, Reset and new-video import.
  function clearCutout() {
    resetDrawing();
    state.shapes = [];
    if (renderer) renderer.clearShape();
    renderShapeList();
    drawShapeOverlay();
  }

  function videoAspect() {
    return (el.previewVideo.videoWidth || 16) / (el.previewVideo.videoHeight || 9);
  }
  // Brush size is a diameter in source-video pixels; convert to normalized
  // video UV radii so the stroke stays round at every output resolution.
  function brushRadii() {
    const vw = el.previewVideo.videoWidth || 960;
    const vh = el.previewVideo.videoHeight || 540;
    const r = Math.max(1, Number(state.brushSize) || 40) / 2;
    return { ru: Math.min(0.5, r / vw), rv: Math.min(0.5, r / vh) };
  }
  // The overlay canvas covers exactly the same content box as the renderer
  // canvas. Using its own rect avoids a 1px border offset from the frame.
  function overlayRect() {
    const r = el.shapeOverlay.getBoundingClientRect();
    return { w: Math.max(1, r.width), h: Math.max(1, r.height), left: r.left, top: r.top };
  }
  // Both directions delegate to the renderer's shared mapping functions, so
  // pointer input, editor outline and the built mask all use one maths model.
  function outputToVideo(u, v) {
    const { w, h } = overlayRect();
    return window.GlyphRenderer.outputToVideoUV(u, v, state,
      Math.max(0.1, w / h), videoAspect());
  }
  function videoToOutput(u, v) {
    const { w, h } = overlayRect();
    return window.GlyphRenderer.videoToOutputUV(u, v, state,
      Math.max(0.1, w / h), videoAspect());
  }

  function shapeName(type) {
    if (type === 'brush') return 'Brush';
    return type === 'freehand' ? 'Freehand' : type === 'ellipse' ? 'Ellipse' : 'Rectangle';
  }

  function renderShapeList() {
    const host = el.shapeList;
    host.innerHTML = '';
    state.shapes.forEach((shape, index) => {
      const row = document.createElement('div');
      row.className = 'shape-row';
      const label = document.createElement('span');
      const baseName = shape.erase && shape.type === 'brush' ? 'Eraser' : shapeName(shape.type);
      label.textContent = baseName + ' ' + (index + 1);
      const del = document.createElement('button');
      del.textContent = 'Delete';
      del.addEventListener('click', () => {
        state.shapes.splice(index, 1);
        renderShapeList();
        applyShape();
      });
      row.appendChild(label);
      row.appendChild(del);
      host.appendChild(row);
    });
  }

  function addShape(shape) {
    if (state.shapes.length >= MAX_SHAPES) {
      toast('You can draw up to ' + MAX_SHAPES + ' shapes.');
      return;
    }
    shape.id = nextShapeId++;
    state.shapes.push(shape);
    renderShapeList();
    applyShape();
  }

  function applyShape() {
    if (renderer) {
      if (state.shapes.length) renderer.setShape();
      else renderer.clearShape(); // blank mask, no cached canvas/color state
    }
    drawShapeOverlay();
  }

  function drawShapePath(ctx, shape, pt) {
    ctx.beginPath();
    if (shape.type === 'rectangle' && shape.rect) {
      const r = shape.rect;
      const x0 = Math.min(r.x0, r.x1), x1 = Math.max(r.x0, r.x1);
      const y0 = Math.min(r.y0, r.y1), y1 = Math.max(r.y0, r.y1);
      const a = pt(x0, y1), b = pt(x1, y1), c = pt(x1, y0), d = pt(x0, y0);
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(d[0], d[1]);
    } else if (shape.type === 'ellipse' && shape.ellipse) {
      const e = shape.ellipse;
      for (let i = 0; i <= 64; i++) {
        const t = i / 64 * Math.PI * 2;
        const p = pt(e.cx + e.rx * Math.cos(t), e.cy + e.ry * Math.sin(t));
        i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
      }
    } else if (shape.type === 'freehand' && shape.points && shape.points.length >= 2) {
      shape.points.forEach((p, i) => {
        const s = pt(p.u, p.v);
        i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]);
      });
    } else {
      return false;
    }
    ctx.closePath();
    return true;
  }

  // Draw a round brush stamp in screen space by mapping its ellipse through
  // the shared video->output function. This is only the editor outline.
  function brushStampPath(ctx, u, v, size, w, h, close) {
    const vw = el.previewVideo.videoWidth || 960;
    const vh = el.previewVideo.videoHeight || 540;
    const r = Math.max(1, size || 40) / 2;
    const ru = Math.min(0.5, r / vw), rv = Math.min(0.5, r / vh);
    ctx.beginPath();
    for (let i = 0; i <= 32; i++) {
      const t = i / 32 * Math.PI * 2;
      const p = videoToOutput(u + ru * Math.cos(t), v + rv * Math.sin(t));
      const x = p.u * w, y = (1 - p.v) * h;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    if (close !== false) ctx.closePath();
  }

  function drawBrushOutline(ctx, shape, w, h) {
    const pts = shape.points || [];
    if (!pts.length) return;
    // Light centre line of the stroke.
    ctx.beginPath();
    pts.forEach((p, i) => {
      const s = videoToOutput(p.u, p.v);
      i ? ctx.lineTo(s.u * w, (1 - s.v) * h) : ctx.moveTo(s.u * w, (1 - s.v) * h);
    });
    ctx.stroke();
    // A few circles hint at the painted width without drawing thousands.
    const step = Math.max(1, Math.floor(pts.length / 24));
    ctx.globalAlpha = 0.35;
    for (let i = 0; i < pts.length; i += step) {
      brushStampPath(ctx, pts[i].u, pts[i].v, shape.size, w, h);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function drawShapeOverlay() {
    const ov = el.shapeOverlay;
    if (!ov) return;
    const { w, h } = overlayRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (ov.width !== bw || ov.height !== bh) { ov.width = bw; ov.height = bh; }
    const ctx = ov.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!state.showOutline) return;

    const shapes = state.shapes.slice();
    if (draftShape) {
      if (draftShape.type === 'brush') shapes.push({ type: 'brush', points: draftShape.points, size: draftShape.size, erase: draftShape.erase });
      else if (draftShape.type === 'freehand') shapes.push({ type: 'freehand', points: smoothPoints(draftShape.points) });
      else if (draftShape.type === 'rectangle') shapes.push({ type: 'rectangle', rect: { x0: draftShape.start.u, y0: draftShape.start.v, x1: draftShape.end.u, y1: draftShape.end.v } });
      else shapes.push({ type: 'ellipse', ellipse: { cx: (draftShape.start.u + draftShape.end.u) / 2, cy: (draftShape.start.v + draftShape.end.v) / 2, rx: Math.abs(draftShape.end.u - draftShape.start.u) / 2, ry: Math.abs(draftShape.end.v - draftShape.start.v) / 2 } });
    }

    const pt = (u, v) => { const p = videoToOutput(u, v); return [p.u * w, (1 - p.v) * h]; };
    ctx.strokeStyle = '#00e6a0';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    shapes.forEach(shape => {
      if (shape.type === 'brush') drawBrushOutline(ctx, shape, w, h);
      else if (drawShapePath(ctx, shape, pt)) ctx.stroke();
    });
    // Cursor preview is purely an editor overlay; it is never baked into
    // the mask and therefore never appears in the export.
    if (state.shapeType === 'brush' && brushCursor) {
      ctx.globalAlpha = 0.85;
      // Eraser cursor uses a distinct warm colour and dotted style.
      ctx.strokeStyle = state.brushErase ? '#ff8a94' : '#00e6a0';
      ctx.setLineDash(state.brushErase ? [2, 4] : [4, 3]);
      brushStampPath(ctx, brushCursor.u, brushCursor.v, state.brushSize, w, h);
      ctx.stroke();
      if (state.brushErase) {
        const c = videoToOutput(brushCursor.u, brushCursor.v);
        ctx.beginPath();
        ctx.moveTo(c.u * w - 4, (1 - c.v) * h);
        ctx.lineTo(c.u * w + 4, (1 - c.v) * h);
        ctx.moveTo(c.u * w, (1 - c.v) * h - 4);
        ctx.lineTo(c.u * w, (1 - c.v) * h + 4);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#00e6a0';
    }
    ctx.setLineDash([]);
  }

  function pointerToVideo(e) {
    const { left, top, w, h } = overlayRect();
    const u = (e.clientX - left) / w;
    const v = 1 - (e.clientY - top) / h;
    const p = outputToVideo(u, v);
    return { u: Math.max(0, Math.min(1, p.u)), v: Math.max(0, Math.min(1, p.v)) };
  }

  function smoothPoints(points) {
    if (points.length < 3) return points.slice();
    const out = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
      out.push({
        u: (points[i - 1].u + 2 * points[i].u + points[i + 1].u) / 4,
        v: (points[i - 1].v + 2 * points[i].v + points[i + 1].v) / 4
      });
    }
    out.push(points[points.length - 1]);
    return out;
  }

  function thinPoints(points, max) {
    if (points.length <= max) return points;
    const out = [];
    const step = (points.length - 1) / (max - 1);
    for (let i = 0; i < max - 1; i++) out.push(points[Math.round(i * step)]);
    out.push(points[points.length - 1]);
    return out;
  }

  // Fill in intermediate stamps so fast strokes have no gaps. Spacing is
  // half the brush radius in the smaller UV axis.
  function brushStampsBetween(from, to) {
    const r = brushRadii();
    const spacing = Math.max(0.001, Math.min(r.ru, r.rv) * 0.5);
    const dist = Math.hypot(to.u - from.u, to.v - from.v);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    const out = [];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      out.push({ u: from.u + (to.u - from.u) * t, v: from.v + (to.v - from.v) * t });
    }
    return out;
  }

  el.previewFrame.addEventListener('pointerdown', (e) => {
    if (state.shapeType === 'none' || e.button !== 0) return;
    // The Original / Glyph buttons live inside the preview frame. Never
    // start a drawing operation on a control - that would preventDefault()
    // the button press and make the view toggle stop working.
    if (e.target.closest && e.target.closest('button, a, input, select, textarea')) return;
    drawingShape = true;
    activePointerId = e.pointerId;
    suppressPlayClick = true;
    try { el.previewFrame.setPointerCapture(e.pointerId); } catch (_) { /* fine */ }
    const p = pointerToVideo(e);
    if (state.shapeType === 'brush') brushCursor = p;
    draftShape = {
      type: state.shapeType, start: p, end: p, points: [p],
      size: Number(state.brushSize) || 40, erase: !!state.brushErase
    };
    drawShapeOverlay();
    e.preventDefault();
  });
  el.previewFrame.addEventListener('pointermove', (e) => {
    const hoverP = pointerToVideo(e);
    if (state.shapeType === 'brush') {
      brushCursor = hoverP;
      if (!drawingShape) { drawShapeOverlay(); return; }
    }
    if (!drawingShape || !draftShape) return;
    const p = pointerToVideo(e);
    if (draftShape.type === 'freehand') {
      const pts = draftShape.points;
      const last = pts[pts.length - 1];
      if (Math.hypot(p.u - last.u, p.v - last.v) > 0.0015) pts.push(p);
    } else if (draftShape.type === 'brush') {
      const pts = draftShape.points;
      const last = pts[pts.length - 1];
      pts.push(...brushStampsBetween(last, p));
      brushCursor = p;
    } else {
      draftShape.end = p;
    }
    drawShapeOverlay();
  });
  function finishShape(e) {
    if (!drawingShape || !draftShape) return;
    const draft = draftShape;
    const p = pointerToVideo(e);
    resetDrawing(); // always release capture and clear flags first
    if (draft.type === 'brush') {
      // One continuous painting session becomes one list entry.
      const radii = brushRadii();
      addShape({
        type: 'brush', points: thinPoints(draft.points, 2000),
        size: draft.size, erase: draft.erase,
        ru: radii.ru, rv: radii.rv
      });
    } else if (draft.type === 'freehand') {
      const pts = thinPoints(smoothPoints(draft.points), 160);
      if (pts.length >= 3) addShape({ type: 'freehand', points: pts });
    } else if (draft.type === 'rectangle') {
      if (Math.abs(p.u - draft.start.u) > 0.005 && Math.abs(p.v - draft.start.v) > 0.005) {
        addShape({ type: 'rectangle', rect: { x0: draft.start.u, y0: draft.start.v, x1: p.u, y1: p.v } });
      }
    } else {
      if (Math.abs(p.u - draft.start.u) > 0.005 && Math.abs(p.v - draft.start.v) > 0.005) {
        addShape({
          type: 'ellipse',
          ellipse: {
            cx: (draft.start.u + p.u) / 2, cy: (draft.start.v + p.v) / 2,
            rx: Math.abs(p.u - draft.start.u) / 2, ry: Math.abs(p.v - draft.start.v) / 2
          }
        });
      }
    }
    drawShapeOverlay();
  }
  el.previewFrame.addEventListener('pointerup', finishShape);
  el.previewFrame.addEventListener('pointercancel', finishShape);
  // Safety nets: a lost capture or a pointer leaving the frame must never
  // leave drawing mode stuck on.
  el.previewFrame.addEventListener('lostpointercapture', resetDrawing);
  el.previewFrame.addEventListener('pointerleave', (e) => {
    if (drawingShape && e.pointerId === activePointerId) resetDrawing();
    brushCursor = null;
    drawShapeOverlay();
  });
  window.addEventListener('pointerup', (e) => {
    if (drawingShape && e.pointerId === activePointerId) resetDrawing();
  });

  // ---- Screen switching ----------------------------------------------------
  function showEditor() {
    el.landing.classList.add('hidden');
    el.editor.classList.remove('hidden');
    stopFalling();
    resizeRenderer();
  }

  function showLanding() {
    el.previewVideo.pause();
    el.editor.classList.add('hidden');
    el.landing.classList.remove('hidden');
    startFalling();
  }

  // ---- File loading --------------------------------------------------------
  function loadFile(file) {
    if (!file) return;
    currentFile = file;
    el.doneBox.classList.add('hidden');
    el.progressBox.classList.add('hidden');
    const name = file.name || 'video';
    const ext = name.split('.').pop().toLowerCase();
    const knownExt = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv', 'ogg'].includes(ext);
    const looksLikeVideo = (file.type || '').startsWith('video/');

    if (!knownExt && !looksLikeVideo) {
      toast('That does not look like a video file. Try an MP4, WebM, MOV or MKV.', true);
      return;
    }

    // Importing a new clip starts with a completely clean cutout/drawing
    // state - Clear shape and Reset now use this same routine.
    clearCutout();

    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);

    // Two elements share the same blob URL: one is the visible preview,
    // the other is the untouched source the future renderer will sample.
    el.previewVideo.src = objectUrl;
    el.sourceVideo.src = objectUrl;
    el.previewVideo.load();
    el.sourceVideo.load();

    el.fileName.textContent = name;
    state.fileName = name;
    state.duration = 0;
    el.timeCurrent.textContent = '00:00';
    el.timeTotal.textContent = '00:00';
    el.seek.value = 0;
    updateRangeFill(el.seek);
    // Loading a new clip must not silently reset the chosen Screen fit.
    applyFit(state.fit);

    if (['mkv', 'ogv', 'ogg'].includes(ext)) {
      toast('Heads up: some browsers cannot decode MKV/OGV. If it stays black, try MP4 or WebM.');
    }

    showEditor();
    // Autoplay is often blocked until the user interacts; ignore that here.
    const p = el.previewVideo.play();
    if (p && p.catch) p.catch(() => {});
  }

  el.chooseBtn.addEventListener('click', () => el.fileInput.click());
  el.dropZone.addEventListener('click', () => el.fileInput.click());
  el.dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); }
  });
  el.fileInput.addEventListener('change', (e) => {
    loadFile(e.target.files[0]);
    e.target.value = ''; // allow re-picking the same file later
  });

  // Drag and drop on the landing screen.
  ['dragenter', 'dragover'].forEach(type => {
    el.dropZone.addEventListener(type, (e) => {
      e.preventDefault();
      el.dropZone.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach(type => {
    el.dropZone.addEventListener(type, (e) => {
      e.preventDefault();
      el.dropZone.classList.remove('drag-over');
    });
  });
  el.dropZone.addEventListener('drop', (e) => {
    e.stopPropagation(); // the landing handler below would otherwise load it twice
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) loadFile(file);
  });
  // Dropping anywhere on the landing page also works.
  el.landing.addEventListener('dragover', (e) => e.preventDefault());
  el.landing.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) loadFile(file);
  });

  el.newVideoBtn.addEventListener('click', showLanding);

  // ---- Video events --------------------------------------------------------
  el.previewVideo.addEventListener('loadedmetadata', () => {
    state.duration = el.previewVideo.duration || 0;
    el.timeTotal.textContent = formatTime(state.duration);
    el.trimEnd.value = 1000;
    el.trimStart.value = 0;
    updateRangeFill(el.trimStart);
    updateRangeFill(el.trimEnd);
    el.trimStartOut.textContent = '00:00';
    el.trimEndOut.textContent = formatTime(state.duration);
    updateEstimate();
  });

  el.previewVideo.addEventListener('error', () => {
    toast('This browser could not decode that video. Try an MP4 (H.264) or WebM copy.', true);
  });

  el.previewVideo.addEventListener('timeupdate', () => {
    const d = state.duration;
    if (!d || !isFinite(d)) return;
    el.timeCurrent.textContent = formatTime(el.previewVideo.currentTime);
    el.seek.value = Math.round((el.previewVideo.currentTime / d) * 1000);
    updateRangeFill(el.seek);
  });

  function syncPlayIcon() {
    const use = $('use', el.playBtn);
    if (use) use.setAttribute('href', el.previewVideo.paused ? '#i-play' : '#i-pause');
  }
  el.previewVideo.addEventListener('play', syncPlayIcon);
  el.previewVideo.addEventListener('pause', syncPlayIcon);

  function togglePlay() {
    if (!el.previewVideo.src) { toast('Choose a video first.'); return; }
    if (el.previewVideo.paused) {
      const p = el.previewVideo.play();
      if (p && p.catch) p.catch(() => toast('Playback was blocked — click the play button.'));
    } else {
      el.previewVideo.pause();
    }
  }

  el.playBtn.addEventListener('click', togglePlay);
  el.previewVideo.addEventListener('click', () => {
    // A pointer drag that drew a cutout should not also toggle playback.
    if (suppressPlayClick) { suppressPlayClick = false; return; }
    togglePlay();
  });

  el.seek.addEventListener('input', () => {
    if (!state.duration) return;
    el.previewVideo.currentTime = (Number(el.seek.value) / 1000) * state.duration;
    el.timeCurrent.textContent = formatTime(el.previewVideo.currentTime);
    updateRangeFill(el.seek);
  });

  el.loopBtn.addEventListener('click', () => {
    state.loop = !state.loop;
    el.previewVideo.loop = state.loop;
    el.loopBtn.classList.toggle('active', state.loop);
  });

  // ---- Rotation and fit ----------------------------------------------------
  // Any change to rotation, Fit/Fill or the output shape alters the video
  // content rect. Rebuild the mask grid, canvas and outline together so the
  // drawable area can never lag behind the picture.
  function refreshCutoutGeometry() {
    resizeRenderer();
    if (renderer) renderer.setShape();
    drawShapeOverlay();
    if (renderer) renderer.render();
  }

  function applyRotation() {
    // The original view rotates through CSS; the glyph view rotates in the
    // shader, so the canvas itself is never transformed here.
    el.previewVideo.style.transform = 'rotate(' + state.rotation + 'deg)';
    el.rotationValue.textContent = state.rotation + '°';
    refreshCutoutGeometry();
  }

  function rotateBy(degrees) {
    state.rotation = (state.rotation + degrees + 360) % 360;
    applyRotation();
  }

  el.rotateLeft.addEventListener('click', () => rotateBy(-90));
  el.rotateRight.addEventListener('click', () => rotateBy(90));
  el.frameRotateLeft.addEventListener('click', () => rotateBy(-90));
  el.frameRotateRight.addEventListener('click', () => rotateBy(90));

  // One fit state drives BOTH views: the CSS variable below controls the
  // original <video>, and the WebGL shader reads the same state.fit for the
  // glyph canvas. Both duplicated Fit/Fill buttons call this one function.
  function applyFit(mode) {
    state.fit = (mode === 'fill') ? 'fill' : 'fit';
    el.previewFrame.style.setProperty('--media-fit', state.fit === 'fill' ? 'cover' : 'contain');
    $$('[data-fit]').forEach(b => b.classList.toggle('active', b.dataset.fit === state.fit));
    refreshCutoutGeometry();
  }
  $$('[data-fit]').forEach(b => b.addEventListener('click', () => applyFit(b.dataset.fit)));

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      const p = el.previewFrame.requestFullscreen && el.previewFrame.requestFullscreen();
      if (p && p.catch) p.catch(() => toast('Full screen is not available here.'));
    } else {
      document.exitFullscreen();
    }
  }
  el.fullscreenBtn.addEventListener('click', toggleFullscreen);

  // ---- Sliders, selects, switches, chips -----------------------------------
  const sliderOutputs = {
    'char-size': 'char-size-out',
    'brightness': 'brightness-out',
    'contrast': 'contrast-out',
    'saturation': 'saturation-out',
    'highlight': 'highlight-out',
    'shadow-lift': 'shadow-lift-out'
  };

  Object.keys(sliderOutputs).forEach(id => {
    const input = $('#' + id);
    const output = $('#' + sliderOutputs[id]);
    input.addEventListener('input', () => {
      output.textContent = input.value;
      const key = id === 'char-size' ? 'charSize' : id === 'shadow-lift' ? 'shadowLift' : id;
      state[key] = Number(input.value);
      updateRangeFill(input);
    });
    updateRangeFill(input);
  });

  el.trimStart.addEventListener('input', () => {
    if (Number(el.trimStart.value) > Number(el.trimEnd.value)) el.trimStart.value = el.trimEnd.value;
    state.trimStart = Number(el.trimStart.value) / 1000;
    el.trimStartOut.textContent = formatTime(state.trimStart * state.duration);
    updateRangeFill(el.trimStart);
    updateEstimate();
  });
  el.trimEnd.addEventListener('input', () => {
    if (Number(el.trimEnd.value) < Number(el.trimStart.value)) el.trimEnd.value = el.trimStart.value;
    state.trimEnd = Number(el.trimEnd.value) / 1000;
    el.trimEndOut.textContent = formatTime(state.trimEnd * state.duration);
    updateRangeFill(el.trimEnd);
    updateEstimate();
  });
  [el.trimStart, el.trimEnd].forEach(updateRangeFill);

  el.charset.addEventListener('change', () => {
    state.charset = el.charset.value;
    el.customField.classList.toggle('hidden', el.charset.value !== 'custom');
    rebuildRamp();
  });
  el.customCharset.addEventListener('input', () => {
    state.customCharset = el.customCharset.value;
    rebuildRamp();
  });

  // Custom text overrides every ramp when it is non-empty. State is updated
  // immediately (so an export always sees the latest text), while the
  // expensive atlas rebuild is debounced so typing never stutters playback.
  let customTextTimer = null;
  el.customText.addEventListener('input', () => {
    state.customText = el.customText.value;
    clearTimeout(customTextTimer);
    customTextTimer = setTimeout(() => {
      customTextTimer = null;
      rebuildRamp();
      saveLastSettings();
    }, 180);
  });
  function flushCustomText() {
    if (!customTextTimer) return;
    clearTimeout(customTextTimer);
    customTextTimer = null;
    rebuildRamp();
  }

  // Cutout controls.
  function syncBrushControls() {
    const isBrush = state.shapeType === 'brush';
    el.brushControls.classList.toggle('hidden', !isBrush);
    el.brushSize.value = state.brushSize;
    el.brushSizeOut.textContent = state.brushSize;
    updateRangeFill(el.brushSize);
    el.brushErase.checked = !!state.brushErase;
    if (!isBrush) { brushCursor = null; drawShapeOverlay(); }
  }

  el.shapeType.addEventListener('change', () => {
    state.shapeType = el.shapeType.value;
    syncBrushControls();
    applyShape();
  });
  el.brushSize.addEventListener('input', () => {
    state.brushSize = Number(el.brushSize.value);
    el.brushSizeOut.textContent = el.brushSize.value;
    updateRangeFill(el.brushSize);
    drawShapeOverlay();
  });
  el.brushErase.addEventListener('change', () => {
    state.brushErase = el.brushErase.checked;
    drawShapeOverlay();
  });
  el.shapeInvert.addEventListener('change', () => {
    state.shapeInvert = el.shapeInvert.checked;
    applyShape();
  });
  el.shapeSoft.addEventListener('input', () => {
    state.shapeSoft = Number(el.shapeSoft.value);
    el.shapeSoftOut.textContent = el.shapeSoft.value;
    updateRangeFill(el.shapeSoft);
    applyShape();
  });
  el.shapeOutline.addEventListener('change', () => {
    state.showOutline = el.shapeOutline.checked;
    drawShapeOverlay();
  });
  el.shapeUndo.addEventListener('click', () => {
    if (!state.shapes.length) { toast('Nothing to undo.'); return; }
    state.shapes.pop();
    renderShapeList();
    applyShape();
  });
  el.shapeClear.addEventListener('click', () => {
    clearCutout();
    toast('Shapes cleared');
  });

  el.invert.addEventListener('change', () => { state.invert = el.invert.checked; });
  el.keepAudio.addEventListener('change', () => { state.keepAudio = el.keepAudio.checked; });
  el.aspect.addEventListener('change', () => {
    state.aspect = el.aspect.value;
    refreshCutoutGeometry();
  });
  el.duoDark.addEventListener('input', () => { state.duoDark = el.duoDark.value; });
  el.duoLight.addEventListener('input', () => { state.duoLight = el.duoLight.value; });
  el.bgColor.addEventListener('input', () => { state.bgColor = el.bgColor.value; });

  $$('#color-modes .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      state.colorMode = chip.dataset.color;
      setActiveInGroup($$('#color-modes .chip'), chip);
      el.duotoneColors.classList.toggle('hidden', state.colorMode !== 'duotone');
    });
  });
  $$('#background-modes .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      state.background = chip.dataset.bg;
      setActiveInGroup($$('#background-modes .chip'), chip);
      el.bgCustomRow.classList.toggle('hidden', state.background !== 'custom');
    });
  });
  $$('#preset-grid .chip').forEach(chip => {
    chip.addEventListener('click', () => applyStyle(chip.dataset.style));
  });

  // Push every setting back into the visible controls (used by presets).
  function syncUIFromState() {
    function setRange(id, value, outputId) {
      const input = $('#' + id);
      input.value = value;
      updateRangeFill(input);
      if (outputId) $('#' + outputId).textContent = value;
    }
    setRange('char-size', state.charSize, 'char-size-out');
    setRange('brightness', state.brightness, 'brightness-out');
    setRange('contrast', state.contrast, 'contrast-out');
    setRange('saturation', state.saturation, 'saturation-out');
    setRange('highlight', state.highlight, 'highlight-out');
    setRange('shadow-lift', state.shadowLift, 'shadow-lift-out');

    el.charset.value = state.charset;
    el.customField.classList.toggle('hidden', state.charset !== 'custom');
    el.customCharset.value = state.customCharset;
    el.customText.value = state.customText || '';
    syncSchemaControls();
    el.shapeType.value = state.shapeType || 'none';
    syncBrushControls();
    el.shapeInvert.checked = !!state.shapeInvert;
    el.shapeSoft.value = state.shapeSoft || 0;
    el.shapeSoftOut.textContent = el.shapeSoft.value;
    updateRangeFill(el.shapeSoft);
    el.shapeOutline.checked = state.showOutline !== false;
    renderShapeList();
    syncViewUI();
    el.invert.checked = state.invert;
    el.keepAudio.checked = state.keepAudio;
    el.aspect.value = state.aspect;
    el.duoDark.value = state.duoDark;
    el.duoLight.value = state.duoLight;
    el.bgColor.value = state.bgColor;

    setActiveInGroup($$('#preset-grid .chip'), $('[data-style="' + state.style + '"]'));
    setActiveInGroup($$('#color-modes .chip'), $('[data-color="' + state.colorMode + '"]'));
    setActiveInGroup($$('#background-modes .chip'), $('[data-bg="' + state.background + '"]'));
    setActiveInGroup($$('#quality-levels .seg'), $('[data-quality="' + state.quality + '"]'));
    setActiveInGroup($$('#fps-levels .seg'), $('[data-fps="' + state.fps + '"]'));
    applyFit(state.fit); // keeps the CSS variable and both button groups in sync
    el.duotoneColors.classList.toggle('hidden', state.colorMode !== 'duotone');
    el.bgCustomRow.classList.toggle('hidden', state.background !== 'custom');
  }

  // Apply one of the six built-in starting looks.
  function applyStyle(key) {
    const preset = window.GlyphPresets.STYLES[key];
    if (!preset) return;
    Object.keys(preset).forEach(k => { state[k] = SCHEMA.toState(k, preset[k]); });
    state.style = key;
    syncUIFromState();
    rebuildRamp();
    updateQualityInfo();
  }

  function updateQualityInfo() {
    const q = QUALITY[state.quality];
    el.qualityInfo.textContent = q.label + ' · ' + state.fps + ' fps';
  }
  $$('#quality-levels .seg').forEach(btn => {
    btn.addEventListener('click', () => {
      state.quality = btn.dataset.quality;
      setActiveInGroup($$('#quality-levels .seg'), btn);
      updateQualityInfo();
      updateEstimate();
    });
  });
  $$('#fps-levels .seg').forEach(btn => {
    btn.addEventListener('click', () => {
      state.fps = Number(btn.dataset.fps);
      setActiveInGroup($$('#fps-levels .seg'), btn);
      updateQualityInfo();
      updateEstimate();
    });
  });

  // Original shows the source video; Glyph shows the live WebGL renderer.
  $$('[data-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.view = btn.dataset.view;
      applyView();
    });
  });

  // Collapsible sections.
  $$('.section-head').forEach(head => {
    head.addEventListener('click', () => head.closest('.section').classList.toggle('collapsed'));
  });

  // ---- Render estimates and export ----------------------------------------
  // These numbers are deliberately conservative guesses so the estimate is
  // useful without having to render anything first.
  const MS_PER_FRAME = { low: 120, medium: 200, high: 320, ultra: 650 };
  const MB_PER_SEC = { low: 2.5, medium: 5, high: 12, ultra: 30 };

  function renderPlan() {
    if (!state.duration) return null;
    const q = QUALITY[state.quality];
    const start = state.trimStart * state.duration;
    const end = state.trimEnd * state.duration;
    const seconds = Math.max(0.1, end - start);
    const frameCount = Math.max(1, Math.ceil(seconds * state.fps));
    const renderSeconds = (frameCount * (MS_PER_FRAME[state.quality] || 50)) / 1000 + seconds * 0.4;
    const sizeMB = (MB_PER_SEC[state.quality] || 10) * seconds / 8;
    return { q, seconds, frameCount, renderSeconds, sizeMB, startFrame: Math.floor(start * state.fps) };
  }

  function humanDuration(seconds) {
    if (!isFinite(seconds)) return 'a while';
    if (seconds < 60) return Math.max(1, Math.round(seconds)) + ' sec';
    return Math.round(seconds / 60) + ' min';
  }

  function updateEstimate() {
    const plan = renderPlan();
    if (!plan) { el.estimateText.textContent = 'Estimated time — · About — MB'; return; }
    el.estimateText.textContent = 'Estimated time ~' + humanDuration(plan.renderSeconds) +
      ' · About ' + Math.max(1, Math.round(plan.sizeMB)) + ' MB';
  }

  function outputFilename() {
    const base = (state.fileName || 'video').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_');
    return base + '_glyph_' + state.quality + '.mp4';
  }

  function setRenderingUI(active) {
    rendering = active;
    el.renderBtn.disabled = active;
    el.renderBtn.style.opacity = active ? '0.55' : '1';
    el.progressBox.classList.toggle('hidden', !active);
    if (active) el.doneBox.classList.add('hidden');
  }

  el.renderBtn.addEventListener('click', async () => {
    if (!el.previewVideo.src || !currentFile) { toast('Choose a video first.'); return; }
    if (rendering) return;
    flushCustomText(); // make sure the preview and the export use the same text
    const plan = renderPlan();
    if (!plan) { toast('The video is still loading. Try again in a moment.'); return; }

    // Clear warning before a long Ultra render.
    if (state.quality === 'ultra' && plan.seconds > 20) {
      const ok = window.confirm(
        'Ultra renders are slow and large.\n\n' +
        'This clip: ' + plan.seconds.toFixed(0) + ' s · ' + plan.frameCount + ' frames\n' +
        'Estimated time: ' + humanDuration(plan.renderSeconds) + '\n' +
        'Estimated size: about ' + Math.round(plan.sizeMB) + ' MB\n\nContinue anyway?'
      );
      if (!ok) return;
    }

    setRenderingUI(true);
    mcpRenderState = { status: 'starting', percent: 0, message: 'Starting', name: null, size: null };
    postMcpRenderState();
    el.progressPercent.textContent = '0%';
    el.progressFill.style.width = '0%';
    el.progressEta.textContent = 'Estimating…';
    el.progressLabel.textContent = 'Rendering…';
    el.progressThumb.removeAttribute('src');

    const filename = outputFilename();
    pipeline = new window.GlyphRenderPipeline(state, el.sourceVideo, {
      onPhase(text) { el.progressLabel.textContent = text; },
      onThumb(url) { el.progressThumb.src = url; },
      onProgress(p) {
        el.progressPercent.textContent = p.percent + '%';
        el.progressFill.style.width = p.percent + '%';
        el.progressEta.textContent = p.eta === null
          ? 'Estimating…'
          : 'About ' + humanDuration(p.eta) + ' left · frame ' + p.frame + '/' + p.total;
        mcpRenderState = { status: 'rendering', percent: p.percent, message: el.progressEta.textContent, name: null, size: null };
        postMcpRenderState();
      }
    });

    try {
      const result = await pipeline.run({
        file: currentFile,
        quality: state.quality,
        width: plan.q.w,
        height: plan.q.h,
        fps: state.fps,
        startFrame: plan.startFrame,
        frameCount: plan.frameCount,
        filename,
        keepAudio: state.keepAudio
      });
      el.doneFile.textContent = result.name + ' · ' + (result.size / 1048576).toFixed(1) + ' MB';
      el.downloadBtn.href = '/api/output/' + encodeURIComponent(result.name);
      el.downloadBtn.setAttribute('download', result.name);
      el.lastOutputName = result.name;
      el.doneBox.classList.remove('hidden');
      el.progressBox.classList.add('hidden');
      mcpRenderState = { status: 'done', percent: 100, message: 'Render complete', name: result.name, size: result.size };
      postMcpRenderState();
      toast('Render complete: ' + result.name);
    } catch (err) {
      const cancelled = err && err.name === 'CancelledError';
      const message = String((err && err.message) || '');
      const friendly = /fetch|network|abort|load failed/i.test(message)
        ? 'Lost connection to the local server. Is the GlyphReel Server window still open?'
        : (message || 'unknown error');
      mcpRenderState = { status: cancelled ? 'cancelled' : 'error', percent: 0, message: friendly, name: null, size: null };
      postMcpRenderState();
      toast(cancelled ? 'Render cancelled. Temporary files were cleaned up.'
        : ('Render failed: ' + friendly), !cancelled);
    } finally {
      if (pipeline) { pipeline.dispose(); pipeline = null; }
      setRenderingUI(false);
    }
  });

  el.cancelBtn.addEventListener('click', () => {
    if (pipeline) {
      pipeline.cancel();
      el.progressLabel.textContent = 'Cancelling…';
      mcpRenderState = { status: 'cancelled', percent: 0, message: 'Cancelling', name: null, size: null };
      postMcpRenderState();
    }
  });

  el.downloadBtn.addEventListener('click', (e) => {
    if (!el.downloadBtn.href) { e.preventDefault(); toast('No finished render to download yet.'); }
  });

  el.openFolderBtn.addEventListener('click', async () => {
    if (!el.lastOutputName) { toast('No finished render yet.'); return; }
    try {
      const res = await fetch('/api/output/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: el.lastOutputName })
      });
      if (!res.ok) throw new Error('Could not open folder');
    } catch (_) { toast('Could not open the output folder automatically.'); }
  });
  // ---- Saved presets (localStorage) ---------------------------------------
  function readStore(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) { return fallback; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (_) { /* storage disabled (e.g. private browsing) - not critical */ }
  }
  function snapshotSettings() {
    const out = {};
    // Persist UI units so restoring can convert back with the same scale.
    SAVED_KEYS.forEach(k => { out[k] = SCHEMA.fromState(k, state[k]); });
    return out;
  }
  function restoreSettings() {
    const saved = readStore(STORAGE_LAST, null);
    if (!saved || typeof saved !== 'object') return;
    SAVED_KEYS.forEach(k => {
      if (saved[k] !== undefined && typeof saved[k] === typeof state[k]) {
        state[k] = SCHEMA.toState(k, saved[k]);
      }
    });
  }
  function saveLastSettings() { writeStore(STORAGE_LAST, snapshotSettings()); }
  function getPresets() {
    const list = readStore(STORAGE_PRESETS, []);
    return Array.isArray(list) ? list : [];
  }
  function setPresets(list) { writeStore(STORAGE_PRESETS, list); }

  function renderSavedPresets() {
    const list = getPresets();
    const host = $('#saved-list');
    host.innerHTML = '';
    if (!list.length) {
      const p = document.createElement('p');
      p.className = 'empty-note';
      p.textContent = 'No saved presets yet. Use "Save current as preset" in the Style section.';
      host.appendChild(p);
      return;
    }
    list.forEach((entry, index) => {
      const row = document.createElement('div');
      row.className = 'saved-preset';
      const label = document.createElement('span');
      label.textContent = entry.name;

      const actions = document.createElement('div');
      actions.className = 'row-actions';

      const apply = document.createElement('button');
      apply.textContent = 'Apply';
      apply.addEventListener('click', () => {
        SAVED_KEYS.forEach(k => {
          const v = entry.settings && entry.settings[k];
          if (v !== undefined && typeof v === typeof state[k]) state[k] = SCHEMA.toState(k, v);
        });
        syncUIFromState();
        rebuildRamp();
        updateQualityInfo();
        updateEstimate();
        closeOverlays();
        toast('Applied preset "' + entry.name + '"');
        saveLastSettings();
      });

      const del = document.createElement('button');
      del.textContent = 'Delete';
      del.addEventListener('click', () => {
        setPresets(getPresets().filter((_, i) => i !== index));
        renderSavedPresets();
        toast('Deleted preset "' + entry.name + '"');
      });

      actions.appendChild(apply);
      actions.appendChild(del);
      row.appendChild(label);
      row.appendChild(actions);
      host.appendChild(row);
    });
  }

  function openSavePreset() {
    el.presetName.value = '';
    el.savePresetOverlay.classList.remove('hidden');
    el.presetName.focus();
  }

  el.saveStyleBtn.addEventListener('click', openSavePreset);
  el.savePresetClose.addEventListener('click', () => el.savePresetOverlay.classList.add('hidden'));
  el.presetSaveCancel.addEventListener('click', () => el.savePresetOverlay.classList.add('hidden'));
  el.presetSaveConfirm.addEventListener('click', () => {
    const name = el.presetName.value.trim();
    if (!name) { toast('Give the preset a name first.'); return; }
    const list = getPresets();
    list.push({ name: name.slice(0, 40), settings: snapshotSettings() });
    setPresets(list);
    el.savePresetOverlay.classList.add('hidden');
    renderSavedPresets();
    toast('Saved preset "' + name + '"');
    saveLastSettings();
  });

  el.presetBtn.addEventListener('click', () => {
    renderSavedPresets();
    el.presetOverlay.classList.remove('hidden');
  });

  // Restore every panel setting from the same DEFAULTS the app starts with.
  // SAVED_KEYS is exactly the list of settings shown in the panel - runtime
  // values (video, duration, play state, view) are deliberately left alone.
  el.resetBtn.addEventListener('click', () => {
    clearTimeout(customTextTimer);
    customTextTimer = null;
    SAVED_KEYS.forEach(key => { state[key] = DEFAULTS[key]; });
    // Cutout geometry is drawn, not a saved setting - reset always clears it.
    clearCutout();
    syncUIFromState();
    applyRotation();
    rebuildRamp();
    applyShape();
    updateQualityInfo();
    updateEstimate();
    saveLastSettings();
    toast('Settings reset to default');
  });

  // ---- Help overlay --------------------------------------------------------
  function openHelp() { el.helpOverlay.classList.remove('hidden'); }
  function closeOverlays() {
    el.helpOverlay.classList.add('hidden');
    el.presetOverlay.classList.add('hidden');
    el.savePresetOverlay.classList.add('hidden');
  }
  el.helpBtn.addEventListener('click', openHelp);
  el.landingHelp.addEventListener('click', openHelp);
  el.helpClose.addEventListener('click', closeOverlays);
  el.presetClose.addEventListener('click', closeOverlays);
  [el.helpOverlay, el.presetOverlay, el.savePresetOverlay].forEach(overlay => {
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeOverlays(); });
  });

  // ---- Keyboard shortcuts --------------------------------------------------
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeOverlays(); return; }
    // While a dialog is open, only Escape should do anything.
    const overlayOpen = !el.helpOverlay.classList.contains('hidden') ||
      !el.presetOverlay.classList.contains('hidden') ||
      !el.savePresetOverlay.classList.contains('hidden');
    if (overlayOpen) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag)) return;
    if (el.editor.classList.contains('hidden')) return;

    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFullscreen(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); rotateBy(90); }
    else if (e.key === '?') { e.preventDefault(); openHelp(); }
  });

  // ---- Animated falling characters on the landing screen -------------------
  const GLYPHS = '@#%*+=-:.0123456789ABCDEFXYZ'.split('');

  function stopFalling() {
    if (!falling) return;
    cancelAnimationFrame(falling.raf);
    window.removeEventListener('resize', falling.resize);
    falling = null;
  }

  function startFalling() {
    stopFalling();
    const canvas = el.fallingBg;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const fontSize = 16;
    let columns = [];
    let w = 0, h = 0;

    function resize() {
      w = canvas.clientWidth || window.innerWidth;
      h = canvas.clientHeight || window.innerHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.ceil(w / fontSize);
      columns = Array.from({ length: count }, () => ({
        y: Math.random() * -h,
        speed: 0.5 + Math.random() * 1.4,
        char: GLYPHS[(Math.random() * GLYPHS.length) | 0]
      }));
    }

    let last = 0;
    let raf = 0;
    function frame(time) {
      // Roughly 22 fps is plenty for a soft background and saves CPU.
      if (time - last < 45) { raf = requestAnimationFrame(frame); return; }
      last = time;

      ctx.fillStyle = 'rgba(10, 11, 13, 0.085)';
      ctx.fillRect(0, 0, w, h);
      ctx.font = '15px "JetBrains Mono", monospace';
      ctx.textBaseline = 'top';

      for (let i = 0; i < columns.length; i++) {
        const col = columns[i];
        const x = i * fontSize;
        if (Math.random() > 0.93) col.char = GLYPHS[(Math.random() * GLYPHS.length) | 0];
        ctx.fillStyle = 'rgba(0, 230, 160, 0.34)';
        ctx.fillText(col.char, x, col.y);
        ctx.fillStyle = 'rgba(180, 255, 225, 0.75)';
        ctx.fillText(col.char, x, col.y - fontSize);
        col.y += col.speed * fontSize * 0.6;
        if (col.y > h + fontSize && Math.random() > 0.975) {
          col.y = -fontSize * (1 + Math.random() * 20);
          col.speed = 0.5 + Math.random() * 1.4;
        }
      }
      raf = requestAnimationFrame(frame);
    }

    resize();
    window.addEventListener('resize', resize);
    raf = requestAnimationFrame(frame);
    falling = { raf, resize };
  }

  // Start once fonts are ready so the monospace glyphs are correct.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(startFalling);
  } else {
    startFalling();
  }

  // ---- Shared-schema UI helpers -------------------------------------------
  // The markup already contains the controls; their options, ranges and
  // defaults are refreshed from the schema so future settings need no edits.
  function applySchemaToUI() {
    SCHEMA.ALL.forEach(def => {
      const groupIds = ['preset-grid', 'color-modes', 'background-modes', 'fit-modes', 'quality-levels', 'fps-levels'];
      if (def.el && groupIds.indexOf(def.el) === -1) {
        const node = document.getElementById(def.el);
        if (node && node.tagName === 'SELECT' && def.options) {
          node.innerHTML = '';
          def.options.forEach(opt => {
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.label;
            node.appendChild(o);
          });
        }
        if (node && node.type === 'range' && def.type === 'slider') {
          node.min = def.min; node.max = def.max; node.step = def.step;
        }
      }
    });
  }

  function syncSchemaControls() {
    SCHEMA.ALL.forEach(def => {
      const node = def.el && document.getElementById(def.el);
      if (!node) return;
      const value = SCHEMA.fromState(def.key, state[def.key]);
      if (node.type === 'checkbox') node.checked = !!value;
      else if (node.tagName === 'SELECT' || node.type === 'range' || node.type === 'text' || node.type === 'color') node.value = value;
      if (def.output) {
        const out = document.getElementById(def.output);
        if (out) out.textContent = value;
      }
    });
  }

  function applySetting(key, rawValue) {
    const def = SCHEMA.get(key);
    if (!def) throw new Error('Unknown setting "' + key + '".');
    const check = SCHEMA.validate(key, rawValue);
    if (!check.ok) throw new Error(check.error);
    state[key] = SCHEMA.toState(key, check.value);
    // Side effects that the UI handlers normally perform.
    if (key === 'charset' || key === 'customCharset' || key === 'customText') rebuildRamp();
    if (key === 'style') applyStyle(state.style);
    if (key === 'rotation') applyRotation();
    if (key === 'fit') applyFit(state.fit);
    if (key === 'shapeType' || key === 'shapeSoft' || key === 'shapeInvert' ||
        key === 'showOutline' || key === 'brushSize' || key === 'brushErase') {
      if (key === 'brushSize' || key === 'brushErase') syncBrushControls();
      applyShape();
    }
    syncUIFromState();
    updateQualityInfo();
    updateEstimate();
    saveLastSettings();
    if (renderer) renderer.render();
    return SCHEMA.fromState(key, state[key]);
  }

  // MCP clients send a flat map in documented usage, but some wrap it in
  // {values:{...}} / {settings:{...}} or send a JSON string. Accept all of
  // those shapes so a wrapper key can never be mistaken for a setting.
  function normalizeSettingsInput(input) {
    let data = input;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (_) { throw new Error('set_settings needs a JSON object of setting names and values.'); }
    }
    if (Array.isArray(data)) {
      const out = {};
      data.forEach(item => {
        if (item && typeof item === 'object' && typeof item.key === 'string') out[item.key] = item.value;
      });
      return out;
    }
    if (!data || typeof data !== 'object') throw new Error('set_settings needs an object of setting names and values.');
    if (data.values && typeof data.values === 'object' && !SCHEMA.get('values')) return normalizeSettingsInput(data.values);
    if (data.settings && typeof data.settings === 'object' && !SCHEMA.get('settings')) return normalizeSettingsInput(data.settings);
    const out = {};
    Object.keys(data).forEach(key => {
      const value = data[key];
      if (value && typeof value === 'object' && !Array.isArray(value) && 'value' in value) out[key] = value.value;
      else out[key] = value;
    });
    return out;
  }

  function resetSection(id) {
    if (!id || id === 'all') {
      SAVED_KEYS.forEach(key => { state[key] = SCHEMA.toState(key, DEFAULTS[key]); });
      state.shapes = [];
      if (renderer) renderer.clearShape();
    } else {
      const section = SCHEMA.findSection(id);
      if (!section) throw new Error('Unknown section "' + id + '". Valid sections: ' + SCHEMA.SECTIONS.map(s => s.id).join(', '));
      section.settings.forEach(s => { state[s.key] = SCHEMA.toState(s.key, s.default); });
      if (id === 'cutout') { state.shapes = []; if (renderer) renderer.clearShape(); }
    }
    syncUIFromState();
    applyRotation();
    applyFit(state.fit);
    rebuildRamp();
    renderShapeList();
    applyShape();
    updateQualityInfo();
    updateEstimate();
    saveLastSettings();
    if (renderer) renderer.render();
    return true;
  }

  function seekToTime(seconds) {
    const v = el.previewVideo;
    if (!v || !v.src) return Promise.resolve(false);
    const t = Math.max(0, Math.min(v.duration || 0, Number(seconds) || 0));
    if (Math.abs(v.currentTime - t) < 0.01) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = () => { v.removeEventListener('seeked', done); resolve(true); };
      const timer = setTimeout(done, 3000);
      v.addEventListener('seeked', () => { clearTimeout(timer); done(); });
      try { v.currentTime = t; } catch (_) { clearTimeout(timer); done(); }
    });
  }

  function drawGridOnCanvas(ctx, w, h) {
    const cols = 8, rows = 6;
    const cellCenters = {};
    const oa = w / h;
    const va = videoAspect();
    // Map normalized VIDEO CONTENT coordinates into this output canvas.
    // This keeps every cell on the picture, never on letterbox/pillarbox.
    const toCanvas = (u, v) => {
      const p = window.GlyphRenderer.videoToOutputUV(u, v, state, oa, va);
      return [p.u * w, (1 - p.v) * h];
    };
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,230,160,0.38)';
    for (let c = 1; c < cols; c++) {
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const p = toCanvas(c / cols, i / 40);
        i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
      }
      ctx.stroke();
    }
    for (let r = 1; r < rows; r++) {
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const p = toCanvas(i / 40, r / rows);
        i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
      }
      ctx.stroke();
    }
    ctx.font = '700 13px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#00e6a0';
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 3;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const label = String.fromCharCode(65 + c) + (r + 1);
        const u = (c + 0.5) / cols;
        const v = 1 - (r + 0.5) / rows;
        const p = toCanvas(u, v);
        ctx.strokeText(label, p[0], p[1]);
        ctx.fillText(label, p[0], p[1]);
        cellCenters[label] = { u: +u.toFixed(5), v: +v.toFixed(5) };
      }
    }
    ctx.restore();
    return {
      cols, rows,
      labels: 'A-H left to right, 1-6 top to bottom (for example C4)',
      mapping: 'u = (columnIndex + 0.5) / cols, v = 1 - (rowIndex + 0.5) / rows, in VIDEO CONTENT space',
      cellCenters
    };
  }

  async function getFrameData(options) {
    const opts = options || {};
    const view = opts.view === 'original' ? 'original' : 'glyph';
    if (opts.at_time !== undefined && opts.at_time !== null) await seekToTime(opts.at_time);
    if (renderer) {
      // Force the video texture to refresh; a paused video can otherwise
      // reuse a stale (or blank) texture after a seek or a Fit/Fill change.
      renderer._lastTime = null;
      renderer._lastSrc = null;
      renderer.render();
    }
    const ar = renderer && renderer.canvas.height ? renderer.canvas.width / renderer.canvas.height : 16 / 9;
    const w = 960;
    const h = Math.round(w / ar);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    if (view === 'glyph' && renderer) ctx.drawImage(renderer.canvas, 0, 0, w, h);
    else window.GlyphRenderer.drawFullVideo(ctx, el.previewVideo, state, w, h);

    if (opts.show_outlines !== false && state.shapes.length) {
      const previous = state.showOutline;
      state.showOutline = true;
      drawShapeOverlay();
      ctx.drawImage(el.shapeOverlay, 0, 0, w, h);
      state.showOutline = previous;
      drawShapeOverlay();
    }
    const grid = opts.show_grid === false ? null : drawGridOnCanvas(ctx, w, h);
    const coordinateSpace = 'Normalized to the visible VIDEO CONTENT area: u=0,v=0 is the top-left of the video picture, u=1,v=1 is its bottom-right. Letterbox/pillarbox bars are outside this space; rotation and Fit/Fill are applied around it.';
    return { dataURL: canvas.toDataURL('image/png'), width: w, height: h, view, grid, coordinateSpace };
  }

  function normalizePoint(p) {
    if (!p || typeof p.u !== 'number' || typeof p.v !== 'number') {
      throw new Error('Each point needs numeric u and v in 0..1.');
    }
    if (p.u < 0 || p.u > 1 || p.v < 0 || p.v > 1) {
      throw new Error('Points must be inside 0..1 (got u=' + p.u + ', v=' + p.v + ').');
    }
    return { u: p.u, v: p.v };
  }

  // ---- Agent API used by the built-in MCP bridge ---------------------------
  window.GlyphReelAgent = {
    listSettings() {
      return SCHEMA.SECTIONS.map(s => ({
        id: s.id, title: s.title,
        settings: s.settings.map(d => {
          const out = {
            key: d.key, label: d.label, type: d.type,
            default: d.default,
            current: SCHEMA.fromState(d.key, state[d.key])
          };
          if (d.options) out.options = d.options.map(o => o.value);
          if (d.min !== undefined) out.min = d.min;
          if (d.max !== undefined) out.max = d.max;
          if (d.step !== undefined) out.step = d.step;
          if (d.maxLength !== undefined) out.maxLength = d.maxLength;
          if (d.key === 'trimStart' || d.key === 'trimEnd') {
            out.unit = '0..1000 = 0..100% of the video duration (internal state is 0..1)';
          }
          return out;
        })
      }));
    },
    getSetting(key) {
      const def = SCHEMA.get(key);
      if (!def) throw new Error('Unknown setting "' + key + '".');
      return { key, value: SCHEMA.fromState(key, state[key]) };
    },
    setSettings(values) {
      const map = normalizeSettingsInput(values);
      const applied = [];
      const failed = [];
      Object.keys(map).forEach(key => {
        const def = SCHEMA.get(key);
        if (!def) {
          failed.push({ key, error: 'Unknown setting "' + key + '". Valid settings: ' + SCHEMA.keys().join(', ') });
          return;
        }
        const check = SCHEMA.validate(key, map[key]);
        if (!check.ok) {
          failed.push({ key, error: check.error, valid: def.options ? def.options.map(o => o.value) : (def.min !== undefined ? { min: def.min, max: def.max, step: def.step } : undefined) });
          return;
        }
        const expected = SCHEMA.toState(key, check.value);
        try {
          applySetting(key, check.value);
        } catch (err) {
          // A side-effect threw, but the value may already be stored. Verify
          // instead of reporting a false failure for a setting that applied.
          if (state[key] === expected) { /* applied despite the side-effect */ }
          else {
            failed.push({ key, error: (err && err.message) || String(err) });
            return;
          }
        }
        applied.push({ key, value: SCHEMA.fromState(key, state[key]) });
      });
      return { applied, failed, appliedCount: applied.length, failedCount: failed.length };
    },
    resetSettings(section) { return resetSection(section); },
    async loadVideo(url, name) {
      if (!url) throw new Error('A video URL is required.');
      const res = await fetch(url);
      if (!res.ok) throw new Error('Could not fetch the video from the local server.');
      const blob = await res.blob();
      const file = new File([blob], name || 'video.mp4', { type: blob.type || 'video/mp4' });
      loadFile(file);
      await new Promise(resolve => {
        if (el.previewVideo.readyState >= 2) return resolve(true);
        el.previewVideo.addEventListener('loadeddata', () => resolve(true), { once: true });
        setTimeout(resolve, 5000);
      });
      return { loaded: true, name: file.name, duration: state.duration };
    },
    async playback(action, value) {
      const v = el.previewVideo;
      if (!v || !v.src) throw new Error('No video loaded. Call load_video first.');
      if (action === 'play') { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
      else if (action === 'pause') v.pause();
      else if (action === 'toggle') { if (v.paused) this.playback('play'); else v.pause(); }
      else if (action === 'loop') { state.loop = !state.loop; v.loop = state.loop; el.loopBtn.classList.toggle('active', state.loop); }
      else if (action === 'seek') await seekToTime(value);
      else if (action === 'view') {
        if (value !== 'original' && value !== 'glyph') throw new Error('View must be "original" or "glyph".');
        state.view = value; applyView();
      } else throw new Error('Unknown playback action "' + action + '". Use play, pause, toggle, loop, seek or view.');
      return { time: +v.currentTime.toFixed(3), duration: +(v.duration || 0).toFixed(3), paused: v.paused, loop: state.loop, view: state.view };
    },
    getFrame(options) { return getFrameData(options); },
    addShape(shape) {
      if (!shape || !shape.type) throw new Error('A shape needs a type: rectangle, ellipse, freehand or brush.');
      let out;
      if (shape.type === 'rectangle' || shape.type === 'ellipse') {
        const a = normalizePoint(shape.x0 !== undefined ? { u: shape.x0, v: shape.y0 } : shape.from);
        const b = normalizePoint(shape.x1 !== undefined ? { u: shape.x1, v: shape.y1 } : shape.to);
        if (shape.type === 'rectangle') out = { type: 'rectangle', rect: { x0: a.u, y0: a.v, x1: b.u, y1: b.v } };
        else out = { type: 'ellipse', ellipse: { cx: (a.u + b.u) / 2, cy: (a.v + b.v) / 2, rx: Math.abs(b.u - a.u) / 2, ry: Math.abs(b.v - a.v) / 2 } };
      } else if (shape.type === 'freehand' || shape.type === 'brush') {
        if (!Array.isArray(shape.points) || shape.points.length < 2) throw new Error(shape.type + ' needs at least two points.');
        const points = shape.points.map(normalizePoint);
        if (shape.type === 'freehand') out = { type: 'freehand', points };
        else {
          const radii = brushRadii();
          out = { type: 'brush', points, size: Number(shape.brushSize) || state.brushSize, erase: !!shape.erase, ru: radii.ru, rv: radii.rv };
        }
      } else throw new Error('Unknown shape type "' + shape.type + '".');
      addShape(out);
      return { count: state.shapes.length, index: state.shapes.length - 1, type: out.type, shapes: this.listShapes() };
    },
    listShapes() {
      return state.shapes.map((s, i) => ({
        index: i,
        label: (s.erase && s.type === 'brush' ? 'Eraser' : shapeName(s.type)) + ' ' + (i + 1),
        type: s.type, erase: !!s.erase,
        points: s.points ? s.points.length : null
      }));
    },
    deleteShape(index) {
      const i = Number(index);
      if (!Number.isInteger(i) || i < 0 || i >= state.shapes.length) throw new Error('Shape index out of range. There are ' + state.shapes.length + ' shapes.');
      state.shapes.splice(i, 1);
      renderShapeList();
      applyShape();
      return { removed: i, count: state.shapes.length, shapes: this.listShapes() };
    },
    undoShape() {
      if (!state.shapes.length) throw new Error('No shapes to undo.');
      state.shapes.pop();
      renderShapeList();
      applyShape();
      return { count: state.shapes.length, shapes: this.listShapes() };
    },
    clearShapes() { clearCutout(); return { count: 0, shapes: [] }; },
    startRender() {
      if (rendering) throw new Error('A render is already running.');
      if (!el.previewVideo.src) throw new Error('No video loaded.');
      el.renderBtn.click();
      return { started: true, status: mcpRenderState.status };
    },
    renderStatus() {
      const status = Object.assign({ rendering }, mcpRenderState);
      if (status.name) status.path = 'output/' + status.name;
      return status;
    },
    cancelRender() {
      if (!rendering) throw new Error('No render is running.');
      el.cancelBtn.click();
      return { cancelled: true };
    },
    getAppState() {
      return {
        videoLoaded: !!el.previewVideo.src,
        fileName: state.fileName || null,
        duration: +(state.duration || 0).toFixed(3),
        time: +(el.previewVideo.currentTime || 0).toFixed(3),
        view: state.view,
        shapeCount: state.shapes.length,
        shapes: this.listShapes(),
        rendering,
        renderStatus: mcpRenderState.status,
        mcpEnabled: window.GlyphMcpEnabled !== false
      };
    }
  };

  function initMcpUI() {
    const url = location.protocol + '//' + location.host + '/mcp';
    el.mcpAddress.value = url;
    el.mcpConfig.value =
      '{\n  "mcpServers": {\n    "glyphreel": {\n      "type": "http",\n      "url": "' + url + '"\n    }\n  }\n}';
    el.mcpPrompt.value =
      'You control GlyphReel through its MCP tools. Start with get_app_state and list_settings. ' +
      'Use get_frame with the grid to look at the video; letters A-H run left to right and rows 1-6 top to bottom. ' +
      'Convert a cell such as C4 into normalized coordinates with the mapping returned by get_frame. ' +
      'Draw shapes with add_shape or add_brush_stroke, then call get_frame again with outlines to check and nudge them. ' +
      'Only when the cutout looks right, call render and report the final path and size.';
    el.mcpEnabled.addEventListener('change', async () => {
      try {
        const res = await fetch('/api/mcp/config', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: el.mcpEnabled.checked })
        });
        if (!res.ok) throw new Error('failed');
        window.GlyphMcpEnabled = el.mcpEnabled.checked;
        toast(el.mcpEnabled.checked ? 'MCP server enabled' : 'MCP server disabled');
      } catch (_) { toast('Could not update the MCP setting.', true); }
    });
    fetch('/api/mcp/config').then(r => r.json()).then(d => {
      if (d && typeof d.enabled === 'boolean') {
        el.mcpEnabled.checked = d.enabled;
        window.GlyphMcpEnabled = d.enabled;
      }
    }).catch(() => {});
  }

  // ---- Init ----------------------------------------------------------------
  applySchemaToUI();
  initMcpUI();
  restoreSettings();
  updateRangeFill(el.seek);
  updateQualityInfo();
  applyRotation();
  applyView();
  syncUIFromState();
  initRenderer();

  // Keep the drawing buffer in sync with the preview panel size.
  if (window.ResizeObserver) {
    new ResizeObserver(resizeRenderer).observe(el.previewFrame);
  } else {
    window.addEventListener('resize', resizeRenderer);
  }

  // Remember settings between visits (cheap periodic save + final save).
  setInterval(saveLastSettings, 1500);
  window.addEventListener('beforeunload', saveLastSettings);

  // Friendly, human-facing errors - never a raw stack trace in the UI.
  window.addEventListener('error', (e) => {
    toast('Something went wrong: ' + (e.message || 'unknown error'), true);
  });
  window.addEventListener('unhandledrejection', (e) => {
    toast('A background task failed. Please try again.', true);
    if (e.preventDefault) e.preventDefault();
  });

  // Expose state for debugging in DevTools.
  window.GlyphReel = {
    state, QUALITY, toast,
    get renderer() { return renderer; },
    applyStyle, syncUIFromState, saveLastSettings
  };
})();
