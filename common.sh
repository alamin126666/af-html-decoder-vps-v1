#!/usr/bin/env bash
# Shared helpers for AF HTML Decoder Bot control scripts.
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$DIR/bot.pid"
LOG_FILE="$DIR/bot.log"
SERVICE_NAME="af-html-decoder-bot"
VENV_PY="$DIR/.venv/bin/python"

is_systemd() {
  [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1
}

service_installed() {
  is_systemd && [ -f "/etc/systemd/system/${SERVICE_NAME}.service" ]
}

sudo_if_needed() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Permission nai: root ba sudo lagbe ei kajer jonno."
    return 1
  fi
}

# Echo PID if the pid-file process is alive AND really is this bot.
bot_pid() {
  local pid=""
  [ -f "$PID_FILE" ] || return 1
  pid="$(cat "$PID_FILE" 2>/dev/null | tr -dc '0-9')"
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  if [ -r "/proc/$pid/cmdline" ]; then
    tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q "main.py" || return 1
  fi
  echo "$pid"
}

# Fallback: find bot process by its open log file (never by cwd).
bot_pid_by_log() {
  local d pid link
  for d in /proc/[0-9]*; do
    pid="${d#/proc/}"
    [ -d "$d/fd" ] || continue
    for link in "$d"/fd/*; do
      if [ "$(readlink "$link" 2>/dev/null)" = "$LOG_FILE" ]; then
        if tr '\0' ' ' < "$d/cmdline" 2>/dev/null | grep -q "main.py"; then
          echo "$pid"
          return 0
        fi
      fi
    done
  done
  return 1
}

redact() {
  sed -E 's/[0-9]{6,}:[A-Za-z0-9_-]{25,}/<TOKEN-HIDDEN>/g'
}

show_log_tail() {
  local lines="${1:-20}"
  if [ -f "$LOG_FILE" ]; then
    echo "----- bot.log (last $lines lines) -----"
    tail -n "$lines" "$LOG_FILE" | redact
    echo "----------------------------------------"
  else
    echo "Log file ekhono toiri hoyni: $LOG_FILE"
  fi
}
