#!/usr/bin/env bash
# Installs x-node on this server and registers it with X.
#   curl -fsSL https://x.itoolcloud.cn/downloads/x-node-install.sh | bash -s -- <enroll-token> --name <节点名> [--labels a,b] [--server https://x.itoolcloud.cn] [--mirror URL] [--dir /opt/x-node]
# Re-running with a new token re-enrolls; without a token it only updates the binary and restarts.
set -euo pipefail

SERVER="https://x.itoolcloud.cn"
MIRROR=""
DIR="/opt/x-node"
NAME=""
LABELS=""
TOKEN=""
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --labels) LABELS="$2"; shift 2 ;;
    --server) SERVER="${2%/}"; shift 2 ;;
    --mirror) MIRROR="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    -h|--help) sed -n 2,5p "$0"; exit 0 ;;
    xn_*) TOKEN="$1"; shift ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) TARGET="linux-x64" ;;
  Linux-aarch64|Linux-arm64) TARGET="linux-arm64" ;;
  Darwin-arm64) TARGET="darwin-arm64" ;;
  *) echo "不支持的平台: $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac
URL="${MIRROR:-$SERVER/downloads/x-node-$TARGET}"
SUDO=""; [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null && SUDO="sudo"

echo ">>> 下载 $URL"
$SUDO mkdir -p "$DIR"
TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
curl -fL --retry 3 --retry-delay 2 --progress-bar -o "$TMP" "$URL"
if curl -fsSL -o "$TMP.sha256" "$URL.sha256" 2>/dev/null; then
  echo "$(cut -d' ' -f1 "$TMP.sha256")  $TMP" | sha256sum -c - >/dev/null && echo ">>> 校验通过" || { echo "sha256 不匹配" >&2; exit 1; }
  rm -f "$TMP.sha256"
fi
$SUDO install -m 755 "$TMP" "$DIR/x-node"

HOME_DIR="${X_NODE_HOME:-$([ -n "$SUDO" ] && echo /root/.x-node || echo "$HOME/.x-node")}"
if [ -n "$TOKEN" ]; then
  [ -n "$NAME" ] || NAME="$(hostname -s)"
  echo ">>> 注册到 $SERVER（名称 $NAME，标签 ${LABELS:-无}）"
  ENROLL=("$DIR/x-node" enroll "$SERVER" "$TOKEN" --name "$NAME")
  [ -n "$LABELS" ] && ENROLL+=(--labels "$LABELS")
  $SUDO env X_NODE_HOME="$HOME_DIR" "${ENROLL[@]}"
elif [ ! -f "$HOME_DIR/config.json" ]; then
  echo "没有注册令牌，也没有已有配置（$HOME_DIR/config.json）。请在 X 里生成令牌后重跑。" >&2; exit 1
fi

if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
  RUN_USER="$([ -n "$SUDO" ] && echo root || id -un)"
  $SUDO tee /etc/systemd/system/x-node.service >/dev/null <<UNIT
[Unit]
Description=x-node (X 节点子智能体)
After=network-online.target
Wants=network-online.target
[Service]
ExecStart=$DIR/x-node run
Restart=always
RestartSec=3
User=$RUN_USER
Environment=X_NODE_HOME=$HOME_DIR
[Install]
WantedBy=multi-user.target
UNIT
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now x-node >/dev/null
  $SUDO systemctl restart x-node
  sleep 3
  $SUDO systemctl --no-pager --lines=3 status x-node || true
else
  echo ">>> 没有 systemd，以后台进程启动"
  (cd "$DIR" && X_NODE_HOME="$HOME_DIR" setsid nohup ./x-node run >"$DIR/x-node.log" 2>&1 </dev/null &)
  sleep 2; tail -n 3 "$DIR/x-node.log" || true
fi
echo ">>> 完成。日志：journalctl -u x-node -f"
