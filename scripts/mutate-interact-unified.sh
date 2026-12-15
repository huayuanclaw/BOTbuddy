#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-interact-unified.sh — 变异测试：verify-interact-unified.js 必须全部拦截
#
# 覆盖 15 个变异（P2 统一「互动娱乐」入口，2026-10-20）：
#   M1  _collectSourceModules 禁入过滤删除（第二数据源把运势补回公开页）
#   M2  _buildInteractUnified 禁入过滤删除（统一区又列出运势）
#   M3  BANNED_SOURCE_ENTRIES 清空（禁入清单形同虚设）
#   M4  visibleSlices 去重条件删除（分类区与统一区重复列出）
#   M5  sourceCards 去重条件删除（第二数据源侧重复列出）
#   M6  sliceSelectedList 不合并互动区（搬家丢 chip）
#   M7  setData 丢 interactTotal/interactOnCount（汇总计数断链）
#   M8  truthDare 退回 fallback id（清单 id 丢失 ⇒ 开关/门控失效）
#   M9  goSlice 插片路径 fail 回调改空实现（页面没了静默）
#   M10 goSlice 未知 id 静默 return（脏 id 无反馈）
#   M11 wxml 删群内指令行（状态反馈闭环断裂）
#   M12 wxml 删统一块 wx:if（无互动项时渲染空壳）
#   M13 wxml 进入按钮绕过 goSlice（三路径兜底失效）
#   M14 wxss 删 .iu-status-off 定义（停用态徽标无样式）
#   M15 wxml 删汇总计数文案（区块头计数消失）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-interact-unified.js"
PLUGINS_JS="miniprogram/pages/plugins/plugins.js"
PLUGINS_WXML="miniprogram/pages/plugins/plugins.wxml"
PLUGINS_WXSS="miniprogram/pages/plugins/plugins.wxss"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/miu-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/miu-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/miu-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/miu-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/miu-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/miu-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/miu-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/miu-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-interact-unified：15 个变异 ═══"

# ── js：禁入过滤 / 双源去重 / 映射 / 兜底 ──
# M1：只删 collect 里那行（行尾 return 无注释；build 那行带注释不匹配）
mutateGone "M1 collect 禁入过滤删除（运势经第二数据源回潮）" "$PLUGINS_JS" \
  "sed -i \"/if (BANNED_SOURCE_ENTRIES\\[raw\\]) return\$/d\" \"$PLUGINS_JS\"" \
  "BANNED_SOURCE_ENTRIES\[raw\]) return$"

mutateGone "M2 build 禁入过滤删除（统一区列出运势）" "$PLUGINS_JS" \
  "sed -i \"/公开页不列运势/d\" \"$PLUGINS_JS\"" \
  "公开页不列运势"

mutate "M3 BANNED_SOURCE_ENTRIES 清空（禁入清单形同虚设）" "$PLUGINS_JS" \
  "sed -i \"/^const BANNED_SOURCE_ENTRIES = {/,/^}/c\\\\const BANNED_SOURCE_ENTRIES = {}\" \"$PLUGINS_JS\"" \
  "const BANNED_SOURCE_ENTRIES = {}"

mutate "M4 visibleSlices 去重条件删除（分类区重复列出互动项）" "$PLUGINS_JS" \
  "sed -i \"s/slices.SLICES.filter(s => !s.hidden && !interactEntries\\[_normEntry(s.entry)\\])/slices.SLICES.filter(s => !s.hidden)/\" \"$PLUGINS_JS\"" \
  "slices.SLICES.filter(s => !s.hidden)"

mutate "M5 sourceCards 去重条件删除（第二数据源侧重复列出）" "$PLUGINS_JS" \
  "sed -i \"s/!sliceEntries\\[m.entry\\] && !interactEntries\\[m.entry\\]/!sliceEntries[m.entry]/\" \"$PLUGINS_JS\"" \
  "!sliceEntries\[m.entry\])"

mutateGone "M6 sliceSelectedList 不合并互动区（搬家丢 chip）" "$PLUGINS_JS" \
  "sed -i \"s/interactUnified.filter(c => !c.lockedOn && c.on)/[]/\" \"$PLUGINS_JS\"" \
  "interactUnified.filter(c => !c.lockedOn && c.on)"

mutateGone "M7 setData 丢 interactTotal/interactOnCount（汇总计数断链）" "$PLUGINS_JS" \
  "sed -i \"/interactTotal: interactUnified.length,/d\" \"$PLUGINS_JS\"" \
  "interactTotal: interactUnified.length"

mutate "M8 truthDare 退回 fallback id（清单 id 丢失）" "$PLUGINS_JS" \
  "sed -i \"s/id: slice ? slice.id : ('interact-' + it.id),/id: 'interact-' + it.id,/\" \"$PLUGINS_JS\"" \
  "id: 'interact-' + it.id,"

# M9：只改第一处（插片路径）的 fail 回调为空实现；0,/re/ 是 GNU sed 扩展
mutate "M9 goSlice 插片路径 fail 回调改空实现（页面没了静默）" "$PLUGINS_JS" \
  "sed -i \"0,/fail: () => wx.showToast({ title: '页面暂不可用', icon: 'none' })/s//fail: () => {}/\" \"$PLUGINS_JS\"" \
  "fail: () => {}"

# M10：gone 必须带完整代码模式——goSlice 上方注释也写着「未找到该功能入口」，
#      裸词会被注释掩护（既有教训：proof/gone 不能选文件别处也存在的字符串）
mutateGone "M10 goSlice 未知 id 静默 return（脏 id 无反馈）" "$PLUGINS_JS" \
  "sed -i \"s/wx.showToast({ title: '未找到该功能入口', icon: 'none' })/return/\" \"$PLUGINS_JS\"" \
  "showToast({ title: '未找到该功能入口'"

# ── wxml ──
mutateGone "M11 wxml 删群内指令行（状态反馈闭环断裂）" "$PLUGINS_WXML" \
  "sed -i \"/群内指令：/d\" \"$PLUGINS_WXML\"" \
  "群内指令"

mutateGone "M12 wxml 删统一块 wx:if（无互动项时渲染空壳）" "$PLUGINS_WXML" \
  "sed -i \"s/ wx:if=\\\"{{interactUnified.length>0}}\\\"//\" \"$PLUGINS_WXML\"" \
  "interactUnified.length>0"

mutate "M13 wxml 进入按钮绕过 goSlice（三路径兜底失效）" "$PLUGINS_WXML" \
  "sed -i \"s/bindtap=\\\"goSlice\\\" data-id=\\\"{{item.id}}\\\">进入/bindtap=\\\"navDirect\\\" data-id=\\\"{{item.id}}\\\">进入/\" \"$PLUGINS_WXML\"" \
  "bindtap=\"navDirect\" data-id=\"{{item.id}}\""

mutateGone "M15 wxml 删汇总计数文案（区块头计数消失）" "$PLUGINS_WXML" \
  "sed -i \"s/{{interactOnCount}}\\/{{interactTotal}} 项已启用/项已启用/\" \"$PLUGINS_WXML\"" \
  "{{interactOnCount}}"

# ── wxss ──
mutateGone "M14 wxss 删 .iu-status-off 定义（停用态徽标无样式）" "$PLUGINS_WXSS" \
  "sed -i \"/^\\\\.iu-status-off {/,/^}/d\" \"$PLUGINS_WXSS\"" \
  ".iu-status-off"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
