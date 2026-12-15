#!/usr/bin/env bash
# 变异测试：verify-qq-msg-chain.js（QQ 官方 v2 消息能力升级）
# ─────────────────────────────────────────────────────────────────────────────
# 为什么必须做：守卫全绿有两种可能 ——「代码真的对」和「断言根本抓不到东西」。
# 这两者在不看变异结果时长得一模一样。本项目历史上被假绿坑过 ≥3 次
# （切片 0 字符、剔注释剔过头、数调用次数把函数定义算进去）。
#
# 规矩（都是踩出来的，别删）：
#   ① `trap cleanup EXIT INT TERM`：被 SIGKILL 之外的中断都要还原源码，
#      否则会把**变异态**留在盘上直接部署（真实事故：用户看到假的「网络错误」）。
#   ② 开跑前若发现残留备份目录：先跑守卫 —— 绿 ⇒ 备份已陈旧，只删不回滚；
#      红 ⇒ 先复原。否则陈旧备份会把当天的新改动覆盖掉。
#   ③ 替换用 node（**不用 python**：Windows 会落到 Store stub 挂起）。
#   ④ 临时目录用项目内相对路径（node 里 `/tmp/x` 会被解析成 `E:\tmp\x`）。
#   ⑤ 变异必须自证「真落到文件上」：`split(from).length - 1` 必须 === 1。
#   ⑥ 变异后跑 `node --check`，否则红的是语法错误而不是断言。
#   ⑦ 跑完立刻再跑一次守卫，确认还原后仍然全绿。
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# 两个守卫一起跑：
#   ① verify-qq-msg-chain.js   —— 纯函数 vm 真跑 + 源码结构锁
#   ② verify-qq-msg-payload.js —— 打桩 https.request，抓真实出站 JSON
# 只要有一个变红就算「变异被抓到」。反过来，「两个都还绿」才是假绿。
GUARDS=(
  "$ROOT/scripts/verify-qq-msg-chain.js"
  "$ROOT/scripts/verify-qq-msg-payload.js"
)
BAKDIR="$ROOT/scripts/.mut-bak-qqmsg"

guards_green() {
  local g
  for g in "${GUARDS[@]}"; do
    node "$g" >/dev/null 2>&1 || return 1
  done
  return 0
}

QM="$ROOT/miniprogram/utils/qq-msg.js"
QQAPI="$ROOT/cloudfunctions/qq-bot-api/qq_api.js"
INDEX="$ROOT/cloudfunctions/qq-bot-api/index.js"
BCAST="$ROOT/miniprogram/pages/broadcast/index/index.js"
C2CXML="$ROOT/miniprogram/pages/c2c/c2c.wxml"

CAUGHT=0
MISSED=0
SKIP=0

# ── 备份：镜像目录结构，复原时不用猜原路径 ──
bk() {
  local f="$1" rel="${1#$ROOT/}"
  mkdir -p "$BAKDIR/$(dirname "$rel")"
  cp "$f" "$BAKDIR/$rel"
}
restore_all() {
  [ -d "$BAKDIR" ] || return 0
  local b rel
  while IFS= read -r b; do
    rel="${b#$BAKDIR/}"
    cp "$b" "$ROOT/$rel"
  done < <(find "$BAKDIR" -type f)
}
cleanup() {
  restore_all
  rm -rf "$BAKDIR"
}
trap cleanup EXIT INT TERM

# ── 残留备份自愈（②）──
if [ -d "$BAKDIR" ]; then
  echo "⚠️  发现残留备份目录（上次被 SIGKILL？）"
  if guards_green; then
    echo "   当前源码守卫全绿 ⇒ 备份已陈旧，只清备份、不回滚（回滚会覆盖今天的新改动）"
    rm -rf "$BAKDIR"
  else
    echo "   当前源码守卫报红 ⇒ 判定为变异态残留，先复原"
    restore_all
    rm -rf "$BAKDIR"
    if ! guards_green; then
      echo "❌ 复原后守卫仍然报红 —— 备份不是干净的基线，先人工确认再跑"
      exit 2
    fi
    echo "   复原后守卫全绿，继续"
  fi
fi

# ── 单点替换（③④⑤：行尾自适应 + 唯一命中自证）──
node_apply() {
  MUT_FILE="$1" MUT_FROM="$2" MUT_TO="$3" node -e '
    const fs = require("fs")
    const f = process.env.MUT_FILE
    const nl = s => s.replace(/\r\n/g, "\n")
    const src = fs.readFileSync(f, "utf8")
    const s = nl(src)
    const from = nl(process.env.MUT_FROM)
    const to = nl(process.env.MUT_TO)
    const n = s.split(from).length - 1
    if (n !== 1) { console.error("MISS(" + n + ") 命中 " + n + " 次，不唯一"); process.exit(3) }
    fs.writeFileSync(f, s.replace(from, to), "utf8")
    process.exit(0)
  '
}

# ── 一次变异：备份 → 改 → 语法 → 跑守卫 → 还原 ──
mut() {
  local label="$1" file="$2" from="$3" to="$4" syntax="$5"
  bk "$file"
  if ! node_apply "$file" "$from" "$to"; then
    echo "  ⚠️  $label  MISS（未命中/不唯一）→ 跳过，不算捕获"
    SKIP=$((SKIP + 1))
    restore_all
    return
  fi
  if [ "$syntax" = "js" ] && ! node --check "$file" >/dev/null 2>&1; then
    echo "  ⚠️  $label  变异后语法错误 → 跳过（否则红的是语法不是断言）"
    SKIP=$((SKIP + 1))
    restore_all
    return
  fi
  if guards_green; then
    echo "  ❌ $label  守卫仍全绿 ⇒ 这条断言抓不到变异"
    MISSED=$((MISSED + 1))
  else
    echo "  ✅ $label  被抓到"
    CAUGHT=$((CAUGHT + 1))
  fi
  restore_all
}

echo "════ 变异测试 · verify-qq-msg-chain.js + verify-qq-msg-payload.js ════"

# ── A 组：纯函数层口径 ──
mut "M1  @用户不再剔引号（标签会被截断）" "$QM" \
  "trim().replace(/[\"<>]/g, '')" \
  "trim()" js

mut "M2  cmd 的 text 不做 urlencode" "$QM" \
  "return encodeURIComponent(String(s == null ? '' : s))" \
  "return String(s == null ? '' : s)" js

mut "M3  群聊矩阵偷加上 msg_type=6" "$QM" \
  "group: [MSG_TYPE.TEXT, MSG_TYPE.MARKDOWN, MSG_TYPE.ARK, MSG_TYPE.MEDIA, MSG_TYPE.CARD]," \
  "group: [MSG_TYPE.TEXT, MSG_TYPE.MARKDOWN, MSG_TYPE.ARK, MSG_TYPE.INPUT_NOTIFY, MSG_TYPE.MEDIA, MSG_TYPE.CARD]," js

mut "M4  群里用文本消息 @某人不再拦" "$QM" \
  "if (ids.length && t !== MSG_TYPE.MARKDOWN) {" \
  "if (false && ids.length && t !== MSG_TYPE.MARKDOWN) {" js

mut "M5  群里用指令标签不再拦（错误码被抹掉）" "$QM" \
  "_err(40034106, 'cmds', '指令标签群里不支持" \
  "_err(0, 'cmds', '指令标签群里不支持" js

mut "M6  卡片标题上限 50 → 60" "$QM" \
  "CARD_LIMIT = { titleMin: 1, titleMax: 50," \
  "CARD_LIMIT = { titleMin: 1, titleMax: 60," js

mut "M7  卡片链接放行 http" "$QM" \
  "return /^https:\\/\\/\\S+\$/i.test(String(u || ''))" \
  "return /^https?:\\/\\/\\S+\$/i.test(String(u || ''))" js

mut "M8  图文卡片按 2 条计（省额度的口径被改坏）" "$QM" \
  "if (t === MSG_TYPE.CARD) return 1" \
  "if (t === MSG_TYPE.CARD) return 2" js

mut "M9  msg_seq 步进 2（去重规避失效）" "$QM" \
  "  return n + 1" \
  "  return n + 2" js

# ── B 组：后端封装两份实现 ──
# 注意 from 必须以换行开头：工厂那行是 4 空格缩进，而「2 空格 + if(...)」是它的**子串**，
# 不带换行会命中 2 次（MISS 不算捕获，等于这条断言没被验证过）。
# 也不能只把 `if (opts.card)` 改成 `if (false)` —— 那样 card 那两行文本还在，
# B2 只查「字符串在不在」，会假绿。要真删掉整个分支。
mut "M10 模块级 sendGroupMessage 丢掉卡片分支" "$QQAPI" \
  "
  if (opts.card) { payload.msg_type = 8; payload.card = opts.card }
  else if (opts.markdown) {" \
  "
  if (opts.markdown) {" js

mut "M11 工厂版把 is_wakeup 放进被动回复分支（与 msg_id 互斥被破坏）" "$QQAPI" \
  "      payload.client_msg_id = opts.clientMsgId || _uuid()
      // is_wakeup 与 msg_id / event_id 互斥：只有主动消息才能声明互动召回
      if (opts.isWakeup === true) payload.is_wakeup = true" \
  "      if (opts.isWakeup === true) payload.is_wakeup = true
      payload.client_msg_id = opts.clientMsgId || _uuid()" js

# ── C 组：后端 handler 的一条消息承诺 ──
mut "M12 卡片分支又补发一条文字（省额度落空）" "$INDEX" \
  "        await client.sendGroupMessage(openid, { card: cardPayload })
      } else {" \
  "        await client.sendGroupMessage(openid, { card: cardPayload })
        await client.sendGroupMessage(openid, { content: text })
      } else {" js

mut "M13 卡片分支改走富媒体（卡片能力被绕过）" "$INDEX" \
  "await client.sendGroupMessage(openid, { card: cardPayload })" \
  "await client.sendGroupMedia(openid, { fileType: 1, url: imageUrl })" js

mut "M14 @全体额度检查被绕过（第二次静默不生效）" "$INDEX" \
  "    atAllTargets = await _atAllUsedGroupsToday((u && u.userId) || '', appId || '', ids)" \
  "    atAllTargets = {}" js

# ── D 组：前端接线 ──
mut "M15 卡片模式仍把 imageUrl 传下去（卡片 + 富媒体双发）" "$BCAST" \
  "        payload.imageUrl = ''" \
  "        payload.imageUrl = imageUrl" js

mut "M16 _recalc 不再接收未合并的新值（字数/勾选数慢一拍）" "$BCAST" \
  "  _recalc(ov) {" \
  "  _recalc() {" js

mut "M17 本地预校验被短路（注定失败的请求照样发出去）" "$BCAST" \
  "    if (!v.ok) {" \
  "    if (false) {" js

mut "M18 单聊 picker 退回硬编码下标（第三种类型必然错位）" "$C2CXML" \
  'value="{{typeIndex}}"' \
  'value="{{form.msgType===\u0027markdown\u0027?1:0}}"' xml

# ── E 组：只有「抓真实 payload」的守卫才抓得到的两条 ──
# 这两条刻意避开所有源码字符串：改完源码断言照样命中，只有把出站 JSON 抓下来才看得见。
mut "M19 _genMsgSeq 返回 0（msg_seq 越界，源码断言看不出来）" "$QQAPI" \
  "  return ((tsPart + _msgSeqCounter) % 65535) + 1" \
  "  return 0" js

mut "M20 群聊卡片消息偷带上 content（源码命中、但真实 payload 违反官方 22006）" "$QQAPI" \
  "
  if (opts.card) { payload.msg_type = 8; payload.card = opts.card }" \
  "
  if (opts.card) { payload.msg_type = 8; payload.card = opts.card; payload.content = opts.content || 'x' }" js

echo "────────────────────────────────────────────"
echo "捕获 $CAUGHT / 未捕获 $MISSED / 跳过 $SKIP"

# ⑦ 还原后必须仍然全绿，否则等于把源码改坏了
if guards_green; then
  echo "✅ 还原后守卫仍然全绿"
else
  echo "❌ 还原后守卫报红 —— 源码状态不干净，先查 scripts/.mut-bak-qqmsg 残留"
  exit 3
fi

if [ "$MISSED" -gt 0 ]; then
  echo "❌ 有 $MISSED 条变异没被抓到 —— 对应断言是假绿，必须补"
  exit 1
fi
if [ "$CAUGHT" -eq 0 ]; then
  echo "❌ 一条都没捕获，脚本本身有问题"
  exit 1
fi
echo "✅ 全部变异均被捕获"
exit 0
