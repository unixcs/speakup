#!/usr/bin/env bash
# dev_smoke.sh · 一键本地冒烟（2026-12-08 dell 接管开发时固化）
# 之前 Windows 上这步是手动起 8177 服务再跑 smoke.sh；本脚本把「起临时服务→等健康→冒烟→收尾」串成一条命令。
# 用法: bash scripts/dev_smoke.sh     （MOCK_AI=1，数据落 /tmp 临时目录，用完即弃，不碰生产/联调库）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT=8177
DATA="$(mktemp -d /tmp/sk-smoke-data.XXXXXX)"
BIN="$DATA/speakup"
cd "$ROOT"
echo "[1/4] go build ./cmd/speakup -> $BIN"
(cd "$ROOT/server" && CGO_ENABLED=0 go build -o "$BIN" ./cmd/speakup)
echo "[2/4] 起临时服务 :$PORT（DATA_DIR=$DATA）"
MOCK_AI=1 ALLOW_DEV_LOGIN=1 ADMIN_PASSWORD=test123 DATA_DIR="$DATA" PORT=$PORT "$BIN" &
SRV=$!
trap 'kill $SRV 2>/dev/null; wait $SRV 2>/dev/null || true; rm -rf "$DATA"' EXIT
for i in $(seq 1 30); do
  curl -sf "http://127.0.0.1:$PORT/healthz" >/dev/null && break
  sleep 1
  if [ "$i" = 30 ]; then echo "服务 30s 未健康，放弃"; exit 1; fi
done
echo "[3/4] 跑 smoke.sh（BASE=127.0.0.1:$PORT）"
BASE="http://127.0.0.1:$PORT" ADMIN_PW=test123 bash scripts/smoke.sh
echo "[4/4] 冒烟结束（临时数据已清理）"
