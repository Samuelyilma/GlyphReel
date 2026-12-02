/*
 * GlyphReel - single source of truth for every user setting.
 * ------------------------------------------------------------------
 * Loaded by the browser as a plain script and by the Node server with
 * require(). Both the UI and the built-in MCP server derive their
 * defaults, ranges, options and tool schemas from this one file.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GlyphSettingsSchema = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // scale maps UI slider units to the internal state value (trim uses
  // 0..1000 in the UI but 0..1 internally).
  const SECTIONS = [
    { id: 'style', title: 'Style presets', settings: [
      { key: 'style', label: 'Style preset', type: 'select', el: 'preset-grid', options: [
        { value: 'matrix', label: 'Matrix Green' }, { value: 'fullcolor', label: 'Full Color' },
        { value: 'mono', label: 'Black & White' }, { value: 'amber', label: 'Amber Terminal' },
        { value: 'cyberpunk', label: 'Cyberpunk' }, { value: 'blueprint', label: 'Blueprint' }
      ], default: 'fullcolor' }
    ]},
    { id: 'characters', title: 'Characters', settings: [
      { key: 'charset', label: 'Character set', type: 'select', el: 'charset', options: [
        { value: 'classic', label: 'Classic Ramp' }, { value: 'letters', label: 'Letters Only' },
        { value: 'symbols', label: 'Numbers & Symbols' }, { value: 'dense', label: 'Dense Detail' },
        { value: 'minimal', label: 'Minimal Ramp' }, { value: 'custom', label: 'Custom text…' }
      ], default: 'classic' },
      { key: 'customCharset', label: 'Custom characters', type: 'text', el: 'custom-charset', default: ' .:-=+*#%@', maxLength: 80 },
      { key: 'customText', label: 'Custom text', type: 'text', el: 'custom-text', default: '' },
      { key: 'charSize', label: 'Character size', type: 'slider', el: 'char-size', output: 'char-size-out', min: 6, max: 32, step: 1, default: 12 },
      { key: 'invert', label: 'Invert', type: 'toggle', el: 'invert', default: false }
    ]},
    { id: 'adjustments', title: 'Adjustments', settings: [
      { key: 'brightness', label: 'Brightness', type: 'slider', el: 'brightness', output: 'brightness-out', min: 0, max: 100, step: 1, default: 55 },
      { key: 'contrast', label: 'Contrast', type: 'slider', el: 'contrast', output: 'contrast-out', min: 0, max: 100, step: 1, default: 60 },
      { key: 'saturation', label: 'Saturation', type: 'slider', el: 'saturation', output: 'saturation-out', min: 0, max: 100, step: 1, default: 70 },
      { key: 'highlight', label: 'Highlight intensity', type: 'slider', el: 'highlight', output: 'highlight-out', min: 0, max: 100, step: 1, default: 45 },
      { key: 'shadowLift', label: 'Shadow lift', type: 'slider', el: 'shadow-lift', output: 'shadow-lift-out', min: 0, max: 100, step: 1, default: 0 }
    ]},
    { id: 'color', title: 'Color', settings: [
      { key: 'colorMode', label: 'Color mode', type: 'select', el: 'color-modes', options: [
        { value: 'original', label: 'Original' }, { value: 'matrix', label: 'Matrix' },
        { value: 'amber', label: 'Amber' }, { value: 'mono', label: 'B & W' }, { value: 'duotone', label: 'Duotone' }
      ], default: 'original' },
      { key: 'duoDark', label: 'Duotone dark', type: 'color', el: 'duo-dark', default: '#101b3a' },
      { key: 'duoLight', label: 'Duotone light', type: 'color', el: 'duo-light', default: '#ff2bd6' },
      { key: 'background', label: 'Background', type: 'select', el: 'background-modes', options: [
        { value: 'black', label: 'Black' }, { value: 'custom', label: 'Custom color' }, { value: 'dim', label: 'Dimmed video' }
      ], default: 'black' },
      { key: 'bgColor', label: 'Background color', type: 'color', el: 'bg-color', default: '#05070a' }
    ]},
    { id: 'framing', title: 'Framing', settings: [
      { key: 'rotation', label: 'Rotation', type: 'slider', el: 'rotation-value', min: 0, max: 270, step: 90, default: 0, unit: '°' },
      { key: 'fit', label: 'Screen fit', type: 'select', el: 'fit-modes', options: [
        { value: 'fit', label: 'Fit' }, { value: 'fill', label: 'Fill' }
      ], default: 'fit' },
      { key: 'aspect', label: 'Output shape', type: 'select', el: 'aspect', options: [
        { value: '16:9', label: '16:9 · Widescreen' }, { value: '21:9', label: '21:9 · Ultrawide' },
        { value: '9:16', label: '9:16 · Vertical' }, { value: 'source', label: 'Same as source' }
      ], default: '16:9' }
    ]},
    { id: 'quality', title: 'Quality', settings: [
      { key: 'quality', label: 'Quality level', type: 'select', el: 'quality-levels', options: [
        { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }, { value: 'ultra', label: 'Ultra' }
      ], default: 'high' },
      { key: 'fps', label: 'Frame rate', type: 'select', el: 'fps-levels', options: [
        { value: 24, label: '24' }, { value: 30, label: '30' }, { value: 60, label: '60' }
      ], default: 30 }
    ]},
    { id: 'cutout', title: 'Cutout', settings: [
      { key: 'shapeType', label: 'Shape type', type: 'select', el: 'shape-type', options: [
        { value: 'none', label: 'None' }, { value: 'rectangle', label: 'Rectangle' },
        { value: 'ellipse', label: 'Ellipse' }, { value: 'freehand', label: 'Freehand' }, { value: 'brush', label: 'Brush' }
      ], default: 'none' },
      { key: 'shapeInvert', label: 'Cutout invert', type: 'toggle', el: 'shape-invert', default: false },
      { key: 'shapeSoft', label: 'Edge softness', type: 'slider', el: 'shape-soft', output: 'shape-soft-out', min: 0, max: 100, step: 1, default: 0 },
      { key: 'showOutline', label: 'Show outline', type: 'toggle', el: 'shape-outline', default: true },
      { key: 'brushSize', label: 'Brush size', type: 'slider', el: 'brush-size', output: 'brush-size-out', min: 5, max: 150, step: 1, default: 40 },
      { key: 'brushErase', label: 'Eraser', type: 'toggle', el: 'brush-erase', default: false }
    ]},
    { id: 'export', title: 'Export', settings: [
      { key: 'keepAudio', label: 'Keep audio', type: 'toggle', el: 'keep-audio', default: false },
      { key: 'trimStart', label: 'Trim start', type: 'slider', el: 'trim-start', output: 'trim-start-out', min: 0, max: 1000, step: 1, default: 0, scale: 0.001 },
      { key: 'trimEnd', label: 'Trim end', type: 'slider', el: 'trim-end', output: 'trim-end-out', min: 0, max: 1000, step: 1, default: 1000, scale: 0.001 }
    ]}
  ];

  const ALL = SECTIONS.reduce((a, s) => a.concat(s.settings), []);
  const BY_KEY = {};
  ALL.forEach(s => { BY_KEY[s.key] = s; });

  function defaults() {
    const out = {};
    ALL.forEach(s => { out[s.key] = s.default; });
    return out;
  }
  function keys() { return ALL.map(s => s.key); }
  function get(key) { return BY_KEY[key] || null; }
  function sectionOf(key) {
    const found = SECTIONS.find(s => s.settings.some(x => x.key === key));
    return found ? found.id : null;
  }
  function findSection(id) { return SECTIONS.find(s => s.id === id) || null; }

  // Validate a value against the schema. Returns {ok, value, error}.
  function validate(key, raw) {
    const def = BY_KEY[key];
    if (!def) return { ok: false, error: 'Unknown setting "' + key + '".' };
    let value = raw;
    if (def.type === 'slider' || def.type === 'toggle') {
      const num = Number(raw);
      if (!isFinite(num)) return { ok: false, error: describe(def) };
      value = num;
    }
    if (def.type === 'toggle') {
      if (raw === true || raw === false) value = raw;
      else if (value === 1 || value === 0) value = !!value;
      else return { ok: false, error: describe(def) };
    }
    if (def.type === 'select') {
      const allowed = def.options.map(o => o.value);
      if (!allowed.some(v => String(v) === String(value))) {
        return { ok: false, error: describe(def) };
      }
      value = allowed.find(v => String(v) === String(value));
    }
    if (def.type === 'slider' || (def.type === 'toggle' && false)) {
      if (value < def.min || value > def.max) return { ok: false, error: describe(def) };
      if (def.step && ((value - def.min) % def.step) !== 0) return { ok: false, error: describe(def) };
    }
    if (def.type === 'color') {
      if (typeof raw !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(raw)) return { ok: false, error: describe(def) };
    }
    if (def.type === 'text' && typeof raw !== 'string') return { ok: false, error: describe(def) };
    if (def.maxLength && String(value).length > def.maxLength) return { ok: false, error: describe(def) };
    return { ok: true, value };
  }

  function describe(def) {
    if (def.type === 'select') {
      return 'Invalid value for "' + def.label + '". Valid choices: ' +
        def.options.map(o => o.value).join(', ') + '.';
    }
    if (def.type === 'slider') {
      return 'Invalid value for "' + def.label + '". Range ' + def.min + '..' + def.max +
        ', step ' + def.step + '.';
    }
    if (def.type === 'toggle') return 'Invalid value for "' + def.label + '". Use true or false.';
    if (def.type === 'color') return 'Invalid value for "' + def.label + '". Use a #RRGGBB hex color.';
    return 'Invalid value for "' + def.label + '". Expected text.';
  }

  // Convert a UI value to the internal state value and back.
  function toState(key, uiValue) {
    const def = BY_KEY[key];
    if (!def) return uiValue;
    return def.scale ? uiValue * def.scale : uiValue;
  }
  function fromState(key, value) {
    const def = BY_KEY[key];
    if (!def) return value;
    return def.scale ? Math.round(value / def.scale) : value;
  }

  return {
    SECTIONS, ALL, defaults, keys, get, sectionOf, findSection,
    validate, describe, toState, fromState
  };
});
