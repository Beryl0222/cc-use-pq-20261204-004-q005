#!/usr/bin/env bash
# 夜间逆温多海拔层复核的一键入口：
#   1) 生成/校验示例输入（谷底冷、山腰暖、山顶无观测、半山跨分区）
#   2) 一次层证据分析（补站前后各一次）
#   3) 路线复核（transect --layers，含高度覆盖闸门、边界往返、待核判定）
#   4) 运行带断言的端到端验收
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ROOT"

TIME="2026-12-04T02:00:00Z"
EX="examples/inversion"
CLI="node dist/src/cli.js"

echo "== build =="
npm run build

echo "== regenerate example inputs =="
node "$EX/generate.mjs"
mkdir -p "$EX/out"

echo "== [输入] 层标记: $EX/layers.json ; 资料: dataset.json / dataset-added.json ; 路线: route.json =="

echo "== [一次分析] 补站前：哪些高度段有可靠证据 =="
$CLI layers --data "$EX/dataset.json" --layers "$EX/layers.json" --time "$TIME" \
  --profile "$EX/profile.json" --out "$EX/out/layers-before.json"

echo "== [一次分析] 补一个可靠站 W02 后 =="
$CLI layers --data "$EX/dataset-added.json" --layers "$EX/layers.json" --time "$TIME" \
  --profile "$EX/profile.json" --out "$EX/out/layers-after.json"

echo "== [路线复核] 补站前（单层可靠 -> 沿用默认参数；未知山顶不判降温） =="
$CLI transect --data "$EX/dataset.json" --profile "$EX/profile.json" --time "$TIME" \
  --route "$EX/route.json" --spacing 2 --gradient 0.1 --z 1 \
  --layers "$EX/layers.json" --out "$EX/out/route-before.json"

echo "== [路线复核] 补站后（暖层证据成立 -> 分层口径；半山转暖、山顶仍未知） =="
$CLI transect --data "$EX/dataset-added.json" --profile "$EX/profile.json" --time "$TIME" \
  --route "$EX/route.json" --spacing 2 --gradient 0.1 --z 1 \
  --layers "$EX/layers.json" --out "$EX/out/route-after.json"

echo "== [分区留出] 带层口径的 zone holdout（补站后） =="
$CLI validate --data "$EX/dataset-added.json" --profile "$EX/profile.json" --time "$TIME" \
  --mode zone --layers "$EX/layers.json" | node -e "
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);
console.log(JSON.stringify({kind:r.kind,complete:r.complete,zones:r.zones,holdoutLayers:r.holdoutLayers},null,2));});"

echo "== [断言验收] 原有支撑 / 未知高度 / 补站解释变化 / 待核 =="
node dist/tests/inversion-acceptance.js

echo "All inversion demo checks passed. Reports in $EX/out/"
