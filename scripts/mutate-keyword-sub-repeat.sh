#!/usr/bin/env bash
# 变异测试：证明 verify-keyword-sub-repeat.js 能抓住「重复维度」相关回归。
# 每个变异：备份 → 注入坏代码 → 跑守卫（必须失败）→ 还原。全部被捕获 ⇒ 守卫有效。
# 惯例：变异必须 bash 驱动（node spawn node 在本沙箱会 EBUSY），文件改写用 node -e 内联完成，
#       守卫作为独立命令调用，不嵌套 spawn。
set -u
cd "$(dirname "$0")/.." || exit 1

JS="miniprogram/pages/subscribe/keyword/index/index.js"
WXML="miniprogram/pages/subscribe/keyword/index/index.wxml"
GUARD="scripts/verify-keyword-sub-repeat.js"

BAK_JS="/tmp/kw_rep_idx.bak"
BAK_WXML="/tmp/kw_rep_wxml.bak"
cp "$JS" "$BAK_JS"
cp "$WXML" "$BAK_WXML"

PASS=0; FAIL=0

mutate_js() {  # $1=变异名  $2=查找串  $3=替换串
  cp "$BAK_JS" "$JS"; cp "$BAK_WXML" "$WXML"
  node -e "const fs=require('fs');const p=process.argv[1];let s=fs.readFileSync(p,'utf8');const a=process.argv[2],b=process.argv[3];if(s.indexOf(a)<0){console.error('未找到变异锚点: '+a);process.exit(2)}s=s.split(a).join(b);fs.writeFileSync(p,s)" "$JS" "$2" "$3"
}
mutate_wxml() {
  cp "$BAK_JS" "$JS"; cp "$BAK_WXML" "$WXML"
  node -e "const fs=require('fs');const p=process.argv[1];let s=fs.readFileSync(p,'utf8');const a=process.argv[2],b=process.argv[3];if(s.indexOf(a)<0){console.error('未找到变异锚点: '+a);process.exit(2)}s=s.split(a).join(b);fs.writeFileSync(p,s)" "$WXML" "$2" "$3"
}
check() {  # $1=变异名
  if node "$GUARD" >/dev/null 2>&1; then
    echo "❌ $1 变异未被守卫捕获（守卫竟通过）"; FAIL=$((FAIL+1))
  else
    echo "✅ $1 变异被守卫捕获"; PASS=$((PASS+1))
  fi
}

# M1：_selectedCronDays 的星期映射写成恒等（丢失 WEEKDAY_CRON_DAYS 映射）→ B2/B3 失真
mutate_js "M1 星期映射恒等" "sel.push(WEEKDAY_CRON_DAYS[i])" "sel.push(i)"
check "M1 星期映射恒等"

# M2：submitAdd 退回旧 cronFromTime（丢掉重复维度）→ C1 失败
mutate_js "M2 提交丢失重复维度" "cronFromTimeRepeat(this.data.addCronTime, this.data.addCronRepeat, this._selectedCronDays())" "cronFromTime(this.data.addCronTime)"
check "M2 提交丢失重复维度"

# M3：editSub 不再解析 repeat（回填丢失重复）→ C3 失败
mutate_js "M3 编辑回填丢失重复" "addCronRepeat: (parseCronTimeRepeat(cron) || { repeat: 0 }).repeat," "addCronRepeat: 0,"
check "M3 编辑回填丢失重复"

# M4：WXML data-rep 第一档写错 → D1 失败
mutate_wxml "M4 重复档位 data-rep 写错" 'data-rep="0"' 'data-rep="X"'
check "M4 重复档位 data-rep 写错"

# M5：WXML 重复选择器 bindtap 拼写错误 → D1 失败
mutate_wxml "M5 重复选择器 bindtap 拼写错误" 'bindtap="onAddCronRepeatTap"' 'bindtap="onAddCronRepeaTap"'
check "M5 重复选择器 bindtap 拼写错误"

# 还原
cp "$BAK_JS" "$JS"; cp "$BAK_WXML" "$WXML"
rm -f "$BAK_JS" "$BAK_WXML"

echo "──────────────────────────────────"
echo "变异测试：$PASS 捕获 / $FAIL 漏网"
[ "$FAIL" -eq 0 ] && echo "✅ 全部变异被守卫捕获" || echo "⚠️ 有变异漏网"
exit "$FAIL"
