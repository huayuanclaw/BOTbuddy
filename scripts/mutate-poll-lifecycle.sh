#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-poll-lifecycle.sh — 变异测试：verify-poll-lifecycle.js 必须全部拦截
#
# 覆盖 3 个变异（2026-10-23 CloudBase -501003 额度超限 的修复）：
#   M1  删掉 dashboard.js 的 onHide（回到「切走页面继续轮询」）
#   M2  onHide 留着但不真停表（改成空方法，守卫必须看穿）
#   M3  logs.js 的 onHide 改成只写注释不调 stop
#
# 说明：miniprogram 下多为 LF，用 node 做替换并做行尾自适应。
#       ⚠️ 不用 python（本机会落到 Windows Store stub 挂起）。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-poll-lifecycle.js"
DASH="miniprogram/pages/dashboard/dashboard.js"
IDX="miniprogram/pages/dashboard/index/index.js"
LOGS="miniprogram/pages/logs/logs.js"
BAK=".mapl-bak"
CUR_FILE=""

PASS=0; FAIL=0; TOTAL=0

cleanup() {
  if [ -n "$CUR_FILE" ] && [ -f "$BAK" ]; then cp "$BAK" "$CUR_FILE" 2>/dev/null; fi
  rm -f .mapl-old.txt .mapl-new.txt "$BAK"
}
trap cleanup EXIT INT TERM

mutate() {
  local name="$1" file="$2" old="$3" new="$4"
  TOTAL=$((TOTAL+1))
  CUR_FILE="$file"
  cp "$file" "$BAK"
  printf '%s' "$old" > .mapl-old.txt
  printf '%s' "$new" > .mapl-new.txt
  "$NODE" -e '
const fs = require("fs")
const p = process.argv[1]
const old = fs.readFileSync(".mapl-old.txt", "utf8")
const nw = fs.readFileSync(".mapl-new.txt", "utf8")
if (!old) { console.error("EMPTY OLD"); process.exit(4) }
const s = fs.readFileSync(p, "utf8")
const hasCrlf = s.indexOf("\r\n") >= 0
let w = hasCrlf ? s.split("\r\n").join("\n") : s
if (w.indexOf(old) < 0) { console.error("MISS"); process.exit(2) }
let out = w.split(old).join(nw)
if (out === w) { console.error("NOCHANGE"); process.exit(3) }
if (hasCrlf) out = out.split("\n").join("\r\n")
fs.writeFileSync(p, out)
' "$file"
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "  [MUT-ERR] $name：变异未生效（node rc=$rc）"
    cp "$BAK" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK]    $name：守卫未拦截（假绿！）"
    cp "$BAK" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]      $name：已拦截"
    cp "$BAK" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-poll-lifecycle：3 个变异 ═══"

# M1：删掉 onHide（回到「切走页面仍在轮询」）
mutate "M1 删掉 dashboard.js 的 onHide" \
"$DASH" \
"  // 页面退到后台：必须停表，否则后台持续烧配额
  onHide() {
    this._stopStatsTimer()
  },

" \
""

# M2：onHide 留着但空实现
mutate "M2 onHide 空实现（不真停表）" \
"$DASH" \
"  onHide() {
    this._stopStatsTimer()
  }," \
"  onHide() {
  },"

# M3：logs.js 的 onHide 只留注释
mutate "M3 logs.js onHide 不调 stop" \
"$LOGS" \
"  onHide() {
    this._stopLogTimer()
  }," \
"  onHide() {
    // 已停表
  },"

echo "──────────────────────────────────────────"
if [ "$FAIL" -eq 0 ]; then
  echo "✅ 变异测试：$PASS/$TOTAL 全部捕获"
  exit 0
else
  echo "❌ 变异测试：$FAIL/$TOTAL 未被捕获（守卫存在漏洞）"
  exit 1
fi
