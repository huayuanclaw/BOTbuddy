#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-admin-bot-isolation.sh — 变异测试：verify-admin-bot-isolation.js 必须全部拦截
#
# 覆盖 8 个变异（2026-10-20 后台仪表盘「跨机器人串数据」修复）：
#   M1  dashboard_stats 去掉 where(_botAppId)（回到「取最近活跃那台机器人的快照」）
#   M2  c2c_history 去掉 where（回到全表 count，「私聊会话 1313」）
#   M3  totalMessages 改回写死的 0
#   M4  totalMessages 又用 dashboard_stats.messageCount 覆盖（无人写入的死字段）
#   M5  最近事件回退到「只按 type 过滤」全表取（混入别家机器人的群事件）
#   M6  bot_logs 兜底回退到裸查 level='ERROR'
#   M7  前端不再渲染 stats.scopeText（数据范围不可见）
#   M8  webhook 的 MSG_SEND 写入丢掉 botAppId（上游无归属 ⇒ 下游过滤必然空）
#
# 注意：qq-bot-api/index.js 与 qq-bot-webhook/index.js 都是 CRLF，admin.wxml 是 LF。
#       备份/还原用 cp；文本替换用 python（归一化 LF 匹配、按原文件行尾写回）。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-admin-bot-isolation.js"
API="cloudfunctions/qq-bot-api/index.js"
HOOK="cloudfunctions/qq-bot-webhook/index.js"
WXML="miniprogram/pages/admin/admin.wxml"
BAK="/tmp/mabi-bak"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" old="$3" new="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "$BAK"
  python - "$file" "$old" "$new" <<'PY'
import sys
p, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
with open(p, 'r', encoding='utf-8', newline='') as f:
    s = f.read()
# CRLF/LF 混排：归一化到 LF 做匹配，写回时按原文件行尾还原（wxml 是 LF，云函数是 CRLF）
has_crlf = '\r\n' in s
work = s.replace('\r\n', '\n')
if old not in work:
    sys.exit(2)
work2 = work.replace(old, new, 1)
if work2 == work:
    sys.exit(3)
out = work2.replace('\n', '\r\n') if has_crlf else work2
with open(p, 'w', encoding='utf-8', newline='') as f:
    f.write(out)
PY
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "  [MUT-ERR] $name：变异未生效（python rc=$rc）"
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

echo "═══ mutate-admin-bot-isolation：8 个变异 ═══"

# M1：dashboard_stats 回到「无过滤取最新」（串别家机器人的在线时长/消息数）
mutate "M1 dashboard_stats 去掉 _botAppId 过滤" \
"$API" \
"      db.collection(COL_DASHBOARD)
        .where({ _botAppId: statsAppId || '__no_bot__' })
        .orderBy('_updateTime', 'desc').limit(20).get().catch(e => ({ data: [] }))," \
"      db.collection(COL_DASHBOARD)
        .orderBy('_updateTime', 'desc').limit(20).get().catch(e => ({ data: [] })),"

# M2：c2c_history 回到全表 count（「私聊会话 1313」）
mutate "M2 c2c_history 去掉 bot 过滤" \
"$API" \
"      db.collection(COL_C2C_HISTORY).where(_botMatchWhere(statsAppId)).count().catch(e => ({ total: 0 }))," \
"      db.collection(COL_C2C_HISTORY).count().catch(e => ({ total: 0 })),"

# M3：消息总数改回写死 0（死卡片）
mutate "M3 totalMessages 改回写死 0" \
"$API" \
"      totalMessages: (msgRes.value && msgRes.value.total ? msgRes.value.total : 0) +
        (c2cRes.value && c2cRes.value.total ? c2cRes.value.total : 0)," \
"      totalMessages: 0,"

# M4：消息总数又被「无人写入」的 dashboard 字段覆盖
mutate "M4 totalMessages 被 messageCount 覆盖" \
"$API" \
"    if (d) {
      // 注：原此处" \
"    if (d) {
      stats.totalMessages = (d.messageCount || 0) + (d.groupMessageCount || 0) + (d.c2cMessageCount || 0)
      // 注：原此处"

# M5：最近事件回退到「只按 type 过滤」全表取
mutate "M5 最近事件回退为只按 type 过滤" \
"$API" \
"      const evWhere = _botMatchWhere(evBotAppId)
      evWhere.type = _.in([
        'ADD', 'REMOVE', 'BOT_ADD', 'BOT_DEL', 'MSG_ON', 'MSG_OFF', 'MSG_SEND',
        'GROUP_MEMBER_ADD', 'GROUP_MEMBER_REMOVE', 'GROUP_ADD_ROBOT', 'GROUP_DEL_ROBOT',
        'GROUP_MSG_RECEIVE', 'GROUP_MSG_REJECT'
      ])
      const res = await db.collection('group_events')
        .where(evWhere)" \
"      const res = await db.collection('group_events')
        .where({ type: _.in(['ADD', 'REMOVE', 'MSG_SEND']) })"

# M6：bot_logs 兜底回到裸查 level='ERROR'
mutate "M6 bot_logs 兜底去掉 botAppId" \
"$API" \
"          .where({ level: 'ERROR', botAppId: evBotAppId || '__no_bot__' })" \
"          .where({ level: 'ERROR' })"

# M7：前端不再渲染数据范围
mutate "M7 前端删 stats.scopeText 渲染" \
"$WXML" \
'<text class="card-sub stats-scope" wx:if="{{stats.scopeText}}">{{stats.scopeText}}</text>' \
'<text class="card-sub stats-scope" wx:if="{{false}}"></text>'

# M8：webhook 的 MSG_SEND 写入丢掉 botAppId（上游无归属）
mutate "M8 MSG_SEND 写入丢 botAppId" \
"$HOOK" \
"      type: 'MSG_SEND',
      botAppId: appId || '',          // 按机器人隔离（API 查询时 _botMatchWhere 过滤）" \
"      type: 'MSG_SEND',"

echo "──────────────────────────────────────────────"
echo "共 $TOTAL 个变异：拦截 $PASS / 失败 $FAIL"
if [ "$FAIL" -ne 0 ]; then
  echo "❌ 存在未被拦截的变异，守卫不够强"
  exit 1
fi
echo "✅ mutate-admin-bot-isolation: $PASS/$TOTAL 全拦截"
