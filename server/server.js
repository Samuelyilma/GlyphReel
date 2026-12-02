/*
 * GlyphReel - tiny local web server
 * ------------------------------------------------------------------
 * Uses ONLY Node.js built-in modules (no npm dependencies).
 *
 * Serves the web page and runs render jobs: the browser sends one image
 * per frame, this server pipes them into FFmpeg with backpressure and
 * writes an MP4 into output/. Jobs live in temp/<jobId>/ and are deleted
 * as soon as they finish or are cancelled.
 *
 * Binds to 127.0.0.1 only and asks the OS for a free port (port 0). The
 * chosen port is written to temp/server.port so run.bat can open it.
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const mcp = require('./mcp');

// ---- Folders --------------------------------------------------------------
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const TEMP_DIR = path.join(ROOT, 'temp');
const OUTPUT_DIR = path.join(ROOT, 'output');
const TOOLS_DIR = path.join(ROOT, 'tools');
const PORT_FILE = path.join(TEMP_DIR, 'server.port');

for (const dir of [TEMP_DIR, OUTPUT_DIR]) fs.mkdirSync(dir, { recursive: true });

// Remove any job folders left behind by a crash or a closed browser.
try {
  for (const entry of fs.readdirSync(TEMP_DIR)) {
    if (/^j[A-Za-z0-9_-]{1,63}$/.test(entry)) {
      fs.rmSync(path.join(TEMP_DIR, entry), { recursive: true, force: true });
    }
  }
} catch (_) { /* nothing to clean */ }

// Locate FFmpeg: first the portable copy recorded by setup.ps1, then PATH.
let ffmpegExe = 'ffmpeg';
try {
  const paths = JSON.parse(fs.readFileSync(path.join(TOOLS_DIR, 'paths.json'), 'utf8'));
  if (paths.ffmpeg && fs.existsSync(paths.ffmpeg)) ffmpegExe = paths.ffmpeg;
} catch (_) { /* use PATH */ }

// ---- MIME types -----------------------------------------------------------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

function sendText(res, status, text, type) {
  res.writeHead(status, {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-cache'
  });
  res.end(text);
}
function sendJson(res, status, object) {
  sendText(res, status, JSON.stringify(object), 'application/json; charset=utf-8');
}

// ---- Small helpers --------------------------------------------------------
function readBody(req, limit) {
  const max = limit || 64 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > max) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const body = await readBody(req, 2 * 1024 * 1024);
  return JSON.parse(body.toString('utf8'));
}

// Only simple ids get their own folder.
function safeId(id) {
  return (typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)) ? id : null;
}
function jobFolder(id) { return path.join(TEMP_DIR, id); }
function safeName(name) {
  return String(name || 'render').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
}
function uniqueOutputName(name) {
  let candidate = name;
  let n = 2;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '.mp4';
  while (fs.existsSync(path.join(OUTPUT_DIR, candidate))) {
    candidate = stem + '-' + n + ext;
    n++;
  }
  return candidate;
}
function removeFolder(folder) {
  try { fs.rmSync(folder, { recursive: true, force: true }); } catch (_) { /* fine */ }
}

const jobs = new Map();

// ---- Static file serving --------------------------------------------------
function serveStatic(req, res, pathname) {
  let relative = pathname.replace(/^\/+/, '');
  if (relative === '') relative = 'index.html';
  const filePath = path.resolve(PUBLIC_DIR, relative);
  const inside = filePath === PUBLIC_DIR || filePath.startsWith(PUBLIC_DIR + path.sep);
  if (!inside) { sendText(res, 403, 'Forbidden'); return; }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) { sendText(res, 404, 'Not found: ' + relative); return; }
    const type = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.headersSent ? res.destroy() : sendText(res, 500, 'Could not read file'));
    stream.pipe(res);
  });
}

// ---- Render API -----------------------------------------------------------

// 1. Receive the original video (only the audio is ever used).
async function apiSource(req, res) {
  const id = safeId(req.headers['x-job-id']);
  if (!id) { sendJson(res, 400, { error: 'Invalid job id' }); req.resume(); return; }

  const extGuess = path.extname(String(req.headers['x-filename'] || '')).toLowerCase();
  const ext = /^\.[a-z0-9]{1,5}$/.test(extGuess) ? extGuess : '.mp4';
  const dir = jobFolder(id);
  fs.mkdirSync(dir, { recursive: true });
  const sourcePath = path.join(dir, 'source' + ext);

  try {
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(sourcePath);
      req.pipe(ws);
      ws.on('finish', resolve);
      ws.on('error', reject);
      req.on('error', reject);
    });
  } catch (err) {
    removeFolder(dir);
    sendJson(res, 500, { error: 'Could not receive the source video' });
    return;
  }

  jobs.set(id, { id, dir, sourcePath, frames: 0, stderr: '', cancelled: false });
  sendJson(res, 200, { ok: true });
}

// 2. Start FFmpeg. Frames will arrive on /api/render/frame.
async function apiStart(req, res) {
  let cfg;
  try { cfg = await readJson(req); } catch (_) { sendJson(res, 400, { error: 'Bad request' }); return; }
  const id = safeId(cfg.jobId);
  const job = id && jobs.get(id);
  if (!job) { sendJson(res, 404, { error: 'Job not found' }); return; }
  if (!fs.existsSync(job.sourcePath)) { sendJson(res, 400, { error: 'Source video is missing' }); return; }

  const fps = Math.min(60, Math.max(1, Number(cfg.fps) || 30));
  const crf = Math.min(30, Math.max(12, Number(cfg.crf) || 20));
  const outputName = uniqueOutputName(safeName(cfg.filename || 'render_glyph.mp4'));
  job.outputName = outputName;
  job.outputPath = path.join(OUTPUT_DIR, outputName);
  job.totalFrames = Number(cfg.frameCount) || 0;
  job.fps = fps;

  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'image2pipe', '-framerate', String(fps), '-i', 'pipe:0'
  ];
  const keepAudio = !!cfg.keepAudio;
  if (keepAudio) args.push('-i', job.sourcePath);
  args.push('-map', '0:v:0');
  if (keepAudio) args.push('-map', '1:a:0?', '-c:a', 'aac', '-b:a', '128k', '-shortest');
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf));
  // JPEG frames are full-range; force limited range so the MP4 is tagged
  // as standard yuv420p (wallpaper players expect this).
  args.push('-pix_fmt', 'yuv420p', '-color_range', 'tv');
  args.push('-movflags', '+faststart', job.outputPath);

  let ffmpeg;
  try {
    ffmpeg = spawn(ffmpegExe, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  } catch (err) {
    removeFolder(job.dir);
    jobs.delete(id);
    sendJson(res, 500, { error: 'Could not start FFmpeg. Is it installed?' });
    return;
  }
  job.ffmpeg = ffmpeg;
  ffmpeg.stderr.on('data', chunk => { job.stderr = (job.stderr + chunk.toString()).slice(-8000); });
  ffmpeg.on('error', err => { job.error = err.message; });
  ffmpeg.on('close', code => { job.exitCode = code; });

  console.log('[render] ' + id + ' -> ' + outputName + ' (' + job.totalFrames + ' frames @ ' + fps + ' fps)');
  sendJson(res, 200, { ok: true, output: outputName });
}

// 3. Receive one image frame and write it straight into FFmpeg's stdin.
function apiFrame(req, res) {
  const id = safeId(req.headers['x-job-id']);
  const job = id && jobs.get(id);
  if (!job || !job.ffmpeg || job.cancelled || job.exitCode !== undefined) {
    sendJson(res, 409, { error: 'Job is not active' });
    req.resume();
    return;
  }

  const stdin = job.ffmpeg.stdin;
  let finished = false;
  req.on('data', chunk => {
    if (job.cancelled || finished) { req.pause(); return; }
    // Backpressure: pause the incoming HTTP body until FFmpeg is ready.
    if (!stdin.write(chunk)) {
      req.pause();
      stdin.once('drain', () => { if (!job.cancelled) req.resume(); });
    }
  });
  req.on('end', () => {
    if (finished) return;
    finished = true;
    job.frames++;
    sendJson(res, 200, { ok: true, frames: job.frames });
  });
  req.on('error', () => { finished = true; });
  stdin.once('error', err => {
    job.error = err.message;
    if (!res.headersSent) sendJson(res, 500, { error: 'FFmpeg stopped accepting frames' });
  });
}

// 4. Close stdin and wait for FFmpeg to finalise the MP4.
async function apiFinish(req, res) {
  let cfg;
  try { cfg = await readJson(req); } catch (_) { sendJson(res, 400, { error: 'Bad request' }); return; }
  const id = safeId(cfg.jobId);
  const job = id && jobs.get(id);
  if (!job || !job.ffmpeg) { sendJson(res, 404, { error: 'Job not found' }); return; }

  try { job.ffmpeg.stdin.end(); } catch (_) { /* already closed */ }

  // Wait for close, with a generous safety timeout.
  await new Promise(resolve => {
    if (job.exitCode !== undefined) return resolve();
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finish, 10 * 60 * 1000);
    job.ffmpeg.once('close', finish);
  });

  if (job.cancelled) {
    removeFolder(job.dir);
    jobs.delete(id);
    sendJson(res, 200, { cancelled: true });
    return;
  }

  const ok = job.exitCode === 0 && fs.existsSync(job.outputPath) && fs.statSync(job.outputPath).size > 0;
  if (ok) {
    const size = fs.statSync(job.outputPath).size;
    console.log('[render] finished ' + job.outputName + ' (' + Math.round(size / 1024) + ' KB)');
    removeFolder(job.dir);
    jobs.delete(id);
    sendJson(res, 200, { ok: true, name: job.outputName, size });
  } else {
    const detail = job.error || job.stderr.slice(-400) || ('FFmpeg exited with code ' + job.exitCode);
    removeFolder(job.dir);
    jobs.delete(id);
    sendJson(res, 500, { error: detail });
  }
}

// 5. Cancel: kill FFmpeg and delete all temporary files.
async function apiCancel(req, res) {
  let cfg;
  try { cfg = await readJson(req); } catch (_) { cfg = {}; }
  const id = safeId(cfg.jobId);
  const job = id && jobs.get(id);
  if (job) {
    job.cancelled = true;
    try { job.ffmpeg && job.ffmpeg.stdin.destroy(); } catch (_) { /* fine */ }
    try { job.ffmpeg && job.ffmpeg.kill('SIGKILL'); } catch (_) { /* fine */ }
    removeFolder(job.dir);
    jobs.delete(id);
    console.log('[render] cancelled ' + id);
  }
  sendJson(res, 200, { ok: true });
}

function apiStatus(req, res, url) {
  const id = safeId(url.searchParams.get('jobId'));
  const job = id && jobs.get(id);
  if (!job) { sendJson(res, 404, { error: 'Job not found' }); return; }
  sendJson(res, 200, {
    frames: job.frames, total: job.totalFrames, cancelled: job.cancelled,
    done: job.exitCode !== undefined, exitCode: job.exitCode
  });
}

// ---- Output API -----------------------------------------------------------
function serveOutput(req, res, pathname) {
  let name;
  try { name = path.basename(decodeURIComponent(pathname.replace(/^\/api\/output\//, ''))); }
  catch (_) { sendJson(res, 400, { error: 'Bad name' }); return; }
  const file = path.join(OUTPUT_DIR, name);
  if (!file.startsWith(OUTPUT_DIR + path.sep) || !fs.existsSync(file)) {
    sendJson(res, 404, { error: 'File not found' });
    return;
  }
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Content-Length': stat.size,
    'Content-Disposition': 'attachment; filename="' + name.replace(/"/g, '') + '"',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

async function apiOpenFolder(req, res) {
  let cfg;
  try { cfg = await readJson(req); } catch (_) { cfg = {}; }
  const name = path.basename(String(cfg.filename || ''));
  const file = path.join(OUTPUT_DIR, name);
  if (!file.startsWith(OUTPUT_DIR + path.sep)) { sendJson(res, 400, { error: 'Bad name' }); return; }

  let child;
  if (process.platform === 'win32') {
    child = spawn('explorer.exe', ['/select,' + file], { detached: true, stdio: 'ignore' });
  } else if (process.platform === 'darwin') {
    child = spawn('open', ['-R', file], { detached: true, stdio: 'ignore' });
  } else {
    child = spawn('xdg-open', [OUTPUT_DIR], { detached: true, stdio: 'ignore' });
  }
  child.on('error', () => { /* opening a folder is a convenience, not critical */ });
  child.unref();
  sendJson(res, 200, { ok: true });
}

// ---- API router -----------------------------------------------------------
async function handleApi(req, res, url) {
  const p = url.pathname;
  if (p === '/api/ping') { sendJson(res, 200, { ok: true, app: 'GlyphReel' }); return; }

  if (p === '/api/render/source') { await apiSource(req, res); return; }
  if (p === '/api/render/start') { await apiStart(req, res); return; }
  if (p === '/api/render/frame') { apiFrame(req, res); return; }
  if (p === '/api/render/finish') { await apiFinish(req, res); return; }
  if (p === '/api/render/cancel') { await apiCancel(req, res); return; }
  if (p === '/api/render/status') { apiStatus(req, res, url); return; }
  if (p === '/api/output/open' && req.method === 'POST') { await apiOpenFolder(req, res); return; }
  if (p.startsWith('/api/output/')) { serveOutput(req, res, p); return; }

  sendJson(res, 404, { error: 'Unknown API endpoint' });
}

// ---- Request handler ------------------------------------------------------
const server = http.createServer((req, res) => {
  let url, pathname;
  try {
    url = new URL(req.url, 'http://127.0.0.1');
    pathname = decodeURIComponent(url.pathname);
  } catch (_) { sendText(res, 400, 'Bad request'); return; }

  // ---- Built-in MCP endpoint (localhost only) -----------------------------
  if (pathname === '/mcp' || pathname.startsWith('/api/mcp/')) {
    if (!mcp.isLocalRequest(req)) {
      sendJson(res, 403, { error: 'Local requests only. Cross-origin or non-local hosts are blocked.' });
      return;
    }
    if (pathname === '/mcp') {
      if (req.method === 'GET') { mcp.handleGet(req, res); return; }
      if (req.method !== 'POST') { sendJson(res, 405, { error: 'Use POST for MCP messages' }); return; }
      readBody(req, 4 * 1024 * 1024).then(async body => {
        let message;
        try { message = JSON.parse(body.toString('utf8')); }
        catch (_) { sendJson(res, 400, { error: 'Invalid JSON-RPC message' }); return; }
        const out = await mcp.handlePost(message);
        if (out.status === 202) { res.writeHead(202); res.end(); return; }
        sendJson(res, out.status, out.body);
      }).catch(err => {
        if (!res.headersSent) sendJson(res, 500, { error: 'MCP request failed: ' + err.message });
      });
      return;
    }
    if (pathname === '/api/mcp/config') {
      if (req.method === 'GET') { sendJson(res, 200, mcp.getConfig()); return; }
      if (req.method === 'POST') {
        readJson(req).then(cfg => {
          if (!cfg || typeof cfg.enabled !== 'boolean') { sendJson(res, 400, { error: 'enabled must be a boolean' }); return; }
          mcp.setConfig(cfg.enabled);
          sendJson(res, 200, mcp.getConfig());
        }).catch(() => sendJson(res, 400, { error: 'Invalid config' }));
        return;
      }
    }
    if (pathname === '/api/mcp/fetch' && req.method === 'POST') {
      readBody(req, 2 * 1024 * 1024).then(body => {
        try {
          const data = body.length ? JSON.parse(body.toString('utf8')) : {};
          if (data && data.state) mcp.syncState(data.state);
        } catch (_) { /* empty or malformed state is harmless */ }
        const clientId = data && data.clientId;
        sendJson(res, 200, { enabled: mcp.getConfig().enabled, commands: mcp.fetchCommands(clientId) });
      }).catch(() => sendJson(res, 200, { enabled: mcp.getConfig().enabled, commands: mcp.fetchCommands() }));
      return;
    }
    if (pathname === '/api/mcp/render_state' && req.method === 'GET') {
      sendJson(res, 200, mcp.getRenderState());
      return;
    }
    if (pathname === '/api/mcp/render_state' && req.method === 'POST') {
      readJson(req).then(data => { mcp.setRenderState(data); sendJson(res, 200, mcp.getRenderState()); })
        .catch(() => sendJson(res, 400, { error: 'Invalid render state' }));
      return;
    }
    if (pathname === '/api/mcp/result' && req.method === 'POST') {
      readJson(req).then(data => {
        if (!data || !data.id) { sendJson(res, 400, { error: 'Missing command id' }); return; }
        sendJson(res, 200, { ok: mcp.submitResult(data.id, !!data.ok, data.payload, data.clientId) });
      }).catch(() => sendJson(res, 400, { error: 'Invalid result' }));
      return;
    }
    if (pathname === '/api/mcp/video') { mcp.serveVideo(req, res, url); return; }
    sendJson(res, 404, { error: 'Unknown MCP endpoint' });
    return;
  }

  if (pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch(err => {
      console.error('[api]', err && err.message);
      if (!res.headersSent) sendJson(res, 500, { error: 'Request failed' });
      else res.destroy();
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') { sendText(res, 405, 'Method not allowed'); return; }
  serveStatic(req, res, pathname);
});

server.on('error', err => console.error('[GlyphReel] Server error:', err.message));

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const address = 'http://127.0.0.1:' + port;
  try { fs.writeFileSync(PORT_FILE, String(port), 'utf8'); }
  catch (err) { console.warn('[GlyphReel] Could not write port file:', err.message); }
  console.log('');
  console.log('  GlyphReel is ready');
  console.log('  Open  ' + address + '  in your browser');
  console.log('  Press Ctrl+C (or close this window) to stop.');
  console.log('');
  console.log('  FFmpeg: ' + ffmpegExe);
});

function shutdown() {
  for (const job of jobs.values()) {
    try { job.ffmpeg && job.ffmpeg.kill('SIGKILL'); } catch (_) { /* fine */ }
    removeFolder(job.dir);
  }
  try { fs.unlinkSync(PORT_FILE); } catch (_) { /* already gone */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
