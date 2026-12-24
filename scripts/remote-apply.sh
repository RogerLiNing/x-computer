#!/usr/bin/env bash
# 在生产机上执行：解压 /tmp/x-computer-deploy.tar.gz，保留配置与数据，重启 pm2。
# 运行参数来自 /etc/x-computer/production.env，不写进仓库。
set -euo pipefail

DEPLOY_PATH="${DEPLOY_PATH:-/apps/x-computer}"
ENV_FILE="${ENV_FILE:-/etc/x-computer/production.env}"
TARBALL="${TARBALL:-/tmp/x-computer-deploy.tar.gz}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "缺少 $ENV_FILE，无法启动生产环境"
  exit 1
fi
if [[ ! -f "$TARBALL" ]]; then
  echo "缺少部署包 $TARBALL"
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

# 若生产环境未配置服务器凭证加密密钥，自动生成并持久化到 ENV_FILE，避免动态添加服务器时报错
if [[ -z "${SERVER_CREDENTIALS_KEY:-}" && -z "${SESSION_SECRET:-}" && -z "${AUTH_SESSION_SECRET:-}" ]]; then
  NEW_CRED_KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
  printf '\nSERVER_CREDENTIALS_KEY=%s\n' "$NEW_CRED_KEY" >> "$ENV_FILE"
  export SERVER_CREDENTIALS_KEY="$NEW_CRED_KEY"
  echo ">>> 已自动生成并持久化 SERVER_CREDENTIALS_KEY 到 $ENV_FILE"
fi

PARENT="$(dirname "$DEPLOY_PATH")"
BASE="$(basename "$DEPLOY_PATH")"
mkdir -p "$PARENT"
cd "$PARENT"

BACKUP="${BASE}.backup-$(date +%Y%m%d-%H%M%S)"
if [[ -d "$BASE" ]]; then
  echo ">>> 备份当前版本到 $BACKUP"
  mv "$BASE" "$BACKUP"
fi

mkdir -p "$BASE"
tar -xzf "$TARBALL" -C "$BASE"
rm -f "$TARBALL"

if [[ -d "$PARENT/$BACKUP" ]]; then
  echo ">>> 恢复持久化数据"
  for rel in server/.x-config.json users x-computer.db; do
    if [[ -e "$PARENT/$BACKUP/$rel" ]]; then
      mkdir -p "$(dirname "$DEPLOY_PATH/$rel")"
      cp -a "$PARENT/$BACKUP/$rel" "$DEPLOY_PATH/$rel"
      echo "  - $rel"
    fi
  done
fi

cd "$DEPLOY_PATH"
if [[ ! -f server/.x-config.json && -f scripts/production.x-config.json ]]; then
  cp scripts/production.x-config.json server/.x-config.json
  echo ">>> 已写入默认生产配置 server/.x-config.json"
fi

if [[ ! -f server/dist/server/src/index.js ]]; then
  echo "构建产物不存在: server/dist/server/src/index.js"
  exit 1
fi
if [[ ! -f workflow-engine/dist/index.js ]]; then
  echo "构建产物不存在: workflow-engine/dist/index.js"
  exit 1
fi

if [[ -d "$PARENT/$BACKUP/node_modules" ]]; then
  echo ">>> 复用上一版本 node_modules"
  cp -a "$PARENT/$BACKUP/node_modules" .
fi

echo ">>> 安装依赖"
npm install --omit=dev
if [[ -d node_modules/better-sqlite3 ]]; then
  npm rebuild better-sqlite3 --build-from-source || echo ">>> 警告: better-sqlite3 编译失败"
fi
if [[ -d node_modules/dockerode && ! -e server/node_modules/dockerode ]]; then
  mkdir -p server/node_modules
  ln -sf ../../node_modules/dockerode server/node_modules/dockerode
fi

if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2
fi

if [[ -f docker/sandbox.Dockerfile ]] && command -v docker >/dev/null 2>&1; then
  if ! docker image inspect x-computer-sandbox:latest >/dev/null 2>&1; then
    echo ">>> 构建沙箱镜像 x-computer-sandbox:latest"
    docker build --network=host --build-arg ALPINE_MIRROR=mirrors.aliyun.com -f docker/sandbox.Dockerfile -t x-computer-sandbox:latest .
  fi
fi

APP_PORT="${PORT:-4100}"
WF_PORT="${WORKFLOW_ENGINE_PORT:-4101}"

pm2 delete x-computer >/dev/null 2>&1 || true
pm2 delete x-computer-workflow >/dev/null 2>&1 || true
sleep 1

port_busy() {
  ss -lnt | grep -q ":$1 "
}

if port_busy "$APP_PORT"; then
  echo "端口 $APP_PORT 仍被占用，拒绝启动以免误杀其他服务"
  ss -lptn | grep ":$APP_PORT " || true
  exit 1
fi
if port_busy "$WF_PORT"; then
  echo "端口 $WF_PORT 仍被占用，拒绝启动以免误杀其他服务"
  ss -lptn | grep ":$WF_PORT " || true
  exit 1
fi

echo ">>> 启动服务  API:$APP_PORT  workflow:$WF_PORT"
pm2 start server/dist/server/src/index.js --name x-computer --cwd "$DEPLOY_PATH"
pm2 start workflow-engine/dist/index.js --name x-computer-workflow --cwd "$DEPLOY_PATH"
pm2 save

cd "$PARENT"
ls -dt ${BASE}.backup-* 2>/dev/null | tail -n +6 | xargs -r rm -rf

echo ">>> 等待健康检查"
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null; then
    echo ">>> 健康检查通过"
    pm2 status
    exit 0
  fi
  sleep 2
done

echo ">>> 健康检查失败"
pm2 logs x-computer --lines 60 --nostream || true
exit 1
