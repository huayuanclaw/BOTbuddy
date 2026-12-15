#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-dashboard-today-count.sh — 变异测试：verify-dashboard-today-count.js 必须全部拦截
#
# 覆盖 15 个变异（仪表盘「今日消息/命令」口径修复，2026-10-20）：
#   M1  _incDash 跨日 seed 丢 statsDate（跨日后读取端永远判 not fresh）
#   M2  _incDash 跨日分支恒假（回到「无条件 inc 到旧值」= 原 bug）
#   M3  markOnline patch 丢 statsDate（快照不再带日期，读侧无从校验）
#   M4  markOnline 跨日判定退回只看 ts（statsDate 权威性丢失）
#   M5  _todayCountsOf 的 fresh 恒 true（取消日期校验 = 陈旧数字照样冒充今日）
#   M6  overview 改回直读 stats.todayMessages（陈旧数字的源头复活）
#   M7  overview 不解析日志行（不再与明细同源）
#   M8  日报改回直读 stats.todayMessages（陈旧数字发进群）
#   M9  前端不派生 todaySrc（来源标注断链）
#   M10 wxml 标注条件改成永不成立（降级时用户看不到「估算」）
#   M11 wxss 删 .viz-src 定义（wxml 用了却没有样式）
#   M12 跨日只清一个计数器（另一个继续带昨天的值）
#   M13 result 丢 todayTruncated（截断时不给提示）
#   M14 webhook 日期键时区推导改错（非东八区运行时日期算错）
#   M15 _todayCountsOf 非 fresh 不归零（= 原 bug 换个位置复发）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-dashboard-today-count.js"
API="cloudfunctions/qq-bot-api/index.js"
WEBHOOK="cloudfunctions/qq-bot-webhook/index.js"
MP_JS="miniprogram/pages/dashboard/dashboard.js"
MP_WXML="miniprogram/pages/dashboard/dashboard.wxml"
MP_WXSS="miniprogram/pages/dashboard/dashboard.wxss"
BAK="/tmp/mdtc-bak"

PASS=0; FAIL=0; TOTAL=0

# mutate：变异后要求 proof 出现（证明改到了目标位置），且守卫必须 FAIL
mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "$BAK"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "$BAK" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "$BAK" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "$BAK" "$file"; PASS=$((PASS+1))
  fi
}

# mutateGone：变异后要求 gone 消失（证明删到了目标位置），且守卫必须 FAIL
mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "$BAK"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "$BAK" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "$BAK" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "$BAK" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-dashboard-today-count：15 个变异 ═══"

# ── webhook 写侧 ──
# M1：跨日 seed 丢 statsDate（seed 三件套只剩两件）
mutate "M1 _incDash 跨日 seed 丢 statsDate" "$WEBHOOK" \
  "sed -i \"s/const seed = { todayMessages: 0, todayCommands: 0, statsDate: todayKey }/const seed = { todayMessages: 0, todayCommands: 0 }/\" \"$WEBHOOK\"" \
  "const seed = { todayMessages: 0, todayCommands: 0 }"

# M2：跨日分支恒假 ⇒ 回到「无条件 inc 到旧值」，正是原始 bug 的形态
mutate "M2 _incDash 跨日自愈分支恒假（回到旧 bug）" "$WEBHOOK" \
  "sed -i \"s/if (String(doc.statsDate || '') !== todayKey) {/if (false) {/\" \"$WEBHOOK\"" \
  "if (false) {"

# M3：markOnline 的 patch 丢 statsDate（注释是这行的唯一标记，连行一起删）
mutateGone "M3 markOnline patch 丢 statsDate" "$WEBHOOK" \
  "sed -i \"/计数归属日期（读侧据此校验/d\" \"$WEBHOOK\"" \
  "statsDate: todayKey          // 计数归属日期"

# M4：跨日判定退回只看 ts（statsDate 失去权威性）
mutate "M4 markOnline 跨日判定退回只看 ts" "$WEBHOOK" \
  "sed -i \"s/const needsReset = !!prev && (prevKey ? prevKey !== todayKey : (lastDay >= 0 && lastDay < today0))/const needsReset = lastDay >= 0 \\&\\& lastDay < today0/\" \"$WEBHOOK\"" \
  "const needsReset = lastDay >= 0 && lastDay < today0"

# M12：跨日只清一个计数器（todayCommands 继续带昨天的值）
mutate "M12 跨日只清一个计数器" "$WEBHOOK" \
  "sed -i \"s/const seed = { todayMessages: 0, todayCommands: 0, statsDate: todayKey }/const seed = { todayMessages: 0, statsDate: todayKey }/\" \"$WEBHOOK\"" \
  "const seed = { todayMessages: 0, statsDate: todayKey }"

# M14：日期键时区推导改错（东移 0 分钟 ⇒ 非东八区运行时日期偏差）
mutate "M14 webhook 日期键时区推导改错" "$WEBHOOK" \
  "sed -i \"s/const shiftMin = 8 \\* 60 - (-d.getTimezoneOffset())/const shiftMin = 0/\" \"$WEBHOOK\"" \
  "const shiftMin = 0"

# ── api 读侧 ──
# M5：fresh 恒 true ⇒ 日期校验形同虚设
mutate "M5 _todayCountsOf 的 fresh 恒 true（取消日期校验）" "$API" \
  "sed -i \"s/const fresh = dateStr === key/const fresh = true/\" \"$API\"" \
  "const fresh = true"

# M6：overview 改回直读快照（只改第一处 = sysMetrics 分支）
mutate "M6 overview 改回直读 stats.todayMessages" "$API" \
  "sed -i \"0,/todayMessages: todayCounts\\\\.msgs,/s//todayMessages: stats.todayMessages || 0,/\" \"$API\"" \
  "todayMessages: stats.todayMessages || 0"

# M7：overview 不再解析日志行（第一次出现即 overview 内那处）
mutate "M7 overview 不解析日志行（与明细脱钩）" "$API" \
  "sed -i \"0,/const p = _parseMsgLogLine(r\\\\.msg)/s//const p = null/\" \"$API\"" \
  "const p = null"

# M8：日报改回直读快照
mutate "M8 日报改回直读 stats.todayMessages" "$API" \
  "sed -i \"s/const _tc = _todayCountsOf(stats)/const _tc = { msgs: Number(stats.todayMessages || 0), cmds: Number(stats.todayCommands || 0) }/\" \"$API\"" \
  "const _tc = { msgs: Number"

# M13：result 丢 todayTruncated
mutate "M13 result 丢 todayTruncated" "$API" \
  "sed -i \"s/todayTruncated: todayCounts.truncated/todayTruncatedX: 1/\" \"$API\"" \
  "todayTruncatedX: 1"

# M15：非 fresh 不归零（原 bug 换到 _todayCountsOf 里复发）
mutate "M15 _todayCountsOf 非 fresh 不归零" "$API" \
  "sed -i \"s/msgs: fresh ? (Number(stats.todayMessages) || 0) : 0,/msgs: Number(stats.todayMessages) || 0,/\" \"$API\"" \
  "msgs: Number(stats.todayMessages) || 0,"

# ── 前端 ──
# M9：不派生 todaySrc
mutate "M9 前端不派生 todaySrc" "$MP_JS" \
  "sed -i \"s/todaySrc: (d \\&\\& d.todaySource) || 'logs',/todaySrcX: 1,/\" \"$MP_JS\"" \
  "todaySrcX: 1"

# M10：标注条件改成永不成立（两处一并失效）
mutate "M10 wxml 标注条件永不成立" "$MP_WXML" \
  "sed -i \"s/viz.todaySrc!=='logs'/viz.todaySrc==='never'/g\" \"$MP_WXML\"" \
  "viz.todaySrc==='never'"

# M11：wxss 删 .viz-src 定义
mutateGone "M11 wxss 删 .viz-src 定义" "$MP_WXSS" \
  "sed -i \"s/^\\\\.viz-src {/.__vsx {/\" \"$MP_WXSS\"" \
  "^.viz-src {"

echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "✅ mutate-dashboard-today-count: $PASS/$TOTAL 全拦截"
else
  echo "❌ mutate-dashboard-today-count: $PASS/$TOTAL 拦截，$FAIL 个异常"
fi
exit $([ "$FAIL" -eq 0 ] && echo 0 || echo 1)
