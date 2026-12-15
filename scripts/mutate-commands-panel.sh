#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-commands-panel.sh — 变异测试：verify-commands-panel.js 必须全部拦截
#
# 覆盖 11 个变异：
#   M1  addCmd 24 上限门失效（比较值改 9999）
#   M2  saveCmd 8 字名称校验失效（阈值改 999）
#   M3  _buildPanelItems 不过滤停用模块（整模块沉底命令漏进面板）
#   M4  _buildPanelItems 删置顶排序（常用前置失效）
#   M5  pushPanelToQQ 删超 24 阻止（超出平台硬上限也下发）
#   M6  超限确认「返回修改」不 return（取消仍下发）
#   M7  pushPanelToQQ 场景写死 group（picker 成摆设）
#   M8  wxml 删「指令面板」入口按钮
#   M9  data 不暴露 QQ_PANEL_SCENES（wxml picker range 空）
#   M10 _buildPanelItems over 标记写死 false（超限不标红）
#   M11 togglePanelPin 不持久化 pinned（置顶点了没用）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-commands-panel.js"
CMDS_JS="miniprogram/pages/commands/commands.js"
CMDS_WXML="miniprogram/pages/commands/commands.wxml"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mcp-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mcp-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mcp-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mcp-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mcp-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mcp-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mcp-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mcp-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-commands-panel：11 个变异 ═══"

mutate "M1 addCmd 24 上限门失效（阈值 9999）" "$CMDS_JS" \
  "sed -i 's/(this.data.cmdCustomTotal || 0) >= QQ_PANEL_TOTAL_MAX/(this.data.cmdCustomTotal || 0) >= 9999/' \"$CMDS_JS\"" \
  ">= 9999"

mutate "M2 saveCmd 8 字校验失效（阈值 999）" "$CMDS_JS" \
  "sed -i 's/name.length > QQ_PANEL_NAME_MAX/name.length > 999/' \"$CMDS_JS\"" \
  "name.length > 999"

mutateGone "M3 不过滤停用模块" "$CMDS_JS" \
  "sed -i '/if (m.enabled === false) continue/d' \"$CMDS_JS\"" \
  "if (m.enabled === false) continue"

mutateGone "M4 删置顶排序（常用前置失效）" "$CMDS_JS" \
  "sed -i '/items.sort((a, b) => (b.pinned ? 1 : 0)/d' \"$CMDS_JS\"" \
  "items.sort((a, b) => (b.pinned ? 1 : 0)"

mutate "M5 删超 24 阻止" "$CMDS_JS" \
  "sed -i 's/items.length > QQ_PANEL_TOTAL_MAX/items.length > 9999/' \"$CMDS_JS\"" \
  "items.length > 9999"

mutateGone "M6 超限确认取消不 return" "$CMDS_JS" \
  "sed -i '/if (!goOn) return/d' \"$CMDS_JS\"" \
  "if (!goOn) return"

mutate "M7 场景写死 group（picker 摆设）" "$CMDS_JS" \
  "sed -i 's/const scene = QQ_PANEL_SCENES\\[this.data.panelSceneIdx\\] || QQ_PANEL_SCENES\\[0\\]/const scene = QQ_PANEL_SCENES[0]/' \"$CMDS_JS\"" \
  "const scene = QQ_PANEL_SCENES\[0\]"

mutate "M8 wxml 删指令面板入口按钮" "$CMDS_WXML" \
  "sed -i 's|bindtap=\"openPanelPreview\"|bindtap=\"openPanelPreviewX\"|' \"$CMDS_WXML\"" \
  'openPanelPreviewX'

mutateGone "M9 data 不暴露 QQ_PANEL_SCENES" "$CMDS_JS" \
  "sed -i '/QQ_PANEL_SCENES: QQ_PANEL_SCENES,/d' \"$CMDS_JS\"" \
  "QQ_PANEL_SCENES: QQ_PANEL_SCENES,"

mutate "M10 over 标记写死 false" "$CMDS_JS" \
  "sed -i 's/over: name.length > QQ_PANEL_NAME_MAX,/over: false,/' \"$CMDS_JS\"" \
  "over: false,"

mutateGone "M11 togglePanelPin 不持久化 pinned" "$CMDS_JS" \
  "sed -i '/this.setData({ panelSortPinned: pinned })/d' \"$CMDS_JS\"" \
  "this.setData({ panelSortPinned: pinned })"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
