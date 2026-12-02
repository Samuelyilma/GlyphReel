/*
 * GlyphReel - browser side of the built-in MCP server.
 * Polls the local server for commands and runs them against the real app API.
 */
'use strict';

(function () {
  const CLIENT_ID = 'mcp-' + Math.random().toString(36).slice(2);
  const MAP = {
    listSettings: 'listSettings',
    getSetting: 'getSetting',
    setSettings: 'setSettings',
    resetSettings: 'resetSettings',
    loadVideo: 'loadVideo',
    playback: 'playback',
    getFrame: 'getFrame',
    addShape: 'addShape',
    listShapes: 'listShapes',
    deleteShape: 'deleteShape',
    undoShape: 'undoShape',
    clearShapes: 'clearShapes',
    startRender: 'startRender',
    renderStatus: 'renderStatus',
    cancelRender: 'cancelRender',
    getAppState: 'getAppState'
  };

  let busy = false;

  async function poll() {
    if (busy || !window.GlyphReelAgent) return;
    busy = true;
    try {
      let appState = null;
      try {
        appState = window.GlyphReelAgent.getAppState();
        // Only shapes are synced here. Render state is authoritative on the
        // server and is posted explicitly by the tab that performs the render.
        delete appState.render;
      } catch (_) { /* app still starting */ }
      const res = await fetch('/api/mcp/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ clientId: CLIENT_ID }, appState ? { state: appState } : {}))
      });
      if (!res.ok) return;
      const data = await res.json();
      window.GlyphMcpEnabled = data.enabled !== false;
      const commands = data.commands || [];
      for (const cmd of commands) {
        let ok = true;
        let payload = null;
        try {
          const fn = MAP[cmd.command];
          if (!fn) throw new Error('Unknown MCP command: ' + cmd.command);
          const agent = window.GlyphReelAgent;
          const p = cmd.params || {};
          // Most tools take one object, but a few need their arguments
          // unpacked into the app's existing function signatures.
          if (cmd.command === 'playback') payload = await agent.playback(p.action, p.value);
          else if (cmd.command === 'getSetting') payload = await agent.getSetting(p.key);
          else if (cmd.command === 'setSettings') payload = await agent.setSettings(p);
          else if (cmd.command === 'resetSettings') payload = await agent.resetSettings(p.section);
          else if (cmd.command === 'loadVideo') payload = await agent.loadVideo(p.url, p.name);
          else if (cmd.command === 'addShape') payload = await agent.addShape(p.shape);
          else if (cmd.command === 'deleteShape') payload = await agent.deleteShape(p.index);
          else payload = await agent[fn](p);
        } catch (err) {
          ok = false;
          payload = { message: (err && err.message) || String(err) };
        }
        try {
          await fetch('/api/mcp/result', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: cmd.id, ok, payload, clientId: CLIENT_ID })
          });
        } catch (_) { /* app will retry on next poll only if server requeues */ }
      }
    } catch (_) { /* server may be restarting */ }
    finally { busy = false; }
  }

  setInterval(poll, 250);
  poll();
})();
