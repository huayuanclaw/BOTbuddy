# -*- coding: utf-8 -*-
"""Replace remaining hardcoded fake POI/review cards with dynamic explanations.

Two independent copies must stay in sync:
  - cloudfunctions/qq-bot-api/command_defs.js  (cloud function static r field)
  - desktop/src/data/builtinCommands.json      (desktop local reply field)

Both store reply text as single-line strings with literal backslash-n escapes.
We build search/replace strings from parts so the backslash-n / backslash-quote
sequences stay literally two chars (not interpreted as real escapes).
"""
import io

COMMAND_DEFS = r"E:\Desktop\BOTbuddy\cloudfunctions\qq-bot-api\command_defs.js"
BUILTIN = r"E:\Desktop\BOTbuddy\desktop\src\data\builtinCommands.json"

NL = "\\n"   # literal backslash + n (as stored in the source files)
BQ = "\\\""  # literal backslash + quote (as stored inside JS double-quoted strings)

# ---- 定位系统 ----
old_loc = (
    'r: "📍 **定位系统**' + NL + NL +
    '当前位置：上海市浦东新区张江高科' + NL + NL +
    '可用操作：' + NL +
    '• `定位 新地址` — 更新位置' + NL +
    '• `定位` — 查看已设位置' + NL +
    '• 定位后自动关联天气/便民/外卖等"'
)
new_loc = (
    'r: "📍 **定位系统（实时·高德地图）**' + NL + NL +
    '此命令为动态功能：发送「定位 你的地址」设置位置后，机器人会调用高德地图地理编码保存你的坐标，不展示固定示例地址。' + NL + NL +
    '可用操作：' + NL +
    '• `定位 新地址` — 更新位置' + NL +
    '• `定位` — 查看已设位置' + NL +
    '• `我的位置` — 查看坐标' + NL +
    '• `清除定位` — 删除位置' + NL + NL +
    '定位后自动关联天气/便民/外卖等。"'
)

# ---- 同城评价 / 服务评价 ----
old_eval = (
    'r: "⭐ **服务评价**' + NL + NL +
    '我评过的：' + NL +
    '• 张记开锁 ⭐⭐⭐⭐⭐ ' + BQ + '上门快技术好' + BQ + NL +
    '• 洁美家政 ⭐⭐⭐⭐ ' + BQ + '很仔细' + BQ + NL + NL +
    '💡 格式：`评价 服务名 星级 评论内容`"'
)
new_eval = (
    'r: "⭐ **服务评价（实时·用户数据）**' + NL + NL +
    '此命令为动态功能：你提交的服务评价会实时保存在你的账号下，不展示固定示例。' + NL + NL +
    '💡 提交格式：`评价 服务名 星级 评论内容`' + NL +
    '• 例：`评价 张记开锁 5 上门快技术好`' + NL +
    '• 发送「服务列表」查看你已评价的服务。' + NL + NL +
    '💡 评价成功可获得积分奖励。"'
)

# builtinCommands.json uses "reply": "..." instead of r: "..."
old_loc_j = '"reply": "' + old_loc[len('r: "'):]
new_loc_j = '"reply": "' + new_loc[len('r: "'):]
old_eval_j = '"reply": "' + old_eval[len('r: "'):]
new_eval_j = '"reply": "' + new_eval[len('r: "'):]

def patch(path, pairs):
    with io.open(path, "r", encoding="utf-8") as f:
        data = f.read()
    for old, new in pairs:
        cnt = data.count(old)
        tag = "OK" if cnt == 1 else "WARN"
        print("[%s] %s matched %d time(s)" % (tag, old[:30], cnt))
        if cnt >= 1:
            data = data.replace(old, new)
    with io.open(path, "w", encoding="utf-8") as f:
        f.write(data)
    print("written", path)

patch(COMMAND_DEFS, [(old_loc, new_loc), (old_eval, new_eval)])
patch(BUILTIN, [(old_loc_j, new_loc_j), (old_eval_j, new_eval_j)])
print("DONE")
