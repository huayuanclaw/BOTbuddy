#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-dashboard-hud-layout.sh — 变异测试：verify-dashboard-hud-status.js 的 F 组必须全部拦截
#
# 故障（2026-10-20 真机截图）：仪表盘 HUD 卡片「运行正常 / 机器人状态·活跃」
# 被右侧三个 chip 挤成一列竖排单字。
# 根因：app.wxss 的 .hud 是 flex+wrap 单行布局，.hud-left 只有 flex:1 + min-width:0
# ⇒ 文字块被压缩到 ~90rpx，中文逐字换行。
# 修法：dashboard.wxss 页面级覆盖为 column 上下两段（不动 app.wxss 全局，
# 因为 .hud-left/.hud-title 被 garden 子包同名复用）。
#
# 覆盖 6 个变异：
#   M1  .hud 改回 row（chips 重新和文字抢同一行）
#   M2  .hud-left 宽度压到 90rpx（模拟被挤压，竖排单字原状）
#   M3  .hud-chips 不占整行（column 下宽度随内容）
#   M4  删除 word-break / overflow-wrap（长文案无断词兜底）
#   M5  .hud-left 改回 flex:1（原始 bug 形态）
#   M6  .hud 叠加 flex-wrap:wrap（单行语义回潮）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# 文本替换用 python（含换行的精确匹配，sed 处理多行 CSS 太脆）。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-dashboard-hud-status.js"
WXSS="miniprogram/pages/dashboard/dashboard.wxss"
BAK="/tmp/mdhud-bak.wxss"

PASS=0; FAIL=0; TOTAL=0

# mutate：用 python 做精确替换（old 必须存在且替换后确有变化），守卫必须 FAIL
mutate() {
  local name="$1" old="$2" new="$3"
  TOTAL=$((TOTAL+1))
  cp "$WXSS" "$BAK"
  python - "$WXSS" "$old" "$new" <<'PY'
import sys
p, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
with open(p, 'r', encoding='utf-8', newline='') as f:
    s = f.read()
if old not in s:
    sys.exit(2)          # 目标串未命中：变异未生效
s2 = s.replace(old, new, 1)
if s2 == s:
    sys.exit(3)          # 替换无变化
with open(p, 'w', encoding='utf-8', newline='') as f:
    f.write(s2)
PY
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "  [MUT-ERR] $name：变异未生效（python rc=$rc）"
    cp "$BAK" "$WXSS"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK]    $name：守卫未拦截（假绿！）"
    cp "$BAK" "$WXSS"; FAIL=$((FAIL+1))
  else
    echo "  [OK]      $name：已拦截"
    cp "$BAK" "$WXSS"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-dashboard-hud-layout：6 个变异 ═══"

# M1：HUD 改回 row ⇒ chips 重新与文字抢同一行
mutate "M1 .hud 改回 flex-direction:row" \
'.hud {
  flex-direction: column;
  align-items: stretch;' \
'.hud {
  flex-direction: row;
  align-items: stretch;'

# M2：左侧文字块宽度压到 90rpx ⇒ 竖排单字原状
mutate "M2 .hud-left 宽度压到 90rpx（竖排原状）" \
'.hud-left {
  flex: none;
  width: 100%;
  min-width: 0;
}' \
'.hud-left {
  flex: none;
  width: 90rpx;
  min-width: 0;
}'

# M3：chips 不占整行
mutate "M3 .hud-chips 不占整行（width:90rpx）" \
'.hud-chips {
  flex: none;
  width: 100%;
}' \
'.hud-chips {
  flex: none;
  width: 90rpx;
}'

# M4：删除断词兜底（两行都删）
mutate "M4 删除 word-break/overflow-wrap 断词兜底" \
'.hud-title,
.hud-sub {
  word-break: break-word;
  overflow-wrap: anywhere;
}' \
'.hud-title,
.hud-sub {
}'

# M5：.hud-left 改回 flex:1（原始 bug 形态）
mutate "M5 .hud-left 改回 flex:1（原始 bug）" \
'.hud-left {
  flex: none;
  width: 100%;' \
'.hud-left {
  flex: 1;
  width: 100%;'

# M6：.hud 叠加 flex-wrap:wrap（单行语义回潮）
mutate "M6 .hud 叠加 flex-wrap:wrap" \
'.hud {
  flex-direction: column;' \
'.hud {
  flex-wrap: wrap;
  flex-direction: column;'

echo "──────────────────────────────────────────────"
echo "共 $TOTAL 个变异：拦截 $PASS / 失败 $FAIL"
if [ "$FAIL" -ne 0 ]; then
  echo "❌ 存在未被拦截的变异，守卫不够强"
  exit 1
fi
echo "✅ mutate-dashboard-hud-layout: $PASS/$TOTAL 全拦截"
