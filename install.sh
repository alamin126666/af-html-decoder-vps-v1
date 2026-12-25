#!/usr/bin/env bash
# ============================================================
#  AF HTML Decoder Bot - BDIX VPS Installer
#  Chalao:  bash install.sh
#  Ekta ekta kore value chaibe. Abar chalale Enter dile
#  ager save kora value-i theke jabe.
# ============================================================
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
source "$DIR/common.sh"

echo "=================================================="
echo "  AF HTML Decoder Bot - VPS Install"
echo "=================================================="
echo ""

# ---------- helper ----------
get_env_value() {
  # $1 = key ; prints value from .env (empty if missing)
  [ -f "$DIR/.env" ] || return 0
  grep -E "^$1=" "$DIR/.env" 2>/dev/null | head -n 1 | cut -d= -f2-
}

set_env_value() {
  # $1 = key, $2 = value ; updates .env in place
  local tmp
  tmp="$(mktemp)"
  if grep -qE "^$1=" "$DIR/.env" 2>/dev/null; then
    awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="} $1==k{$0=k"="v} {print}' "$DIR/.env" > "$tmp"
  else
    cat "$DIR/.env" > "$tmp" 2>/dev/null
    echo "$1=$2" >> "$tmp"
  fi
  cat "$tmp" > "$DIR/.env"
  rm -f "$tmp"
}

# Re-install hole purono database backup rakho
if [ -f "$DIR/.env" ] && [ -f "$DIR/database.pkl" ]; then
  cp "$DIR/database.pkl" "$DIR/database-backup-$(date +%Y%m%d-%H%M%S).pkl"
  echo "Purono database backup rakha hoyeche."
  echo ""
fi

# .env na thakle .env.example theke shuru (emoji/button default shoho)
if [ ! -f "$DIR/.env" ]; then
  if [ -f "$DIR/.env.example" ]; then
    cp "$DIR/.env.example" "$DIR/.env"
  else
    touch "$DIR/.env"
  fi
fi
chmod 600 "$DIR/.env"

# ---------- 1) Value neya (ekta ekta kore) ----------
OLD_TOKEN="$(get_env_value BOT_TOKEN)"
OLD_OWNER="$(get_env_value OWNER_ID)"
OLD_USERNAME="$(get_env_value OWNER_USERNAME)"
OLD_PORT="$(get_env_value PORT)"

echo "--- Step 1/5: Bot er tothyo dao ---"
echo ""

if [ -n "$OLD_TOKEN" ]; then
  echo "BOT_TOKEN age thekei save ache."
  printf "Notun token dite chaile paste koro, na hole shudhu Enter chap dao: "
else
  printf "1) BOT_TOKEN paste koro (BotFather theke pawa token): "
fi
read -r INPUT_TOKEN
TOKEN="${INPUT_TOKEN:-$OLD_TOKEN}"
while [ -z "$TOKEN" ]; do
  printf "Token khali rakha jabe na. BOT_TOKEN paste koro: "
  read -r TOKEN
done
echo ""

if [ -n "$OLD_OWNER" ] && [ "$OLD_OWNER" != "0" ]; then
  printf "2) OWNER_ID (tomar Telegram numeric ID) [Enter dile ager tai: %s]: " "$OLD_OWNER"
else
  printf "2) OWNER_ID dao (tomar Telegram numeric ID, shudhu number): "
fi
read -r INPUT_OWNER
OWNER="${INPUT_OWNER:-$OLD_OWNER}"
while ! echo "$OWNER" | grep -qE '^[0-9]+$' || [ "$OWNER" = "0" ]; do
  printf "OWNER_ID shudhu number hote hobe. Abar dao: "
  read -r OWNER
done
echo ""

DEFAULT_USERNAME="${OLD_USERNAME:-BDALAMINHACKER}"
printf "3) OWNER_USERNAME [Enter dile: %s]: " "$DEFAULT_USERNAME"
read -r INPUT_USERNAME
USERNAME="${INPUT_USERNAME:-$DEFAULT_USERNAME}"
USERNAME="${USERNAME#@}"
echo ""

DEFAULT_PORT="${OLD_PORT:-8080}"
printf "4) PORT (keep-alive page er jonno) [Enter dile: %s]: " "$DEFAULT_PORT"
read -r INPUT_PORT
PORT="${INPUT_PORT:-$DEFAULT_PORT}"
while ! echo "$PORT" | grep -qE '^[0-9]+$'; do
  printf "PORT shudhu number hote hobe. Abar dao: "
  read -r PORT
done
echo ""

set_env_value BOT_TOKEN "$TOKEN"
set_env_value OWNER_ID "$OWNER"
set_env_value OWNER_USERNAME "$USERNAME"
set_env_value PORT "$PORT"
chmod 600 "$DIR/.env"
echo "Tothyo .env file e save hoyeche."
echo ""

# ---------- 2) System dependency ----------
echo "--- Step 2/5: System dependency install ---"
echo "(Python, Node.js, dorkari tool - ektu somoy lagte pare)"
echo ""

if [ "${AF_SKIP_APT:-0}" = "1" ]; then
  echo "AF_SKIP_APT=1, system install skip kora holo."
elif command -v apt-get >/dev/null 2>&1; then
  if [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; then
    sudo_if_needed apt-get update -y
    sudo_if_needed apt-get install -y python3 python3-venv python3-pip nodejs curl ca-certificates unzip
  else
    echo "WARNING: root/sudo nai, apt install kora gelo na. Ja ache tai diye try korbo."
  fi
elif command -v apk >/dev/null 2>&1; then
  sudo_if_needed apk add --no-cache python3 py3-pip nodejs curl ca-certificates unzip || \
    echo "WARNING: apk install holo na. Ja ache tai diye try korbo."
elif command -v dnf >/dev/null 2>&1; then
  sudo_if_needed dnf install -y python3 python3-pip nodejs curl ca-certificates unzip || \
    echo "WARNING: dnf install holo na. Ja ache tai diye try korbo."
else
  echo "WARNING: apt/apk/dnf kichui pawa gelo na. Ja ache tai diye try korbo."
fi

# Node.js check (RDX decoder er jonno lagbe)
NODE_BIN="$(command -v node || command -v nodejs || true)"
NODE_MAJOR=0
if [ -n "$NODE_BIN" ]; then
  NODE_MAJOR="$("$NODE_BIN" -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/')"
  echo "Node.js pawa geche: $("$NODE_BIN" -v)"
fi
if [ "${NODE_MAJOR:-0}" -lt 16 ] 2>/dev/null; then
  echo "Node.js nai ba onek purono. Node.js 20 install korar try korchi..."
  if command -v apt-get >/dev/null 2>&1 && command -v curl >/dev/null 2>&1 && \
     { [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; }; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo_if_needed bash - && \
      sudo_if_needed apt-get install -y nodejs
    NODE_BIN="$(command -v node || true)"
    [ -n "$NODE_BIN" ] && echo "Node.js ekhon: $("$NODE_BIN" -v)"
  else
    echo "WARNING: Node.js install kora gelo na. RDX decoder kaj nao korte pare."
  fi
fi
echo ""

# Python check
if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 pawa gelo na. VPS e Python 3.10 ba tar upore lagbe."
  exit 1
fi
PY_VER="$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')"
echo "Python pawa geche: $PY_VER"
if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)'; then
  echo "ERROR: Python $PY_VER onek purono. Python 3.10 ba tar upore lagbe."
  exit 1
fi
echo ""

# ---------- 3) Token check (getMe, token print hobe na) ----------
echo "--- Step 3/5: Bot token check ---"
if [ "${AF_SKIP_VALIDATE:-0}" = "1" ]; then
  echo "AF_SKIP_VALIDATE=1, token check skip kora holo."
else
  BOT_USERNAME="$(TOKEN_CHECK="$TOKEN" python3 - <<'PYEOF'
import os, json, urllib.request
token = os.environ.get("TOKEN_CHECK", "")
try:
    with urllib.request.urlopen(
        "https://api.telegram.org/bot" + token + "/getMe", timeout=15
    ) as r:
        data = json.load(r)
    if data.get("ok"):
        print(data["result"].get("username", ""))
except Exception:
    pass
PYEOF
)"
  if [ -n "$BOT_USERNAME" ]; then
    echo "Token thik ache. Bot: @$BOT_USERNAME"
  else
    echo "WARNING: Token check holo na. Token vul hote pare, ba internet problem."
    printf "Tobu install chaliye jabe? (y/N): "
    read -r CONTINUE_ANYWAY
    case "$CONTINUE_ANYWAY" in
      y|Y|yes|YES) echo "Thik ache, chaliye jacchi." ;;
      *) echo "Install bondho kora holo. Token thik kore abar bash install.sh chalao."; exit 1 ;;
    esac
  fi
fi
echo ""

# ---------- 4) Python package + Chromium ----------
echo "--- Step 4/5: Bot er package install ---"
echo "(prothombar koyek minute lagte pare)"
echo ""

if [ ! -x "$VENV_PY" ]; then
  python3 -m venv "$DIR/.venv" || { echo "ERROR: venv toiri holo na. python3-venv install ache kina dekho."; exit 1; }
fi
"$VENV_PY" -m pip install --upgrade pip
"$VENV_PY" -m pip install -r "$DIR/requirements.txt" || { echo "ERROR: package install holo na. Uporer error dekho."; exit 1; }

if [ "${AF_SKIP_PLAYWRIGHT:-0}" = "1" ]; then
  echo "AF_SKIP_PLAYWRIGHT=1, Chromium download skip kora holo."
else
  echo ""
  echo "Screenshot er jonno Chromium download hocche..."
  if command -v apt-get >/dev/null 2>&1 && { [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; }; then
    sudo_if_needed "$VENV_PY" -m playwright install-deps chromium || \
      echo "WARNING: Chromium er system library install holo na, screenshot nao cholte pare."
  fi
  "$VENV_PY" -m playwright install chromium || \
    echo "WARNING: Chromium download holo na. Bot cholbe, kintu screenshot nao cholte pare."
fi
echo ""

# ---------- 5) Bot chalu ----------
echo "--- Step 5/5: Bot chalu kora ---"

if [ "${AF_SKIP_START:-0}" = "1" ]; then
  echo "AF_SKIP_START=1, bot chalu kora holo na."
  echo "Pore chalu korte: bash start.sh"
  exit 0
fi

if is_systemd; then
  echo "systemd pawa geche. Auto-restart service banacchi..."
  UNIT_TMP="$(mktemp)"
  {
    echo "[Unit]"
    echo "Description=AF HTML Decoder Bot"
    echo "After=network-online.target"
    echo "Wants=network-online.target"
    echo ""
    echo "[Service]"
    echo "Type=simple"
    echo "WorkingDirectory=$DIR"
    if [ "$(id -u)" -ne 0 ]; then
      echo "User=$(id -un)"
    fi
    echo "ExecStart=$VENV_PY $DIR/main.py"
    echo "Restart=always"
    echo "RestartSec=5"
    echo "StandardOutput=append:$LOG_FILE"
    echo "StandardError=append:$LOG_FILE"
    echo ""
    echo "[Install]"
    echo "WantedBy=multi-user.target"
  } > "$UNIT_TMP"
  touch "$LOG_FILE"
  if sudo_if_needed cp "$UNIT_TMP" "/etc/systemd/system/${SERVICE_NAME}.service" && \
     sudo_if_needed systemctl daemon-reload && \
     sudo_if_needed systemctl enable "$SERVICE_NAME" && \
     sudo_if_needed systemctl restart "$SERVICE_NAME"; then
    rm -f "$UNIT_TMP"
    sleep 5
    if systemctl is-active --quiet "$SERVICE_NAME"; then
      echo ""
      echo "=================================================="
      echo "  HOYE GECHE! Bot chalu ache."
      echo "  VPS restart holeo bot nije nije chalu hobe."
      echo "=================================================="
      show_log_tail 15
    else
      echo "Bot service start hoye bondho hoye geche. Log dekho:"
      show_log_tail 30
      exit 1
    fi
  else
    rm -f "$UNIT_TMP"
    echo "WARNING: systemd service banano gelo na. Background mode e chalu korchi..."
    bash "$DIR/start.sh"
  fi
else
  echo "systemd nai (container VPS). Background mode e chalu korchi..."
  bash "$DIR/start.sh" || exit 1
  echo ""
  echo "NOTE: VPS restart hole bot nije chalu hobe na."
  echo "Tokhon folder e dhuke abar chalao: bash start.sh"
fi

echo ""
echo "Ekhon Telegram e giye bot ke /start dao."
echo "Mone rekho: ek-i token diye bot 2 jaygay ekshathe chalano jabe na."
echo "Purono VPS e bot chalu thakle sheta age bondho koro."
