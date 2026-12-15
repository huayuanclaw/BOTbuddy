#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-menu-panel-spec.sh — 变异测试：verify-menu-panel-spec.js 必须全部拦截
#
# 覆盖 11 个变异：
#   M1  名称上限 32→999（超长名称不再被拦）
#   M2  总数上限 20→999（超 20 项不再被拦）
#   M3  link http(s) 校验失效（非法链接被放过）
#   M4  submitPanelJson 绕过 _validatePanels（校验没接进提交链路）
#   M5  createDefaultPanels 绕过 DEFAULT_PANELS 校验
#   M6  场景 picker 回退原始 key（友好标签失效）
#   M7  预览区块互斥条件失效（与 JSON 编辑器同时占位）
#   M8  载荷映射丢 link 字段（服务类下发后不可点）
#   M9  类型计数被删（指令类/服务类区分信息丢失）
#   M10 磁贴 6→5（2 列孤钮，网格纪律破坏）
#   M11 _sceneName 回退原始 key（载荷场景名不友好）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-menu-panel-spec.js"
MENU_JS="miniprogram/pages/menu/menu.js"
MENU_WXML="miniprogram/pages/menu/menu.wxml"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mmps-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mmps-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mmps-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mmps-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mmps-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mmps-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mmps-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mmps-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-menu-panel-spec：11 个变异 ═══"

mutate "M1 名称上限 32→999" "$MENU_JS" \
  "sed -i 's/const PANEL_NAME_MAX = 32/const PANEL_NAME_MAX = 999/' \"$MENU_JS\"" \
  "PANEL_NAME_MAX = 999"

mutate "M2 总数上限 20→999" "$MENU_JS" \
  "sed -i 's/const PANEL_TOTAL_MAX = 20/const PANEL_TOTAL_MAX = 999/' \"$MENU_JS\"" \
  "PANEL_TOTAL_MAX = 999"

mutate "M3 link http(s) 校验失效" "$MENU_JS" \
  "sed -i 's|if (!/^https?:\\\\/\\\\//i.test(link))|if (false)|' \"$MENU_JS\"" \
  "if (false)"

mutate "M4 submitPanelJson 绕过校验" "$MENU_JS" \
  "sed -i 's/const verr = this._validatePanels(panels)/const verr = this._noop(panels)/' \"$MENU_JS\"" \
  "const verr = this._noop(panels)"

mutate "M5 createDefaultPanels 绕过校验" "$MENU_JS" \
  "sed -i 's/const verr = this._validatePanels(DEFAULT_PANELS)/const verr = this._noop(DEFAULT_PANELS)/' \"$MENU_JS\"" \
  "const verr = this._noop(DEFAULT_PANELS)"

mutate "M6 场景 picker 回退原始 key" "$MENU_WXML" \
  "sed -i 's|range=\"{{panelSceneLabels}}\"|range=\"{{panelScenes}}\"|' \"$MENU_WXML\"" \
  'range="{{panelScenes}}"'

mutate "M7 预览区块互斥条件失效" "$MENU_WXML" \
  "sed -i 's|wx:if=\"{{panelPreviewText && !panelJsonText}}\"|wx:if=\"{{panelPreviewText}}\"|' \"$MENU_WXML\"" \
  'wx:if="{{panelPreviewText}}"'

mutateGone "M8 载荷映射丢 link 字段" "$MENU_JS" \
  "sed -i '/if (isLink) item.link = String(p.link/d' \"$MENU_JS\"" \
  "if (isLink) item.link = String(p.link"

mutateGone "M9 类型计数被删" "$MENU_JS" \
  "sed -i '/const cmdCount = items.filter/d' \"$MENU_JS\"" \
  "const cmdCount = items.filter"

mutateGone "M10 磁贴 6→5（2列孤钮）" "$MENU_WXML" \
  "sed -i '\|bindtap=\"showTypeGuide\"|,+3d' \"$MENU_WXML\"" \
  'bindtap="showTypeGuide"'

mutate "M11 _sceneName 回退原始 key" "$MENU_JS" \
  "sed -i 's/return hit ? hit.name : this.data.panelScene/return this.data.panelScene/' \"$MENU_JS\"" \
  "return this.data.panelScene$"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
