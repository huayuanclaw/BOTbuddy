#!/usr/bin/env bash
# 变异测试：scripts/verify-admin-only-entries.js
# ─────────────────────────────────────────────────────────────
# 每个变异 = 把「已修好的实现」改回「违规形态」，守卫必须变红。
# 🚨 必须 bash 驱动（node spawn node 会 EBUSY）；每个变异后必还原。
cd "$(dirname "$0")/.." || exit 1

MP=miniprogram
GUARD=scripts/verify-admin-only-entries.js
TMP=.mut-bak

backup() { rm -rf "$TMP"; mkdir -p "$TMP"; for f in "$@"; do mkdir -p "$TMP/$(dirname "$f")"; cp "$f" "$TMP/$f"; done; }
restore() { for f in "$@"; do cp "$TMP/$f" "$f"; done; rm -rf "$TMP"; }

# rep <file> <from> <to>  —— 用 node 做精确字符串替换（不用 sed，避开中文/转义）
rep() {
  node -e '
    const fs=require("fs");
    const [f,from,to]=process.argv.slice(1);
    const s=fs.readFileSync(f,"utf8");
    if(s.indexOf(from)<0){console.error("MUTATION-NOT-APPLIED");process.exit(9)}
    fs.writeFileSync(f,s.split(from).join(to));
  ' "$1" "$2" "$3" || return 9
}

FAIL=0
run_mut() {
  local name="$1"; local expect_section="$2"
  local out; local rc
  out=$(node "$GUARD" 2>&1); rc=$?
  if [ $rc -eq 0 ]; then
    echo "  ❌ [$name] 守卫仍然全绿 ⇒ 变异未被拦截"
    FAIL=$((FAIL+1))
  else
    # 必须是因为「预期的断言」红了，而不是脚本崩了
    if echo "$out" | grep -q "失败"; then
      echo "  ✅ [$name] 守卫变红（$expect_section）"
      echo "$out" | grep "✗" | head -3 | sed 's/^/       /'
    else
      echo "  ❌ [$name] 守卫异常退出但不是断言失败（脚本崩了？）"
      echo "$out" | tail -3 | sed 's/^/       /'
      FAIL=$((FAIL+1))
    fi
  fi
}

echo "════ 变异测试：verify-admin-only-entries ════"

# ── 变异 1：公开入口复活（设置页加回 AI 跳转）→ A 组
backup "$MP/pages/settings/settings.js"
rep "$MP/pages/settings/settings.js" "goPlugins() {" "goAI() { wx.navigateTo({ url: '/pages/ai/ai', fail: () => {} }) },
  goPlugins() {" && run_mut "设置页复活 AI 入口" "A 组：入口唯一性"
restore "$MP/pages/settings/settings.js"

# ── 变异 2：网格改回 4 列（6 钮落半行孤钮）→ B 组
backup "$MP/pages/admin/admin.wxss"
rep "$MP/pages/admin/admin.wxss" "grid-template-columns: repeat(3, 1fr);" "grid-template-columns: repeat(4, 1fr);" && run_mut "快捷网格改 4 列（6 钮不整除）" "B 组：网格整齐"
restore "$MP/pages/admin/admin.wxss"

# ── 变异 3：删掉按钮绑定（方法成死代码）→ C 组
backup "$MP/pages/admin/admin.wxml"
rep "$MP/pages/admin/admin.wxml" 'bindtap="goFlowerData"' 'bindtap="noop"' && run_mut "花卉管理按钮绑定断开" "C 组：三处齐备"
restore "$MP/pages/admin/admin.wxml"

# ── 变异 4：权限判定放宽（=== true → != false）→ D 组
backup "$MP/pages/admin/admin.js"
rep "$MP/pages/admin/admin.js" "res.data.isAdmin === true" "res.data.isAdmin != false" && run_mut "权限判定放宽为 != false" "D 组：门控严格等"
restore "$MP/pages/admin/admin.js"

# ── 变异 5：插片清单加回 AI 入口 → A 组
backup "$MP/utils/slices-manifest.js"
rep "$MP/utils/slices-manifest.js" "  { id: 'broadcast', name: '多群广播台'" "  { id: 'ai', name: 'AI 配置', category: '机器人', icon: '🤖', desc: 'x', entry: '/pages/ai/ai', nav: false, defaultOn: true, locked: false, backend: 'ai', requiresBot: true },
  { id: 'broadcast', name: '多群广播台'" && run_mut "插片中心重新列出 AI 配置" "A 组：插片零残留"
restore "$MP/utils/slices-manifest.js"

# ── 变异 6：AI 悬浮球默认打开 → F 组
backup "$MP/subpackages/huahua/components/aiAssistantFab/aiAssistantFab.js"
rep "$MP/subpackages/huahua/components/aiAssistantFab/aiAssistantFab.js" "enabled: false," "enabled: true," && run_mut "AI 悬浮球默认放行" "F 组：fail-closed"
restore "$MP/subpackages/huahua/components/aiAssistantFab/aiAssistantFab.js"

# ── 变异 7：分销横幅去掉 isAdmin 门控 → G 组
backup "$MP/subpackages/huahua/pages/index/index.wxml"
rep "$MP/subpackages/huahua/pages/index/index.wxml" 'class="distributor-banner" wx:if="{{isAdmin}}"' 'class="distributor-banner"' && run_mut "分销横幅公开可见" "G 组：isAdmin 门控"
restore "$MP/subpackages/huahua/pages/index/index.wxml"

# ── 变异 8：onLoad 改回零参（tab 深链失效）→ H 组
#    注意：用双引号包裹多行（内部源码含单引号 'string'，用单引号包裹会冲突）
backup "$MP/pages/admin/admin.js"
rep "$MP/pages/admin/admin.js" "onLoad(options) {
    this._pendingTab = (options && typeof options.tab === 'string') ? options.tab : ''
    this.checkPermission()
  }" "onLoad() {
    this.checkPermission()
  }" && run_mut "onLoad 改回零参（深链失效）" "H 组：读 options.tab"
restore "$MP/pages/admin/admin.js"

# ── 变异 9：把消费点挪到权限判定之前（绕过门控）→ H 组
backup "$MP/pages/admin/admin.js"
rep "$MP/pages/admin/admin.js" "    this._pendingTab = (options && typeof options.tab === 'string') ? options.tab : ''" "    this._pendingTab = (options && typeof options.tab === 'string') ? options.tab : ''
    this._consumePendingTab()" && run_mut "深链消费抢在权限判定之前" "H 组：先门控后消费"
restore "$MP/pages/admin/admin.js"

# ── 变异 10：去掉 tabs 白名单（乱写 tab 会白屏）→ H 组
backup "$MP/pages/admin/admin.js"
rep "$MP/pages/admin/admin.js" "if (!tab || this.data.tabs.indexOf(tab) < 0) return" "if (!tab) return" && run_mut "去掉 tab 白名单校验" "H 组：白名单"
restore "$MP/pages/admin/admin.js"

# ── 变异 11：switchTab 改回自己 setData activeTab（两套分支走偏）→ H 组
backup "$MP/pages/admin/admin.js"
rep "$MP/pages/admin/admin.js" "    // 落地逻辑统一走 _applyTab（与 onLoad 的 ?tab= 深链共用，避免两套分支走偏）
    this._applyTab(tab)" "    if (tab === this.data.activeTab) return
    this.setData({ activeTab: tab })" && run_mut "switchTab 绕过 _applyTab" "H 组：统一落地"
restore "$MP/pages/admin/admin.js"

echo ""
if [ $FAIL -eq 0 ]; then echo "✅ 变异测试全部拦截（11/11）"; else echo "❌ 有 $FAIL 个变异漏网"; fi
echo "── 还原后复核 ──"
node "$GUARD" > /dev/null 2>&1 && echo "✅ 源码已还原，守卫恢复全绿" || { echo "❌ 还原失败，守卫仍红！"; exit 1; }
exit $FAIL
