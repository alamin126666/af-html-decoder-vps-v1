#!/usr/bin/env bash
# AF HTML Decoder Bot restart
DIR="$(cd "$(dirname "$0")" && pwd)"
bash "$DIR/stop.sh"
sleep 2
bash "$DIR/start.sh"
