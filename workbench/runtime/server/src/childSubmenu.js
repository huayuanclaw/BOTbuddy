'use strict'
// 文件夹式拖拽 → QQ 父卡片子键盘（纯逻辑，无 DB 依赖）
// ─────────────────────────────────────────────────────────────────────
// 软件里把按钮 A 拖到按钮 B 下，A 在软件中成为 B 的子按钮（parent=B 的显示名）。
// 若不投射，QQ 上 A 会彻底点不到：二级主菜单已把它移除，而 B 的静态键盘里没有 A。
// 本模块把 command_tree_override.children 里挂在 B 名下的下沉按钮追加到 B 的键盘：
//   · 零覆盖（没有挂在 B 下的子按钮）⇒ 原键盘逐字不变，绝不重排 / 打空；
//   · 按 data 去重、遵守 QQ 5 行 × 3 钮 = 15 上限；
//   · 原本没有键盘的叶子父卡片 ⇒ 生成一张只含子按钮的键盘；
//   · 结构不认识 / 任何异常 ⇒ 原样回退。
// 按钮展平 / data 提取 / 官方结构转换复用 communitySubmenu 同口径实现，不另造一份。

const submenu = require('./communitySubmenu')
const MAX_BUTTONS = 15

function labelOf(s) {
  const v = String(s == null ? '' : s)
  return v.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim() || v
}

/** 父卡片可能有三个名字：显示名（账号绑定）、真实指令名（绑定）、QQ 触发串（菜单 绑定）。 */
function matches(child, cmdName) {
  const q = String(cmdName || '').trim()
  if (!q) return false
  const pk = String(child.parentKey || '')
  const pc = String(child.parentCmd || '')
  const cand = [pk, pc, labelOf(pk), labelOf(pc), pk.replace(/^菜单\s*/, ''), pc.replace(/^菜单\s*/, '')]
  const nq = labelOf(q)
  const nq2 = q.replace(/^菜单\s*/, '')
  return cand.some(x => !!x && (String(x) === q || String(x) === nq || String(x) === nq2 ||
    labelOf(x) === nq || labelOf(x) === nq2))
}

function project(baseKeyboard, children, cmdName) {
  const kids = (Array.isArray(children) ? children : []).filter(c => c && c.enabled !== false && matches(c, cmdName))
  if (!kids.length) return baseKeyboard
  try {
    const flat = submenu.flatten(baseKeyboard) || []
    const used = new Set(flat.map(b => submenu.dataOf(b)).filter(Boolean))
    const out = flat.slice()
    for (const k of kids) {
      const d = String(k.data || k.name || '').trim()
      const label = String(k.label || k.name || '').trim().slice(0, 24) || '子按钮'
      if (!d || used.has(d)) continue
      used.add(d)
      out.push({
        render_data: { label, visited_label: label, style: 1 },
        action: {
          type: 2, permission: { type: 2 },
          unsupport_tips: '请更新QQ版本以使用此功能',
          data: d, reply: false, enter: true
        }
      })
      if (out.length >= MAX_BUTTONS) break
    }
    if (out.length === flat.length) return baseKeyboard   // 全是重复 data：没真加出按钮
    return submenu.toOfficial(out.slice(0, MAX_BUTTONS))
  } catch (e) {
    return baseKeyboard
  }
}

module.exports = { MAX_BUTTONS, labelOf, matches, project }
