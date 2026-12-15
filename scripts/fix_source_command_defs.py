# -*- coding: utf-8 -*-
"""
Fix the SOURCE OF TRUTH for the desktop command library:
  server/src/data/commandDefs.js
Replace the 6 hardcoded fake POI/review/location cards with dynamic text.
builtinCommands.json is generated from this file (via commandLibrary.js), so
correcting the source makes the generated desktop seed converge to dynamic text.

Strategy: locate each `  { n: "NAME" ...` line, find its `r: "..."` value
(stopping at the first UNescaped double quote), and swap in the dynamic text.
The dynamic text is written with real newlines then re-encoded to the file's
literal "\n" escape format so the JS stays valid.
"""
import io

SRC = r"E:\Desktop\BOTbuddy\server\src\data\commandDefs.js"

# Logical texts (real newlines). Keep wording aligned with cloud command_defs.js.
NEW = {
    "今天吃什么": (
        "🎲 **今天吃什么（实时·高德地图）**\n"
        "此命令为动态推荐：发送「今天吃什么」后，机器人会按你设置的定位调用高德地图搜索附近美食并推荐，不返回固定示例。\n"
        "📍 先发「定位 你的地址」设置位置，再发「今天吃什么」即可。"
    ),
    "同城便民": (
        "🔧 **便民服务（实时·高德地图）**\n"
        "此命令为动态功能：发送「便民服务」或具体服务名（保洁 / 维修 / 开锁 / 家政 / 搬家 等）后，机器人会按你设置的定位调用高德地图搜索附近服务商，不返回固定示例。\n"
        "📍 先发「定位 你的地址」设置位置，再发服务名即可。"
    ),
    "同城外卖": (
        "🍜 **外卖订餐（实时·高德地图）**\n"
        "此命令为动态功能：发送「外卖 火锅」「外卖 奶茶」等，机器人会按你设置的定位调用高德地图实时搜索附近美食，不返回固定示例。\n"
        "📍 先发「定位 你的地址」设置位置，再发「外卖 火锅」等即可。"
    ),
    "同城定位": (
        "📍 **定位系统（实时·高德地图）**\n"
        "此命令为动态功能：发送「定位 你的地址」设置位置后，机器人会调用高德地图地理编码保存你的坐标，并自动关联天气 / 便民 / 外卖等。发送「我的位置」查看已设位置，发送「清除定位」删除。\n"
        "当前已设置的位置会实时回显，不显示固定示例地址。"
    ),
    "同城评价": (
        "⭐ **服务评价（实时·用户数据）**\n"
        "此命令为动态功能：你提交的服务评价会实时保存在你的账号下，不展示固定示例。\n"
        "💡 提交格式：`评价 服务名 星级 评论内容`\n"
        "• 例：`评价 张记开锁 5 上门快技术好`\n"
        "• 发送「服务列表」查看你已评价的服务。\n"
        "💡 评价成功可获得积分奖励。"
    ),
    "定位系统": (
        "📍 **定位系统（实时·高德地图）**\n"
        "此命令为动态功能：发送「定位 你的地址」设置位置后，机器人会调用高德地图地理编码保存你的坐标，不展示固定示例地址。\n"
        "可用操作：\n"
        "• `定位 新地址` — 更新位置\n"
        "• `定位` — 查看已设位置\n"
        "• `我的位置` — 查看坐标\n"
        "• `清除定位` — 删除位置\n"
        "定位后自动关联天气/便民/外卖等。"
    ),
}


def to_file_str(logical):
    # real newline -> literal backslash-n; double quote -> backslash-quote; backslash -> escaped
    return logical.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def replace_r_in_line(line, name, new_file_str):
    marker = '{ n: "%s"' % name
    if marker not in line:
        return line, False
    ri = line.find('r: "')
    if ri == -1:
        return line, False
    start = ri + 4  # past `r: "`
    i = start
    n = len(line)
    # scan to first unescaped double quote (the r value's closing quote)
    while i < n:
        c = line[i]
        if c == "\\":
            i += 2
            continue
        if c == '"':
            break
        i += 1
    end = i  # index of closing quote
    new_line = line[:start] + new_file_str + line[end:]
    return new_line, True


def main():
    with io.open(SRC, "r", encoding="utf-8") as f:
        lines = f.readlines()

    found = {k: 0 for k in NEW}
    out = []
    for line in lines:
        nl = line
        for name, logical in NEW.items():
            new_line, done = replace_r_in_line(line, name, to_file_str(logical))
            if done:
                found[name] += 1
                nl = new_line
        out.append(nl)

    missing = [k for k, v in found.items() if v != 1]
    for k, v in found.items():
        print("[%s] %s -> %d occurrence(s)" % ("OK" if v == 1 else "WARN", k, v))

    if missing:
        print("ABORT: these were not found exactly once:", missing)
        return

    with io.open(SRC, "w", encoding="utf-8") as f:
        f.writelines(out)
    print("WROTE:", SRC)


if __name__ == "__main__":
    main()
