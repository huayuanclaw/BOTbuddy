// 守卫共用的「剔注释」实现（字符串感知）。
//
// 🚨 为什么不能直接用 /\/\*[\s\S]*?\*\// 一把梭：
//    subscribe.js 第 479 行有 `Accept: 'application/json, text/plain, */*'` ——
//    字符串里的 `/*` 会被当成块注释开头，把后面近 20KB 代码整段「注释掉」，
//    于是 reg('subscribe/xxx') 与 subWhere( 全部消失，**否定类断言变成恒真**（假绿）。
//    这是「守卫自身最会骗人」的典型：剔除后不先自证剩余量就断言。
//
// 这里做最小状态机：只在「代码态」识别 // 与 /* ，字符串（' " `）内一律原样保留。
// 已知局限：正则字面量里的引号可能让状态机短暂误判——因此调用方必须自证
// 「剔除后长度 ≥ 原长 60%」且关键 token 数量不变。
'use strict'

function stripComments(src) {
  const s = String(src)
  let out = ''
  let i = 0
  const n = s.length
  let st = 0 // 0=code 1='…' 2="…" 3=`…` 4=// 5=/* */
  while (i < n) {
    const c = s[i]
    const c2 = s[i + 1]
    if (st === 0) {
      if (c === '/' && c2 === '/') { st = 4; i += 2; continue }
      if (c === '/' && c2 === '*') { st = 5; i += 2; continue }
      if (c === "'") { st = 1; out += c; i++; continue }
      if (c === '"') { st = 2; out += c; i++; continue }
      if (c === '`') { st = 3; out += c; i++; continue }
      out += c; i++; continue
    }
    if (st === 4) { if (c === '\n') { st = 0; out += c } i++; continue }
    if (st === 5) { if (c === '*' && c2 === '/') { st = 0; i += 2 } else i++; continue }
    // 字符串态
    if (c === '\\') { out += c + (c2 === undefined ? '' : c2); i += 2; continue }
    if ((st === 1 && c === "'") || (st === 2 && c === '"') || (st === 3 && c === '`')) {
      st = 0; out += c; i++; continue
    }
    out += c; i++
  }
  return out
}

// 自证：剔除结果可信（剩余量 ≥60%，且给定必须保留的 token 仍在）
function assertStripTrusted(raw, stripped, mustKeep, label) {
  const ratio = stripped.length / Math.max(1, raw.length)
  const lost = (mustKeep || []).filter(t => raw.indexOf(t) >= 0 && stripped.indexOf(t) < 0)
  return {
    ok: ratio >= 0.6 && lost.length === 0,
    ratio: Math.round(ratio * 100) + '%',
    lost: lost
  }
}

module.exports = { stripComments, assertStripTrusted }
