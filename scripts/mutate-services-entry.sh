#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-services-entry.sh — 变异测试：verify-services-entry.js 必须全部拦截
#
# 覆盖 13 个变异：
#   M1  hidden 回归（导航项加回 hidden:true）
#   M2  摘除 services 导航项
#   M3  导航项路径改错
#   M4  断 app.js 链条（_applySliceNav 绕过 sliceNavPages）
#   M5  插片清单 services 改 nav:false
#   M6  控制页卡片解绑（bindtap 改掉）
#   M7  goServices 跳转 URL 改错
#   M8  goServices fail 兜底文案改坏
#   M9  goServices fail 回调整体删除（属性名改坏）
#   M10 wxss 删 services-entry-go 类定义
#   M11 app.json 摘除 services 注册
#   M12 services.js toggle API 名改坏
#   M13 卡片被塞回 dashboard.wxml（反向锁，2026-10-22 迁控制页后新增）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-services-entry.js"
APP="miniprogram/app.js"
CTL_WXML="miniprogram/pages/control/control.wxml"
CTL_JS="miniprogram/pages/control/control.js"
CTL_WXSS="miniprogram/pages/control/control.wxss"
DASH_WXML="miniprogram/pages/dashboard/dashboard.wxml"
MANIFEST="miniprogram/utils/slices-manifest.js"
APPJSON="miniprogram/app.json"
SVCJS="miniprogram/pages/services/services.js"

PASS=0; FAIL=0; TOTAL=0

# mutate <名称> <文件> <变异命令> <变异后应存在的grep模式(可空)>
mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mse-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mse-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mse-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mse-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-services-entry：13 个变异 ═══"

mutate "M1 hidden 回归（加回 hidden:true）" "$APP" \
  "sed -i \"s|{ key: 'services', name: '服务应用', icon: 'service', path: '/pages/services/services' },|{ key: 'services', name: '服务应用', icon: 'service', path: '/pages/services/services', hidden: true },|\" \"$APP\"" \
  "hidden: true"

mutate "M2 摘除 services 导航项" "$APP" \
  "sed -i \"/key: 'services'/d\" \"$APP\"" ""

mutate "M3 导航项路径改错" "$APP" \
  "sed -i \"s|path: '/pages/services/services' },|path: '/pages/svc/svc' },|\" \"$APP\"" \
  "/pages/svc/svc"

mutate "M4 断链条（_applySliceNav 绕过 sliceNavPages）" "$APP" \
  "sed -i \"s|globalData.navPages = slices.sliceNavPages(VISIBLE_NAV_PAGES, this.globalData.enabledSlices)|globalData.navPages = VISIBLE_NAV_PAGES|\" \"$APP\"" \
  "globalData.navPages = VISIBLE_NAV_PAGES$"

mutate "M5 插片清单 services 改 nav:false" "$MANIFEST" \
  "sed -i \"s|entry: '/pages/services/services', nav: true|entry: '/pages/services/services', nav: false|\" \"$MANIFEST\"" \
  "entry: '/pages/services/services', nav: false"

mutate "M6 控制页卡片解绑（bindtap 改掉）" "$CTL_WXML" \
  "sed -i 's|bindtap=\"goServices\"|bindtap=\"goSvc\"|' \"$CTL_WXML\"" \
  "bindtap=\"goSvc\""

mutate "M7 goServices URL 改错" "$CTL_JS" \
  "sed -i \"s|url: '/pages/services/services', fail|url: '/pages/wrong/wrong', fail|\" \"$CTL_JS\"" \
  "/pages/wrong/wrong"

mutate "M8 fail 兜底文案改坏" "$CTL_JS" \
  "sed -i \"s|服务应用暂不可用|页面不见了|\" \"$CTL_JS\"" \
  "页面不见了"

mutate "M9 fail 回调整体删除（属性名改坏）" "$CTL_JS" \
  "sed -i \"s#'/pages/services/services', fail: () => {#'/pages/services/services', failx: () => {#\" \"$CTL_JS\"" \
  "failx: () => {"

mutate "M10 wxss 删 services-entry-go 类" "$CTL_WXSS" \
  "sed -i '/services-entry-go {/d' \"$CTL_WXSS\"" ""

mutate "M11 app.json 摘除注册" "$APPJSON" \
  "sed -i '\\#\"pages/services/services\",#d' \"$APPJSON\"" ""

mutate "M12 services.js toggle API 名改坏" "$SVCJS" \
  "sed -i \"s|services/toggle|services/toggleX|\" \"$SVCJS\"" \
  "services/toggleX"

# M13：把卡片塞回仪表盘（模拟「只搬一半」），反向锁应命中
mutate "M13 仪表盘残留 services-entry（反向锁）" "$DASH_WXML" \
  "printf '\n<view class=\"card services-entry\" bindtap=\"goServices\"></view>\n' >> \"$DASH_WXML\"" \
  'class="card services-entry"'

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"

# 收尾自证：还原后守卫必须重新 PASS（防备份/恢复机制本身坏掉）
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "  [OK] 还原后守卫复跑 PASS（备份/恢复机制完好）"
else
  echo "  [LEAK] 还原后守卫仍未 PASS——还原机制有问题！"
  FAIL=$((FAIL+1))
fi

if [ "$FAIL" -eq 0 ]; then echo "✅ mutate-services-entry: ALL INTERCEPTED"; exit 0; else echo "❌ mutate-services-entry: $FAIL 项失败"; exit 1; fi
