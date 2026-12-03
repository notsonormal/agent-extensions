#!/usr/bin/env bash
# Install the Herdr desktop mods of this repo into the app's mods folder
# (~/.config/herdr-app/mods, or $HERDR_APP_HOME/mods). The Herdr desktop app has
# no install from git, so this script copies the files.
#
#   bash scripts/install-herdr-mods.sh            install every mod in herdr-app/mods
#   bash scripts/install-herdr-mods.sh annotate   install only the named mods
#   bash scripts/install-herdr-mods.sh --diff     show which files differ, change nothing
#
# A live file that differs is kept in <app>/backups/mods-<time>/ before it is
# replaced. Not copied: README.md, test/, and the files Herdr writes into a mod
# folder (jsconfig.json, *.d.ts). Live files that this repo does not have are
# left alone. Each changed mod is then checked with `herdr-app check`.
set -euo pipefail
shopt -s globstar nullglob

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$REPO_DIR/herdr-app/mods"
LIVE="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods"

die() { echo "error: $*" >&2; exit 1; }

diff_only=false
names=()
for a in "$@"; do
  case "$a" in
    --diff) diff_only=true ;;
    -h|--help) sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown option $a" ;;
    *) names+=("$a") ;;
  esac
done
if [ "${#names[@]}" -eq 0 ]; then
  for d in "$SRC"/*/; do names+=("$(basename "$d")"); done
fi
[ -d "$(dirname "$LIVE")" ] || die "Herdr desktop app folder not found: $(dirname "$LIVE")"

# mod.json comes first: Herdr docks a new mod folder it sees without a mod.json
# as a default right-hand panel, so mod.json must land before main.js.
files_of() {
  local f
  cd "$SRC/$1"
  for f in mod.json **/*; do
    [ -f "$f" ] || continue
    case "$f" in
      README.md|test/*|jsconfig.json|*.d.ts) continue ;;
    esac
    echo "$f"
  done | awk '!seen[$0]++'
}

backup="$(dirname "$LIVE")/backups/mods-$(date +%Y%m%d-%H%M%S)"
for m in "${names[@]}"; do
  [ -f "$SRC/$m/mod.json" ] || die "no mod named '$m' in $SRC"
  changed=false
  while IFS= read -r f; do
    src="$SRC/$m/$f" dst="$LIVE/$m/$f"
    if [ ! -f "$dst" ]; then state=new
    elif cmp -s "$src" "$dst"; then continue
    else state=changed
    fi
    if $diff_only; then printf '%-8s %s/%s\n' "$state" "$m" "$f"; continue; fi
    if [ "$state" = changed ]; then
      mkdir -p "$backup/$m/$(dirname "$f")"
      cp -p "$dst" "$backup/$m/$f"
    fi
    mkdir -p "$(dirname "$dst")"
    cp "$src" "$dst"
    echo "installed ($state): $m/$f"
    changed=true
  done < <(files_of "$m")
  if $changed; then
    if command -v herdr-app >/dev/null; then
      echo "checking $m"
      herdr-app check "$LIVE/$m"
    else
      echo "herdr-app not on PATH: run 'herdr-app check $LIVE/$m' yourself"
    fi
  fi
done
$diff_only && echo "(files not listed are the same)"
[ -d "$backup" ] && echo "replaced live files kept in: $backup"
exit 0
