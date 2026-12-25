#!/usr/bin/env bash
# AF HTML Decoder Bot stop
source "$(cd "$(dirname "$0")" && pwd)/common.sh"
cd "$DIR" || exit 1

if service_installed; then
  sudo_if_needed systemctl stop "$SERVICE_NAME" || exit 1
  echo "Bot bondho kora hoyeche (systemd service: $SERVICE_NAME)"
  exit 0
fi

pid="$(bot_pid || bot_pid_by_log || true)"
if [ -z "$pid" ]; then
  echo "Bot chalu nai."
  rm -f "$PID_FILE"
  exit 0
fi

kill "$pid" 2>/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
if kill -0 "$pid" 2>/dev/null; then
  kill -9 "$pid" 2>/dev/null
  sleep 1
fi
rm -f "$PID_FILE"
echo "Bot bondho kora hoyeche (PID: $pid)"
