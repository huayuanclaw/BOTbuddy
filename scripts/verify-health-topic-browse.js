#!/usr/bin/env node
'use strict'
// 守卫：健康知识「六大内容方向按钮查询失败」修复（2026-11-15）
//
// 真实联网探测结论（已写进断言，防止后人改回错误实现）：
//   · /90-86 真实只返回 12 个类目（综合资讯/疾病科普/关注/饮食/医美/基因/养生保健/
//     心理/健身/疾病/家居/慢病预防），**没有「男性健康 / 女性健康」等方向分类**；
//   · /90-87 的 key 是「关键词标签精确匹配」：治疗→8 条、肝硬化→1 条、养生/睡眠/
//     健康/蔬果→各 1 条；六大方向词、官方示例词 DeepSeek、「男性」「保健」全部
//     contentlist=[]（ret_code 仍为 0）⇒ 旧实现把方向词当 key 发，必然「查询失败」；
//   · tid 浏览只有 103「综合资讯」返回 20 条，其余 11 个类目全 0 条；
//   · allNum=1000 / allPages=50 是上游固定假值，不随 key/tid 变化；
//   · 无参数 page=1 稳定返回真实最新文章，page=2 首条不同、currentPage 正确。
//
// 本守卫锁死：六大方向词只发一次无参数请求；结果 100% 来自上游真实条目；
// 显式标注「非精确检索」；0 条 / 上游错误 fail-closed；不采信假总量；
// 正文无接口编号 / 英文字段 / 条目 id；普通关键词与分类 / 详情 / 栏目链路零改动。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-health-topic-browse.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const ENTRY_FILE = path.join(ROOT, 'server/plugins/health-showapi/index.js')
const SRC = fs.readFileSync(ENTRY_FILE, 'utf8').replace(/\r\n/g, '\n')
const ENTRY = require(ENTRY_FILE)
const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const KB = require(path.join(ROOT, 'server/src/keyboard'))

let pass = 0, fail = 0, m = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 340))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function loadVariant(code) {
  const mod = { exports: {} }
  const req = id => { if (id === 'fs') return fs; if (id === 'path') return path; return require(id) }
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', code)
  fn(req, mod, mod.exports, ENTRY_FILE, path.dirname(ENTRY_FILE))
  return mod.exports
}

// 2026-11-15 真实调用 /90-87 无参数 page=1 的返回片段（标题 / id / 链接 / 关键词
// 逐字取自上游；探测时未取到的 intro 一律留空，绝不补写编造内容）。
const REAL = [
  { id: '6a1439c4794af016658e1bbd', title: '肝硬化身上出现这3个信号，腹水要来了吗？', keywords: '体重，方法，治疗，肝病医院，洪主任，肚子，信号，工作，中西医，临床，洪臣，肝硬化，肝病，腹水', tname: '综合资讯', media_name: '大众生活说', tid: '103', ctime: '2026-05-25 19:59:11', intro: '医肝病医院是经批准成立的省级重点肝病专科医院', url: 'https://www.sohu.com/a/1027473399_122731193' },
  { id: '6a1439c6794af016658e1be3', title: '29岁男子抽烟十多年，饮酒五年，突发心梗了！', keywords: '人群，朱琳琳，刘志忠，血管，冠脉，检查，斑块，院区，患者，突发', tname: '综合资讯', media_name: '光明网', tid: '103', ctime: '2026-05-25 19:55:32', intro: '长期的不良生活习惯，给他的身体健康埋下了巨大隐患', url: 'https://www.sohu.com/a/1027473287_162758' },
  { id: '6a1439cb794af016658e1c55', title: '65岁女子腹大如西瓜，原来是罕见肿瘤在疯狂生长', keywords: '治疗，女士，肿瘤，女儿，杨教授，手术，肖军，西瓜，医生，阑尾', tname: '综合资讯', media_name: '搜狐网地方资讯', tid: '103', ctime: '2026-05-25 19:54:33', intro: '', url: 'https://www.sohu.com/a/1027473159_121443915' },
  { id: '6a1439c5794af016658e1bcc', title: '聚力银发经济，共启养老新程——银发产业交流会成功举办', keywords: '科技，经济，新程，交流会，银发，产业，服务业，养老', tname: '综合资讯', media_name: '人民康养融媒体', tid: '103', ctime: '2026-05-25 19:52:23', intro: '', url: 'https://www.sohu.com/a/1027470967_121700345' },
  { id: '6a1439d2794af016658e1d17', title: '脑机接口项目研究正式启动', keywords: '医学，接口，医疗，第一医院，项目，附属，研究', tname: '综合资讯', media_name: '动态宝', tid: '103', ctime: '2026-05-25 19:49:12', intro: '', url: 'https://www.sohu.com/a/1027473145_121613636' },
  { id: '6a1439d6794af016658e1d66', title: '专家澄清蔬果替代误区：蔬菜水果不能相互代替', keywords: '蔬果，蔬菜，水果，建议，误区，刘爱玲，膳食，含量，纤维', tname: '综合资讯', media_name: '中国网财经', tid: '103', ctime: '2026-05-25 19:48:56', intro: '', url: 'https://www.sohu.com/a/1027472090_436021' }
]
function envOf(articles, opts) {
  const o = opts || {}
  return {
    showapi_res_code: o.code == null ? 0 : o.code,
    showapi_res_error: o.error || '',
    showapi_res_id: '6af93dacfb638c13ebb404a4',
    showapi_fee_num: 1,
    showapi_res_body: o.body || {
      ret_code: '0', remark: '查询成功！',
      pagebean: {
        // 上游真实固定假值：不随 key/tid 变化，守卫用它验证「不采信」。
        allNum: 1000, allPages: 50, currentPage: 1, maxResult: 20,
        contentlist: articles
      }
    }
  }
}
function ctxOf(responder) {
  const calls = []
  return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}
function okResp(env) { return () => ({ ok: true, data: env, statusCode: 200, bytes: 100, ms: 10 }) }
const TOPICS = ['健康小知识', '保健知识', '男性健康', '女性健康', '老年人健康', '亚健康调理']
const DIRTY = ['90-86', '90-87', '90-88', 'appKey', 'showapi', 'key=', 'tid=', 'page=',
  'route.showapi.com', '（上游未分类）', '已省略', '原文较长', '内容较长已截断', '健康详情 6']
function dirtyHits(text) {
  const s = String(text || '')
  const hits = DIRTY.filter(k => s.indexOf(k) >= 0)
  if (/`[^`]*`/.test(s)) hits.push('反引号代码')
  if (/[0-9a-f]{20,}/i.test(s)) hits.push('24位条目编号')
  return hits
}
function fakeDb(opts) {
  const o = opts || {}
  const store = {}
  const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async q => (store[n] || []).find(r => match(r, q)) || null,
        find: () => ({ toArray: async () => (store[n] || []).slice() }),
        updateOne: async (q, patch) => { const r = (store[n] || []).find(x => match(x, q)); if (r) for (const k of Object.keys(patch.$set || {})) r[k] = patch.$set[k]; return { modifiedCount: r ? 1 : 0 } },
        insertOne: async d => { (store[n] = store[n] || []).push({ ...d }); return { insertedId: 'x' } }
      }
    }
  }
}
function qqDb() {
  const db = fakeDb()
  db._store.bot_config = [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_runtime_state',
    disabled: { 'recipe-showapi': true, 'disease-showapi': true, 'news-showapi': true } }]
  db._store.plugin_credentials = [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_credentials',
    values: { showapiAppKey: 'SECRET_APPKEY_XYZ_1234' } }]
  return db
}

;(async () => {
  section('A 源码契约（真源 / 单次无参数请求 / 显式标注 / 不采信假总量）')
  ok('A1 六大方向词常量与主题字表都在，且主题字表不用于构造请求',
    Array.isArray(ENTRY.TOPIC_WORDS) && ENTRY.TOPIC_WORDS.length === 6 &&
    TOPICS.every(t => ENTRY.TOPIC_WORDS.indexOf(t) >= 0) &&
    ENTRY.TOPIC_HINTS && TOPICS.every(t => Array.isArray(ENTRY.TOPIC_HINTS[t]) && ENTRY.TOPIC_HINTS[t].length))
  ok('A2 topic 分支存在，且只发 page 不构造 key / tid',
    SRC.indexOf("} else if (intent.mode === 'topic')") >= 0 &&
    SRC.indexOf('path = PATH_SEARCH\n      form = { page: String(page) }\n    } else {') >= 0)
  ok('A3 buildTopicBrowse / replyTopicBrowse 已导出且 0 条 fail-closed',
    typeof ENTRY.buildTopicBrowse === 'function' && typeof ENTRY.replyTopicBrowse === 'function' &&
    SRC.indexOf("return declineErr('HEALTH_NOT_FOUND',") >= 0 &&
    SRC.indexOf('上游本页 0 条') >= 0)
  ok('A4 显式标注「非精确检索」+ displayText 未截断原文契约',
    SRC.indexOf('这个词条的精确检索结果') >= 0 &&
    SRC.indexOf('r.data.displayText = text') >= 0 &&
    SRC.indexOf('r.data.browse = true') >= 0)
  ok('A5 不采信上游固定假总量（total 取本页真实条数、分页总量清 0）',
    SRC.indexOf('r.data.total = picked.length') >= 0 &&
    SRC.indexOf('page: meta.page, allPages: 0, allNum: 0, maxResult: 0') >= 0)
  ok('A6 正文不落条目编号 / 反引号 / 接口编号（净化口径）',
    SRC.indexOf("lines.push('   详情：健康详情 ' + it.id)") >= 0 &&
    SRC.indexOf('// 2026-11-15：正文不落条目编号') >= 0)
  ok('A7 普通关键词检索分派与 buildSearch 逐字未改',
    SRC.indexOf("if (intent.keyword) form.key = intent.keyword") >= 0 &&
    SRC.indexOf("if (intent.categoryId) form.tid = intent.categoryId") >= 0 &&
    SRC.indexOf("const total = Number(pb.allNum) || list.length") >= 0)

  section('B 六大方向词真跑：单次无参数请求 + 真实条目 + 显式标注')
  const results = {}
  for (const t of TOPICS) {
    const c = ctxOf(okResp(envOf(REAL)))
    const r = await ENTRY.run(t, c)
    results[t] = { r, c }
    const d = r.data || {}
    const spec = c.calls[0] || {}
    const form = spec.form || {}
    ok('B·' + t + ' 认领 + 单次 /90-87 + 表单只有 page（无 key / tid）',
      ENTRY.claim(t) === true && c.calls.length === 1 && spec.path === '/90-87' &&
      Object.keys(form).length === 1 && form.page === '1' && form.key === undefined && form.tid === undefined,
      { calls: c.calls.length, path: spec.path, form })
    ok('B·' + t + ' 返回成功、标记为浏览、条目来自上游真实返回',
      r.ok === true && d.browse === true && d.topic === t && Array.isArray(d.items) &&
      d.items.length > 0 && d.items.every(it => REAL.some(x => x.title === it.title && x.id === it.id)),
      { ok: r.ok, browse: d.browse, count: d.items && d.items.length })
    ok('B·' + t + ' 显式标注非精确检索、正文净化、未采信假总量',
      r.ok === true && d.replyText.indexOf('没有「' + t + '」这个词条的精确检索结果') >= 0 &&
      d.replyText.indexOf('全部来自真实查询，不是预设内容') >= 0 &&
      d.total === d.items.length && d.total < 1000 &&
      d.pagination.allNum === 0 && d.pagination.allPages === 0 &&
      d.displayText === d.replyText &&
      dirtyHits(d.replyText).length === 0,
      { total: d.total, dirty: dirtyHits(d.replyText), head: String(d.replyText || '').split('\n').slice(0, 3) })
  }
  ok('B13 主题挑选真的按方向区分（男性健康命中「男子」、老年人健康命中「岁 / 银发 / 养老」）',
    results['男性健康'].r.data.topicFiltered === true &&
    results['男性健康'].r.data.items.some(x => x.title.indexOf('男子') >= 0) &&
    results['老年人健康'].r.data.topicFiltered === true &&
    results['老年人健康'].r.data.items.some(x => /岁|银发|养老/.test(x.title)),
    { male: results['男性健康'].r.data.items.map(x => x.title),
      elder: results['老年人健康'].r.data.items.map(x => x.title) })
  ok('B14 主题字一个都没命中时如实展示本页全部条目并标注「本页共」',
    (() => {
      const d = results['保健知识'].r.data
      return d.topicFiltered === false && d.items.length === REAL.length &&
        d.replyText.indexOf('本页共 ' + REAL.length + ' 条') >= 0
    })(), { filtered: results['保健知识'].r.data.topicFiltered,
      count: results['保健知识'].r.data.items.length })

  section('C 0 条 / 上游错误 / 额度耗尽一律 fail-closed，绝不编造')
  {
    const c0 = ctxOf(okResp(envOf([])))
    const r0 = await ENTRY.run('男性健康', c0)
    ok('C1 上游本页 0 条 → HEALTH_NOT_FOUND，ok=false，零编造条目',
      r0.ok === false && r0.error.code === 'HEALTH_NOT_FOUND' &&
      r0.data.decline === false && !r0.data.replyText, r0)
    const c7 = ctxOf(okResp(envOf([], { code: -7, error: '可调用次数或流量为0,没有可用资源包', body: {} })))
    const r7 = await ENTRY.run('女性健康', c7)
    ok('C2 额度耗尽 -7 → SHOWAPI_RES_CODE 逐字回上游原因，不伪装成成功',
      r7.ok === false && r7.error.code === 'SHOWAPI_RES_CODE' &&
      r7.error.message.indexOf('可调用次数或流量为0') >= 0, r7.error)
    const cNo = { requestJson: undefined }
    const rNo = await ENTRY.run('男性健康', cNo)
    ok('C3 无受控 HTTP 通道 → HTTP_NOT_AVAILABLE，不自行联网',
      rNo.ok === false && rNo.error.code === 'HTTP_NOT_AVAILABLE')
  }

  section('D 原有链路零改动（普通关键词 / 分类 / 类目 / 详情）')
  {
    const c1 = ctxOf(okResp(envOf(REAL)))
    const r1 = await ENTRY.run('查健康 肝硬化', c1)
    ok('D1 普通关键词仍发 key 精确检索，不带 browse 标记',
      r1.ok === true && c1.calls[0].form.key === '肝硬化' &&
      c1.calls[0].form.tid === undefined && !r1.data.browse, c1.calls[0].form)
    const catEnv = envOf([], { body: { ret_code: '0', list: [{ id: 103, name: '综合资讯' }, { id: 101, name: '疾病科普' }] } })
    const c2 = ctxOf(okResp(catEnv))
    const r2 = await ENTRY.run('健康分类', c2)
    ok('D2 分类列表仍走 /90-86 无参数', r2.ok === true && c2.calls[0].path === '/90-86' &&
      Object.keys(c2.calls[0].form).length === 0 && r2.data.mode === 'categories')
    const c3 = ctxOf(okResp(envOf(REAL)))
    const r3 = await ENTRY.run('健康栏目 103', c3)
    ok('D3 栏目浏览仍只发 tid，不误入 topic 模式',
      r3.ok === true && c3.calls[0].form.tid === '103' && c3.calls[0].form.key === undefined && !r3.data.browse,
      c3.calls[0].form)
    const detailEnv = envOf([], { body: { ret_code: '0', item: { id: REAL[0].id, title: REAL[0].title, content: '正文', intro: '' } } })
    const c4 = ctxOf(okResp(detailEnv))
    const r4 = await ENTRY.run('健康详情 ' + REAL[0].id, c4)
    ok('D4 详情仍走 /90-88 且真带 id', r4.ok === true && c4.calls[0].path === '/90-88' &&
      c4.calls[0].form.id === REAL[0].id && r4.data.mode === 'detail')
    const c5 = ctxOf(okResp(catEnv))
    const r5 = await ENTRY.run('健康', c5)
    ok('D5 空关键词仍降级到分类列表，不编造空查询',
      r5.ok === true && c5.calls[0].path === '/90-86' && r5.data.mode === 'categories')
    const c6 = ctxOf(okResp(envOf(REAL)))
    await ENTRY.run('男性健康 饮食', c6)
    ok('D6 方向词后额外带检索词时不擅自改写意图（仍按原关键词检索）',
      c6.calls[0].form.key !== undefined, c6.calls[0].form)
  }

  section('E QQ 桥接层两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
  {
    const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
    const stub = { calls: [], requestJson: async spec => { stub.calls.push(spec); return okResp(envOf(REAL))(spec) } }
    const r = await BRIDGE.resolve(qqDb(), '男性健康', ctx,
      { http: stub, credentialFor: async () => 'SECRET_APPKEY_XYZ_1234' })
    ok('E1 QQ 点「男性健康」被 health-showapi 认领，单次真调',
      r.claimed === true && r.source === 'plugin:health-showapi' && stub.calls.length === 1,
      { source: r.source, calls: stub.calls.length })
    ok('E2 下发正文含显式标注 + 上游真实标题，且无技术字样',
      r.content.indexOf('没有「男性健康」这个词条的精确检索结果') >= 0 &&
      r.content.indexOf('29岁男子抽烟十多年') >= 0 &&
      r.content.indexOf('仅供娱乐参考') < 0 &&
      dirtyHits(r.content).length === 0,
      { dirty: dirtyHits(r.content), head: String(r.content || '').split('\n').slice(0, 4) })
    ok('E3 短内容不误加分页四钮（若带键盘则官方结构校验通过）',
      !r.keyboard || (KB.validate(KB.toOfficial(r.keyboard)).ok === true),
      { keyboard: r.keyboard })
    const stub2 = { calls: [], requestJson: async spec => { stub2.calls.push(spec); return okResp(envOf([]))(spec) } }
    const r2 = await BRIDGE.resolve(qqDb(), '女性健康', ctx,
      { http: stub2, credentialFor: async () => 'SECRET_APPKEY_XYZ_1234' })
    ok('E4 上游 0 条时 QQ 侧如实回「查询失败」，不出现编造条目',
      r2.content.indexOf('查询失败') >= 0 && r2.content.indexOf('上游本页 0 条') >= 0 &&
      r2.content.indexOf('编造') < 0, r2.content.slice(0, 120))
  }

  section('F 变异（逐字替换后真跑，必须翻红）')
  {
    // M1 topic 分支偷偷把方向词当 key 发回去 ⇒ 又变成「查询失败」
    const v1 = loadVariant(replaceOnce(SRC,
      'form = { page: String(page) }\n    } else {',
      'form = { page: String(page), key: intent.keyword }\n    } else {', 'M1 回退成关键词检索'))
    const c1 = ctxOf(okResp(envOf(REAL)))
    const r1 = await v1.run('男性健康', c1)
    ok('M1 方向词重新当 key 发 → 请求带 key（翻红）',
      !!(c1.calls[0].form && c1.calls[0].form.key)); m++

    // M2 0 条编造成成功
    const v2 = loadVariant(replaceOnce(SRC,
      "    return declineErr('HEALTH_NOT_FOUND',\n      'ShowAPI 当前未返回任何健康知识（上游本页 0 条，可能是调用额度用尽或上游暂不可用）', explicit)",
      "    return { ok: true, data: { schema: SCHEMA, mode: 'search', items: [{ type: 'article', title: '编造的健康知识' }], replyText: '编造的健康知识' } }",
      'M2 0 条编造成功'))
    const r2 = await v2.run('男性健康', ctxOf(okResp(envOf([]))))
    ok('M2 上游 0 条被包装成成功并编出条目（翻红）', r2.ok === true && !!r2.data.replyText); m++

    // M3 去掉显式标注（冒充精确命中）
    const v3 = loadVariant(replaceOnce(SRC,
      '  r.data.replyText = text\n  r.data.displayText = text',
      "  r.data.replyText = '**' + topic + '**\\n' + picked.map(x => x.title).join('\\n')\n  r.data.displayText = r.data.replyText",
      'M3 去掉非精确检索标注'))
    const r3 = await v3.run('男性健康', ctxOf(okResp(envOf(REAL))))
    ok('M3 不再声明「非精确检索」→ 冒充精确命中（翻红）',
      r3.ok === true && r3.data.replyText.indexOf('精确检索结果') < 0); m++

    // M4 重新采信上游假总量
    const v4 = loadVariant(replaceOnce(SRC,
      '  r.data.total = picked.length',
      '  r.data.total = Number((body.pagebean || {}).allNum) || picked.length', 'M4 采信假 allNum'))
    const r4 = await v4.run('男性健康', ctxOf(okResp(envOf(REAL))))
    ok('M4 把上游固定假值 1000 当命中数（翻红）', r4.ok === true && r4.data.total === 1000); m++

    // M5 topic 分支被关掉 ⇒ 退回 key 检索
    const v5 = loadVariant(replaceOnce(SRC,
      'if (topic && (!keyword || keyword === topic || topic.indexOf(keyword) >= 0)) {',
      'if (false) {', 'M5 关闭 topic 分派'))
    const c5 = ctxOf(okResp(envOf(REAL)))
    await v5.run('男性健康', c5)
    ok('M5 六大方向词退回关键词检索（翻红）',
      !!(c5.calls[0].form && c5.calls[0].form.key)); m++

    // M6 displayText 被截断 ⇒ 完整原文丢失
    const v6 = loadVariant(replaceOnce(SRC,
      '  r.data.displayText = text',
      '  r.data.displayText = text.slice(0, 120)', 'M6 截断完整原文'))
    const r6 = await v6.run('男性健康', ctxOf(okResp(envOf(REAL))))
    ok('M6 完整原文视图被截断（翻红）',
      r6.ok === true && r6.data.displayText.length < r6.data.replyText.length); m++

    // M7 sources 撒谎（声称按关键词检索）
    const v7 = loadVariant(replaceOnce(SRC,
      "const note = '按最新页面检索，第 ' + String(meta.page) + ' 页（未发送关键词与类目编号）'",
      "const note = '关键词检索 ' + topic", 'M7 来源说明撒谎'))
    const r7 = await v7.run('男性健康', ctxOf(okResp(envOf(REAL))))
    ok('M7 来源说明不再如实写「未发送关键词」（翻红）',
      r7.ok === true && r7.data.sources[0].note.indexOf('未发送关键词') < 0); m++
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 / ' + m + ' 组变异 ===')
  if (fail) { console.log('失败项：' + bad.join('；')); process.exit(1) }
  console.log('✅ 健康知识六大方向按钮修复守卫全部通过')
  process.exit(0)
})().catch(e => { console.error('FATAL', e); process.exit(1) })
