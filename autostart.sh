#!/usr/bin/env sh
set -eu
WORK_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$WORK_DIR"

if ! command -v node >/dev/null 2>&1; then
    echo "[WORK] Node.js не найден в PATH." >&2
    exit 1
fi

AS_SCRIPT="$WORK_DIR/scripts/autostart.mjs"
if [ ! -f "$AS_SCRIPT" ]; then
    AS_SCRIPT="$WORK_DIR/node_modules/odant-work/scripts/autostart.mjs"
fi

ACTION="${1:-install}"
exec node "$AS_SCRIPT" "$ACTION" "--root=$WORK_DIR"
