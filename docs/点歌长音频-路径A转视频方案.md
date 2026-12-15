# 点歌长音频「路径 A」实现方案 —— 保留音频源，推送侧以 file_type=2 视频形态发出

> 目标：不改音源（继续用 netease / kuwo / migu 音频，生产已跑通），只解决一个缺口 ——
> **时长 > 5 分钟的歌无法按 `file_type=3`（语音条）内嵌播放**，改为把音频**转封装为 mp4** 后以
> `file_type=2`（视频类型，软限 30MB）推送，让 QQ 客户端内嵌播放器直接播。
>
> 本文档只讨论「转封装怎么落地」这一个障碍，并对比「外部转封装服务」与「纯 JS 封装」两条路。

---

## 一、现状取证（结论先行）

| # | 事实 | 证据位置 |
|---|---|---|
| 1 | 推送形态由 `songFileType(order)` 决定：`3`=语音条 / `4`=文件卡 / `0`=超长走文本兜底 | `cloudfunctions/qq-bot-scheduler/index.js:175-187` |
| 2 | 语音硬上限实测 **300s**（`QQ_VOICE_MAX_SEC`），体积软限 18MB | 同上 `:149`、`:157` |
| 3 | 推送走 QQ **v2 上传接口**，参数是 `{ file_type, url, srv_send_msg:false }` | `cloudfunctions/qq-bot-scheduler/qq_api.js:159-171` |
| 4 | 上传后拿 `file_info`，再以 `msg_type=7 + media.file_info` 发送 | 同上 `:218-242` |
| 5 | **QQ 是「服务端拉取 URL」**（我们只传 URL，不传字节）→ 音频/视频必须托管在**公网可达**地址 | 事实 3 的直接推论 |
| 6 | 入队时（`song/add`）**已把整首音频读进云函数内存**并上传云存储，得 `fileID` | `cloudfunctions/qq-bot-api/index.js:12483-12498`、`:12540-12558` |
| 7 | 推送时用 `cloud.getTempFileURL(fileID)` 换临时 https 链接交给 QQ | `cloudfunctions/qq-bot-scheduler/index.js:272-280` |
| 8 | **三音源返回的只有 `mp3` 与 `flac`**，没有任何 AAC/m4a | `web-music-api/src/providers/kuwo.js:6-11`、`migu.js:57`、`netease.js:102-114` |
| 9 | 云函数运行时 `Nodejs16.13` / 15s / 256MB；依赖仅 `wx-server-sdk`、`node-fetch` 等，**无 ffmpeg** | `package.json`（api / scheduler） |

### 事实 8 是本方案的关键分水岭

「把音频 remux 成 mp4」在音频源是 **m4a/AAC** 时是零成本操作（m4a 本身就是 mp4 容器，改个 `ftyp` brand 即可）。
但本项目三条音源**全部是 mp3 / flac**：

- netease → `lossless/hires` 档返回 `.flac`，兜底 `br:320000` 返回 `.mp3`
- kuwo → `128kmp3` / `320kmp3` / `flac`
- migu → `formatType` 含 `SQ` → `flac`，否则 `mp3`

**因此「无损容器变换」在这里不成立**：mp3/flac 想进 mp4 容器，只有两条路 ——
① 把 mp3/flac 帧**塞进 mp4 容器**（mp3-in-mp4 / flac-in-mp4，纯容器变换，**播放兼容性待验**）；
② 把 mp3/flac **转码成 AAC**（兼容性最好，但必须有编码器 → 必须有 ffmpeg 类工具）。
单纯用 JS「改个字节」的捷径**不存在**。

---

## 二、核心障碍拆解

需要产出一个 **QQ 客户端能内嵌播放的 mp4**，且它必须**公网可达**（事实 5）。障碍有三层：

| 层 | 障碍 | 说明 |
|---|---|---|
| L1 | 云函数无编码/封装工具 | Node16 环境没有 ffmpeg，也无法 apt install |
| L2 | 源格式是 mp3/flac，非 AAC | 不能靠「换个后缀」蒙混，必须真做容器变换或转码 |
| L3 | 产物需公网托管 | QQ 服务端拉流，本地 /tmp 文件无效；需落到云存储或对象存储 |

L3 实际上**已被现有架构解决**：`cloud.uploadFile` → `fileID` → `getTempFileURL` 这条链已在用（事实 6/7），
转封装产物走同一条链即可，**不构成新障碍**。

所以真正要决策的只有一件事：**L1+L2 的转封装放在哪里做**。

---

## 三、总体数据流（两方案共用）

```text
                 小程序点歌
                     │
                     ▼
   ┌──────────────────────────────────────────────┐
   │ qq-bot-api · song/add                        │
   │  ① 搜索 netease/kuwo/migu                    │
   │  ② 取音频流 → buffer（已在内存）             │
   │  ③ uploadFile → fileID                       │
   │  ④ 记录 audioExt / audioSize / audioDuration │
   │  ⑤ NEW: duration>300 → needVideo=true        │  ← 只给长歌打标，省算力
   └──────────────────────────────────────────────┘
                     │  订单 song_orders { fileID, audioDuration, needVideo }
                     ▼
   ┌──────────────────────────────────────────────┐
   │ 【转封装环节】← 本方案的分歧点               │
   │  方案A：调外部服务（ffmpeg）                 │
   │  方案B：云函数内纯 JS 构造 mp4               │
   │  产物 → uploadFile → videoFileID             │
   │  写回订单：videoReady=true                   │
   └──────────────────────────────────────────────┘
                     ▼
   ┌──────────────────────────────────────────────┐
   │ qq-bot-scheduler · jobSongConsume            │
   │  dur≤300        → file_type=3（现状不变）    │
   │  dur>300 + ready→ file_type=2（视频内嵌）    │  ← 本次新增
   │  dur>300 未ready→ 文本兜底 + 下轮再试        │
   └──────────────────────────────────────────────┘
                     ▼
         QQ 服务端拉取 mp4 → 群里内嵌播放
```

**关键工程原则**：转封装是重活（秒级 CPU + 数 MB 内存/带宽），**不能塞进用户可感知的 `song/add` 同步链路**
（该链路本就已用掉 6s 搜索 + 9s 取流，再叠加必然触碰 15s 上限）。
应做成**独立幂等 job**，挂在 scheduler 的 `periodicDriver` 钩子上（`index.js:685` 已有的每分钟驱动机制），
每 tick 只转 1~3 首，失败下轮重试 —— 与现有 `song_consume` 的 `_claimOrder` 占位模式同构。

---

## 四、方案 A：外部转封装服务

把转封装交给一个**有 ffmpeg 的进程**，云函数只做 HTTP 调用。

### A-1 自建服务（推荐）—— 复用主人已有的腾讯云 Lighthouse

**架构**

```text
qq-bot-scheduler (云函数)
   │  ① cloud.downloadFile(fileID) → audio buffer
   │  ② POST https://<lighthouse>/transmux   body=audio bytes   header=x-token
   ▼
Lighthouse 轻量服务器
   ├─ Node/Python HTTP 服务（~200 行）
   ├─ ffmpeg（静态二进制，apt 安装）
   └─ /tmp 临时落盘 → 执行 ffmpeg → 读回 mp4 字节
   │  ③ 返回 mp4 bytes
   ▼
云函数
   │  ④ cloud.uploadFile → videoFileID
   │  ⑤ 订单写回 videoFileID / videoSize / videoReady=true
```

**为什么让服务返回字节而不是让服务自己传 COS**：省掉在服务器侧维护 COS 密钥，鉴权面收敛为一个 `x-token`；
产物统一进云存储，与现有 `fileID → getTempFileURL` 链路（事实 7）完全复用。

**ffmpeg 三级策略（按兼容性递增、按开销递减）**

| 档 | 命令 | 质量 | 耗时 | 适用 |
|---|---|---|---|---|
| L1 纯容器变换 | `ffmpeg -i in.mp3 -vn -c:a copy -movflags +faststart out.mp4` | **无损** | 亚秒 | 若实测 QQ 能播 mp3-in-mp4，**首选** |
| L2 AAC 转码 | `ffmpeg -i in.mp3 -vn -c:a aac -b:a 192k -movflags +faststart out.mp4` | 近透明 | 1~3s | L1 播不了时的通用兜底 |
| L3 静态封面视频轨 | `ffmpeg -loop 1 -i cover.jpg -i in.mp3 -c:v libx264 -tune stillimage -pix_fmt yuv420p -r 2 -crf 30 -c:a aac -b:a 192k -shortest -movflags +faststart out.mp4` | 近透明 | 3~6s | 播放器**必须要有视频轨**时（最稳） |

- `flac` 源同理：L1 用 `-c:a copy`（flac-in-mp4）；不支持则 L2 转 AAC。
- `-movflags +faststart` 必加：把 `moov` 前置，QQ 拉流无需等整段下载即可起播。
- L3 的静态封面取自歌曲 `coverUrl`（`song/add` 已补全，`index.js:12533`），增量体积极小
  （`-r 2 -crf 30` 的静止画面约 1~2 KB/s，5 分钟 ≈ 0.5MB）。

**体积核算**（`file_type=2` 软限 30MB）

| 码率 | 30MB 可容纳 |
|---|---|
| L2/L3 @192k AAC | ≈ 20 分钟 |
| @128k AAC | ≈ 30 分钟 |

→ 覆盖绝大多数歌曲；超过 ~20 分钟的歌需另判（可降码率或仍走文本兜底）。

**改造点清单**

| 文件 | 改动 | 规模 |
|---|---|---|
| `qq-bot-api/index.js` | `_enrichSongMedia` 末尾：`duration>300` 时置 `needVideo:true` | ~5 行 |
| `qq-bot-scheduler/index.js` | 新增 `jobSongConvert(client,groups,bot)`：选单→claim→下载→HTTP 转封装→上传→回写 | ~90 行 |
| `qq-bot-scheduler/index.js` | `songFileType` 增 `wantType===2` 分支；`jobSongConsume` 增 file_type=2 推送分支 | ~30 行 |
| `qq-bot-scheduler/qq_api.js` | 无需改（`sendGroupMedia` 已支持任意 `fileType`） | 0 |
| Lighthouse | `transmux` 服务 + ffmpeg + systemd + 反代（HTTPS）+ token | ~200 行 |

**幂等与超时**

- 选单条件 `where({status:'pending', needVideo:true, videoReady:false, converting:{$ne:true}})`，
  用 `_claimOrder` 同款**条件更新**抢锁（置 `converting:true`+`convertAt`），避免定时器与手动触发并发重复转。
- 服务器超时保护：`convertAt` 超 10 分钟仍未 ready → 视为失败，清 `converting` 允许重试。
- 单 tick 处理上限 1~3 首，控制在 15s 内（下载 ~1s + 转封装 2~6s + 上传 ~2s）。

**优缺点**

- ✅ ffmpeg 是成熟方案，**同时提供「无损容器变换」与「AAC 转码」两档**，一次投入覆盖全部格式与兼容性问题
- ✅ 复用已有 Lighthouse，边际成本最低（仅流量）
- ✅ 产物走既有云存储链路，云端改动小（~125 行）
- ⚠️ 引入一个需要运维的外部依赖（服务可用性、HTTPS 证书、鉴权、开机自启）
- ⚠️ 产生一次跨网往返（音频出、mp4 回），每首 >300s 歌约 8~14MB 流量
- ⚠️ 服务器必须公网可达；若走 HTTPS 需域名 + 证书（否则云函数侧可用内网/明文+token，但建议上 HTTPS）

### A-2 托管转码（COS 数据万象 CI / 腾讯云 MPS）

把 A-1 的「自建 ffmpeg」换成云厂商托管媒体处理：

```text
云函数 uploadFile 音频到 COS → 提交转码任务(模板: 音频→mp4/AAC) → 轮询任务 → 取输出对象 URL
```

- ✅ **零服务器运维**，产物直接是 COS https 公网地址，天然满足「QQ 服务端拉流」
- ✅ 弹性、稳定、有 SLA
- ⚠️ 需**开通新云产品**（CI 或 MPS）+ 配置桶与转码模板 + 按转码分钟计费
- ⚠️ 任务异步 → 必须写轮询/回调，链路比 A-1 长；云函数需有 COS/CI 的调用权限
- ⚠️ 模板能力受产品限制（要「静态封面视频轨」这类定制需上传自定义模板，灵活度低于自建 ffmpeg）

> 若主人不想维护服务器且能接受开通产品，A-2 是 A-1 的等价替代；若想完全掌控参数与成本，选 A-1。

---

## 五、方案 B：纯 JS 封装（云函数内，零外部依赖）

### B-1 MP3/FLAC → MP4 容器封装（唯一可行的无编码路径）

在 Node 里手写 ISO-BMFF（MP4）封装器：把 mp3/flac 的**原始帧**塞进 `mdat`，并生成
`ftyp / moov(mvhd, trak(tkhd, mdia(mdhd, hdlr, minf(smhd, dinf, stbl(stsd, stts, stsc, stsz, stco)))))`。

**工作量明细**

| 子任务 | 说明 | 规模 |
|---|---|---|
| MP4 box 写入器 | `ftyp/moov/trak/mdia/minf/stbl` 等 box 的序列化 | ~150 行 |
| MP3 帧扫描 | 解析帧头算每帧大小、剔除 ID3v2、处理 Xing/LAME 头、VBR 兼容 | ~200 行 |
| stbl 表构建 | `stts`(时长) / `stsc` / `stsz`(帧大小) / `stco`(偏移) | ~150 行 |
| FLAC 分支 | `fLaC` sample entry + STREAMINFO 元数据搬运 | ~80 行 |
| 单测与边界 | 各种码率/ID3/VBR 的样本 | ~150 行 |

**总计 ~600~800 行，且需要真实歌曲样本反复验证。**

**致命不确定性**：`mp3-in-mp4` / `flac-in-mp4` **并非所有播放器都支持**。
QQ 客户端内嵌播放器（Android/iOS 可能不同）是否认这两个 sample entry，**无法从代码推断，只能实测**。
若 QQ 播放器要求 AAC 或要求存在视频轨，**方案 B 直接归零**。

### B-2 ffmpeg.wasm 在云函数内转码（**否决**）

理论上可用 `@ffmpeg/ffmpeg`（WASM 版）在 Node 内跑转码，但：

| 项 | 实测/评估 |
|---|---|
| WASM 体积 | ~25~30MB，冷启动加载慢 |
| 内存 | 编解码 5 分钟音频峰值常 >200MB，**逼近/超过 256MB 上限** |
| 超时 | 转码远超 **15s** 函数上限 |
| 结论 | **不可行**，与云函数资源模型根本冲突 |

**方案 B 小结**：只能做「容器重排」，做不出「标准 AAC mp4」；工程量最大、且**播放兼容性没有兜底手段**。

---

## 六、两方案对比

| 维度 | A-1 自建 ffmpeg(Lighthouse) | A-2 托管转码(COS CI/MPS) | B-1 纯 JS 容器封装 | B-2 ffmpeg.wasm |
|---|---|---|---|---|
| 可行性 | ✅ 高 | ✅ 高（依赖产品开通） | ⚠️ 中（取决于播放器） | ❌ 不可行 |
| 能产出标准 AAC mp4 | ✅ | ✅ | ❌ 只能 mp3/flac-in-mp4 | — |
| 兼容性兜底手段 | ✅ 可直接降级到 L2/L3 | ⚠️ 受模板限制 | ❌ 无 | — |
| 播放兼容性保证 | 高（有 L3 视频轨兜底） | 高 | **未知，需实测** | — |
| 工程量 | ~350~450 行 | ~200 行 + 产品配置 | ~600~800 行 + 大量测试 | — |
| 预计工期 | 1~2 天 | 1~2 天（含开通） | 2~4 天 | — |
| 边际成本 | 仅流量（服务器已有） | 按转码分钟 + COS 存储/流量 | ≈0（云函数 CPU/内存） | — |
| 新增运维 | 服务器/证书/鉴权/自启 | 无（托管） | 无 | — |
| 质量损失 | L1 无损 / L2、L3 近透明 | 取决于模板 | 无损 | — |
| 主要风险 | 外部依赖可用性、跨网往返 | 产品可用性/计费/模板限制 | **播放可能直接失败** | — |
| 推荐度 | ⭐⭐⭐⭐⭐ | ⭐⭐⭐⭐ | ⭐⭐ | ❌ |

---

## 七、推荐落地路线

### P0 · 零成本前置实验（先做，可能让整个方案作废）

**实验 1（成本≈0，收益最大）**：把**现有 mp3 的 URL 直接以 `file_type=2` 交给 QQ**，看客户端能否内嵌播放。
- 若**能播** → 连转封装都不需要，云端只改 `songFileType` 的返回分支（约 5 行），**当天可上线**。
- 若**不能播** → 说明 QQ 校验容器/编码，进入实验 2。

**实验 2**：用 ffmpeg 生成 L1（`-c copy`）/ L2（AAC）/ L3（静态封面）三条 mp4，
分别以 `file_type=2` 发到**测试群**，逐一确认哪一档能内嵌播放、起播快慢、体积。
- 结论直接决定 ffmpeg 用哪条命令，以及是否需要保留 L3。
- 顺带测时长/体积边界（30MB 软限 ↔ ~20min@192k）。

> 建议实验 1/2 都在**测试群 + 假音乐**上做，避免污染正式群与真实点歌记录。

### P1 · 最小闭环（方案 A-1）

1. Lighthouse 起 `transmux` 服务（ffmpeg + HTTPS + token），先用实验 2 选定的命令档。
2. `qq-bot-api` 入队侧打 `needVideo` 标（~5 行）。
3. `qq-bot-scheduler` 新增 `jobSongConvert` + `songFileType` 的 `2` 分支（~120 行）。
4. 部署三函数（`Nodejs16.13`），用真实长歌（如 >5 分钟）走一遍端到端。

### P2 · 打磨

- 转封装产物缓存/去重（同一首歌多次点歌复用 `videoFileID`）。
- 失败降级：转封装超时/失败 → 保持现有「文本诚实兜底」，**绝不回退 `file_type=4` 下载卡**。
- 监控：`task_logs`/`bot_logs` 记录转封装成功率与耗时。

---

## 八、结论

- **推荐方案 A-1**：源音源是 mp3/flac（事实 8），纯 JS **做不出标准可播 mp4**，也没有兼容性兜底；
  ffmpeg 同时提供「无损容器变换」与「AAC 转码」两档，一次投入即覆盖全部格式与兼容性风险。
  主人已有 Lighthouse，边际成本只有流量。
- **但先做 P0 实验 1**：若 QQ 接受 mp3 URL 走 `file_type=2`，则整个转封装环节可省，
  这是成本最低、最快见效的路径，务必先花十分钟验证。
- **绝不回退 `file_type=4`**：下载卡与「点歌想听」的意图相反，已两次被投诉。

---

## 九、适用范围：媒体搜索「视频」侧同结论（2026-09-27 补充）

`miniprogram/pages/media` 的「网上搜索 → 视频」与本方案的**瓶颈是同一个**，且更硬：

| | 点歌长音频 | 媒体搜索 · 视频 |
|---|---|---|
| 手上有什么 | 有音源（mp3/flac），**内容可控** | 只有**观看页链接**（爱奇艺/B 站页），**拿不到源文件** |
| 卡在哪 | QQ `file_type=3` 硬上限 300s | 境内免 Key **取不到 mp4 直链** |
| 能否转封装解决 | ✅ 能（本方案） | ❌ **不能**——没有源文件可转，转封装无从下手 |

- 视频侧实测（`scripts/probe-media-video{,2,3}.js`）：Bing 视频 30 条结果块内 `.mp4` 字段数 **=0**；百度视频 404、好看需签名、搜狗返 HTML、B 站 412 风控、聚合 API 域名不通。
- ⇒ 当前**代码侧已封顶**：视频一律 `sendable:false` / `canDirectSend:false`，前端只提供「复制链接 / 发链接」，**绝不 `file_type=2` 硬塞观看页**（那会把「想看一眼」变成「下载一个打不开的文件」）。
- ⇒ 要让视频也能内嵌播放，**必要条件不是「加个转封装服务」，而是「先拿到可下载的源视频文件」**——即需要带 Key 的视频源 API 或自建抓取/转存链路。转封装只在此之后才有意义。

---

*取证时间：2026-09-27 · 代码基线：cloudfunctions/{qq-bot-api,qq-bot-scheduler}*
