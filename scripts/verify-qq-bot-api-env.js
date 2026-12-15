// 守卫：qq-bot-api 云端环境变量完整性
//
// 背景（血泪教训，2026-10-09）：
//   qq-bot-api 的云端 env 曾被一次 `tcb config update fn qq-bot-api`（Override 全量覆盖）
//   清空，只留下当时新加的 BILI_LANDING，导致：
//     - QQ_APP_ID / QQ_APP_SECRET 丢失 → Bot Token 检查报 100007 appid invalid
//     - WEBHOOK_URL 丢失 → webhook 地址兜底成无后缀域名 cloudbase-...ap-shanghai.app.tcloudbase.com/webhook
//       （实测 404 INVALID_PATH），envcheck 页面一片红。
//   envcheck 页 env/check 直接读这几个变量做事，所以「源文件 cloudbaserc.json 必须始终完整」是底线。
//
// 本守卫锁死 cloudbaserc.json 中 qq-bot-api 的 envVariables 必须含 4 项，且 WEBHOOK_URL
// 必须用带 -1425488670 后缀的正确网关域名（否则回调地址 404）。
// 云端交叉校验为 best-effort：tcb 可用则核对云端实际值，不可用只告警不致命。
//
// 运行：node scripts/verify-qq-bot-api-env.js

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const RC = path.join(ROOT, 'cloudbaserc.json')

let pass = 0, fail = 0
const fails = []
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; fails.push(name + (extra ? ' → ' + extra : '')); console.log('  ❌ ' + name + (extra ? ' → ' + extra : '')) }
}

console.log('=== qq-bot-api 云端环境变量完整性（cloudbaserc.json 源文件） ===')

let rc
try { rc = JSON.parse(fs.readFileSync(RC, 'utf8')) } catch (e) {
  console.log('  ❌ 找不到/无法解析 cloudbaserc.json：' + e.message)
  process.exit(2)
}

const fn = (rc.functions || []).find(f => f.name === 'qq-bot-api')
check('A1 cloudbaserc.json 含 qq-bot-api 函数段', !!fn)
if (!fn) {
  console.log(`\n共 ${pass + fail} 条断言，失败 ${fail} 条`)
  if (fail) console.log('失败项：\n - ' + fails.join('\n - '))
  process.exit(fail ? 1 : 0)
}

const env = (fn.envVariables || {})
const REQUIRED = ['QQ_APP_ID', 'QQ_APP_SECRET', 'WEBHOOK_URL', 'BILI_LANDING']
const present = REQUIRED.filter(k => env[k] !== undefined && String(env[k]).trim() !== '')
check('B1 含全部 4 项必填 env（QQ_APP_ID/QQ_APP_SECRET/WEBHOOK_URL/BILI_LANDING）',
  present.length === REQUIRED.length,
  '缺失: ' + REQUIRED.filter(k => !present.includes(k)).join(', '))

check('B2 QQ_APP_ID 非空', !!env.QQ_APP_ID && String(env.QQ_APP_ID).trim() !== '')
check('B3 QQ_APP_SECRET 非空', !!env.QQ_APP_SECRET && String(env.QQ_APP_SECRET).trim() !== '')
// P0 安全（2026-11-19）：cloudbaserc.json 曾被提交进明文 QQ AppSecret（git 历史可检索）。
// 现强制用 CloudBase CLI 的环境变量占位符，从 .env 注入；禁止把真实密钥写进被 git 跟踪的配置文件。
const APP_SECRET_VAL = String(env.QQ_APP_SECRET || '').trim()
const SECRET_PLACEHOLDER_RE = /^\{\{\s*env\.\w+\s*\}\}$|^\$\{\w+\}$/
check('B4 QQ_APP_SECRET 必须是环境变量占位符（禁止明文硬编码）',
  SECRET_PLACEHOLDER_RE.test(APP_SECRET_VAL),
  APP_SECRET_VAL ? '当前疑似明文: ' + APP_SECRET_VAL.slice(0, 4) + '***' : '为空')
check('B5 全文件不含历史明文 secret（Qi0Ias... 前缀）',
  !/Qi0IasATm5Oh0KeyIcwGbwHcxIe0Mi4Q/.test(fs.readFileSync(RC, 'utf8')))

// C. WEBHOOK_URL 必须用带后缀的正确网关域名，否则回调地址 404
const WEBHOOK_RE = /^https:\/\/cloudbase-d8gcdoa9h7d98e3aa-1425488670\.ap-shanghai\.app\.tcloudbase\.com\/webhook$/
check('C1 WEBHOOK_URL 为带 -1425488670 后缀的正确网关地址',
  WEBHOOK_RE.test(String(env.WEBHOOK_URL || '')),
  '当前: ' + env.WEBHOOK_URL)
check('C2 WEBHOOK_URL 不以无后缀域名开头（防 404 回调）',
  !/^https:\/\/cloudbase-d8gcdoa9h7d98e3aa\.ap-shanghai\.app\.tcloudbase\.com/.test(String(env.WEBHOOK_URL || '')))

// D. BILI_LANDING 走静态托管域名（tcloudbaseapp.com，非网关域名）
check('D1 BILI_LANDING 为 *.tcloudbaseapp.com 静态托管域名',
  /^https:\/\/cloudbase-d8gcdoa9h7d98e3aa-1425488670\.tcloudbaseapp\.com$/.test(String(env.BILI_LANDING || '')),
  '当前: ' + env.BILI_LANDING)

// E. best-effort 云端交叉校验：若 tcb 可用，核对云端实际 env 是否也已含这 3 项
try {
  const out = execSync('tcb fn detail qq-bot-api 2>&1', { cwd: ROOT, timeout: 30000 }).toString()
  const evLine = out.split('\n').find(l => l.includes('Environment variables'))
  // 表格行格式：│ Environment variables (key=value) │ KEY=VAL; KEY2=VAL2 │
  const valPart = evLine ? (evLine.split('│')[2] || '').trim() : ''
  const cloudEnv = valPart.split(';').map(s => s.split('=')[0].trim()).filter(Boolean)
  if (cloudEnv.length) {
    const need = ['QQ_APP_ID', 'QQ_APP_SECRET', 'WEBHOOK_URL']
    const miss = need.filter(k => !cloudEnv.includes(k))
    check('E1 云端 qq-bot-api 实配 env 含 ' + need.join('/') + (miss.length ? '（缺失: ' + miss.join(',') + '）' : ''),
      miss.length === 0)
  } else {
    console.log('  ⚠️ E1 云端 env 解析失败，跳过云端交叉校验（本地校验已覆盖）')
  }
} catch (e) {
  console.log('  ⚠️ E1 tcb 不可用/未登录，跳过云端交叉校验（本地校验已覆盖）')
}

// F+G. 跨函数核对（部署期）：webhook / scheduler 云端 env 也必须含凭证；scheduler 须有定时触发器
function readCloudFn(name) {
  try {
    const out = execSync(`tcb fn detail ${name} 2>&1`, { cwd: ROOT, timeout: 30000 }).toString()
    const evLine = out.split('\n').find(l => l.includes('Environment variables'))
    const valPart = evLine ? (evLine.split('│')[2] || '').trim() : ''
    const env = {}
    valPart.split(';').forEach(s => { const i = s.indexOf('='); if (i > 0) env[s.slice(0, i).trim()] = s.slice(i + 1).trim() })
    const trigLine = out.split('\n').find(l => l.trim().startsWith('│') && l.includes('Triggers'))
    const trig = trigLine ? (trigLine.split('│')[2] || '').trim() : ''
    return { env, trig }
  } catch (e) { return { env: null, trig: null, err: e.message } }
}

const fnStates = {}
for (const fnName of ['qq-bot-webhook', 'qq-bot-scheduler']) {
  fnStates[fnName] = readCloudFn(fnName)
}

// F. 三函数凭证一致性：另两个函数云端 env 也必须含 QQ_APP_ID/QQ_APP_SECRET
for (const fnName of ['qq-bot-webhook', 'qq-bot-scheduler']) {
  const r = fnStates[fnName]
  if (r.env === null) {
    console.log('  ⚠️ F ' + fnName + ' 云端读取失败，跳过（' + (r.err || '') + '）')
    continue
  }
  const miss = ['QQ_APP_ID', 'QQ_APP_SECRET'].filter(k => !r.env[k])
  check('F ' + fnName + ' 云端 env 含 QQ_APP_ID/QQ_APP_SECRET' + (miss.length ? '（缺失: ' + miss.join(',') + '）' : ''),
    miss.length === 0)
}

// G. scheduler 定时触发器存在性（best-effort，缺失则定时推送不会自动执行）
const sch = fnStates['qq-bot-scheduler']
if (sch.trig === null) {
  console.log('  ⚠️ G qq-bot-scheduler 触发器读取失败，跳过')
} else if (!sch.trig || sch.trig === 'None') {
  check('G qq-bot-scheduler 已配置定时触发器', false, '当前: None（定时推送将不会自动执行）')
} else {
  check('G qq-bot-scheduler 已配置定时触发器', true, sch.trig)
}

console.log('')
console.log(`共 ${pass + fail} 条断言，失败 ${fail} 条`)
if (fail) {
  console.log('失败项：\n - ' + fails.join('\n - '))
  process.exit(1)
}
console.log('✅ 全部通过')
process.exit(0)
