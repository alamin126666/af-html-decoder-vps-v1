#!/usr/bin/env bash
# AF HTML Decoder Bot start
source "$(cd "$(dirname "$0")" && pwd)/common.sh"
cd "$DIR" || exit 1

if service_installed; then
  sudo_if_needed systemctl start "$SERVICE_NAME" || exit 1
  sleep 3
  if systemctl is-active --quiet "$SERVICE_NAME"; then
    echo "Bot chalu ache (systemd service: $SERVICE_NAME)"
    show_log_tail 15
    exit 0
  fi
  echo "Bot start hoyni. Log dekho:"
  show_log_tail 30
  exit 1
fi

if pid="$(bot_pid)"; then
  echo "Bot age thekei chalu ache (PID: $pid)"
  exit 0
fi
if pid="$(bot_pid_by_log)"; then
  echo "$pid" > "$PID_FILE"
  echo "Bot age thekei chalu ache (PID: $pid)"
  exit 0
fi

if [ ! -f "$DIR/.env" ]; then
  echo ".env file nai. Age install chalao:"
  echo "bash install.sh"
  exit 1
fi
if [ ! -x "$VENV_PY" ]; then
  echo "Python venv nai. Age install chalao:"
  echo "bash install.sh"
  exit 1
fi

touch "$LOG_FILE"
nohup "$VENV_PY" "$DIR/main.py" >> "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"
sleep 4

if pid="$(bot_pid)"; then
  echo "Bot chalu hoyeche (PID: $pid)"
  show_log_tail 15
else
  echo "Bot start hoye bondho hoye geche. Log dekho:"
  show_log_tail 30
  exit 1
fi
