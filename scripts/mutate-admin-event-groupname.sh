#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-admin-event-groupname.sh — 变异测试：verify-admin-event-groupname.js 必须全部拦截
#
# 覆盖 9 个变异（2026-10-22 后台「最近事件」只显示群 ID 片段 的修复）：
#   M1  后端删掉 known_groups 批量回查（回到「只有 ID 片段」）
#   M2  后端查到名字却不写回 groupName（前端仍拿不到）
#   M3  后端把 known_groups 查回的占位假名（「本群」）直接当名字
#   M4  后端实时查询去掉数量上限（3 群 → 全量，易拖到 25s 超时）
#   M5  evBotAppId 被移回 try 内（补名块取不到 appId ⇒ 用错机器人凭证）
#   M6  前端 _formatEvents 退回裸 groupName（丢掉群列表映射）
#   M7  前端重算无条件 setData（每切一次群 Tab 就重渲染事件列表）
#   M8  前端 loadGroupList 不再触发重算（群列表晚到 ⇒ 永远是 ID）
#   M9  前端 _groupNameMap 允许空名入映射（用空串顶掉 ID 兜底）
#
# 注意：qq-bot-api/index.js 是 CRLF，admin.js 是 LF。
#       备份/还原用 cp；替换用 node（归一化 LF 匹配、按原文件行尾写回）。
#       ⚠️ 不用 python：本环境 `python` 可能落到 Windows Store 的 stub（会挂起，实测 SIGTERM）。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-admin-event-groupname.js"
API="cloudfunctions/qq-bot-api/index.js"
AJS="miniprogram/pages/admin/admin.js"
BAK="/tmp/maeg-bak"

PASS=0; FAIL=0; TOTAL=0
CUR_FILE=""

# 中断保护：被 SIGTERM/超时杀掉时也把源码恢复原样。
# （实测踩过：python 版第一次跑到一半被 SIGTERM，M1 的变异留在了 index.js 里，
#   而当时守卫已经跑过 ⇒ 没人发现源码已脏，后续断言全在变异态上做。）
cleanup() {
  if [ -n "$CUR_FILE" ] && [ -f "$BAK" ]; then cp "$BAK" "$CUR_FILE" 2>/dev/null; fi
  rm -f .maeg-old.txt .maeg-new.txt
}
trap cleanup EXIT INT TERM

mutate() {
  local name="$1" file="$2" old="$3" new="$4"
  TOTAL=$((TOTAL+1))
  CUR_FILE="$file"
  cp "$file" "$BAK"
  printf '%s' "$old" > .maeg-old.txt
  printf '%s' "$new" > .maeg-new.txt
  "$NODE" -e '
const fs = require("fs")
const p = process.argv[1]
const old = fs.readFileSync(".maeg-old.txt", "utf8")
const nw = fs.readFileSync(".maeg-new.txt", "utf8")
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

echo "═══ mutate-admin-event-groupname：9 个变异 ═══"

# M1：删掉批量回查（最近事件回到「群 B39894…2F29」）
mutate "M1 删掉 known_groups 批量回查" \
"$API" \
"      const rawMap = await _groupNameBackfill(needGids).catch(function () { return new Map() })" \
"      const rawMap = new Map()"

# M2：查到名字但不写回
mutate "M2 查到名字不写回 groupName" \
"$API" \
"        if (nm) e.groupName = nm" \
"        if (nm) e.groupNameIgnored = nm"

# M3：占位假名直接当名字（known_groups.name 会被 webhook 落成「本群」）
mutate "M3 占位假名不过滤" \
"$API" \
"          if (v && !_isFakeGroupName(v, gid)) nameMap.set(gid, v)" \
"          if (v) nameMap.set(gid, v)"

# M4：实时查询去掉上限
mutate "M4 实时查询去掉 3 群上限" \
"$API" \
"        const probe = stillMissing.slice(0, 3)" \
"        const probe = stillMissing.slice(0)"

# M5：evBotAppId 移回 try 内（补名块作用域取不到）
mutate "M5 evBotAppId 移回 try 内" \
"$API" \
"    const evBotAppId = await _activeBotAppId(event).catch(function () { return '' })

    // 优先从 group_events 取，否则从 bot_logs 取
    let events = []
    try {" \
"    // 优先从 group_events 取，否则从 bot_logs 取
    let events = []
    try {
      const evBotAppId = await _activeBotAppId(event).catch(function () { return '' })"

# M6：前端退回裸 groupName
mutate "M6 _formatEvents 退回裸 groupName" \
"$AJS" \
"      const groupName = this._eventName(ev.groupName || mappedName, ev.groupId, '群')" \
"      const groupName = this._eventName(ev.groupName, ev.groupId, '群')"

# M7：重算无条件 setData
mutate "M7 重算不再判 changed" \
"$AJS" \
"    if (!changed) return
    this.setData({ recentEvents: this._formatEvents(raw) })" \
"    this.setData({ recentEvents: this._formatEvents(raw) })"

# M8：群列表到货不触发重算
mutate "M8 loadGroupList 不触发重算" \
"$AJS" \
"      // 「最近事件」的群名依赖这份列表（后端那次实时查询可能失败）⇒ 到货后按 groupId 重算一次
      this._refillEventGroupNames()" \
"      // 「最近事件」的群名依赖这份列表（后端那次实时查询可能失败）⇒ 到货后按 groupId 重算一次"

# M9：空名入映射（空串顶掉 ID 兜底）
mutate "M9 空名也写入映射" \
"$AJS" \
"      if (gid && nm) map[gid] = nm" \
"      if (gid) map[gid] = nm"

echo "──────────────────────────────────────────"
if [ "$FAIL" -eq 0 ]; then
  echo "✅ 变异测试：$PASS/$TOTAL 全部捕获"
  exit 0
else
  echo "❌ 变异测试：$FAIL/$TOTAL 未被捕获（守卫存在漏洞）"
  exit 1
fi
