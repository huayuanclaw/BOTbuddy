#!/usr/bin/env bash
# 变异测试：图片素材库（material-management）
# 铁律：变异测试必须 bash 驱动（node spawn node 会 EBUSY）。
# 做法：备份源码 → 对关键点注入 1 处变异 → 跑守卫 verify-media-material.js
#       → 守卫必须「失败」（非 0 退出）才算捕获到变异 → 还原源码。
# 全绿标准：每个变异都被守卫抓到（guard 退出码 != 0）。
# 运行：bash scripts/mutate-media-material.sh
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API="$ROOT/cloudfunctions/qq-bot-api/qq_api.js"
SCH="$ROOT/cloudfunctions/qq-bot-scheduler/qq_api.js"
WEB="$ROOT/cloudfunctions/qq-bot-webhook/qq_api.js"
IDX="$ROOT/cloudfunctions/qq-bot-api/index.js"
PWXML="$ROOT/miniprogram/pages/admin/material/index/index.wxml"
PWXSS="$ROOT/miniprogram/pages/admin/material/index/index.wxss"
PJS="$ROOT/miniprogram/pages/admin/material/index/index.js"
GUARD="$ROOT/scripts/verify-media-material.js"

# 仅在仓库内临时备份，绝不污染源码；脚本结束强制还原
BAK="$(mktemp -d)"
cp "$API" "$BAK/api.bak"
cp "$SCH" "$BAK/sch.bak"
cp "$WEB" "$BAK/web.bak"
cp "$IDX" "$BAK/idx.bak"
cp "$PWXML" "$BAK/pwxml.bak"
cp "$PWXSS" "$BAK/pwxss.bak"
cp "$PJS" "$BAK/pjs.bak"

restore_all() {
  cp "$BAK/api.bak" "$API"; cp "$BAK/sch.bak" "$SCH"; cp "$BAK/web.bak" "$WEB"; cp "$BAK/idx.bak" "$IDX"
  cp "$BAK/pwxml.bak" "$PWXML"; cp "$BAK/pwxss.bak" "$PWXSS"; cp "$BAK/pjs.bak" "$PJS"
}
cleanup() { restore_all; rm -rf "$BAK"; }
trap cleanup EXIT

# 用 node 做「全量替换」（split/join），与项目铁律一致（.replace 仅换首处不可靠）
mutate() {
  MUT_FILE="$1" FROM="$2" TO="$3" node -e '
    const fs = require("fs");
    const f = process.env.MUT_FILE;
    let s = fs.readFileSync(f, "utf8");
    const from = process.env.FROM, to = process.env.TO;
    if (!s.includes(from)) { console.error("MUT MISS: " + from); process.exit(2); }
    s = s.split(from).join(to);
    fs.writeFileSync(f, s);
  '
}

pass=0; fail=0
# $1=名称 $2=文件 $3=from $4=to
run_one() {
  local name="$1" file="$2" from="$3" to="$4"
  mutate "$file" "$from" "$to"
  if node "$GUARD" >/dev/null 2>&1; then
    echo "❌ 变异未被捕获: $name"
    fail=$((fail + 1))
  else
    echo "✅ 变异被捕获: $name"
    pass=$((pass + 1))
  fi
  # 还原（无论成功失败都还原，保证下一变异在干净源码上）
  restore_all
}

# M1 mediaMarkdown 尺寸写错位置（写在 ] 之外）——复现历史 bug
run_one "mediaMarkdown 尺寸位置错" "$API" \
  "return '![' + alt + w + h + '](' + url + ')'" \
  "return '![' + alt + '](' + w + h + url + ')'"

# M2 上传编排漏掉 complete（拿到 upload_id 却不去 complete 换 image_id）
run_one "uploadMediaImageBufferWith 漏 complete" "$API" \
  "const comp = await completeMediaImageWith(ar, uploadId, etag)" \
  "const comp = {}"

# M3 路由错绑 material/send → material/sent（handler 失联）
run_one "路由 material/send 拼错" "$IDX" \
  "case 'material/send':" \
  "case 'material/sent':"

# M4 上传隔离键被写成定值（跨 bot 串库）
run_one "上传隔离键 botAppId 写成定值" "$IDX" \
  "botAppId: appId, imageId: up.imageId" \
  "botAppId: 'FIXED', imageId: up.imageId"

# M5 createClient 漏暴露 mediaMarkdown（用户 bot 调时报 is not a function）
run_one "createClient 漏暴露 mediaMarkdown" "$API" \
  "prepareMediaImage, completeMediaImage, listMediaImages, deleteMediaImage, uploadMediaImageBuffer, mediaMarkdown," \
  "prepareMediaImage, completeMediaImage, listMediaImages, deleteMediaImage, uploadMediaImageBuffer,"

# M6 字节嗅探把 PNG 认成 JPEG（content_type 与扩展名不一致，COS 会 403）
run_one "嗅探 PNG 误判为 JPEG" "$API" \
  "if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ct: 'image/png', ext: '.png' }" \
  "if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ct: 'image/jpeg', ext: '.jpg' }"


# ── G 组（页面布局契约）变异 ──────────────────────────────────
# M7 磁贴列数改 2（3 个磁贴 ⇒ 末行落孤钮）
run_one "磁贴列数 3→2 造成半行孤钮" "$PWXSS" \
  ".mat-tiles {
  display: grid;
  grid-template-columns: repeat(3, 1fr);" \
  ".mat-tiles {
  display: grid;
  grid-template-columns: repeat(2, 1fr);"

# M8 磁贴 bindtap 指向不存在的方法
run_one "刷新磁贴 bindtap 指向不存在方法" "$PWXML" \
  'bindtap="onRefresh"' \
  'bindtap="refreshList"'

# M9 JS 侧删掉 onCopyAll 定义（WXML 还在调用 ⇒ 点了没反应）
run_one "JS 漏定义 onCopyAll" "$PJS" \
  "  onCopyAll() {" \
  "  _onCopyAllRemoved() {"

# M10 旧全宽绿色按钮复活（回到重排前的丑形态）
run_one "旧全宽绿色 upload-btn 复活" "$PWXML" \
  '    <view class="head-hint">' \
  '    <view class="upload-btn">＋ 上传素材</view>
    <view class="head-hint">'

# M11 WXSS 删掉 .mat-tile-txt（文字样式静默失效）
run_one "WXSS 缺 .mat-tile-txt 定义" "$PWXSS" \
  ".mat-tile-txt {" \
  ".mat-tile-txt-removed {"

# M12 去掉 .stat 的 min-width:0（窄屏会撑破 grid 轨道，回到挤压老问题）
run_one "stat 格子缺 min-width:0" "$PWXSS" \
  "  min-width: 0; /* 关键：" \
  "  min-width: auto; /* 关键："

echo ""
echo "变异测试：$pass 捕获 / $fail 漏捕获"
if [ "$fail" -eq 0 ]; then
  echo "✅ 守卫可有效捕获全部关键变异"
else
  echo "❌ 有 $fail 处变异未被守卫捕获"
  exit 1
fi
