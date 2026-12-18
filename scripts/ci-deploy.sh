#!/usr/bin/env bash
# GitHub Actions 生产部署：打包已构建产物。
# Actions 里先把包发到 production-build 这个滚动 Release，再让服务器自己下载，
# 避免 runner 直传国内机器过慢。没有 GitHub 环境时退回 scp。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

: "${DEPLOY_HOST:?缺少 DEPLOY_HOST}"
: "${SSH_PRIVATE_KEY:?缺少 SSH_PRIVATE_KEY}"
DEPLOY_PATH="${DEPLOY_PATH:-/apps/x-computer}"
RELEASE_TAG="${RELEASE_TAG:-production-build}"
ASSET_NAME="x-computer-deploy.tar.gz"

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
  --exclude 'node-agent/dist' \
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
ls -lh "$TARBALL"

ASSET_URL=""
if [[ -n "${GITHUB_REPOSITORY:-}" && -n "${GH_TOKEN:-${GITHUB_TOKEN:-}}" ]]; then
  export GH_TOKEN="${GH_TOKEN:-$GITHUB_TOKEN}"
  echo ">>> 上传构建包到 Release $RELEASE_TAG"
  if ! gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
    gh release create "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --title "production build" --notes "滚动生产构建包，由部署流程覆盖。" --prerelease
  fi
  cp "$TARBALL" "/tmp/$ASSET_NAME"
  gh release upload "$RELEASE_TAG" "/tmp/$ASSET_NAME" --repo "$GITHUB_REPOSITORY" --clobber
  rm -f "/tmp/$ASSET_NAME"
  ASSET_URL="https://github.com/${GITHUB_REPOSITORY}/releases/download/${RELEASE_TAG}/${ASSET_NAME}"
fi

echo ">>> 上传部署脚本"
scp "${SSH_OPTS[@]}" "$ROOT/scripts/remote-apply.sh" "$DEPLOY_HOST:/tmp/x-computer-remote-apply.sh"

if [[ -n "$ASSET_URL" ]]; then
  echo ">>> 服务器下载构建包"
  ssh "${SSH_OPTS[@]}" "$DEPLOY_HOST" "curl -fL --retry 3 --retry-delay 2 -o /tmp/x-computer-deploy.tar.gz '$ASSET_URL'"
else
  echo ">>> 直传到 $DEPLOY_HOST"
  scp "${SSH_OPTS[@]}" "$TARBALL" "$DEPLOY_HOST:/tmp/x-computer-deploy.tar.gz"
fi

echo ">>> 远程安装并重启"
ssh "${SSH_OPTS[@]}" "$DEPLOY_HOST" "chmod +x /tmp/x-computer-remote-apply.sh && DEPLOY_PATH='$DEPLOY_PATH' bash /tmp/x-computer-remote-apply.sh && rm -f /tmp/x-computer-remote-apply.sh"
