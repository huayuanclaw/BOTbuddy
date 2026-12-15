#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-push-stats.sh — 变异测试：verify-push-stats.js 必须全部拦截
#
# 覆盖 12 个变异：
#   M1  云函数 autoCheck 成功 add 丢 status:'ok'（页面自动发送主路径）
#   M2  云函数 runScheduled 失败 add 丢 status:'fail'（失败侧又只剩内存）
#   M3  云函数 manual 失败 add 丢 error 字段（失败原因无从聚合）
#   M4  云函数 manual 成功 add 丢 status:'ok'
#   M5  loadLogs 样本量退回 10（统计样本不足）
#   M6  _mapLogRow 丢旧数据兼容（status 缺省不再归一 ok）
#   M7  _derivePushStats 成败判断反转（ok/fail 计数互换）
#   M8  成功率分母丢失（okCount 直接当百分比）
#   M9  失败原因截断失效（slice(0,5)→slice(0,0)，Top5 变空）
#  10  时段分布兜底键丢失（periodName 空的样本被丢弃）
#  11  wxml 统计卡删 wx:if（无记录时渲染空壳）
#  12  wxss .stats-grid 4 列改 5 列（半行孤钮）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-push-stats.js"
CF_JS="cloudfunctions/qq-bot-api/index.js"
DAILY_JS="miniprogram/pages/subscribe/daily/index.js"
DAILY_WXML="miniprogram/pages/subscribe/daily/index.wxml"
DAILY_WXSS="miniprogram/pages/subscribe/daily/index.wxss"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mps-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mps-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mps-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mps-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mps-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mps-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mps-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mps-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-push-stats：12 个变异 ═══"

# ── 云函数侧（成败双侧落库）──
mutateGone "M1 autoCheck 成功 add 丢 status:'ok'（页面自动发送主路径）" "$CF_JS" \
  "sed -i \"s/source: 'client', status: 'ok'/source: 'client'/\" \"$CF_JS\"" \
  "source: 'client', status: 'ok'"

mutateGone "M2 runScheduled 失败 add 丢 status:'fail'（失败侧又只剩内存）" "$CF_JS" \
  "sed -i \"s/trigger: 'schedule', status: 'fail'/trigger: 'schedule'/\" \"$CF_JS\"" \
  "trigger: 'schedule', status: 'fail'"

mutateGone "M3 manual 失败 add 丢 error 字段（失败原因无从聚合）" "$CF_JS" \
  "sed -i \"/error: (e && e.message ? e.message : String(e)),/d\" \"$CF_JS\"" \
  "error: (e && e.message ? e.message : String(e)),"

mutateGone "M4 manual 成功 add 丢 status:'ok'" "$CF_JS" \
  "sed -i \"s/trigger: 'manual', status: 'ok'/trigger: 'manual'/\" \"$CF_JS\"" \
  "trigger: 'manual', status: 'ok'"

# ── 前端 JS ──
mutate "M5 loadLogs 样本量退回 10（统计样本不足）" "$DAILY_JS" \
  "sed -i \"s/limit: 100/limit: 10/\" \"$DAILY_JS\"" \
  "limit: 10"

mutateGone "M6 _mapLogRow 丢旧数据兼容（status 缺省不再归一 ok）" "$DAILY_JS" \
  "sed -i \"s/const status = l.status || 'ok'/const status = l.status/\" \"$DAILY_JS\"" \
  "const status = l.status || 'ok'"

mutateGone "M7 _derivePushStats 成败判断反转（ok/fail 计数互换）" "$DAILY_JS" \
  "sed -i \"s/(l.status || 'ok') === 'fail'/(l.status || 'ok') !== 'fail'/\" \"$DAILY_JS\"" \
  "(l.status || 'ok') === 'fail'"

mutate "M8 成功率分母丢失（okCount 直接当百分比）" "$DAILY_JS" \
  "sed -i \"s/stats.okCount \\/ stats.total/stats.okCount/\" \"$DAILY_JS\"" \
  "stats.okCount) \\* 100"

mutate "M9 失败原因截断失效（Top5 变空）" "$DAILY_JS" \
  "sed -i \"s/\\.slice(0, 5)/.slice(0, 0)/\" \"$DAILY_JS\"" \
  ".slice(0, 0)"

mutateGone "M10 时段分布兜底键丢失（periodName 空的样本被丢弃）" "$DAILY_JS" \
  "sed -i \"s/l.periodName || l.periodKey || '未标记'/l.periodName || ''/\" \"$DAILY_JS\"" \
  "'未标记'"

# ── wxml / wxss ──
mutateGone "M11 wxml 统计卡删 wx:if（无记录时渲染空壳）" "$DAILY_WXML" \
  "sed -i 's| wx:if=\"{{pushStats.total > 0}}\"||' \"$DAILY_WXML\"" \
  'wx:if="{{pushStats.total > 0}}"'

mutate "M12 wxss .stats-grid 4 列改 5 列（半行孤钮）" "$DAILY_WXSS" \
  "sed -i '/^\\.stats-grid {/,/^}/s/repeat(4, 1fr)/repeat(5, 1fr)/' \"$DAILY_WXSS\"" \
  "repeat(5, 1fr)"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
