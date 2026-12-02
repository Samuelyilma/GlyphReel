/*
 * GlyphReel - minimal Model Context Protocol server
 * ------------------------------------------------------------------
 * Runs inside the existing Node server (no extra process, no npm
 * dependencies). The browser polls /api/mcp/fetch for commands and posts
 * results back to /api/mcp/result, so all tools drive the real app code.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const schema = require('../public/js/settings-schema.js');

let enabled = true;
let sequence = 1;
const queue = [];
const pending = new Map();
const videoTokens = new Map();
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1'];

// Single server-side truth for state that several browser tabs could
// otherwise report differently. The app pushes updates on every change.
let renderState = { rendering: false, status: 'idle', percent: 0, message: '', name: null, size: null, path: null };
let shapeCache = [];

function setRenderState(next) {
  if (!next || typeof next !== 'object') return;
  renderState = Object.assign({}, renderState, next);
  if (renderState.rendering === undefined) {
    renderState.rendering = renderState.status === 'starting' || renderState.status === 'rendering';
  }
  if (renderState.name && !renderState.path) renderState.path = 'output/' + renderState.name;
  if (renderState.status === 'idle' || renderState.status === 'done' || renderState.status === 'cancelled' || renderState.status === 'error') {
    renderState.rendering = false;
  }
}
function getRenderState() { return Object.assign({}, renderState); }
function setShapeCache(list) {
  if (Array.isArray(list)) shapeCache = list.map(s => Object.assign({}, s));
}
function getShapeCache() { return shapeCache.map(s => Object.assign({}, s)); }
function syncState(state) {
  if (!state || typeof state !== 'object') return;
  if (Array.isArray(state.shapes)) setShapeCache(state.shapes);
  if (state.render) setRenderState(state.render);
}

function isLocalRequest(req) {
  const host = String(req.headers.host || '');
  const match = host.match(/^([^:]+)(?::\d+)?$/);
  if (!match || LOCAL_HOSTS.indexOf(match[1].toLowerCase()) === -1) return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      const u = new URL(origin);
      if (LOCAL_HOSTS.indexOf(u.hostname.toLowerCase()) === -1) return false;
    } catch (_) { return false; }
  }
  return true;
}

function sendCommand(command, params) {
  if (!enabled) return Promise.reject(new Error('The MCP server is switched off in GlyphReel.'));
  return new Promise((resolve, reject) => {
    const id = 'c' + (sequence++);
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('The GlyphReel window did not answer in time. Is the app open?'));
    }, 60000);
    pending.set(id, { resolve, reject, timer });
    queue.push({ id, command, params: params || {} });
  });
}

let leader = null;
let leaderSeen = 0;

// Only one browser tab executes commands. Without this, two open tabs could
// answer status calls from different app states.
function fetchCommands(clientId) {
  const now = Date.now();
  if (!clientId) return queue.splice(0, queue.length);
  if (leader === null || leader === clientId || now - leaderSeen > 3000) {
    leader = clientId;
    leaderSeen = now;
    return queue.splice(0, queue.length);
  }
  return [];
}

function submitResult(id, ok, payload, clientId) {
  if (clientId) { leader = clientId; leaderSeen = Date.now(); }
  const entry = pending.get(id);
  if (!entry) return false;
  clearTimeout(entry.timer);
  pending.delete(id);
  if (ok) entry.resolve(payload);
  else entry.reject(new Error((payload && payload.message) || 'Command failed'));
  return true;
}

function textContent(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: 'text', text }] };
}
function toolError(message) {
  return { content: [{ type: 'text', text: String(message) }], isError: true };
}

function settingProperties() {
  const props = {};
  schema.ALL.forEach(def => {
    const common = { description: def.label + ' — ' + schema.sectionOf(def.key) + ' section' };
    if (def.type === 'select') {
      props[def.key] = Object.assign({}, common, { type: 'string', enum: def.options.map(o => o.value) });
    } else if (def.type === 'slider') {
      props[def.key] = Object.assign({}, common, { type: 'number', minimum: def.min, maximum: def.max });
    } else if (def.type === 'toggle') {
      props[def.key] = Object.assign({}, common, { type: 'boolean' });
    } else if (def.type === 'color') {
      props[def.key] = Object.assign({}, common, { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' });
    } else {
      props[def.key] = Object.assign({}, common, { type: 'string' });
    }
  });
  return props;
}

const sectionEnum = schema.SECTIONS.map(s => s.id).concat(['all']);

const TOOLS = [
  { name: 'list_settings', description: 'List every setting with its section, type, options/range, step, default and current value.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_setting', description: 'Read one setting by its key.', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
  { name: 'set_settings', description: 'Change several settings at once. Values are validated against the app schema.', inputSchema: { type: 'object', properties: settingProperties() } },
  { name: 'reset_settings', description: 'Reset all settings or one section to defaults.', inputSchema: { type: 'object', properties: { section: { type: 'string', enum: sectionEnum } } } },
  { name: 'load_video', description: 'Load a video from an explicit local file path.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'playback', description: 'Play, pause, toggle playback, toggle loop, seek, or switch view.', inputSchema: { type: 'object', properties: {
    action: { type: 'string', enum: ['play', 'pause', 'toggle', 'loop', 'seek', 'view'] },
    time: { type: 'number' }, view: { type: 'string', enum: ['original', 'glyph'] }
  }, required: ['action'] } },
  { name: 'get_frame', description: 'Return a preview image. The grid overlay is only drawn into the returned image, never in the app or export.', inputSchema: { type: 'object', properties: {
    view: { type: 'string', enum: ['original', 'glyph'] }, at_time: { type: 'number' },
    show_grid: { type: 'boolean' }, show_outlines: { type: 'boolean' }
  } } },
  { name: 'add_shape', description: 'Add a rectangle, ellipse or freehand shape in normalized 0..1 video coordinates.', inputSchema: { type: 'object', properties: {
    type: { type: 'string', enum: ['rectangle', 'ellipse', 'freehand'] },
    x0: { type: 'number' }, y0: { type: 'number' }, x1: { type: 'number' }, y1: { type: 'number' },
    points: { type: 'array', items: { type: 'object', properties: { u: { type: 'number' }, v: { type: 'number' } }, required: ['u', 'v'] } }
  }, required: ['type'] } },
  { name: 'add_brush_stroke', description: 'Paint a brush or eraser stroke from normalized 0..1 points.', inputSchema: { type: 'object', properties: {
    points: { type: 'array', items: { type: 'object', properties: { u: { type: 'number' }, v: { type: 'number' } }, required: ['u', 'v'] } },
    brushSize: { type: 'number' }, erase: { type: 'boolean' }
  }, required: ['points'] } },
  { name: 'list_shapes', description: 'List cutout shapes with their indexes and labels.', inputSchema: { type: 'object', properties: {} } },
  { name: 'delete_shape', description: 'Delete one shape by index.', inputSchema: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'] } },
  { name: 'undo_shape', description: 'Remove the most recently added shape.', inputSchema: { type: 'object', properties: {} } },
  { name: 'clear_shapes', description: 'Remove all cutout shapes.', inputSchema: { type: 'object', properties: {} } },
  { name: 'render', description: 'Start an export with the current settings.', inputSchema: { type: 'object', properties: {} } },
  { name: 'render_status', description: 'Check render progress or the finished file.', inputSchema: { type: 'object', properties: {} } },
  { name: 'render_cancel', description: 'Cancel the running render.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_app_state', description: 'Short summary of the app state.', inputSchema: { type: 'object', properties: {} } }
];

function syncShapesFromResult(payload) {
  if (payload && Array.isArray(payload.shapes)) setShapeCache(payload.shapes);
}

async function callTool(name, args) {
  const a = args || {};
  switch (name) {
    case 'list_settings': return textContent(await sendCommand('listSettings'));
    case 'get_setting': return textContent(await sendCommand('getSetting', { key: a.key }));
    case 'set_settings': return textContent(await sendCommand('setSettings', a));
    case 'reset_settings': return textContent(await sendCommand('resetSettings', { section: a.section || 'all' }));
    case 'playback': {
      const p = { action: a.action };
      if (a.time !== undefined) p.value = a.time;
      if (a.view !== undefined) p.value = a.view;
      return textContent(await sendCommand('playback', p));
    }
    case 'get_frame': {
      const frame = await sendCommand('getFrame', a);
      const content = [{
        type: 'image',
        data: String(frame.dataURL || '').split(',').pop(),
        mimeType: 'image/png'
      }];
      content.push({
        type: 'text',
        text: JSON.stringify({
          width: frame.width, height: frame.height, view: frame.view,
          coordinateSpace: frame.coordinateSpace,
          grid: frame.grid
        }, null, 2)
      });
      return { content };
    }
    case 'add_shape': {
      const shape = Object.assign({}, a);
      if (shape.type === 'brush') shape.type = 'freehand';
      const result = await sendCommand('addShape', { shape });
      syncShapesFromResult(result);
      return textContent(result);
    }
    case 'add_brush_stroke': {
      const result = await sendCommand('addShape', { shape: Object.assign({ type: 'brush' }, a) });
      syncShapesFromResult(result);
      return textContent(result);
    }
    case 'list_shapes': return textContent(getShapeCache());
    case 'delete_shape': {
      const result = await sendCommand('deleteShape', { index: a.index });
      syncShapesFromResult(result);
      return textContent(result);
    }
    case 'undo_shape': {
      const result = await sendCommand('undoShape');
      syncShapesFromResult(result);
      return textContent(result);
    }
    case 'clear_shapes': {
      const result = await sendCommand('clearShapes');
      syncShapesFromResult(result);
      return textContent(result);
    }
    case 'render':
      setRenderState({ rendering: true, status: 'starting', percent: 0, message: 'Starting', name: null, size: null, path: null });
      return textContent(await sendCommand('startRender'));
    case 'render_status': return textContent(getRenderState());
    case 'render_cancel': {
      const result = await sendCommand('cancelRender');
      setRenderState({ rendering: false, status: 'cancelled', percent: 0, message: 'Cancelled' });
      return textContent(result);
    }
    case 'get_app_state': {
      const state = await sendCommand('getAppState');
      const parsed = typeof state === 'string' ? JSON.parse(state) : state;
      if (parsed && typeof parsed === 'object') {
        parsed.shapes = getShapeCache();
        parsed.shapeCount = getShapeCache().length;
        parsed.rendering = getRenderState().rendering;
        parsed.renderStatus = getRenderState().status;
      }
      return textContent(parsed);
    }
    case 'load_video': return textContent(await loadVideo(a.path));
    default: return toolError('Unknown tool "' + name + '".');
  }
}

async function loadVideo(filePath) {
  if (!filePath || typeof filePath !== 'string') throw new Error('Provide a local video file path.');
  const resolved = path.resolve(filePath);
  let stat;
  try { stat = fs.statSync(resolved); }
  catch (_) { throw new Error('File not found: ' + resolved); }
  if (!stat.isFile()) throw new Error('Not a file: ' + resolved);
  if (!/\.(mp4|webm|mov|m4v|mkv|ogv|ogg)$/i.test(resolved)) {
    throw new Error('Only video files are allowed (.mp4, .webm, .mov, .m4v, .mkv, .ogv, .ogg).');
  }
  const token = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  videoTokens.clear();
  videoTokens.set(token, resolved);
  const name = path.basename(resolved);
  const result = await sendCommand('loadVideo', {
    url: '/api/mcp/video?token=' + encodeURIComponent(token),
    name
  });
  return Object.assign({ path: resolved, token }, result);
}

function serveVideo(req, res, url) {
  const token = url.searchParams.get('token');
  const file = token && videoTokens.get(token);
  if (!file) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unknown or expired video token' })); return; }
  let stat;
  try { stat = fs.statSync(file); } catch (_) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store'
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

async function handleRpc(message) {
  const id = message && message.id;
  const method = message && message.method;
  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: (message.params && message.params.protocolVersion) || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'glyphreel', version: '1.0.0' }
        }
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    if (method === 'tools/call') {
      const name = message.params && message.params.name;
      const args = message.params && message.params.arguments;
      if (!enabled) return { jsonrpc: '2.0', id, result: toolError('The MCP server is switched off in GlyphReel.') };
      const result = await callTool(name, args);
      return { jsonrpc: '2.0', id, result };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } };
  } catch (err) {
    return { jsonrpc: '2.0', id, result: toolError(err && err.message ? err.message : String(err)) };
  }
}

function handlePost(body) {
  let messages;
  try { messages = Array.isArray(body) ? body : [body]; }
  catch (_) { return { status: 400, body: { error: 'Invalid JSON' } }; }
  return (async () => {
    const responses = [];
    for (const msg of messages) {
      if (!msg || msg.id === undefined) continue; // notifications
      responses.push(await handleRpc(msg));
    }
    if (!responses.length) return { status: 202, body: null };
    return { status: 200, body: responses.length === 1 ? responses[0] : responses };
  })();
}

function handleGet(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });
  res.write(': GlyphReel MCP connected\n\n');
  const timer = setInterval(() => {
    if (!res.writableEnded) res.write(': keepalive\n\n');
  }, 15000);
  req.on('close', () => clearInterval(timer));
}

module.exports = {
  isLocalRequest,
  handlePost,
  handleGet,
  fetchCommands,
  submitResult,
  syncState,
  setRenderState,
  getRenderState,
  setShapeCache,
  getShapeCache,
  serveVideo,
  getConfig: () => ({ enabled }),
  setConfig: value => { enabled = !!value; if (!enabled) { queue.length = 0; videoTokens.clear(); } }
};
