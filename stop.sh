#!/usr/bin/env sh
set -eu
WORK_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$WORK_DIR"

if ! command -v node >/dev/null 2>&1; then
    echo "[WORK] Node.js не найден в PATH." >&2
    exit 1
fi

WD_SCRIPT="$WORK_DIR/scripts/watchdog.mjs"
if [ ! -f "$WD_SCRIPT" ]; then
    WD_SCRIPT="$WORK_DIR/node_modules/odant-work/scripts/watchdog.mjs"
fi

exec node "$WD_SCRIPT" --stop "--root=$WORK_DIR"
