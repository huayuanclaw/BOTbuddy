// 一次性：本地拉取几首点歌样本的「真实时长」，用于反推 QQ 语音(file_type=3) 的时长上限。
// 零副作用：只调音乐搜索接口，不碰 QQ、不写库、不发消息。
(async () => {
  const pkg = 'file:///C:/Users/Administrator/Desktop/BOTbuddy/cloudfunctions/qq-bot-api/node_modules/web-music-api/src/index.js'
  const mod = await import(pkg)
  const api = mod.createMusicApi(globalThis.fetch)

  // 与线上 song_orders 里成功/失败两组的实际大小对照
  const targets = [
    { name: '屋顶', kw: '屋顶 周杰伦', size: 5105833, res: 'FAIL(时长超限)' },
    { name: '我们都一样', kw: '我们都一样 张杰', size: 4848788, res: 'FAIL(时长超限)' },
    { name: '最美的太阳', kw: '最美的太阳 张杰', size: 4124047, res: 'OK(语音条)' },
    { name: '笨小孩', kw: '笨小孩 刘德华', size: 3836909, res: 'OK' },
    { name: '天下', kw: '天下 张杰', size: 3506721, res: 'OK' },
    { name: '明天过后', kw: '明天过后 张杰', size: 3795113, res: 'OK(skipped)' },
  ]

  for (const t of targets) {
    let line = '--- ' + t.name + '  fileSize=' + t.size + '  ' + t.res
    try {
      const songs = await api.search(t.kw, ['netease'])
      const s = (songs || []).find(x => x.name === t.name) || (songs || [])[0]
      if (!s) { line += '  → 未搜到'; console.log(line); continue }
      const kbps = (s.duration && s.size) ? Math.round(s.size * 8 / 1000 / s.duration) : 0
      line += '\n      duration=' + s.duration + 's (' + (s.duration / 60).toFixed(2) + 'min)' +
        '  apiSize=' + (s.size || '-') + '  apiBitrate=' + (s.bitrate || '-') +
        '  推算kbps=' + kbps + '  命中=' + s.name + ' / ' + (Array.isArray(s.artist) ? s.artist.join('/') : s.artist)
      console.log(line)
    } catch (e) {
      console.log(line + '  → 搜索失败: ' + (e && e.message || e))
    }
  }
  console.log('\n=== 判据：把 duration 与线上 FAIL/OK 对照，即得阈值区间 ===')
})()
