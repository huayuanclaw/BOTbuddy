#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-admin-super-whitelist.sh — 变异测试：verify-admin-super-whitelist.js 必须全部拦截
#
# 覆盖 6 个变异（2026-10-20 超级管理员白名单越权修复）：
#   M1  _isSuperAdmin 重新用 _openid(event) 判定（回到「同微信任意账号都被判管理员」）
#   M2  删掉 u.userId 维度（只留空壳，白名单失效）
#   M3  user_list 不再返回 isWhitelistAdmin 标记
#   M4  user_list 的 isAdmin 不再合并 role/白名单（回到「列表显示非管理员、却能进后台」）
#   M5  user_update 不再拒绝白名单管理员改动
#   M6  前端 switch 取消 disabled（白名单开关可被误拨）
#
# 注意：cloudfunctions/qq-bot-api/index.js 是 CRLF，备份/还原用 cp；
#       文本替换用 python（精确含 CRLF），sed 处理多行/CRLF 太脆。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-admin-super-whitelist.js"
API="cloudfunctions/qq-bot-api/index.js"
WXML="miniprogram/pages/admin/admin.wxml"
ADMIN_JS="miniprogram/pages/admin/admin.js"
BAK="/tmp/masw-bak"

PASS=0; FAIL=0; TOTAL=0

# mutate：python 做精确替换（old 必须存在且替换后确有变化），守卫必须 FAIL
mutate() {
  local name="$1" file="$2" old="$3" new="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "$BAK"
  python - "$file" "$old" "$new" <<'PY'
import sys
p, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
with open(p, 'r', encoding='utf-8', newline='') as f:
    s = f.read()
# 原文件可能是 CRLF（index.js）或 LF（wxml）。统一归一化到 LF 做匹配，
# 写回时按原文件行尾还原，避免把 wxml 的 LF 误写成 CRLF、或 index.js 的 CRLF 被改掉。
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

echo "═══ mutate-admin-super-whitelist：6 个变异 ═══"

# M1：_isSuperAdmin 重新引入 _openid(event) 维度（越权根因复活）
mutate "M1 _isSuperAdmin 重新认 _openid(event)" \
"$API" \
"function _isSuperAdmin(event, u) {
  const uid = (u && u.userId) || ''
  return uid ? SUPER_ADMIN_IDS.indexOf(uid) >= 0 : false
}" \
"function _isSuperAdmin(event, u) {
  const openid = _openid(event) || ''
  const uid = (u && u.userId) || ''
  return SUPER_ADMIN_IDS.indexOf(openid) >= 0 || SUPER_ADMIN_IDS.indexOf(uid) >= 0
}"

# M2：删掉 userId 维度，白名单判定变空壳
mutate "M2 删掉 u.userId 维度" \
"$API" \
"  const uid = (u && u.userId) || ''
  return uid ? SUPER_ADMIN_IDS.indexOf(uid) >= 0 : false" \
"  const uid = ''
  return uid ? SUPER_ADMIN_IDS.indexOf(uid) >= 0 : false"

# M3：user_list 不再返回 isWhitelistAdmin
mutate "M3 user_list 删 isWhitelistAdmin" \
"$API" \
"      isWhitelistAdmin: SUPER_ADMIN_IDS.indexOf(item.userId) >= 0," \
"      /* isWhitelistAdmin removed */"

# M4：user_list isAdmin 不再合并 role/白名单
mutate "M4 user_list isAdmin 退化为只看 item.isAdmin" \
"$API" \
"      isAdmin: !!(item.isAdmin || item.role === 'admin' || SUPER_ADMIN_IDS.indexOf(item.userId) >= 0)," \
"      isAdmin: !!item.isAdmin,"

# M5：user_update 删白名单拦截
mutate "M5 user_update 删白名单拦截" \
"$API" \
"    if (SUPER_ADMIN_IDS.indexOf(targetUserId) >= 0) {
      return fail('该账号是白名单超级管理员，不能在此通过界面修改权限', 400)
    }" \
"    /* whitelist guard removed */"

# M6：前端 switch 取消 disabled
mutate "M6 前端 switch 取消 disabled" \
"$WXML" \
'              <switch checked="{{item.isAdmin}}" color="#4f46e5"
                      disabled="{{item.isWhitelistAdmin}}"
                      data-user-id="{{item.userId}}"' \
'              <switch checked="{{item.isAdmin}}" color="#4f46e5"
                      data-user-id="{{item.userId}}"'

echo "──────────────────────────────────────────────"
echo "共 $TOTAL 个变异：拦截 $PASS / 失败 $FAIL"
if [ "$FAIL" -ne 0 ]; then
  echo "❌ 存在未被拦截的变异，守卫不够强"
  exit 1
fi
echo "✅ mutate-admin-super-whitelist: $PASS/$TOTAL 全拦截"
