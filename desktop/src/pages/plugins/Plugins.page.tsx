import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { Ico } from '@/components/Icon'
import './plugins.css'

// 插片中心 / 插件管理（P3 核心切片）：插片开关（含常开锁）· 内置模块与第三方插件统一列表 ·
// 开关 / 删除 / 导出 / 导入。
// 契约对齐小程序 pages/plugins/plugins.js。
// ⚠️ 合规：公开页不展示「每日运势」等封建迷信入口（BANNED_SOURCE_ENTRIES），
//    桌面端插片清单由服务端 slice/list 单一权威给出，前端不再内联第二份清单。
const TABS = [{ key: 'slices', name: '插片中心' }, { key: 'plugins', name: '模块与插件' }]

// 导出文件名用本地时间戳（到分钟），避免同名覆盖；不参与渲染，纯工具函数。
function fileStamp() {
  const d = new Date()
  const p = (n: number) => (n < 10 ? '0' + n : '' + n)
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes())
}

// 文件名只保留安全字符，避免插件 id 里混入路径分隔符
function fileSlug(s: string) {
  return String(s || '').replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 48) || 'plugin'
}

// 触发一次 JSON 下载（Electron 里等同系统下载 / 保存提示）。
// 成功返回空串，失败返回原因——由调用方如实展示，绝不假装导出成功。
function downloadJsonFile(name: string, json: string): string {
  try {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 2000)
    return ''
  } catch (e: any) {
    return String((e && e.message) || e)
  }
}

// 文件夹插件区的展开 / 收起状态：持久化到 localStorage，重开页面保持上次的选择。
// 只影响这块列表的显隐，不参与扫描 / 启停 / 卸载逻辑；读写失败一律按「展开」处理
// （宁可多显示，不能因为存储异常把插件列表藏起来）。
const FP_FOLD_KEY = 'plg_folder_folded'
function readFoldFlag(): boolean {
  try { return localStorage.getItem(FP_FOLD_KEY) === '1' } catch { return false }
}
function writeFoldFlag(v: boolean) {
  try { localStorage.setItem(FP_FOLD_KEY, v ? '1' : '0') } catch { /* 存储不可用不影响本次会话 */ }
}

export const PluginsPage = Page({
  name: 'plugins',
  data: {
    activeTab: 'slices',
    manifest: [] as any[],
    enabled: {} as any,
    sliceOnCount: 0,
    sliceTotal: 0,
    allItems: [] as any[],
    categories: ['全部'] as string[],
    activeCat: '全部',
    expandedIds: {} as any,
    totalBuiltins: 0,
    totalThirdParty: 0,
    thirdPartyOnCount: 0,
    importText: '',
    exportJson: '',
    searchText: '',
    resultVisible: false,
    resultTitle: '',
    resultType: 'info' as string,
    resultLines: [] as string[],
    // 文件夹插件（server/plugins/<id>/）：独立于上面数据库型 plugin/* 的另一套机制
    fpPlugins: [] as any[],
    fpRoot: '',
    fpScannedAt: '',
    fpError: '',
    fpStateError: '',
    fpErrorCount: 0,
    fpSelectedId: '',
    fpCollapsed: false,
    queryText: '',
    queryBusy: false,
    runResult: null as any,
    runError: '',
    runAvailable: [] as string[],
    runMeta: null as any,
    // 在线数据源凭据（ShowAPI AppKey）：明文只在输入框里，保存后立即清空；
    // 页面只展示后端返回的掩码，绝不把明文写进 data 或渲染树。
    credInput: '',
    credConfigured: false,
    credMask: '',
    credNeedBot: false,
    credBusy: false,
    credMsg: '',
    credTestBusy: false,
    credTestMsg: '',
    credTestOk: false
  },

  onLoad() {
    this.loadSlices(); this.loadFullList(); this.loadFolderPlugins(); this.loadCredential()
    this.setData({ fpCollapsed: readFoldFlag() })
  },

  // 文件夹插件区展开 / 收起：只改显隐并记住选择，不发任何请求、不动已选中的试运行插件
  toggleFolderSection() {
    const next = !this.data.fpCollapsed
    writeFoldFlag(next)
    this.setData({ fpCollapsed: next })
  },

  showResult(title: string, type: string, lines: string[]) {
    this.setData({ resultVisible: true, resultTitle: title, resultType: type, resultLines: lines })
  },
  switchTab(e: any) { this.setData({ activeTab: e.currentTarget.dataset.key }) },

  async loadSlices() {
    const res: any = await call('slice/list', {})
    if (res && res.ok && res.data) {
      const manifest = res.data.manifest || []
      const enabled = res.data.enabled || {}
      this.setData({
        manifest, enabled, sliceTotal: manifest.length,
        sliceOnCount: manifest.filter((s: any) => !!enabled[s.id]).length
      })
    }
  },

  async saveSlices(next: any) {
    const res: any = await callAuto('slice/set_enabled', { enabled: next }, '保存中...')
    if (res && res.ok) this.loadSlices()
    else { this.showResult('保存失败', 'error', [(res && res.message) || '未知错误']); this.loadSlices() }
  },

  toggleSlice(e: any) {
    const id = e.currentTarget.dataset.id
    const next = { ...this.data.enabled, [id]: !this.data.enabled[id] }
    this.setData({ enabled: next })
    this.saveSlices(next)
  },

  setAll(e: any) {
    const on = e.currentTarget.dataset.on === 'true'
    const next: any = {}
    for (const s of this.data.manifest) next[s.id] = s.locked ? true : on
    this.setData({ enabled: next })
    this.saveSlices(next)
  },

  async loadFullList() {
    const res: any = await call('plugin/full_list', {})
    if (res && res.ok && res.data) {
      this.setData({
        allItems: res.data.list || [],
        categories: res.data.categories || ['全部'],
        totalBuiltins: res.data.totalBuiltins || 0,
        totalThirdParty: res.data.totalThirdParty || 0,
        thirdPartyOnCount: res.data.thirdPartyOnCount || 0
      })
    }
  },

  onCat(e: any) { this.setData({ activeCat: e.currentTarget.dataset.cat }) },
  toggleExpand(e: any) {
    const id = e.currentTarget.dataset.id
    this.setData({ ['expandedIds.' + id]: !this.data.expandedIds[id] })
  },

  async togglePlugin(e: any) {
    const id = e.currentTarget.dataset.id
    const res: any = await callAuto('plugin/toggle', { id }, '切换中...')
    if (res && res.ok) this.loadFullList()
    else this.showResult('切换失败', 'error', [(res && res.message) || '未知错误'])
  },

  async deletePlugin(e: any) {
    const res: any = await callAuto('plugin/delete', { id: e.currentTarget.dataset.id }, '删除中...')
    if (res && res.ok) { this.showResult('已删除', 'success', [res.message]); this.loadFullList() }
    else this.showResult('删除失败', 'error', [(res && res.message) || '未知错误'])
  },

  async exportPlugins() {
    const res: any = await call('plugin/export', {})
    if (res && res.ok) { this.setData({ exportJson: res.data.json || '' }); this.showResult('导出完成', 'success', ['共 ' + res.data.count + ' 个插件（不含归属键与内部 ID）']) }
    else this.showResult('导出失败', 'error', [(res && res.message) || '未知错误'])
  },

  // 搜索：按模块名 / 插件 ID / 描述 / 分类 / 命令名与说明过滤（输入即筛，无需回车）
  onSearch(e: any) { this.setData({ searchText: e.target.value }) },
  clearSearch() { this.setData({ searchText: '' }) },

  // 导出全部：清单级备份（db 插件带命令 + 设置 + 测试用例；folder 插件只带元信息，
  // 完整可直接运行的模板包请用卡片上的「导出」，那里会连源码与资源一起打包）。
  async exportJsonFile() {
    const res: any = await call('plugin/export', {})
    if (!res || !res.ok) { this.showResult('导出失败', 'error', [(res && res.message) || '未知错误']); return }
    const json = String((res.data && res.data.json) || '')
    const count = Number((res.data && res.data.count) || 0)
    if (!json) { this.showResult('导出失败', 'error', ['后端未返回 JSON 内容']); return }
    const name = 'botbuddy-plugins-' + fileStamp() + '.json'
    const err = downloadJsonFile(name, json)
    if (err) { this.showResult('导出失败', 'error', ['生成下载文件失败：' + err]); return }
    this.setData({ exportJson: json })
    if (count === 0) {
      this.showResult('已导出全部', 'success', [
        '当前没有可导出的插件，文件内是空列表 → ' + name,
        '内置模块随程序发布，只能单卡导出配置快照，不参与导入覆盖'
      ])
      return
    }
    const kinds: any = (res.data && res.data.kinds) || {}
    this.showResult('已导出全部', 'success', [
      count + ' 项（插件 ' + (kinds.db || 0) + ' / 文件夹插件 ' + (kinds.folder || 0) + ' / 内置模块 ' + (kinds.builtin || 0) + '）→ ' + name,
      '保存位置为系统默认下载目录；不含归属键与内部 _id',
      '文件夹插件的源码与资源不在全量包里，要「导入即用」请用对应卡片上的「导出」'
    ])
  },

  // 单卡导出：这一张卡片的完整模板包。folder 插件连 manifest / 入口源码 / assets / data 一起打包，
  // 导入到另一台机器后可立即运行；db 插件带命令 + 设置 + 测试用例；内置模块只出配置快照。
  async exportOne(e: any) {
    const id = String(((e && e.currentTarget && e.currentTarget.dataset) || {}).id || '').trim()
    if (!id) { this.showResult('导出失败', 'error', ['缺少插件 ID']); return }
    // 若这张卡正是当前试运行的那一个，把用户填的输入一并作为测试用例带出去
    const sample = this.data.fpSelectedId === id ? String(this.data.queryText || '') : ''
    const res: any = await callAuto('plugin/export', { id, sample }, '正在打包...')
    if (!res || !res.ok) { this.showResult('导出失败', 'error', [(res && res.message) || '未知错误']); return }
    const d = res.data || {}
    const json = String(d.json || '')
    if (!json) { this.showResult('导出失败', 'error', ['后端未返回 JSON 内容']); return }
    const name = 'botbuddy-' + fileSlug(id) + '-' + fileStamp() + '.json'
    const err = downloadJsonFile(name, json)
    if (err) { this.showResult('导出失败', 'error', ['生成下载文件失败：' + err]); return }
    this.setData({ exportJson: json })
    const kinds: any = d.kinds || {}
    const lines: string[] = []
    if (kinds.folder) {
      lines.push('完整模板包（源码 + 资源 + data + 设置 + 测试用例）→ ' + name)
      lines.push('导入到别的机器后可直接运行；同 ID 已存在时会拒绝覆盖，需先卸载或改名')
      lines.push('不含任何凭据明文，在线插件导入后仍需在「在线数据源」填一次 AppKey')
    } else if (kinds.db) {
      lines.push('插件包（命令 + 设置 + 测试用例）→ ' + name)
      lines.push('导入后即为可用插件，不需要另外配置')
    } else {
      lines.push('配置快照 → ' + name)
      lines.push('内置模块随程序发布，只能导出、不能导入覆盖（导入时会如实跳过）')
    }
    if ((d.skipped || []).length) lines.push('未能打包：' + d.skipped.join('；'))
    this.showResult('已导出 ' + (Number(d.count) || 0) + ' 项', 'success', lines)
  },

  // 导入：支持选择 .json 文件（校验结构后直接导入）与下方粘贴两种方式。
  // 文件选择本身即明确意图，读取后立即导入；结构不对当场如实报错，不硬塞。
  pickImportFile() {
    const el = document.getElementById('plg-import-file') as any
    if (el) { el.value = ''; el.click() }
  },

  async onImportFile(e: any) {
    const f = e && e.target && e.target.files && e.target.files[0]
    if (!f) return
    if (Number(f.size || 0) > 1024 * 1024) {
      this.showResult('导入失败', 'error', ['文件超过 1MB，请确认选的是插件 JSON'])
      return
    }
    let text = ''
    try { text = await f.text() } catch (err: any) {
      this.showResult('导入失败', 'error', ['读取文件失败：' + String((err && err.message) || err)])
      return
    }
    const s = String(text || '').trim()
    if (!s) { this.showResult('导入失败', 'error', ['文件是空的']); return }
    let parsed: any = null
    try { parsed = JSON.parse(s) } catch (err: any) {
      this.showResult('导入失败', 'error', ['不是合法 JSON：' + String((err && err.message) || err)])
      return
    }
    const arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.plugins) ? parsed.plugins : null)
    if (!arr) { this.showResult('导入失败', 'error', ['JSON 里没有插件数组（应为 [...] 或 {"plugins":[...]}）']); return }
    this.setData({ importText: s })
    const res: any = await callAuto('plugin/import', { data: s }, '导入中...')
    this.applyImportResult(res, f.name)
  },

  onImport(e: any) { this.setData({ importText: e.target.value }) },
  async importPlugins() {
    if (!this.data.importText.trim()) { this.showResult('导入失败', 'error', ['请先粘贴插件 JSON']); return }
    const res: any = await callAuto('plugin/import', { data: this.data.importText }, '导入中...')
    this.applyImportResult(res, '粘贴内容')
  },

  // 导入结果统一收口：安装（folder 模板包）/ 新增 / 更新 分开报，跳过与失败逐条列出，
  // 并同时刷新两张列表——新装的文件夹插件要靠重新扫描才会出现在页面上。
  applyImportResult(res: any, label: string) {
    if (!res || !res.ok) { this.showResult('导入失败', 'error', [(res && res.message) || '未知错误']); return }
    const d = res.data || {}
    const lines: string[] = [
      label + '：安装插件 ' + (Number(d.installed) || 0) + ' / 新增 ' + (Number(d.added) || 0) + ' / 更新 ' + (Number(d.updated) || 0)
    ]
    if (Number(d.skipped) > 0) lines.push('跳过内置模块 ' + d.skipped + ' 项（随程序发布，导入不覆盖）')
    if ((d.failed || []).length) lines.push('未完成：' + d.failed.join('；'))
    this.showResult('导入完成', (d.failed || []).length ? 'error' : 'success', lines)
    this.loadFullList()
    this.loadFolderPlugins()
  },

  // ── 文件夹插件：扫描 / 启用停用 / 试运行（与 plugin/* 的 JSON 导入导出互不覆盖）──
  applyFolderList(data: any) {
    this.setData({
      fpPlugins: data.plugins || [], fpRoot: data.root || '', fpScannedAt: data.scannedAt || '',
      fpError: data.rootError || '', fpStateError: data.stateError || '',
      fpErrorCount: Number(data.errorCount || 0)
    })
  },

  async loadFolderPlugins() {
    try {
      const res: any = await call('plugin/runtime/list', {})
      if (res && res.ok && res.data) this.applyFolderList(res.data)
      else this.setData({ fpError: (res && res.message) || '插件列表读取失败' })
    } catch (e: any) {
      this.setData({ fpError: '插件列表读取失败：' + String((e && e.message) || e) })
    }
  },

  async rescanFolderPlugins() {
    const res: any = await callAuto('plugin/runtime/rescan', {}, '扫描中...')
    if (res && res.ok && res.data) {
      this.applyFolderList(res.data)
      this.showResult('扫描完成', 'success', [res.message || '已重新读取插件目录'])
    } else this.showResult('扫描失败', 'error', [(res && res.message) || '未知错误'])
  },

  async toggleFolderPlugin(e: any) {
    const id = e.currentTarget.dataset.id
    const res: any = await callAuto('plugin/runtime/toggle', { id }, '切换中...')
    if (res && res.ok) { this.loadFolderPlugins(); this.loadFullList() }
    else this.showResult('切换失败', 'error', [(res && res.message) || '未知错误'])
  },

  async uninstallFolderPlugin(e: any) {
    const id = e.currentTarget.dataset.id
    if (!window.confirm('确定卸载插件「' + id + '」吗？\n\n将永久删除 server/plugins/' + id + '/ 整个文件夹（含数据、资源、README），此操作不可恢复。')) {
      return
    }
    const res: any = await callAuto('plugin/runtime/uninstall', { id }, '卸载中...')
    if (res && res.ok) { this.showResult('已卸载', 'success', [res.message]); this.loadFolderPlugins() }
    else this.showResult('卸载失败', 'error', [(res && res.message) || '未知错误'])
  },

  selectFolderPlugin(e: any) {
    const id = e.currentTarget.dataset.id
    this.setData({ fpSelectedId: id, queryText: '', queryBusy: false,
      runResult: null, runError: '', runAvailable: [], runMeta: null })
  },

  // 「内置模块」网格里的内置模板插件 → 跳到下方文件夹插件卡片并选中
  openFolderPlugin(e: any) {
    const id = e.currentTarget.dataset.id
    this.setData({ fpSelectedId: id })
  },

  onQueryInput(e: any) { this.setData({ queryText: e.target.value }) },

  onQueryExample(e: any) {
    this.setData({ queryText: e.currentTarget.dataset.name || '' })
    this.runPluginQuery()
  },

  async runPluginQuery() {
    const id = this.data.fpSelectedId || 'recipe'
    const sel = (this.data.fpPlugins || []).find((p: any) => p.id === id) || null
    const param = (sel && sel.input && sel.input.param) || 'query'
    const label = (sel && sel.input && sel.input.label) || '内容'
    const text = String(this.data.queryText || '').trim()
    if (!text) {
      this.setData({ runResult: null, runError: '请先输入' + label + '再查询', runAvailable: [], runMeta: null })
      return
    }
    this.setData({ queryBusy: true, runError: '', runResult: null, runAvailable: [], runMeta: null })
    let res: any = null
    try {
      res = await callAuto('plugin/runtime/query', { id, input: { [param]: text } }, '查询中...')
    } catch (e: any) {
      this.setData({ queryBusy: false, runResult: null, runError: '查询请求失败：' + String((e && e.message) || e) })
      return
    }
    this.setData({ queryBusy: false })
    if (res && res.ok && res.data) {
      this.setData({ runResult: res.data.result || null, runMeta: res.data.meta || null, runError: '', runAvailable: [] })
    } else {
      const payload = (res && res.data && res.data.payload) || {}
      this.setData({
        runResult: null, runMeta: null,
        runError: (res && res.message) || '查询失败',
        runAvailable: Array.isArray(payload.available) ? payload.available : []
      })
    }
  },

  clearRunResult() {
    this.setData({ runResult: null, runError: '', runAvailable: [], runMeta: null })
  },

  // ── 在线数据源凭据：只回掩码；保存后立即清掉明文输入框 ──
  applyCredential(view: any) {
    const f = view && Array.isArray(view.fields) ? view.fields[0] : null
    this.setData({
      credConfigured: !!(view && view.configured),
      credMask: f ? String(f.mask || '') : '',
      credNeedBot: !!(view && view.needBot)
    })
  },

  async loadCredential() {
    try {
      const res: any = await call('plugin/runtime/credential/get', {})
      if (res && res.ok && res.data) this.applyCredential(res.data)
      else this.setData({ credMsg: (res && res.message) || '凭据状态读取失败' })
    } catch (e: any) {
      this.setData({ credMsg: '凭据状态读取失败：' + String((e && e.message) || e) })
    }
  },

  onCredInput(e: any) { this.setData({ credInput: e.target.value }) },

  async saveCredential() {
    const key = String(this.data.credInput || '').trim()
    if (!key) { this.setData({ credMsg: '请先粘贴 AppKey；留空表示不修改已保存的值' }); return }
    this.setData({ credBusy: true, credMsg: '' })
    let res: any = null
    try {
      res = await callAuto('plugin/runtime/credential/set', { values: { showapiAppKey: key } }, '保存中...')
    } catch (e: any) {
      this.setData({ credBusy: false, credInput: '', credMsg: '保存请求失败：' + String((e && e.message) || e) })
      return
    }
    // 无论成败都立即清掉输入框明文：AppKey 不留在页面状态里。
    this.setData({ credBusy: false, credInput: '' })
    if (res && res.ok && res.data) { this.applyCredential(res.data); this.setData({ credMsg: res.message || '已保存' }) }
    else this.setData({ credMsg: (res && res.message) || '保存失败' })
  },

  async clearCredential() {
    this.setData({ credBusy: true, credMsg: '' })
    let res: any = null
    try {
      res = await callAuto('plugin/runtime/credential/set', { clear: ['showapiAppKey'] }, '清空中...')
    } catch (e: any) {
      this.setData({ credBusy: false, credInput: '', credMsg: '清空请求失败：' + String((e && e.message) || e) })
      return
    }
    this.setData({ credBusy: false, credInput: '' })
    if (res && res.ok && res.data) { this.applyCredential(res.data); this.setData({ credMsg: res.message || '已清空' }) }
    else this.setData({ credMsg: (res && res.message) || '清空失败' })
  },

  async testCredential() {
    this.setData({ credTestBusy: true, credTestMsg: '', credTestOk: false })
    let res: any = null
    try {
      res = await callAuto('plugin/runtime/credential/test', {}, '检查连通中...')
    } catch (e: any) {
      this.setData({ credTestBusy: false, credTestMsg: '连通检查请求失败：' + String((e && e.message) || e), credTestOk: false })
      return
    }
    this.setData({ credTestBusy: false, credTestMsg: (res && res.message) || '连通检查未返回结果', credTestOk: !!(res && res.ok) })
  },

  render(ctx: any) {
    const d = ctx.data
    const kw = String(d.searchText || '').trim().toLowerCase()
    const hitKw = (x: any) => {
      if (!kw) return true
      const parts: any[] = [x.name, x.id, x.description, x.category]
      for (const c of (x.commands || [])) parts.push(c.name, c.description, c.desc)
      return parts.filter(Boolean).join(' ').toLowerCase().indexOf(kw) >= 0
    }
    const items = (d.activeCat === '全部' ? d.allItems : d.allItems.filter((x: any) => (x.category || '未分类') === d.activeCat)).filter(hitKw)
    const sel = d.fpPlugins.find((p: any) => p.id === d.fpSelectedId) || null
    const fpOnCount = d.fpPlugins.filter((p: any) => p.enabled).length
    return (
      <div className="page-plugins">
        <h2>插片中心</h2>
        <div className="hint">插片 {d.sliceOnCount}/{d.sliceTotal} 已启用 · 内置模块 {d.totalBuiltins} · 第三方插件 {d.totalThirdParty}（启用 {d.thirdPartyOnCount}） · 文件夹插件 {d.fpPlugins.length}（启用 {fpOnCount}）</div>

        <div className="tabs">
          {TABS.map(t => <button key={t.key} className={'tab' + (d.activeTab === t.key ? ' active' : '')} data-key={t.key} onClick={ctx.switchTab}>{t.name}</button>)}
        </div>

        {d.resultVisible && (
          <div className="card">
            <div className="btn-row">
              <b className={d.resultType === 'error' ? 'err' : 'ok'}>{d.resultTitle}</b>
              <button className="link" onClick={() => ctx.setData({ resultVisible: false })}>关闭</button>
            </div>
            {d.resultLines.map((l: string, i: number) => <div key={i} className="meta">{l}</div>)}
          </div>
        )}

        {/* 插片中心 */}
        {d.activeTab === 'slices' && (
          <div className="card">
            <div className="btn-row">
              <b>功能插片开关</b>
              <button className="link" data-on="true" onClick={ctx.setAll}>全部启用</button>
              <button className="link" data-on="false" onClick={ctx.setAll}>全部停用</button>
              <button className="link" onClick={ctx.loadSlices}>刷新</button>
            </div>
            <div className="hint">带「常开」标记的插片不允许关闭，避免把设置/个人中心入口关掉后无法恢复。</div>
            <div className="grid">
              {d.manifest.map((s: any) => (
                <div key={s.id} className={'list-item' + (d.enabled[s.id] ? ' row-sel' : '')}>
                  <div className="btn-row">
                    <b>{s.name}</b>
                    <span className="badge">{s.category}</span>
                    {s.locked && <span className="badge">常开</span>}
                  </div>
                  <div className="meta">{s.desc}</div>
                  <label className="check">
                    <input type="checkbox" data-id={s.id} checked={!!d.enabled[s.id]} disabled={!!s.locked} onChange={ctx.toggleSlice} />
                    {d.enabled[s.id] ? '已启用' : '已停用'}
                  </label>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 模块与插件 */}
        {d.activeTab === 'plugins' && (
          <>
            <div className="card plg-filter">
              <div className="plg-search-row">
                <input className="plg-search" value={d.searchText} placeholder="搜索模块 / 插件 / 命令 / 描述" onChange={ctx.onSearch} />
                {!!d.searchText && <button className="link" onClick={ctx.clearSearch}>清除</button>}
              </div>
              <div className="plg-toolbar">
                <div className="tabs plg-cats">
                  {d.categories.map((c: string) => <button key={c} className={'tab' + (d.activeCat === c ? ' active' : '')} data-cat={c} onClick={ctx.onCat}>{c}</button>)}
                </div>
                <div className="btn-row plg-tools">
                  <button className="btn" onClick={ctx.exportJsonFile}>导出全部</button>
                  <button className="btn ghost" onClick={ctx.pickImportFile}>导入 JSON</button>
                  <button className="link" onClick={ctx.loadFullList}>刷新</button>
                </div>
              </div>
              <input id="plg-import-file" className="plg-file" type="file" accept=".json,application/json" onChange={ctx.onImportFile} />
              {!!d.searchText && <div className="hint">匹配 {items.length} / 共 {d.allItems.length} 个模块</div>}
            </div>

            {items.length === 0 && <div className="card empty">{d.searchText ? '没有匹配的模块，换个关键词试试' : '该分类下暂无模块'}</div>}
            <div className="mod-grid">
            {items.map((m: any) => (
              <div key={m.id} className="card mod-card">
                <div className="btn-row mod-head">
                  <b className="link mod-name" data-id={m.id} onClick={ctx.toggleExpand} title={m.name}>{d.expandedIds[m.id] ? '▾' : '▸'} {m.name}</b>
                  <span className="badge">{m.builtinFolder ? '内置模板' : (m.isBuiltin ? '内置模块' : '第三方插件')}</span>
                  {m.locked && <span className="badge">常开</span>}
                  <span className={'badge ' + (m.enabled ? '' : 'bad')}>{m.enabled ? '已启用' : '已停用'}</span>
                  <span className="meta mod-cmd">{m.commandCount || (m.commands || []).length} 条</span>
                </div>
                <div className="meta plg-desc" title={m.description || m.category}>{m.description || m.category}</div>
                <div className="sub-actions">
                  {m.builtinFolder
                    ? <button className="link" data-id={m.id} onClick={ctx.toggleFolderPlugin}>切换开关</button>
                    : (m.locked
                        ? <span className="meta">常开内置 · 不可停用</span>
                        : <button className="link" data-id={m.id} onClick={ctx.togglePlugin}>切换开关</button>)}
                  <button className="link plg-export-one" data-id={m.id} onClick={ctx.exportOne}>导出</button>
                  {!m.isBuiltin && !m.builtinFolder && <button className="link danger" data-id={m.id} onClick={ctx.deletePlugin}>删除</button>}
                  {m.builtinFolder && <button className="link" data-id={m.id} onClick={ctx.openFolderPlugin}>查看插件</button>}
                </div>
                {d.expandedIds[m.id] && (m.tests || []).length > 0 && (
                  <div className="meta plg-tests">测试用例：{(m.tests || []).map((t: any) => t.input).join('、')}</div>
                )}
                {d.expandedIds[m.id] && (m.commands || []).map((c: any, i: number) => (
                  <div key={i} className="list-item"><b>{c.name}</b><div className="meta">{c.description || c.desc || '--'}</div></div>
                ))}
              </div>
            ))}
            </div>

            {/* 文件夹插件：独立目录，复制即导入、删除即卸载；与上面的 JSON 插件互不影响 */}
            <div className={'card plg-root' + (d.fpCollapsed ? ' folded' : '')}>
              <div className="btn-row plg-fold-row">
                <button
                  className="plg-fold"
                  aria-expanded={!d.fpCollapsed}
                  title={d.fpCollapsed ? '展开文件夹插件列表' : '收起文件夹插件列表'}
                  onClick={ctx.toggleFolderSection}
                >
                  <Ico icon={d.fpCollapsed ? 'chevronRight' : 'chevronDown'} size={12} />
                  <span>{d.fpCollapsed ? '展开' : '收起'}</span>
                </button>
                <b><Ico icon="plugins" size={14} /> 文件夹插件（可独立复制 / 导入 / 卸载）</b>
                <button className="link" onClick={ctx.rescanFolderPlugins}>重新扫描</button>
              </div>
              {d.fpCollapsed
                ? <div className="hint plg-fold-tip">已收起 ｜ 插件目录 {d.fpRoot || '—'} ｜ 共 {d.fpPlugins.length} 个{d.fpErrorCount > 0 ? '（异常 ' + d.fpErrorCount + ' 个）' : ''}（点「展开」查看启用停用 / 试运行 / 卸载）</div>
                : <>
                <div className="hint">插件目录 {d.fpRoot || '—'} ｜ 扫描时间 {d.fpScannedAt || '—'} ｜ 共 {d.fpPlugins.length} 个{d.fpErrorCount > 0 ? '（异常 ' + d.fpErrorCount + ' 个）' : ''}</div>
                {d.fpError && <div className="plg-err">{d.fpError}</div>}
                {d.fpStateError && <div className="hint">{d.fpStateError}</div>}
                {d.fpPlugins.length === 0 && <div className="plg-empty">暂无文件夹插件。把插件文件夹整个复制到上述目录后，点「重新扫描」。</div>}
                {d.fpPlugins.map((p: any) => (
                  <div key={p.id} className={'plg-card' + (d.fpSelectedId === p.id ? ' on' : '')}>
                    <div className="btn-row">
                      <b>{p.name}</b>
                      <span className="badge">{p.id}</span>
                      {p.builtin && <span className="badge ok">内置模板</span>}
                      <span className={'badge ' + (p.state === 'ready' ? 'ok' : 'bad')}>{p.state === 'ready' ? '可用' : '异常'}</span>
                      <span className={'badge ' + (p.enabled ? '' : 'bad')}>{p.enabled ? '已启用' : '已停用'}</span>
                      <span className="meta">v{p.version}</span>
                    </div>
                    <div className="meta">{p.description}</div>
                    {p.state === 'error' && <div className="plg-err">{p.error && p.error.message}</div>}
                    <div className="plg-facts">
                      <span>入口 {p.entry || '—'}</span>
                      <span>说明文件 {p.hasReadme ? '有' : '缺'}</span>
                      <span>资源 {p.assetNames.length} 个</span>
                      <span>占位图 {p.placeholderExists ? '有' : '缺'}</span>
                      <span>图片来源 本地 assets/</span>
                    </div>
                    <div className="sub-actions">
                      <button className="link" data-id={p.id} onClick={ctx.toggleFolderPlugin}>{p.enabled ? '停用' : '启用'}</button>
                      <button className="link" data-id={p.id} onClick={ctx.selectFolderPlugin}>{d.fpSelectedId === p.id ? '已选中' : '试运行'}</button>
                      <button className="link danger" data-id={p.id} onClick={ctx.uninstallFolderPlugin}>卸载</button>
                    </div>
                    <div className="hint">{p.builtin
                      ? '内置模板插件：随程序内置，也可在此「卸载」（将真实删除 server/plugins/' + p.id + '/ 整个文件夹，含数据 / 资源 / README，不可恢复）；卸载后点「重新扫描」可刷新列表，但被删目录不会自动恢复。'
                      : '卸载：点「卸载」并二次确认后，平台会真实删除 server/plugins/' + p.id + '/ 整个文件夹（含数据 / 资源 / README，不可恢复）；删除后点「重新扫描」刷新。'}</div>
                  </div>
                ))}
                </>}
            </div>

            {/* 在线数据源：明文只在输入框里，页面只回掩码；与 AI 助手「第三方 API Keys」共用同一真源 */}
            <div className="card plg-cred">
              <div className="btn-row">
                <b><Ico icon="plugins" size={14} /> 在线数据源 · ShowAPI（15 个在线插件共用一把 AppKey）</b>
                {/* 推荐有礼：官方邀请链接，新用户通过此链注册并与被推荐人各得 15000 积分，
                    可升级免费接口权益等级。原生 <a> 外链：网页版新标签打开，Electron 由
                    主进程 setWindowOpenHandler 转系统浏览器（不走 QQ 平台白名单通道）。 */}
                <a className="plg-referral" href="https://www.showapi.com/from/1a20b1abf47" target="_blank" rel="noopener noreferrer" title="打开 ShowAPI 官方推荐有礼页面（邀请好友双方各得 15000 积分）">🎁 推荐有礼</a>
                <span className="badge">acrostic-showapi</span>
                <span className="badge">disease-showapi</span>
                <span className="badge">dream-showapi</span>
                <span className="badge">health-showapi</span>
                <span className="badge">horoscope-pairing-showapi</span>
                <span className="badge">horoscope-showapi</span>
                <span className="badge">hotsearch-showapi</span>
                <span className="badge">hotwords-showapi</span>
                <span className="badge">lunar-showapi</span>
                <span className="badge">news-showapi</span>
                <span className="badge">number-fortune-showapi</span>
                <span className="badge">poetry-showapi</span>
                <span className="badge">poison-soup-showapi</span>
                <span className="badge">recipe-showapi</span>
                <span className="badge">zodiac-horoscope-showapi</span>
              </div>
              <BriefNote tone="info">免费接口，只需 appKey（应用 id 不用填），在 www.showapi.com 控制台获取；还没有 AppKey？点右上角「🎁 推荐有礼」通过推荐链接注册，好友完成注册并实名认证后，双方各得 15,000 平台积分，可用于升级免费接口权益等级。凭据按当前账号 + 激活机器人隔离保存。插件中心当前 15 个在线插件（藏头诗生成、在线疾病查询、周公解梦、健康知识、在线星座配对、在线星座运势、在线热搜、网络搜索热词排行、黄历查询、在线新闻、号码吉凶测算、在线诗词、毒鸡汤生成、在线菜谱、生肖运势查询）共用同一把 AppKey（鉴权都是 query 参数 appKey），填一次即可十五用，不需要为任何插件另填第二把 Key。未保存时在线查询不联网、不返回演示数据；「检查连通」会真调 1164-2 分类接口并逐字回上游结果，通过即代表这把 Key 已生效，15 个插件都会用它发起真实查询（各接口是否另有权限以上游返回为准）。也可以在「AI 助手 → 第三方 API Keys」里配置，两处读的是同一份凭据，改一处另一处刷新即同步。</BriefNote>
              <div className="plg-cred-row">
                <input className="plg-cred-input" type="password" value={d.credInput} placeholder="粘贴 AppKey（留空不修改已保存值）" onChange={ctx.onCredInput} />
                <button className="btn" onClick={ctx.saveCredential}>保存</button>
                <button className="btn ghost" onClick={ctx.clearCredential}>清空</button>
                <button className="btn ghost" onClick={ctx.testCredential}>检查连通</button>
              </div>
              <div className="meta">当前状态：{d.credNeedBot ? '未绑定激活机器人，请先到「我的机器人」绑定' : (d.credConfigured ? '已配置 ' + d.credMask + '（仅显示掩码，明文不回传）' : '未配置，15 个在线插件都不会发起查询')}</div>
              {d.credBusy && <div className="hint">正在保存…</div>}
              {d.credMsg && <div className="hint">{d.credMsg}</div>}
              {d.credTestBusy && <div className="hint">正在检查连通…</div>}
              {d.credTestMsg && <div className={d.credTestOk ? 'ok' : 'plg-err'}>{d.credTestMsg}</div>}
            </div>

            {/* 通用试运行：输入按所选插件的 manifest.input 生成，结果按 schema 分派渲染 */}
            {d.fpSelectedId && sel && (
              <div className="card plg-run">
                <div className="btn-row">
                  <b><Ico icon="search" size={14} /> 试运行 · {sel.name}</b>
                  <button className="link" onClick={ctx.clearRunResult}>清空结果</button>
                </div>
                <BriefNote tone="info">输入{(sel.input && sel.input.label) || '内容'}后查询。已内置 recipe/v1（菜谱）、news/v1（新闻）、health/v1（健康知识）、dream/v1（周公解梦）、disease/v1（疾病查询）、hotsearch/v1（热搜）、poetry/v1（唐诗宋词元曲）的结构化渲染，其它 schema 以原始 JSON 展示。</BriefNote>
                <div className="plg-form">
                  <input value={d.queryText} placeholder={(sel.input && sel.input.placeholder) || '请输入'} onChange={ctx.onQueryInput} />
                  <button className="btn" onClick={ctx.runPluginQuery}>查询</button>
                </div>
                <div className="plg-examples">
                  {((sel.input && sel.input.examples) || []).map((x: string, i: number) => (
                    <button key={i} className="link" data-name={x} onClick={ctx.onQueryExample}>{x}</button>
                  ))}
                </div>
                {d.queryBusy && <div className="hint">正在查询…</div>}
                {d.runError && <div className="plg-err">{d.runError}</div>}
                {d.runAvailable.length > 0 && <div className="hint">可用菜名：{d.runAvailable.join('、')}</div>}
                {d.runResult && d.runResult.schema === 'recipe/v1' && (
                  <div className="plg-recipe">
                    <div className="plg-hero">
                      {d.runResult.image && d.runResult.image.dataUrl
                        ? <img className="plg-img" src={d.runResult.image.dataUrl} alt={d.runResult.image.alt} />
                        : <div className="plg-noimg"><Ico icon="image" size={22} /><span>暂无可用图片，已隐藏图片区</span></div>}
                      <div className="plg-hero-txt">
                        <b className="plg-dish">{d.runResult.dish}</b>
                        <div className="meta">{d.runResult.summary}</div>
                        <div className="plg-kv"><span>烹饪时间</span><b>{d.runResult.cookingTime.label}</b></div>
                        <div className="plg-kv"><span>难度</span><b>{d.runResult.difficulty}</b></div>
                        <div className="plg-kv"><span>份量</span><b>{d.runResult.servings}</b></div>
                        <div className="plg-img-note"><Ico icon="infoCircle" size={12} /> {d.runResult.image && d.runResult.image.note}</div>
                      </div>
                    </div>
                    <div className="plg-two">
                      <div className="plg-block">
                        <b>食材（{d.runResult.ingredients.length}）</b>
                        {d.runResult.ingredients.map((it: any, i: number) => (
                          <div key={i} className="plg-row"><span>{it.name}</span><span className="meta">{it.amount}</span></div>
                        ))}
                      </div>
                      <div className="plg-block">
                        <b>步骤（{d.runResult.steps.length}）</b>
                        {d.runResult.steps.map((s: any, i: number) => (
                          <div key={i} className="plg-step"><b>{s.index}. {s.title}</b><div className="meta">{s.detail}</div></div>
                        ))}
                      </div>
                    </div>
                    {d.runResult.tips.length > 0 && (
                      <div className="plg-tips"><b>小贴士</b>{d.runResult.tips.map((t: string, i: number) => <div key={i} className="meta">{t}</div>)}</div>
                    )}
                    <div className="plg-sources">
                      <b>数据与图片来源</b>
                      {d.runResult.sources.map((s: any, i: number) => (
                        <div key={i} className="meta">{s.path || '（无本地文件）'} — {s.note}</div>
                      ))}
                    </div>
                  </div>
                )}
                {d.runResult && d.runResult.schema === 'news/v1' && (() => {
                  const nr: any = d.runResult
                  const articles = (nr.items || []).filter((i: any) => i.type === 'article')
                  const channels = (nr.items || []).filter((i: any) => i.type === 'channel')
                  const hotTop = (nr.items || []).filter((i: any) => i.type === 'hot-top')
                  const hot = (nr.items || []).filter((i: any) => i.type === 'hot')
                  return (
                    <div className="plg-news">
                      <div className="plg-hero-txt">
                        <b className="plg-dish">{nr.summary || ('news/v1 · ' + nr.mode)}</b>
                        <div className="plg-img-note"><Ico icon="infoCircle" size={12} /> {nr.compliance}</div>
                      </div>
                      {nr.mode === 'channels' && (
                        <div className="plg-block">
                          <b>频道列表（{channels.length}）</b>
                          {channels.map((c: any, i: number) => (
                            <div key={i} className="plg-row"><span>{c.title}</span><span className="meta">{c.id}</span></div>
                          ))}
                        </div>
                      )}
                      {nr.mode === 'hot' && (
                        <div className="plg-block">
                          {hotTop.length > 0 && <b>置顶头条（{hotTop.length}）</b>}
                          {hotTop.map((t: any, i: number) => (
                            <div key={'t' + i} className="plg-step"><b>{t.rank}. {t.title}</b>{t.link ? <div className="meta">{t.link}</div> : null}</div>
                          ))}
                          {hot.length > 0 && <b>热搜词（{hot.length}）</b>}
                          {hot.map((h: any, i: number) => (
                            <div key={'h' + i} className="plg-step"><b>{h.title}</b>{h.desc ? <div className="meta">{h.desc}</div> : null}{h.link ? <div className="meta">{h.link}</div> : null}</div>
                          ))}
                        </div>
                      )}
                      {nr.mode === 'query' && (
                        <div className="plg-block">
                          <b>新闻列表（{articles.length} / 共 {nr.total}）</b>
                          {articles.map((a: any, i: number) => (
                            <div key={i} className="plg-step">
                              <b>{i + 1}. {a.title}</b>
                              <div className="meta">{([a.source, a.pubDate, a.channelName].filter(Boolean).join(' ｜ ')) || '上游未提供来源'}</div>
                              {a.desc ? <div className="meta">{a.desc}</div> : null}
                              {a.link ? <div className="meta"><a href={a.link} target="_blank" rel="noreferrer">链接</a></div> : null}
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="plg-sources">
                        <b>数据来源</b>
                        {(nr.sources || []).map((s: any, i: number) => (
                          <div key={i} className="meta">{s.path || '（无本地文件）'} — {s.note}</div>
                        ))}
                      </div>
                    </div>
                  )
                })()}
                {d.runResult && d.runResult.schema === 'health/v1' && (() => {
                  const hr: any = d.runResult
                  const articles = (hr.items || []).filter((i: any) => i.type === 'article')
                  const categories = (hr.items || []).filter((i: any) => i.type === 'category')
                  const detail = (hr.items || []).filter((i: any) => i.type === 'detail')[0] || null
                  return (
                    <div className="plg-news">
                      <div className="plg-hero-txt">
                        <b className="plg-dish">{hr.summary || ('health/v1 · ' + hr.mode)}</b>
                        <div className="plg-img-note"><Ico icon="infoCircle" size={12} /> {hr.disclaimer}</div>
                      </div>
                      {hr.mode === 'categories' && (
                        <div className="plg-block">
                          <b>分类列表（{categories.length}）</b>
                          {categories.map((c: any, i: number) => (
                            <div key={i} className="plg-row"><span>{c.name}</span><span className="meta">{c.id}</span></div>
                          ))}
                        </div>
                      )}
                      {hr.mode === 'detail' && detail && (
                        <div className="plg-block">
                          <b>{detail.title || '（上游未提供标题）'}</b>
                          {detail.subtitle && detail.subtitle !== detail.title && <div className="meta">副标题：{detail.subtitle}</div>}
                          {detail.categoryName && <div className="meta">分类：{detail.categoryName}{detail.pubTime ? ' ｜ ' + detail.pubTime : ''}</div>}
                          {detail.intro && <div className="meta">{detail.intro}</div>}
                          {detail.content && <div className="meta">{detail.content}</div>}
                          {detail.link && <div className="meta"><a href={detail.link} target="_blank" rel="noreferrer">链接</a></div>}
                        </div>
                      )}
                      {hr.mode === 'search' && (
                        <div className="plg-block">
                          <b>健康知识列表（{articles.length} / 共 {hr.total}）</b>
                          {articles.map((a: any, i: number) => (
                            <div key={i} className="plg-step">
                              <b>{i + 1}. {a.title}</b>
                              <div className="meta">{([a.categoryName, a.pubTime, a.mediaName].filter(Boolean).join(' ｜ ')) || '上游未提供来源'}</div>
                              {a.intro ? <div className="meta">{a.intro}</div> : null}
                              {a.link ? <div className="meta"><a href={a.link} target="_blank" rel="noreferrer">链接</a></div> : null}
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="plg-sources">
                        <b>数据来源</b>
                        {(hr.sources || []).map((s: any, i: number) => (
                          <div key={i} className="meta">{s.path || '（无本地文件）'} — {s.note}</div>
                        ))}
                      </div>
                    </div>
                  )
                })()}
                {d.runResult && d.runResult.schema === 'dream/v1' && (() => {
                  const dr: any = d.runResult
                  const dreams = (dr.items || []).filter((i: any) => i.type === 'dream')
                  return (
                    <div className="plg-news">
                      <div className="plg-hero-txt">
                        <b className="plg-dish">{dr.summary || ('dream/v1 · ' + dr.mode)}</b>
                        <div className="plg-img-note"><Ico icon="infoCircle" size={12} /> {dr.disclaimer}</div>
                      </div>
                      <div className="plg-block">
                        <b>梦境解读（{dreams.length} / 共 {dr.total}）</b>
                        {dreams.map((drm: any, i: number) => (
                          <div key={i} className="plg-step">
                            <b>{i + 1}. {drm.name || '（上游未提供标题）'}</b>
                            {(drm.detailList && drm.detailList.length ? drm.detailList : ['(上游未提供详细解读)']).map((p: any, j: number) => (
                              <div key={j} className="meta">{p}</div>
                            ))}
                          </div>
                        ))}
                      </div>
                      <div className="plg-sources">
                        <b>数据来源</b>
                        {(dr.sources || []).map((s: any, i: number) => (
                          <div key={i} className="meta">{s.path || '（无本地文件）'} — {s.note}</div>
                        ))}
                      </div>
                    </div>
                  )
                })()}
                {d.runResult && d.runResult.schema === 'disease/v1' && (() => {
                  const dis: any = d.runResult
                  const diseases = (dis.items || []).filter((i: any) => i.type === 'disease')
                  const p: any = dis.primary
                  return (
                    <div className="plg-news">
                      <div className="plg-hero-txt">
                        <b className="plg-dish">{dis.summary || ('disease/v1 · ' + dis.mode)}</b>
                        <div className="plg-img-note"><Ico icon="infoCircle" size={12} /> {dis.disclaimer}</div>
                      </div>
                      {p && (
                        <div className="plg-block">
                          <b>疾病明细{dis.mode === 'detail' ? '' : '（列表首项自动补全）'}：{p.name || '（上游未提供疾病名）'}{p.alias ? '（别名：' + p.alias + '）' : ''}</b>
                          {p.summary && <div className="meta">{p.summary}</div>}
                          {Object.keys(p.tags || {}).map((k: string, i: number) => (
                            <div key={i} className="meta">【{k}】{p.tags[k] || '（上游未提供）'}</div>
                          ))}
                        </div>
                      )}
                      <div className="plg-block">
                        <b>相关疾病（{diseases.length} / 共 {dis.total}）</b>
                        {diseases.map((d2: any, i: number) => (
                          <div key={i} className="plg-step">
                            <b>{i + 1}. {d2.name || '（上游未提供疾病名）'}</b>
                            {(d2.typeName || d2.subTypeName) && <div className="meta">{[d2.typeName, d2.subTypeName].filter(Boolean).join(' / ')}</div>}
                            {d2.summary && <div className="meta">{d2.summary}</div>}
                          </div>
                        ))}
                      </div>
                      <div className="plg-sources">
                        <b>数据来源</b>
                        {(dis.sources || []).map((s: any, i: number) => (
                          <div key={i} className="meta">{s.path || '（无本地文件）'} — {s.note}</div>
                        ))}
                      </div>
                    </div>
                  )
                })()}
                {d.runResult && d.runResult.schema === 'hotsearch/v1' && (() => {
                  const hs: any = d.runResult
                  const items = (hs.items || []).filter((i: any) => i.type === 'hotsearch')
                  return (
                    <div className="plg-news">
                      <div className="plg-hero-txt">
                        <b className="plg-dish">{hs.summary || ('hotsearch/v1 · ' + hs.mode)}</b>
                        <div className="plg-img-note"><Ico icon="infoCircle" size={12} /> {hs.compliance}</div>
                      </div>
                      <div className="plg-block">
                        <b>最新热搜（{items.length} / 共 {hs.total}）</b>
                        {items.map((h: any, i: number) => (
                          <div key={i} className="plg-step">
                            <b>{h.rank || (i + 1)}. {h.title || '（上游未提供标题）'}</b>
                            {h.summary && <div className="meta">{h.summary}</div>}
                            {h.url && <div className="meta">链接：{h.url}</div>}
                          </div>
                        ))}
                      </div>
                      <div className="plg-sources">
                        <b>数据来源</b>
                        {(hs.sources || []).map((s: any, i: number) => (
                          <div key={i} className="meta">{s.path || '（无本地文件）'} — {s.note}</div>
                        ))}
                      </div>
                    </div>
                  )
                })()}
                {d.runResult && d.runResult.schema === 'poetry/v1' && (() => {
                  const po: any = d.runResult
                  return (
                    <div className="plg-news">
                      <div className="plg-hero-txt">
                        <b className="plg-dish">{po.summary || ('poetry/v1 · ' + po.mode)}</b>
                        <div className="plg-img-note"><Ico icon="infoCircle" size={12} /> {po.disclaimer}</div>
                      </div>
                      {po.mode === 'dynasty' && po.dynasty && (
                        <div className="plg-block">
                          <b>朝代：{po.dynasty.name}</b>
                          <b>代表诗人（{po.poets.length}）</b>
                          {po.poets.map((p: any, i: number) => (
                            <div key={i} className="plg-step">
                              <b>{i + 1}. {p.poet || '（上游未提供）'}（{p.dynasty}）</b>
                              {p.biography && p.biography !== '上游未提供生平简介' && <div className="meta">{p.biography}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                      {po.mode === 'poet' && po.poets[0] && (
                        <div className="plg-block">
                          <b>{po.poets[0].poet}（{po.poets[0].dynasty}）</b>
                          {po.poets[0].biography && po.poets[0].biography !== '上游未提供生平简介' && <div className="meta">{po.poets[0].biography}</div>}
                          <b>代表诗词（{po.poems.length}）</b>
                          {po.poems.map((pm: any, i: number) => (
                            <div key={i} className="plg-step">
                              <b>《{pm.title}》</b>
                              {pm.contentlist[0] && pm.contentlist[0].original && <div className="meta">原文：{pm.contentlist[0].original}</div>}
                              {pm.contentlist[0] && pm.contentlist[0].translation && <div className="meta">译文：{pm.contentlist[0].translation}</div>}
                              {pm.contentlist[0] && pm.contentlist[0].annotation && <div className="meta">注释：{pm.contentlist[0].annotation}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                      {po.mode === 'poem' && (
                        <div className="plg-block">
                          <b>诗词（{po.poems.length}）</b>
                          {po.poems.map((pm: any, i: number) => (
                            <div key={i} className="plg-step">
                              <b>《{pm.title}》（{pm.poet}·{pm.dynasty}）</b>
                              {pm.contentlist[0] && pm.contentlist[0].original && <div className="meta">原文：{pm.contentlist[0].original}</div>}
                              {pm.contentlist[0] && pm.contentlist[0].translation && <div className="meta">译文：{pm.contentlist[0].translation}</div>}
                              {pm.contentlist[0] && pm.contentlist[0].annotation && <div className="meta">注释：{pm.contentlist[0].annotation}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                      {po.mode === 'overview' && (
                        <div className="plg-block">
                          <b>可查询朝代（{po.dynasties.length}）</b>
                          <div className="meta">{(po.dynasties || []).map((d2: any) => d2.name).join('、') || '（上游未提供）'}</div>
                        </div>
                      )}
                      <div className="plg-sources">
                        <b>数据来源</b>
                        {(po.sources || []).map((s: any, i: number) => (
                          <div key={i} className="meta">{s.path || '（无本地文件）'} — {s.note}</div>
                        ))}
                      </div>
                    </div>
                  )
                })()}
                {d.runResult && d.runResult.schema !== 'recipe/v1' && d.runResult.schema !== 'news/v1' && d.runResult.schema !== 'health/v1' && d.runResult.schema !== 'dream/v1' && d.runResult.schema !== 'disease/v1' && d.runResult.schema !== 'hotsearch/v1' && d.runResult.schema !== 'poetry/v1' && <pre className="pre">{JSON.stringify(d.runResult, null, 2)}</pre>}
                {d.runMeta && <div className="meta">插件 {d.runMeta.pluginId} · 版本 {d.runMeta.version} · 耗时 {d.runMeta.durationMs} ms</div>}
              </div>
            )}

            <div className="card">
              <b>粘贴导入 / 导出预览</b>
              <div className="hint">上方「导入 JSON」可直接选择 .json 文件；这里用于粘贴 JSON 与核对导出内容。</div>
              <textarea placeholder='粘贴插件 JSON：插件数组或 {"plugins":[...]}' value={d.importText} onChange={ctx.onImport} />
              <button className="btn" onClick={ctx.importPlugins}>导入插件</button>
              {d.exportJson && <pre className="pre plg-export">{d.exportJson}</pre>}
              <div className="hint">导出内容不含归属键与内部 _id；内置模块不接受导入覆盖。</div>
            </div>
          </>
        )}
      </div>
    )
  }
})
