// scripts/probe-longsong-pick.js
// 目的：找出一首「音源实际时长 > 300s」的歌，用于验证点歌真·长音频路径（仅链接、无法内嵌）。
// 零副作用：只调 music 搜索接口，不写云存储、不碰 QQ、不发消息。
// 背景（2026-09-27 实测）：音源常返回比原曲短的版本，歌名/原曲时长完全不可靠 —— 必须看 duration 实际值。
// 用法：node scripts/probe-longsong-pick.js
'use strict'

const SRC = ['netease', 'kuwo', 'migu']
const TARGETS = [
  ['海阔天空', 'Beyond'], ['光辉岁月', 'Beyond'], ['情人', 'Beyond'], ['大地', 'Beyond'],
  ['以父之名', '周杰伦'], ['浮夸', '陈奕迅'], ['春天里', '汪峰'],
  ['遥远的她', '张学友'], ['她来听我的演唱会', '张学友'],
  ['Hotel California', 'Eagles'], ['青藏高原', '李娜']
]

;(async () => {
  const pkg = 'file:///C:/Users/Administrator/Desktop/BOTbuddy/cloudfunctions/qq-bot-api/node_modules/web-music-api/src/index.js'
  const mod = await import(pkg)
  const api = mod.createMusicApi(globalThis.fetch)

  const longOnes = []
  for (const [name, singer] of TARGETS) {
    const kw = name + ' ' + singer
    const row = { name, singer, hits: [] }
    for (const src of SRC) {
      try {
        const songs = await api.search(kw, [src])
        const s = (songs || [])[0]
        if (!s) { row.hits.push(src + ':未搜到'); continue }
        const d = Number(s.duration) || 0
        row.hits.push(src + ':' + d + 's(' + (d / 60).toFixed(2) + 'min)[' + (s.name || '') + ']')
        if (d > 300) longOnes.push({ name, singer, src, duration: d, songName: s.name })
      } catch (e) {
        row.hits.push(src + ':失败(' + ((e && e.message) || e) + ')')
      }
    }
    console.log((name + ' - ' + singer).padEnd(24) + ' | ' + row.hits.join('  '))
  }

  console.log('\n=== 时长 > 300s（可用于验证「只能给链接」路径）===')
  if (!longOnes.length) console.log('  (无 —— 这批候选在三源里都拿不到 >300s 版本)')
  for (const x of longOnes) {
    console.log('  ★ ' + x.name + ' - ' + x.singer + '  源=' + x.src + '  时长=' + x.duration + 's  命中曲名=' + x.songName)
  }
})()
