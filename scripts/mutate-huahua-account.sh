#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-huahua-account.sh — 变异测试：verify-huahua-account.js 必须全部拦截
#
# 覆盖 14 个变异（花园子包账号隔离 / 账号信息同源，2026-10-20）：
#   M1  botAccount 的 TOKEN_KEY 改错（读到别的键 ⇒ 永远未登录）
#   M2  getBotAccount 不校验 token（有 user_info 就算登录 = 主包口径不符）
#   M3  clearBotAccount 不清 user_info（退出后仍“半登录”）
#   M4  登录方式标签映射改错（账号卡显示错误来源）
#   M5  首页 loadUserPlants 改回裸读 storage openid（身份漂移原 bug）
#   M6  首页去掉 !openid 守卫（拿不到身份仍继续查库）
#   M7  首页 loadUserInfo 不读主账号（回到“花友小助手”）
#   M8  profile 不再调 loadBotAccount（账号卡永远是初始值）
#   M9  handleLogout 不联动清主账号（主包已退出、花园仍显示已登录）
#   M10 quickLogin 改回 cloud login 自建第二套身份
#   M11 loadBotAccount 已登录分支写 false（账号卡空）
#   M12 重新往 app.globalData.userInfo 写旧花友对象（账号污染复发）
#   M13 wxml 账号卡 class 被改名（结构丢失 = 页面看不到账号）
#   M14 wxss 删 .bot-account-action 定义（wxml 用了却没有样式）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# 编辑用 python 精确替换（环境无 perl；sed 的转义对本仓库中文/正则太脆）。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
PY="/c/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python.exe"
GUARD="scripts/verify-huahua-account.js"
HUA="miniprogram/subpackages/huahua"
BOT="$HUA/utils/botAccount.js"
IDX="$HUA/pages/index/index.js"
PRO="$HUA/pages/profile/profile.js"
PWXML="$HUA/pages/profile/profile.wxml"
PWXSS="$HUA/pages/profile/profile.wxss"
BAK="/tmp/mha-bak"

PASS=0; FAIL=0; TOTAL=0

# edit：在文件里替换（mode=one|all）
edit() {
  local file="$1" old="$2" new="$3" mode="${4:-one}"
  "$PY" - "$file" "$old" "$new" "$mode" <<'PYEOF'
import io, sys
p, o, n, mode = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
s = io.open(p, encoding='utf-8', newline='').read()
if o not in s:
    sys.stderr.write('NO_MATCH\n'); sys.exit(3)
s = s.replace(o, n, 1) if mode == 'one' else s.replace(o, n)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
PYEOF
}

# mutate：变异后 proof 必须出现（证明改到目标位置），且守卫必须 FAIL
mutate() {
  local name="$1" file="$2" old="$3" new="$4" proof="$5" mode="${6:-one}"
  TOTAL=$((TOTAL+1))
  cp "$file" "$BAK"
  if ! edit "$file" "$old" "$new" "$mode"; then
    echo "  [MUT-ERR] $name：变异未生效（原文未命中）"
    cp "$BAK" "$file"; FAIL=$((FAIL+1)); return
  fi
  if ! grep -qF "$proof" "$file"; then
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

echo "═══ mutate-huahua-account：14 个变异 ═══"

# ── A. botAccount.js 本体 ──
mutate "M1 TOKEN_KEY 改错（永远读不到登录态）" "$BOT" \
  "const TOKEN_KEY = 'session_token'" "const TOKEN_KEY = 'token'" \
  "const TOKEN_KEY = 'token'"

mutate "M2 getBotAccount 不校验 token（口径与主包不符）" "$BOT" \
  "if (!token || !info) return null" "if (!info) return null" \
  "if (!info) return null"

mutate "M3 clearBotAccount 不清 user_info（半登录残留）" "$BOT" \
  "    wx.removeStorageSync(INFO_KEY)" "    void INFO_KEY" \
  "    void INFO_KEY"

mutate "M4 登录方式标签映射改错" "$BOT" \
  "loginTypeLabel: loginType === 'wechat' ? '微信'" "loginTypeLabel: loginType === 'wechat' ? 'WX'" \
  "? 'WX'"

# ── B. 首页 index.js ──
mutate "M5 首页改回裸读 storage openid（身份漂移原 bug）" "$IDX" \
  "const openid = await ensureRealOpenid();" "const openid = wx.getStorageSync('openid');" \
  "const openid = wx.getStorageSync('openid');"

mutate "M6 首页去掉 !openid 守卫" "$IDX" \
  "      if (!openid) {" "      if (false) {" \
  "      if (false) {"

mutate "M7 首页 loadUserInfo 不读主账号" "$IDX" \
  "    const acc = botAccount.getBotAccount();" "    const acc = null;" \
  "    const acc = null;"

# ── C. profile.js ──
mutate "M8 profile 不再调 loadBotAccount（账号卡停初始值）" "$PRO" \
  "this.loadBotAccount()" "this.loadBotAccountX()" \
  "this.loadBotAccountX()" "all"

mutate "M9 handleLogout 不联动清主账号" "$PRO" \
  "      botAccount.clearBotAccount()" "      void 0" \
  "      void 0"

mutate "M10 quickLogin 改回 cloud login 自建身份" "$PRO" \
  "botAccount.goBotLogin()" "wx.cloud.callFunction({ name: 'login' })" \
  "name: 'login'" "all"

mutate "M11 loadBotAccount 已登录分支写 false" "$PRO" \
  "        botLoggedIn: true," "        botLoggedIn: false," \
  "        botLoggedIn: false,"

# M12：污染复发 —— 在 loadBotAccount 里重新写 globalData.userInfo
mutate "M12 重新污染 app.globalData.userInfo" "$PRO" \
  "    const acc = botAccount.getBotAccount()" "    app.globalData.userInfo = wx.getStorageSync('userInfo') || {}
    const acc = botAccount.getBotAccount()" \
  "app.globalData.userInfo = wx.getStorageSync('userInfo')"

# ── D. wxml / wxss ──
mutate "M13 wxml 账号卡 class 被改名（结构丢失）" "$PWXML" \
  'class="bot-account-bar"' 'class="bac-old"' \
  'class="bac-old"'

mutate "M14 wxss 删 .bot-account-action 定义" "$PWXSS" \
  ".bot-account-action {" ".bot-account-action-x {" \
  ".bot-account-action-x {"

echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "✅ mutate-huahua-account: $PASS/$TOTAL 全拦截"
else
  echo "❌ mutate-huahua-account: $PASS/$TOTAL 拦截，$FAIL 个异常"
fi
exit $([ "$FAIL" -eq 0 ] && echo 0 || echo 1)
