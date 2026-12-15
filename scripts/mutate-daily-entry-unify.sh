#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-daily-entry-unify.sh — 变异测试：verify-daily-entry-unify.js 必须全部拦截
#
# 覆盖 10 个变异：
#   M1  navigateToDaily 改回跳 tasks（历史不一致回归）
#   M2  删 navigateToDaily 函数（入口误删）
#   M3  group-menu「每日早报」path 改 tasks（第三处入口漂移）
#   M4  tasks 页 goDailyReport 改跳别处（第二处入口漂移）
#   M5  群目标也不带 groupId（丢上下文，进去要重选群）
#   M6  删 fail 兜底（静默失败）
#   M7  wxml 解绑 navigateToDaily（页面入口死掉）
#   M8  daily 页 onLoad 不再读 groupId（传参哑弹，C 组挂）
#   M9  app.json 摘 daily 注册（目标不可达）
#   M10 频道目标也带 groupId（传会被静默丢弃的参数 —— tasks 页的教训回归）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-daily-entry-unify.js"
SUB_JS="miniprogram/pages/subscribe/index/index.js"
SUB_WXML="miniprogram/pages/subscribe/index/index.wxml"
TASKS_JS="miniprogram/pages/tasks/tasks.js"
DAILY_JS="miniprogram/pages/subscribe/daily/index.js"
GMT="miniprogram/data/group-menu-tools.js"
APPJSON="miniprogram/app.json"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mdeu-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mdeu-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mdeu-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mdeu-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mdeu-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mdeu-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mdeu-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mdeu-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-daily-entry-unify：10 个变异 ═══"

mutate "M1 navigateToDaily 改回跳 tasks" "$SUB_JS" \
  "sed -i \"s|url: '/pages/subscribe/daily/index'|url: '/pages/tasks/tasks'|\" \"$SUB_JS\"" \
  "url: '/pages/tasks/tasks'"

mutateGone "M2 删 navigateToDaily 函数" "$SUB_JS" \
  "sed -i '/^  navigateToDaily() {/,/^  },/d' \"$SUB_JS\"" \
  "navigateToDaily() {"

mutate "M3 group-menu 早报 path 改 tasks" "$GMT" \
  "sed -i \"s|path: 'pages/subscribe/daily/index',|path: 'pages/tasks/tasks',|\" \"$GMT\"" \
  "path: 'pages/tasks/tasks',"

mutate "M4 tasks 页 goDailyReport 改跳别处" "$TASKS_JS" \
  "sed -i \"s|url: '/pages/subscribe/daily/index'|url: '/pages/subscribe/index/index'|\" \"$TASKS_JS\"" \
  "url: '/pages/subscribe/index/index'"

mutate "M5 群目标也不带 groupId" "$SUB_JS" \
  "sed -i \"s|url: '/pages/subscribe/daily/index' + (gid ? '?groupId=' + gid : '')|url: '/pages/subscribe/daily/index'|\" \"$SUB_JS\"" \
  "url: '/pages/subscribe/daily/index',"

mutateGone "M6 删 fail 兜底" "$SUB_JS" \
  "sed -i \"/打开每日早报失败/d\" \"$SUB_JS\"" \
  "打开每日早报失败"

mutate "M7 wxml 解绑 navigateToDaily" "$SUB_WXML" \
  "sed -i 's|bindtap=\"navigateToDaily\"|bindtap=\"navigateToDailyX\"|' \"$SUB_WXML\"" \
  'bindtap="navigateToDailyX"'

mutate "M8 daily 页 onLoad 不再读 groupId" "$DAILY_JS" \
  "sed -i 's/options\.groupId/options.groupIdX/' \"$DAILY_JS\"" \
  "options.groupIdX"

mutateGone "M9 app.json 摘 daily 注册（订阅分包内的 \"daily/index\" 行）" "$APPJSON" \
  "sed -i '\|\"daily/index\",|d' \"$APPJSON\"" \
  '"daily/index",'

mutate "M10 频道目标也带 groupId" "$SUB_JS" \
  "sed -i 's/tg.type === .group./tg.type === '\\''channel'\\''/' \"$SUB_JS\"" \
  "tg.type === 'channel'"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
