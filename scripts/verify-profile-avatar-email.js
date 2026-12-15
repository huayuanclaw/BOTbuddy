#!/usr/bin/env node
/**
 * 守卫：个人资料「头像直传 + 邮箱绑定」全链路（2026-12-03）
 *
 * 覆盖：
 *   A. 头像存储真跑：PNG/JPG 魔数放行，SVG/错魔数/超大图拒绝；URL 只给本机随机文件名。
 *   B. action 真跑：profile/avatar_upload 落盘 + 写 users.avatar + 清理自己的旧本地头像。
 *   C. 邮箱真跑：auth/bind_email 只写 email，auth/profile_update 白名单不含 email。
 *   D. 前端契约：主资料页与 /profile/edit 子页都走同一套上传/邮箱真源，不再有「头像链接」输入。
 *   E. 静态出口与鉴权：/avatars 在 /api 前挂载，且新 action 不进 PUBLIC。
 *
 * 运行：node scripts/verify-profile-avatar-email.js
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'server/src')
const DES = path.join(ROOT, 'desktop/src')
const read = p => { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }

let pass = 0, fail = 0
const ok = (cond, label, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'botbuddy-avatar-'))
process.env.BOTBUDDY_PERSIST_DIR = TMP
const avatarStorePath = require.resolve(path.join(SRC, 'avatarStore.js'))
delete require.cache[avatarStorePath]
const store = require(avatarStorePath)

function pngDataUrl(fill = 16) {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return 'data:image/png;base64,' + Buffer.concat([head, Buffer.alloc(fill, 7)]).toString('base64')
}
function jpgDataUrl() {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
  return 'data:image/jpeg;base64,' + Buffer.concat([head, Buffer.alloc(16, 3)]).toString('base64')
}

console.log('\n=== A. 头像存储真跑（魔数 / 格式 / 大小 / URL）===')
const png = store.parseDataUrl(pngDataUrl())
ok(png.ok && png.ext === 'png' && png.bytes > 0, 'A1 合法 PNG data URL 解析通过', png)
const jpg = store.parseDataUrl(jpgDataUrl())
ok(jpg.ok && jpg.ext === 'jpg', 'A2 合法 JPEG data URL 解析通过', jpg)
ok(!store.parseDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').ok, 'A3 SVG 被拒绝（可执行内容不进头像）')
const mutated = Buffer.from([0x00, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
ok(!store.parseDataUrl('data:image/png;base64,' + Buffer.concat([mutated, Buffer.alloc(16, 1)]).toString('base64')).ok,
  'A4 变异 PNG 魔数翻红（不是只看 MIME 声明）')
ok(!store.parseDataUrl(pngDataUrl(store.MAX_AVATAR_BYTES + 1)).ok, 'A5 超过 2MB 的图片被拒绝')
const fakeReq = { protocol: 'http', get: n => (String(n).toLowerCase() === 'host' ? '127.0.0.1:3000' : '') }
const savedA = store.saveAvatar('u_test', png)
ok(savedA.ok, 'A6 合法图片真实落盘', savedA)
const localUrl = store.avatarUrl(fakeReq, savedA.filename)
ok(/^http:\/\/127\.0\.0\.1:3000\/avatars\/[a-f0-9]{16}-[a-f0-9]{24}\.png$/.test(localUrl),
  'A7 回给桌面端的头像地址是绝对 http URL，可跨越 file:// 加载', localUrl)
ok(store.avatarUrl({}, savedA.filename).indexOf('/avatars/') === 0, 'A8 无 Host 时退为同源相对路径')
ok(store.isOwnAvatarUrl('u_test', localUrl) && !store.isOwnAvatarUrl('u_other', localUrl),
  'A9 旧头像清理只认本人文件名哈希，不会删别人文件')
ok(!store.avatarUrl(fakeReq, '../../evil.png'), 'A10 目录穿越文件名被拒绝')

console.log('\n=== B. profile/avatar_upload 真跑（落盘 + 写库 + 清理旧图）===')
;(async () => {
  process.env.BOTBUDDY_PERSIST_DIR = TMP
  const actions = require(path.join(SRC, 'actions/index.js'))
  const users = {
    u_test: { _id: 'u_test', username: 'tester', avatar: localUrl },
    u_other: { _id: 'u_other', username: 'other', avatar: '' }
  }
  const updated = []
  const coll = name => {
    if (name !== 'users') throw new Error('unexpected collection ' + name)
    return {
      findOne: async q => users[String(q._id)] || null,
      updateOne: async (q, u) => { updated.push({ q, u }); users[String(q._id)] = Object.assign({}, users[String(q._id)], u.$set || {}); return { modifiedCount: 1 } }
    }
  }
  const user = { uid: 'u_test', botAppId: '1903406947' }
  const noUser = await actions.dispatch('profile/avatar_upload', { payload: { dataUrl: pngDataUrl() }, user: null, coll, req: fakeReq })
  ok(noUser.ok === false && noUser.code === 401, 'B1 未登录调用被 guard 拒绝')
  const r = await actions.dispatch('profile/avatar_upload', { payload: { dataUrl: pngDataUrl() }, user, coll, req: fakeReq })
  ok(r.ok === true && /^http:\/\/127\.0\.0\.1:3000\/avatars\//.test(r.data.url), 'B2 真 action 成功并返回可加载 URL', r)
  ok(users.u_test.avatar === r.data.url && updated.length === 1, 'B3 users.avatar 真写到上传返回的地址')
  ok(!fs.existsSync(path.join(store.avatarDir(), store.avatarNameFromUrl(localUrl))),
    'B4 自己的旧本地头像文件被清理（不堆积）')
  ok(fs.existsSync(path.join(store.avatarDir(), store.avatarNameFromUrl(r.data.url))),
    'B5 新头像文件确实存在')
  const bad = await actions.dispatch('profile/avatar_upload', { payload: { dataUrl: 'javascript:alert(1)' }, user, coll, req: fakeReq })
  ok(bad.ok === false && updated.length === 1, 'B6 非图片输入不写库、不留文件')

  console.log('\n=== C. 邮箱与资料白名单真跑 ===')
  ok(actions.PUBLIC.indexOf('profile/avatar_upload') < 0, 'C1 头像上传不在 PUBLIC，入口层要求登录')
  const eb = await actions.dispatch('auth/bind_email', { payload: { email: ' owner@example.com ' }, user, coll })
  ok(eb.ok && users.u_test.email === 'owner@example.com', 'C2 auth/bind_email 真写 email 字段', eb)
  const ebBad = await actions.dispatch('auth/bind_email', { payload: { email: 'not-an-email' }, user, coll })
  ok(!ebBad.ok && users.u_test.email === 'owner@example.com', 'C3 非法邮箱被拒绝且不覆盖原值')
  const profileSrc = read(path.join(SRC, 'actions/profile.js'))
  ok(profileSrc.indexOf("const PROFILE_FIELDS = ['nickname', 'avatar', 'bio', 'phone']") >= 0,
    'C4 profile_update 白名单仍不含 email / role / platformAdmin')
  const withEmail = await actions.dispatch('auth/profile_update', { payload: { nickname: '新昵称', email: 'hack@example.com' }, user, coll })
  ok(withEmail.ok && users.u_test.nickname === '新昵称' && users.u_test.email === 'owner@example.com',
    'C5 资料更新不会借道 email 字段改绑定')

  console.log('\n=== D. 前端双页契约（主资料页 + /profile/edit）===')
  const main = read(path.join(DES, 'pages/profile/Profile.page.tsx'))
  const sub = read(path.join(DES, 'pages/profile/ProfileSub.page.tsx'))
  const form = read(path.join(DES, 'lib/profileForm.ts'))
  const css = read(path.join(DES, 'pages/profile/Profile.css'))
  for (const [name, src] of [['主资料页', main], ['编辑子页', sub]]) {
    ok(src.indexOf('wx.chooseImage') >= 0 && src.indexOf("callAuto('profile/avatar_upload'") >= 0,
      name + '：真实选择本地图片并调用头像上传 action')
    ok(src.indexOf('type="email"') >= 0 && src.indexOf("callAuto('auth/bind_email'") >= 0,
      name + '：邮箱字段走真实绑定 action')
    ok(src.indexOf('上传头像') >= 0 && src.indexOf('avatar-preview') >= 0,
      name + '：提供上传按钮和可见预览')
    ok(src.indexOf('头像链接') < 0 && src.indexOf('头像 URL') < 0,
      name + '：旧的头像链接输入已移除')
    ok(src.indexOf("from '@/lib/profileForm'") >= 0, name + '：共用资料表单真源')
  }
  ok(/EMAIL_RE\s*=/.test(form) && /safeAvatarUrl/.test(form) && /profilePatch/.test(form) &&
    form.indexOf('email') >= 0 && !/nickname[\s\S]{0,120}email/.test(form.split('profilePatch')[1] || ''),
  'D5 共用真源含邮箱校验 / 头像 URL 白名单，且 email 不混进 profilePatch')
  ok(css.indexOf('.page-profile .avatar-preview') >= 0 && css.indexOf('.page-profile-edit .avatar-preview') >= 0,
    'D6 两页头像预览样式都在本页 CSS 内闭环')

  console.log('\n=== E. 静态出口与挂载顺序 ===')
  const entry = read(path.join(SRC, 'index.js'))
  const avatarsAt = entry.indexOf("app.use('/avatars'")
  const workbenchAt = entry.indexOf('WORKBENCH.install(app')
  ok(avatarsAt > 0 && workbenchAt > avatarsAt, 'E1 /avatars 静态出口早于工作台兜底路由安装')
  ok(entry.indexOf('express.static(avatarStore.avatarDir()') >= 0, 'E2 静态根目录来自 avatarStore.avatarDir')
  ok(profileSrc.indexOf("reg('profile/avatar_upload'") >= 0 && profileSrc.indexOf('avatarStore.parseDataUrl') >= 0,
    'E3 action 内部先校验魔数再落盘，不是直接信任前端传来的字符串')
  const viteCfg = read(path.join(ROOT, 'desktop/vite.config.ts'))
  ok(viteCfg.indexOf("img-src 'self' data: blob: https: ${LOCAL_ORIGINS}") >= 0 &&
    viteCfg.indexOf('const LOCAL_ORIGINS') >= 0,
  'E4 CSP 的 img-src 放行本机后端 origin（否则 file:// 页面加载不了 /avatars 图片）')
  const builtIndex = read(path.join(ROOT, 'desktop/dist/index.html'))
  if (builtIndex) ok(/img-src[^"]*http:\/\/127\.0\.0\.1:3000/.test(builtIndex),
    'E5 已构建的 dist/index.html 的 img-src 确实含本机 HTTP 白名单')

  console.log('\n=== F. 编辑资料 / 密保资料弹窗 ===')
  const editModal = main.slice(main.indexOf('{d.editOpen && ('), main.indexOf('密保表单改为弹窗'))
  ok(editModal.indexOf('className="modal-mask"') >= 0 &&
    editModal.indexOf('className="modal profile-modal"') >= 0 &&
    editModal.indexOf('保存资料') >= 0,
  'F1 编辑表单包在弹层内，资料卡默认只显示摘要')
  ok(main.indexOf('async openEdit()') >= 0 && main.indexOf('await this.loadProfile()') >= 0 &&
    main.indexOf('修改资料') >= 0,
  'F2 点「修改资料」才打开弹窗，且打开前重新拉取服务端资料')
  ok(main.indexOf("this.setData({ editOpen: false, profileMsg: '', avatarHint: '' })") >= 0,
  'F3 资料保存成功立即收起弹窗（设置好了就隐藏）')
  const secModal = main.slice(main.indexOf('密保表单改为弹窗'), main.indexOf('{/* 通知 */}'))
  ok(secModal.indexOf('className="modal-mask"') >= 0 &&
    secModal.indexOf('保存密保资料') >= 0 &&
    secModal.indexOf('onClick={ctx.onSecToggle}') >= 0,
  'F4 密保表单也在弹层内，取消/关闭沿用 onSecToggle')
  ok(sub.indexOf('密保表单弹窗') >= 0 && sub.indexOf('className="modal profile-modal"') >= 0,
  'F5 账号安全子页密保同步改为弹窗，两个入口交互一致')
  ok(css.indexOf('.modal.profile-modal') >= 0 && css.indexOf('.profile-modal .modal-close') >= 0,
  'F6 弹窗样式在本页 CSS 闭环，宽表单不被全局 540px 挤窄')

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (e) {}
  process.exit(fail ? 1 : 0)
})().catch(e => {
  console.error('守卫异常：', e && e.stack || e)
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (_) {}
  process.exit(1)
})
