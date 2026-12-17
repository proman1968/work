#!/usr/bin/env sh
set -eu
WORK_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$WORK_DIR"

if ! command -v node >/dev/null 2>&1; then
    echo "[WORK] Node.js не найден в PATH." >&2
    exit 1
fi

if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
    if [ -f /etc/systemd/system/odant-work.service ] && [ "$(id -u)" -eq 0 ]; then
        if systemctl start odant-work; then
            exit 0
        fi
        echo "[WORK] systemctl start odant-work не выполнен — запуск через watchdog." >&2
    fi
    if [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/odant-work.service" ]; then
        if systemctl --user start odant-work; then
            exit 0
        fi
        echo "[WORK] systemctl --user start odant-work не выполнен — запуск через watchdog." >&2
    fi
fi

WD_SCRIPT="$WORK_DIR/scripts/watchdog.mjs"
if [ ! -f "$WD_SCRIPT" ]; then
    WD_SCRIPT="$WORK_DIR/node_modules/odant-work/scripts/watchdog.mjs"
fi

exec node "$WD_SCRIPT" --start "--root=$WORK_DIR"
