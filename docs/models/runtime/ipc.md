# IPC 调用与订阅索引

[运行时模型](README.md) · [桥接源码](../../../desktop/preload.cjs) · [主进程装配](../../../desktop/main.cjs)

按 preload 中声明的方向统计，共 125 个 invoke 和 5 个 on。表中前缀和操作之间用冒号拼接。`qishi:dev-restart:state` 同时用于请求与事件，按方向分别列出。开发通道受窗口启动参数控制。

## 从渲染器发起的调用

| 前缀 | 操作 | 处理范围 |
|---|---|---|
| qishi:state | load, save | 公开快照、兼容写入 |
| qishi:agenda | commit | [七种业务写入](../workflows/README.md) |
| qishi:personal-tools | read, execute, import-backup | [工具快照和联动导入](../personal-tools/README.md) |
| qishi:data | export, import, backup | [JSON 文件](../storage/README.md) |
| qishi:calendar | planning-facts | 规划所需的日程、课程及批注 |
| qishi:course-import | select, drop, start, status, cancel, preview, apply | [导入作业](../../../desktop/course-import/bridge.cjs) |
| qishi:course-metadata | preview, update | [课程信息](../calendar/README.md) |
| qishi:personal | models, activity, backup | 个人读模型、专注记录、单库备份 |
| qishi:personal:proposal | create, list, update, reject, preview, apply | [日程草案](../assistant/README.md)。list 在恢复时标记需要重新规划的偏好草案，apply 再次核验保存的版本。 |
| qishi:personal:assignment-task | prepare, create, resolve, open | [作业来源](../tasks/README.md) |
| qishi:personal:review | preview, generate, list | [日复盘](../focus-review/README.md) |
| qishi:personal:plan | capture | 当日计划快照 |
| qishi:material | drop, mkdir, move, root, choose-root, sync, folder, remove-folder, add, open, remove | [托管文件操作](../../../modules/knowledge/main/managed-materials.cjs) |
| qishi:knowledge | add-folder, remove-folder, set-enabled, scan-folder, list-folders, list-files, search-files | [资料目录与文件](../../../modules/knowledge/main/bridge.cjs) |
| qishi:knowledge | explorer-directories, browse-explorer, explorer-file, open-explorer-file | 浏览与打开 |
| qishi:knowledge | parse-file, parse-status, document-content, page-text | 正文解析 |
| qishi:knowledge | classify-file, classification, classifier-info, set-category, clear-category | 分类及人工校正 |
| qishi:knowledge | tool, check-context, search-documents, search-info, rebuild-search, check-source | [检索与上下文核对](../knowledge/README.md)。check-source 可限定检索命中的目录及登记键。 |
| qishi:knowledge | create-citation, get-citation, resolve-citation, validate-citation, citation-source, open-citation | 引用定位。create-citation、resolve-citation 和 open-citation 可按命中位置收窄已启用的登记副本，仍核验片段和文件内容。 |
| qishi:knowledge | analyze-file, document-profile, analyzer-info, knowledge-courses, set-profile-override, set-profile-overrides, clear-profile-override, analyze-unanalyzed | 资料画像与课程匹配 |
| qishi:knowledge | detect-assignment-sections, redetect-assignment-sections, assignment-page-candidates, assignment-sections, validate-section, review-assignment-section, assignment-citation, open-assignment-section | 作业区域与复核 |
| qishi:proactive | snapshot, check, refresh, policy, ignore, snooze, prepare | [主动建议](../suggestions/README.md) |
| qishi:proactive | resume | 用户选择已开始处理的历史建议，主进程按记录 ID 复核授权、版本、时效和待确认方案，只读重建排期草稿。宿主不覆盖已有输入，不自动发送或修改处理状态。 |
| qishi:memory | snapshot, create, update, delete, disable, enabled | [偏好记忆](../preferences/README.md) |
| qishi:agent:memory | context | 规划使用的偏好投影 |
| qishi:ai-config | save, clear | 模型配置 |
| qishi | ai-chat, ai-cancel, ai-test | 模型请求、取消与连接测试 |
| qishi | notify, focus-input | 系统通知及窗口输入焦点 |
| qishi:startup | get, set | 开机启动 |
| qishi:dev-diagnostics | snapshot, export | [开发诊断](../../../desktop/dev-diagnostics/ipc-bridge.cjs) |
| qishi:dev-restart | state, request, cancel, respond | [开发重启](../../../desktop/dev-restart/main-bridge.cjs) |

## 从主进程发出的事件

| 前缀 | 操作 | 消费方式 |
|---|---|---|
| qishi:personal-tools | changed | `personalTools.subscribe` 收到变化后通知监听者 |
| qishi:agenda | invalidated | 议程提交成功后，主进程向其他窗口发送无载荷通知。Home 通过 `agenda.subscribe` 订阅，等待本地写入完成后重读快照，按档案代次与版本核对，保留编辑中的草稿。 |
| qishi:dev-diagnostics | changed | `devDiagnostics.onChanged` 提示重新取快照 |
| qishi:dev-restart | check, state | `onCheck` 请求检查，`onState` 更新阶段 |

五个订阅入口都返回撤销监听的函数。通道表只描述预加载脚本公开的接口，开发启动器和子进程之间的事件另见 [重启协议](../../../desktop/dev-restart/supervisor.cjs)。
