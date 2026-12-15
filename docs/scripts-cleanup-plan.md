# scripts/ 目录清理清单

> 扫描时间：2026-09-24 · 范围：`scripts/`（不含 `cloudfunctions/**/node_modules`）
> ⚠️ **本文件仅为清单与方案，本轮未删除、未移动任何文件。**

## 一、现状

| 项 | 数量 | 体积 |
| --- | --- | --- |
| 子目录 | 35 个 | 12.12 MB |
| 散落文件 | 118 个 | 1.09 MB |
| **合计** | **264 个** | **13.21 MB** |

## 二、动手前必须先知道的三个事实

1. 🚨 **`scripts/` 与 `miniprogram/pages/` 在 git 里都是 0 个文件被追踪**（`git ls-files` 实测为空；仓库最近提交仍停留在 Python bot 时代）。→ **删掉快照，没有任何 git 手段能找回**。这正是当初要手工建 `_xxx_backup/` 的原因。
2. ✅ **除 `docs/` 外全项目无任何代码引用 `scripts/`**（已 grep 全仓库，命中项全是 `node_modules` 噪音）。→ 清理不影响小程序与三个云函数运行。
3. ⚠️ **`docs/` 有 5 处引用**，删除对应文件会让文档指向失效：`docs/logo-guide.md` → `sync-logo-assets.js`（在）、`export-logo-resize.js`（**已不存在**，文档本身已过期）；`docs/subpackage-migration.md` → `_make_subpackages.py`、`_verify_subpackages.py`、`_verify_route_equivalence.py`、`_baseline_pages.json`。

## 三、分类清单

### A 类 · 必须保留（4 个，18 KB）

| 文件 | 大小 | 保留理由 |
| --- | --- | --- |
| `audit-scroll-padding.js` | 6 KB | 常驻自检脚本，MEMORY.md 规定必须保留 |
| `verify-admin-tiles.js` | 3 KB | 常驻自检脚本，MEMORY.md 规定必须保留 |
| `wxml-check.js` | 5 KB | 常驻自检脚本，MEMORY.md 规定必须保留 |
| `wxss-check.js` | 4 KB | 常驻自检脚本，MEMORY.md 规定必须保留 |

### B 类 · 建议保留（12 个，30 KB）

| 条目 | 大小 | 保留理由 |
| --- | --- | --- |
| `_baseline_pages.json` | 2 KB | docs/subpackage-migration.md 引用的分包路径基线 |
| `batches/` *(2 files)* | 4 KB | scrollpad 批次数据（a8/b4） |
| `capture.js` | 1 KB | 截图工具，可复用 |
| `patches/` | 9 KB | 批次补丁资料（dashboard-overview 替换稿） |
| `seed_cloud_config.py` | 4 KB | 云端配置种子，新环境初始化可能重跑 |
| `snapshot-ai-style.js` | 1 KB | 快照工具，可复用 |
| `snapshot-category-grid.js` | 1 KB | 快照工具，可复用 |
| `snapshot-events-fix.js` | 1 KB | 快照工具，可复用 |
| `snapshot-memory.js` | 0 KB | 快照工具，可复用 |
| `snapshot-tool-style.js` | 1 KB | 快照工具，可复用 |
| `sync-logo-assets.js` | 1 KB | docs/logo-guide.md 引用（Logo 资源同步） |
| `verify-v2-message-parse.js` | 5 KB | v2 消息解析回归校验，可复用 |

### C 类 · 归档候选（137 个，13.17 MB）

| 条目 | 大小 | 最近修改 | 原始性质 |
| --- | --- | --- | --- |
| `_group_filter_backup/` *(6 files)* | 2.81 MB | 2026-09-21 | 改造前字节快照 |
| `_bot_avatar_backup/` *(3 files)* | 1.40 MB | 2026-09-20 | 改造前字节快照 |
| `_mdhist_backup/` *(2 files)* | 1.33 MB | 2026-09-19 | 改造前字节快照 |
| `_events_fix_backup/` *(4 files)* | 1.21 MB | 2026-09-20 | 改造前字节快照 |
| `_evname_backup/` *(3 files)* | 900 KB | 2026-09-20 | 改造前字节快照 |
| `_ai_ent_backup/` *(13 files)* | 771 KB | 2026-09-22 | 改造前字节快照 |
| `_wfs_backup/` *(2 files)* | 743 KB | 2026-09-19 | 改造前字节快照 |
| `_lbl_backup/` *(21 files)* | 439 KB | 2026-09-19 | 改造前字节快照 |
| `_admin_tiles_backup/` *(8 files)* | 396 KB | 2026-09-21 | 改造前字节快照 |
| `_botloop_backup/` | 344 KB | 2026-09-20 | 改造前字节快照 |
| `preview-ai-style.html` | 319 KB | 2026-09-20 | 一次性预览产物 |
| `_tile_backup/` *(9 files)* | 255 KB | 2026-09-19 | 改造前字节快照 |
| `_privpick_backup/` *(4 files)* | 215 KB | 2026-09-19 | 改造前字节快照 |
| `_tool_style_backup/` *(9 files)* | 203 KB | 2026-09-20 | 改造前字节快照 |
| `_tdgrid_backup/` *(3 files)* | 167 KB | 2026-09-19 | 改造前字节快照 |
| `_a8_backup/` *(9 files)* | 158 KB | 2026-09-19 | 改造前字节快照 |
| `_b4_backup/` *(6 files)* | 123 KB | 2026-09-20 | 改造前字节快照 |
| `_md_tiles_backup/` *(2 files)* | 100 KB | 2026-09-21 | 改造前字节快照 |
| `_chbtn_backup/` *(3 files)* | 98 KB | 2026-09-19 | 改造前字节快照 |
| `_tdwrap_backup/` *(2 files)* | 67 KB | 2026-09-20 | 改造前字节快照 |
| `_mdkb_header_nest_backup/` | 67 KB | 2026-09-21 | 改造前字节快照 |
| `_ctl_backup/` *(5 files)* | 65 KB | 2026-09-19 | 改造前字节快照 |
| `_c2cbtn_backup/` *(3 files)* | 59 KB | 2026-09-19 | 改造前字节快照 |
| `_ai_style_backup/` *(3 files)* | 58 KB | 2026-09-20 | 改造前字节快照 |
| `preview-community-style.html` | 47 KB | 2026-09-21 | 一次性预览产物 |
| `preview-media-style.html` | 41 KB | 2026-09-20 | 一次性预览产物 |
| `_community_style_backup/` *(2 files)* | 41 KB | 2026-09-19 | 改造前字节快照 |
| `preview-tool-style.html` | 41 KB | 2026-09-20 | 一次性预览产物 |
| `_set_backup/` *(2 files)* | 32 KB | 2026-09-19 | 改造前字节快照 |
| `_preview/` *(2 files)* | 30 KB | 2026-09-21 | 一次性预览产物 |
| `_media_style_backup/` *(3 files)* | 30 KB | 2026-09-20 | 改造前字节快照 |
| `_ai_tile_backup/` *(2 files)* | 28 KB | 2026-09-20 | 改造前字节快照 |
| `_category_grid_backup/` *(4 files)* | 28 KB | 2026-09-20 | 改造前字节快照 |
| `fix-media-style.js` | 27 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `preview-category-grid.html` | 19 KB | 2026-09-20 | 一次性预览产物 |
| `fix-ai-tiles.js` | 19 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_music_p2_backup/` *(3 files)* | 18 KB | 2026-09-24 | 改造前字节快照 |
| `fix-scrollpad.js` | 17 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_refactor_channel.py` | 17 KB | 2026-09-17 | 一次性脚本（对应任务已完成） |
| `fix-group-filter.js` | 17 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `_scan_out.txt` | 16 KB | 2026-09-12 | 临时输出残留 |
| `_wxss_orphan_backup/` | 16 KB | 2026-09-21 | 改造前字节快照 |
| `_community_filter_backup/` | 15 KB | 2026-09-21 | 改造前字节快照 |
| `fix-scrollpad-batch.js` | 15 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `preview-media-style.js` | 14 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_manage_pages_backup/` | 14 KB | 2026-09-20 | 改造前字节快照 |
| `fix-admin-tiles.js` | 14 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `fix-event-display.js` | 13 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_test_daily_auto.js` | 13 KB | 2026-09-17 | 一次性脚本（对应任务已完成） |
| `_test_lottery_wordfilter.js` | 12 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_test_location_flow.js` | 12 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `fix-tool-style.js` | 12 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_add_daily_modules.py` | 11 KB | 2026-09-17 | 一次性脚本（对应任务已完成） |
| `_test_group_names.js` | 11 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `preview-tool-style.js` | 11 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `fix-community-style.js` | 11 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `_test_auto_recognize.js` | 10 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_test_group_admin.js` | 10 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_test_group_owner.js` | 10 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `verify-snapshot-diff.js` | 9 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_verify_subpackages.py` | 9 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `preview-community-style.js` | 9 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `_test_api_wordfilter_lottery.js` | 9 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `fix-md-tiles.js` | 9 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `_test_baidu_h5.js` | 9 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_fix_privpicker.js` | 9 KB | 2026-09-19 | 一次性脚本（对应任务已完成） |
| `_test_group_help_kb.js` | 9 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_test_poi_nearby.js` | 8 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `preview-ai-style.js` | 8 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_test_group_admin_kb.js` | 8 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `swap-manage-pages.js` | 8 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_test_group_menu.js` | 7 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_fix_tdgrid.js` | 7 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `preview-community-filter.html` | 7 KB | 2026-09-21 | 一次性预览产物 |
| `_test_api_question.js` | 7 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_test_api_tasks_activity.js` | 7 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_admin_tiles_verify_out.txt` | 6 KB | 2026-09-21 | 临时输出残留 |
| `_test_api_truth_dare.js` | 6 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `preview-category-grid.js` | 6 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `fix-mdkb-header-nest.js` | 6 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `_fix_scrollpad.js` | 6 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `verify-scrollpad-fix.js` | 6 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `preview-community-filter.js` | 6 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `verify-tool-style.js` | 6 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `verify-ai-tiles.js` | 5 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_ref2_out.txt` | 5 KB | 2026-09-12 | 临时输出残留 |
| `_make_subpackages.py` | 5 KB | 2026-09-22 | 一次性脚本（对应任务已完成） |
| `fix-bot-loop.js` | 5 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_test_express_h5_titles.js` | 5 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_test_bet.js` | 5 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `_md_tiles_verify_out2.txt` | 5 KB | 2026-09-21 | 临时输出残留 |
| `_md_tiles_verify_out.txt` | 5 KB | 2026-09-21 | 临时输出残留 |
| `verify-attachment-store.js` | 5 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `_test_activity.js` | 5 KB | 2026-09-09 | 一次性脚本（对应任务已完成） |
| `fix-bot-avatar.js` | 4 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `_test_group_broadcast_move.js` | 4 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `test-daily-page.js` | 4 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_verify_route_equivalence.py` | 4 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `fix-wxss-orphan.js` | 4 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `verify-md-tiles.js` | 4 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `test-daily-recursion.js` | 4 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_audit_kb_labels.js` | 4 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_fix_tdgrid2.js` | 4 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_ref_out.txt` | 3 KB | 2026-09-12 | 临时输出残留 |
| `clean-ai-deadcode.js` | 3 KB | 2026-09-22 | 一次性脚本（对应任务已完成） |
| `fix-events-total.js` | 3 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `patch-group-filter-stats.js` | 3 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `verify-community-bindings.js` | 3 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `verify-community-filter.js` | 3 KB | 2026-09-21 | 一次性脚本（对应任务已完成） |
| `remove-ai-entertainment.js` | 3 KB | 2026-09-22 | 一次性脚本（对应任务已完成） |
| `_scan_ref2.py` | 3 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `verify-media-bindings.js` | 2 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_scan_ref.py` | 2 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_move_broadcast_lib.py` | 2 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_test_fmttime.js` | 2 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `rebalance-manage.js` | 2 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_scan_nav.py` | 2 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_move_broadcast_admin_safe.py` | 2 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `remove-ai-entertainment-cloud.js` | 2 KB | 2026-09-22 | 一次性脚本（对应任务已完成） |
| `fix-group-gname.js` | 2 KB | 2026-09-20 | 一次性脚本（对应任务已完成） |
| `_test_bridge.py` | 1 KB | 2026-08-26 | 一次性脚本（对应任务已完成） |
| `_find_broadcast.py` | 1 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_verify_route_out.txt` | 1 KB | 2026-09-12 | 临时输出残留 |
| `_ba_check.txt` | 1 KB | 2026-09-21 | 临时输出残留 |
| `_verify_filter_out.txt` | 1 KB | 2026-09-21 | 临时输出残留 |
| `_bot_avatar_out.txt` | 1 KB | 2026-09-21 | 临时输出残留 |
| `_admin_tiles_out.txt` | 1 KB | 2026-09-21 | 临时输出残留 |
| `_cleanup_tmp.py` | 1 KB | 2026-09-12 | 一次性脚本（对应任务已完成） |
| `_wxml_check_out.txt` | 1 KB | 2026-09-21 | 临时输出残留 |
| `_md_tiles_out.txt` | 0 KB | 2026-09-21 | 临时输出残留 |
| `_cleanup_typo.js` | 0 KB | 2026-09-22 | 一次性脚本（对应任务已完成） |
| `_mdkb_nest_out.txt` | 0 KB | 2026-09-21 | 临时输出残留 |
| `_wxss_check_out.txt` | 0 KB | 2026-09-21 | 临时输出残留 |
| `_mdkb_nest_out2.txt` | 0 KB | 2026-09-21 | 临时输出残留 |
| `_app_json_original.json` | 0 KB | 2026-09-12 | 待确认用途 |
| `_ba_mtime.txt` | 0 KB | 2026-09-21 | 待确认用途 |
| `_patch_out.txt` | 0 KB | 2026-09-21 | 临时输出残留 |

> 说明：C 类全部为 **2026-08-26 ~ 09-24** 期间一次性改造留下的快照与脚本，对应改造均已上线并验证；`_music_p2_backup/` 是昨日点歌 P2 改造的快照、最新，建议单独留到最后一批。

## 四、三个清理方案

| 方案 | 动作 | 回收 | 可恢复性 | 建议 |
| --- | --- | --- | --- | --- |
| ① 零风险清理 | 只删批次 1~3（空文件 + 输出残留 + 预览产物） | 0.51 MB | 无需恢复 | 随时可做 |
| ② **归档式清理（推荐）** | ① + 把批次 4~8 打包成 **1 个 tar.gz** 移入 `backup/`，再从 `scripts/` 移除 | 13.17 MB | **100%**（解包即回） | ✅ 推荐 |
| ③ 彻底删除 | 直接删除 C 类全部 137 个条目 | 13.17 MB | **0（git 无兜底）** | 不建议 |

## 五、执行步骤（按方案 ②，分批、可中断）

执行纪律：**先打包 → 核对包内文件数 → 再删 → 删除走回收站（可还原），不用永久删除**。每个阶段内部再按 **≤10 项/批** 切分推进（C 类 137 项 ≈ 14 批），批与批之间核对一次计数。

| 阶段 | 内容 | 项数 | 体积 | 校验 |
| --- | --- | --- | --- | --- |
| 0 | ⚠️ 明确风险并取得你确认 | — | — | — |
| 1 | 0 字节空文件 | 0（已扫描确认：无此类文件） | 0 KB | 删除前后 `scripts/` 计数比对 |
| 2 | `*_out.txt` / `*_check.txt` 临时输出残留 | 17 | 47 KB | 删除前后 `scripts/` 计数比对 |
| 3 | `preview-*.html` 预览产物 | 6 | 474 KB | 删除前后 `scripts/` 计数比对 |
| 4 | 一次性改造脚本 `fix-*` / `_fix_*` | 16 | 177 KB | tar 包内文件数比对 |
| 5 | 独立测试脚本 `test-*.js` | 2 | 8 KB | tar 包内文件数比对 |
| 6 | 一次性验证脚本 `verify-*` | 9 | 44 KB | tar 包内文件数比对 |
| 7 | 其余一次性脚本（`_test_*` 接口测试 / `_scan` / `_make` / `_move` / `_refactor` / `preview-*.js` 等） | 54 | 335 KB | tar 包内文件数比对 |
| 8 | 备份目录（含 `_preview/`；`_music_p2_backup/` 留最后） | 33 | 12398 KB | tar 包内文件数比对 |

C 类合计 **137 个条目**，与阶段 1~8 的 **137** 一致（已逐条核对；阶段 1 为 0 项也一并列出，表示已确认不存在空文件）。

⚠️ 执行前会向你给出明确警告：**「此操作非常危险，可能导致不可逆的数据丢失！」** 并逐条列出将要删除的路径，得到你确认后才动手。批次 8 前会再确认一次：这批快照对应的改造均已上线稳定。

## 六、根治建议（比清理本身更重要）

40 多个备份目录的存在，本身就是「**小程序代码没有版本控制**」的症状——因为没有 git 兜底，每做一次改造就不得不手工建一个 `_xxx_backup/`。只清理不治本，一个月后还会长回来。

治本动作：**给 `miniprogram/` 建立版本控制**（新建独立仓库，或纳入现有仓库并补 `.gitignore`）。此后改造前一句 `git commit` 胜过手工快照。

**建议顺序：先做第六节（治本），再执行第五节的删除**——这样即便删掉快照，背后也有 git 历史兜底。

## 七、本轮不做的事

- 不删除、不移动、不重命名任何文件（本轮仅扫描与出清单）
- 不修改 `.gitignore`、不初始化 git 仓库（需你决定）
- 不触碰 `cloudfunctions/`、`miniprogram/`、根目录 `backup/` 与 `_backup_命令库菜单_20260911/`（后者同类问题，可一并规划）

## 八、执行结果（2026-09-24 已执行：治本先行 + 方案②）

### 8.1 治本：`miniprogram/` 已纳入版本控制

- 新建**独立 git 仓库** `miniprogram/.git`（分支 `main`）——没有并入已严重脱节的根仓库（根仓库只追踪 45 个早期 Python 文件，且磁盘上大量文件处于「已删除未提交」状态）。
- 首次提交基线：**281 个文件入库**，工作区干净（`dirty=0`）。
- 新增 `miniprogram/.gitignore`：排除 `node_modules/`、`project.private.config.json`、`*.bak*`、`*.snap`、临时日志。
- 新增 `miniprogram/.gitattributes`（`* -text`）：**禁用换行符自动转换**，保证 git 内容与磁盘字节完全一致 —— 本项目回滚流程依赖字节级快照，eol 转换会破坏这一前提。
- 提交记录：
  - `1ac1e8a` chore: initial commit of BOTbuddy miniprogram baseline
  - `9225c7e` chore: disable eol conversion for byte-exact snapshots
- ⚠️ 提交前已扫描敏感信息：命中项均为表单定义与脱敏逻辑（`'demo-secret-****'`、空 `apiKey: ''`、`password="{{true}}"`），**无真实密钥进入历史**；`admin.js.bak.huahui` 已被忽略规则挡在版本库之外。

### 8.2 归档：`scripts/` 噪音已移出

- 归档位置：`backup/scripts-archive-20260924/`（内含 `_ARCHIVE-README.md` 说明，目录结构未改动，需要时移回即可）。
- 移出 **136 个条目**（32 个备份/预览目录 + 104 个一次性脚本与输出残留）。
- `scripts/` 由 **153 项 → 17 项**，只保留常驻自检与可复用工具。

### 8.3 执行中发现并修正的偏差

- 🚨 **`verify-admin-tiles.js` 并非独立常驻脚本**：它硬编码**读取** `scripts/_admin_tiles_backup/`（用于对比改造前后的磁贴结构），归档后立即 `ENOENT` 崩溃。
  → 已把 `_admin_tiles_backup/`（8 文件 / 396 KB）**移回** `scripts/`，重跑退出码 **0**，输出正常（基准快照 `2026-09-21T01-08-32-609Z`，正是核对 `.cmd-title-actions` 是否被误删的那道检查）。
  → 最终 `scripts/` 保留 **17 项**（原计划的 16 项 + 该快照目录）。
- 其余 `snapshot-*.js` 是往归档目录**写**新快照（脚本会自建目录），不受归档影响 —— 已逐个核对依赖，无断裂。
- 注：`verify-admin-tiles.js` 每次运行会在 `scripts/` 生成 `_admin_tiles_verify_out.txt`，属正常产物，可随时删除。

### 8.4 校验证据

| 校验项 | 结果 |
| --- | --- |
| 归档前后条目守恒 | 153 − 136 = 17 ✅ |
| 归档目录条目数 | 136 + 1（README） ✅ |
| `wxml-check.js` | 退出码 0；① 标签配平 ✅ / ② NUL 0 / ③ 未定义类 0 |
| `audit-scroll-padding.js` | 退出码 0；A 类 0 处 / B 类 0 处 |
| `verify-admin-tiles.js` | 退出码 0（依赖移回后） |
| 小程序仓库状态 | `dirty=0`，281 files tracked，2 commits |

### 8.5 遗留（未执行，待另行确认）

- 根目录 `_backup_命令库菜单_20260911/`（9 文件）与 `miniprogram/pages/admin/admin.js.bak.huahui`（265 KB）属同类噪音，未纳入本次范围。
- 根仓库（BOTbuddy 根）已脱节：45 tracked vs 磁盘大量删除未提交。要么 `git add -A && commit` 收拢现状，要么废弃重建 —— 需你决定，本次未动。