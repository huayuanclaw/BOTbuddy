# BOTbuddy「三合一」登录系统实现总览

> 目标：用户名 / 微信 / QQ 三种登录方式统一关联到同一用户账户，已验证邮箱作为合并锚点。

## 一、数据模型

### 1. 用户主表 `users`（扩展字段）
| 字段 | 说明 |
|---|---|
| `userId` | 主键（自生成 u_/wx_/qq_ 前缀） |
| `username` | 用户名（注册时写入 `user_identities` provider=username） |
| `email` | **唯一**（代码层强校验）；为空表示未绑定 |
| `is_email_verified` | 布尔，仅验证通过的邮箱可作合并锚点 |
| `isGuest` | 布尔，游客态（如 QQ 验证码登录未绑邮箱） |
| `wechatOpenid` / `qqOpenid` | 旧字段，保留作惰性迁移兼容 |

### 2. 身份关联表 `user_identities`（新增）
| 字段 | 说明 |
|---|---|
| `user_id` | 关联 users.userId |
| `provider` | `username` / `wechat` / `qq` |
| `openid` | 各平台唯一标识（联合唯一索引：provider+openid） |
| `unionid` | 微信 unionid（可选） |
| `extra` | JSON 备用 |

## 二、合并逻辑（核心 `_doLinkAndEmail`）

```
第三方登录(openid)
  ├─ 身份表命中 → 直接登录
  ├─ 旧 users 字段命中 → 惰性迁移 + 登录
  └─ 未命中 → 返回 needBindEmail
        ↓ 前端弹窗
   用户输入邮箱 → 收验证码(发到该邮箱)
   提交 auth/link_identity：
     1. 校验邮箱验证码(purpose=bind)
     2. 按邮箱查重（验证码=所有权证明，防冒名合并）
        ├─ 已存在 → 合并到同 user_id
        └─ 不存在 → 新建主表(标记已验证) + 关联身份
     3. 签发登录态
```

## 三、改动文件清单

| 文件 | 改动 |
|---|---|
| `cloudfunctions/qq-bot-api/index.js` | +`COL_IDENTITIES`；+身份核心函数 `_findIdentity/_linkIdentity/_migrateLegacyIdentity/_findUserByEmail/_issueSession/_doLinkAndLogin`；重写 `wechat_login/qq_login/qq_verify_login`；新增 `link_identity`；`register/bind_email` 接入邮箱锚点+唯一性；`login` 返回 `hasEmail/needBindEmail`；路由注册 |
| `miniprogram/pages/login/login.js` | `doWechatLogin` 检测 needBindEmail→弹窗；+邮箱绑定弹窗方法(sendBindCode/doBindConfirm/closeBindEmail)；用户名登录后 needBindEmail 引导 toast；`onUnload` 清定时器 |
| `miniprogram/pages/login/login.wxml` | +邮箱绑定弹窗（复用 dialog 样式） |
| `miniprogram/pages/login/login.wxss` | +`.dialog-tip` 样式 |
| `miniprogram/utils/request.js` | AUTH_FLOW_ACTIONS 加 `auth/link_identity`（防 401 跳转） |

## 四、避坑落实
- **防冒名合并**：验证码发到目标邮箱，A 收不到 B 的验证码，无法合并到 B 账号。
- **唯一性**：register 邮箱已属他号→拒绝；bind_email 跨账号占用→拒绝(409)；identity 插入 catch 唯一冲突。
- **游客模式**：QQ 验证码登录未绑邮箱→建游客账号，个人中心可随时绑定邮箱合并。
- **最后一种方式不可解绑**：identity 删除需保留至少一种（本次未实现解绑入口，默认安全）。

## 五、部署要求
1. `qq-bot-api` 云函数 **重新上传部署**（代码不热重载）
2. 小程序 **重新编译**
3. 建议（生产加固）：CloudBase 控制台建 `users.email` 唯一索引 + `user_identities(provider,openid)` 唯一索引

## 六、已知约束
- 微信小程序内无法直接取 QQ openid，`auth/qq_login`(OAuth) 为预留路径；当前 QQ 登录走 `qq_verify_login`（机器人发码），登录后绑定邮箱即可与用户名/微信账号合并。
