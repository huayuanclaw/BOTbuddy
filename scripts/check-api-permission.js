#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────
// 频道接口权限自查（只读，无副作用）—— 一次性诊断工具
//
// 回答的问题：这个机器人到底能不能调「论坛-发表评论」？
// 为什么要它：调用失败只会给一个 11253（ErrorCheckAppPrivilegeNotPass
//   「该机器人应用未获得调用该接口的权限，需要向平台申请」），
//   但 11253 有两种完全不同的成因，解法南辕北辙：
//     ① 目标 path **不在** /guilds/{gid}/api_permission 返回的 apis 列表里
//        ⇒ 应用级未开放，只能向 QQ 开放平台申请（代码侧无解）
//     ② **在**列表里但 auth_status !== 1
//        ⇒ 频道级授权缺失，可由频道管理员在频道内授权
//   只看 11253 分不出是哪种，必须问平台要事实。
//
// 🚨 必须用**目标机器人自己的** AppID/AppSecret（权限是 per-app 的）。
//    用别的机器人去查，得到的结论会完全相反。
//
// 用法：node scripts/check-api-permission.js [guildId] [--apply <path> <method>] [--channel <子频道ID>]
//   - 不传 guildId ⇒ 先列 /users/@me/guilds，逐个查
//   - --apply ⇒ 额外调用官方「申请授权」接口 POST /guilds/{gid}/api_permission/demand，
//     让频道主收到授权链接点击授权。⚠️ 每频道每天限 3 条，别反复刷。
//   - --channel ⇒ 授权链接投递到哪个子频道（官方字段 channel_id，建议显式传）
// ─────────────────────────────────────────────────────────────
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const API_BASE = 'https://api.sgroup.qq.com'
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'

// 目标路径（官方 forum 三级结构：Thread 主帖 → Post 评论 → Reply 回复）
const TARGETS = [
  {
    key: 'comment',
    label: '发表评论（对主帖评论，建 Post）',
    method: 'POST',
    path: '/channels/{channel_id}/threads/{thread_id}/comment'
  },
  {
    key: 'reply',
    label: '回复某条评论（建 Reply）',
    method: 'POST',
    path: '/channels/{channel_id}/threads/{thread_id}/comment/{comment_id}/reply'
  }
]

function parseEnv(file) {
  const out = {}
  let txt = ''
  try {
    txt = fs.readFileSync(file, 'utf8')
  } catch (_) {
    return out
  }
  txt.split(/\r?\n/).forEach((line) => {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m) return
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    out[m[1]] = v
  })
  return out
}

function request(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const payload = body == null ? null : JSON.stringify(body)
    const h = Object.assign({}, headers || {})
    if (payload) {
      h['Content-Type'] = 'application/json'
      h['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = https.request(
      { hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method, headers: h, timeout: 20000 },
      (res) => {
        let data = ''
        res.on('data', (c) => { data += c })
        res.on('end', () => {
          let parsed = null
          try { parsed = data ? JSON.parse(data) : null } catch (_) { parsed = data }
          resolve({ status: res.statusCode, body: parsed })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('请求超时（20s）')))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

async function getToken(appId, secret) {
  const r = await request('POST', TOKEN_URL, {}, { appId: String(appId), clientSecret: String(secret) })
  if (r.status !== 200 || !r.body || !r.body.access_token) {
    throw new Error('获取 access_token 失败（HTTP ' + r.status + '）：' + JSON.stringify(r.body))
  }
  return r.body.access_token
}

async function apiGet(token, p) {
  const r = await request('GET', API_BASE + p, { Authorization: 'QQBot ' + token, 'X-Union-Appid': '' })
  if (r.status !== 200) {
    const e = new Error('HTTP ' + r.status + ' ' + JSON.stringify(r.body))
    e.status = r.status
    e.body = r.body
    throw e
  }
  return r.body
}

function judge(list, target) {
  const hit = list.filter((x) => String(x.path || '') === target.path)
  const inList = hit.length > 0
  const authorized = inList && Number(hit[0].auth_status) === 1
  let verdict
  if (!inList) {
    verdict = '❌ 不在可用权限列表内 ⇒ 应用级未开放，只能向 QQ 开放平台申请（代码侧无解）'
  } else if (authorized) {
    verdict = '✅ 已授权 ⇒ 可正常调用；若仍报 11253/11254，请确认发起调用的确实是同一个机器人'
  } else {
    verdict = '⚠️ 在列表内但未授权（auth_status≠1）⇒ 频道级授权缺失，可由频道管理员授权后重试'
  }
  return {
    key: target.key,
    label: target.label,
    method: target.method,
    path: target.path,
    desc: (hit[0] && hit[0].desc) || '',
    inList,
    authorized,
    verdict
  }
}

async function main() {
  const env = parseEnv(path.join(ROOT, '.env'))
  const appId = String(env.QQ_APP_ID || '').trim()
  const secret = String(env.QQ_APP_SECRET || '').trim()
  if (!appId || !secret) {
    console.error('❌ .env 里缺 QQ_APP_ID 或 QQ_APP_SECRET，无法自查')
    process.exit(2)
  }
  console.log('════ 频道接口权限自查（只读）════')
  console.log('AppID: ' + appId)

  let token
  try {
    token = await getToken(appId, secret)
    console.log('✅ access_token 获取成功')
  } catch (e) {
    console.error('❌ ' + e.message)
    process.exit(2)
  }

  // guildId 优先取命令行参数；否则列机器人所在频道
  let guilds = []
  // 命令行参数：位置参数 guildId + --apply <path> <method> + --channel <子频道ID>
  const argv = process.argv.slice(2)
  let argGid = ''
  let applyPath = '', applyMethod = '', applyChannel = ''
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') {
      applyPath = String(argv[i + 1] || '')
      applyMethod = String(argv[i + 2] || 'POST').toUpperCase()
      i += 2
    } else if (a === '--channel') {
      applyChannel = String(argv[i + 1] || '')
      i += 1
    } else if (!a.startsWith('--')) {
      argGid = a.trim()
    }
  }
  if (argGid) {
    guilds = [{ id: argGid, name: '(命令行指定)' }]
  } else {
    try {
      guilds = await apiGet(token, '/users/@me/guilds')
      if (!Array.isArray(guilds)) guilds = []
    } catch (e) {
      console.error('❌ 列频道失败：' + e.message)
      console.error('   可直接指定 guildId：node scripts/check-api-permission.js <guildId>')
      process.exit(2)
    }
  }
  if (!guilds.length) {
    console.error('❌ 机器人当前不在任何频道内（或被频道移除）')
    process.exit(2)
  }

  let badCount = 0
  for (const g of guilds) {
    const gid = String(g.id || '')
    console.log('\n── 频道 ' + (g.name || '(未命名)') + '  ' + gid + ' ──')
    let list = []
    try {
      const raw = await apiGet(token, '/guilds/' + encodeURIComponent(gid) + '/api_permission')
      list = (raw && raw.apis) || []
    } catch (e) {
      console.log('  ⚠️ 查询失败：' + e.message)
      badCount++
      continue
    }
    const forum = list.filter((x) => /threads/i.test(String(x.path || '')))
    console.log('  接口总数 ' + list.length + '，其中论坛(threads)相关 ' + forum.length + ' 项')
    if (forum.length) {
      forum.forEach((x) => {
        console.log('    · [' + String(x.method || '') + '] ' + String(x.path || '') +
          '  auth=' + String(x.auth_status) + '  ' + String(x.desc || ''))
      })
    } else {
      console.log('    （该机器人没有任何论坛接口权限 ⇒ 论坛整体属应用级未开放）')
    }
    TARGETS.forEach((t) => {
      const r = judge(list, t)
      console.log('  ' + r.verdict)
      console.log('      目标：[' + r.method + '] ' + r.path)
      if (r.desc) console.log('      平台描述：' + r.desc)
      if (!r.authorized) badCount++
    })
  }

  console.log('\n──────────────────────────────────────────────────────')
  if (badCount === 0) {
    console.log('✅ 论坛「发表评论」与「回复评论」均已授权，链路应可直接跑通')
  } else {
    console.log('❌ 有 ' + badCount + ' 项目标接口不可用，见上方逐条判定（关键看「在不在列表里」）')
  }

  // ── 申请授权（官方 POST /guilds/{gid}/api_permission/demand）──
  // 只对**第一个**频道发起，避免把「每频道每天 3 条」的额度一次刷光。
  if (applyPath) {
    const gid = String(guilds[0].id || '')
    console.log('\n════ 申请接口权限（' + applyMethod + ' ' + applyPath + '）════')
    let cid = applyChannel
    if (!cid) {
      // 没指定子频道 ⇒ 自动找该频道下的论坛子频道（type=10007）
      try {
        const chs = await apiGet(token, '/guilds/' + encodeURIComponent(gid) + '/channels')
        const arr = Array.isArray(chs) ? chs : []
        const forum = arr.filter((c) => Number(c.type) === 10007)
        if (forum.length) cid = String(forum[0].id)
        console.log('  自动选取论坛子频道：' + (cid || '（没找到 type=10007 的子频道）') +
          (forum.length ? '  「' + (forum[0].name || '') + '」' : ''))
      } catch (e) {
        console.log('  ⚠️ 列子频道失败：' + e.message)
      }
    }
    const body = {
      api_identify: { path: applyPath, method: applyMethod },
      // 🚨 desc 会被平台做字符校验：带英文括号/斜杠/冒号等容易触发
      //    `invalid CreatePermissionDemandRequest.Desc: value contains invalid strings`（code 51）。
      //    保持纯中文短句最稳，别塞接口路径或符号。
      desc: '申请在频道帖子里发表评论的接口权限'
    }
    if (cid) body.channel_id = cid
    const r = await request('POST',
      API_BASE + '/guilds/' + encodeURIComponent(gid) + '/api_permission/demand',
      { Authorization: 'QQBot ' + token }, body)
    console.log('  HTTP ' + r.status)
    console.log('  请求体：' + JSON.stringify(body))
    console.log('  返回：' + JSON.stringify(r.body))
    const code = Number((r.body && r.body.code) || 0)
    if (r.status === 200 || r.status === 201 || r.status === 202) {
      const d = r.body || {}
      console.log('  ✅ 授权链接已生成。请到频道「' + (d.channel_id || cid || '') + '」查看机器人发出的授权卡片，点同意即可。')
      console.log('     标题：' + (d.title || '') + '｜说明：' + (d.desc || '') + '')
      console.log('     ⚠️ 每频道每天限 3 条，验证完再用「node scripts/check-api-permission.js」复查 auth_status。')
    } else if (code === 610009) {
      // 610009 ErrorGetApiInfo = 获取 API 接口详情失败
      // 对照实验（2026-10-22 实测）：同一套参数申请**已授权**的 reply 接口返回 200 并自动补全接口名，
      // 申请 comment 接口才 610009 ⇒ 调用方式没问题，是平台侧**没有这条 API 的记录**。
      console.log('  ⛔ 610009 get api info failed ⇒ 平台侧查不到这条 API 的记录。')
      console.log('     结论：该接口属**应用级未开放**（连「申请」这个动作都建立不起来），')
      console.log('           频道主点授权也救不了，只能向 QQ 开放平台提工单申请接口权限。')
      console.log('     对照实验佐证：对已授权的 reply 接口用同样的参数申请 → HTTP 200，')
      console.log('           且平台能自动补全接口名「帖子下发表回复」⇒ 请求构造本身是对的。')
    } else if (code === 610010) {
      console.log('  ℹ️ 610010 API 接口已授权 ⇒ 该接口本来就能用，无需再申请。')
    } else if (code === 610012 || code === 610013) {
      console.log('  ⚠️ ' + code + ' 触发限频（每频道每天 3 条授权链接），今天别再试了，明天再来。')
    } else {
      console.log('  ❌ 申请失败（HTTP ' + r.status + ' / code ' + code + '），见上方返回体原文。')
      console.log('     常见原因：desc 含非法字符（code 51）、channel_id 不属于该频道、api_identify 缺 path/method。')
    }
  }
}

main().catch((e) => {
  console.error('❌ 未预期错误：' + (e && e.message))
  process.exit(1)
})
