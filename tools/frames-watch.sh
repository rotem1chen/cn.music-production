#!/bin/zsh
# CN PROD — the Mac side of "Add to site".
# launchd runs this every 5 minutes (~/Library/LaunchAgents/com.cnprod.frames.plist).
# Almost every run is one tiny `git ls-remote` ("did the site change?") and nothing else.
# Only when a film on the site has no grid photos / scrub frames does it make them
# (tools/storyboards.mjs — same quality as by hand) and publish them to main.
# It works in its own clone (~/.cn-frames/repo), never in the working copy you edit.
# Install / update: tools/frames-install.sh      Log: ~/.cn-frames/log.txt

export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
BASE="$HOME/.cn-frames"; REPO="$BASE/repo"; LOG="$BASE/log.txt"
URL="https://github.com/rotem1chen/cn.music-production.git"
mkdir -p "$BASE"

# one run at a time (a film can take a few minutes); a lock older than 2h is from a crash
LOCK="$BASE/lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  [[ -n $(find "$LOCK" -maxdepth 0 -mmin +120 2>/dev/null) ]] && rm -rf "$LOCK" && mkdir "$LOCK" || exit 0
fi
trap 'rm -rf "$LOCK"' EXIT

log() { print -r -- "$(date '+%Y-%m-%d %H:%M') $*" >> "$LOG"; }

remote=$(git ls-remote "$URL" refs/heads/main 2>/dev/null | cut -f1)
[[ -z $remote ]] && exit 0                                   # offline — try next time
[[ $remote == "$(cat "$BASE/last" 2>/dev/null)" ]] && exit 0  # nothing new on the site

if [[ ! -d $REPO/.git ]]; then git clone -q "$URL" "$REPO" || { log "clone failed"; exit 0; }; fi
cd "$REPO" || exit 0
git fetch -q origin main && git reset -q --hard origin/main && git clean -qfd || { log "fetch failed"; exit 0; }

# films with no frames yet (a film YouTube refuses is retried once a day, not every 5 minutes)
missing=$(node -e '
  const fs = require("fs"), vm = require("vm"), ctx = vm.createContext({ window: {} });
  for (const f of ["clips.js", "social.js", "restaurant.js", "storyboards.js"])
    if (fs.existsSync(f)) vm.runInContext(fs.readFileSync(f, "utf8").replace(/^\s*const\s+/gm, "var "), ctx);
  const sb = ctx.window.STORYBOARDS || {}, failed = {};
  try { for (const l of fs.readFileSync(process.argv[1], "utf8").split("\n")) { const [id, t] = l.split(" "); if (id) failed[id] = +t; } } catch {}
  const ids = [].concat(ctx.CLIPS || [], ctx.SOCIAL || [], ctx.RESTAURANT || []).map((c) => c && c.url)
    .map((u) => u && (u.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/) || [])[1]).filter(Boolean);
  console.log([...new Set(ids)].filter((id) => !sb[id] && !(failed[id] > Date.now() - 864e5)).join(" "));
' "$BASE/failed.txt")

if [[ -z $missing ]]; then print -r -- "$remote" > "$BASE/last"; exit 0; fi

log "new film(s) without frames: $missing — making them"
out=$(node tools/storyboards.mjs 2>&1); print -r -- "$out" >> "$LOG"
# remember the ones YouTube wouldn't give us
print -r -- "$out" | grep -E '^ +[A-Za-z0-9_-]{11}: not available' | sed -E 's/^ +([A-Za-z0-9_-]{11}):.*/\1/' | while read id; do
  grep -v "^$id " "$BASE/failed.txt" 2>/dev/null > "$BASE/failed.tmp"; print "$id $(($(date +%s) * 1000))" >> "$BASE/failed.tmp"; mv "$BASE/failed.tmp" "$BASE/failed.txt"
done

git add -A storyboards.js photos/scrub ./*.html
if git diff --cached --quiet; then print -r -- "$remote" > "$BASE/last"; exit 0; fi
git -c user.name="CN frames (Mac)" -c user.email="frames@cn-production.com" commit -qm "Grid photos + scrub frames for new film(s): $missing (made on the Mac)"
for try in 1 2 3; do
  if git push -q origin HEAD:main 2>>"$LOG"; then
    print -r -- "$(git rev-parse HEAD)" > "$BASE/last"; log "published frames for: $missing"; exit 0
  fi
  git pull -q --rebase origin main || { git rebase --abort; break; }   # the site changed meanwhile — go on top of it
done
log "push failed — will retry next run"
