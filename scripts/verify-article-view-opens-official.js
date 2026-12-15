#!/usr/bin/env node
/**
 * 回归守卫：articleView 页面必须以 web-view 内嵌打开公众号文章（借鉴 flower-miniprogram），
 * 并保留失败兜底（onWebviewError + openArticle/copyLink），避免打不开时白屏无出路。
 *
 * 前置平台条件：公众号需在公众号后台「关联小程序」，web-view 才能打开该公众号文章。
 * 用法：node scripts/verify-article-view-opens-official.js
 * 退出码 0=通过，1=存在回归。
 */
const fs = require('fs')
const path = require('path')

const BASE = path.resolve(__dirname, '../miniprogram/subpackages/huahua/content/articleView')
const WXML = path.join(BASE, 'articleView.wxml')
const JS = path.join(BASE, 'articleView.js')
const JSONF = path.join(BASE, 'articleView.json')

const errors = []
const ok = []
function must(cond, label) {
  if (cond) ok.push(label)
  else errors.push(label)
}

// 1) WXML 必须以内嵌 web-view 打开文章（不是 openOfficialAccountArticle 独占）
const wxml = fs.readFileSync(WXML, 'utf8')
must(/<web-view/i.test(wxml), 'articleView.wxml 使用 <web-view> 内嵌打开文章（借鉴 flower-miniprogram）')
must(/binderror\s*=\s*"onWebviewError"/.test(wxml), 'web-view 绑定 binderror 失败兜底')

// 2) JS 必须提供加载失败处理与兜底打开方式
const js = fs.readFileSync(JS, 'utf8')
must(/onWebviewError/.test(js), 'articleView.js 提供 onWebviewError 处理加载失败')
must(/openArticle/.test(js), 'articleView.js 提供 openArticle 失败兜底（官方接口打开）')
must(/copyLink|_copyLink/.test(js), 'articleView.js 提供复制链接兜底')

// 3) json 不得再误带未使用的 usingComponents（避免整页编译失败）
const json = JSON.parse(fs.readFileSync(JSONF, 'utf8'))
const using = json.usingComponents || {}
must(Object.keys(using).length === 0, 'articleView.json usingComponents 为空（无未使用组件）')

ok.forEach(o => console.log('  ✓ ' + o))
if (errors.length) {
  console.log('\n✗ 回归守卫未通过：')
  errors.forEach(e => console.log('  ✗ ' + e))
  process.exit(1)
}
console.log('\n✅ articleView 以 web-view 内嵌打开公众号文章，且含失败兜底')
process.exit(0)
