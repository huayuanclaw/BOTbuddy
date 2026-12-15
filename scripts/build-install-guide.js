'use strict'
// 生成「最终用户版」安装指引：单文件 HTML，CSS 与 logo 全部内联，双击即可离线查看。
// 用法：node scripts/build-install-guide.js
// 产物：desktop/release/BOTbuddy 安装指引.html（与安装包同目录，方便一起交付）

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const LOGO = path.join(ROOT, 'desktop', 'src', 'assets', 'botbuddy-logo.jpg')
const OUT = path.join(ROOT, 'desktop', 'release', 'BOTbuddy 安装指引.html')

const logoB64 = fs.readFileSync(LOGO).toString('base64')

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>BOTbuddy 桌面版 · 安装指引</title>
<style>
  :root{
    --bg:#f5f6fb; --card:#ffffff; --ink:#1f2333; --sub:#636a80; --line:#e7e9f2;
    --brand:#5b5bd6; --brand2:#8a5cf0; --brand-soft:#eef0ff; --ok:#1a9d6b; --ok-soft:#e7f7f0;
    --warn:#b06a00; --warn-soft:#fff5e2; --shadow:0 8px 30px rgba(40,44,90,.08);
  }
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
    background:linear-gradient(160deg,#eef0ff 0%,#f5f6fb 32%,#f7f8fc 100%);
    color:var(--ink);line-height:1.7;padding:32px 16px 64px;-webkit-font-smoothing:antialiased}
  .wrap{max-width:860px;margin:0 auto}
  .hero{text-align:center;padding:24px 16px 40px}
  .hero img{width:96px;height:96px;border-radius:26px;object-fit:cover;box-shadow:0 12px 30px rgba(91,91,214,.35);margin-bottom:20px}
  .hero h1{font-size:30px;letter-spacing:.5px;margin-bottom:8px}
  .hero .grad{background:linear-gradient(90deg,var(--brand),var(--brand2));-webkit-background-clip:text;background-clip:text;color:transparent}
  .hero p{color:var(--sub);font-size:15px}
  .badge{display:inline-block;margin-top:14px;padding:6px 16px;border-radius:999px;background:var(--brand-soft);
    color:var(--brand);font-size:13px;font-weight:600}
  .card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:26px 28px;
    margin-bottom:20px;box-shadow:var(--shadow)}
  .card h2{font-size:19px;margin-bottom:18px;display:flex;align-items:center;gap:10px}
  .card h2 .n{width:28px;height:28px;border-radius:9px;background:linear-gradient(135deg,var(--brand),var(--brand2));
    color:#fff;font-size:14px;display:flex;align-items:center;justify-content:center;font-weight:700;flex:none}
  .spec{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px}
  .spec .item{background:#fafbff;border:1px solid var(--line);border-radius:12px;padding:14px 16px}
  .spec .item .k{font-size:12px;color:var(--sub);margin-bottom:4px}
  .spec .item .v{font-size:15px;font-weight:600}
  .none{background:var(--ok-soft);border:1px solid #cfeede;border-radius:14px;padding:18px 20px}
  .none .lead{color:var(--ok);font-weight:700;font-size:16px;margin-bottom:10px}
  .chips{display:flex;flex-wrap:wrap;gap:8px}
  .chip{background:#fff;border:1px solid #cfe8db;border-radius:999px;padding:5px 13px;font-size:13px;color:#215c43}
  .chip b{text-decoration:line-through;color:#8aa096;font-weight:500;margin-right:4px}
  .steps{counter-reset:s}
  .step{display:flex;gap:16px;padding:14px 0;border-bottom:1px dashed var(--line)}
  .step:last-child{border-bottom:none}
  .step .num{counter-increment:s;flex:none;width:34px;height:34px;border-radius:50%;
    background:var(--brand-soft);color:var(--brand);font-weight:700;display:flex;align-items:center;justify-content:center}
  .step .num::before{content:counter(s)}
  .step .txt b{display:block;font-size:15px;margin-bottom:2px}
  .step .txt span{color:var(--sub);font-size:14px}
  .note{background:var(--brand-soft);border-left:4px solid var(--brand);border-radius:0 12px 12px 0;
    padding:14px 18px;font-size:14px;color:#3a3f66;margin-top:16px}
  .warn{background:var(--warn-soft);border:1px solid #f3dcb0;border-radius:14px;padding:18px 20px}
  .warn .lead{color:var(--warn);font-weight:700;margin-bottom:6px}
  .warn p{font-size:14px;color:#7a5a22}
  .kv{display:grid;grid-template-columns:120px 1fr;gap:10px 16px;font-size:14px}
  .kv .k{color:var(--sub)}
  code{background:#f0f1f8;border:1px solid var(--line);border-radius:6px;padding:1px 7px;font-size:13px;color:#454b8a}
  .faq details{border-bottom:1px solid var(--line);padding:12px 0}
  .faq details:last-child{border-bottom:none}
  .faq summary{cursor:pointer;font-weight:600;font-size:15px;color:#333857;list-style:none}
  .faq summary::-webkit-details-marker{display:none}
  .faq summary::before{content:"＋";color:var(--brand);font-weight:700;margin-right:10px}
  .faq details[open] summary::before{content:"－"}
  .faq details p{color:var(--sub);font-size:14px;padding:8px 0 2px 22px}
  .foot{text-align:center;color:#9aa0b5;font-size:12px;margin-top:34px}
  @media(max-width:560px){.card{padding:20px}.hero h1{font-size:24px}.kv{grid-template-columns:1fr}}
</style>
</head>
<body>
<div class="wrap">

  <div class="hero">
    <img src="data:image/jpeg;base64,${logoB64}" alt="BOTbuddy">
    <h1><span class="grad">BOTbuddy 桌面版</span> 安装指引</h1>
    <p>把你的 QQ 机器人装到自己电脑上，开箱即用，无需任何开发环境</p>
    <span class="badge">Windows 10 / 11 · 64 位</span>
  </div>

  <div class="card">
    <h2><span class="n">1</span>电脑需要什么配置</h2>
    <div class="spec">
      <div class="item"><div class="k">操作系统</div><div class="v">Windows 10 / 11 64 位</div></div>
      <div class="item"><div class="k">内存</div><div class="v">最低 4 GB，建议 8 GB+</div></div>
      <div class="item"><div class="k">磁盘空间</div><div class="v">至少预留 2 GB</div></div>
      <div class="item"><div class="k">网络</div><div class="v">需要联网（收发消息）</div></div>
      <div class="item"><div class="k">CPU</div><div class="v">任意 64 位处理器</div></div>
      <div class="item"><div class="k">权限</div><div class="v">普通用户即可，无需管理员</div></div>
    </div>
    <div class="note">程序本体安装后约占 443 MB，运行时内存通常 300～400 MB，数据会随使用缓慢增长，预留 2 GB 足够起步。</div>
  </div>

  <div class="card">
    <h2><span class="n">2</span>不用另外安装任何软件</h2>
    <div class="none">
      <div class="lead">Node.js、MongoDB、Python、.NET、VC++ 运行库，统统都不用装</div>
      <div class="chips">
        <span class="chip"><b>Node.js</b>已内置</span>
        <span class="chip"><b>MongoDB</b>已内置</span>
        <span class="chip"><b>Python</b>不需要</span>
        <span class="chip"><b>.NET</b>不需要</span>
        <span class="chip"><b>VC++ 运行库</b>已内置</span>
        <span class="chip"><b>浏览器内核</b>已内置</span>
      </div>
    </div>
    <div class="note">安装包里已经打包好了软件运行所需的一切，包括数据库和界面内核。拿到安装包，双击就能装。</div>
  </div>

  <div class="card">
    <h2><span class="n">3</span>三步完成安装</h2>
    <div class="steps">
      <div class="step"><div class="num"></div><div class="txt">
        <b>拿到安装包</b><span>把 <code>BOTbuddy Setup 0.1.0.exe</code> 复制到你的电脑（约 111 MB）</span>
      </div></div>
      <div class="step"><div class="num"></div><div class="txt">
        <b>双击运行</b><span>按提示点“下一步”，可以自己选安装位置；出现权限提示选“是”即可</span>
      </div></div>
      <div class="step"><div class="num"></div><div class="txt">
        <b>打开使用</b><span>装好后从开始菜单或桌面快捷方式启动 BOTbuddy</span>
      </div></div>
    </div>
    <div class="note">第一次打开会慢几秒钟——程序正在自动创建数据库并导入账号、机器人、命令等数据，属正常现象，请耐心等待。</div>
  </div>

  <div class="card">
    <h2><span class="n">4</span>登录与数据</h2>
    <div class="kv">
      <div class="k">登录方式</div><div>用你原来的账号登录，数据和配置都还在</div>
      <div class="k">数据存在哪</div><div><code>%APPDATA%\\BOTbuddy</code>，与安装目录分开，升级不丢数据</div>
      <div class="k">开机自启 / 悬浮球</div><div>在软件“设置 → 桌面增强”里按需开启</div>
      <div class="k">卸载</div><div>控制面板或开始菜单卸载；卸载不会删除你的数据</div>
    </div>
  </div>

  <div class="card faq">
    <h2><span class="n">?</span>常见问题</h2>
    <details><summary>安装或启动时被杀毒软件拦截怎么办？</summary>
      <p>本软件需要在本机启动数据库和后台服务，个别杀毒软件可能误报。请将安装目录加入白名单后再运行。</p></details>
    <details><summary>打开后机器人收不到消息？</summary>
      <p>先确认电脑已联网，再到“设置 → 凭据”检查 QQ 机器人连接状态；同时确认开放平台的机器人已发布上线并开通相应权限。</p></details>
    <details><summary>换电脑后数据还在吗？</summary>
      <p>安装包内已包含账号、机器人、订阅、命令等数据快照，首次启动会自动导入，登录后即可继续使用。</p></details>
    <details><summary>32 位系统能装吗？</summary>
      <p>不能。本安装包是 64 位（x64），需要 Windows 10 / 11 64 位系统。</p></details>
  </div>

  <div class="card">
    <div class="warn">
      <div class="lead">请只在你自己的电脑之间传递安装包</div>
      <p>安装包内含有机器人的密钥和账号信息（为了换电脑后能直接接着用）。请不要把它发给陌生人，也不要传到公开网盘。首次安装后，可在“设置 → 机器人”里按需更换密钥。</p>
    </div>
  </div>

  <div class="foot">BOTbuddy 桌面版 · 安装指引 · 遇到问题请先检查网络与杀毒软件设置</div>
</div>
</body>
</html>
`

fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, html, 'utf8')
console.log('已生成:', OUT)
console.log('大小:', (Buffer.byteLength(html, 'utf8') / 1024).toFixed(0) + ' KB（含内联 logo）')
