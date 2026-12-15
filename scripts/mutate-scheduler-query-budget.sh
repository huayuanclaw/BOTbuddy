#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 变异测试：verify-scheduler-query-budget.js（2026-10-23）
# 把「每轮固定查询预算」的每一项防护逐条改坏，守卫必须变红。全捕获 = 守卫有牙齿。
#
# 🚨 三条铁律（MEMORY.md ①，都是真踩过的）：
#   ①必须 `trap cleanup EXIT INT TERM`：脚本被 SIGTERM 杀掉时会留下变异态源码，
#     而守卫早已跑过 ⇒ 没人发现源码已脏（曾差点把变异态部署上线）。
#   ②替换用 node，不用 python：本环境 `python` 可能落到 Windows Store stub 挂起。
#   ③临时文件用项目内相对路径：node 里 `/tmp/x` 会被解析成 `E:\tmp\x`。
#
# 运行：bash scripts/mutate-scheduler-query-budget.sh
# ─────────────────────────────────────────────────────────────
set -uo pipefail
cd "$(dirname "$0")/.."

export CUR_FILE="cloudfunctions/qq-bot-scheduler/index.js"
BAK=".msqb-old.txt"
GUARD="scripts/verify-scheduler-query-budget.js"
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

echo "M1  playing 自愈查询脱离 15 分钟闸门（回到每轮都查）"
mutate_and_check "M1 playing 闸门恒真" \
  '  if (_dueForSlowScan(3)) {' \
  '  if (true) {'

echo "M2  僵尸订单全表扫脱离 30 分钟闸门"
mutate_and_check "M2 sweep 闸门恒真" \
  '_dueForSlowScan(6)' \
  'true'

echo "M3  闸门恒放行（等于没闸门，一天 288 次全查）"
mutate_and_check "M3 闸门 return true" \
  '  return slot % n === 0' \
  '  return true'

echo "M4  闸门忽略注入时间（守卫喂的样本被无视 ⇒ 判定失真）"
mutate_and_check "M4 闸门忽略 now" \
  'const d = (now instanceof Date) ? now : new Date()' \
  'const d = new Date()'

echo "M5  闸门取模偏移（次数对但时刻错位，:05/:20/:35/:50）"
mutate_and_check "M5 取模偏移" \
  '  return slot % n === 0' \
  '  return slot % n === 1'

echo "M6  取消「一轮一次批量读」（退回每个 job 各读一次）"
mutate_and_check "M6 去掉批量读" \
  'const runKeys = force ? null : await _loadJobRunKeys(bot.appId, periodJobs)' \
  'const runKeys = null'

echo "M7  批量结果不被消费（等于没做优化，且白读一次）"
mutate_and_check "M7 批量结果不消费" \
  'if (runKeys && runKeys.has(name)) {' \
  'if (false) {'

echo "M8  批量读失败不兜底（读挂了就当「都没跑过」⇒ 整轮重复群发）"
mutate_and_check "M8 批量读失败返回空 Map" \
  '  } catch (e) { return null }
  if (!Array.isArray(rows) || !rows.length) return null' \
  '  } catch (e) { return new Map() }
  if (!Array.isArray(rows) || !rows.length) return new Map()'

echo "M9  认领重建表（回到每次都 createCollection）"
mutate_and_check "M9 认领直接 _ensureCol" \
  '_claimJobRun(botAppId, job, key) {
  await _ensureStateCol()' \
  '_claimJobRun(botAppId, job, key) {
  await _ensureCol(COL_STATE)'

echo "M10 建表标记永不置位（一次性的「一次」失效）"
mutate_and_check "M10 标记置 false" \
  '  _stateColEnsured = true' \
  '  _stateColEnsured = false'

echo "M11 写标记退化成批量签名（一次写多个 job ⇒ 超时整周期漏发）"
mutate_and_check "M11 _markJobRun 批量签名" \
  'function _markJobRun(botAppId, job, key)' \
  'function _markJobRun(botAppId, jobs, key)'

echo "M12 认领不再复用 _markJobRun（读写两处各写一份，改一处漏一处）"
mutate_and_check "M12 认领内联 set" \
  '  return await _markJobRun(botAppId, job, key)' \
  '  try { await db.collection(COL_STATE).doc(_stateDocId(botAppId, job)).set({ data: { lastRunKey: key } }); return true } catch (e) { return false }'

echo ""
echo "════ 变异捕获：$CAUGHT / $TOTAL ════"
if [ "$CAUGHT" -ne "$TOTAL" ]; then
  echo "有未捕获的变异 ⇒ 守卫存在盲区，请补断言"
  exit 1
fi
echo "全部捕获 ✓"
