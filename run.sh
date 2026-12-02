#!/usr/bin/env bash
# GlyphReel launcher for macOS / Linux.
# Unlike run.bat, this expects Node.js and FFmpeg to be installed already.
set -euo pipefail
cd "$(dirname "$0")"

echo
echo "  G L Y P H R E E L"
echo "  Starting local app..."
echo

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install Node.js 18+ from https://nodejs.org and run this again."
  exit 1
fi
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "FFmpeg was not found. Install it with your package manager (e.g. 'brew install ffmpeg')."
  exit 1
fi
if [ ! -f server/server.js ]; then
  echo "server/server.js is missing - the repository may be incomplete."
  exit 1
fi

mkdir -p temp output
rm -f temp/server.port

# Start the server in the background so we can read its port and open a browser.
node server/server.js &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM

for _ in $(seq 1 30); do
  [ -f temp/server.port ] && break
  sleep 1
done

if [ ! -f temp/server.port ]; then
  echo "The server did not start in time. Check the messages above."
  exit 1
fi

PORT=$(cat temp/server.port)
URL="http://127.0.0.1:${PORT}/"
echo "  GlyphReel is running at $URL"
echo "  Press Ctrl+C to stop."
echo

if command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1 || true
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 || true
else
  echo "  Open $URL in your browser manually."
fi

wait "$SERVER_PID"
