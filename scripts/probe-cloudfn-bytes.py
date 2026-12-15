#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
scripts/probe-cloudfn-bytes.py —— 云函数「字节级判活」探针

用途：判定「线上跑的代码 == 我本地这份代码」。比「复跑探针 2~3 次看新文案」更硬 ——
      后者是概率判定，运气差时会把「部署没生效（命中旧热容器）」误判成生效。

🔴 为什么不用 PowerShell（skill 里的原写法）：本机 PowerShell 会话把
   `Add-Type`（System.IO.Compression）与 `Expand-Archive` 的调用拦掉了
   （安全策略 + 进度条污染 stdout），实测不可用。Python 标准库 zipfile 一次到底。

用法：
  1) 先取下载地址（MCP）：
       queryFunctions { action: 'getFunctionDownloadUrl', functionName: 'qq-bot-webhook' }
     ⚠️ 首次调用常返回**空 downloadUrl**（刚部署完 URL 未生成）→ 原样重试一次即得。
     ⚠️ downloadUrl 是带签名的**临时 COS 链接**：别落盘外传、别写进仓库、别贴聊天。

  2) 下载（Git Bash）：
       curl -s -m 120 -o "$TEMP/qqw.zip" "<downloadUrl>"

  3) 比对：
       python scripts/probe-cloudfn-bytes.py "$TEMP/qqw.zip" \
         <项目>/cloudfunctions/qq-bot-webhook index.js group_tools.js

  判据：`RESULT = ALL MATCH`。MISMATCH / LOCAL MISSING 都说明线上与本地不是同一份。

  4) 清理：删掉本地 zip（$TEMP 下的临时文件）。
"""
import sys
import os
import zipfile
import hashlib


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    zip_path = sys.argv[1]
    local_dir = sys.argv[2]
    targets = sys.argv[3:] or ['index.js']

    if not os.path.exists(zip_path):
        print('ZIP NOT FOUND: ' + zip_path)
        return 2

    z = zipfile.ZipFile(zip_path)
    names = z.namelist()
    print('entries = %d' % len(names))

    ok_all = True
    checked = 0
    for n in names:
        base = os.path.basename(n)
        norm = n.replace('\\', '/')
        if base not in targets or 'node_modules' in norm:
            continue
        checked += 1
        data = z.read(n)
        h = hashlib.sha256(data).hexdigest()
        local = os.path.join(local_dir, base)
        if not os.path.exists(local):
            print('%s LOCAL MISSING -> %s' % (base, local))
            ok_all = False
            continue
        lh = hashlib.sha256(open(local, 'rb').read()).hexdigest()
        same = (h == lh)
        ok_all = ok_all and same
        print('%-16s online=%s %dB | local=%s %dB | MATCH=%s' % (
            base, h[:16], len(data), lh[:16], os.path.getsize(local), same))
        # 顺手打印几个「新旧可辨识」的符号计数，便于确认线上是哪个版本
        if base in ('group_tools.js', 'index.js'):
            s = data.decode('utf-8', 'replace')
            print('   subscribeCenter=%d  订阅启停=%d  管理订阅=%d  完整交互在=%d' % (
                s.count('subscribeCenter'), s.count('订阅启停'),
                s.count('管理订阅'), s.count('完整交互在')))
            print('   targetC2C=%d  task/c2c_targets=%d' % (
                s.count('targetC2C'), s.count('task/c2c_targets')))

    if not checked:
        print('未在包内找到目标文件：%s' % targets)
        print('提示：函数包根目录已自带 index.js；若不确定结构可先 zipfile.namelist() 看一眼。')
        return 1
    print('RESULT = %s' % ('ALL MATCH' if ok_all else 'MISMATCH'))
    return 0 if ok_all else 1


if __name__ == '__main__':
    sys.exit(main())
