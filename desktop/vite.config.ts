import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// 后端默认地址：浏览器 dev 与 Electron 本机运行都指向自托管 3000。
// 换机器 / 换端口时用 BOTBUDDY_API_TARGET 覆盖，不写死在业务代码里。
const API_TARGET = process.env.BOTBUDDY_API_TARGET || 'http://127.0.0.1:3000'
const API_ORIGIN = (() => {
  try { return new URL(API_TARGET).origin } catch (e) { return 'http://127.0.0.1:3000' }
})()
const LOCAL_ORIGINS = Array.from(new Set([API_ORIGIN, 'http://127.0.0.1:3000', 'http://localhost:3000'])).join(' ')

// 只在 build 阶段注入 CSP：dev 下 Vite HMR 需要 inline/eval，注入会阻断热更新。
// connect-src 显式列出本机后端；img-src 也要列同一批 origin，否则头像直传返回的
// http://127.0.0.1:3000/avatars/... 会被 CSP 拦掉（页面是 file://，'self' 不等于本机后端）。
// 远端默认只放 https（若改成 http 远端需同步改这里）。
//
// 🚨 2026-12-09：频道成员头像是**明文 http**（官方 member_list / get_member 原样返回
//    http://thirdqq.qlogo.cn/g?b=oidb&k=...），只放 https: 会被 CSP 直接拦成灰圆，
//    而 <img onError> 又把图藏了 ⇒ 整列成员没有头像。两条一起做：
//    ① 后端把 http 头像升级成 https（qlogo 同时支持，实测 200 image/jpeg）；
//    ② img-src 再放行 QQ 头像 CDN 的 http 源（域名收窄到 qlogo.cn，不是全开 http）。
const IMG_HOSTS = 'http://thirdqq.qlogo.cn http://*.qlogo.cn http://p.qlogo.cn'
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https: ${IMG_HOSTS} ${LOCAL_ORIGINS}`,
  // 富媒体气泡用 data:base64 直接播放服务端留档的语音/视频（default-src 'self' 会拦 media）。
  // 本机后端 origin 也放行，将来改成 /media-cache 文件地址不用再改 CSP。
  `media-src 'self' data: blob: https: ${LOCAL_ORIGINS}`,
  "font-src 'self' data:",
  `connect-src 'self' ${LOCAL_ORIGINS} https:`,
  "object-src 'none'",
  "base-uri 'self'"
].join('; ')

function cspPlugin() {
  return {
    name: 'inject-csp',
    apply: 'build' as const,
    transformIndexHtml(html: string) {
      return html.replace(
        '</head>',
        `    <meta http-equiv="Content-Security-Policy" content="${CSP}" />\n  </head>`
      )
    }
  }
}

export default defineConfig({
  plugins: [react(), cspPlugin()],
  base: './',
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') }
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // 关键：浏览器 dev 下 fetch('/api') 同源转发到后端，避免 404 / CORS
      '/api': { target: API_TARGET, changeOrigin: true }
    }
  },
  build: { outDir: 'dist', emptyOutDir: true }
})
