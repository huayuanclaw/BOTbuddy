#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-control-features.sh — 变异测试：verify-control-features.js 必须全部拦截
#
# 覆盖 12 个变异：
#   M1  删一个 feature-btn（7 钮：数量断言 + 8%4 纪律双挂）
#   M2  列数 4→5（8%5≠0，半行孤钮）
#   M3  断一个按钮绑定（bindtap 改名 → 只剩 7 个可匹配）
#   M4  data-path 改未注册路径（编译期直接失败类）
#   M5  goFeature 删 fail 兜底（场景 2 挂）
#   M6  goFeature 删自跳保护（场景 4 挂）
#   M7  wxss 删 .feature-btn 固定高度（网格纪律挂）
#   M8  wxss 删 nowrap（文字折行类回归）
#   M9  wxml 图标类改名成不存在类（D 组双向锁挂）
#   M10 goFeature 删无 path 早退（场景 3 挂）
#   M11 卡片被复制回 dashboard.wxml（E 组反向锁挂，防搬一半）
#   M12 删 hover-class（B 组按压反馈断言挂，真机 :active 不可靠）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-control-features.js"
CTL_WXML="miniprogram/pages/control/control.wxml"
CTL_JS="miniprogram/pages/control/control.js"
CTL_WXSS="miniprogram/pages/control/control.wxss"
DASH_WXML="miniprogram/pages/dashboard/dashboard.wxml"

PASS=0; FAIL=0; TOTAL=0

# mutate <名称> <文件> <变异命令> <变异后应存在的grep模式>
mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mcf-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mcf-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mcf-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mcf-bak" "$file"; PASS=$((PASS+1))
  fi
}

# mutateGone <名称> <文件> <变异命令> <变异后应消失的grep模式>
mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mcf-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mcf-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mcf-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mcf-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-control-features：12 个变异 ═══"

mutateGone "M1 删菜单卡片（7 钮，数量+纪律双挂）" "$CTL_WXML" \
  "sed -i '\|data-path=\"/pages/menu/menu\"|,+3d' \"$CTL_WXML\"" \
  'data-path="/pages/menu/menu"'

mutate "M2 列数 4→5（8%5≠0 半行孤钮）" "$CTL_WXSS" \
  "sed -i 's/repeat(4, 1fr)/repeat(5, 1fr)/' \"$CTL_WXSS\"" \
  "repeat(5, 1fr)"

mutate "M3 断日志卡片绑定（bindtap 改名）" "$CTL_WXML" \
  "sed -i 's|bindtap=\"goFeature\" data-path=\"/pages/logs/logs\"|bindtap=\"goFeatureX\" data-path=\"/pages/logs/logs\"|' \"$CTL_WXML\"" \
  'bindtap="goFeatureX"'

mutate "M4 data-path 改未注册路径" "$CTL_WXML" \
  "sed -i 's|data-path=\"/pages/menu/menu\"|data-path=\"/pages/menu/nonexistent\"|' \"$CTL_WXML\"" \
  'data-path="/pages/menu/nonexistent"'

mutateGone "M5 goFeature 删 fail 兜底" "$CTL_JS" \
  "sed -i \"/fail: () => { wx.showToast({ title: '页面暂不可用', icon: 'none' }) }/d\" \"$CTL_JS\"" \
  "fail: () => { wx.showToast"

mutateGone "M6 goFeature 删自跳保护" "$CTL_JS" \
  "sed -i '/if (curRoute === targetRoute) return/d' \"$CTL_JS\"" \
  "curRoute === targetRoute"

mutateGone "M7 wxss 删 .feature-btn 固定高度" "$CTL_WXSS" \
  "sed -i '/height: 148rpx/d' \"$CTL_WXSS\"" \
  "height: 148rpx"

mutateGone "M8 wxss 删 nowrap" "$CTL_WXSS" \
  "sed -i '/white-space: nowrap/d' \"$CTL_WXSS\"" \
  "white-space: nowrap"

mutate "M9 wxml 图标类改名成不存在类" "$CTL_WXML" \
  "sed -i 's|mi mi-list mi-c-cyan|mi mi-nonexistent-xyz mi-c-cyan|' \"$CTL_WXML\"" \
  "mi-nonexistent-xyz"

mutateGone "M10 goFeature 删无 path 早退" "$CTL_JS" \
  "sed -i '/if (!path) return/d' \"$CTL_JS\"" \
  "if (!path) return"

# M11：把卡片塞回仪表盘（模拟「只搬一半」），E 组反向锁应命中
mutate "M11 仪表盘残留 feature-btn（E 组反向锁）" "$DASH_WXML" \
  "printf '\n<view class=\"feature-btn\" bindtap=\"goFeature\" data-path=\"/pages/menu/menu\"></view>\n' >> \"$DASH_WXML\"" \
  'class="feature-btn"'

mutateGone "M12 删 hover-class 按压反馈" "$CTL_WXML" \
  "sed -i 's/ hover-class=\"feature-btn-press\" hover-stay-time=\"80\"//g' \"$CTL_WXML\"" \
  'hover-class="feature-btn-press"'

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
# 还原后守卫必须复跑通过（防备份/恢复把文件弄坏）
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
