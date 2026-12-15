'use strict'
// 官方 2026-11-16 新增事件字段的规范化真源（只读纯函数，无 DB / 无凭据）。
//   C2C_MESSAGE_CREATE.author       : username / avatar / user_openid / union_openid
//   GROUP_AT_MESSAGE_CREATE.author  : member_nickname（群内昵称）/ avatar / member_openid / union_openid
//   群生命周期与群消息事件 d        : union_group_openid（绑定第三方应用时有效）
//
// 铁律：
//   ① 昵称只认平台真值：群内优先 member_nickname，其次 username；取不到留空，
//      由读取侧中性兜底，绝不拿 openid 编造昵称（正文禁 openid）。
//   ② 头像只接受 http(s) 绝对地址：避免把平台原样串塞进 <img src> 造成脚本注入。
//   ③ 这里只做字段提取，不落库、不判权；归属由调用方（网关 handler）按 botAppId 处理。

function safeAvatarUrl(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s || s.length > 1024) return ''
  return /^https?:\/\//i.test(s) ? s : ''
}

function authorProfileFrom(d) {
  const x = d || {}
  const a = x.author || {}
  const username = String(a.username || a.nickname || a.nick || '')
  const memberNickname = String(a.member_nickname || '')
  return {
    nickname: memberNickname || username,
    username,
    memberNickname,
    avatar: safeAvatarUrl(a.avatar),
    unionOpenid: String(a.union_openid || ''),
    unionGroupOpenid: String(x.union_group_openid || '')
  }
}

module.exports = { safeAvatarUrl, authorProfileFrom }
