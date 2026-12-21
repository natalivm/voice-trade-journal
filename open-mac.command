#!/bin/bash
# Opens the journal in its own app window (no tabs, no address bar).
# Double-click in Finder. First time: right-click > Open, because it is unsigned.
URL="https://natalivm.github.io/voice-trade-journal/"
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL" --window-size=1280,860
elif [ -d "/Applications/Microsoft Edge.app" ]; then
  open -na "Microsoft Edge" --args --app="$URL" --window-size=1280,860
else
  echo "Chrome or Edge is needed for voice and the always-on-top overlay. Opening in the default browser."
  open "$URL"
fi
