#!/usr/bin/env bash
# 变异测试：频道页 论坛帖子 + DMS 私信（2026-10-22）
# 铁律：变异测试必须 bash 驱动（node spawn node 会 EBUSY）。
# 做法：备份源码 → 对关键点注入 1 处变异 → 跑守卫 verify-channel-forum-dms.js
#       → 守卫必须「失败」（非 0 退出）才算捕获到变异 → 还原源码。
# 全绿标准：每个变异都被守卫抓到（guard 退出码 != 0）。
# 运行：bash scripts/mutate-channel-forum-dms.sh
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API="$ROOT/cloudfunctions/qq-bot-api/qq_api.js"
IDX="$ROOT/cloudfunctions/qq-bot-api/index.js"
PJS="$ROOT/miniprogram/pages/channel/channel.js"
PDATA="$ROOT/miniprogram/pages/channel/channel-data.js"
PWXML="$ROOT/miniprogram/pages/channel/channel.wxml"
PWXSS="$ROOT/miniprogram/pages/channel/channel.wxss"
REQ="$ROOT/miniprogram/utils/request.js"
LOGIN="$ROOT/miniprogram/pages/login/login.js"
GUARD="$ROOT/scripts/verify-channel-forum-dms.js"

# 仅在临时目录备份，绝不污染源码；脚本结束强制还原
BAK="$(mktemp -d)"
cp "$API" "$BAK/api.bak"
cp "$IDX" "$BAK/idx.bak"
cp "$PJS" "$BAK/pjs.bak"
cp "$PDATA" "$BAK/pdata.bak"
cp "$PWXML" "$BAK/pwxml.bak"
cp "$PWXSS" "$BAK/pwxss.bak"
cp "$REQ" "$BAK/req.bak"
cp "$LOGIN" "$BAK/login.bak"

restore_all() {
  cp "$BAK/api.bak" "$API"; cp "$BAK/idx.bak" "$IDX"; cp "$BAK/pjs.bak" "$PJS"
  cp "$BAK/pdata.bak" "$PDATA"; cp "$BAK/pwxml.bak" "$PWXML"; cp "$BAK/pwxss.bak" "$PWXSS"
  cp "$BAK/req.bak" "$REQ"; cp "$BAK/login.bak" "$LOGIN"
}
cleanup() { restore_all; rm -rf "$BAK"; }
trap cleanup EXIT

# 用 node 做「全量替换」（split/join），与项目铁律一致
# ⚠️ 行尾自适应：channel.wxss 是 CRLF，channel.wxml / channel-data.js 是 LF
#    ⇒ 多行锚点必须按目标文件的实际行尾转换，否则 split 永远 MISS（假绿风险）。
mutate() {
  MUT_FILE="$1" FROM="$2" TO="$3" node -e '
    const fs = require("fs");
    const f = process.env.MUT_FILE;
    let s = fs.readFileSync(f, "utf8");
    let from = process.env.FROM, to = process.env.TO;
    if (s.indexOf("\r\n") >= 0) {
      from = from.replace(/\r?\n/g, "\r\n");
      to = to.replace(/\r?\n/g, "\r\n");
    }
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
  restore_all
}

# ── A/B 组：后端链路 ─────────────────────────────────────────
# M1 createDmsSession 少传 source_guild_id（平台会按机器人主频道兜底 ⇒ 归属校验落空）
run_one "createDmsSession 漏 source_guild_id" "$API" \
  "source_guild_id: String(sourceGuildId || '')" \
  "source_guild_id: ''"

# M2 sendDmsMessage 走错路径（把 dms 当成普通频道消息）
run_one "sendDmsMessage 路径写成 /channels" "$API" \
  "'/dms/' + dmsGuildId + '/messages'" \
  "'/channels/' + dmsGuildId + '/messages'"

# M3 撤回私信丢 hidetip（QQ 端会残留下线提示）
run_one "recallDmsMessage 丢 hidetip 参数" "$API" \
  "return apiRequest('DELETE', '/dms/' + dmsGuildId + '/messages/' + encodeURIComponent(messageId) + q)" \
  "return apiRequest('DELETE', '/dms/' + dmsGuildId + '/messages/' + encodeURIComponent(messageId))"

# M4 路由拼错（handler 失联）
run_one "路由 channel/dms_op 拼错" "$IDX" \
  "case 'channel/dms_op':" \
  "case 'channel/dmsop':"

# M5 拆掉显式登录门控（未登录者猜中 guildId 就能借系统机器人发私信）
run_one "删掉 _mybotUser 登录门控" "$IDX" \
  "if (!u0) return fail('未登录', 401)" \
  "if (false) return fail('未登录', 401)"

# M6 不做频道归属校验（跨机器人越权）
run_one "删掉 _verifyChannelAccess 归属校验" "$IDX" \
  "const auth = await _verifyChannelAccess(event, gidForAuth)" \
  "const auth = { ok: true }"

# ── C/D 组：页面侧 ───────────────────────────────────────────
# M7 用未授权的 op=comment 回帖（必报 11253）
run_one "回帖 op 改成未授权的 comment" "$PJS" \
  "op: 'reply'," \
  "op: 'comment',"

# M8 私信发送拿真实频道 ID 顶替私信 guild_id
run_one "私信发送用频道 ID 顶替 dmsGuildId" "$PJS" \
  "dmsGuildId: this.data.dmsGuildId,
      content" \
  "dmsGuildId: this.data.selectedGuildId,
      content"

# M9 tabList 加第 10 项（3 列宫格落半行孤钮）
run_one "tabList 10 项造成孤钮" "$PDATA" \
  "icon: 'mi-send' }" \
  "icon: 'mi-send' },
    { key: 'extra',    name: '冗余项',    icon: 'mi-cube' }"

# ── E 组：输入控件可输入性（2026-10-22「不能填写回复内容」根因）──
# M10 把 textarea 塞回 scroll-view 内 —— 直接复现真机点不动/打不了字
run_one "textarea 塞回 scroll-view 内" "$PWXML" \
  "        </scroll-view>

        <!-- 补充区" \
  "          <textarea class=\"td-reply-area\" value=\"{{threadAppendContent}}\" bindinput=\"onInput\" />
        </scroll-view>

        <!-- 补充区"

# M11 补充区不再是滚动区外的独立区块（类名被改飞）
run_one "补充区 class 名改飞" "$PWXML" \
  '<view class="td-reply">' \
  '<view class="td-reply-wrap">'

# M12 textarea 去掉显式高度（真机渲染 0 高，点不到光标）
run_one "textarea 缺显式高度" "$PWXSS" \
  "  width: 100%;
  height: 116rpx;" \
  "  width: 100%;
  min-height: 0;"

# M13 textarea 去掉 cursor-spacing（键盘弹出遮挡输入框）
run_one "textarea 缺 cursor-spacing" "$PWXML" \
  'maxlength="500"
            cursor-spacing="24"' \
  'maxlength="500"'
# 注：编号 M14 已废弃 —— 它原本变异的是 .td-reply-input 的 line-height，
#     而那个 input（评论 ID）在 2026-10-22 已随「改帖追加」方案整体删除，不再有对应变异点。

# M15 正文区抢回高度（34vh→58vh，小屏顶穿弹窗、回帖区被推出可视区）
run_one "正文区 max-height 回到 58vh" "$PWXSS" \
  "  max-height: 34vh;" \
  "  max-height: 58vh;"

# M16 回帖区允许被压缩（flex 布局下会被挤成 0 高）
run_one "回帖区 flex-shrink 改成 1" "$PWXSS" \
  ".td-reply {
  flex-shrink: 0;" \
  ".td-reply {
  flex-shrink: 1;"

# M17 按钮区允许被压缩（三个按钮被压扁到不可点）
run_one "按钮区 flex-shrink 改成 1" "$PWXSS" \
  ".td-actions {
  display: flex;
  flex-shrink: 0;" \
  ".td-actions {
  display: flex;
  flex-shrink: 1;"

# M18 11253 文案退回「未获授权」（会误导用户去后台找不存在的授权开关）
run_one "11253 文案退回「未获授权」" "$PWXML" \
  "平台未向本应用开放「评论主帖」（11253，应用级，无法自助开通）" \
  "「评论主帖」未获授权（11253）"

# ── 「追加补充」（改帖实现）变异 ──────────────────────────────
# M19 改帖时传 format:1 —— 会把 RichText 帖子降级成纯文本，原格式永久丢失
run_one "改帖传 format 导致 RichText 降级" "$IDX" \
  "await api.updateChannelThread(channelId, postId, { content: newContent })" \
  "await api.updateChannelThread(channelId, postId, { content: newContent, format: 1 })"

# M20 撤掉二次确认（改整篇正文不可逆，误点一次就回不去）
run_one "撤掉追加前的二次确认" "$PJS" \
  "if (!conf) return" \
  "if (false) return"

# M21 追加前不读原帖（直接拿新内容覆盖，原文全丢）
run_one "追加前不读原帖直接覆盖" "$IDX" \
  "const rawThread = await api.getChannelThread(channelId, postId)" \
  "const rawThread = api.getChannelThreadStub(channelId, postId)"

# M22 把评论 ID 输入框加回补充区（死胡同复活）
run_one "评论 ID 输入框复活" "$PWXML" \
  '<textarea class="td-reply-area" value="{{threadAppendContent}}"' \
  '<input class="td-reply-input" value="{{threadReplyCommentId}}" />
          <textarea class="td-reply-area" value="{{threadAppendContent}}"'

# M23 恢复已撤掉的 .td-reply-input 死样式（改了看不见）
run_one ".td-reply-input 死样式复活" "$PWXSS" \
  "/* 2026-10-22：原 .td-reply-input（评论 ID 输入框）样式**已随输入框一起删除**。" \
  ".td-reply-input { height: 68rpx; }
/* 2026-10-22：原 .td-reply-input（评论 ID 输入框）样式**已随输入框一起删除**。"

# ── F 组：接口授权（查询 + 申请）变异 ────────────────────────
# M24 申请路径漏 /demand（当年就是因为这个把整条能力误判成「只能后台人工审核」）
run_one "申请路径漏 /demand 后缀" "$API" \
  "'/guilds/' + guildId + '/api_permission/demand'" \
  "'/guilds/' + guildId + '/api_permission'"

# M25 api_identify 退回字符串（官方要对象，传字符串必 400）
run_one "api_identify 退回字符串" "$API" \
  "    api_identify: {
      path: String(idf.path || ''),
      method: String(idf.method || '')
    }," \
  "    api_identify: String(idf.path || ''),"

# M26 610009 不翻译成「应用级未开放」（用户会以为再点一次就好）
run_one "610009 丢掉人话提示" "$IDX" \
  "if (code === '610009') {" \
  "if (code === '610009XX') {"

# M27 前端 apiIdentify 传字符串
run_one "前端 apiIdentify 传字符串" "$PJS" \
  "apiIdentify: { path: '/channels/{channel_id}/threads/{thread_id}/comment', method: 'POST' }," \
  "apiIdentify: '/channels/{channel_id}/threads/{thread_id}/comment',"

# M28 撤掉申请授权前的二次确认（会白白消耗每天 3 条额度）
run_one "撤掉申请授权的二次确认" "$PJS" \
  "    if (!conf) return
    this.setData({ apiPermBusy: true })
    const res = await api.call('channel/perm_op', {
      op: 'api_perm'," \
  "    this.setData({ apiPermBusy: true })
    const res = await api.call('channel/perm_op', {
      op: 'api_perm',"

# ── G 组：登录态回跳 + 401 提示变异 ──────────────────────────
# M29 回跳地址退回归一化路由（登录后 reLaunch 必报 page not found）
run_one "回跳地址退回归一化路由" "$REQ" \
  "if (rawTop) wx.setStorageSync('__redirect_after_login', '/' + rawTop)" \
  "wx.setStorageSync('__redirect_after_login', '/' + caller)"

# M30 删掉登录页的 _fixRedirect 兜底（历史脏数据 /channel/channel 永远修不好）
run_one "删掉登录页 _fixRedirect 兜底" "$LOGIN" \
  "const target = _fixRedirect(redirectUrl) || '/pages/dashboard/dashboard'" \
  "const target = redirectUrl || '/pages/dashboard/dashboard'"

# M31 callAuto 不再过滤 __authHandled（错误文案会挂到登录页上）
run_one "callAuto 不过滤 __authHandled" "$REQ" \
  "if (res && res.__authHandled) return res" \
  "if (false) return res"

# M32 删掉 api_perm 的登录门控（未登录者可借系统机器人烧授权额度）
run_one "删掉 api_perm 登录门控" "$IDX" \
  "if (!u0) return fail('未登录', 401)" \
  "if (false) return fail('未登录', 401)"

# ── G2 组：登录态失效判定（2026-10-22「刚登录又被踢回登录页」）──
# M33 判定退回「裸词扫 message」旧写法 —— 会让机器人 access_token 报错被当成用户掉登录态
run_one "登录态判定退回裸词 token 扫 message" "$REQ" \
  "  if (_NOT_SESSION_CTX.test(msg)) return false
  return _SESSION_DEAD_MSG.test(msg)" \
  "  return /未登录|登录已过期|token/i.test(msg)"

# M34 不认 401（后端唯一表达会话不可用的方式，丢了就永远不跳登录页）
run_one "判定不再认 code=401" "$REQ" \
  "  if (result.code === 401) return true" \
  "  if (result.code === 401) return false"

# M35 门控诊断日志整串打印 token（token 等同口令，落日志即泄露）
run_one "诊断日志整串打印 token" "$IDX" \
  "' head=' + (_tk ? _tk.slice(0, 6) : '-')" \
  "' head=' + _tk"

# M36 代际校验恒 false —— 退化成「旧会话迟到 401 照样清掉新 token」的原 bug
run_one "代际校验恒 false（迟到 401 又清新 token）" "$REQ" \
  "  return String(curToken || '') !== String(tkSnapshot || '')" \
  "  return false"

# M37 不把 token 快照传进 401 处理链（代际校验变成死代码，定义≠可用）
run_one "不传 tkSnapshot 进 401 处理" "$REQ" \
  "_maybeHandleAuthFail(action, result, callerRoute, tkSnapshot)" \
  "_maybeHandleAuthFail(action, result, callerRoute)"

echo ""
echo "变异测试：$pass 捕获 / $fail 漏捕获"
if [ "$fail" -eq 0 ]; then
  echo "✅ 守卫可有效捕获全部关键变异"
else
  echo "❌ 有 $fail 处变异未被守卫捕获"
  exit 1
fi
