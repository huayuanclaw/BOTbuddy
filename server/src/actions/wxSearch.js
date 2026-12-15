// 公众号搜文章：服务端只读搜索入口（桌面端优先 + 网页版工作台唯一入口）
// ---------------------------------------------------------------------------
// 桌面端 2026-11-26 起服务端优先：webview 的独立 UA/分区会被搜狗 WAF 403；
// 渲染进程把本应用 wxsearch 会话的搜狗 cookie 带过来，服务端用同一会话出口抓取。
// 登录态门控：guard(user)，未登录 401；不读取机器人凭据、不碰用户机器人数据。
const { guard, ok, fail } = require('./_common')
const wxSearch = require('../wxSearch')

function regAll(reg) {
  reg('linkparser/wxSearch', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const keyword = String((payload && payload.keyword) || '').trim()
    if (!keyword) return fail('请填写搜索关键词', 400)
    const page = Number((payload && payload.page) || 1) || 1
    // 桌面端会把自身 wxsearch 浏览器会话里的搜狗 cookie 带过来；只接受白名单字符，
    // 绝不记录整串凭据（日志脱敏铁律），非法/过长一律当没有。
    const rawCookie = String((payload && payload.cookie) || '')
    const cookie = rawCookie.length <= 2000 && /^[A-Za-z0-9_=.%;,\s-]+$/.test(rawCookie) ? rawCookie : ''
    try {
      const data = await wxSearch.searchSogouWechat(keyword, page, cookie ? { cookie } : undefined)
      if (!data || !data.items) return fail('搜索服务返回异常', 500)
      return ok(data, data.note ? '未获取到文章：' + data.note : ('搜索到 ' + data.items.length + ' 篇文章'))
    } catch (e) {
      return fail('搜索失败：' + String((e && e.message) || e), 500)
    }
  })
}

module.exports = { regAll }
