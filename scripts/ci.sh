#!/usr/bin/env bash
# 本地跑与 CI 相同的检查：类型检查、单元测试、生产构建
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== 类型检查 ==" && npm run typecheck --silent
echo "== 单元测试 ==" && npm test --silent
echo "== 生产构建 ==" && npm run build --silent >/dev/null
echo "全部通过 ✓"
