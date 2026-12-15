#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-audit-log.sh — 变异测试：verify-audit-log.js 必须全部拦截
#
# 覆盖 12 个变异：
#   M1  删 bot.add 埋点（机器人新增无审计痕迹）
#   M2  handleAuditList 删平台管理员门（非管理员可看审计）
#   M3  _audit 记录 ownerUserId 写死（归属信息失真）
#   M4  删 audit/list 路由注册（前端 404）
#   M5  admin.js 删 _auditCat 挂载（筛选 chips 失效）
#   M6  删 _applyTab 的 audit 惰性加载分支（Tab 点了不加载）
#   M7  _applyAuditFilter 不过滤（筛选 chips 成摆设）
#   M8  wxml 删 audit Tab 标签分支（Tab 栏空白项）
#   M9  wxml 删「推送」筛选 chip（少一类）
#   M10 wxss 删 .audit-cat-push 徽标配色（推送类徽标无样式）
#   M11 admin-data tabs 删 audit（深链白名单失效，Tab 不出现）
#   M12 loadAuditLogs 丢 _detailText 映射（详情行消失）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-audit-log.js"
CF_JS="cloudfunctions/qq-bot-api/index.js"
ADMIN_JS="miniprogram/pages/admin/admin.js"
ADMIN_DATA="miniprogram/pages/admin/admin-data.js"
ADMIN_WXML="miniprogram/pages/admin/admin.wxml"
ADMIN_WXSS="miniprogram/pages/admin/admin.wxss"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mal-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mal-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mal-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mal-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mal-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mal-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mal-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mal-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-audit-log：12 个变异 ═══"

# ── 云函数侧 ──
mutateGone "M1 删 bot.add 埋点（机器人新增无审计痕迹）" "$CF_JS" \
  "sed -i \"/_audit(event, 'bot.add'/d\" \"$CF_JS\"" \
  "_audit(event, 'bot.add'"

# M2 注意：不能按「文件里不再有 _isPlatformAdmin(event, u)」判生效——其它 20+ handler
#   也有同样一行 ⇒ gone 检查永远不通过。改为按「出现改写后的 _isPlatformAdminX」判生效。
mutate "M2 handleAuditList 删平台管理员门（非管理员可看审计）" "$CF_JS" \
  "sed -i '/async function handleAuditList/,/^}/ s/_isPlatformAdmin/_isPlatformAdminX/' \"$CF_JS\"" \
  "_isPlatformAdminX"

mutate "M3 _audit ownerUserId 写死（归属信息失真）" "$CF_JS" \
  "sed -i \"s/ownerUserId: (ctx && ctx.ownerUserId) || ''/ownerUserId: 'HARDCODED'/\" \"$CF_JS\"" \
  "HARDCODED"

mutateGone "M4 删 audit/list 路由注册（前端 404）" "$CF_JS" \
  "sed -i \"/case 'audit\\/list':/d\" \"$CF_JS\"" \
  "case 'audit/list':"

# ── 前端 JS ──
mutateGone "M5 admin.js 删 _auditCat 挂载（筛选 chips 失效）" "$ADMIN_JS" \
  "sed -i '/^  _auditCat: _pure\\._auditCat,/d' \"$ADMIN_JS\"" \
  "_auditCat: _pure._auditCat,"

mutateGone "M6 删 _applyTab 的 audit 惰性加载分支（Tab 点了不加载）" "$ADMIN_JS" \
  "sed -i \"/if (tab === 'audit' && this\\\\.data\\\\.auditLogsAll\\\\.length === 0) {/,+1d\" \"$ADMIN_JS\"" \
  "auditLogsAll.length === 0"

mutate "M7 _applyAuditFilter 不过滤（筛选 chips 成摆设）" "$ADMIN_JS" \
  "sed -i \"s/f === 'all' ? all : all\\\\.filter(l => l\\\\._cat === f)/all/\" \"$ADMIN_JS\"" \
  "auditLogs: all"

# M8 注意：gone 词必须带完整模式（`item==='audit'?'审计日志':`）——裸「审计日志」
#   在卡标题/注释里也有 ⇒ 永远判「未生效」。
mutateGone "M8 wxml 删 audit Tab 标签分支（Tab 栏空白项）" "$ADMIN_WXML" \
  "sed -i \"s/item==='audit'?'审计日志'://\" \"$ADMIN_WXML\"" \
  "item==='audit'?'审计日志':"

mutateGone "M9 wxml 删「推送」筛选 chip（少一类）" "$ADMIN_WXML" \
  "sed -i '/data-cat=\"push\" bindtap=\"onAuditFilter\"/d' \"$ADMIN_WXML\"" \
  'data-cat="push"'

mutateGone "M10 wxss 删 .audit-cat-push 徽标配色（推送类徽标无样式）" "$ADMIN_WXSS" \
  "sed -i '/\\.audit-badge\\.audit-cat-push /d' \"$ADMIN_WXSS\"" \
  "audit-cat-push"

mutateGone "M11 admin-data tabs 删 audit（深链白名单失效，Tab 不出现）" "$ADMIN_DATA" \
  "sed -i \"s/, 'audit'\\]/]/\" \"$ADMIN_DATA\"" \
  "'audit']"

mutateGone "M12 loadAuditLogs 丢 _detailText 映射（详情行消失）" "$ADMIN_JS" \
  "sed -i '/_detailText: this\\._fmtAuditDetail(l.detail),/d' \"$ADMIN_JS\"" \
  "_detailText: this._fmtAuditDetail(l.detail),"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
