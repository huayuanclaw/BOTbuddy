// 账号链路守卫：注册 / 登录 / 找回密码 三条路径的硬断言。
// 背景：auth/send_code 曾只回 sent:true 不发码、auth/qq_verify_login 曾不校验 code，
//       表现为「任何手机号都能登录」，前端看起来一切正常 ⇒ 最典型的假绿。
//
// 2026-11-09 口径更新：桌面版下线手机号登录入口（本机没有短信通道，devCode 只是演示码）。
//   · 后端 send_code / qq_verify_login / reset_password **保留代码**，所以第 [2] 节的后端
//     安全断言继续有效，一个都不删（老数据契约不能破）；
//   · 前端登录页不再暴露验证码登录，改走「账号密码 + 记住密码 + 密保找回」，
//     第 [4] 节整体换成新判据，并一律基于**剔注释后**的源码，防止说明文字自命中假绿。
//   只做静态断言（可离线跑），运行期另由 scripts/smoke-auth.js 打真实 HTTP。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')) }
}

const auth = R('server/src/actions/auth.js')
const idx = R('server/src/actions/index.js')
const login = R('desktop/src/pages/login/Login.page.tsx')
const api = R('desktop/src/lib/api.ts')
const db = R('server/src/db.js')

// 去掉注释后再断言，避免「注释里写了也算数」——尤其本轮登录页注释里大量提到手机号/验证码
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}
const authCode = stripComments(auth)
const loginCode = stripComments(login)
const apiCode = stripComments(api)

console.log('\n[1] 注册')
ok('注册 action 已注册', /reg\('auth\/register'/.test(authCode))
ok('注册密码走 bcrypt 哈希', /bcrypt\.hashSync\(password/.test(authCode))
ok('注册不落明文 password 字段', !/password:\s*password/.test(authCode))
ok('注册查重（账号）', /findOne\(\{\s*username\s*\}\)/.test(authCode))
ok('注册写后回读', /findOne\(\{\s*_id:\s*uid\s*\}\)/.test(authCode))
ok('注册强制填密保（缺一项就拒绝，找回密码不能是空壳）',
  /请填写密保问题/.test(authCode) && /密保答案至少 2 个字符/.test(authCode))
ok('注册把密保答案哈希入库，不写明文', /securityAnswerHash: bcrypt\.hashSync\(answer, 10\)/.test(authCode) &&
  !/securityAnswer:\s*answer/.test(authCode))
ok('注册回读校验答案哈希存在', /!written\.securityAnswerHash/.test(authCode))
ok('注册不伪造机器人 AppID（不写 user_bots）', !/user_bots'\)\.insertOne/.test(authCode))
ok('auth.js 已接入调度器', /require\('\.\/auth'\)\.regAll\(reg\)/.test(idx))
ok('index.js 不再残留占位登录', !/reg\('auth\/login'/.test(idx))

console.log('\n[2] 验证码（后端保留代码，前端已下线入口）')
ok('验证码有有效期常量', /CODE_TTL_MS\s*=\s*\d+\s*\*\s*60\s*\*\s*1000/.test(authCode))
ok('验证码有重发间隔', /CODE_RESEND_MS/.test(authCode))
ok('验证码有错误次数上限', /CODE_MAX_ATTEMPTS/.test(authCode))
ok('发送前校验手机号', /_validPhone\(phone\)/.test(authCode))
ok('登录必须校验验证码', /const v = verifyCode\(phone, code\)/.test(authCode))
ok('校验失败即返回，不签发 token', /if \(!v\.ok\) return _fail\(401/.test(authCode))
ok('验证码一次性使用（校验通过即删除）', /_codes\.delete\(phone\)\s*\n\s*return \{ ok: true \}/.test(authCode))
ok('未接短信通道时显式返回 devCode 并标注 demo', /demo:\s*true,\s*devCode:\s*code/.test(authCode))
ok('后端三个验证码 action 仍在（只隐藏入口不删代码）',
  /reg\('auth\/send_code'/.test(authCode) && /reg\('auth\/qq_verify_login'/.test(authCode) &&
  /reg\('auth\/reset_password'/.test(authCode))

console.log('\n[3] 登录 / 找回密码接口')
ok('账号密码登录校验哈希', /bcrypt\.compareSync\(password, user\.passwordHash\)/.test(authCode))
ok('用户不存在返回 401 且文案含「不存在」', /_fail\(401,\s*'用户不存在'\)/.test(authCode))
ok('无密码账号改引导登录页「忘记密码？」，不再指向验证码',
  /忘记密码？/.test(authCode) && !/请用手机验证码登录/.test(authCode))
ok('重置密码需验证码（后端旧通道仍在）', /reg\('auth\/reset_password'/.test(authCode) && /verifyCode\(phone, code\)/.test(authCode))
ok('找回密码三 action 齐备', /reg\('auth\/security_question'/.test(authCode) &&
  /reg\('auth\/reset_by_security'/.test(authCode) && /reg\('auth\/reset_local'/.test(authCode))
ok('安全找回必须校验密保答案哈希', /bcrypt\.compareSync\(answer, user\.securityAnswerHash\)/.test(authCode))
ok('security_question 只回问题，不回答案哈希',
  /return _ok\(\{ hasSecurity: has, question: has \? user\.securityQuestion : '' \}\)/.test(authCode))
ok('本机重置要求显式 confirm 且落日志说明未验证身份',
  /if \(payload\.confirm !== true\)/.test(authCode) && /未做云端身份验证/.test(authCode))
ok('两个重置 action 都写后回读比对新哈希', (authCode.match(/back\.passwordHash !== hash/g) || []).length === 2)

console.log('\n[4] 前端登录页（新口径，全部基于剔注释源码）')
ok('标题是「BOTbuddy 智能工作平台」且不含「桌面版」',
  /<h2>BOTbuddy 智能工作平台<\/h2>/.test(loginCode) && !/桌面版/.test(loginCode))
ok('登录页彻底不含手机号 / 验证码登录入口',
  !/手机号|验证码|auth\/send_code|auth\/qq_verify_login|devCode|onSendCode/.test(loginCode))
ok('存在注册 tab', /data-tab="register"/.test(loginCode))
ok('注册调用 auth/register', /call\('auth\/register'/.test(loginCode))
ok('注册强制填密保问题与答案', /if \(!d\.securityQuestion\.trim\(\)\)/.test(loginCode) &&
  /securityQuestion:\s*d\.securityQuestion\.trim\(\)/.test(loginCode) &&
  /securityAnswer:\s*d\.securityAnswer\.trim\(\)/.test(loginCode))
ok('两次密码一致性校验', /password !== d\.password2/.test(loginCode))
ok('账号密码是唯一登录方式：调用 auth/login', /call\('auth\/login'/.test(loginCode))
ok('记住密码走主进程加密三通道，不写明文密码',
  /credentialGet\(\)/.test(loginCode) && /credentialSet\(\{/.test(loginCode) &&
  /credentialClear\(\)/.test(loginCode) && !/setStorageSync\([^)]*password/.test(loginCode))
ok('保存失败如实回弹，不假成功', /if \(!res \|\| !res\.ok\)/.test(loginCode) &&
  /this\.setData\(\{ remember: false, notice: '密码未保存：'/.test(loginCode))
ok('找回密码入口 + 三 action 调用齐备',
  /忘记密码？/.test(loginCode) && /call\('auth\/security_question'/.test(loginCode) &&
  /call\('auth\/reset_by_security'/.test(loginCode) && /call\('auth\/reset_local'/.test(loginCode))
ok('本机重置必须二次确认 + 显式 confirm:true + 风险文案',
  /await wx\.showModal\(\{/.test(loginCode) && /共用电脑请勿使用/.test(loginCode) &&
  /if \(!c \|\| !c\.confirm\) return/.test(loginCode) && /confirm: true/.test(loginCode))
ok('重置成功后清除已保存的旧密码', /await api\.credentialClear\(\)/.test(loginCode) &&
  /tab: 'login', username, password: ''/.test(loginCode))
ok('登录成功必须检查 token 再落库', /if \(!r\.data \|\| !r\.data\.token\)/.test(loginCode))
ok('登录页不再用 phone 字段充当账号', !/username: this\.data\.phone/.test(loginCode))
ok('api.ts AUTH_FLOW 含 auth/register', /AUTH_FLOW = \[[^\]]*'auth\/register'/.test(apiCode))
ok('api.ts AUTH_FLOW 补齐三个找回 action（业务 401 不误判会话过期）',
  /'auth\/security_question', 'auth\/reset_by_security', 'auth\/reset_local'/.test(apiCode))

console.log('\n[5] 演示态持久化（仅 users）')
ok('仅 users 走落盘白名单', /PERSIST_COLLS = new Set\(\['users'\]\)/.test(db))
ok('内存集合创建时加载', /_persistLoad\(mc\)/.test(db))
ok('写操作后落盘', /_persistSave\(this\)/.test(db))
ok('读文件失败不阻塞启动', /演示数据读取失败（忽略）/.test(db))

console.log('\n' + (fail === 0 ? '[PASS] ' : '[FAIL] ') + pass + '/' + (pass + fail) + (fail ? '\n失败项:\n - ' + fails.join('\n - ') : ''))
process.exit(fail === 0 ? 0 : 1)
