#!/usr/bin/env bash
# GitHub Actions 生产部署：打包已构建产物，上传到 frp，执行 scripts/remote-apply.sh。
# 需要环境变量 DEPLOY_HOST、SSH_PRIVATE_KEY。DEPLOY_PATH 默认 /apps/x-computer。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

: "${DEPLOY_HOST:?缺少 DEPLOY_HOST}"
: "${SSH_PRIVATE_KEY:?缺少 SSH_PRIVATE_KEY}"
DEPLOY_PATH="${DEPLOY_PATH:-/apps/x-computer}"

KEY="$(mktemp)"
TARBALL="$(mktemp /tmp/x-computer-deploy.XXXXXX.tar.gz)"
cleanup() { rm -f "$KEY" "$TARBALL"; }
trap cleanup EXIT

printf '%s\n' "$SSH_PRIVATE_KEY" > "$KEY"
chmod 600 "$KEY"

SSH_OPTS=(-i "$KEY" -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes)

echo ">>> 打包"
PATHS=()
for path in server shared frontend workflow-engine node-agent packages scripts docs docker package.json package-lock.json .nvmrc .gitignore README.md; do
  if [[ -e "$ROOT/$path" ]]; then
    PATHS+=("$path")
  fi
done
COPYFILE_DISABLE=1 tar -czf "$TARBALL" \
  --exclude 'node_modules' \
  --exclude '.git' \
  --exclude 'projects-for-reference' \
  --exclude '*.db' \
  --exclude '.env' \
  --exclude '.env.local' \
  --exclude 'server/.env' \
  --exclude 'server/.x-config.json' \
  --exclude 'scripts/deploy.config.json' \
  -C "$ROOT" \
  "${PATHS[@]}"

echo ">>> 上传到 $DEPLOY_HOST:$DEPLOY_PATH"
scp "${SSH_OPTS[@]}" "$TARBALL" "$DEPLOY_HOST:/tmp/x-computer-deploy.tar.gz"
scp "${SSH_OPTS[@]}" "$ROOT/scripts/remote-apply.sh" "$DEPLOY_HOST:/tmp/x-computer-remote-apply.sh"

echo ">>> 远程安装并重启"
ssh "${SSH_OPTS[@]}" "$DEPLOY_HOST" "chmod +x /tmp/x-computer-remote-apply.sh && DEPLOY_PATH='$DEPLOY_PATH' bash /tmp/x-computer-remote-apply.sh && rm -f /tmp/x-computer-remote-apply.sh"
