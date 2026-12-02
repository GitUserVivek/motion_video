#!/usr/bin/env bash
# Anupam Classes — Start Services (Linux / macOS)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

PID_DIR="$SCRIPT_DIR/.pids"
mkdir -p "$PID_DIR" logs

# The backend needs Node 20+ (import attributes, --env-file). NODE_BIN overrides
# the interpreter; when the system `node` is older (Node 18 on Kaggle) a
# `node20` on PATH is used automatically instead.
node_is_modern() {
  "$1" -e "process.exit(+process.versions.node.split('.')[0] >= 20 ? 0 : 1)" >/dev/null 2>&1
}
NODE_BIN="${NODE_BIN:-node}"
if ! node_is_modern "$NODE_BIN"; then
  # Kaggle images keep a modern Node in /tools/node/bin while the system `node`
  # (18.x) stays first on PATH, so look in the usual alternate installs too.
  for candidate in node20 /tools/node/bin/node /opt/node/bin/node \
                   /usr/local/node/bin/node \
                   $(compgen -G "$HOME/.nvm/versions/node/*/bin/node" 2>/dev/null || true) \
                   $(compgen -G "$HOME/nvm/versions/node/*/bin/node" 2>/dev/null || true) \
                   $(compgen -G /usr/local/n/versions/node/*/bin/node 2>/dev/null || true); do
    if node_is_modern "$candidate"; then
      NODE_BIN="$candidate"
      break
    fi
  done
fi
if ! node_is_modern "$NODE_BIN"; then
  echo "  WARNING: $("$NODE_BIN" -v) is too old for the backend; set NODE_BIN to a Node 20+ binary"
fi
if [[ "$NODE_BIN" == */* ]] && node_is_modern "$NODE_BIN"; then
  # A full path (e.g. /tools/node/bin/node): put its directory first so npm and
  # the build tools run on the same Node as the backend.
  NODE_DIR="$(cd "$(dirname "$NODE_BIN")" && pwd)"
  NODE_BIN="$NODE_DIR/$(basename "$NODE_BIN")"
  export PATH="$NODE_DIR:$PATH"
  echo "  System node is older than 20; using $("$NODE_BIN" -v) from $NODE_DIR"
fi

# ---------- 0. CUDA build environment ----------
# node-llama-cpp's prebuilt CUDA binaries are compiled with CUDA 13.1; on hosts
# with an older toolkit (e.g. Kaggle's 13.0) llama.cpp has to be compiled from
# source (LLM_BUILD_FROM_SOURCE=true). These exports make that build work—and
# must stay set so the cached build is reused instead of rebuilt.
default_cuda_home="/usr/local/cuda"
if [[ -z "${CUDACXX:-}" && -x "$default_cuda_home/bin/nvcc" ]]; then
  export CUDACXX="$default_cuda_home/bin/nvcc"
fi
if [[ -z "${CUDA_PATH:-}" && -d "$default_cuda_home" ]]; then
  export CUDA_PATH="$default_cuda_home"
fi
# CUDA 13 ships no driver stub, so CMake cannot create CUDA::cuda_driver;
# ggml only needs it when VMM is enabled, so build without VMM.
export NODE_LLAMA_CPP_CMAKE_OPTION_GGML_CUDA_NO_VMM="${NODE_LLAMA_CPP_CMAKE_OPTION_GGML_CUDA_NO_VMM:-ON}"
if [[ -n "${CUDACXX:-}" ]]; then
  echo "  CUDA build env: CUDACXX=$CUDACXX CUDA_PATH=${CUDA_PATH:-}"
fi
# node-llama-cpp detects CUDA by looking for libcuda/libnvidia-ml on the library
# search path. On Kaggle those driver libraries live in /usr/local/nvidia/lib64,
# which is not in the default linker path, so without this the GPU is missed and
# llama.cpp is built for Vulkan/CPU instead of the CUDA build we already have.
if [[ -d /usr/local/nvidia/lib64 ]]; then
  export LD_LIBRARY_PATH="/usr/local/nvidia/lib64:${LD_LIBRARY_PATH:-}"
fi
if [[ -d /usr/local/cuda/lib64 ]]; then
  export LD_LIBRARY_PATH="/usr/local/cuda/lib64:${LD_LIBRARY_PATH:-}"
fi

echo ""
echo "============================================"
echo " Anupam Classes — Starting Services"
echo "============================================"
echo ""

# ---------- 1. TTS engine ----------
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
echo "[1/4] Checking TTS engine..."
if tts_available; then
  echo -e "  ${GREEN}OK: TTS engine found${NC}"
elif install_edge_tts; then
  echo -e "  ${GREEN}OK: installed edge-tts${NC}"
else
  echo -e "  ${YELLOW}WARNING: no TTS engine (edge-tts/espeak) — video jobs will fail at audio synthesis${NC}"
  echo "           Install manually: pip install edge-tts"
fi

# Always stop any existing instances first to avoid EADDRINUSE
echo "  Clearing any existing processes..."
fuser -k 3001/tcp 2>/dev/null || true
fuser -k 5173/tcp 2>/dev/null || true
pkill -9 -f "backend/dist/index.js" 2>/dev/null || true
pkill -9 -f "vite" 2>/dev/null || true
sleep 1

# ---------- 2. Build ----------
# Always rebuild: dist/ is what runs, and a stale build silently executes old
# code (that is how the TTS/WAV bug survived a source fix). build:backend also
# rebuilds the shared package through its prebuild hook.
echo "[2/4] Building backend..."
if ! npm run build:backend; then
  echo -e "  ${RED}ERROR: backend build failed — fix the errors above${NC}"
  exit 1
fi
echo -e "  ${GREEN}OK: Ready${NC}"

# ---------- 3. Start backend ----------
echo "[3/4] Starting backend server (port 3001)..."
# `--env-file-if-exists` needs Node 20.6+. On Node 18 fall back to loading the
# same file through the shell so the backend still gets its configuration.
ENV_ARGS=()
if "$NODE_BIN" --env-file-if-exists=.env -e "" >/dev/null 2>&1; then
  ENV_ARGS=(--env-file-if-exists=.env)
elif [[ -f .env ]]; then
  echo "  Node $("$NODE_BIN" -v) has no --env-file support; loading .env via shell"
  set -a
  # shellcheck disable=SC1091
  source ./.env
  set +a
fi
"$NODE_BIN" "${ENV_ARGS[@]}" packages/backend/dist/index.js >> logs/backend.log 2>&1 &
BACKEND_PID=$!
echo "$BACKEND_PID" > "$PID_DIR/backend.pid"

echo "  Waiting for backend..."
READY=false
for i in {1..20}; do
  sleep 1
  if curl -s http://localhost:3001/api/health &>/dev/null; then
    READY=true
    echo -e "  ${GREEN}OK: Backend ready (PID $BACKEND_PID)${NC}"
    break
  fi
done
if [[ "$READY" == "false" ]]; then
  echo -e "  ${YELLOW}WARNING: Backend did not respond in 20s — check logs/backend.log${NC}"
  tail -5 logs/backend.log || true
fi

# ---------- 4. Start frontend ----------
echo "[4/4] Starting frontend dev server (port 5173)..."
VITE_BACKEND_URL="${BACKEND_URL:-http://localhost:3001}" \
  npm run dev --workspace=packages/frontend >> logs/frontend.log 2>&1 &
FRONTEND_PID=$!
echo "$FRONTEND_PID" > "$PID_DIR/frontend.pid"

# Wait for frontend to be up
for i in {1..15}; do
  sleep 1
  if curl -s http://localhost:5173 &>/dev/null; then
    echo -e "  ${GREEN}OK: Frontend ready (PID $FRONTEND_PID)${NC}"
    break
  fi
done

echo ""
echo "============================================"
echo -e " ${GREEN}Anupam Classes is running!${NC}"
echo "  Frontend: http://localhost:5173"
echo "  Backend:  http://localhost:3001/api/health"
echo "  Logs:     ./logs/"
echo "  Stop:     ./stop.sh   or   Ctrl+C"
echo "============================================"
echo ""

# Open browser (best-effort)
if command -v xdg-open &>/dev/null; then
  xdg-open http://localhost:5173 &>/dev/null &
elif command -v open &>/dev/null; then
  open http://localhost:5173 &>/dev/null &
fi

# Stay alive — Ctrl+C stops everything
trap '"$SCRIPT_DIR/stop.sh"; exit 0' INT TERM
wait
