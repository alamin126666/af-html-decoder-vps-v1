#!/usr/bin/env bash
# AF HTML Decoder Bot status
source "$(cd "$(dirname "$0")" && pwd)/common.sh"
cd "$DIR" || exit 1

if service_installed; then
  if systemctl is-active --quiet "$SERVICE_NAME"; then
    echo "Bot CHALU ache (systemd service: $SERVICE_NAME)"
  else
    echo "Bot BONDHO ache (systemd service: $SERVICE_NAME)"
  fi
  systemctl --no-pager --lines=0 status "$SERVICE_NAME" 2>/dev/null | head -n 5
  show_log_tail 15
  exit 0
fi

pid="$(bot_pid || bot_pid_by_log || true)"
if [ -n "$pid" ]; then
  echo "Bot CHALU ache (PID: $pid)"
  ps -o pid,etime,%cpu,%mem,cmd -p "$pid" 2>/dev/null
else
  echo "Bot BONDHO ache."
  echo "Chalu korte:"
  echo "bash start.sh"
fi
show_log_tail 15
