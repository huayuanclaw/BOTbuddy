// 个人资料表单的纯校验/映射真源：主资料页与 /profile/edit 子页共用，避免两处口径漂移。
// 安全边界：email 走 auth/bind_email，不进 auth/profile_update 白名单；头像只放行
// 本机上传出的 /avatars/... 或 http(s) 直链，绝不把 javascript:/data: 塞进 img src。
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function safeAvatarUrl(x: any) {
  const s = String(x || '').trim()
  return (/^https?:\/\//i.test(s) || /^\/avatars\/[A-Za-z0-9._-]+$/i.test(s)) ? s : ''
}

export function profilePatch(f: any) {
  return {
    nickname: String(f.nickname || ''),
    avatar: String(f.avatar || ''),
    bio: String(f.bio || ''),
    phone: String(f.phone || '')
  }
}
