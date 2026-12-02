/*
 * GlyphReel - character ramps and style presets
 * ------------------------------------------------------------------
 * A "ramp" is an ordered list of characters, from darkest to brightest.
 * Normally the renderer picks one per cell using that cell's luminance.
 * With Custom text, the characters are repeated in reading order instead.
 * Every entry is a real text character - never a solid block or square.
 */

'use strict';

window.GlyphPresets = (function () {
  // Ordered light -> dark strings. The first character is effectively
  // "empty", so dark areas of the video show no glyph at all.
  const RAMPS = {
    classic: ' .,-:;iIl!tfrxnvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$',
    letters: ' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
    symbols: ' 0123456789#%*+=-<>/\\|?!$;:.,@&^~',
    dense:   ' .,-:;iIl!tfrxnvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$0123456789',
    minimal: ' .:-=+*#%@'
  };

  // Each preset is a partial settings object. Missing keys keep their
  // current value, which makes presets feel like a starting point.
  const STYLES = {
    matrix: {
      colorMode: 'matrix', background: 'black', charset: 'classic', invert: false,
      brightness: 55, contrast: 65, saturation: 70, highlight: 50
    },
    fullcolor: {
      colorMode: 'original', background: 'black', charset: 'classic', invert: false,
      brightness: 55, contrast: 60, saturation: 70, highlight: 45
    },
    mono: {
      colorMode: 'mono', background: 'black', charset: 'classic', invert: false,
      brightness: 55, contrast: 65, saturation: 0, highlight: 35
    },
    amber: {
      colorMode: 'amber', background: 'black', charset: 'classic', invert: false,
      brightness: 55, contrast: 65, saturation: 60, highlight: 45
    },
    cyberpunk: {
      colorMode: 'duotone', duoDark: '#061633', duoLight: '#ff2bd6',
      background: 'black', charset: 'classic', invert: false,
      brightness: 58, contrast: 70, saturation: 65, highlight: 75
    },
    blueprint: {
      colorMode: 'duotone', duoDark: '#03142f', duoLight: '#7fd4ff',
      background: 'black', charset: 'classic', invert: false,
      brightness: 52, contrast: 60, saturation: 45, highlight: 30
    }
  };

  // Turn arbitrary text into whole Unicode characters. Array.from walks
  // code points, so surrogate pairs are never split into UTF-16 halves.
  // Whitespace (including line breaks and repeated spaces) is discarded:
  // spaces are never used as glyphs.
  function textToChars(text) {
    return Array.from(String(text == null ? '' : text)).filter(ch => !/\s/u.test(ch));
  }

  // Return the actual character string for the chosen set. The Invert
  // toggle is handled in the shader (it flips luminance), so the ramp
  // itself always stays in dark -> bright order.
  function getRamp(key, customText) {
    let ramp = RAMPS[key] || RAMPS.classic;
    if (key === 'custom') {
      ramp = (customText && customText.length) ? customText : RAMPS.classic;
    }
    // Guard against an empty ramp, which would break the shader lookup.
    if (!ramp.length) ramp = RAMPS.classic;
    return ramp;
  }

  // The one place that decides which characters are drawn.
  // A non-empty Custom text box overrides every preset; an empty box keeps
  // the existing behaviour exactly as it was.
  function getActiveRamp(state) {
    const custom = textToChars(state.customText);
    if (custom.length) return { chars: custom.join(''), custom: true };

    let ramp = RAMPS[state.charset] || RAMPS.classic;
    if (state.charset === 'custom') {
      const legacy = String(state.customCharset || '');
      ramp = legacy.length ? legacy : RAMPS.classic;
    }
    if (!ramp.length) ramp = RAMPS.classic;
    return { chars: ramp, custom: false };
  }

  return { RAMPS, STYLES, getRamp, getActiveRamp, textToChars };
})();
