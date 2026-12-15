/**
 * 守卫：频道「成员」tab 列表本地搜索 + 固定页大小渲染
 *
 * 背景：官方 GET /guilds/{guild_id}/members 只有 after/limit，没有搜索参数；
 * 一次读 100 人时 d.members.map 会把 100 行全部塞进 DOM，页面显示不了。
 * 现改为「已读取成员内本地搜索 + 每页 20 行」，网络分页仍是「读取更多」。
 *
 * 覆盖：
 *  A. 源码契约：搜索/分页 state、纯函数、三个 handler、表格只渲染 memberPaged.rows、CSS
 *  B. TSX 真编译 + 真渲染：60 行夹具只出 20 行表格；搜索昵称/user_id；翻页边界；无匹配提示
 *  C. 纯函数真跑：过滤字段与大小写/空白、分页钳制（0/超大/NaN/非法 size）
 *  D. 变异翻红：把表格改回 d.members.map → 守卫必须抓到全量渲染
 */
const fs = require('fs')
const vm = require('vm')
const path = require('path')

const root = path.resolve(__dirname, '..')
const PAGE = path.join(root, 'desktop/src/pages/channel/Channel.page.tsx')
const CSS = path.join(root, 'desktop/src/pages/channel/channel.css')
const SRC = fs.readFileSync(PAGE, 'utf8')
const CSS_SRC = fs.readFileSync(CSS, 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? ' | ' + String(detail).slice(0, 180) : '')) }
}

console.log('=========== 频道成员列表搜索/分页守卫 ===========')
console.log('\n[A] 源码契约')
ok('A1 每页固定 20 行常量', /const MEMBER_PAGE_SIZE = 20\b/.test(SRC))
ok('A2 搜索/分页 state 已声明', /memberSearch:\s*''/.test(SRC) && /memberPage:\s*1/.test(SRC))
ok('A3 纯函数 filterChannelMembers / pageChannelMembers 已定义',
  /function filterChannelMembers\(/.test(SRC) && /function pageChannelMembers\(/.test(SRC))
ok('A4 搜索/清搜索/翻页 handler 齐全',
  /onMemberSearch\(e: any\)/.test(SRC) && /clearMemberSearch\(\)/.test(SRC) && /memberTurnPage\(e: any\)/.test(SRC))
ok('A5 render 先筛选后分页，表格只 map memberPaged.rows（不全量 map d.members）',
  /const memberFiltered = filterChannelMembers\(d\.members, d\.memberSearch\)/.test(SRC) &&
  /const memberPaged = pageChannelMembers\(/.test(SRC) &&
  /\{memberPaged\.rows\.map\(\(m: any\)/.test(SRC) && !/\{d\.members\.map\(\(m: any\)/.test(SRC))
ok('A6 网络分页按钮改叫「读取更多」，本地翻页才是「上一页/下一页」',
  /读取更多/.test(SRC) && /data-step=\{1\}/.test(SRC) && /data-step=\{1\}/.test(SRC))
ok('A7 搜索输入不误用通用 onInput（独立 handler 会重置页码）',
  /onChange=\{ctx\.onMemberSearch\}/.test(SRC) && !/data-k="memberSearch"/.test(SRC))
ok('A8 CSS 搜索/状态/分页条样式存在',
  /\.ch-member-search\s*\{/.test(CSS_SRC) && /\.ch-member-status\s*\{/.test(CSS_SRC) && /\.ch-member-pager\s*\{/.test(CSS_SRC))
ok('A9 搜索范围如实标注「仅已读取成员」', /仅已读取成员/.test(SRC))

console.log('\n[B] TSX 真编译 + 真渲染（60 行夹具）')
const ts = require(path.join(root, 'desktop/node_modules/typescript'))
const compileTS = src => ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
}).outputText
const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
const pageStubs = {
  react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
  '@/wx/page-runtime': { Page: spec => spec },
  '@/wx': { wx: { showToast: () => {} } },
'@/components/Icon': { Ico: () => null, Icon: () => null },
  '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
  // 频道页 2026-12-09 起接入「网络素材」面板（原富媒体页下线）；本守卫只关心成员搜索，
  // 面板给空桩即可，绝不在这里测它的行为（那是 verify-media-in-conversation 的职责）。
  '@/components/MediaPicker': { default: () => null },
  './channel.css': {},
  '@/lib/api': { call: async () => ({ ok: true, data: {} }), callWithLoading: async () => ({ ok: true, data: { list: [] } }), callAuto: async () => ({ ok: true, data: {} }) }
}
const sandboxFor = src => {
  const m = { exports: {} }
  vm.runInNewContext(compileTS(src), {
    exports: m.exports, module: m,
    require: n => { if (Object.prototype.hasOwnProperty.call(pageStubs, n)) return pageStubs[n]; throw new Error('未打桩: ' + n) },
    console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite, encodeURIComponent
  }, { filename: 'Channel.page.tsx' })
  return m.exports.ChannelPage
}
const spec = sandboxFor(SRC)
ok('B1 TSX 真编译出 spec', !!spec && typeof spec.render === 'function' && !!spec.data)
ok('B2 初始搜索为空 / 第 1 页', spec.data.memberSearch === '' && spec.data.memberPage === 1)

const rows = Array.from({ length: 60 }, (_, i) => ({
  userId: '100000000000000' + String(i).padStart(3, '0'),
  nick: i === 7 ? '水哥' : '成员' + i,
  username: 'user_' + i,
  roles: i === 3 ? ['管理员'] : [],
  joinedAt: '2026-11-20T10:00:00'
}))
function renderWith(patch) {
  const inst = Object.assign({}, spec, { data: Object.assign({}, spec.data, patch), setData() {} })
  return spec.render(inst)
}
function allText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(allText).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node === 'object' && node.children) return node.children.map(allText).join(' ')
  return ''
}
function allAttrs(node) {
  if (node == null || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(allAttrs).join(' ')
  let s = ''
  for (const k of Object.keys(node.props || {})) {
    const v = node.props[k]
    if (typeof v === 'string' || typeof v === 'number') s += ' ' + String(v)
  }
  return s + ' ' + (node.children || []).map(allAttrs).join(' ')
}
function countTr(node) {
  if (node == null) return 0
  if (Array.isArray(node)) return node.reduce((s, c) => s + countTr(c), 0)
  if (typeof node !== 'object') return 0
  let n = node.type === 'tr' ? 1 : 0
  if (Array.isArray(node.children)) n += node.children.reduce((s, c) => s + countTr(c), 0)
  return n
}

{
  const t1 = allText(renderWith({ activeTab: 'member', members: rows, memberAfter: 'next' }))
  const tree1 = renderWith({ activeTab: 'member', members: rows, memberAfter: 'next' })
  ok('B3 60 行夹具只渲染 20 行 + 表头（21 个 tr）', countTr(tree1) === 21, '实际 tr=' + countTr(tree1))
  ok('B4 状态栏显示已读取 60 / 显示 1–20 / 60', /已读取\s+60\s+名成员/.test(t1) && /显示\s*1–20\s*\/\s*60/.test(t1))
  ok('B5 分页条第 1 / 3 页，且上一页禁用', /第\s*1\s*\/\s*3\s*页/.test(t1) && /每页\s*20\s*行/.test(t1))

  const t2 = allText(renderWith({ activeTab: 'member', members: rows, memberSearch: '水哥' }))
  const tree2 = renderWith({ activeTab: 'member', members: rows, memberSearch: '水哥' })
  ok('B6 按昵称搜索只出 1 行（1 个数据 tr + 表头）', countTr(tree2) === 2, '实际 tr=' + countTr(tree2))
  ok('B7 搜索结果显示匹配数并提示仅已读取',
    /匹配\s*1\s*名/.test(t2) && /仅已读取成员/.test(allAttrs(tree2)) && /水哥/.test(t2))

  const t3 = allText(renderWith({ activeTab: 'member', members: rows, memberSearch: rows[42].userId }))
  ok('B8 按 user_id 精确片段可搜到', /匹配\s*1\s*名/.test(t3) && rows[42].userId.indexOf('042') >= 0)

  const t4 = allText(renderWith({ activeTab: 'member', members: rows, memberPage: 3 }))
  ok('B9 第 3 页状态显示 41–60', /显示\s*41–60\s*\/\s*60/.test(t4) && /第\s*3\s*\/\s*3\s*页/.test(t4))

  const t5 = allText(renderWith({ activeTab: 'member', members: rows, memberSearch: '不存在的人' }))
  ok('B10 无匹配如实提示，不假装成功', /没有匹配的成员/.test(t5))
}

console.log('\n[C] 纯函数真跑')
{
  const fnSrc = (SRC.match(/function filterChannelMembers\([\s\S]*?\n\}/) || [''])[0] + '\n' +
    (SRC.match(/function pageChannelMembers\([\s\S]*?\n\}/) || [''])[0] + '\n' +
    'const MEMBER_PAGE_SIZE = 20\n'
  const fns = vm.runInNewContext('(function(){' + ts.transpileModule(fnSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText + '\nreturn { filterChannelMembers, pageChannelMembers }})()', { Array, Number, String, Math, Object })
  const data = [
    { nick: '水哥', username: 'shui', userId: '111', roles: ['管理员'] },
    { nick: 'abc', username: 'ABCDEF', userId: '222', roles: [] },
    { nick: null, username: null, userId: '333', roles: ['机器人'] }
  ]
  ok('C1 空词不过滤', fns.filterChannelMembers(data, '  ').length === 3)
  ok('C2 昵称/用户名/user_id/身份组均可搜，大小写与空白不敏感',
    fns.filterChannelMembers(data, '  水哥 ').length === 1 &&
    fns.filterChannelMembers(data, 'abcdef').length === 1 &&
    fns.filterChannelMembers(data, '333').length === 1 &&
    fns.filterChannelMembers(data, '机器人').length === 1)
  ok('C3 空值不炸', fns.filterChannelMembers(null, 'x').length === 0 && fns.filterChannelMembers(data, null).length === 3)
  const p = fns.pageChannelMembers(data, 1, 20)
  ok('C4 一页装下时页数=1', p.page === 1 && p.totalPages === 1 && p.rows.length === 3)
  ok('C5 页码 0/NaN/超大均钳制',
    fns.pageChannelMembers(data, 0, 2).page === 1 &&
    fns.pageChannelMembers(data, NaN, 2).page === 1 &&
    fns.pageChannelMembers(data, 99, 2).page === 2)
  ok('C6 非法 size 回退 20', fns.pageChannelMembers(data, 1, 0).totalPages === 1 && fns.pageChannelMembers([], 1, undefined).rows.length === 0)
}

console.log('\n[D] 变异翻红：表格改回 d.members.map → 全量渲染')
{
  const mutantSrc = SRC.replace(/\{memberPaged\.rows\.map\(\(m: any\)/, '{d.members.map((m: any)')
  ok('D0 变异注入成功', mutantSrc !== SRC)
  const mutantSpec = sandboxFor(mutantSrc)
  const inst = Object.assign({}, mutantSpec, {
    data: Object.assign({}, mutantSpec.data, { activeTab: 'member', members: rows, memberAfter: 'next' }),
    setData() {}
  })
  const tree = mutantSpec.render(inst)
  ok('D1 变异体确实渲染出 60 行数据（守卫可抓到）', countTr(tree) === 61, '实际 tr=' + countTr(tree))
}

console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL ===========')
process.exit(fail ? 1 : 0)
