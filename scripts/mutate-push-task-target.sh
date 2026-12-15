#!/usr/bin/env bash
# 变异测试：verify-push-task-target.js —— 每条断言都必须「被改坏就报红」，
# 否则守卫只是假绿（MEMORY 铁律：改守卫必配变异；node spawn node 会 EBUSY ⇒ 由 bash 逐个驱动）。
#
# 用法：bash scripts/mutate-push-task-target.sh
# 判据：每个变异都必须让守卫退出码 ≠ 0，且报错的是**预期的**那条断言（不能靠别的断言顺带报红）。
set -u
cd "$(dirname "$0")/.."

JS=miniprogram/pages/subscribe/push/index.js
WXML=miniprogram/pages/subscribe/push/index.wxml
GUARD=scripts/verify-push-task-target.js
BAK=$(mktemp -d)
cp "$JS" "$BAK/index.js"
cp "$WXML" "$BAK/index.wxml"
restore() { cp "$BAK/index.js" "$JS"; cp "$BAK/index.wxml" "$WXML"; }
trap restore EXIT

P=0
F=0

# case_run 名称 文件 原文 替换为 预期报红的断言前缀
case_run() {
  local name="$1" file="$2" old="$3" new="$4" expect="$5"
  restore
  if ! node -e '
    const fs = require("fs")
    const [f, o, n] = process.argv.slice(1)
    const s = fs.readFileSync(f, "utf8")
    const i = s.indexOf(o)
    if (i < 0) { console.error("TARGET NOT FOUND"); process.exit(2) }
    fs.writeFileSync(f, s.slice(0, i) + n + s.slice(i + o.length))
  ' "$file" "$old" "$new"; then
    echo "  ⚠️  $name：变异目标未找到（基线代码已变，需同步本脚本）"
    F=$((F + 1)); return
  fi
  local out code
  out=$(node "$GUARD" 2>&1); code=$?
  if [ "$code" -ne 0 ] && printf '%s' "$out" | grep -qF "$expect"; then
    echo "  ✅ $name → 戳穿（$expect 报红）"
    P=$((P + 1))
  else
    echo "  ❌ $name → 变异后守卫仍绿，或报红的是别的断言（exit=$code）"
    printf '%s\n' "$out" | grep -E '❌' | head -4
    F=$((F + 1))
  fi
  restore
}

echo "════ 变异测试 · 定时任务列表目标可见性 / 编辑入口 ════"

# 1. 列表行不再产出目标真名
case_run "M1 删 _taskRow 的 targetDetail" "$JS" \
  "      targetDetail: this._targetDetail(t)," "" "❌ A1 _taskRow 产出 targetDetail"

# 2. 模板不渲染真名（JS 算了也白算）
case_run "M2 删 wxml 的 item.targetDetail 渲染" "$WXML" \
  '<text class="push-item-target" wx:if="{{item.targetDetail}}">🎯 {{item.targetDetail}}</text>' "" \
  "❌ A2 wxml 渲染 item.targetDetail"

# 3. 群列表到齐后不重算（首屏停在 ID 尾号）
case_run "M3 loadGroups 不再重算目标名" "$JS" \
  "      }, () => { this.loadSubscribes(); this._refreshTaskTargets() })" \
  "      }, () => this.loadSubscribes())" \
  "❌ A4 loadGroups"

# 4. 私聊列表到齐后不重算
case_run "M4 loadPushC2C 不再重算目标名" "$JS" \
  "        pushC2CLoading: false,
      })
      this._refreshTaskTargets()" \
  "        pushC2CLoading: false,
      })" \
  "❌ A4 loadPushC2C"

# 5. 频道列表到齐后不重算
case_run "M5 loadPushChannels 不再重算目标名" "$JS" \
  "        pushChannelError: (res && !res.ok)
          ? _resText(res, '加载频道列表失败')
          : (chans.length ? '' : '当前机器人没有可推送的子频道（仅「文字」「论坛」支持）：请先到「频道」页点「同步频道」'),
      })
      this._refreshTaskTargets()" \
  "        pushChannelError: (res && !res.ok)
          ? _resText(res, '加载频道列表失败')
          : (chans.length ? '' : '当前机器人没有可推送的子频道（仅「文字」「论坛」支持）：请先到「频道」页点「同步频道」'),
      })" \
  "❌ A4 loadPushChannels"

# 6. 删掉「任务记录自带群名」兜底（首屏就没真名可显示）
case_run "M6 删 groupName 兜底" "$JS" \
  "|| (gids.length === 1 && recGroupName && recGroupName !== String(id) ? recGroupName : '')" \
  "|| (1 ? '' : '')" \
  "❌ A5 群名兜底真的接在群名解析上"

# 7. 编辑提交体偷偷带上目标（会把多群任务清成单群 —— 最危险的一条）
case_run "M7 编辑提交体带上 targetGroups" "$JS" \
  "const payload = { id: this.data.editingTaskId, source: this._buildPushSource() }" \
  "const payload = { id: this.data.editingTaskId, source: this._buildPushSource(), targetGroups: this._pushTargets() }" \
  "❌ A8 编辑提交体仍然只有"

# 8. ID 尾号退化（不再截断 ⇒ 32 位 openid 原样糊在卡片上）
case_run "M8 _idTail 不再截断" "$JS" \
  "  return s.length > 10 ? '…' + s.slice(-6).toUpperCase() : s" \
  "  return s" \
  "❌ B 单群 · 都没有"

echo "──────────────────────────────────────"
echo "变异 $((P + F)) 个：戳穿 $P / 存活 $F"
if [ "$F" -ne 0 ]; then
  echo "❌ 有变异未被戳穿 ⇒ 守卫存在假绿，必须修守卫"
  exit 1
fi
echo "✅ 全部 $P 个变异均被戳穿（守卫有效）"
