#!/usr/bin/env bash
# 变异测试：verify-cloud-fail-message.js 是否真的有牙齿（2026-10-23）
# ─────────────────────────────────────────────────────────────────────────────
# 铁律（都是本项目踩过的坑）：
#   ① 必须 bash 驱动（node spawn node ⇒ EBUSY）；
#   ② 必须有 `trap cleanup EXIT INT TERM`：跑到一半被 SIGTERM 杀掉时，
#      上一次变异会**留在源码里**而守卫已跑过 ⇒ 没人发现源码已脏；
#   ③ 用 node 做替换，**别用 python**（本环境可能落到 Windows Store stub 挂起）；
#   ④ 临时文件用项目内相对路径（node 里 `/tmp/x` 会被解析成 `E:\tmp\x`）；
#   ⑤ 行尾自适应：源码若不是 LF，多行 `from` 会永远 MISS = 变异假绿。
#
# 每条变异都自证「确实落到文件上」（split 命中次数必须 ===1），
# 并先跑 `node --check` 排除「红的是语法错误而不是断言」。
set -uo pipefail
cd "$(dirname "$0")/.."

REQ=miniprogram/utils/request.js
LOGIN=miniprogram/pages/login/login.js
ADMIN=miniprogram/pages/admin/admin.js
GUARD=scripts/verify-cloud-fail-message.js
BAK_REQ=.vcfm-req.bak
BAK_LOGIN=.vcfm-login.bak
BAK_ADMIN=.vcfm-admin.bak

cleanup() {
  [ -f "$BAK_REQ" ] && cp "$BAK_REQ" "$REQ"
  [ -f "$BAK_LOGIN" ] && cp "$BAK_LOGIN" "$LOGIN"
  [ -f "$BAK_ADMIN" ] && cp "$BAK_ADMIN" "$ADMIN"
  rm -f "$BAK_REQ" "$BAK_LOGIN" "$BAK_ADMIN"
}
trap cleanup EXIT INT TERM

# 🚨 上一次被 SIGKILL（trap 抓不到）会留下变异态源码 + 未清理的备份。
#     必须在「拍新备份」之前判断，否则刚写的备份会让条件永远成立。
#     ⚠️ 但**绝不能无脑回滚**：备份可能比源码旧（中断后又手工改过），
#        回滚会悄悄丢掉新改动（2026-10-23 真实险情：login.js 新逻辑差点被旧备份覆盖）。
#     判据用守卫：全绿 ⇒ 源码没被污染 ⇒ 备份是陈旧副本，直接删；
#                 报红 ⇒ 疑似变异态 ⇒ 复原，复原后仍红就把当前源码放回去（不做降级）。
if [ -f "$BAK_REQ" ] || [ -f "$BAK_LOGIN" ] || [ -f "$BAK_ADMIN" ]; then
  echo "⚠️  检测到上一次中断残留的备份"
  if node "$GUARD" >/dev/null 2>&1; then
    echo "   守卫当前全绿 ⇒ 源码未被污染，删除陈旧备份（不回滚）"
  else
    mkdir -p .vcfm-cur && cp "$REQ" .vcfm-cur/req.js && cp "$LOGIN" .vcfm-cur/login.js && cp "$ADMIN" .vcfm-cur/admin.js
    [ -f "$BAK_REQ" ] && cp "$BAK_REQ" "$REQ"
    [ -f "$BAK_LOGIN" ] && cp "$BAK_LOGIN" "$LOGIN"
    [ -f "$BAK_ADMIN" ] && cp "$BAK_ADMIN" "$ADMIN"
    if node "$GUARD" >/dev/null 2>&1; then
      echo "   复原后守卫转绿 ⇒ 确认是变异态残留，已复原"
    else
      echo "   ⚠️ 复原后仍红 ⇒ 备份也已过时，放回当前源码（不回滚）"
      cp .vcfm-cur/req.js "$REQ"; cp .vcfm-cur/login.js "$LOGIN"; cp .vcfm-cur/admin.js "$ADMIN"
    fi
    rm -rf .vcfm-cur
  fi
  rm -f "$BAK_REQ" "$BAK_LOGIN" "$BAK_ADMIN"
fi

cp "$REQ" "$BAK_REQ" || exit 1
cp "$LOGIN" "$BAK_LOGIN" || exit 1
cp "$ADMIN" "$BAK_ADMIN" || exit 1

restore() { cp "$BAK_REQ" "$REQ"; cp "$BAK_LOGIN" "$LOGIN"; cp "$BAK_ADMIN" "$ADMIN"; }

PASS=0
FAIL=0

# apply <file> <from> <to> <label>  —— 精确替换，命中次数必须为 1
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

# mutate <label> <file> <from> <to>
mutate() {
  local label="$1" file="$2" from="$3" to="$4"
  restore
  if ! apply "$file" "$from" "$to" "$label"; then
    echo "  ❌ 变异未落地（脚本本身写错了，不算捕获）: $label"
    FAIL=$((FAIL + 1))
    return
  fi
  if ! node --check "$file" >/dev/null 2>&1; then
    echo "  ❌ 变异后语法已坏（红的是语法错误，不算捕获）: $label"
    FAIL=$((FAIL + 1))
    return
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
  echo "  ❌ 基线本来就是红的，变异测试无意义"
  exit 1
fi

echo ""
echo "=== A 组：调用层（request.js） ==="

mutate "M1 quota 判定失效（-501003 不再被判成额度问题）" "$REQ" \
  'const quota = errCode === -501003 || insufficient' \
  'const quota = false'

mutate "M2 额度文案改回「请检查网络」" "$REQ" \
  "message: '云开发请求超限（-501003），额度已用尽或触发限流，请联系管理员', raw }" \
  "message: '登录失败，请检查网络后重试', raw }"

mutate "M3 fail 分支绕过分类函数" "$REQ" \
  'const f = _parseCloudFail(err)' \
  'const f = { errCode: 0, quota: false, message: String(err), raw: String(err) }'

mutate "M4 reject 不再带 quota 标志" "$REQ" \
  'errCode: f.errCode, quota: f.quota, data: null' \
  'errCode: f.errCode, data: null'

mutate "M5 reject 不再带 errCode" "$REQ" \
  'errCode: f.errCode, quota: f.quota, data: null' \
  'quota: f.quota, data: null'

mutate "M6 message 写死回旧文案（跳过分类结果）" "$REQ" \
  'message: f.message, errCode: f.errCode' \
  "message: '网络请求失败（请检查云环境是否部署）', errCode: f.errCode"

mutate "M7 分类函数变不纯（在错误路径里调 wx）" "$REQ" \
  'if (quota) {' \
  "if (quota) { wx.showToast({ title: 'x' })"

mutate "M8 errMsg 不再截断（400 字符塞进 toast）" "$REQ" \
  "return s.length > 60 ? s.slice(0, 60) + '…' : s" \
  'return s'

mutate "M9 不再剔除 trace 尾巴" "$REQ" \
  "s = s.replace(/\\s*\\(trace:[\\s\\S]*\$/i, '')" \
  "s = s.replace(/^\$^/, '')"

mutate "M9b 不再剔除 callId（用户看到一长串请求号）" "$REQ" \
  "s = s.replace(/\\s*\\(callId:[^)]*\\)/gi, '')" \
  "s = s.replace(/^\$^/, '')"

mutate "M10 不再导出 _parseCloudFail（可测性被破坏）" "$REQ" \
  '_parseCloudFail
}' \
  '_xCloudFail
}'

echo ""
echo "=== C 组：页面层（login.js） ==="

mutate "M11 微信登录 catch 硬编码「请检查网络」" "$LOGIN" \
  "this.setData({ wxErrMsg: _failMsg(e, '微信登录失败') })" \
  "this.setData({ wxErrMsg: '微信登录失败，请检查网络' })"

mutate "M12 _failMsg 丢掉 e.message（回到套话）" "$LOGIN" \
  "const m = (e && e.message) || ''" \
  "const m = '网络错误'"

mutate "M13 账号密码登录 catch 绕过 _failMsg" "$LOGIN" \
  "this.setData({ errMsg: _failMsg(e, '登录失败') })" \
  "this.setData({ errMsg: '登录失败，请重试' })"

echo ""
echo "=== D 组：管理页（admin.js） ==="

mutate "M14 管理页权限校验失败改回「检查网络」" "$ADMIN" \
  "const msg = (e && e.message) || '无法验证权限，请稍后重试'" \
  "const msg = '无法连接服务器，请检查网络后重试。'"

echo ""
echo "=== 还原并复验 ==="
restore
if node "$GUARD" >/dev/null 2>&1; then
  echo "  ✅ 源码已还原，守卫重新全绿"
else
  echo "  ❌ 还原后守卫仍红 —— 源码可能已脏，请检查 git diff"
  FAIL=$((FAIL + 1))
fi
echo ""
echo "────────────────────────────────────────"
echo "变异结果：$PASS 捕获 / $FAIL 未捕获或异常"
[ "$FAIL" -eq 0 ] || exit 1
