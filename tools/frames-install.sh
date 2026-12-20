#!/bin/zsh
# Install (or update) the Mac job that makes grid photos for films added from link.html → ADD TO SITE.
# Run from the repo:  zsh tools/frames-install.sh        Remove:  zsh tools/frames-install.sh --remove
set -e
BASE="$HOME/.cn-frames"; PLIST="$HOME/Library/LaunchAgents/com.cnprod.frames.plist"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
if [[ $1 == --remove ]]; then rm -f "$PLIST"; echo "removed (the clone in $BASE is left; delete it by hand if you like)"; exit 0; fi
mkdir -p "$BASE" "$HOME/Library/LaunchAgents"
cp "${0:A:h}/frames-watch.sh" "$BASE/frames-watch.sh"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.cnprod.frames</string>
  <key>ProgramArguments</key><array><string>/bin/zsh</string><string>$BASE/frames-watch.sh</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardErrorPath</key><string>$BASE/launchd.err</string>
</dict></plist>
EOF
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "installed — checks every 5 min; log: $BASE/log.txt"
