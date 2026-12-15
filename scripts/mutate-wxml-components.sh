#!/usr/bin/env bash
# 变异测试：WXML 组件引用完整性守卫（scripts/verify-wxml-components.js）
# 铁律：变异测试必须 bash 驱动（node spawn node 会 EBUSY）。
# 做法：备份 → 注入 1 处变异 → 跑守卫 → 守卫必须失败（非 0）才算捕获 → 还原。
# ⚠️ 不用「函数名当参数传」的写法：bash 函数里的 $1..$3 与 mutate 的位置参数容易互相污染，
#    上一版就是因此让 M2/M3 假报「未捕获」（守卫单独手动跑明明是红的）。这里改成逐段内联。
# 运行：bash scripts/mutate-wxml-components.sh
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MP="$ROOT/miniprogram"
GUARD="$ROOT/scripts/verify-wxml-components.js"

J1="$MP/pages/admin/announcement/index/index.json"   # 含 usingComponents(empty-state)
W1="$MP/pages/login/login.wxml"
L1="$MP/pages/lottery/lottery.js"

BAK="$(mktemp -d)"
cp "$J1" "$BAK/j1.bak"; cp "$W1" "$BAK/w1.bak"; cp "$L1" "$BAK/l1.bak"
restore_all() { cp "$BAK/j1.bak" "$J1"; cp "$BAK/w1.bak" "$W1"; cp "$BAK/l1.bak" "$L1"; }
cleanup() { restore_all; rm -rf "$BAK"; }
trap cleanup EXIT

pass=0; fail=0
verdict() { # $1=名称
  if node "$GUARD" >/dev/null 2>&1; then
    echo "❌ 变异未被捕获: $1"; fail=$((fail + 1))
  else
    echo "✅ 变异被捕获: $1"; pass=$((pass + 1))
  fi
  restore_all
}
# 行尾自适应替换（channel.wxss 是 CRLF 的前车之鉴）
rep() { # $1=file $2=from $3=to
  F="$1" A="$2" B="$3" node -e '
    const fs=require("fs");const f=process.env.F;
    let s=fs.readFileSync(f,"utf8"),a=process.env.A,b=process.env.B;
    if(s.indexOf("\r\n")>=0){a=a.replace(/\r?\n/g,"\r\n");b=b.replace(/\r?\n/g,"\r\n");}
    if(!s.includes(a)){console.error("MUT MISS: "+a);process.exit(2);}
    fs.writeFileSync(f,s.split(a).join(b));
  ' || { echo "⚠ 锚点未命中，跳过"; return 1; }
}

echo "── M1: WXML 使用小程序不存在的 HTML 标签（wx://not-found 的典型来源）──"
printf '\n<span>测试</span>\n' >> "$W1"
verdict "WXML 使用不存在的 <span> 标签"

echo "── M2: usingComponents 指向不存在的组件路径 ──"
if rep "$J1" '"empty-state"' '"empty-state", "ghost-comp": "/components/__not_exist__/index"'; then
  verdict "usingComponents 指向不存在路径"
else
  fail=$((fail + 1)); restore_all
fi

echo "── M3: 页面 js 的 Page() 被注释掉（框架认了注册却拿不到定义）──"
# ⚠️ 这里刻意与 M1/M2 不同：必须内联（与手动验证完全一致的命令），
#    经 rep() 传参时实测变异没落到文件上（守卫仍绿），而手动同样命令却是红的 ⇒ 别再用 rep。
L1="$L1" node -e '
  const fs=require("fs");const f=process.env.L1;
  let s=fs.readFileSync(f,"utf8");
  if(!s.includes("Page({")){console.error("MUT MISS: Page({");process.exit(2);}
  fs.writeFileSync(f, s.split("Page({").join("// Page({"));
  console.log("  变异写入: Page( 出现次数 =", (fs.readFileSync(f,"utf8").match(/\bPage\s*\(/g)||[]).length);
'
verdict "页面 js 无 Page() 定义（空壳页）"

echo ""
echo "变异测试：$pass 捕获 / $fail 漏捕获"
if [ "$fail" -eq 0 ]; then
  echo "✅ 守卫可有效捕获全部关键变异"
else
  echo "❌ 存在漏捕获，守卫不可信"
  exit 1
fi
