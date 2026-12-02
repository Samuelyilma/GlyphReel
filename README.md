<!-- Place a screen recording at docs/demo.gif to show the app here. -->
![GlyphReel demo](docs/demo.gif)

# GlyphReel

Turn a normal video into a wallpaper-ready MP4 whose picture is made entirely of colored text characters. Each character takes its color from the video pixel underneath it. GlyphReel runs locally on your PC — nothing is uploaded.

## Features

- Live WebGL2 preview of the glyph render (Canvas 2D fallback)
- Classic, letters-only, symbols, dense and minimal character ramps, plus **custom text in any language** (for example Amharic `ሰላም`)
- Brightness, contrast, saturation, highlight and **shadow lift** for dim but readable shadows
- Style presets: Matrix Green, Full Color, Black & White, Amber Terminal, Cyberpunk, Blueprint
- Cutouts: rectangle, ellipse, freehand and brush, with eraser, invert, soft edges, multiple shapes and undo
- Rotate, Fit/Fill, output shapes (16:9, 21:9, 9:16, source) and optional trim
- Quality levels: Low 1280×720, Medium 1920×1080, High 2560×1440, Ultra 3840×2160; 24/30/60 fps
- Frame-accurate offline rendering with progress, ETA and cancel; optional original audio
- Built-in **MCP server** so AI agents can control the app

## Requirements

- Windows 10/11: nothing preinstalled — `run.bat` downloads portable Node.js and FFmpeg on first run (internet needed once). No admin rights.
- macOS/Linux: Node.js 18+ and FFmpeg installed, then `bash run.sh`.

## Run it

1. Download this repository (or `git clone` it) and open the folder.
2. Double-click **`run.bat`**.
3. On first run, wait while portable Node.js and FFmpeg are downloaded into `tools/`. Progress is printed in the window. Later runs skip setup and start in about a second.
4. Your browser opens automatically at a free localhost address. Keep the **GlyphReel Server** window open while using the app; close it to stop.

Finished videos are written to `output/` next to the launcher.

## AI agents (MCP)

The MCP server is built into the app and uses the same localhost address. The **AI agent (MCP)** section at the bottom of the settings panel shows the current address (for example `http://127.0.0.1:42721/mcp`), a ready-to-copy configuration snippet:

```json
{
  "mcpServers": {
    "glyphreel": {
      "type": "http",
      "url": "http://127.0.0.1:42721/mcp"
    }
  }
}
```

…and a starter prompt. It is enabled by default; the switch in that section disables all MCP calls. Only local requests are accepted. Tools include `list_settings`, `get_frame` (with a coordinate grid drawn only into the returned image), shape/brush tools, playback, render and status. The port changes on each start, so copy it from the settings panel.

## Contributing

Issues and pull requests are welcome. Please keep changes dependency-free where possible and describe any visual changes with a screenshot.

## License

MIT — see [LICENSE](LICENSE). Fonts are bundled under the SIL Open Font License; see `public/fonts/LICENSES.txt`.
