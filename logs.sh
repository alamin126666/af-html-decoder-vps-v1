#!/usr/bin/env bash
# AF HTML Decoder Bot log dekha. Live dekhte: bash logs.sh -f
source "$(cd "$(dirname "$0")" && pwd)/common.sh"

if [ ! -f "$LOG_FILE" ]; then
  echo "Log file ekhono toiri hoyni. Bot ekbar chalu hole log ashbe."
  exit 0
fi

if [ "${1:-}" = "-f" ]; then
  echo "Live log cholche. Bondho korte Ctrl+C chap dao."
  tail -n 50 -f "$LOG_FILE" | redact
else
  tail -n 80 "$LOG_FILE" | redact
fi
