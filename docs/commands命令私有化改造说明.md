# commands.js「命令自定义修改」私有化改造说明

> 目标：用户可自定义/修改命令；修改数据存**每个用户各自的库**，**仅本人可见**、**不与他人共享**；
> 同时**不得改动或覆盖系统内置默认命令**。
>
> 已确认口径：① 隔离粒度 = **不同账号 + 不同机器人都各自私有**（ownerUserId + appId 二元组）；
> ② 系统内置命令**允许个人覆盖但存私有快照**（用户自己的一份，可随时还原系统默认）。

---

## 一、当前实现机制（改造前的真相）

小程序「命令库」命令配置的隔离键是

```
_cmdScope(u, appId) = { ownerUserId: 登录用户id, appId: 当前激活机器人 }
```

它已经落在三个集合上，天然按「账号 + 机器人」分开：

| 集合 | 存什么 | 隔离 |
|---|---|---|
| `custom_commands` | 用户「新增」的自定义命令（CRUD） | ownerUserId + appId |
| `command_overrides` | 内置命令的**个人覆盖快照**（`builtin:<名>`）+ 启停开关 | ownerUserId + appId |
| `md_templates` | MD 编辑器的 Slot 模板 | ownerUserId |

**所以数据层本就 per-user/per-bot 私有**，内置命令改动也只写覆盖记录、不碰 `COMMAND_DEFS` 静态默认。

真正需要补齐的是两点：

1. **UI 无法「还原系统默认」**——内置命令一旦被个人覆盖就回不去（删除按钮对 builtin 禁用）；
2. **编辑器「Slot 模板」相关云函数存在跨用户裸查泄漏**——同名函数后声明覆盖先声明，后一个版本漏了 owner 过滤。

---

## 二、改了什么（文件级清单）

### A. 云函数 `cloudfunctions/qq-bot-api/index.js`

1. **新增「恢复系统默认」接口**
   - 新增 `handleCommandResetBuiltin(event)`：
     - 校验登录 + 确认是内置命令；
     - 删除 **当前账号+当前机器人** 作用域下 `command_overrides` 中
       `key='builtin:<名>'` 且 `type='builtin_override'` 的私有快照记录；
     - 只删自己的记录，绝不动系统静态定义 / 他人数据。
   - 在 dispatch 表注册 `command/reset_builtin`。

2. **标记「已个性化」**
   - 在 `_buildCommandCatalog` 的内置覆盖层合并段，命中私有快照的内置命令打上
     `c.hasPersonalOverride = true`，供前端显示徽标与还原入口。

3. **修复跨用户泄漏（Slot 模板链路）**
   - `handleMdTemplateList / Save / Delete / Get` 存在两处同名定义，**后者（约原 4870–4941 行）覆盖前者**
     且未按 owner 过滤（按 slot 名/命令名裸查，谁都能读到第一个匹配）。
   - 已把这一版统一改为按 `ownerUserId`（模板）+ `_cmdScope`（命令覆盖/自定义命令回退）隔离：
     - List：`where({ ownerUserId })`
     - Save/Delete：`where({ ownerUserId, slot })`，写入带 `ownerUserId`
     - Get：模板 `ownerUserId`；回退查本人 `custom_commands` 与本人 `builtin_override`

### B. 前端 `miniprogram/pages/commands/`

- **commands.js**
  - 新增 `resetBuiltinCmd(e)`：二次确认 → `command/reset_builtin` → 重拉目录。
  - `saveCmd` 内置分支成功弹窗文案改为「个人修改已保存到你的私有空间，仅当前账号+机器人生效，
    不影响系统默认与他人，可点「↺ 恢复默认」」。
- **commands.wxml**
  - 命令行：内置且 `hasPersonalOverride` 显示橙色 **「已个性化」** 徽标，并在操作区出现
    **「↺ 恢复默认」** 按钮；未个性化的内置命令不加任何默认徽标（避免 140+ 条全是「系统默认」噪音）。
  - 弹层内内置命令编辑提示、卡片顶部新增一条 **🔒 私有说明条**，讲清「仅你可见 / 不影响系统默认 / 可还原」。
- **commands.wxss**：新增 `.cmd-act-reset`（橙色还原按钮）、`.cmd-isolate-tip`（说明条）。

### C. 演示兜底 `miniprogram/utils/mock.js`
- 补 `builtinCustomized / builtinPristine` 状态：内置命令首次编辑前快照「系统默认」，供还原。
- 补 `command/reset_builtin` 分支；`buildMockCmdCatalog` 为被个性化内置命令带 `hasPersonalOverride`。

---

## 三、关键设计要点（为什么不会覆盖系统默认 / 不与他人共享）

1. **系统内置默认 = 代码只读常量**：内置命令来源是静态 `COMMAND_DEFS`（+模块目录），
   UI 从不让它作为系统层被改动，任何“改”都写成独立的覆盖记录。
2. **私有快照 = 覆盖记录**：`command_overrides` 里的 `builtin:<名>` 记录带 `ownerUserId + appId`，
   只有写它的那个账号+机器人读得到 → 天然「仅当前用户可见」。
3. **还原 = 删自己的覆盖**：`command/reset_builtin` 只删本人作用域下该 key 的覆盖记录，
   删完即回到系统默认，不碰任何公共层。
4. **兜底只读**：登录失效或 DB 异常时走 `_buildStaticCatalog()`，不读任何私有覆盖 → 天然干净。

---

## 四、部署 / 验证步骤

1. **重新上传并部署** `qq-bot-api` 云函数（该环境不热重载，改完必须重新部署）。
2. 小程序端在微信开发者工具重新编译 commands 页。
3. 验证清单：
   - 登录 A + 机器人 X：把某内置命令 ✎ 编辑保存 → 显示「已个性化」，出现「↺ 恢复默认」；
   - 同账号切到机器人 Y（或换账号 B + 机器人 X）：该内置命令**不显示**「已个性化」，说明 A/X 的覆盖未泄漏；
   - 点「↺ 恢复默认」→ 描述/回复/键盘回到系统默认，徽标消失；
   - MD 编辑器「Slot 模板」：A 保存的 slot，在 B 的编辑器**载不出来**（隔离生效）。

---

## 五、附注 / 边界

- 本改造聚焦 commands 页「命令库」及其 Slot 模板链路；未对 md/口令其它 handler 做大规模重构。
- 云函数中存在同名的 `md/template_*` 双份实现（约 4478 区块与 4870 区块），本次仅修正实际生效的后者，
  前者本已按 ownerUserId 隔离，二者现语义一致，仅冗余、无害；如需彻底去重可另起一次清理（建议单独 PR 验证）。
