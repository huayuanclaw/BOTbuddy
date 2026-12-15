// 守卫：B站频道落地页（hosting/bili.html）两端兼容逻辑
//
// 背景：频道帖里 B站链接只有"一个 URL 能点"。单给 `bilibili://` 手机开 PC 不开；
// 单给 `www.bilibili.com` 则 PC 开、手机 QQ 内置浏览器被拦。唯一两端都通的解法是
// 「自建已备案域名落地页 + 按 UA 分流」：PC 直开网页、手机展示引导卡片（装 App 一键唤起、
// 没装则在手机 QQ 内置浏览器复制链接到系统浏览器看），绝不再下钻被拦截的 bilibili.com。
//
// 本守卫锁死 bili.html 的关键分支，任一处被误删都不报错却悄悄退化成"只通一端"。
//
// 运行：node scripts/verify-bili-landing.js

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const HTML = path.join(ROOT, 'hosting', 'bili.html')

let pass = 0, fail = 0
const fails = []
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; fails.push(name + (extra ? ' → ' + extra : '')); console.log('  ❌ ' + name + (extra ? ' → ' + extra : '')) }
}

let html = ''
try { html = fs.readFileSync(HTML, 'utf8') } catch (e) {
  console.log('  ❌ 找不到 hosting/bili.html：' + e.message)
  process.exit(2)
}

console.log('=== B. B站落地页两端兼容（hosting/bili.html） ===')

// A. 两个目标常量都在：App scheme + 网页（保证既能唤起 App 又能开网页）
check('A1 含 App scheme 目标 bilibili://video/',
  /var app = 'bilibili:\/\/video\/' \+ bvid/.test(html))
check('A2 含网页目标 https://www.bilibili.com/video/',
  /var web = 'https:\/\/www\.bilibili\.com\/video\/' \+ bvid/.test(html))

// B. 按设备分流：PC（非手机）直开网页，且用的是 location.replace（不受内置浏览器拦截）
check('B1 有 PC/桌面判定分支 !isMobile', /if \(!isMobile\)/.test(html))
check('B2 PC 分支用 location.replace(web) 直开网页',
  /if \(!isMobile\)[\s\S]*?location\.replace\(web\)/.test(html),
  '需位于 !isMobile 块内')

// C. 手机端不自动唤起 App：没装 App 时 location.href=scheme 会弹"无法打开"报错、反而挡住引导。
//    改为直接展示引导卡片，由用户主动点「用 B站 App 打开」才唤起（装了的人点一下即可）。
check('C1 手机端不自动调用 goApp() 唤起（避免没装 App 弹"无法打开"报错）',
  !/setTimeout\(function \(\) \{[\s\S]*?goApp\(\)/.test(html))
check('C2 goApp 拼 bilibili:// 原生 scheme（供用户主动点击唤起）',
  /function goApp\(\) \{ if \(bvid\) location\.href = app; \}/.test(html))

// D. 没装 App + 手机 QQ 内置浏览器：webBtn 不下钻 bilibili.com（被拦），改为复制链接 + 引导到系统浏览器
check('D1 内置浏览器下 webBtn 走 copyLink 兜底而非跳 bilibili.com',
  /webBtn\.addEventListener\('click', function \(\) \{[\s\S]*?if \(isInApp\) \{[\s\S]*?copyLink\(\)/.test(html))
check('D2 系统浏览器下 webBtn 才直开 bilibili.com（location.href = web）',
  /webBtn\.addEventListener\('click', function \(\) \{[\s\S]*?else \{[\s\S]*?location\.href = web/.test(html))

// E. 「复制视频链接」终极兜底（内置浏览器也打不开时，复制出去总能用）
check('E1 有复制链接函数 copyLink', /function copyLink\(\)/.test(html))
check('E2 复制走 clipboard 或 execCommand(\'copy\')',
  /navigator\.clipboard\.writeText/.test(html) || /execCommand\('copy'\)/.test(html))
check('E3 页面有「复制视频链接」按钮 copyBtn', /id="copyBtn"/.test(html) && /copyBtn\.addEventListener\('click', copyLink\)/.test(html))

// F. 内置浏览器（QQ/微信/微博等）检测，给出「点右上角在浏览器打开」引导
check('F1 检测内置浏览器 isInApp（QQ/MicroMessenger/Weibo 等）',
  /var isInApp = \/QQ/.test(html) && /MicroMessenger/.test(html) && /UCBrowser/.test(html))
check('F2 内置浏览器时提示「在浏览器打开」',
  /isInApp[\s\S]*?在浏览器打开/.test(html))

// G. 与云函数拼接形态一致：落地页读 ?bvid=，云函数 _chanBiliSafeUrl 拼 ?bvid=
check('G1 落地页读取查询参数 bvid', /q\.get\('bvid'\)/.test(html))

console.log('')
console.log(`共 ${pass + fail} 条断言，失败 ${fail} 条`)
if (fail) {
  console.log('失败项：\n - ' + fails.join('\n - '))
  process.exit(1)
}
console.log('✅ 全部通过')
process.exit(0)
