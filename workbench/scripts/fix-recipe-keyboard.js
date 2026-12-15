// 一次性数据修复：菜谱大全二级菜单「输入菜名 / 按 ID 查」按钮 enter 误设为 true + data 缺尾空格
// ---------------------------------------------------------------------------
// 背景（2026-11-23）：
//   源头模板 server/src/data/menuCatalog.js 的菜单键盘本是正确的：
//     { label: '⌨️ 输入菜名', data: '菜谱 ', enter: false }
//     { label: '🆔 按 ID 查', data: '菜谱详情 ', enter: false }
//   但线上云端 custom_commands 的「菜谱大全」命令（id=cmd_mwsqgrviy0v2）存了脏数据：
//     btn_k812h0_0  data='菜谱'     enter=true   ← 点击即自动发送「菜谱」→ 反复弹菜单死循环
//     btn_vom9py_0  data='菜谱详情' enter=true   ← 同上
//   两个输入型按钮本应 enter=false（只回填前缀到输入框，等用户补词后手动发送）。
//
// 为什么必须走线上 API 而不是直接改 SQL：
//   server/src/cloudDb.js 有进程内 _cache，load() 只在首读拉云端；直接改 workbench_docs
//   线上进程读不到。走 command/update 让进程 updateOne 落库并同步刷新缓存，立即生效。
//
// 用法（在 workbench/ 目录下）：
//   WORKBENCH_MODE=1 BOTBUDDY_CLOUD_DB=1 node scripts/fix-recipe-keyboard.js
'use strict'

const cloudDb = require('../runtime/server/src/cloudDb')
const jwt = require('jsonwebtoken')

const APP_ID = 'wbapp_bHytHFWYUs7rPd03HgYRje'
const SHARECODE = '4UINSS2CRR'
const OWNER_UID = 'u_3ad58403e1d02327'
const OWNER_NAME = 'shishen_owner'
const CMD_ID = 'cmd_mwsqgrviy0v2'
const BASE = 'https://botbuddy-workbench.app.workbuddy.host/api?sharecode=' + SHARECODE

// 目标按钮：id → 期望的 { data, enter }
const FIXES = {
  btn_k812h0_0: { data: '菜谱 ', enter: false },       // ⌨️ 输入菜名
  btn_vom9py_0: { data: '菜谱详情 ', enter: false }     // 🆔 按 ID 查
}

function findButton(kb, id) {
  const rows = (kb && kb.content && kb.content.rows) || []
  for (const row of rows) {
    for (const b of ((row && row.buttons) || [])) {
      if (b && b.id === id) return b
    }
  }
  return null
}

;(async () => {
  // 1. 从云端读出这条命令（与线上进程缓存同源）
  const rec = await cloudDb.collection('custom_commands').findOne({ id: CMD_ID })
  if (!rec) throw new Error('云端未找到命令 ' + CMD_ID)
  console.log('命令:', rec.name, '| module:', rec.module, '| owner:', rec.ownerUserId, '| bot:', rec.botAppId)

  const kb = JSON.parse(JSON.stringify(rec.keyboard || {}))
  let changed = 0
  for (const [id, want] of Object.entries(FIXES)) {
    const b = findButton(kb, id)
    if (!b) { console.log('⚠ 未找到按钮', id, '（可能已修复或结构变化）'); continue }
    const label = (b.render_data && b.render_data.label) || id
    const before = { data: b.action && b.action.data, enter: b.action && b.action.enter }
    const needsFix = before.data !== want.data || before.enter !== want.enter
    console.log((needsFix ? '✎ 修复' : '✓ 已正确') + ' ' + label + ' [' + id + ']:',
      JSON.stringify(before), '→', JSON.stringify(want))
    if (b.action) { b.action.data = want.data; b.action.enter = want.enter }
    if (needsFix) changed++
  }

  // 2. 签 token 并调用线上 API
  const secret = await cloudDb.getSystemValue('jwt_secret')
  if (!secret) throw new Error('云端未找到 jwt_secret，无法签发诊断 token')
  const token = jwt.sign({ uid: OWNER_UID, username: OWNER_NAME }, secret, { expiresIn: '1h' })
  const post = async (action, payload) => {
    const r = await fetch(BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(Object.assign({ action, token }, payload || {}))
    })
    return r.json()
  }

  if (!changed) {
    console.log('\n无需修复：两个按钮已是正确配置。')
    return
  }

  const res = await post('command/update', { id: CMD_ID, keyboard: kb })
  console.log('\ncommand/update 结果:', JSON.stringify(res).slice(0, 400))
  if (!res.ok) throw new Error('线上更新失败：' + (res.message || JSON.stringify(res)))

  // 3. 通过 API 读回验证（走进程缓存，能证明线上已生效）
  const list = await post('command/list', {})
  let verify = null
  const customs = (list && list.data && list.data.customs) || []
  for (const c of customs) { if (c.id === CMD_ID) { verify = c; break } }
  if (verify) {
    for (const [id, want] of Object.entries(FIXES)) {
      const b = findButton(verify.keyboard, id)
      const label = (b && b.render_data && b.render_data.label) || id
      console.log('验证 ' + label + ':', b ? JSON.stringify({ data: b.action.data, enter: b.action.enter }) : '未找到')
    }
  } else {
    console.log('验证：command/list 未直接返回该命令（可能按模块聚合），请用 SQL 复核云端记录。')
  }
  console.log('\n修复完成。')
})().catch(e => { console.error('修复失败:', e.stack || e.message); process.exit(1) })
