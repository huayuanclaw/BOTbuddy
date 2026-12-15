#!/usr/bin/env bash
# 变异测试：verify-login-quota-resilience.js 是否真的有牙齿（2026-10-23）
# 铁律：bash 驱动 + node 替换（不用 python）+ trap cleanup + 项目内相对路径 + 行尾自适应。
# 额外：上一次若被 SIGKILL 留下备份，开跑前先自动复原（本仓库真实发生过一次，
#       变异态 `const m = '网络错误'` 被留在了 login.js 里，直接导致线上看到错文案）。
set -uo pipefail
cd "$(dirname "$0")/.."

LOGIN=miniprogram/pages/login/login.js
GUARD=scripts/verify-login-quota-resilience.js
BAK=.vlqr-login.bak

if [ -f "$BAK" ]; then
  echo "⚠️  检测到上一次中断残留的备份"
  # 🚨 绝不能无脑回滚：备份可能比源码旧（中断后又手工改过），回滚会**悄悄丢掉新改动**。
  #    判据用守卫：守卫全绿 ⇒ 源码没被污染 ⇒ 备份是陈旧副本，直接删、不回滚；
  #    守卫报红 ⇒ 疑似变异态残留 ⇒ 复原，且**复原后仍红就把当前源码放回去**（不做降级）。
  if node "$GUARD" >/dev/null 2>&1; then
    echo "   守卫当前全绿 ⇒ 源码未被污染，删除陈旧备份（不回滚）"
  else
    cp "$LOGIN" .vlqr-current.tmp
    cp "$BAK" "$LOGIN"
    if node "$GUARD" >/dev/null 2>&1; then
      echo "   复原后守卫转绿 ⇒ 确认是变异态残留，已复原"
    else
      echo "   ⚠️ 复原后仍红 ⇒ 备份也已过时，放回当前源码（不回滚）"
      cp .vlqr-current.tmp "$LOGIN"
    fi
    rm -f .vlqr-current.tmp
  fi
  rm -f "$BAK"
fi

cleanup() {
  [ -f "$BAK" ] && cp "$BAK" "$LOGIN"
  rm -f "$BAK"
}
trap cleanup EXIT INT TERM

cp "$LOGIN" "$BAK" || exit 1
restore() { cp "$BAK" "$LOGIN"; }

PASS=0
FAIL=0

apply() {
  node -e '
const fs = require("fs");
const [file, from, to, label] = process.argv.slice(1);
let s = fs.readFileSync(file, "utf8");
const eol = s.indexOf("\r\n") >= 0 ? "\r\n" : "\n";
const f = from.split("\n").join(eol);
const t = to.split("\n").join(eol);
const n = s.split(f).length - 1;
if (n !== 1) { console.log("MISS " + label + " 命中 " + n + " 次"); process.exit(3); }
fs.writeFileSync(file, s.split(f).join(t), "utf8");
console.log("APPLIED " + label);
' "$1" "$2" "$3" "$4"
}

mutate() {
  local label="$1" from="$2" to="$3"
  restore
  if ! apply "$LOGIN" "$from" "$to" "$label"; then
    echo "  ❌ 变异未落地（脚本本身写错了，不算捕获）: $label"
    FAIL=$((FAIL + 1)); return
  fi
  if ! node --check "$LOGIN" >/dev/null 2>&1; then
    echo "  ❌ 变异后语法已坏（红的是语法错误，不算捕获）: $label"
    FAIL=$((FAIL + 1)); return
  fi
  if node "$GUARD" >/dev/null 2>&1; then
    echo "  ❌ 未捕获（守卫仍绿）: $label"
    FAIL=$((FAIL + 1))
  else
    echo "  ✅ 已捕获: $label"
    PASS=$((PASS + 1))
  fi
}

echo "=== 基线：未变异必须全绿 ==="
if node "$GUARD" >/dev/null 2>&1; then
  echo "  ✅ 基线绿"
else
  echo "  ❌ 基线本来就是红的，变异测试无意义（先跑 node $GUARD 看红在哪）"
  exit 1
fi

echo ""
echo "=== A/C 组：本地判定与放行链路 ==="

mutate "N1 onLoad 用 false && 短路本地放行" \
  'if (_sessionFresh(wx.getStorageSync('"'"'_loginAt'"'"'), Date.now())) {' \
  'if (false && _sessionFresh(wx.getStorageSync('"'"'_loginAt'"'"'), Date.now())) {'

mutate "N2 云校验异常时改回「留在登录页」" \
  "      this._enterApp('云校验不可用：' + ((e && e.message) || '网络异常'))
      return" \
  '      return'

mutate "N3 云校验异常时顺手清掉 token（把「不可达」当成「失效」）" \
  "this._enterApp('云校验不可用：' + ((e && e.message) || '网络异常'))" \
  "wx.removeStorageSync('session_token'); this._enterApp('云校验不可用：' + ((e && e.message) || '网络异常'))"

mutate "N4 _enterApp 不再过 _fixRedirect（脏路由会 reLaunch 失败）" \
  "    // 必须过 _fixRedirect：storage 里可能残留旧版存的归一化路由（缺 pages/），直接用会 reLaunch 失败
    const target = _fixRedirect(redirectUrl) || '/pages/dashboard/dashboard'" \
  "    // 必须过 _fixRedirect：storage 里可能残留旧版存的归一化路由（缺 pages/），直接用会 reLaunch 失败
    const target = redirectUrl || '/pages/dashboard/dashboard'"

mutate "N5 有效期边界写成 <=（第 7 天整点仍放行）" \
  'return d >= 0 && d < SESSION_TTL_MS' \
  'return d >= 0 && d <= SESSION_TTL_MS'

mutate "N6 TTL 从 7 天改成 6 天（与服务端会话口径不一致）" \
  'const SESSION_TTL_MS = 7 * 86400000' \
  'const SESSION_TTL_MS = 6 * 86400000'

echo ""
echo "=== D 组：降级路径 ==="

mutate "N7 微信登录失败后不再降级（限流直接死路）" \
  "      if (this._fallbackToLocalSession(e)) return
      this.setData({ wxErrMsg: _failMsg(e, '微信登录失败') })" \
  "      this.setData({ wxErrMsg: _failMsg(e, '微信登录失败') })"

mutate "N8 降级闸门去掉 quota 判断（密码输错也顶替上次身份进入）" \
  '    if (!e || !e.quota) return false' \
  '    if (!e) return false'

mutate "N9 弹窗只是摆设：不等用户确认就进入" \
  "        if (r && r.confirm) this._enterApp('限流降级：本地会话')" \
  "        this._enterApp('限流降级：本地会话')"

mutate "N10 降级时伪造登录数据（走 _loginSuccess 假装登录成功）" \
  "        if (r && r.confirm) this._enterApp('限流降级：本地会话')" \
  "        if (r && r.confirm) this._loginSuccess({ token: wx.getStorageSync('session_token') })"

echo ""
echo "=== 还原并复验 ==="
restore
if node "$GUARD" >/dev/null 2>&1; then
  echo "  ✅ 源码已还原，守卫重新全绿"
else
  echo "  ❌ 还原后守卫仍红 —— 源码可能已脏，请检查！"
  FAIL=$((FAIL + 1))
fi
echo ""
echo "────────────────────────────────────────"
echo "变异结果：$PASS 捕获 / $FAIL 未捕获或异常"
[ "$FAIL" -eq 0 ] || exit 1
