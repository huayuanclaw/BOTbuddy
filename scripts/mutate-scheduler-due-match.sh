#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 变异测试：verify-scheduler-due-match.js（2026-10-23）
# 把「到点判定」逐项改坏，守卫必须变红。全捕获 = 守卫有牙齿。
#
# 🚨 三条铁律（MEMORY.md ①）：
#   ①必须 `trap cleanup EXIT INT TERM`：脚本被 SIGTERM 杀掉时会留下变异态源码，
#     而守卫早已跑过 ⇒ 没人发现源码已脏（本轮差点把变异态部署上线）。
#   ②替换用 node，不用 python：本环境 `python` 可能落到 Windows Store stub 挂起。
#   ③临时文件用项目内相对路径：node 里 `/tmp/x` 会被解析成 `E:\tmp\x`。
#
# 运行：bash scripts/mutate-scheduler-due-match.sh
# ─────────────────────────────────────────────────────────────
set -uo pipefail
cd "$(dirname "$0")/.."

export CUR_FILE="cloudfunctions/qq-bot-scheduler/index.js"
BAK=".msdm-old.txt"
GUARD="scripts/verify-scheduler-due-match.js"
CAUGHT=0
TOTAL=0

cleanup() {
  if [ -f "$BAK" ]; then
    cp "$BAK" "$CUR_FILE"
    rm -f "$BAK"
    echo ""
    echo "[cleanup] 已从 $BAK 还原源码（覆盖 EXIT / INT / TERM 中断路径）"
  fi
}
trap cleanup EXIT INT TERM

cp "$CUR_FILE" "$BAK" || { echo "备份失败，中止"; exit 1; }

baseline=$(node "$GUARD" >/dev/null 2>&1; echo $?)
if [ "$baseline" != "0" ]; then
  echo "基线不是绿的（守卫退出码 $baseline）⇒ 先修守卫，别急着做变异"
  exit 1
fi
echo "基线绿 ✓  开始变异"
echo ""

mutate_and_check() {
  local label="$1"; local from="$2"; local to="$3"
  TOTAL=$((TOTAL + 1))
  cp "$BAK" "$CUR_FILE" || { echo "  ⊘ $label  还原失败"; return; }
  local rep
  rep=$(FROM="$from" TO="$to" node -e '
    const fs = require("fs")
    const f = process.env.CUR_FILE
    const from = process.env.FROM, to = process.env.TO
    const s = fs.readFileSync(f, "utf8")
    const n = s.split(from).length - 1
    if (n !== 1) { process.stdout.write("MISS:" + n); process.exit(0) }
    fs.writeFileSync(f, s.split(from).join(to))
    process.stdout.write("OK")
  ' 2>&1)
  if [ "$rep" != "OK" ]; then
    echo "  ⊘ $label  ← 替换没落到文件上（$rep），变异无效，不计入捕获"
    return
  fi
  # 变异后必须语法可解析，否则红的是语法错误而不是断言
  if ! node --check "$CUR_FILE" >/dev/null 2>&1; then
    echo "  ⊘ $label  ← 变异后语法错误（变异写坏了，不是守卫的功劳）"
    cp "$BAK" "$CUR_FILE"
    return
  fi
  local out rc
  out=$(node "$GUARD" 2>&1); rc=$?
  if [ $rc -eq 0 ]; then
    echo "  ❌ $label  ← 变异后守卫仍然全绿，说明这条断言没咬住"
  else
    CAUGHT=$((CAUGHT + 1))
    echo "  ✅ $label  ← 已捕获：$(echo "$out" | grep '❌' | head -2 | sed 's/^ *//' | tr '\n' ' | ')"
  fi
  cp "$BAK" "$CUR_FILE"
}

echo "M1  到点判定退回「精确等于当前分钟」"
mutate_and_check "M1 精确分钟（lateToday === 0）" \
  'lateToday >= 0 && lateToday <= TASK_GRACE_MIN' \
  'lateToday === 0'

echo "M2  容差上界被放大成无限（停摆恢复后补发几小时前的问候）"
mutate_and_check "M2 无限容差" \
  'lateToday <= TASK_GRACE_MIN' \
  'lateToday <= 99999999'

echo "M3  去掉跨零点补发（23:58 这类任务永远不发）"
mutate_and_check "M3 去掉 duePrev 分支" \
  'else if (latePrev >= 0 && latePrev <= TASK_GRACE_MIN) dueAt = duePrev' \
  'else if (false) dueAt = duePrev'

echo "M4  漏发不留痕（missed 退化成 waiting）"
mutate_and_check "M4 超容差记为 waiting" \
  "lateToday > TASK_GRACE_MIN ? 'missed' : 'waiting'" \
  "lateToday > TASK_GRACE_MIN ? 'waiting' : 'waiting'"

echo "M5  去重键退回「当前分钟」（08:00 发过之后 08:05 又发）"
mutate_and_check "M5 去重键用当前分钟" \
  "runKey: _ymdOf(dueAt) + ' ' + tHour + ':' + tMin," \
  "runKey: _ymdOf(now) + ' ' + now.getHours() + ':' + now.getMinutes(),"

echo "M6  星期判定用「今天」而不是「计划时刻那天」"
mutate_and_check "M6 星期判定用 now" \
  'wds.indexOf(dueAt.getDay() || 7)' \
  'wds.indexOf(now.getDay() || 7)'

echo "M7  容差小于触发器间隔（5 分钟一格的边缘仍然漏）"
mutate_and_check "M7 容差 30→4" \
  'const TASK_GRACE_MIN = 30' \
  'const TASK_GRACE_MIN = 4'

echo "M8  写库的 lastRunKey 退化成日期（同日任意时刻都算发过）"
mutate_and_check "M8 lastRunKey 写 _ymdOf(now)" \
  'lastRunKey: runKey,' \
  'lastRunKey: _ymdOf(now),'

echo "M9  返回里不再带 missed 明细（只剩一个数字）"
mutate_and_check "M9 返回去掉 missed" \
  'return { fired, skipped: skipped.length, missed }' \
  'return { fired, skipped: skipped.length }'

echo "M10 超容差时不再记 missed（静默丢弃）"
mutate_and_check "M10 missed.push 改 skipped" \
  "if (dsc.status === 'missed') missed.push({ id: t._id, plan: tHour + ':' + tMin, lateMin: dsc.lateMin })" \
  "if (dsc.status === 'missed') skipped.push(t._id)"

echo "M11 主循环不再调纯函数（自己内联一个恒 due）"
mutate_and_check "M11 不调 _taskDueOf" \
  'const dsc = _taskDueOf(t, now)' \
  "const dsc = { status: 'due', dueAt: now, runKey: _ymdOf(now) }"

cp "$BAK" "$CUR_FILE"
echo ""
echo "================ 变异捕获 $CAUGHT / $TOTAL ================"
node "$GUARD" >/dev/null 2>&1 && echo "还原后守卫复绿 ✓" || echo "🚨 还原后守卫不绿，源码可能已脏，请检查 $CUR_FILE"
[ "$CAUGHT" = "$TOTAL" ]
