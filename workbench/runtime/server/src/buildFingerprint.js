'use strict'
// 后端代码指纹：让 Electron 守护能判断「端口上活着的进程，跑的是不是当前磁盘这版代码」。
// ---------------------------------------------------------------------------
// 为什么必须有它：Node 进程 require 完 actions/* 就把 handler 表钉死在内存里，
// 改磁盘上的 .js 不会热加载。守护原先只探 /health，只要旧进程还活着就一路复用，
// 于是「前端已换新版、后端仍是旧 action 表」——新增 action 一律回 404
// 「未知 action: group/profile_set」。关掉窗口重开也没用：后端是 detached + unref
// 的独立进程，不会随 Electron 退出。
//
// 规则：
//   · 只收 server/src 下所有 .js（含子目录），按相对路径排序，路径 + 内容一起入哈希；
//   · 排除 node_modules / 隐藏目录；不收 .env / package.json（它们不改变 action 表，
//     纳入会让改配置也触发无谓重启）；
//   · 两端（后端进程、Electron 主进程）require 同一份文件，算法天然一致；
//   · 取 sha256 前 16 位够用（只做版本一致性判定，不用于安全签名）。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const SRC_DIR = __dirname

function collectJs(dir, out) {
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  for (const ent of entries) {
    const name = ent.name
    if (!name || name.charAt(0) === '.' || name === 'node_modules') continue
    const full = path.join(dir, name)
    if (ent.isDirectory()) collectJs(full, out)
    else if (ent.isFile() && /\.js$/i.test(name)) out.push(full)
  }
  return out
}

function collectSourceFiles() {
  return collectJs(SRC_DIR, []).sort()
}

function buildFingerprint() {
  const files = collectSourceFiles()
  if (!files.length) return '' // 没读到任何源码：宁可返回空，让调用方放弃判版本（fail-closed）
  const h = crypto.createHash('sha256')
  for (const file of files) {
    h.update(path.relative(SRC_DIR, file).replace(/\\/g, '/'))
    h.update('\0')
    h.update(fs.readFileSync(file))
    h.update('\0')
  }
  return h.digest('hex').slice(0, 16)
}

module.exports = { buildFingerprint, collectSourceFiles }
