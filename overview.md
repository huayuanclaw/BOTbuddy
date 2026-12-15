# 邮箱绑定（统一账号身份）功能

## 目标
为微信登录、QQ 登录的账号增加邮箱绑定能力，以**邮箱作为合并锚点**，把微信 / QQ / 账号密码三种登录方式关联到同一个用户身份，避免多端身份混淆，便于账号找回与统一管理。

## 实现机制
1. **第三方登录未关联 → 弹邮箱绑定框**
   - `auth/wechat_login`、QQ 验证码登录(`auth/qq_verify_login`) 在检测到该 openid 尚未关联任何账号时，返回 `needBindEmail + openid`。
   - 前端登录页弹出「邮箱绑定」弹窗，用户输入邮箱+验证码后调用 `auth/link_identity`。
2. **邮箱即锚点，自动合并**
   - `auth/link_identity` → `_doLinkAndLogin`：邮箱验证码校验通过后，若邮箱已属于某个账号（情况 A）→ 直接把该 openid 身份关联到该账号（多端统一）；否则（情况 B）新建主账号。
3. **登录后补绑邮箱也可合并**
   - 个人中心「绑定邮箱」(`auth/bind_email`)：当前账号若为「可合并游客」（无密码、无已验证邮箱、已绑定第三方身份），而邮箱属于另一成熟账号 → 把游客身份重指向该账号并删除孤儿记录，返回新的合并登录态。
4. **关联状态可视化**
   - `auth/profile_get` 返回 `hasPassword` 与 `binds{wechat,qq,email,phone}`。
   - 个人中心「🔗 关联账号」卡片展示微信 / QQ / 账号密码 / 邮箱四种方式的关联状态与合并说明。

## 改动文件
| 文件 | 改动 |
|------|------|
| `cloudfunctions/qq-bot-api/index.js` | QQ 验证码登录返回 `needBindEmail+openid`；新增 `_isMergeableGuest`；`auth/bind_email` 支持游客并入；`auth/profile_get` 增 `hasPassword` |
| `miniprogram/pages/login/login.js` | `doQqVerifyLogin` 成功后弹邮箱绑定框（与微信一致） |
| `miniprogram/pages/login/login.wxml` | 邮箱绑定弹窗（已存在） |
| `miniprogram/pages/profile/security.js` | 读 `binds/hasPassword`；`bindEmail` 合并时同步登录态 |
| `miniprogram/pages/profile/security.wxml` + `.wxss` | 新增「关联账号」卡片 |

## 校验
- `node --check` 云函数通过
- `login.wxml` 70/70、`security.wxml` 26/26 view 标签平衡
- `login.js` / `security.js` Function 校验 OK

## 部署与验证清单
1. 重新上传并部署云函数 `qq-bot-api`（所有 auth handler 已改）。
2. 小程序重新编译。
3. 验证：用微信登录新账号 → 应弹邮箱绑定框 → 输入一个已用「账号密码」注册过的邮箱+验证码 → 登录后资料/设置与密码账号一致。
4. 验证：QQ 验证码登录新账号 → 同步骤应弹框并合并。
5. 个人中心「关联账号」应同时显示 微信/QQ/账号密码/邮箱 已关联。

## 已知边界
- `auth/bind_email` 仅在当前账号为「可合并游客」时允许并入他号；非游客占用同一邮箱仍返回 409（防误绑）。
- 本版为「邮箱绑定」实现，个人中心仅展示关联状态，**不含**主动「新增绑定 / 解绑」操作按钮（如需请另开需求）。
