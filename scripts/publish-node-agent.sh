#!/usr/bin/env bash
# Builds the node binaries and publishes them (with sha256 and the install script) to the X site's downloads/ folder.
#   scripts/publish-node-agent.sh [user@host] [site-downloads-dir]
set -euo pipefail
HOST="${1:-root@64.44.115.237}"
DEST="${2:-/opt/1panel/apps/openresty/openresty/www/sites/x.itoolcloud.cn/downloads}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/build-node-agent.sh"
cd "$ROOT/node-agent/dist"
for f in x-node-*; do [ -f "$f" ] && shasum -a 256 "$f" | sed "s# .*/# #" > "$f.sha256"; done
ssh "$HOST" "mkdir -p '$DEST'"
scp x-node-* "$ROOT/scripts/x-node-install.sh" "$HOST:$DEST/"
ssh "$HOST" "chmod 644 '$DEST'/*"
echo "published to https://x.itoolcloud.cn/downloads/ :"; ls -1 x-node-*
