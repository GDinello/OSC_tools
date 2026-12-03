#!/bin/bash
# Double-click to start the OSC bridge (macOS).
# First time only: right-click this file → Open → Open (macOS asks because it was downloaded).
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js is not installed yet. Opening https://nodejs.org …"
  echo "  Install the LTS version, then double-click this file again."
  open "https://nodejs.org"
  read -r -p "  Press Enter to close."
  exit 1
fi
node bridge/osc-bridge.js --open "$@"
