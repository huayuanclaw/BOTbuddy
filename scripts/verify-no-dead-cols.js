/**
 * verify-no-dead-cols.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：P2 死常量清理（2026-10-20，走查报告 P2 项）。
 *
 * 背景：已下线能力留下一批「只定义、零引用」的 COL_ 集合常量（退群提示在 api 侧的
 * 重复副本 / AI 朋友圈 / 老照片动起来 / community_points_ad_log / webhook 侧
 * garden_state）。它们不报错、不运行，只会让后来人误以为这些能力还活着。
 * 2026-10-20 清理 5 个；本守卫防回潮 + 防未来新增同类死常量。
 *
 * 验证方式：
 *   A. 五个已删常量的**定义**不得回潮（先剔行注释再扫——注释里引用常量名是合法
 *      的说明文字，整份源码裸扫会把说明误判成定义，项目记忆里的假红教训）。
 *   B. 通用扫描：qq-bot-api / qq-bot-webhook 两文件内「定义后零引用」的 COL_
 *      常量必须为 0（防未来新增；扫描器本身带正对照自证）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const API_JS = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
const WEBHOOK_JS = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 剔行注释：逐行去掉 `^\s*//` 开头的行（块注释 /* */ 内的 // 行也会被剔，
// 对本守卫无碍——我们要扫的是 `const COL_X = ` 定义，不在块注释里）。
function stripLineComments(src) {
  return src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
}

// 扫出源码内全部 `const COL_X` 定义名
function findColDefs(src) {
  const names = []
  const re = /const\s+(COL_[A-Z_0-9]+)\s*=/g
  let m
  while ((m = re.exec(src)) !== null) names.push(m[1])
  return names
}

// 死常量 = 定义后在（剔注释）源码里零引用（\b 计数 ≤ 1，即只有定义本身那处）
function findDeadCols(src) {
  const stripped = stripLineComments(src)
  const dead = []
  for (const name of findColDefs(stripped)) {
    const count = (stripped.match(new RegExp('\\b' + name + '\\b', 'g')) || []).length
    if (count <= 1) dead.push(name)
  }
  return dead
}

// ═══════════════════════════════════════════════════════════════
console.log('A. 五个已删死常量的定义不得回潮')
const REMOVED = [
  [API_JS, 'COL_LEAVE_PROMPT', 'api 侧退群提示常量（活实现在 webhook COL_LEAVE，本文件是重复副本）'],
  [API_JS, 'COL_AI_MOMENTS', 'AI 朋友圈生成记录（模块已下线）'],
  [API_JS, 'COL_AI_ANIMATE', '老照片动起来记录（模块已下线）'],
  [API_JS, 'COL_AD_LOG', 'community_points_ad_log 领奖日志（频控已改 REWARD_RULES.dayCap 内存判定）'],
  [WEBHOOK_JS, 'COL_GARDEN_STATE', 'garden_state（花园状态已迁 gardenApi）']
]
for (const [file, name, why] of REMOVED) {
  const stripped = stripLineComments(fs.readFileSync(file, 'utf8'))
  const defRe = new RegExp('const\\s+' + name + '\\s*=')
  assert(!defRe.test(stripped), name + ' 定义未回潮（' + why + '）')
}
// 自证1：探测器对「写回的旧定义」有效（正对照，防 A 组恒绿）
{
  const synthetic = "// 注释里提到 COL_AI_MOMENTS 是合法的说明\nconst COL_AI_MOMENTS = 'ai_moments'\ndb.collection(COL_AI_MOMENTS)"
  const detector = /const\s+COL_AI_MOMENTS\s*=/
  assert(detector.test(stripLineComments(synthetic)),
    '自证1：定义探测器对旧写法有效（正对照）')
  assert(!detector.test(stripLineComments("// const COL_AI_MOMENTS = 'ai_moments' 仅在注释里")),
    '自证2：剔行注释后，注释里的常量名不算定义（假红防线）')
  // 自证3：剔注释没把源码剃光（防 filter 写错导致恒不匹配）
  const liveStripped = stripLineComments(fs.readFileSync(API_JS, 'utf8'))
  assert(/const\s+COL_AUDIT\s*=/.test(liveStripped) && liveStripped.length > 100000,
    '自证3：剔注释后源码仍完整（' + liveStripped.length + ' 字符，COL_AUDIT 定义仍在 ⇒ 剃除逻辑没误杀）')
}

// ═══════════════════════════════════════════════════════════════
console.log('B. 通用扫描：两文件「定义后零引用」的 COL_ 常量必须为 0')
const apiSrc = fs.readFileSync(API_JS, 'utf8')
const whSrc = fs.readFileSync(WEBHOOK_JS, 'utf8')
const apiDead = findDeadCols(apiSrc)
const whDead = findDeadCols(whSrc)
assert(apiDead.length === 0, 'qq-bot-api 无新增死常量' + (apiDead.length ? '（发现：' + apiDead.join(', ') + '）' : ''))
assert(whDead.length === 0, 'qq-bot-webhook 无新增死常量' + (whDead.length ? '（发现：' + whDead.join(', ') + '）' : ''))
// 自证：扫描器对植入的死常量有效（vm 真跑扫描逻辑本身，防扫描器坏掉后恒绿）
{
  const synthetic =
    "const COL_ALIVE = 'alive'\n" +
    "db.collection(COL_ALIVE).get()\n" +           // 有引用 ⇒ 活
    "const COL_DEAD_ONE = 'dead'\n" +               // 零引用 ⇒ 死
    "const COL_DEAD_TWO = 'dead2'\n"                // 零引用 ⇒ 死
  const found = findDeadCols(synthetic)
  assert(found.length === 2 && found.indexOf('COL_DEAD_ONE') >= 0 && found.indexOf('COL_DEAD_TWO') >= 0 && found.indexOf('COL_ALIVE') < 0,
    'vm 真跑：扫描器对合成源码准确标出 2 个死常量、不漏杀活常量（' + found.join(',') + '）')
}

console.log('')
if (failures === 0) { console.log('✅ verify-no-dead-cols: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-no-dead-cols: ' + failures + ' 项失败'); process.exit(1) }
