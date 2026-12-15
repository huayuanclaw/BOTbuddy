#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-no-dead-cols.sh — 变异测试：verify-no-dead-cols.js 必须全部拦截
#
# 覆盖 6 个变异：
#   M1  回潮 COL_LEAVE_PROMPT（api 侧退群提示重复副本）
#   M2  回潮 COL_GARDEN_STATE（webhook 侧花园状态）
#   M3  回潮 COL_AI_MOMENTS（AI 朋友圈）
#   M4  回潮 COL_AD_LOG（community_points_ad_log）
#   M5  api 新增一个死常量（COL_TEST_DEAD_ONLY，只定义不使用）
#   M6  webhook 新增一个死常量（COL_TEST_DEAD_WH）
#
# 注意：cloudfunctions 在 git 跟踪内但工作树有大量 WIP，不用 git 还原
#       ⇒ 每个变异用 cp 备份/恢复（与 miniprogram 侧守卫同款纪律）。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-no-dead-cols.js"
API_JS="cloudfunctions/qq-bot-api/index.js"
WEBHOOK_JS="cloudfunctions/qq-bot-webhook/index.js"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mnd-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mnd-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mnd-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mnd-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-no-dead-cols：6 个变异 ═══"

# 回潮类：把已删定义原样写回（插在文件头 COL_ 常量区之后，行注释说明不算定义）
mutate "M1 回潮 COL_LEAVE_PROMPT（api 侧重复副本）" "$API_JS" \
  "printf \"const COL_LEAVE_PROMPT = 'group_leave_prompts' // 回潮测试\n\" >> \"$API_JS\"" \
  "const COL_LEAVE_PROMPT = 'group_leave_prompts'"

mutate "M2 回潮 COL_GARDEN_STATE（webhook 侧花园状态）" "$WEBHOOK_JS" \
  "printf \"const COL_GARDEN_STATE = 'garden_state' // 回潮测试\n\" >> \"$WEBHOOK_JS\"" \
  "const COL_GARDEN_STATE = 'garden_state'"

mutate "M3 回潮 COL_AI_MOMENTS（AI 朋友圈）" "$API_JS" \
  "printf \"const COL_AI_MOMENTS = 'ai_moments' // 回潮测试\n\" >> \"$API_JS\"" \
  "const COL_AI_MOMENTS = 'ai_moments'"

mutate "M4 回潮 COL_AD_LOG（community_points_ad_log）" "$API_JS" \
  "printf \"const COL_AD_LOG = 'community_points_ad_log' // 回潮测试\n\" >> \"$API_JS\"" \
  "const COL_AD_LOG = 'community_points_ad_log'"

# 新增类：写一个全新的、只定义不使用的常量（B 组通用扫描必须抓到）
mutate "M5 api 新增死常量 COL_TEST_DEAD_ONLY（只定义不使用）" "$API_JS" \
  "printf \"const COL_TEST_DEAD_ONLY = 'test_dead_only' // 变异测试\n\" >> \"$API_JS\"" \
  "const COL_TEST_DEAD_ONLY = 'test_dead_only'"

mutate "M6 webhook 新增死常量 COL_TEST_DEAD_WH（只定义不使用）" "$WEBHOOK_JS" \
  "printf \"const COL_TEST_DEAD_WH = 'test_dead_wh' // 变异测试\n\" >> \"$WEBHOOK_JS\"" \
  "const COL_TEST_DEAD_WH = 'test_dead_wh'"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
