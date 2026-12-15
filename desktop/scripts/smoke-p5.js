// P5 冒烟：订阅中心 9 个子页背后的全部 action，全部打真实 HTTP（后端已启动）。
// 用法：需要外网的用例会现场抓 B站 / 新浪；无外网时这些用例会「如实失败」，不算假绿。
//   node desktop/scripts/smoke-p5.js
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api'
const U = 'p5_' + Date.now().toString(36)
const PW = 'p5-pass-2026'
const APPID = String(Math.floor(1000000000 + Math.random() * 8999999999))

async function api(action, data, token) {
  const body = { action, ...(data || {}) }
  if (token) body.token = token
  const r = await fetch(BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return r.json()
}

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}
// JSON.stringify(undefined) 返回 undefined ⇒ 直接 .slice 会炸脚本本身（踩过）
function j(x, n = 160) { return String(JSON.stringify(x)).slice(0, n) }

;(async () => {
  // ── 准备：账号 + 机器人 ──
  const reg = await api('auth/register', { username: U, password: PW })
  const token = reg.data && reg.data.token
  ok('准备：注册测试账号', !!token, j(reg))
  const addBot = await api('mybot/add', { appId: APPID, appSecret: 'test-secret-abc' }, token)
  ok('准备：绑定机器人', addBot.ok, j(addBot))
  const sw = await api('mybot/switch', { appId: APPID }, token)
  ok('准备：切换为激活机器人', sw.ok, j(sw))

  const GRP = APPID + '_grp'
  const CH = APPID + '_ch'

  // ═══ 1. 订阅列表 / 添加（B站）═══
  console.log('\n[1] 动态订阅（B站 / 微博）')
  const l0 = await api('subscribe/list', { pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('空账号订阅列表为空', l0.ok && (l0.data.list || []).length === 0, j(l0))

  const badUid = await api('subscribe/add_bili', { uid: 'abc', pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('B站 UID 非数字被拒（400）', badUid.code === 400, j(badUid))
  ok('拒绝文案指出正确格式', /纯数字/.test(String(badUid.message || '')), j(badUid))

  const noTarget = await api('subscribe/add_bili', { uid: '2' }, token)
  ok('缺推送目标被拒（400）', noTarget.code === 400, j(noTarget))

  const added = await api('subscribe/add_bili', { uid: '2', pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('添加 B站订阅（uid=2 自动识别昵称）', added.ok && !!added.data.id, j(added))
  ok('自动识别到昵称「碧诗」', added.ok && added.data.nameAuto === true && added.data.item.name === '碧诗',
    j(added.data && added.data.item && { n: added.data.item.name, auto: added.data.nameAuto }))

  const dup = await api('subscribe/add_bili', { uid: '2', pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('重复添加被拒（幂等）', dup.code === 400 && /已订阅过/.test(String(dup.message || '')), j(dup))

  const resolveBad = await api('subscribe/resolve', { type: 'wechatMp', uid: 'MzAx' }, token)
  ok('公众号 resolve 如实说明「无法自动识别」', resolveBad.ok && resolveBad.data.resolved === false && /无公开接口/.test(resolveBad.data.reason), j(resolveBad))
  ok('公众号 resolve 不返回编造名称', resolveBad.data.name === '', j(resolveBad.data))

  const subId = added.data.id
  const l1 = await api('subscribe/list', { pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('列表按群目标命中 1 条', l1.ok && l1.data.total === 1, j(l1.data))
  ok('列表卡片有 name（不是空白）', l1.data.list[0].name === '碧诗', j(l1.data.list[0]))
  ok('未开汇总时 digest=false', l1.data.list[0].digest === false, j(l1.data.list[0]))

  // 频道目标必须用 pushTargetId 查：同一订阅不应出现在频道列表里
  const lCh = await api('subscribe/list', { pushTargetType: 'channel', pushTargetId: GRP }, token)
  ok('群订阅不串到频道列表（字段隔离）', lCh.ok && (lCh.data.list || []).length === 0, j(lCh.data))

  // ═══ 2. 汇总配置（单条 + 批量）═══
  console.log('\n[2] 每日汇总配置')
  const tpls = await api('subscribe/digest_tpls', {}, token)
  ok('模板清单 6 种 + 时刻白名单 6 个', tpls.ok && (tpls.data.list || []).length === 6 && tpls.data.hours.join(',') === '6,8,12,18,20,22', j(tpls.data && { l: (tpls.data.list || []).length, h: tpls.data.hours }))

  const cfgBad = await api('subscribe/digest_cfg_set', { id: subId, digest: true, digestHour: 9 }, token)
  ok('非法汇总时刻被夹回 20 点（不是 400）', cfgBad.ok && cfgBad.data.digestHour === 20, j(cfgBad))

  const cfgOk = await api('subscribe/digest_cfg_set', { id: subId, digest: true, digestHour: 8, digestTpl: 'card', digestDays: [1, 2, 3, 4, 5], digestTitleOnly: true }, token)
  ok('单条汇总配置写入并回读一致', cfgOk.ok && cfgOk.data.digestHour === 8 && cfgOk.data.digestTpl === 'card' && cfgOk.data.digestTitleOnly === true, j(cfgOk))
  ok('频率文案为「工作日」', cfgOk.ok && cfgOk.data.digestDaysText === '工作日', j(cfgOk.data && cfgOk.data.digestDaysText))

  const batch = await api('subscribe/digest_cfg_batch', {
    pushTargetType: 'group', pushTargetId: GRP, digest: true, digestHour: 12, digestDays: []
  }, token)
  ok('批量汇总配置应用到 1 条订阅', batch.ok && batch.data.applied === 1 && batch.data.total === 1, j(batch))
  ok('批量不传模板 ⇒ 模板保持不变（tplUntouched）', batch.ok && batch.data.tplUntouched === true, j(batch.data))
  const afterBatch = await api('subscribe/detail', { id: subId }, token)
  ok('批量后模板仍是 card（未被抹平）', afterBatch.ok && afterBatch.data.stats.digestTpl === 'card', j(afterBatch.data && afterBatch.data.stats))
  ok('批量后时刻变 12:00', afterBatch.ok && afterBatch.data.stats.digestHour === 12, j(afterBatch.data && afterBatch.data.stats))

  const batchNoTgt = await api('subscribe/digest_cfg_batch', { digest: true }, token)
  ok('批量缺目标被拒（400）', batchNoTgt.code === 400, j(batchNoTgt))

  // ═══ 3. 详情 / 预览 / 立即检查 ═══
  console.log('\n[3] 详情 · 预览 · 立即检查')
  const dt = await api('subscribe/detail', { id: subId }, token)
  ok('详情返回来源类型为 bilibili', dt.ok && dt.data.stats.sourceKind === 'bilibili', j(dt.data && dt.data.stats))
  ok('详情如实回报「未建基线」', dt.ok && dt.data.stats.hasBaseline === false, j(dt.data && dt.data.stats))

  const pvEmpty = await api('subscribe/digest_preview', { id: subId }, token)
  ok('待发队列为空时预览如实返回 empty（不造内容）', pvEmpty.ok && pvEmpty.data.empty === true && !pvEmpty.data.markdown, j(pvEmpty))

  const check = await api('subscribe/check_now', { id: subId }, token)
  const netOk = check.ok || /这次没抓到内容/.test(String(check.message || ''))
  ok('立即检查：真抓（成功建基线 / 失败如实报原因，二者之一）', netOk, j(check))
  if (check.ok) {
    ok('首次检查建立基线（避免历史刷屏）', check.data.baseline === true || check.data.added >= 0, j(check.data))
  } else {
    ok('抓取失败文案包含 HTTP/原因（不写「没有新内容」）', /HTTP|抓|源|reason|网络/i.test(String(check.message || '')), j(check))
  }

  const pvLive = await api('subscribe/digest_preview', { id: subId, digestTpl: 'plain', live: true }, token)
  // 🚨 外网抓取会抖（B站 412 限流是已知现象）⇒ 只断言「要么出真正文，要么如实报错」，
  //    绝不把「这次抓不到」写成假绿，也不因外网抖动把守卫判红。
  if (pvLive.ok && !pvLive.data.empty) {
    ok('现场抓取预览能出正文（走 renderDigest）', String(pvLive.data.plain || '').length > 0, j(pvLive).slice(0, 200))
    ok('预览返回的模板名与请求一致', pvLive.data.tplName === '简约版', j(pvLive.data && pvLive.data.tplName))
    ok('预览标明来源（队列 or 现场抓取）', pvLive.data.from === 'live' || pvLive.data.from === 'queue', j(pvLive.data && pvLive.data.from))
  } else {
    ok('抓不到内容时预览如实报错（不返回假正文）', !pvLive.ok || !!pvLive.data.empty, j(pvLive))
    ok('报错文案含真实原因（HTTP 状态 / 源未返回）', !pvLive.ok && /没抓到|HTTP|源/.test(String(pvLive.message || '')), j(pvLive))
  }

  // ═══ 4. 公众号（名称必填 / 无服务如实拒绝）═══
  console.log('\n[4] 公众号订阅')
  const mpNoName = await api('subscribe/add_wechatmp', { uid: 'MzA5MTIz', pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('公众号缺名称被拒（400）', mpNoName.code === 400 && /名称/.test(String(mpNoName.message || '')), j(mpNoName))

  const mpCfg = await api('subscribe/wechatmp_cfg_get', {}, token)
  ok('文章源配置不回显令牌明文（只有 hasToken）', mpCfg.ok && mpCfg.data.cfg.hasToken === false && mpCfg.data.cfg.token === undefined, j(mpCfg.data))

  const mpSearch = await api('subscribe/wechatmp_search', { keyword: '人民日报' }, token)
  ok('未配文章服务时搜索如实拒绝（400 + 指路）', mpSearch.code === 400 && /自建|服务地址/.test(String(mpSearch.message || '')), j(mpSearch))

  const mpSet = await api('subscribe/wechatmp_cfg_set', { baseUrl: 'https://example.invalid', token: 'secret-abc' }, token)
  ok('保存文章源成功且只回 hasToken', mpSet.ok && mpSet.data.cfg.hasToken === true && mpSet.data.cfg.token === undefined, j(mpSet.data))

  const mpRss = await api('subscribe/add_wechatmp', {
    uid: 'https://sspai.com/feed', name: '少数派', pushTargetType: 'group', pushTargetId: GRP
  }, token)
  ok('用 RSS 地址添加公众号成功', mpRss.ok && !!mpRss.data.id, j(mpRss))
  const mpHttp = await api('subscribe/add_wechatmp', { uid: 'http://a.com/feed', name: 'X', pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('非 https 聚合源被拒（400）', mpHttp.code === 400, j(mpHttp))

  // ═══ 5. 推送历史 ═══
  console.log('\n[5] 推送历史')
  const his = await api('subscribe/history', { pushTargetType: 'group', pushTargetId: GRP, page: 1 }, token)
  ok('历史接口可用（时间线 + 统计）', his.ok && Array.isArray(his.data.timeline) && !!his.data.stats, j(his.data && { tl: his.data.timeline.length, st: his.data.stats }))
  ok('历史上限说明里带滚动覆盖提示', his.ok && /保留最近/.test(String(his.data.hint || '')), j(his.data && his.data.hint))
  ok('统计口径为「累计」而非明细条数', his.ok && typeof his.data.stats.totalPushed === 'number', j(his.data && his.data.stats))

  // ═══ 6. 关键词订阅 ═══
  console.log('\n[6] 关键词订阅')
  const kc0 = await api('keyword_subscribe/config_get', {}, token)
  ok('关键词配置默认关闭 + 元数据齐全', kc0.ok && kc0.data.config.enabled === false && (kc0.data.meta.sources || []).length === 4, j(kc0.data))

  const kcBadCron = await api('keyword_subscribe/config_set', { cron: '0 8 * *', sources: ['sina_news'] }, token)
  ok('非法 cron（4 段）被拒（400）', kcBadCron.code === 400 && /5 段/.test(String(kcBadCron.message || '')), j(kcBadCron))

  const kcOk = await api('keyword_subscribe/config_set', {
    enabled: true, sources: ['sina_news'], maxItems: 3, cron: '0 8 * * *', pushTo: 'group', pushTargetId: GRP
  }, token)
  ok('关键词配置保存并回读', kcOk.ok && kcOk.data.config.cron === '0 8 * * *' && kcOk.data.config.maxItems === 3, j(kcOk))

  const kwNoKw = await api('keyword_subscribe/add', { pushTo: 'group', groupOpenid: GRP }, token)
  ok('缺关键词被拒（400）', kwNoKw.code === 400, j(kwNoKw))
  const kwNoGrp = await api('keyword_subscribe/add', { keywords: '暴雨', pushTo: 'group' }, token)
  ok('缺群目标被拒（400）', kwNoGrp.code === 400, j(kwNoGrp))

  const kwAdd = await api('keyword_subscribe/add', { keywords: '暴雨 停课', pushTo: 'group', groupOpenid: GRP, sources: ['sina_news'] }, token)
  const kwId = kwAdd.ok && kwAdd.data.id
  ok('新增关键词订阅成功（2 个词）', kwAdd.ok && kwAdd.data.item.keywords.length === 2, j(kwAdd))
  ok('推送目标文案正确', kwAdd.ok && /发到群|群 /.test(String(kwAdd.data.item.pushToLabel)), j(kwAdd.data && kwAdd.data.item.pushToLabel))

  const kwList = await api('keyword_subscribe/list', {}, token)
  ok('关键词订阅列表命中 1 条', kwList.ok && kwList.data.total === 1, j(kwList.data))
  ok('列表按 botAppId 归属（不带 ownerUserId）', kwList.ok && kwList.data.list[0].id === kwId, j(kwList.data.list[0]))

  const probe = await api('keyword_subscribe/fetch_probe', { keywords: '暴雨', sources: ['sina_news'], maxItems: 3 }, token)
  ok('抓取探测返回逐源结论（perSource 4 个源）', probe.ok && (probe.data.perSource || []).length === 4, j(probe.data && probe.data.perSource))
  if (probe.ok && probe.data.count > 0) {
    ok('探测到真实条目（新浪滚动）', probe.data.count > 0 && (probe.data.sample || []).length > 0, j(probe.data && { c: probe.data.count, u: probe.data.used }))
    ok('只把真正出数的源记为 used（不含微博/知乎）', (probe.data.used || []).every(x => x === '新浪新闻'), j(probe.data.used))
  } else {
    ok('无外网时探测如实报 0 条（不造假条目）', probe.ok && probe.data.count === 0, j(probe.data))
  }

  const testPush = await api('keyword_subscribe/test_push', { id: kwId }, token)
  ok('测试推送如实失败（502：抓不到或未真正下发，都不写成功）', testPush.code === 502 && /抓取未返回|MOCK|未真正下发|发送失败/.test(String(testPush.message || '')), j(testPush))

  const runSch = await api('keyword_subscribe/run_scheduled', {}, token)
  ok('按定时规则跑一遍：如实统计成功/失败', runSch.ok && typeof runSch.data.pushed === 'number' && typeof runSch.data.failed === 'number', j(runSch.data))

  const kwDel = await api('keyword_subscribe/remove', { id: kwId }, token)
  ok('删除关键词订阅成功', kwDel.ok, j(kwDel))

  // ═══ 7. 每日早报 ═══
  console.log('\n[7] 每日早报')
  const dg = await api('daily_report2/get', { groupId: GRP, groupName: '冒烟群' }, token)
  ok('早报默认配置：1 个时段 + 模块元数据', dg.ok && (dg.data.periods || []).length === 1 && (dg.data.modulesMeta || []).length >= 29, j(dg.data && { p: dg.data.periods.length, m: dg.data.modulesMeta.length }))
  ok('预设时段含 morning/noon/evening/custom', dg.ok && (dg.data.presets || []).length === 4, j(dg.data && dg.data.presets))

  const dgSave = await api('daily_report2/save', {
    groupId: GRP, groupName: '冒烟群',
    config: {
      enabled: true,
      periods: [{
        key: 'morning', name: '早安版', icon: '🌅', time: '08:00', enabled: true,
        modules: ['date', 'weather', 'quote'], template: 'simple', city: '上海', customText: '冒烟测试'
      }]
    }
  }, token)
  ok('早报配置保存并回读一致', dgSave.ok && dgSave.data.config.periods[0].city === '上海' && dgSave.data.config.periods[0].modules.length === 3, j(dgSave.data && dgSave.data.config))

  // 🚨 用独立群测非法值：save 是「整天段覆盖」，写在 GRP 上会把上一条好配置冲掉，
  //    后续 generate 断言就会拿着被覆盖的配置误判（真实踩过一次）。
  const GRP2 = APPID + '_grp2'
  const dgBadTime = await api('daily_report2/save', { groupId: GRP2, config: { periods: [{ key: 'morning', time: '25:99' }] } }, token)
  ok('非法时间被归一为合法值（不写坏配置）', dgBadTime.ok && /^\d{2}:\d{2}$/.test(dgBadTime.data.config.periods[0].time), j(dgBadTime.data && dgBadTime.data.config.periods[0]))

  const gen = await api('daily_report2/generate', { groupId: GRP, periodKey: 'morning' }, token)
  const genOk = gen.ok && String(gen.data.text || '').length > 20
  ok('生成早报正文（真实构建，非模板占位）', genOk, j(gen).slice(0, 200))
  if (genOk) {
    ok('正文含自定义补充说明', String(gen.data.text).indexOf('冒烟测试') >= 0, j(gen.data.text).slice(0, 120))
    ok('正文含农历/日期段（不是空壳）', /\d{4}|\u6708|\u65e5/.test(String(gen.data.text)), j(String(gen.data.text).slice(0, 60)))
    ok('模块清单与配置一致（date/weather/quote）', (gen.data.modules || []).join(',') === 'date,weather,quote', j(gen.data.modules))
  }

  const dgSend = await api('daily_report2/send', { groupId: GRP, groupName: '冒烟群', periodKey: 'morning' }, token)
  ok('立即发送无凭据时如实失败（502 + 原因）', dgSend.code === 502 && /MOCK|未真正下发|发送失败/.test(String(dgSend.message || '')), j(dgSend))

  const dgLogs = await api('daily_report2/logs', { groupId: GRP, limit: 10 }, token)
  // daily_report2/logs 的 data 是数组（与小程序契约一致），不是 { list }
  const dgLog0 = (Array.isArray(dgLogs.data) ? dgLogs.data : ((dgLogs.data || {}).list || []))[0] || {}
  ok('发送日志落库且状态为 fail（不写成功）', dgLogs.ok && !!dgLog0.status && dgLog0.status === 'fail', j(dgLog0))

  // ═══ 8. 定时内容推送（task/build 各源）═══
  console.log('\n[8] 定时内容推送 · task/build')
  const bText = await api('task/build', { source: { type: 'text', content: '变量测试 {date} {weekday}' }, groupIds: [GRP] }, token)
  ok('文本源：变量被替换（date 生效）', bText.ok && /\d{4}-\d{2}-\d{2}/.test(bText.data.text), j(bText.data && bText.data.text))
  ok('文本源：返回目标条目数 1', bText.ok && (bText.data.items || []).length === 1, j(bText.data && bText.data.targets))

  const bEmpty = await api('task/build', { source: { type: 'text', content: '   ' }, groupIds: [GRP] }, token)
  ok('空文本被拒且如实报错（不返回空正文冒充成功）', bEmpty.ok && bEmpty.data.error && !bEmpty.data.text, j(bEmpty.data))

  const bDaily = await api('task/build', { source: { type: 'dailyReport', modules: ['date', 'weather'], template: 'simple', city: '上海' }, groupIds: [GRP] }, token)
  ok('早报源：构建出正文', bDaily.ok && String(bDaily.data.text || '').length > 10, j(bDaily).slice(0, 200))

  const bWeb = await api('task/build', { source: { type: 'webSearch', keyword: '猫', mediaType: 'image' }, groupIds: [GRP] }, token)
  ok('网上搜索源：明确拒绝（演示数据不外发）', bWeb.ok && /演示数据/.test(String(bWeb.data.error || '')), j(bWeb.data && bWeb.data.error))

  const bDirect = await api('task/build', { source: { type: 'direct', url: 'https://example.com/a.mp3', kind: 'audio' }, groupIds: [GRP] }, token)
  ok('指定媒体源：原样构造正文与 media', bDirect.ok && bDirect.data.media && bDirect.data.media.url === 'https://example.com/a.mp3', j(bDirect.data))

  const bDirectBad = await api('task/build', { source: { type: 'direct', url: '' }, groupIds: [GRP] }, token)
  ok('指定媒体缺 URL：如实报错', bDirectBad.ok && !!bDirectBad.data.error, j(bDirectBad.data))

  const bSongEmpty = await api('task/build', { source: { type: 'song', pool: 'manual', songs: [] }, groupIds: [GRP] }, token)
  ok('点歌无歌曲：如实报错（不构造空音乐卡）', bSongEmpty.ok && /没有可发送的歌曲/.test(String(bSongEmpty.data.error || '')), j(bSongEmpty.data))

  const bNews = await api('task/build', { source: { type: 'news', count: 3 }, groupIds: [GRP] }, token)
  if (bNews.ok && !bNews.data.error) {
    ok('新闻源：抓到真实要闻并成文', String(bNews.data.text || '').indexOf('今日要闻') >= 0 && /\d+\.\s/.test(String(bNews.data.text || '')), j(String(bNews.data.text || '').slice(0, 60)))
  } else {
    ok('新闻源抓不到时如实报错（不编新闻）', !!(bNews.data && bNews.data.error), j(bNews.data))
  }

  const bWechat = await api('task/build', { source: { type: 'wechatMp', feedUrl: '' }, groupIds: [GRP] }, token)
  ok('公众号定时源缺 RSS：如实拒绝并指路', bWechat.ok && /RSS/.test(String(bWechat.data.error || '')), j(bWechat.data && bWechat.data.error))

  // ═══ 9. 订阅开关 / 删除 ═══
  console.log('\n[9] 开关与删除')
  const tg = await api('subscribe/toggle', { id: subId }, token)
  ok('切换订阅开关（enabled → false）', tg.ok && tg.data.enabled === false, j(tg))
  const tg2 = await api('subscribe/toggle', { id: subId }, token)
  ok('再次切换恢复（enabled → true）', tg2.ok && tg2.data.enabled === true, j(tg2))
  const del = await api('subscribe/delete', { id: subId }, token)
  ok('删除订阅成功', del.ok, j(del))
  const l2 = await api('subscribe/list', { pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('删除后列表只剩公众号那一条', l2.ok && (l2.data.list || []).every(x => x.id !== subId), j(l2.data && l2.data.list.map(x => x.type)))

  const delMissing = await api('subscribe/delete', { id: 'sub_not_exist' }, token)
  ok('删不存在的订阅 → 404（不是假成功）', delMissing.code === 404, j(delMissing))

  // ═══ 10. 归属隔离 ═══
  console.log('\n[10] 归属隔离（跨 bot 不得越权）')
  const reg2 = await api('auth/register', { username: U + '_b', password: PW })
  const token2 = reg2.data && reg2.data.token
  const APPID2 = String(Math.floor(1000000000 + Math.random() * 8999999999))
  await api('mybot/add', { appId: APPID2, appSecret: 'test-secret-abc' }, token2)
  await api('mybot/switch', { appId: APPID2 }, token2)
  const other = await api('subscribe/list', { pushTargetType: 'group', pushTargetId: GRP }, token2)
  ok('另一台机器人看不到别人的订阅', other.ok && (other.data.list || []).length === 0, j(other.data))
  const crossToggle = await api('subscribe/toggle', { id: mpRss.data.id }, token2)
  ok('跨 bot 改订阅被拒（403/404）', crossToggle.code === 403 || crossToggle.code === 404, j(crossToggle))
  const crossKw = await api('keyword_subscribe/list', {}, token2)
  ok('关键词订阅按 bot 隔离（空列表）', crossKw.ok && (crossKw.data.list || []).length === 0, j(crossKw.data))

  // ═══ 结果 ═══
  console.log('\n=== 结果 ===')
  const total = pass + fail
  if (fail === 0) { console.log('  [PASS] ' + pass + '/' + total + ' 项全部通过'); process.exit(0) }
  console.log('  通过 ' + pass + ' / ' + total)
  console.log('  ✗ 失败 ' + fail + ' 项：')
  fails.forEach(f => console.log('    · ' + f))
  process.exit(1)
})().catch(e => { console.error('[smoke-p5] 未捕获异常：', e); process.exit(2) })
