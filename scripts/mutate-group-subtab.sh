#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-group-subtab.sh — 变异测试：verify-group-subtab.js 必须全部拦截
#
# 覆盖 12 个变异（2026-10-22 磁贴改造后重写）：
#   M1  删一个磁贴（recall → 普通磁贴 9→8，数量/集合双挂）
#   M2  断群工具绑定（bindtap 改名 → WIDE_RE 匹配不到）
#   M3  switchTab 删 welcome 加载分支（切 Tab 不拉数据）
#   M4  switchTab 删 activeTab 落地（切 Tab 界面不变）
#   M5  recall 分支删 loadRecallCandidates（已选群不自动拉历史）
#   M6  磁贴高亮判断值改错（list 磁贴判断 info → 「点群列表高亮群信息」静默错位）
#   M7  data-tab 复制粘贴重复（sendmsg 改成 events → 集合缺项 + 重复）
#   M8  删全局 .tab-cell-wide 的 grid-column（群工具不再整宽）
#   M9  删全局 .tab-grid（连坐自证必须挂）
#   M10 删 tools「无需加载」注释（分派表意图丢失）
#   M11 gsub 回潮（往 group.wxml 加回 gsub-bar → 反向锁挂）
#   M12 全局列数 3→4（普通磁贴 9 % 4 ≠ 0，半行孤钮）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-group-subtab.js"
GROUP_WXML="miniprogram/pages/group/group.wxml"
GROUP_JS="miniprogram/pages/group/group.js"
APP_WXSS="miniprogram/app.wxss"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mgs-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mgs-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mgs-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mgs-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mgs-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mgs-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mgs-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mgs-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-group-subtab：12 个变异 ═══"

# M1：整块删 recall 磁贴（4 行）
mutateGone "M1 删 recall 磁贴（9→8）" "$GROUP_WXML" \
  "sed -i '/data-tab=\"recall\"/,+3d' \"$GROUP_WXML\"" \
  'data-tab="recall"'

# M2：断群工具绑定
mutate "M2 断群工具磁贴绑定" "$GROUP_WXML" \
  "sed -i 's|bindtap=\"switchTab\" data-tab=\"tools\"|bindtap=\"switchTabX\" data-tab=\"tools\"|' \"$GROUP_WXML\"" \
  'bindtap="switchTabX"'

mutateGone "M3 switchTab 删 welcome 加载分支" "$GROUP_JS" \
  "sed -i \"/if (tab === 'welcome') this.loadWelcomes()/d\" \"$GROUP_JS\"" \
  "if (tab === 'welcome') this.loadWelcomes()"

mutateGone "M4 switchTab 删 activeTab 落地" "$GROUP_JS" \
  "sed -i '/this.setData({ activeTab: tab })/d' \"$GROUP_JS\"" \
  "activeTab: tab }"

mutateGone "M5 recall 分支删 loadRecallCandidates 调用" "$GROUP_JS" \
  "sed -i '/if (this.data.recallForm.groupId) this.loadRecallCandidates()/d' \"$GROUP_JS\"" \
  "if (this.data.recallForm.groupId) this.loadRecallCandidates()"

# M6：高亮判断值与 data-tab 错位（真实故障类型）
mutate "M6 磁贴高亮判断值改错（list→info）" "$GROUP_WXML" \
  "sed -i \"s|class=\\\"tab-cell {{activeTab==='list'?'is-active':''}}\\\"|class=\\\"tab-cell {{activeTab==='info'?'is-active':''}}\\\"|\" \"$GROUP_WXML\"" \
  "tab-cell {{activeTab==='info'?'is-active':''}}"

# M7：data-tab 复制粘贴重复
mutate "M7 data-tab 重复（sendmsg→events）" "$GROUP_WXML" \
  "sed -i 's|data-tab=\"sendmsg\"|data-tab=\"events\"|' \"$GROUP_WXML\"" \
  'data-tab="events">'

# M8：删全局整宽样式里的 grid-column
mutateGone "M8 删 .tab-cell-wide 的 grid-column" "$APP_WXSS" \
  "sed -i '/grid-column: 1 \\/ -1;/d' \"$APP_WXSS\"" \
  "grid-column: 1 / -1"

mutateGone "M9 删全局 .tab-grid（连坐自证必须挂）" "$APP_WXSS" \
  "sed -i '/^\\.tab-grid {/,/^}/d' \"$APP_WXSS\"" \
  ".tab-grid {"

mutateGone "M10 删 tools 无需加载注释" "$GROUP_JS" \
  "sed -i '/tools Tab 现在是 4 个分类入口卡片，无需动态加载数据/d' \"$GROUP_JS\"" \
  "tools Tab 现在是 4 个分类入口卡片"

# M11：gsub 形态回潮（双形态并存）
mutate "M11 gsub 回潮（加回横向 pills）" "$GROUP_WXML" \
  "sed -i 's|<view class=\"tab-grid\">|<view class=\"tab-grid\"></view>\\n  <view class=\"gsub-bar\">|' \"$GROUP_WXML\"" \
  'class="gsub-bar"'

# M12：列数 3→4（9 % 4 ≠ 0）—— 只改 .tab-grid 块内，防命中别的网格
mutate "M12 列数 3→4（9%4≠0 半行孤钮）" "$APP_WXSS" \
  "sed -i '/^\\.tab-grid {/,/^}/ s/repeat(3, 1fr)/repeat(4, 1fr)/' \"$APP_WXSS\"" \
  "repeat(4, 1fr)"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
