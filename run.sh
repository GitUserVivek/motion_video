#!/usr/bin/env bash
# Anupam Classes — one-command launcher.
# Installs npm dependencies, restores the prebuilt CUDA llama.cpp build, starts
# the backend + frontend, installs ngrok if missing and exposes port 5173.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

GREEN=$'\033[0;32m'
YELLOW=$'\033[1;33m'
RED=$'\033[0;31m'
NC=$'\033[0m'

mkdir -p logs .ngrok .pids

echo ""
echo "============================================"
echo " Anupam Classes — Full Start"
echo "============================================"

# ---------- 1/6 Node ----------
node_ok() {
  "$1" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' >/dev/null 2>&1
}
NODE_BIN="${NODE_BIN:-node}"
if ! node_ok "$NODE_BIN"; then
  # Kaggle images keep a modern Node in /tools/node/bin while the system `node`
  # (18.x) stays first on PATH, so look in the usual alternate installs too.
  for candidate in node20 /tools/node/bin/node /opt/node/bin/node \
                   /usr/local/node/bin/node \
                   $(compgen -G "$HOME/.nvm/versions/node/*/bin/node" 2>/dev/null || true) \
                   $(compgen -G "$HOME/nvm/versions/node/*/bin/node" 2>/dev/null || true) \
                   $(compgen -G /usr/local/n/versions/node/*/bin/node 2>/dev/null || true); do
    if node_ok "$candidate"; then
      NODE_BIN="$candidate"
      break
    fi
  done
fi
if ! node_ok "$NODE_BIN"; then
  echo -e "  ${RED}ERROR: Node 20+ is required — set NODE_BIN to a Node 20+ binary${NC}"
  echo "         ($(node -v 2>/dev/null || echo 'no node') is on PATH; tried node20, /tools/node/bin/node, nvm)"
  exit 1
fi
if [[ "$NODE_BIN" == */* ]]; then
  # A full path (e.g. /tools/node/bin/node): put its directory first so npm,
  # npx and everything they spawn run on the same Node.
  NODE_DIR="$(cd "$(dirname "$NODE_BIN")" && pwd)"
  NODE_BIN="$NODE_DIR/$(basename "$NODE_BIN")"
  export PATH="$NODE_DIR:$PATH"
  echo "  Using $("$NODE_BIN" -v) from $NODE_DIR (system node is older than 20)"
fi
NPM_BIN=npm
if [[ "$NODE_BIN" != "node" ]] && command -v npm20 >/dev/null 2>&1; then
  NPM_BIN=npm20
fi

# ---------- 2/6 TTS engine ----------
# The backend synthesises narration with edge-tts (espeak is the fallback); with
# neither installed every video job dies at the audio step, so make sure one of
# them exists before the servers start.
tts_available() {
  command -v edge-tts >/dev/null 2>&1 && return 0
  python3 -m edge_tts --version >/dev/null 2>&1 && return 0
  python -m edge_tts --version >/dev/null 2>&1 && return 0
  command -v espeak-ng >/dev/null 2>&1 && return 0
  command -v espeak >/dev/null 2>&1 && return 0
  return 1
}
install_edge_tts() {
  command -v python3 >/dev/null 2>&1 || return 1
  python3 -m pip install --quiet --disable-pip-version-check edge-tts >/dev/null 2>&1 ||
    python3 -m pip install --quiet --disable-pip-version-check --user edge-tts >/dev/null 2>&1
  tts_available
}
echo "[1/6] Checking TTS engine..."
if tts_available; then
  echo -e "  ${GREEN}OK: TTS engine found${NC}"
elif install_edge_tts; then
  echo -e "  ${GREEN}OK: installed edge-tts${NC}"
else
  echo -e "  ${YELLOW}WARNING: no TTS engine (edge-tts/espeak) — video jobs will fail at audio synthesis${NC}"
  echo "           Install manually: pip install edge-tts"
fi

# ---------- 3/6 npm dependencies ----------
echo "[2/6] Checking npm dependencies..."
if [[ -x node_modules/.bin/tsup && -d node_modules/vite ]]; then
  echo -e "  ${GREEN}OK: already installed${NC}"
else
  echo "  Running $NPM_BIN install --ignore-scripts (postinstall needs Node 20)..."
  "$NPM_BIN" install --ignore-scripts
  # The postinstall step is skipped, and this image's overlay FS can drop the
  # execute bit, so restore it on the binaries npm just unpacked.
  find node_modules/.bin -maxdepth 1 -type l -exec chmod +x {} \; 2>/dev/null || true
  find node_modules -type f \( -name esbuild -o -name "*.node" \) -exec chmod +x {} + 2>/dev/null || true
  echo -e "  ${GREEN}OK: dependencies installed${NC}"
fi

# Remotion downloads its Chrome into packages/renderer/node_modules/.remotion;
# on this overlay FS the binary arrives without the execute bit and every
# render dies with "Failed to launch the browser process". Repair it here.
RE_CHROME="packages/renderer/node_modules/.remotion/chrome-headless-shell/linux64/chrome-headless-shell-linux64/chrome-headless-shell"
if [[ -f "$RE_CHROME" && ! -x "$RE_CHROME" ]]; then
  chmod +x "$RE_CHROME"
  echo -e "  ${GREEN}OK: fixed Remotion Chrome execute bit${NC}"
fi

# ---------- 4/6 CUDA llama.cpp build ----------
# `npm install` replaces node-llama-cpp's directory and drops its localBuilds,
# which on this host holds the CUDA build we rely on. Restore it from the
# backup archive instead of rebuilding for CPU/Vulkan.
echo "[3/6] Checking CUDA llama.cpp build..."
LLAMA_DIR="node_modules/node-llama-cpp/llama"
CUDA_BACKUP="llama-cpp-cuda-t4-backup.tar.gz"
if [[ ! -d "$LLAMA_DIR" ]]; then
  echo -e "  ${YELLOW}WARNING: node-llama-cpp is not installed yet; skipping${NC}"
elif compgen -G "$LLAMA_DIR/localBuilds/*" >/dev/null; then
  echo -e "  ${GREEN}OK: prebuilt CUDA build present${NC}"
elif [[ -f "$CUDA_BACKUP" ]]; then
  echo "  Restoring $CUDA_BACKUP into $LLAMA_DIR ..."
  tar -xzf "$CUDA_BACKUP" -C "$LLAMA_DIR"
  echo -e "  ${GREEN}OK: CUDA build restored${NC}"
else
  echo -e "  ${YELLOW}WARNING: no localBuilds and no $CUDA_BACKUP — llama.cpp will rebuild on first load${NC}"
fi

# ---------- 5/6 ngrok + servers ----------
echo "[4/6] Checking ngrok..."
NGROK_BIN="${NGROK_BIN:-$(command -v ngrok || true)}"
if [[ -z "$NGROK_BIN" || ! -x "$NGROK_BIN" ]]; then
  case "$(uname -m)" in
    x86_64|amd64) NGROK_ARCH=amd64 ;;
    aarch64|arm64) NGROK_ARCH=arm64 ;;
    *) NGROK_ARCH="" ;;
  esac
  if [[ -z "$NGROK_ARCH" ]]; then
    echo -e "  ${YELLOW}WARNING: unsupported architecture $(uname -m); install ngrok manually${NC}"
  else
    if [[ -w /usr/local/bin ]]; then
      NGROK_DIR=/usr/local/bin
    else
      NGROK_DIR="$SCRIPT_DIR/.bin"
      mkdir -p "$NGROK_DIR"
    fi
    echo "  Downloading ngrok v3 ($NGROK_ARCH)..."
    curl -fsSL "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-${NGROK_ARCH}.tgz" \
      -o "$SCRIPT_DIR/.ngrok/ngrok.tgz"
    tar -xzf "$SCRIPT_DIR/.ngrok/ngrok.tgz" -C "$NGROK_DIR" ngrok
    rm -f "$SCRIPT_DIR/.ngrok/ngrok.tgz"
    chmod +x "$NGROK_DIR/ngrok"
    NGROK_BIN="$NGROK_DIR/ngrok"
    echo -e "  ${GREEN}OK: installed $($NGROK_BIN version)${NC}"
  fi
else
  echo -e "  ${GREEN}OK: $($NGROK_BIN version)${NC}"
fi

PUBLIC_TUNNEL=false
TOKEN="$("$NODE_BIN" -e 'try { process.stdout.write(require("./ng.json").token) } catch {}' 2>/dev/null || true)"
if [[ -n "$NGROK_BIN" && -x "$NGROK_BIN" && -n "$TOKEN" ]]; then
  PUBLIC_TUNNEL=true
  cat > .ngrok/ngrok.yml <<YAML
version: "3"
agent:
  authtoken: $TOKEN
tunnels:
  app:
    proto: http
    addr: 5173
YAML
else
  echo -e "  ${YELLOW}WARNING: ngrok binary or token in ng.json missing; public tunnel skipped${NC}"
fi

echo "[5/6] Starting backend and frontend..."
if curl -sf --max-time 3 http://localhost:3001/api/health >/dev/null 2>&1 &&
   curl -sf --max-time 3 http://localhost:5173 >/dev/null 2>&1; then
  echo -e "  ${GREEN}OK: already running${NC}"
else
  echo "  Launching ./start.sh (builds backend, starts ports 3001 and 5173)..."
  setsid nohup ./start.sh >> logs/run.log 2>&1 < /dev/null &
  for _ in $(seq 1 90); do
    sleep 2
    if curl -sf --max-time 2 http://localhost:3001/api/health >/dev/null 2>&1 &&
       curl -sf --max-time 2 http://localhost:5173 >/dev/null 2>&1; then
      break
    fi
  done
  if curl -sf --max-time 3 http://localhost:5173 >/dev/null 2>&1; then
    echo -e "  ${GREEN}OK: backend :3001 and frontend :5173${NC}"
  else
    echo -e "  ${RED}ERROR: frontend did not come up — see logs/start.log${NC}"
    exit 1
  fi
fi

# ---------- 6/6 public tunnel ----------
PUBLIC_URL=""
if [[ "$PUBLIC_TUNNEL" == "true" ]]; then
  echo "[6/6] Starting ngrok tunnel..."
  if pgrep -f "[n]grok start app" >/dev/null 2>&1; then
    echo "  Tunnel already running"
  else
    setsid nohup "$NGROK_BIN" start app --config .ngrok/ngrok.yml --log stdout \
      >> logs/ngrok.log 2>&1 < /dev/null &
  fi
  for _ in $(seq 1 20); do
    sleep 1
    TUNNELS_JSON="$(curl -s --max-time 2 http://127.0.0.1:4040/api/tunnels || true)"
    PUBLIC_URL="$("$NODE_BIN" -e '
      let s = "";
      process.stdin.on("data", d => (s += d)).on("end", () => {
        try {
          const list = JSON.parse(s).tunnels;
          const t = list.find(x => x.public_url.startsWith("https")) || list[0];
          if (t) process.stdout.write(t.public_url);
        } catch {}
      });
    ' <<< "$TUNNELS_JSON")"
    if [[ -n "$PUBLIC_URL" ]]; then
      break
    fi
  done
  if [[ -n "$PUBLIC_URL" ]]; then
    CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 \
      -H 'ngrok-skip-browser-warning: true' "$PUBLIC_URL/" || true)"
    echo -e "  ${GREEN}OK: $PUBLIC_URL (UI HTTP $CODE)${NC}"
  else
    echo -e "  ${YELLOW}WARNING: tunnel did not report a URL — see logs/ngrok.log${NC}"
  fi
else
  echo "[6/6] Public tunnel skipped"
fi

echo ""
echo "============================================"
echo -e " ${GREEN}Anupam Classes is running${NC}"
echo "  Frontend: http://localhost:5173"
echo "  Backend:  http://localhost:3001/api/health"
if [[ -n "$PUBLIC_URL" ]]; then
  echo "  Public:   $PUBLIC_URL"
fi
echo "  Logs:     ./logs/"
echo "  Stop web: ./stop.sh"
echo "  Stop all: ./stop.sh && pkill -f 'ngrok start app'"
echo "============================================"
echo ""
