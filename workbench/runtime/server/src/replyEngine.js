// 自动回复引擎：把「用户发来的一句话」变成「该回什么」。
//
// 设计原则：
//   · 只读**当前机器人自己的**命令配置（botAppId 严格匹配）。绝不回退到别人的/演示数据，
//     否则 A 机器人的自定义回复会串到 B 机器人嘴上。
//   · 内置兜底：问候 + 帮助。宁可回一句「我能做什么」，也不要已读不回——
//     用户看到的就是「发消息没反应」。
//   · 纯函数式：入参 db + { appId, text }，出参字符串或 null（null = 明确不回，例如空消息）。
//   · 回复内容有长度上限：QQ 文本消息有大小限制，超长会被平台拒绝（而且错误码不直观）。

// 归一化：去掉 @ 提及标签（群聊里是 <@!123456>）、零宽字符、首尾空白
function normalize(text) {
  return String(text || '')
    .replace(/<@!?\d+>/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// 帮助文案：固定能力 + 该机器人已启用的自定义命令（让用户知道能发什么）
function helpText(names) {
  const lines = [
    '🌱 花园小助手 · 能做的事',
    '· 今日花语 —— 看今天的花语',
    '· 养护日历 —— 本月养护安排',
    '· 帮助 —— 再看一次这份菜单'
  ]
  if (names && names.length) lines.push('· 自定义命令：' + names.slice(0, 8).join('、'))
  lines.push('', '直接发命令名即可，不用加斜杠。')
  return lines.join('\n')
}

const GREETINGS = ['你好', '您好', 'hi', 'hello', '在吗', '在么', '在不在', '哈喽']
const HELPS = ['帮助', 'help', '菜单', '功能', '能做什么', '怎么用', '?']

// 单条回复上限（字符）。QQ 侧超长会直接拒收，这里主动截断并给提示。
const MAX_LEN = 900

/**
 * @param {object} db   db 模块
 * @param {{appId:string, text:string}} input
 * @returns {Promise<string|null>}
 */
async function build(db, input) {
  const text = normalize(input && input.text)
  if (!text) return null
  const appId = String((input && input.appId) || '')

  // 1) 该机器人自己的自定义命令（名称/别名/用法 精确匹配）
  let rows = []
  try {
    rows = await db.collection('custom_commands')
      .find({ botAppId: appId, enabled: { $ne: false } })
      .toArray()
  } catch (e) {
    rows = []
  }

  const low = text.toLowerCase().replace(/^\//, '')
  for (const r of rows) {
    const keys = [r.name, r.usage, ...(Array.isArray(r.aliases) ? r.aliases : [])]
      .filter(Boolean)
      .map((k) => String(k).toLowerCase().replace(/^\//, '').trim())
    if (keys.indexOf(low) >= 0) {
      return String(r.reply || '').slice(0, MAX_LEN) || null
    }
  }

  // 2) 内置问候
  for (const g of GREETINGS) {
    if (low === g) {
      return '你好呀，我是花园小助手 🌱\n发「帮助」看看我能做什么。'
    }
  }

  // 3) 内置帮助
  for (const h of HELPS) {
    if (low === h) {
      return helpText(rows.map((r) => r.name).filter(Boolean))
    }
  }

  // 4) 兜底：不做关键词猜测，给一份菜单（比沉默有用，也不会乱答）
  return helpText(rows.map((r) => r.name).filter(Boolean)).slice(0, MAX_LEN)
}

// 严格命中版：只有**精确命中**（自定义命令 / 内置问候 / 内置帮助）才返回文案，
// 兜底的「菜单」返回 null。网关用它实现「命令优先、AI 兜底」：
//   命中命令 → 直接回命令文案（确定性优先，用户点了命令不该被大模型改写）
//   未命中   → 交给 AI 生成；AI 未开启/失败 → 再退回 build() 的菜单
async function buildStrict(db, input) {
  const text = normalize(input && input.text)
  if (!text) return null
  const appId = String((input && input.appId) || '')

  let rows = []
  try {
    rows = await db.collection('custom_commands')
      .find({ botAppId: appId, enabled: { $ne: false } })
      .toArray()
  } catch (e) {
    rows = []
  }

  const low = text.toLowerCase().replace(/^\//, '')
  for (const r of rows) {
    const keys = [r.name, r.usage, ...(Array.isArray(r.aliases) ? r.aliases : [])]
      .filter(Boolean)
      .map((k) => String(k).toLowerCase().replace(/^\//, '').trim())
    if (keys.indexOf(low) >= 0) {
      return String(r.reply || '').slice(0, MAX_LEN) || null
    }
  }
  for (const g of GREETINGS) {
    if (low === g) return '你好呀，我是花园小助手 🌱\n发「帮助」看看我能做什么。'
  }
  for (const h of HELPS) {
    if (low === h) return helpText(rows.map((r) => r.name).filter(Boolean))
  }
  return null
}

module.exports = { build, buildStrict, normalize, helpText, MAX_LEN }
