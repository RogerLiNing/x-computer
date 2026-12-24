#!/usr/bin/env bash
# 仓库 skills/ 已是内置技能的权威来源。本脚本只在参考目录存在时补齐缺失项，
# 默认不覆盖已有技能，避免 --force 丢掉 X-COMPUTER.md 等适配文件。
# 用法：./scripts/sync-builtin-skills.sh [--force]
#   --force: 覆盖已存在的 skill，并在覆盖后恢复适配说明

set -e
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
REF_SKILLS="$ROOT/projects-for-reference/skills/skills"
TARGET="$ROOT/skills"

FORCE=false
for arg in "$@"; do
  case $arg in
    --force) FORCE=true ;;
  esac
done

mkdir -p "$TARGET"

if [ ! -d "$REF_SKILLS" ]; then
  echo ">>> 参考目录不存在: $REF_SKILLS"
  echo "    继续使用仓库内已有 skills/"
  exit 0
fi

# 默认可从参考目录补齐的 Anthropic 技能；其余内置技能以仓库 skills/ 为准
DEFAULT_SKILLS="docx xlsx pptx pdf algorithmic-art frontend-design theme-factory skill-creator canvas-design doc-coauthoring internal-comms mcp-builder webapp-testing"

synced=0
skipped=0

for name in $DEFAULT_SKILLS; do
  src="$REF_SKILLS/$name"
  dest="$TARGET/$name"
  if [ ! -d "$src" ] || [ ! -f "$src/SKILL.md" ]; then
    echo "  跳过 $name（源缺失或非有效 skill）"
    skipped=$((skipped + 1))
    continue
  fi
  if [ -d "$dest" ] && [ "$FORCE" != "true" ]; then
    echo "  跳过 $name（已存在，用 --force 覆盖）"
    skipped=$((skipped + 1))
    continue
  fi
  sidecar=""
  if [ -f "$dest/X-COMPUTER.md" ]; then
    sidecar="$(mktemp)"
    cp "$dest/X-COMPUTER.md" "$sidecar"
  fi
  echo "  同步 $name -> skills/$name"
  rm -rf "$dest"
  cp -R "$src" "$dest"
  if [ -n "$sidecar" ]; then
    cp "$sidecar" "$dest/X-COMPUTER.md"
    rm -f "$sidecar"
    echo "  已恢复 skills/$name/X-COMPUTER.md"
  fi
  synced=$((synced + 1))
done

# skill-creator 的 X-Computer 适配说明（每次同步后恢复）
if [ -d "$TARGET/skill-creator" ] && [ -f "$ROOT/scripts/skill-creator-X-COMPUTER.md" ]; then
  cp "$ROOT/scripts/skill-creator-X-COMPUTER.md" "$TARGET/skill-creator/X-COMPUTER.md"
  echo "  已写入 skills/skill-creator/X-COMPUTER.md"
fi

echo ">>> 完成：同步 $synced 个，跳过 $skipped 个"
