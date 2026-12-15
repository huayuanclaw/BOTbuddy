/**
 * verify-subscribe-c2c-open-link.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：个人订阅（B站UP主 / 微博 / 公众号）推送到**私聊**时，
 * 必须和关键词推送一样带可点的「▶ 打开视频」链接；群/频道仍走 keyboard。
 *
 * 根因：subCard.cardOne/cardMulti 原先只备 markdown + keyboard，没备
 *      c2cMarkdown；deliver 对 c2c 取 card.c2cMarkdown || md ⇒ 私聊发出去的
 *      卡片没有链接行（用户截图）。cardGeneric（关键词推送）因为备了
 *      c2cMarkdown 才有按钮。本守卫锁死两条路径一致且 fail-closed。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const CARD_P = require.resolve('../server/src/subCard.js')
const QQ_P = require.resolve('../server/src/qqClient.js')
const FEEDS_P = require.resolve('../server/src/feeds.js')
const SUB_P = require.resolve('../server/src/actions/subscribe.js')
const CARD_SRC = fs.readFileSync(CARD_P, 'utf8')
const SUB_SRC = fs.readFileSync(SUB_P, 'utf8')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.error('  ✗ ' + name + (extra ? ' → ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }
function stripComments(s) { return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '') }

const URL_BV = 'https://www.bilibili.com/video/BV1zz4y1C7nE'
const COVER = 'https://i0.hdslb.com/bfs/archive/cover.jpg'
const COVER_MD = '![封面 #480px #300px](' + COVER + ')'
const NOW = Date.parse('2026-11-21T07:30:00+08:00')
const item = (patch) => Object.assign({ title: '一颗小小的植物，征服全世界阳台', url: URL_BV, cover: COVER, kind: '视频', ts: NOW - 3 * 60 * 1000 }, patch || {})

function inject(p, exports) {
  delete require.cache[p]
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exports, children: [], paths: [] }
}
function moduleFrom(src) {
  const m = { exports: {} }
  new Function('require', 'module', 'exports', src)(require, m, m.exports)
  return m.exports
}

/* ══ A. 源码契约 ══ */
section('A. 源码契约：两条卡片路径都备齐单聊版本')
const card = require(CARD_P)
ok('A0 读到真实 subCard 模块', typeof card.buildCard === 'function' && typeof card.cardOne === 'function')
const cardCode = stripComments(CARD_SRC)
ok('A1 cardOne 备 c2cMarkdown / c2cFallbackMarkdown',
  /function cardOne[\s\S]{0,1800}c2cMarkdown:\s*main\s*\+\s*linkMd/.test(cardCode) &&
  /function cardOne[\s\S]{0,1800}c2cFallbackMarkdown:\s*fallback\s*\+\s*linkMd/.test(cardCode))
ok('A2 cardMulti 同样备齐（聚合推送也能点开）',
  /function cardMulti[\s\S]{0,1500}c2cMarkdown:\s*main\s*\+\s*linkMd/.test(cardCode))
ok('A3 链接只在 isHttpUrl 通过时拼（fail-closed，与 keyboard 同判据）',
  (cardCode.match(/isHttpUrl\(url\)\s*\?\s*\('\\n\['/g) || []).length >= 2)
ok('A4 单条按钮文案取品牌 openOne，聚合取 openMany',
  /\['\s*\+\s*b\.openOne\s*\+\s*'\]/.test(cardCode) && /\['\s*\+\s*b\.openMany\s*\+\s*'\]/.test(cardCode))
ok('A5 deliver 对 c2c 优先取 c2cMarkdown（不是退回无链接 md）',
  /const c2cMd\s*=\s*String\(\(card && card\.c2cMarkdown\)\s*\|\|\s*md\)/.test(stripComments(SUB_SRC)))
ok('A6 Markdown 正文仍无裸 URL（链接只落在单聊专用版/键盘）',
  !/markdown:\s*main\s*\+\s*linkMd/.test(cardCode))

/* ══ B. 卡片纯函数真跑 ══ */
section('B. buildCard 真跑：单聊链接 / 群键盘 / fail-closed')
async function run() {
  const one = await card.buildCard('bilibili', '海蒂的花园', [item()], { probe: false })
  ok('B1 单条 c2cMarkdown 带「▶ 打开视频」真实链接',
    one.c2cMarkdown.indexOf('[▶ 打开视频](' + URL_BV + ')') > 0, one.c2cMarkdown.slice(-120))
  ok('B2 c2c 降级版同样带链接（带图被拒时按钮不丢）',
    one.c2cFallbackMarkdown.indexOf('[▶ 打开视频](' + URL_BV + ')') > 0)
  ok('B3 群用 markdown 正文仍不出现裸 URL（不回归）', one.markdown.indexOf(URL_BV) < 0)
  ok('B4 群键盘按钮仍存在且 data 为真实地址',
    !!one.keyboard && one.keyboard.content.rows[0].buttons[0].render_data.label === '▶ 打开视频' &&
    one.keyboard.content.rows[0].buttons[0].action.data === URL_BV)
  ok('B5 单聊版保留原卡片全部信息（头图标题时间一样不少）',
    one.c2cMarkdown.indexOf('**📺 海蒂的花园 更新了新视频**') === 0 &&
    one.c2cMarkdown.indexOf(COVER_MD) > 0 && one.c2cMarkdown.indexOf(' · 视频') > 0)

  const bad = await card.buildCard('bilibili', '测试', [item({ url: 'javascript:alert(1)' })], { probe: false })
  ok('B6 非法 URL 不挂死链接、不留键盘按钮',
    bad.c2cMarkdown.indexOf('](javascript:') < 0 && bad.keyboard === null && bad.buttonLabel === undefined)
  const noUrl = await card.buildCard('bilibili', '测试', [item({ url: '' })], { probe: false })
  ok('B7 无 URL 时 c2cMarkdown 与 markdown 一致（不编造）', noUrl.c2cMarkdown === noUrl.markdown)

  const many = await card.buildCard('bilibili', '海蒂的花园', [item(), item({ title: '第二条' }), item({ title: '第三条' })], { probe: false })
  ok('B8 聚合卡单聊按钮为「▶ 查看最新视频」且指向最新一条',
    many.c2cMarkdown.indexOf('[▶ 查看最新视频](' + URL_BV + ')') > 0 &&
    many.c2cFallbackMarkdown.indexOf('[▶ 查看最新视频](' + URL_BV + ')') > 0)
  const mp = await card.buildCard('wechatMp', '每日一花', [item({ url: 'https://mp.weixin.qq.com/s/abc', kind: '文章' })], { probe: false })
  ok('B9 公众号按钮文案不串成 B站', mp.c2cMarkdown.indexOf('[▶ 查看全文](') > 0)

  /* ══ C. deliver 端到端（私聊 vs 群） ══ */
  section('C. deliver 端到端：私聊收到链接，群仍收键盘')
  function match(doc, q) {
    for (const k in (q || {})) {
      const c = q[k], v = doc[k]
      if (c && typeof c === 'object' && !Array.isArray(c)) {
        for (const op in c) {
          if (op === '$ne') { if (v === c[op]) return false }
          else if (op === '$in') { if ((c[op] || []).indexOf(v) < 0) return false }
          else return false
        }
      } else if (v !== c) return false
    }
    return true
  }
  class FakeColl {
    constructor(docs) { this.docs = (docs || []).map(function (d) { return Object.assign({}, d) }) }
    find(q) {
      const rows = this.docs.filter(function (d) { return match(d, q) })
      return { toArray: async function () { return rows.map(function (d) { return Object.assign({}, d) }) } }
    }
    async findOne(q) { return (await this.find(q).toArray())[0] || null }
    async updateOne(q, upd) {
      const doc = this.docs.filter(function (d) { return match(d, q) })[0]
      if (!doc) return { matched: 0 }
      if (upd && upd.$set) Object.assign(doc, upd.$set)
      if (upd && upd.$inc) for (const k in upd.$inc) doc[k] = (Number(doc[k]) || 0) + upd.$inc[k]
      return { matched: 1 }
    }
    async insertOne(d) { this.docs.push(Object.assign({}, d)); return { inserted: 1 } }
  }
  const state = { sends: [] }
  const fakeQq = {
    withBotCredential(cred, fn) { return fn() },
    currentCred() { return { appId: 'app_real', secret: 'sec_real' } },
    async sendGroupMessage(id, opts) { state.sends.push({ channel: 'group', opts: opts }); return { ok: true, configured: true, data: { message_id: 'm' } } },
    async sendChannelMessage(id, opts) { state.sends.push({ channel: 'channel', opts: opts }); return { ok: true, configured: true, data: { message_id: 'm' } } },
    async sendC2cMessage(id, text, msgType) { state.sends.push({ channel: 'c2c', text: String(text), msgType: msgType }); return { ok: true, configured: true, data: { message_id: 'm' } } },
  }
  const fakeFeeds = {
    isHttpUrl: function (s) { return /^https?:\/\//i.test(String(s || '')) },
    stripTags: function (s) { return String(s || '') },
    absUrl: function (s) { return String(s || '') },
    httpsify: function (s) { return String(s || '') },
    httpGet: async function () { return { status: 200, body: '{}' } },
    biliUserInfo: async function () { return { name: '海蒂的花园' } },
    biliFeedItems: async function () { return { items: [item()], diag: [], source: 'bilibili' } },
    weiboFeedItems: async function () { return { items: [], diag: [], source: '', reason: '未配置' } },
    wechatMpFeedItems: async function () { return { items: [], diag: [], source: '', reason: '未配置' } },
    rssFeedItems: async function () { return { items: [], diag: [], source: '', reason: '无条目' } },
  }
  const wrappedCard = Object.assign({}, card, {
    buildCard: function (type, name, items) { return card.buildCard(type, name, items, { coverMd: COVER_MD }) }
  })

  async function scanWith(targetPatch) {
    inject(CARD_P, wrappedCard); inject(QQ_P, fakeQq); inject(FEEDS_P, fakeFeeds)
    delete require.cache[SUB_P]
    const sub = require(SUB_P)
    const rec = Object.assign({
      _id: 'sub_a', botAppId: 'app_real', type: 'bilibili', uid: '123', name: '海蒂的花园',
      pushTargetType: 'c2c', pushTargetId: 'C2C_U', pushTargetLabel: '我的私聊',
      enabled: true, digest: false, checkIntervalMin: 5,
      lastCheckedAt: new Date(NOW - 3600 * 1000), lastPushedItemId: 'BV_OLD',
      pendingItems: [], pushLog: [], pushCount: 0, pushFailCount: 0, pushItemCount: 0,
    }, targetPatch || {})
    const bots = [{ _id: 'b_a', appId: 'app_real', botAppId: 'app_real', appSecret: 'sec_real', isActive: true }]
    const map = {
      subscribe_sources: new FakeColl([rec]), user_bots: new FakeColl(bots),
      bot_config: new FakeColl([]), scheduler_runs: new FakeColl([]),
    }
    const coll = function (n) { return map[n] || (map[n] = new FakeColl([])) }
    state.sends = []
    const out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
    return { out: out, sends: state.sends.slice() }
  }

  const c2c = await scanWith()
  ok('C1 真跑私聊推送：确实走 sendC2cMessage 且只发 1 条',
    c2c.out.pushed === 1 && c2c.sends.length === 1 && c2c.sends[0].channel === 'c2c', JSON.stringify(c2c.sends).slice(0, 160))
  ok('C2 🚨 私聊实际下发内容含「▶ 打开视频」链接（截图诉求）',
    c2c.sends[0].text.indexOf('[▶ 打开视频](' + URL_BV + ')') > 0, c2c.sends[0].text.slice(-160))
  ok('C3 私聊 msgType 显式为 markdown（不是数字 0）', c2c.sends[0].msgType === 'markdown')

  const grp = await scanWith({ pushTargetType: 'group', pushTargetId: 'GRP_A', pushTargetLabel: '测试群' })
  ok('C4 群推送不回归：仍收结构化 markdown + keyboard',
    grp.sends.length === 1 && grp.sends[0].channel === 'group' &&
    typeof grp.sends[0].opts.markdown === 'string' && !!grp.sends[0].opts.keyboard)
  ok('C5 群 markdown 正文依旧没有裸 URL', grp.sends[0].opts.markdown.indexOf(URL_BV) < 0)

  /* ══ D. 变异翻红 ══ */
  section('D. 变异翻红')
  // 同一表达式在三处卡片都有，必须用 cardOne 独有的上下文锚点，否则变异打偏
  const m1Anchor = 'keyboard: keyboard,\n    c2cMarkdown: main + linkMd,\n    c2cFallbackMarkdown: fallback + linkMd,'
  if (CARD_SRC.indexOf(m1Anchor) < 0) throw new Error('M1 锚点未命中')
  const broken = moduleFrom(CARD_SRC.replace(m1Anchor,
    'keyboard: keyboard,\n    c2cMarkdown: main,\n    c2cFallbackMarkdown: fallback,'))
  const b1 = await broken.buildCard('bilibili', '海蒂的花园', [item()], { probe: false })
  ok('M1 去掉 cardOne 的 c2c 链接 → 真跑无按钮（翻红）', b1.c2cMarkdown.indexOf('[▶ 打开视频]') < 0)

  const m2Anchor = `const linkMd = isHttpUrl(url) ? ('\\n[' + b.openOne + '](' + url.trim() + ')') : ''`
  if (CARD_SRC.indexOf(m2Anchor) < 0) throw new Error('M2 锚点未命中')
  const always = moduleFrom(CARD_SRC.replace(m2Anchor,
    `const linkMd = ('\\n[' + b.openOne + '](' + url.trim() + ')')`))
  const b2 = await always.buildCard('bilibili', '测试', [item({ url: 'javascript:alert(1)' })], { probe: false })
  ok('M2 去掉 isHttpUrl 判据 → 非法链接也被挂上（翻红）', b2.c2cMarkdown.indexOf('](javascript:') > 0)
}

run().then(function () {
  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL')
  process.exit(fail === 0 ? 0 : 1)
}).catch(function (e) {
  console.error(e)
  process.exit(1)
})
