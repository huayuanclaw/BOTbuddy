#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-appjson-pages-exist.sh — 变异测试：verify-appjson-pages-exist.js 必须全部拦截
#
# 覆盖 7 个变异：
#   M1 主包注册不存在的页（pages/draw/draw 回潮）
#   M2 主包现有页路径改错（services → svc）
#   M3 分包页路径改错（huahua user/tasks/tasks/tasks → ...X）
#   M4 preloadRule 引用不存在分包（tasks → tasksX）
#   M5 主包注册已删死目录（pages/silence/silence）
#   M6 garden 子包把已删 tasks 页加回注册
#   M7 摘掉活 fortune 页注册（自证项必须挂——证明自证不是摆设）
#
# 注意：app.json 是 JSON，全部用 sed 行级变异；每个变异后 cp 还原。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-appjson-pages-exist.js"
APPJSON="miniprogram/app.json"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" cmd="$2" proof="$3"
  TOTAL=$((TOTAL+1))
  cp "$APPJSON" "/tmp/map-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$APPJSON"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/map-bak" "$APPJSON"; FAIL=$((FAIL+1)); return
  fi
  # JSON 合法性快检：变异后 app.json 必须仍可解析（否则是变异脚本自身制造了编译错，不是守卫的功劳）
  if ! "$NODE" -e "JSON.parse(require('fs').readFileSync('$APPJSON','utf8'))" 2>/dev/null; then
    echo "  [MUT-ERR] $name：变异后 app.json 不再是合法 JSON（变异命令本身有问题）"
    cp "/tmp/map-bak" "$APPJSON"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/map-bak" "$APPJSON"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/map-bak" "$APPJSON"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-appjson-pages-exist：7 个变异 ═══"

mutate "M1 主包注册不存在的页（draw 回潮）" \
  "sed -i '3a\\    \"pages/draw/draw\",' \"$APPJSON\"" \
  "pages/draw/draw"

mutate "M2 主包现有页路径改错（services→svc）" \
  "sed -i 's|\"pages/services/services\"|\"pages/services/svc\"|' \"$APPJSON\"" \
  "pages/services/svc"

mutate "M3 分包页路径改错（huahua tasksX）" \
  "sed -i 's|\"user/tasks/tasks/tasks\"|\"user/tasks/tasks/tasksX\"|' \"$APPJSON\"" \
  "user/tasks/tasks/tasksX"

mutate "M4 preloadRule 引用不存在分包（tasksX）" \
  "sed -i 's|\"tasks\", \"subscribe\"|\"tasksX\", \"subscribe\"|' \"$APPJSON\"" \
  "tasksX"

mutate "M5 主包注册已删死目录（silence 回潮）" \
  "sed -i '3a\\    \"pages/silence/silence\",' \"$APPJSON\"" \
  "pages/silence/silence"

mutate "M6 garden 子包加回已删 tasks 页" \
  "sed -i 's|        \"garden\",|        \"garden\",\\n        \"tasks\",|' \"$APPJSON\"" ""

mutate "M7 摘掉活 fortune 页注册（自证项必须挂）" \
  "sed -i '/\"fortune\\/index\\/index\",/d' \"$APPJSON\"" ""

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"

# 收尾自证：还原后守卫必须重新 PASS
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "  [OK] 还原后守卫复跑 PASS（备份/恢复机制完好）"
else
  echo "  [LEAK] 还原后守卫仍未 PASS——还原机制有问题！"
  FAIL=$((FAIL+1))
fi

if [ "$FAIL" -eq 0 ]; then echo "✅ mutate-appjson-pages-exist: ALL INTERCEPTED"; exit 0; else echo "❌ mutate-appjson-pages-exist: $FAIL 项失败"; exit 1; fi
